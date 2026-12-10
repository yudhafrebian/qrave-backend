import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { trySendMail } from "../src/lib/mailer";
import { activatePendingSubscription, startSubscription } from "../src/modules/plan/plan.service";
import { runSubscriptionJobs } from "../src/modules/plan/subscription.job";
import { createUser, resetDbWithPlans } from "./helpers/db";
import { loginAs } from "./helpers/http";

const DAY = 24 * 60 * 60 * 1000;
const mail = jest.mocked(trySendMail);

beforeEach(async () => {
  await resetDbWithPlans();
  mail.mockClear();
});
afterAll(() => prisma.$disconnect());

const priceOf = (code: string) =>
  prisma.planPrice.findFirstOrThrow({ where: { plan: { code }, interval: "MONTHLY" } });

// Business dengan paket berbayar yang berakhir di `end`.
const setup = async (end: Date, code = "BASIC") => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  mail.mockClear(); // email sambutan business baru tidak dihitung
  const price = await priceOf(code);
  const sub = await prisma.$transaction((tx) =>
    startSubscription(tx, { businessId, planPriceId: price.id, periodEnd: end }),
  );
  const B = `/api/v1/businesses/${businessId}`;
  const entitlement = async () => (await owner.get(B)).body.data.entitlement;
  // Mulai dari paket berbayar ini (FREE awal saat business dibuat tidak ikut).
  const subs = () =>
    prisma.subscription.findMany({
      where: { businessId, createdAt: { gte: sub.createdAt } },
      include: { plan: true },
      orderBy: { createdAt: "asc" },
    });
  return { owner, businessId, B, sub, entitlement, subs };
};

const subjects = () => mail.mock.calls.map(([m]) => m.subject);

describe("pengingat perpanjangan", () => {
  it("H-7, H-3, H-1 masing-masing sekali; dijalankan berulang tidak mengirim ulang", async () => {
    const end = new Date(Date.now() + 10 * DAY);
    const s = await setup(end);
    const at = (daysLeft: number) => new Date(end.getTime() - daysLeft * DAY);

    expect(await runSubscriptionJobs(at(8))).toEqual({ expired: 0, pastDue: 0, reminded: 0 });

    expect((await runSubscriptionJobs(at(6.5))).reminded).toBe(1);
    expect((await runSubscriptionJobs(at(6))).reminded).toBe(0);
    expect((await runSubscriptionJobs(at(2.5))).reminded).toBe(1);
    expect((await runSubscriptionJobs(at(0.5))).reminded).toBe(1);
    expect((await runSubscriptionJobs(at(0.2))).reminded).toBe(0);

    expect(mail).toHaveBeenCalledTimes(3);
    expect(mail.mock.calls[0]![0].to).toBe("owner@test.com");
    expect(subjects()[0]).toContain("Paket Basic berakhir");
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: s.sub.id } })).lastReminderDays).toBe(1);
  });

  it("job sempat mati: langsung dari sisa 8 hari ke sisa 2 hari → hanya pengingat terdekat (3 hari)", async () => {
    const end = new Date(Date.now() + 10 * DAY);
    const s = await setup(end);
    await runSubscriptionJobs(new Date(end.getTime() - 2 * DAY));
    expect(mail).toHaveBeenCalledTimes(1);
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: s.sub.id } })).lastReminderDays).toBe(3);
  });

  it("paket FREE (tanpa akhir periode) tidak pernah diproses", async () => {
    await createUser({ email: "owner@test.com" });
    const { agent: owner } = await loginAs("owner@test.com");
    await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" });
    mail.mockClear();
    expect(await runSubscriptionJobs(new Date(Date.now() + 400 * DAY))).toEqual({ expired: 0, pastDue: 0, reminded: 0 });
    expect(mail).not.toHaveBeenCalled();
  });
});

describe("masa tenggang", () => {
  it("periode habis → entitlement PAST_DUE, fitur paket tetap jalan, graceEndsAt = akhir + 3 hari", async () => {
    const end = new Date(Date.now() - 60 * 60 * 1000); // habis 1 jam lalu
    const s = await setup(end);

    const e = await s.entitlement();
    expect(e).toMatchObject({ status: "PAST_DUE", plan: { code: "BASIC" } });
    expect(e.features.onlinePayment).toBe(true);
    expect(new Date(e.graceEndsAt).getTime()).toBe(end.getTime() + 3 * DAY);

    // Job menyimpan statusnya + email sekali.
    expect(await runSubscriptionJobs()).toEqual({ expired: 0, pastDue: 1, reminded: 0 });
    expect(await runSubscriptionJobs()).toEqual({ expired: 0, pastDue: 0, reminded: 0 });
    expect((await prisma.subscription.findUniqueOrThrow({ where: { id: s.sub.id } })).status).toBe("PAST_DUE");
    expect(subjects()).toEqual([expect.stringContaining("Paket Basic sudah berakhir")]);
    expect(await prisma.auditLog.count({ where: { action: "subscription.past-due" } })).toBe(1);
  });

  it("perpanjang saat masa tenggang → periode baru disambung dari akhir periode lama", async () => {
    const end = new Date(Date.now() - DAY);
    const s = await setup(end);
    await runSubscriptionJobs(); // → PAST_DUE

    const price = await priceOf("BASIC");
    const pending = await prisma.subscription.create({
      data: { businessId: s.businessId, planId: price.planId, planPriceId: price.id, status: "PENDING", amount: price.amount },
    });
    const renewed = await prisma.$transaction((tx) => activatePendingSubscription(tx, pending.id));
    expect(renewed!.currentPeriodStart!.getTime()).toBe(end.getTime());

    const [old] = await s.subs();
    expect(old!.status).toBe("CANCELLED");
    expect((await s.entitlement()).status).toBe("ACTIVE");
  });
});

describe("turun ke FREE", () => {
  it("masa tenggang habis → EXPIRED + paket FREE baru, email sekali, data outlet tetap ada", async () => {
    // Selagi masih PRO: buka 2 outlet. Lalu periodenya dibuat sudah lewat masa tenggang.
    const s = await setup(new Date(Date.now() + 30 * DAY), "PRO");
    for (const [name, code] of [["Pusat", "PST"], ["Cabang", "CBG"]]) {
      expect((await s.owner.post(`${s.B}/outlets`).send({ name, code })).status).toBe(201);
    }
    await prisma.subscription.update({
      where: { id: s.sub.id },
      data: { currentPeriodEnd: new Date(Date.now() - 3 * DAY - 60_000) },
    });

    // Walau job belum jalan, entitlement sudah FREE.
    expect((await s.entitlement()).plan.code).toBe("FREE");

    // Langsung dari ACTIVE (job tidak sempat menandai PAST_DUE) → tetap diproses.
    expect(await runSubscriptionJobs()).toEqual({ expired: 1, pastDue: 0, reminded: 0 });
    expect(await runSubscriptionJobs()).toEqual({ expired: 0, pastDue: 0, reminded: 0 });

    const [old, free, ...rest] = await s.subs();
    expect(rest).toHaveLength(0);
    expect(old).toMatchObject({ status: "EXPIRED" });
    expect(free).toMatchObject({ status: "ACTIVE", currentPeriodEnd: null, plan: { code: "FREE" } });
    expect(await s.entitlement()).toMatchObject({ status: "ACTIVE", plan: { code: "FREE" }, graceEndsAt: null });

    expect(subjects()).toEqual([expect.stringContaining("Kopi Senja sekarang memakai paket Free")]);
    expect(await prisma.auditLog.count({ where: { action: "subscription.expired" } })).toBe(1);

    // Opsi (a): 2 outlet tetap ada, tapi tidak bisa menambah yang baru.
    expect(await prisma.outlet.count({ where: { businessId: s.businessId, active: true } })).toBe(2);
    const add = await s.owner.post(`${s.B}/outlets`).send({ name: "Baru", code: "BRU" });
    expect(add.status).toBe(403);
    expect(add.body.error.code).toBe("plan_limit_reached");
  });

  it("dua job paralel tidak membuat dua paket FREE", async () => {
    const s = await setup(new Date(Date.now() - 4 * DAY));
    const [a, b] = await Promise.all([runSubscriptionJobs(), runSubscriptionJobs()]);
    expect(a.expired + b.expired).toBe(1);
    expect((await s.subs()).filter((x) => x.status === "ACTIVE")).toHaveLength(1);
    expect(mail).toHaveBeenCalledTimes(1);
  });
});

describe("endpoint admin", () => {
  it("POST /admin/subscriptions/run-jobs hanya super admin", async () => {
    const s = await setup(new Date(Date.now() - 60_000));
    expect((await s.owner.post("/api/v1/admin/subscriptions/run-jobs")).status).toBe(403);

    await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
    const { agent: sa } = await loginAs("sa@test.com");
    const res = await sa.post("/api/v1/admin/subscriptions/run-jobs");
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ expired: 0, pastDue: 1, reminded: 0 });
  });
});
