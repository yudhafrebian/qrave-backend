import { prisma } from "../src/config/prisma";
import { createUser, resetDbWithPlans } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

const BUSINESSES = "/api/v1/businesses";

// Owner login + buat business lewat API.
const setupOwner = async () => {
  await createUser({ email: "owner@test.com", name: "Owner" });
  const { agent: owner } = await loginAs("owner@test.com");
  const res = await owner.post(BUSINESSES).send({ name: "Kopi Senja" });
  expect(res.status).toBe(201);
  return { owner, businessId: res.body.data.id as string };
};

describe("POST /businesses", () => {
  it("membuat business + OWNER + subscription FREE + audit", async () => {
    const { businessId } = await setupOwner();

    const member = await prisma.businessMember.findFirstOrThrow({ where: { businessId } });
    expect(member.role).toBe("OWNER");

    const subs = await prisma.subscription.findMany({ where: { businessId }, include: { plan: true } });
    expect(subs).toHaveLength(1);
    expect(subs[0]!.status).toBe("ACTIVE");
    expect(subs[0]!.plan.code).toBe("FREE");
    expect(subs[0]!.currentPeriodEnd).toBeNull();

    expect(await prisma.auditLog.count({ where: { action: "business.create" } })).toBe(1);
  });

  it("validasi nama & wajib login", async () => {
    await createUser({ email: "owner@test.com" });
    expect((await agent().post(BUSINESSES).send({ name: "Kopi" })).status).toBe(401);

    const { agent: owner } = await loginAs("owner@test.com");
    expect((await owner.post(BUSINESSES).send({ name: "" })).status).toBe(400);
  });
});

describe("GET /businesses & detail", () => {
  it("list milik saya + detail berisi entitlement", async () => {
    const { owner, businessId } = await setupOwner();

    const list = await owner.get(BUSINESSES);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ id: businessId, role: "OWNER" });

    const detail = await owner.get(`${BUSINESSES}/${businessId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.myRole).toBe("OWNER");
    expect(detail.body.data.entitlement.plan.code).toBe("FREE");
    expect(detail.body.data.entitlement.limits).toEqual({ maxOutlets: 1, maxUsers: 2 });
  });

  it("user lain tidak bisa melihat business → 404", async () => {
    const { businessId } = await setupOwner();
    await createUser({ email: "other@test.com" });
    const { agent: other } = await loginAs("other@test.com");
    expect((await other.get(`${BUSINESSES}/${businessId}`)).status).toBe(404);
  });
});

describe("business member", () => {
  it("OWNER menambah ADMIN; ADMIN tidak boleh menambah member", async () => {
    const { owner, businessId } = await setupOwner();
    await createUser({ email: "admin@test.com" });

    const res = await owner.post(`${BUSINESSES}/${businessId}/members`).send({ email: "admin@test.com" });
    expect(res.status).toBe(201);
    expect(res.body.data.role).toBe("ADMIN");

    const { agent: admin } = await loginAs("admin@test.com");
    await createUser({ email: "x@test.com" });
    expect((await admin.post(`${BUSINESSES}/${businessId}/members`).send({ email: "x@test.com" })).status).toBe(403);
  });

  it("email belum terdaftar → 404, sudah anggota → 409", async () => {
    const { owner, businessId } = await setupOwner();
    const path = `${BUSINESSES}/${businessId}/members`;
    expect((await owner.post(path).send({ email: "nobody@test.com" })).status).toBe(404);
    expect((await owner.post(path).send({ email: "owner@test.com" })).status).toBe(409);
  });

  it("kuota user paket FREE (max 2)", async () => {
    const { owner, businessId } = await setupOwner();
    await createUser({ email: "a@test.com" });
    await createUser({ email: "b@test.com" });
    const path = `${BUSINESSES}/${businessId}/members`;

    expect((await owner.post(path).send({ email: "a@test.com" })).status).toBe(201);
    const res = await owner.post(path).send({ email: "b@test.com" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("plan_limit_reached");
  });

  it("OWNER tidak bisa dihapus", async () => {
    const { owner, businessId } = await setupOwner();
    const member = await prisma.businessMember.findFirstOrThrow({ where: { businessId } });
    const res = await owner.delete(`${BUSINESSES}/${businessId}/members/${member.id}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("cannot_remove_owner");
  });
});

describe("outlet dari konteks business", () => {
  const outletBody = { name: "Outlet Pusat", code: "pst-01" };

  it("membuat outlet + saldo 0 + charge setting default", async () => {
    const { owner, businessId } = await setupOwner();
    const res = await owner.post(`${BUSINESSES}/${businessId}/outlets`).send(outletBody);
    expect(res.status).toBe(201);
    expect(res.body.data.code).toBe("PST-01");
    expect(res.body.data.timezone).toBe("Asia/Jakarta");

    const outletId = res.body.data.id as string;
    expect(await prisma.outletBalance.count({ where: { outletId } })).toBe(1);
    const setting = await prisma.outletChargeSetting.findFirstOrThrow({ where: { outletId } });
    expect(setting.taxMode).toBe("NONE");
  });

  it("kuota outlet FREE (max 1); nonaktif tidak dihitung; aktif lagi dicek kuota", async () => {
    const { owner, businessId } = await setupOwner();
    const path = `${BUSINESSES}/${businessId}/outlets`;

    const first = await owner.post(path).send(outletBody);
    const second = await owner.post(path).send({ name: "Outlet Dua", code: "DUA" });
    expect(second.status).toBe(403);
    expect(second.body.error.code).toBe("plan_limit_reached");

    // Nonaktifkan outlet pertama → boleh buat outlet baru.
    const off = await owner.patch(`${path}/${first.body.data.id}/status`).send({ active: false });
    expect(off.status).toBe(200);
    expect((await owner.post(path).send({ name: "Outlet Dua", code: "DUA" })).status).toBe(201);

    // Aktifkan lagi outlet pertama → melebihi kuota.
    const on = await owner.patch(`${path}/${first.body.data.id}/status`).send({ active: true });
    expect(on.status).toBe(403);
  });

  it("kode outlet duplikat → 409, timezone tidak valid → 400", async () => {
    const { owner, businessId } = await setupOwner();
    const path = `${BUSINESSES}/${businessId}/outlets`;
    await owner.post(path).send(outletBody);
    const first = await prisma.outlet.findFirstOrThrow();
    await prisma.outlet.update({ where: { id: first.id }, data: { active: false } });

    expect((await owner.post(path).send(outletBody)).status).toBe(409);
    expect((await owner.post(path).send({ ...outletBody, code: "X1", timezone: "Mars/Base" })).status).toBe(400);
  });
});
