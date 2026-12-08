import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { sendMail, trySendMail } from "../src/lib/mailer";
import {
  ACCOUNT_DELETION_GRACE_DAYS,
  PERSONAL_DATA_RETENTION_DAYS,
  purgeExpiredPersonalData,
  runAccountDeletions,
} from "../src/modules/account/account.service";
import { addOutletMember, createUser, openShift, resetDbWithPlans } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

const DAY = 24 * 60 * 60 * 1000;
const OWNER = "owner@test.com";
const STAFF = "kasir@test.com";

beforeEach(async () => {
  await resetDbWithPlans();
  jest.mocked(sendMail).mockClear();
  jest.mocked(trySendMail).mockClear();
});
afterAll(() => prisma.$disconnect());

// Kode OTP dikirim lewat sendMail (bukan trySendMail).
const lastOtp = (to: string) => {
  const calls = jest.mocked(sendMail).mock.calls.filter(([m]) => m.to === to);
  const code = calls[calls.length - 1]?.[0].text.match(/\b(\d{6})\b/)?.[1];
  if (!code) throw new Error("kode OTP tidak ditemukan");
  return code;
};
const notices = (to: string) =>
  jest.mocked(trySendMail).mock.calls.filter(([m]) => m.to === to).map(([m]) => m.subject);

type Agent = Awaited<ReturnType<typeof loginAs>>["agent"];

// Minta kode baru (lewati jeda 60 detik dengan memundurkan kode lama).
const otp = async (as: Agent, email: string, purpose: "ACCOUNT_DELETION" | "BUSINESS_CLOSE" | "WITHDRAWAL") => {
  await prisma.oneTimeCode.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
  expect((await as.post("/api/v1/auth/otp").send({ purpose })).status).toBe(204);
  return lastOtp(email);
};

const setup = async () => {
  await createUser({ email: OWNER, name: "Budi" });
  const { agent: owner } = await loginAs(OWNER);
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  const O = `/api/v1/outlets/${outletId}`;

  const staff = await createUser({ email: STAFF, name: "Sari" });
  await addOutletMember(outletId, staff.id, "CASHIER");
  const { agent: cashier } = await loginAs(STAFF);

  const requestDeletion = async (as: Agent, email: string, code?: string) =>
    as.post("/api/v1/auth/me/deletion").send({ otpCode: code ?? (await otp(as, email, "ACCOUNT_DELETION")) });
  const close = async (body: { confirmName?: string; otpCode?: string } = {}) =>
    owner.post(`${B}/close`).send({
      confirmName: body.confirmName ?? "kopi senja",
      otpCode: body.otpCode ?? (await otp(owner, OWNER, "BUSINESS_CLOSE")),
    });

  return { owner, cashier, staff, businessId, outletId, B, O, requestDeletion, close };
};

describe("minta hapus akun", () => {
  it("dijadwalkan 30 hari, sesi langsung mati, cookie dihapus, email terkirim", async () => {
    const s = await setup();
    const res = await s.requestDeletion(s.cashier, STAFF);
    expect(res.status).toBe(202);
    const scheduled = new Date(res.body.data.deletionScheduledAt).getTime();
    expect(Math.abs(scheduled - (Date.now() + ACCOUNT_DELETION_GRACE_DAYS * DAY))).toBeLessThan(60_000);
    expect(String(res.headers["set-cookie"])).toMatch(/access_token=;/);

    expect((await s.cashier.get("/api/v1/auth/me")).status).toBe(401);
    expect((await s.cashier.post("/api/v1/auth/refresh")).status).toBe(401);
    expect(await prisma.refreshToken.count({ where: { userId: s.staff.id, revokedAt: null } })).toBe(0);

    expect(await prisma.auditLog.count({ where: { action: "user.deletion-request", entityId: s.staff.id } })).toBe(1);
    expect(notices(STAFF)).toEqual([expect.stringContaining("Penghapusan akun dijadwalkan")]);
  });

  it("login lagi selama masa tunggu membatalkan penghapusan", async () => {
    const s = await setup();
    await s.requestDeletion(s.cashier, STAFF);

    const { agent: again, res } = await loginAs(STAFF);
    expect(res.body.data.deletionCancelled).toBe(true);
    expect((await again.get("/api/v1/auth/me")).status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: s.staff.id } });
    expect([user.deletionScheduledAt, user.deletionRequestedAt]).toEqual([null, null]);
    expect(await prisma.auditLog.count({ where: { action: "user.deletion-cancel" } })).toBe(1);
    expect(notices(STAFF).join()).toContain("dibatalkan");

    // Login biasa berikutnya tidak membatalkan apa-apa.
    expect((await loginAs(STAFF)).res.body.data.deletionCancelled).toBe(false);
  });

  it("owner business yang masih buka → 409 account_has_business; super admin → 403", async () => {
    const s = await setup();
    const res = await s.requestDeletion(s.owner, OWNER);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("account_has_business");
    expect(res.body.error.fields.businesses).toEqual([expect.objectContaining({ id: s.businessId, name: "Kopi Senja" })]);

    await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
    const { agent: sa } = await loginAs("sa@test.com");
    expect((await sa.post("/api/v1/auth/me/deletion").send({ otpCode: "123456" })).body.error.code).toBe(
      "cannot_delete_super_admin",
    );
  });

  it("kode OTP salah / untuk tujuan lain ditolak; tanpa login 401", async () => {
    const s = await setup();
    const wrongPurpose = await otp(s.cashier, STAFF, "WITHDRAWAL");
    expect((await s.requestDeletion(s.cashier, STAFF, wrongPurpose)).body.error.code).toBe("otp_invalid");
    expect((await s.cashier.post("/api/v1/auth/me/deletion").send({ otpCode: "12" })).status).toBe(400);
    expect((await agent().post("/api/v1/auth/me/deletion").send({ otpCode: "123456" })).status).toBe(401);
    expect((await s.cashier.get("/api/v1/auth/me")).status).toBe(200);
  });
});

describe("job hapus akun", () => {
  it("menganonimkan akun yang jatuh tempo, transaksi tetap ada", async () => {
    const s = await setup();
    await openShift(s.outletId);
    const kopi = (await s.owner.post(`${s.B}/products`).send({ name: "Kopi" })).body.data;
    await s.owner.put(`${s.O}/products/${kopi.id}/price`).send({ price: 20000 });
    const order = (await s.cashier.post(`${s.O}/orders`).send({ orderType: "TAKEAWAY", items: [{ productId: kopi.id, quantity: 1 }] }))
      .body.data;
    await prisma.auditLog.create({
      data: { action: "tes.email", entity: "User", userId: s.staff.id, ipAddress: "1.2.3.4", newValues: { email: STAFF, note: "x" } },
    });

    await s.requestDeletion(s.cashier, STAFF);
    // Belum jatuh tempo → tidak disentuh.
    expect(await runAccountDeletions()).toEqual({ deleted: 0, skipped: 0 });

    const due = new Date(Date.now() + (ACCOUNT_DELETION_GRACE_DAYS + 1) * DAY);
    expect(await runAccountDeletions(due)).toEqual({ deleted: 1, skipped: 0 });

    const user = await prisma.user.findUniqueOrThrow({ where: { id: s.staff.id } });
    expect(user).toMatchObject({
      email: `deleted-${s.staff.id}@deleted.invalid`,
      name: "Pengguna dihapus",
      passwordHash: null,
      avatarUrl: null,
      active: false,
      deletionScheduledAt: null,
    });
    expect(user.deletedAt).toBeTruthy();
    expect(await prisma.outletMember.count({ where: { userId: s.staff.id } })).toBe(0);
    expect(await prisma.refreshToken.count({ where: { userId: s.staff.id } })).toBe(0);
    expect(await prisma.oneTimeCode.count({ where: { userId: s.staff.id } })).toBe(0);

    // Order tetap, pembuatnya kini anonim.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).createdById).toBe(s.staff.id);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "tes.email" } });
    expect(log.ipAddress).toBeNull();
    expect(log.newValues).toEqual({ email: "[dihapus]", note: "x" });
    expect(await prisma.auditLog.count({ where: { action: "user.delete", actorType: "SYSTEM" } })).toBe(1);
    expect(notices(STAFF).join()).toContain("sudah dihapus");

    // Email lama tidak bisa login, tapi bisa dipakai mendaftar lagi.
    await expect(loginAs(STAFF)).rejects.toThrow();
    await createUser({ email: STAFF });
    expect(await runAccountDeletions(due)).toEqual({ deleted: 0, skipped: 0 });
  });

  it("super admin tidak bisa mengaktifkan akun yang sudah dihapus", async () => {
    const s = await setup();
    await s.requestDeletion(s.cashier, STAFF);
    await runAccountDeletions(new Date(Date.now() + 31 * DAY));
    await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
    const { agent: sa } = await loginAs("sa@test.com");
    const res = await sa.patch(`/api/v1/admin/users/${s.staff.id}/status`).send({ active: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("user_deleted");
  });
});

describe("tutup business", () => {
  it("close-check menampilkan penghalang; tidak bisa ditutup selama ada saldo / shift terbuka", async () => {
    const s = await setup();
    await openShift(s.outletId);
    await prisma.outletBalance.update({ where: { outletId: s.outletId }, data: { availableBalance: 15000 } });

    const check = await s.owner.get(`${s.B}/close-check`);
    expect(check.status).toBe(200);
    expect(check.body.data).toMatchObject({
      closable: false,
      blockers: {
        balances: [{ outletId: s.outletId, outletName: "Pusat", availableBalance: "15000", pendingBalance: "0" }],
        openShifts: 1,
        pendingWithdrawals: 0,
        pendingPayments: 0,
      },
    });

    const res = await s.close();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("business_not_closable");
    expect((await prisma.business.findUniqueOrThrow({ where: { id: s.businessId } })).active).toBe(true);
  });

  it("hanya OWNER; nama harus cocok", async () => {
    const s = await setup();
    expect((await s.cashier.get(`${s.B}/close-check`)).status).toBe(404);
    const res = await s.close({ confirmName: "Kopi Pagi" });
    expect(res.status).toBe(400);
    expect(res.body.error.fields.confirmName).toEqual(["mismatch"]);
  });

  it("berhasil: business hilang dari akses, langganan dibatalkan, lalu owner bisa hapus akun", async () => {
    const s = await setup();
    const qrToken = (await s.owner.post(`${s.O}/tables`).send({ name: "Meja 1" })).body.data.qrToken as string;

    const res = await s.close();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: s.businessId, active: false });
    expect(res.body.data.closedAt).toBeTruthy();

    expect((await s.owner.get(s.B)).status).toBe(404);
    expect((await s.cashier.get(`${s.O}/orders`)).status).toBe(404);
    expect((await agent().get(`/api/v1/public/tables/${qrToken}`)).status).toBe(404);
    expect((await s.owner.get("/api/v1/businesses")).body.data).toEqual([]);
    expect(await prisma.subscription.count({ where: { businessId: s.businessId, status: { in: ["ACTIVE", "PAST_DUE"] } } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "business.close" } })).toBe(1);
    expect(notices(OWNER).join()).toContain("ditutup");

    // Super admin tidak bisa membuka lagi lewat unsuspend.
    await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
    const { agent: sa } = await loginAs("sa@test.com");
    expect((await sa.post(`/api/v1/admin/businesses/${s.businessId}/unsuspend`).send({})).body.error.code).toBe("business_closed");
    expect((await sa.post(`/api/v1/admin/businesses/${s.businessId}/suspend`).send({ reason: "tes" })).body.error.code).toBe("business_closed");

    // Owner sekarang boleh menghapus akunnya, dan boleh membuat business baru.
    expect((await s.owner.post("/api/v1/businesses").send({ name: "Usaha Baru" })).status).toBe(201);
    const del = await s.requestDeletion(s.owner, OWNER);
    expect(del.status).toBe(409); // "Usaha Baru" masih buka
    expect(del.body.error.fields.businesses.map((b: any) => b.name)).toEqual(["Usaha Baru"]);
  });

  it("OTP dipakai sekali; penutupan paralel hanya berhasil sekali", async () => {
    const s = await setup();
    const code = await otp(s.owner, OWNER, "BUSINESS_CLOSE");
    const results = await Promise.all([s.close({ otpCode: code }), s.close({ otpCode: code })]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    // Kalah antre: kode sudah terpakai (400) atau business sudah tertutup (404).
    expect([400, 404]).toContain(statuses[1]);
    expect(await prisma.auditLog.count({ where: { action: "business.close" } })).toBe(1);
  });
});

describe("retensi data pribadi", () => {
  it("nama pelanggan & IP audit lama dikosongkan, yang baru tetap", async () => {
    const s = await setup();
    await openShift(s.outletId);
    const kopi = (await s.owner.post(`${s.B}/products`).send({ name: "Kopi" })).body.data;
    await s.owner.put(`${s.O}/products/${kopi.id}/price`).send({ price: 20000 });
    const make = async () =>
      (await s.cashier.post(`${s.O}/orders`).send({ orderType: "TAKEAWAY", customerName: "Andi", items: [{ productId: kopi.id, quantity: 1 }] }))
        .body.data.id as string;
    const oldId = await make();
    const newId = await make();
    const old = new Date(Date.now() - (PERSONAL_DATA_RETENTION_DAYS + 1) * DAY);
    await prisma.order.update({ where: { id: oldId }, data: { createdAt: old } });
    const oldLog = await prisma.auditLog.create({
      data: { action: "tes.lama", entity: "X", ipAddress: "1.2.3.4", userAgent: "ua", createdAt: old },
    });
    const newLog = await prisma.auditLog.create({ data: { action: "tes.baru", entity: "X", ipAddress: "5.6.7.8" } });

    const r = await purgeExpiredPersonalData();
    expect(r.customerNames).toBe(1);
    expect(r.auditNetworkInfo).toBeGreaterThanOrEqual(1);

    expect((await prisma.order.findUniqueOrThrow({ where: { id: oldId } })).customerName).toBeNull();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: newId } })).customerName).toBe("Andi");
    expect(await prisma.auditLog.findUniqueOrThrow({ where: { id: oldLog.id } })).toMatchObject({ ipAddress: null, userAgent: null });
    expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: newLog.id } })).ipAddress).toBe("5.6.7.8");
  });
});
