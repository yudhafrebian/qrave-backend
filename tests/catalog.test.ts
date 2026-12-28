import type TestAgent from "supertest/lib/agent";
import { prisma } from "../src/config/prisma";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

type Agent = TestAgent;

// Owner + business (PRO) + 1 outlet + manager & kasir outlet.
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

  const B = `/api/v1/businesses/${businessId}`;
  const O = `/api/v1/outlets/${outletId}`;
  return { owner, manager, cashier, businessId, outletId, B, O };
};

// Business kedua milik orang lain, untuk uji lintas tenant.
const otherBusiness = async () => {
  await createUser({ email: "other@test.com" });
  const { agent: other } = await loginAs("other@test.com");
  const biz = await other.post("/api/v1/businesses").send({ name: "Lain" });
  const B2 = `/api/v1/businesses/${biz.body.data.id}`;
  const category = await other.post(`${B2}/categories`).send({ name: "Lain" });
  const product = await other.post(`${B2}/products`).send({ name: "Produk Lain" });
  const group = await other.post(`${B2}/modifier-groups`).send({ name: "Lain" });
  return {
    other,
    B2,
    categoryId: category.body.data.id as string,
    productId: product.body.data.id as string,
    groupId: group.body.data.id as string,
  };
};

const createProduct = (owner: Agent, B: string, body: Record<string, unknown>) =>
  owner.post(`${B}/products`).send(body);

describe("category", () => {
  it("CRUD + nama unik per business + hanya OWNER/ADMIN", async () => {
    const { owner, manager, B } = await setup();

    const created = await owner.post(`${B}/categories`).send({ name: "Kopi", sortOrder: 1 });
    expect(created.status).toBe(201);
    expect((await owner.post(`${B}/categories`).send({ name: "Kopi" })).status).toBe(409);

    const updated = await owner.patch(`${B}/categories/${created.body.data.id}`).send({ active: false });
    expect(updated.body.data.active).toBe(false);

    expect((await owner.get(`${B}/categories`)).body.data).toHaveLength(1);
    // Staf outlet bukan anggota business → 404 di route business.
    expect((await manager.get(`${B}/categories`)).status).toBe(404);
  });
});

describe("product", () => {
  it("create dengan kategori, list + search + pagination, detail", async () => {
    const { owner, B } = await setup();
    const cat = await owner.post(`${B}/categories`).send({ name: "Kopi" });
    const res = await createProduct(owner, B, { name: "Kopi Susu", sku: "ks-01", categoryId: cat.body.data.id });
    expect(res.status).toBe(201);
    expect(res.body.data.sku).toBe("KS-01");
    await createProduct(owner, B, { name: "Teh Manis" });

    const list = await owner.get(`${B}/products?search=kopi&pageSize=10`);
    expect(list.body.data.map((p: { name: string }) => p.name)).toEqual(["Kopi Susu"]);
    expect(list.body.meta).toMatchObject({ page: 1, pageSize: 10, total: 1 });

    const detail = await owner.get(`${B}/products/${res.body.data.id}`);
    expect(detail.body.data.category.name).toBe("Kopi");
    expect(detail.body.data.variants).toEqual([]);
  });

  it("kategori milik business lain → 400 invalid_reference; SKU duplikat → 409", async () => {
    const { owner, B } = await setup();
    const other = await otherBusiness();

    const bad = await createProduct(owner, B, { name: "X", categoryId: other.categoryId });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_reference");

    await createProduct(owner, B, { name: "A", sku: "SAMA" });
    expect((await createProduct(owner, B, { name: "B", sku: "sama" })).status).toBe(409);
  });

  it("produk business lain → 404", async () => {
    const { owner, B } = await setup();
    const other = await otherBusiness();
    expect((await owner.get(`${B}/products/${other.productId}`)).status).toBe(404);
    expect((await owner.patch(`${B}/products/${other.productId}`).send({ name: "Hack" })).status).toBe(404);
  });
});

describe("variant", () => {
  it("create + nama unik per produk + update", async () => {
    const { owner, B } = await setup();
    const p = await createProduct(owner, B, { name: "Kopi Susu" });
    const path = `${B}/products/${p.body.data.id}/variants`;

    const v = await owner.post(path).send({ name: "Large" });
    expect(v.status).toBe(201);
    expect((await owner.post(path).send({ name: "Large" })).status).toBe(409);

    const updated = await owner.patch(`${path}/${v.body.data.id}`).send({ name: "Besar" });
    expect(updated.body.data.name).toBe("Besar");
  });
});

describe("modifier group & option", () => {
  it("required diturunkan dari minSelection; min > max → 400 (create & update)", async () => {
    const { owner, B } = await setup();
    const path = `${B}/modifier-groups`;

    expect((await owner.post(path).send({ name: "Gula", minSelection: 2, maxSelection: 1 })).status).toBe(400);

    const g = await owner.post(path).send({ name: "Gula", minSelection: 1, maxSelection: 1 });
    expect(g.status).toBe(201);
    expect(g.body.data.required).toBe(true);

    // Partial: hanya kirim minSelection → dibandingkan dengan maxSelection lama (1).
    expect((await owner.patch(`${path}/${g.body.data.id}`).send({ minSelection: 3 })).status).toBe(400);

    const relaxed = await owner.patch(`${path}/${g.body.data.id}`).send({ minSelection: 0 });
    expect(relaxed.body.data.required).toBe(false);
  });

  it("option: create, harga desimal maks 2, update", async () => {
    const { owner, B } = await setup();
    const g = await owner.post(`${B}/modifier-groups`).send({ name: "Topping", maxSelection: 3 });
    const path = `${B}/modifier-groups/${g.body.data.id}/options`;

    const opt = await owner.post(path).send({ name: "Boba", priceAdjustment: 5000 });
    expect(opt.status).toBe(201);
    expect(opt.body.data.priceAdjustment).toBe("5000");
    expect((await owner.post(path).send({ name: "X", priceAdjustment: 1.234 })).status).toBe(400);

    const updated = await owner.patch(`${path}/${opt.body.data.id}`).send({ priceAdjustment: 6000 });
    expect(updated.body.data.priceAdjustment).toBe("6000");
  });

  it("pasang modifier group ke produk sesuai urutan; group business lain → 400", async () => {
    const { owner, B } = await setup();
    const other = await otherBusiness();
    const p = await createProduct(owner, B, { name: "Kopi Susu" });
    const g1 = await owner.post(`${B}/modifier-groups`).send({ name: "Gula" });
    const g2 = await owner.post(`${B}/modifier-groups`).send({ name: "Es" });
    const path = `${B}/products/${p.body.data.id}/modifier-groups`;

    const res = await owner.put(path).send({ modifierGroupIds: [g2.body.data.id, g1.body.data.id] });
    expect(res.status).toBe(200);
    expect(res.body.data.modifierGroups.map((m: { modifierGroup: { name: string } }) => m.modifierGroup.name)).toEqual([
      "Es",
      "Gula",
    ]);

    const bad = await owner.put(path).send({ modifierGroupIds: [g1.body.data.id, other.groupId] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.fields.modifierGroupIds).toEqual([other.groupId]);
  });
});

describe("harga per outlet", () => {
  it("MANAGER boleh set harga, CASHIER tidak; upsert", async () => {
    const { owner, manager, cashier, B, O } = await setup();
    const p = await createProduct(owner, B, { name: "Kopi Susu" });
    const path = `${O}/products/${p.body.data.id}/price`;

    expect((await cashier.put(path).send({ price: 20000 })).status).toBe(403);
    const first = await manager.put(path).send({ price: 20000 });
    expect(first.status).toBe(200);
    expect(first.body.data.price).toBe("20000");

    const second = await manager.put(path).send({ price: 22000, active: false });
    expect(second.body.data).toMatchObject({ id: first.body.data.id, price: "22000", active: false });
  });

  it("produk / varian business lain → 404", async () => {
    const { manager, O } = await setup();
    const other = await otherBusiness();
    const v = await other.other.post(`${other.B2}/products/${other.productId}/variants`).send({ name: "L" });

    expect((await manager.put(`${O}/products/${other.productId}/price`).send({ price: 1 })).status).toBe(404);
    expect((await manager.put(`${O}/variants/${v.body.data.id}/price`).send({ price: 1 })).status).toBe(404);
  });

  it("daftar kelola harga menampilkan produk yang belum diberi harga", async () => {
    const { owner, manager, B, O } = await setup();
    await createProduct(owner, B, { name: "Kopi Susu" });
    const res = await manager.get(`${O}/products`);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].outletPrices).toEqual([]);
  });
});

describe("menu outlet", () => {
  it("hanya produk yang dijual di outlet; varian & modifier ikut; dikelompokkan per kategori", async () => {
    const { owner, manager, cashier, B, O } = await setup();
    const kopi = await owner.post(`${B}/categories`).send({ name: "Kopi", sortOrder: 1 });
    const hidden = await owner.post(`${B}/categories`).send({ name: "Musiman" });
    await owner.patch(`${B}/categories/${hidden.body.data.id}`).send({ active: false });

    // 1. Produk biasa, berkategori, ada modifier.
    const kopiSusu = await createProduct(owner, B, { name: "Kopi Susu", categoryId: kopi.body.data.id });
    const gula = await owner.post(`${B}/modifier-groups`).send({ name: "Gula", minSelection: 1 });
    await owner.post(`${B}/modifier-groups/${gula.body.data.id}/options`).send({ name: "Normal" });
    const kosong = await owner.post(`${B}/modifier-groups`).send({ name: "Tanpa opsi" });
    await owner
      .put(`${B}/products/${kopiSusu.body.data.id}/modifier-groups`)
      .send({ modifierGroupIds: [gula.body.data.id, kosong.body.data.id] });
    await manager.put(`${O}/products/${kopiSusu.body.data.id}/price`).send({ price: 20000 });

    // 2. Produk bervarian: hanya varian yang diberi harga yang tampil.
    const latte = await createProduct(owner, B, { name: "Latte" });
    const reg = await owner.post(`${B}/products/${latte.body.data.id}/variants`).send({ name: "Regular", sortOrder: 1 });
    await owner.post(`${B}/products/${latte.body.data.id}/variants`).send({ name: "Large", sortOrder: 2 });
    await manager.put(`${O}/products/${latte.body.data.id}/price`).send({ price: 0 });
    await manager.put(`${O}/variants/${reg.body.data.id}/price`).send({ price: 25000 });

    // 3. Produk bervarian tanpa harga varian → tidak tampil.
    const mocha = await createProduct(owner, B, { name: "Mocha" });
    await owner.post(`${B}/products/${mocha.body.data.id}/variants`).send({ name: "Regular" });
    await manager.put(`${O}/products/${mocha.body.data.id}/price`).send({ price: 0 });

    // 4. Belum diberi harga di outlet → tidak tampil.
    await createProduct(owner, B, { name: "Teh" });

    // 5. Kategori nonaktif → tidak tampil.
    const musiman = await createProduct(owner, B, { name: "Es Kelapa", categoryId: hidden.body.data.id });
    await manager.put(`${O}/products/${musiman.body.data.id}/price`).send({ price: 15000 });

    // 6. Dinonaktifkan di outlet → tidak tampil.
    const roti = await createProduct(owner, B, { name: "Roti" });
    await manager.put(`${O}/products/${roti.body.data.id}/price`).send({ price: 10000, active: false });

    const res = await cashier.get(`${O}/menu`);
    expect(res.status).toBe(200);
    const sections = res.body.data.categories;
    expect(sections.map((s: { name: string }) => s.name)).toEqual(["Kopi", "Lainnya"]);

    const [kopiSection, lainnya] = sections;
    expect(kopiSection.products).toHaveLength(1);
    expect(kopiSection.products[0]).toMatchObject({ name: "Kopi Susu", price: "20000", variants: [] });
    expect(kopiSection.products[0].modifierGroups).toHaveLength(1);
    expect(kopiSection.products[0].modifierGroups[0]).toMatchObject({ name: "Gula", required: true });

    expect(lainnya.id).toBeNull();
    expect(lainnya.products.map((p: { name: string }) => p.name)).toEqual(["Latte"]);
    expect(lainnya.products[0].price).toBeNull();
    expect(lainnya.products[0].variants).toEqual([{ id: reg.body.data.id, name: "Regular", price: "25000", soldOut: false, stock: null }]);
  });
});
