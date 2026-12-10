import express from "express";
import request from "supertest";
import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { signAccessToken } from "../src/lib/token";
import { errorHandler } from "../src/middlewares/errorHandler";
import { requireAuth } from "../src/middlewares/requireAuth";
import { loadBusinessContext } from "../src/middlewares/tenant";
import { requireFeature } from "../src/middlewares/requireFeature";
import { FEATURES } from "../src/modules/plan/plan.constants";
import { addInterval } from "../src/modules/plan/plan.service";
import { createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

const createBusinessAs = async (email: string) => {
  await createUser({ email });
  const { agent: a } = await loginAs(email);
  const res = await a.post("/api/v1/businesses").send({ name: "Kopi Senja" });
  return { agent: a, businessId: res.body.data.id as string };
};

describe("GET /plans", () => {
  it("publik, berisi 3 paket beserta harga & fitur", async () => {
    const res = await agent().get("/api/v1/plans");
    expect(res.status).toBe(200);
    expect(res.body.data.map((p: { code: string }) => p.code)).toEqual(["FREE", "BASIC", "PRO"]);
    const basic = res.body.data[1];
    expect(basic.features.kds).toBe(true);
    expect(basic.prices.map((p: { interval: string }) => p.interval)).toEqual(["MONTHLY", "YEARLY"]);
  });
});

describe("requireFeature", () => {
  const app = express();
  app.get("/b/:businessId/kds", requireAuth, loadBusinessContext, requireFeature("kds"), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);

  it("FREE → 403 plan_feature_unavailable, BASIC → 200", async () => {
    const { businessId } = await createBusinessAs("owner@test.com");
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: "owner@test.com" } });
    const auth = { Authorization: `Bearer ${signAccessToken(owner.id)}` };

    const denied = await request(app).get(`/b/${businessId}/kds`).set(auth);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("plan_feature_unavailable");

    await setPlan(businessId, "BASIC");
    expect((await request(app).get(`/b/${businessId}/kds`).set(auth)).status).toBe(200);
  });
});

describe("POST /admin/businesses/:id/subscription", () => {
  it("super admin mengganti FREE → BASIC; hanya satu subscription aktif", async () => {
    const { agent: owner, businessId } = await createBusinessAs("owner@test.com");
    await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
    const { agent: sa } = await loginAs("sa@test.com");

    const res = await sa
      .post(`/api/v1/admin/businesses/${businessId}/subscription`)
      .send({ mode: "COMPLIMENTARY", planCode: "basic", interval: "YEARLY", reason: "Uji coba mitra" });
    expect(res.status).toBe(201);
    expect(res.body.data.currentPeriodEnd).not.toBeNull();

    const subs = await prisma.subscription.findMany({ where: { businessId }, include: { plan: true } });
    expect(subs.filter((s) => s.status === "ACTIVE").map((s) => s.plan.code)).toEqual(["BASIC"]);
    expect(subs.find((s) => s.plan.code === "FREE")!.status).toBe("CANCELLED");

    const detail = await owner.get(`/api/v1/businesses/${businessId}`);
    expect(detail.body.data.entitlement.limits.maxUsers).toBe(5);
  });

  it("bukan super admin → 403, paket tidak ada → 404", async () => {
    const { agent: owner, businessId } = await createBusinessAs("owner@test.com");
    const path = `/api/v1/admin/businesses/${businessId}/subscription`;
    expect((await owner.post(path).send({ mode: "COMPLIMENTARY", planCode: "PRO", interval: "MONTHLY", reason: "Uji coba" })).status).toBe(403);

    await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
    const { agent: sa } = await loginAs("sa@test.com");
    expect((await sa.post(path).send({ mode: "COMPLIMENTARY", planCode: "GOLD", interval: "MONTHLY", reason: "Uji coba" })).status).toBe(404);
  });
});

describe("addInterval", () => {
  const at = (iso: string) => new Date(iso);
  it("bulanan: tanggal yang tidak ada dibulatkan ke akhir bulan, jam tetap", () => {
    expect(addInterval(at("2027-01-10T05:00:00Z"), "MONTHLY")).toEqual(at("2027-02-10T05:00:00Z"));
    expect(addInterval(at("2027-01-31T05:00:00Z"), "MONTHLY")).toEqual(at("2027-02-28T05:00:00Z"));
    expect(addInterval(at("2028-01-31T05:00:00Z"), "MONTHLY")).toEqual(at("2028-02-29T05:00:00Z"));
    expect(addInterval(at("2027-03-31T05:00:00Z"), "MONTHLY")).toEqual(at("2027-04-30T05:00:00Z"));
    expect(addInterval(at("2026-12-31T05:00:00Z"), "MONTHLY")).toEqual(at("2027-01-31T05:00:00Z"));
  });

  it("tahunan: 29 Feb → 28 Feb tahun berikutnya", () => {
    expect(addInterval(at("2028-02-29T05:00:00Z"), "YEARLY")).toEqual(at("2029-02-28T05:00:00Z"));
    expect(addInterval(at("2027-06-15T05:00:00Z"), "YEARLY")).toEqual(at("2028-06-15T05:00:00Z"));
  });
});

describe("fitur paket", () => {
  it("penarikan dana bukan fitur paket (saldo tetap bisa ditarik walau paket turun)", () => {
    expect(FEATURES).not.toContain("withdrawal");
  });
});
