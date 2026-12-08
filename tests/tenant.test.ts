import express from "express";
import request from "supertest";
import { prisma } from "../src/config/prisma";
import { signAccessToken } from "../src/lib/token";
import { errorHandler } from "../src/middlewares/errorHandler";
import { requireAuth } from "../src/middlewares/requireAuth";
import {
  loadBusinessContext,
  loadOutletContext,
  requireBusinessRole,
  requireOutletRole,
} from "../src/middlewares/tenant";
import {
  addOutletMember,
  createBusiness,
  createOutlet,
  createUser,
  resetDb,
} from "./helpers/db";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const app = express();
app.get(
  "/businesses/:businessId",
  requireAuth,
  loadBusinessContext,
  (req, res) => {
    res.json({ business: req.business });
  },
);
app.get(
  "/businesses/:businessId/owner-only",
  requireAuth,
  loadBusinessContext,
  requireBusinessRole("OWNER"),
  (_req, res) => res.json({ ok: true }),
);
app.get(
  "/outlets/:outletId/manager-only",
  requireAuth,
  loadOutletContext,
  requireOutletRole("MANAGER"),
  (req, res) =>
    res.json({ outlet: req.outlet, business: req.business ?? null }),
);
app.use(errorHandler);

const as = (userId: string) => ({
  Authorization: `Bearer ${signAccessToken(userId)}`,
});

const setup = async () => {
  const ownerA = await createUser({ email: "owner-a@test.com" });
  const ownerB = await createUser({ email: "owner-b@test.com" });
  const cashier = await createUser({ email: "cashier@test.com" });
  const manager = await createUser({ email: "manager@test.com" });
  const businessA = await createBusiness(ownerA.id);
  const businessB = await createBusiness(ownerB.id);
  const outletA = await createOutlet(businessA.id);
  const outletB = await createOutlet(businessB.id);
  await addOutletMember(outletA.id, cashier.id, "CASHIER");
  await addOutletMember(outletA.id, manager.id, "MANAGER");
  return {
    ownerA,
    ownerB,
    cashier,
    manager,
    businessA,
    businessB,
    outletA,
    outletB,
  };
};

describe("loadBusinessContext", () => {
  it("anggota → 200 dengan role", async () => {
    const { ownerA, businessA } = await setup();
    const res = await request(app)
      .get(`/businesses/${businessA.id}`)
      .set(as(ownerA.id));
    expect(res.status).toBe(200);
    expect(res.body.business).toEqual({ id: businessA.id, role: "OWNER" });
  });

  it("business milik orang lain → 404, bukan 403", async () => {
    const { ownerA, businessB } = await setup();
    expect(
      (await request(app).get(`/businesses/${businessB.id}`).set(as(ownerA.id)))
        .status,
    ).toBe(404);
  });

  it("id bukan UUID → 404, business disuspend → 403 business_suspended untuk anggotanya", async () => {
    const { ownerA, businessA } = await setup();
    expect(
      (await request(app).get("/businesses/abc").set(as(ownerA.id))).status,
    ).toBe(404);
    await prisma.business.update({
      where: { id: businessA.id },
      data: { active: false },
    });
    const res = await request(app).get(`/businesses/${businessA.id}`).set(as(ownerA.id));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("business_suspended");
  });

  it("tanpa login → 401", async () => {
    const { businessA } = await setup();
    expect((await request(app).get(`/businesses/${businessA.id}`)).status).toBe(
      401,
    );
  });

  it("requireBusinessRole: ADMIN ke endpoint OWNER → 403", async () => {
    const { businessA } = await setup();
    const admin = await createUser({ email: "admin@test.com" });
    await prisma.businessMember.create({
      data: { businessId: businessA.id, userId: admin.id, role: "ADMIN" },
    });
    expect(
      (
        await request(app)
          .get(`/businesses/${businessA.id}/owner-only`)
          .set(as(admin.id))
      ).status,
    ).toBe(403);
  });
});

describe("loadOutletContext + requireOutletRole", () => {
  const path = (outletId: string) => `/outlets/${outletId}/manager-only`;

  it("MANAGER outlet → 200", async () => {
    const { manager, outletA } = await setup();
    const res = await request(app).get(path(outletA.id)).set(as(manager.id));
    expect(res.status).toBe(200);
    expect(res.body.outlet.role).toBe("MANAGER");
    expect(res.body.business).toBeNull();
  });

  it("CASHIER ke endpoint MANAGER → 403", async () => {
    const { cashier, outletA } = await setup();
    expect(
      (await request(app).get(path(outletA.id)).set(as(cashier.id))).status,
    ).toBe(403);
  });

  it("OWNER business lolos walau bukan OutletMember", async () => {
    const { ownerA, businessA, outletA } = await setup();
    const res = await request(app).get(path(outletA.id)).set(as(ownerA.id));
    expect(res.status).toBe(200);
    expect(res.body.outlet.role).toBeNull();
    expect(res.body.business).toEqual({ id: businessA.id, role: "OWNER" });
  });

  it("owner business lain → 404", async () => {
    const { ownerB, outletA } = await setup();
    expect(
      (await request(app).get(path(outletA.id)).set(as(ownerB.id))).status,
    ).toBe(404);
  });

  it("outlet nonaktif → 404", async () => {
    const { manager, outletA } = await setup();
    await prisma.outlet.update({
      where: { id: outletA.id },
      data: { active: false },
    });
    expect(
      (await request(app).get(path(outletA.id)).set(as(manager.id))).status,
    ).toBe(404);
  });
});
