import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type Socket } from "socket.io-client";
import { app } from "../src/app";
import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { trySendMail } from "../src/lib/mailer";
import { signAccessToken } from "../src/lib/token";
import { runSubscriptionJobs } from "../src/modules/plan/subscription.job";
import { closeRealtime, initRealtime } from "../src/realtime/socket";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { agent, loginAs } from "./helpers/http";

const mail = jest.mocked(trySendMail);
const A = "/api/v1/admin";
const DAY = 24 * 60 * 60 * 1000;

let server: HttpServer;
let url: string;
const sockets: Socket[] = [];

beforeAll(async () => {
  server = createServer(app);
  initRealtime(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  url = `http://localhost:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  await resetDbWithPlans();
  mail.mockClear();
});

afterEach(() => {
  sockets.splice(0).forEach((s) => s.disconnect());
});

afterAll(async () => {
  await closeRealtime();
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

const open = (userId: string) =>
  new Promise<Socket>((resolve, reject) => {
    const socket = connect(url, {
      auth: { token: signAccessToken(userId) },
      transports: ["websocket"],
      reconnection: false,
    });
    sockets.push(socket);
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", reject);
  });

const waitFor = <T>(socket: Socket, event: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout menunggu ${event}`)), 3000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

const joinCashier = (socket: Socket, outletId: string) =>
  socket.emitWithAck("cashier:join", { outletId }) as Promise<{ ok: boolean; error?: string }>;

// Business PRO (QR aktif) dengan 1 outlet, 1 kasir, 1 meja. Ditambah super admin & orang luar.
const setup = async () => {
  await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
  const { agent: sa } = await loginAs("sa@test.com");

  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  const pro = await setPlan(businessId, "PRO");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  const O = `/api/v1/outlets/${outletId}`;
  const qrToken = (await owner.post(`${O}/tables`).send({ name: "Meja 1" })).body.data.qrToken as string;

  const cashierUser = await createUser({ email: "cashier@test.com" });
  await addOutletMember(outletId, cashierUser.id, "CASHIER");
  const { agent: cashier } = await loginAs("cashier@test.com");

  await createUser({ email: "outsider@test.com" });
  const { agent: outsider } = await loginAs("outsider@test.com");

  const suspend = (reason = "Laporan penipuan dari pelanggan") =>
    sa.post(`${A}/businesses/${businessId}/suspend`).send({ reason });
  const unsuspend = (body?: object) => sa.post(`${A}/businesses/${businessId}/unsuspend`).send(body);

  return { sa, owner, cashier, cashierUser, outsider, businessId, outletId, B, O, qrToken, pro, suspend, unsuspend };
};

describe("suspend business", () => {
  it("anggota mendapat 403 business_suspended, orang luar tetap 404, QR publik 404", async () => {
    const s = await setup();
    const res = await s.suspend();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id: s.businessId, active: false, suspendReason: "Laporan penipuan dari pelanggan" });
    expect(res.body.data.suspendedAt).toBeTruthy();

    const owner = await s.owner.get(s.B);
    expect(owner.status).toBe(403);
    expect(owner.body.error.code).toBe("business_suspended");
    expect((await s.owner.get(`${s.O}/orders`)).status).toBe(403);
    expect((await s.cashier.get(`${s.O}/orders`)).status).toBe(403);

    expect((await s.outsider.get(s.B)).status).toBe(404);
    expect((await s.outsider.get(`${s.O}/orders`)).status).toBe(404);
    expect((await agent().get(`/api/v1/public/tables/${s.qrToken}`)).status).toBe(404);
  });

  it("daftar business milik user tetap menampilkan business yang disuspend (ditandai)", async () => {
    const s = await setup();
    await s.suspend();
    const mine = await s.owner.get("/api/v1/businesses");
    expect(mine.status).toBe(200);
    expect(mine.body.data).toEqual([expect.objectContaining({ id: s.businessId, suspended: true })]);
    // Alasan internal tidak dikirim ke tenant.
    expect(JSON.stringify(mine.body)).not.toContain("penipuan");

    const staff = await s.cashier.get("/api/v1/businesses");
    expect(staff.body.data[0]).toMatchObject({ id: s.businessId, suspended: true });
  });

  it("owner business yang disuspend tidak bisa membuat business baru", async () => {
    const s = await setup();
    await s.suspend();
    const res = await s.owner.post("/api/v1/businesses").send({ name: "Kopi Baru" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("owner_business_suspended");
    // Staf (bukan owner) tidak terpengaruh.
    expect((await s.cashier.post("/api/v1/businesses").send({ name: "Usaha Kasir" })).status).toBe(201);
  });

  it("audit log, email ke owner, detail di panel super admin", async () => {
    const s = await setup();
    mail.mockClear(); // email sambutan business baru
    await s.suspend();

    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "business.suspend" } });
    expect(log).toMatchObject({ entityId: s.businessId, businessId: s.businessId });
    expect(log.newValues).toMatchObject({ active: false, reason: "Laporan penipuan dari pelanggan" });

    const sent = mail.mock.calls.map(([m]) => m);
    expect(sent).toEqual([expect.objectContaining({ to: "owner@test.com" })]);
    expect(sent[0]!.subject).toContain("dinonaktifkan");
    expect(JSON.stringify(sent[0])).not.toContain("penipuan");

    const detail = await s.sa.get(`${A}/businesses/${s.businessId}`);
    expect(detail.body.data).toMatchObject({ active: false, suspendReason: "Laporan penipuan dari pelanggan" });
    const list = await s.sa.get(`${A}/businesses?active=false`);
    expect(list.body.data.map((b: any) => b.id)).toEqual([s.businessId]);
    expect(list.body.data[0].suspendedAt).toBeTruthy();
  });

  it("validasi: alasan wajib, 409 bila sudah disuspend, 404, hanya super admin", async () => {
    const s = await setup();
    expect((await s.sa.post(`${A}/businesses/${s.businessId}/suspend`).send({})).status).toBe(400);
    expect((await s.sa.post(`${A}/businesses/${s.businessId}/suspend`).send({ reason: "  " })).status).toBe(400);
    expect((await s.owner.post(`${A}/businesses/${s.businessId}/suspend`).send({ reason: "tes" })).status).toBe(403);
    expect((await s.sa.post(`${A}/businesses/00000000-0000-0000-0000-000000000000/suspend`).send({ reason: "tes" })).status).toBe(404);

    expect((await s.suspend()).status).toBe(200);
    expect((await s.suspend()).status).toBe(409);
  });

  it("suspend paralel: hanya satu yang berhasil", async () => {
    const s = await setup();
    const results = await Promise.all([s.suspend(), s.suspend(), s.suspend()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await prisma.auditLog.count({ where: { action: "business.suspend" } })).toBe(1);
  });
});

describe("unsuspend business", () => {
  it("akses pulih, alasan dihapus, audit menyimpan alasan lama; body boleh kosong", async () => {
    const s = await setup();
    await s.suspend();
    mail.mockClear();

    const res = await s.unsuspend();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ active: true, suspendedAt: null, suspendReason: null });

    expect((await s.owner.get(s.B)).status).toBe(200);
    expect((await s.cashier.get(`${s.O}/orders`)).status).toBe(200);
    expect((await agent().get(`/api/v1/public/tables/${s.qrToken}`)).status).toBe(200);
    expect((await s.owner.get("/api/v1/businesses")).body.data[0].suspended).toBe(false);

    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "business.unsuspend" } });
    expect(log.oldValues).toMatchObject({ active: false, reason: "Laporan penipuan dari pelanggan" });
    expect(mail.mock.calls.map(([m]) => m.subject).join()).toContain("aktif kembali");

    expect((await s.unsuspend()).status).toBe(409);
  });

  it("alasan unsuspend opsional tapi divalidasi", async () => {
    const s = await setup();
    await s.suspend();
    expect((await s.unsuspend({ reason: "x" })).status).toBe(400);
    expect((await s.unsuspend({ reason: "Sudah klarifikasi" })).status).toBe(200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "business.unsuspend" } });
    expect(log.newValues).toMatchObject({ active: true, reason: "Sudah klarifikasi" });
  });
});

describe("job langganan", () => {
  it("pengingat perpanjangan dilewati selama disuspend, dikirim setelah aktif kembali", async () => {
    const s = await setup();
    await prisma.subscription.update({
      where: { id: s.pro.id },
      data: { currentPeriodEnd: new Date(Date.now() + 2 * DAY) },
    });
    await s.suspend();
    mail.mockClear();

    expect((await runSubscriptionJobs()).reminded).toBe(0);
    expect(mail).not.toHaveBeenCalled();

    await s.unsuspend();
    mail.mockClear();
    expect((await runSubscriptionJobs()).reminded).toBe(1);
  });
});

describe("realtime", () => {
  it("layar kasir menerima business:suspended, dikeluarkan dari room, join ulang ditolak", async () => {
    const s = await setup();
    const socket = await open(s.cashierUser.id);
    expect(await joinCashier(socket, s.outletId)).toEqual({ ok: true });

    const event = waitFor<{ businessId: string }>(socket, "business:suspended");
    await s.suspend();
    expect(await event).toEqual({ businessId: s.businessId });

    expect(socket.connected).toBe(true);
    expect(await joinCashier(socket, s.outletId)).toEqual({ ok: false, error: "business_suspended" });

    // Orang luar tetap not_found.
    const outsider = await prisma.user.findUniqueOrThrow({ where: { email: "outsider@test.com" } });
    const other = await open(outsider.id);
    expect(await joinCashier(other, s.outletId)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("nonaktifkan user", () => {
  it("tercatat di audit log beserta alasan, socket user diputus", async () => {
    const s = await setup();
    const socket = await open(s.cashierUser.id);
    const disconnected = waitFor<string>(socket, "disconnect");

    const res = await s.sa
      .patch(`${A}/users/${s.cashierUser.id}/status`)
      .send({ active: false, reason: "Akun dipakai bersama" });
    expect(res.status).toBe(200);
    expect(await disconnected).toBe("io server disconnect");

    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "user.deactivate" } });
    expect(log).toMatchObject({ entity: "User", entityId: s.cashierUser.id });
    expect(log.newValues).toMatchObject({ active: false, reason: "Akun dipakai bersama" });

    await s.sa.patch(`${A}/users/${s.cashierUser.id}/status`).send({ active: true });
    expect(await prisma.auditLog.count({ where: { action: "user.activate" } })).toBe(1);
    // Status sama → tidak ada audit baru.
    await s.sa.patch(`${A}/users/${s.cashierUser.id}/status`).send({ active: true });
    expect(await prisma.auditLog.count({ where: { action: "user.activate" } })).toBe(1);
  });
});
