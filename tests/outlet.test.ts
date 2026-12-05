import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import {
  addOutletMember,
  createUser,
  resetDbWithPlans,
  setPlan,
} from "./helpers/db";
import { loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

const OUTLETS = "/api/v1/outlets";

// Owner (paket PRO supaya kuota tidak mengganggu) + 1 outlet + manager + kasir.
const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const biz = await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" });
  const businessId = biz.body.data.id as string;
  await setPlan(businessId, "PRO");

  const outlet = await owner.post(`/api/v1/businesses/${businessId}/outlets`).send({ name: "Pusat", code: "PST" });
  const outletId = outlet.body.data.id as string;

  const managerUser = await createUser({ email: "manager@test.com" });
  const cashierUser = await createUser({ email: "cashier@test.com" });
  await addOutletMember(outletId, managerUser.id, "MANAGER");
  await addOutletMember(outletId, cashierUser.id, "CASHIER");

  const { agent: manager } = await loginAs("manager@test.com");
  const { agent: cashier } = await loginAs("cashier@test.com");
  return { owner, manager, cashier, businessId, outletId };
};

describe("outlet detail & update", () => {
  it("semua staf bisa melihat detail + charge setting aktif", async () => {
    const { cashier, outletId } = await setup();
    const res = await cashier.get(`${OUTLETS}/${outletId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.myRole).toBe("CASHIER");
    expect(res.body.data.chargeSetting.taxMode).toBe("NONE");
  });

  it("hanya OWNER/ADMIN business yang boleh mengubah outlet", async () => {
    const { owner, manager, outletId } = await setup();
    expect((await manager.patch(`${OUTLETS}/${outletId}`).send({ name: "Baru" })).status).toBe(403);
    const ok = await owner.patch(`${OUTLETS}/${outletId}`).send({ name: "Baru" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.name).toBe("Baru");
  });
});

describe("outlet member", () => {
  it("MANAGER boleh menambah kasir, tidak boleh menambah MANAGER", async () => {
    const { manager, outletId } = await setup();
    await createUser({ email: "k2@test.com" });
    await createUser({ email: "m2@test.com" });
    const path = `${OUTLETS}/${outletId}/members`;

    expect((await manager.post(path).send({ email: "k2@test.com", role: "CASHIER" })).status).toBe(201);
    expect((await manager.post(path).send({ email: "m2@test.com", role: "MANAGER" })).status).toBe(403);
  });

  it("OWNER boleh menambah MANAGER", async () => {
    const { owner, outletId } = await setup();
    await createUser({ email: "m2@test.com" });
    const res = await owner.post(`${OUTLETS}/${outletId}/members`).send({ email: "m2@test.com", role: "MANAGER" });
    expect(res.status).toBe(201);
  });

  it("MANAGER tidak boleh mengubah/menghapus sesama MANAGER", async () => {
    const { manager, outletId } = await setup();
    const self = await prisma.outletMember.findFirstOrThrow({ where: { outletId, role: "MANAGER" } });
    const path = `${OUTLETS}/${outletId}/members/${self.id}`;
    expect((await manager.patch(path).send({ role: "CASHIER" })).status).toBe(403);
    expect((await manager.delete(path)).status).toBe(403);
  });

  it("MANAGER mengubah kasir jadi KITCHEN_STAFF lalu menghapusnya", async () => {
    const { manager, outletId } = await setup();
    const cashier = await prisma.outletMember.findFirstOrThrow({ where: { outletId, role: "CASHIER" } });
    const path = `${OUTLETS}/${outletId}/members/${cashier.id}`;

    const updated = await manager.patch(path).send({ role: "KITCHEN_STAFF" });
    expect(updated.status).toBe(200);
    expect(updated.body.data.role).toBe("KITCHEN_STAFF");
    expect((await manager.delete(path)).status).toBe(204);
  });

  it("CASHIER tidak boleh melihat daftar member", async () => {
    const { cashier, outletId } = await setup();
    expect((await cashier.get(`${OUTLETS}/${outletId}/members`)).status).toBe(403);
  });

  it("anggota business tidak perlu jadi anggota outlet → 409", async () => {
    const { owner, outletId } = await setup();
    const res = await owner.post(`${OUTLETS}/${outletId}/members`).send({ email: "owner@test.com", role: "CASHIER" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("already_business_member");
  });

  it("member id dari outlet lain → 404", async () => {
    const { manager, outletId } = await setup();
    const other = await createUser({ email: "x@test.com", role: Role.USER });
    const otherBiz = await prisma.business.create({ data: { name: "Lain", slug: "lain" } });
    const otherOutlet = await prisma.outlet.create({ data: { businessId: otherBiz.id, name: "Lain", code: "L" } });
    const m = await addOutletMember(otherOutlet.id, other.id, "CASHIER");
    expect((await manager.delete(`${OUTLETS}/${outletId}/members/${m.id}`)).status).toBe(404);
  });
});

describe("charge setting", () => {
  const body = {
    tax: { mode: "ADDED", name: "PB1", rate: 10 },
    serviceCharge: { mode: "INCLUDED", name: "Service", rate: 5.5 },
  };

  it("mengganti setting: yang lama ditutup, yang baru aktif, tidak tumpang tindih", async () => {
    const { manager, outletId } = await setup();
    const path = `${OUTLETS}/${outletId}/charge-setting`;

    const res = await manager.put(path).send(body);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ taxMode: "ADDED", taxName: "PB1", taxRate: "10", serviceChargeRate: "5.5" });

    const all = await prisma.outletChargeSetting.findMany({ where: { outletId }, orderBy: { effectiveFrom: "asc" } });
    expect(all).toHaveLength(2);
    expect(all.filter((s) => s.effectiveUntil === null)).toHaveLength(1);
    expect(all[0]!.effectiveUntil).not.toBeNull();

    const current = await manager.get(path);
    expect(current.body.data.id).toBe(res.body.data.id);
  });

  it("mode NONE mengosongkan nama & rate; mode lain wajib nama dan rate > 0", async () => {
    const { manager, outletId } = await setup();
    const path = `${OUTLETS}/${outletId}/charge-setting`;

    const none = await manager.put(path).send({
      tax: { mode: "NONE", name: "x", rate: 11 },
      serviceCharge: { mode: "NONE" },
    });
    expect(none.status).toBe(200);
    expect(none.body.data).toMatchObject({ taxName: null, taxRate: "0" });

    const bad = await manager.put(path).send({ tax: { mode: "ADDED", rate: 0 }, serviceCharge: { mode: "NONE" } });
    expect(bad.status).toBe(400);

    const decimals = await manager.put(path).send({ tax: { mode: "ADDED", name: "PB1", rate: 10.123 }, serviceCharge: { mode: "NONE" } });
    expect(decimals.status).toBe(400);
  });

  it("CASHIER boleh melihat tapi tidak boleh mengubah", async () => {
    const { cashier, outletId } = await setup();
    const path = `${OUTLETS}/${outletId}/charge-setting`;
    expect((await cashier.get(path)).status).toBe(200);
    expect((await cashier.put(path).send(body)).status).toBe(403);
  });
});
