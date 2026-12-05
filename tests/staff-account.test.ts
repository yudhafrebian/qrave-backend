import { prisma } from "../src/config/prisma";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";
import { emailsTo, extractToken, lastEmailTo } from "./helpers/mail";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

const NEW_PASSWORD = "password-staf-baru-123";

const setup = async (plan = "PRO") => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, plan);
  const outletId = (await owner.post(`/api/v1/businesses/${businessId}/outlets`).send({ name: "Pusat", code: "PST" }))
    .body.data.id as string;
  const O = `/api/v1/outlets/${outletId}`;
  return { owner, businessId, outletId, O };
};

describe("tambah staf dengan email yang belum terdaftar", () => {
  it("akun dibuat tanpa password, email aktivasi terkirim, staf membuat password lalu login", async () => {
    const s = await setup();
    const res = await s.owner
      .post(`${s.O}/members`)
      .send({ email: "Kasir.Baru@Test.com", name: "Kasir Baru", role: "CASHIER" });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      role: "CASHIER",
      accountCreated: true,
      user: { email: "kasir.baru@test.com", name: "Kasir Baru", emailVerifiedAt: null },
    });

    const user = await prisma.user.findUniqueOrThrow({ where: { email: "kasir.baru@test.com" } });
    expect(user.passwordHash).toBeNull();
    expect(user.emailVerifiedAt).toBeNull();

    // Belum bisa login sebelum membuat password.
    const before = await agent().post("/api/v1/auth/login").send({ email: "kasir.baru@test.com", password: NEW_PASSWORD });
    expect(before.status).toBe(401);

    const mail = lastEmailTo("kasir.baru@test.com");
    expect(mail.text).toContain("Kasir");
    expect(mail.text).toContain("Pusat");
    expect(mail.text).toContain("/set-password?token=");

    const set = await agent()
      .post("/api/v1/auth/reset-password")
      .send({ token: extractToken(mail), newPassword: NEW_PASSWORD });
    expect(set.status).toBe(200);
    // Tidak ada email "password diganti" untuk pembuatan password pertama.
    expect(emailsTo("kasir.baru@test.com")).toHaveLength(1);

    const { agent: cashier } = await loginAs("kasir.baru@test.com", NEW_PASSWORD);
    expect((await cashier.get(s.O)).status).toBe(200);
    const members = await s.owner.get(`${s.O}/members`);
    expect(members.body.data[0].user.emailVerifiedAt).not.toBeNull();
  });

  it("tanpa nama → 400 name required_for_new_account", async () => {
    const s = await setup();
    const res = await s.owner.post(`${s.O}/members`).send({ email: "baru@test.com", role: "CASHIER" });
    expect(res.status).toBe(400);
    expect(res.body.error.fields.name).toEqual(["required_for_new_account"]);
    expect(await prisma.user.count({ where: { email: "baru@test.com" } })).toBe(0);
  });

  it("kuota paket habis → 403 dan akun TIDAK ikut dibuat", async () => {
    const s = await setup("FREE"); // maks 2 user: owner + 1
    expect(
      (await s.owner.post(`${s.O}/members`).send({ email: "a@test.com", name: "A", role: "CASHIER" })).status,
    ).toBe(201);
    const res = await s.owner.post(`${s.O}/members`).send({ email: "b@test.com", name: "B", role: "CASHIER" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("plan_limit_reached");
    expect(await prisma.user.count({ where: { email: "b@test.com" } })).toBe(0);
    expect(emailsTo("b@test.com")).toHaveLength(0);
  });

  it("manager tidak boleh membuat akun MANAGER", async () => {
    const s = await setup();
    const manager = await createUser({ email: "manager@test.com" });
    await addOutletMember(s.outletId, manager.id, "MANAGER");
    const { agent: m } = await loginAs("manager@test.com");
    const res = await m.post(`${s.O}/members`).send({ email: "m2@test.com", name: "M2", role: "MANAGER" });
    expect(res.status).toBe(403);
    expect(await prisma.user.count({ where: { email: "m2@test.com" } })).toBe(0);
  });
});

describe("tambah staf dengan email yang sudah terdaftar", () => {
  it("langsung jadi anggota, nama tidak diubah, tidak ada email aktivasi", async () => {
    const s = await setup();
    await createUser({ email: "lama@test.com", name: "Nama Asli" });
    const res = await s.owner.post(`${s.O}/members`).send({ email: "lama@test.com", name: "Lain", role: "KITCHEN_STAFF" });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ accountCreated: false, user: { name: "Nama Asli" } });
    expect(emailsTo("lama@test.com")).toHaveLength(0);
  });

  it("akun nonaktif → 404", async () => {
    const s = await setup();
    await createUser({ email: "off@test.com", active: false });
    const res = await s.owner.post(`${s.O}/members`).send({ email: "off@test.com", role: "CASHIER" });
    expect(res.status).toBe(404);
  });
});

describe("POST /outlets/:id/members/:memberId/resend-setup", () => {
  it("kirim ulang → link lama mati; jeda 1 menit (429); setelah aktif → 409", async () => {
    const s = await setup();
    const memberId = (
      await s.owner.post(`${s.O}/members`).send({ email: "kasir@test.com", name: "Kasir", role: "CASHIER" })
    ).body.data.id;
    const oldToken = extractToken(lastEmailTo("kasir@test.com"));

    // Token pertama dibuat barusan → masih dalam jeda.
    expect((await s.owner.post(`${s.O}/members/${memberId}/resend-setup`)).status).toBe(429);

    await prisma.verificationToken.updateMany({ data: { createdAt: new Date(Date.now() - 2 * 60_000) } });
    expect((await s.owner.post(`${s.O}/members/${memberId}/resend-setup`)).status).toBe(204);
    const newToken = extractToken(lastEmailTo("kasir@test.com"));
    expect(newToken).not.toBe(oldToken);

    const old = await agent().post("/api/v1/auth/reset-password").send({ token: oldToken, newPassword: NEW_PASSWORD });
    expect(old.status).toBe(400);
    const ok = await agent().post("/api/v1/auth/reset-password").send({ token: newToken, newPassword: NEW_PASSWORD });
    expect(ok.status).toBe(200);

    const again = await s.owner.post(`${s.O}/members/${memberId}/resend-setup`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("account_already_active");
  });

  it("member outlet lain → 404; kasir tidak boleh → 403", async () => {
    const s = await setup();
    const cashier = await createUser({ email: "c@test.com" });
    const member = await addOutletMember(s.outletId, cashier.id, "CASHIER");
    const { agent: c } = await loginAs("c@test.com");
    expect((await c.post(`${s.O}/members/${member.id}/resend-setup`)).status).toBe(403);
    expect((await s.owner.post(`${s.O}/members/${crypto.randomUUID()}/resend-setup`)).status).toBe(404);
  });
});
