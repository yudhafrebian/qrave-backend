import { prisma } from "../src/config/prisma";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

// Owner + business + 1 outlet + manager & kasir + 1 produk yang dijual di outlet.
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

  const product = await owner.post(`/api/v1/businesses/${businessId}/products`).send({ name: "Kopi Susu" });
  await manager.put(`/api/v1/outlets/${outletId}/products/${product.body.data.id}/price`).send({ price: 20000 });

  const O = `/api/v1/outlets/${outletId}`;
  return { owner, manager, cashier, businessId, outletId, O };
};

const publicTable = (qrToken: string) => agent().get(`/api/v1/public/tables/${qrToken}`);

describe("kelola meja", () => {
  it("MANAGER membuat meja: token QR acak + qrUrl; nama unik per outlet", async () => {
    const { manager, O } = await setup();
    const res = await manager.post(`${O}/tables`).send({ name: "Meja 1", capacity: 4 });
    expect(res.status).toBe(201);
    expect(res.body.data.qrToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(res.body.data.qrUrl).toBe(`http://localhost:3000/t/${res.body.data.qrToken}`);

    expect((await manager.post(`${O}/tables`).send({ name: "Meja 1" })).status).toBe(409);
  });

  it("CASHIER boleh melihat daftar meja, tidak boleh membuat / mengubah", async () => {
    const { manager, cashier, O } = await setup();
    const t = await manager.post(`${O}/tables`).send({ name: "Meja 1" });

    const list = await cashier.get(`${O}/tables`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect((await cashier.post(`${O}/tables`).send({ name: "Meja 2" })).status).toBe(403);
    expect((await cashier.patch(`${O}/tables/${t.body.data.id}`).send({ name: "X" })).status).toBe(403);
  });

  it("meja milik outlet lain → 404", async () => {
    const { owner, manager, businessId, O } = await setup();
    const other = await owner.post(`/api/v1/businesses/${businessId}/outlets`).send({ name: "Dua", code: "DUA" });
    const t = await owner.post(`/api/v1/outlets/${other.body.data.id}/tables`).send({ name: "Meja X" });
    expect((await manager.patch(`${O}/tables/${t.body.data.id}`).send({ name: "Y" })).status).toBe(404);
  });

  it("audit tidak menyimpan qrToken", async () => {
    const { manager, O } = await setup();
    await manager.post(`${O}/tables`).send({ name: "Meja 1" });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "table.create" } });
    expect(JSON.stringify(log.newValues)).not.toContain("qrToken");
  });
});

describe("publik: scan QR", () => {
  it("tanpa login → info outlet, meja, dan menu", async () => {
    const { manager, O } = await setup();
    const t = await manager.post(`${O}/tables`).send({ name: "Meja 1" });

    const res = await publicTable(t.body.data.qrToken);
    expect(res.status).toBe(200);
    expect(res.body.data.business.name).toBe("Kopi Senja");
    expect(res.body.data.outlet.name).toBe("Pusat");
    expect(res.body.data.table).toEqual({ id: t.body.data.id, name: "Meja 1" });
    expect(res.body.data.menu.categories[0].products[0]).toMatchObject({ name: "Kopi Susu", price: "20000" });
  });

  it("rotate QR: token lama langsung tidak berlaku", async () => {
    const { manager, O } = await setup();
    const t = await manager.post(`${O}/tables`).send({ name: "Meja 1" });
    const oldToken = t.body.data.qrToken as string;

    const rotated = await manager.post(`${O}/tables/${t.body.data.id}/rotate-qr`);
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.qrToken).not.toBe(oldToken);

    expect((await publicTable(oldToken)).status).toBe(404);
    expect((await publicTable(rotated.body.data.qrToken)).status).toBe(200);
  });

  it("meja nonaktif, outlet nonaktif, token asal → 404", async () => {
    const { owner, manager, businessId, outletId, O } = await setup();
    const t = await manager.post(`${O}/tables`).send({ name: "Meja 1" });
    const token = t.body.data.qrToken as string;

    expect((await publicTable("token-asal-tidak-ada-123")).status).toBe(404);
    expect((await publicTable("x")).status).toBe(404);

    await manager.patch(`${O}/tables/${t.body.data.id}`).send({ active: false });
    expect((await publicTable(token)).status).toBe(404);

    await manager.patch(`${O}/tables/${t.body.data.id}`).send({ active: true });
    await owner.patch(`/api/v1/businesses/${businessId}/outlets/${outletId}/status`).send({ active: false });
    expect((await publicTable(token)).status).toBe(404);
  });
});
