import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connect, type Socket } from "socket.io-client";
import { app } from "../src/app";
import { prisma } from "../src/config/prisma";
import { signAccessToken } from "../src/lib/token";
import { closeRealtime, initRealtime } from "../src/realtime/socket";
import { addOutletMember, createUser, openShift, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";

// Server HTTP + Socket.IO sungguhan di port acak.
let server: HttpServer;
let url: string;
const sockets: Socket[] = [];

beforeAll(async () => {
  server = createServer(app);
  initRealtime(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  url = `http://localhost:${(server.address() as AddressInfo).port}`;
});

beforeEach(resetDbWithPlans);

afterEach(() => {
  sockets.splice(0).forEach((s) => s.disconnect());
});

afterAll(async () => {
  await closeRealtime();
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect();
});

const open = (token?: string) =>
  new Promise<Socket>((resolve, reject) => {
    const socket = connect(url, { auth: token ? { token } : {}, transports: ["websocket"], reconnection: false });
    sockets.push(socket);
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", reject);
  });

const join = (socket: Socket, outletId: string) =>
  socket.emitWithAck("kitchen:join", { outletId }) as Promise<{ ok: boolean; error?: string }>;

// Event berikutnya dengan nama `event` (gagal bila tidak datang dalam 3 detik).
const nextEvent = <T>(socket: Socket, event: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout menunggu ${event}`)), 3000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  await setPlan(businessId, "PRO");
  const B = `/api/v1/businesses/${businessId}`;
  const outletId = (await owner.post(`${B}/outlets`).send({ name: "Pusat", code: "PST" })).body.data.id as string;
  await openShift(outletId);
  const O = `/api/v1/outlets/${outletId}`;

  const kitchenUser = await createUser({ email: "kitchen@test.com" });
  const cashierUser = await createUser({ email: "cashier@test.com" });
  await addOutletMember(outletId, kitchenUser.id, "KITCHEN_STAFF");
  await addOutletMember(outletId, cashierUser.id, "CASHIER");
  const { agent: cashier } = await loginAs("cashier@test.com");
  const { agent: kitchen } = await loginAs("kitchen@test.com");

  const kopi = (await owner.post(`${B}/products`).send({ name: "Kopi" })).body.data;
  await owner.put(`${O}/products/${kopi.id}/price`).send({ price: 20000 });
  const posOrder = async () =>
    (await cashier.post(`${O}/orders`).send({ orderType: "TAKEAWAY", items: [{ productId: kopi.id, quantity: 1 }] }))
      .body.data;

  return {
    owner,
    cashier,
    kitchen,
    businessId,
    outletId,
    O,
    kopi,
    kitchenToken: signAccessToken(kitchenUser.id),
    cashierToken: signAccessToken(cashierUser.id),
    posOrder,
  };
};

describe("koneksi & join", () => {
  it("tanpa token → connect_error unauthenticated", async () => {
    await expect(open()).rejects.toThrow("unauthenticated");
    await expect(open("token-palsu")).rejects.toThrow("unauthenticated");
  });

  it("join outlet sendiri → ok; outlet orang lain / id asal → not_found", async () => {
    const s = await setup();
    const socket = await open(s.kitchenToken);
    expect(await join(socket, s.outletId)).toEqual({ ok: true });

    const stranger = await createUser({ email: "x@test.com" });
    const other = await open(signAccessToken(stranger.id));
    expect(await join(other, s.outletId)).toEqual({ ok: false, error: "not_found" });
    expect(await join(other, "bukan-uuid")).toEqual({ ok: false, error: "not_found" });
  });

  it("paket FREE → plan_feature_unavailable", async () => {
    const s = await setup();
    await setPlan(s.businessId, "FREE");
    const socket = await open(s.kitchenToken);
    expect(await join(socket, s.outletId)).toEqual({ ok: false, error: "plan_feature_unavailable" });
  });
});

describe("event kitchen:ticket", () => {
  it("order baru → tiket terkirim ke layar dapur", async () => {
    const s = await setup();
    const socket = await open(s.kitchenToken);
    await join(socket, s.outletId);

    const incoming = nextEvent<{ status: string; order: { id: string }; items: unknown[] }>(socket, "kitchen:ticket");
    const order = await s.posOrder();
    const ticket = await incoming;
    expect(ticket.status).toBe("PENDING");
    expect(ticket.order.id).toBe(order.id);
    expect(ticket.items).toHaveLength(1);
  });

  it("status tiket berubah & order dibatalkan → event terkirim", async () => {
    const s = await setup();
    const order = await s.posOrder();
    const ticket = (await s.kitchen.get(`${s.O}/kitchen/tickets`)).body.data[0];

    const socket = await open(s.kitchenToken);
    await join(socket, s.outletId);

    const started = nextEvent<{ id: string; status: string }>(socket, "kitchen:ticket");
    await s.kitchen.patch(`${s.O}/kitchen/tickets/${ticket.id}`).send({ status: "IN_PROGRESS" });
    expect(await started).toMatchObject({ id: ticket.id, status: "IN_PROGRESS" });

    // Batal saat IN_PREPARATION butuh manager → pakai owner.
    const cancelled = nextEvent<{ id: string; status: string }>(socket, "kitchen:ticket");
    await s.owner.post(`${s.O}/orders/${order.id}/cancel`).send({ reason: "Batal" });
    expect(await cancelled).toMatchObject({ id: ticket.id, status: "CANCELLED" });
  });

  it("socket outlet lain tidak menerima event", async () => {
    const s = await setup();
    const stranger = await createUser({ email: "x@test.com" });
    const other = await open(signAccessToken(stranger.id));
    await join(other, s.outletId); // ditolak

    let received = false;
    other.on("kitchen:ticket", () => (received = true));
    await s.posOrder();
    await new Promise((r) => setTimeout(r, 300));
    expect(received).toBe(false);
  });
});

describe("layar kasir", () => {
  const joinCashier = (socket: Socket, outletId: string) =>
    socket.emitWithAck("cashier:join", { outletId }) as Promise<{ ok: boolean; error?: string }>;

  it("kasir & manager boleh join; dapur forbidden; orang luar not_found; paket FREE tetap boleh", async () => {
    const s = await setup();
    expect(await joinCashier(await open(s.cashierToken), s.outletId)).toEqual({ ok: true });
    expect(await joinCashier(await open(s.kitchenToken), s.outletId)).toEqual({ ok: false, error: "forbidden" });

    const stranger = await createUser({ email: "x@test.com" });
    expect(await joinCashier(await open(signAccessToken(stranger.id)), s.outletId)).toEqual({ ok: false, error: "not_found" });

    await setPlan(s.businessId, "FREE");
    expect(await joinCashier(await open(s.cashierToken), s.outletId)).toEqual({ ok: true });
  });

  it("dapur menandai item tidak tersedia → kasir menerima cashier:attention + menu:sold-out", async () => {
    const s = await setup();
    const order = await s.posOrder();
    await s.cashier.post(`${s.O}/orders/${order.id}/payments`).send({ method: "CASH", cashReceived: 20000 });
    const ticket = (await s.kitchen.get(`${s.O}/kitchen/tickets`)).body.data[0];
    const socket = await open(s.cashierToken);
    await joinCashier(socket, s.outletId);

    const attention = nextEvent<any>(socket, "cashier:attention");
    const soldOut = nextEvent<any>(socket, "menu:sold-out");
    await s.kitchen.post(`${s.O}/kitchen/tickets/${ticket.id}/items/${ticket.items[0].id}/unavailable`);

    expect(await attention).toMatchObject({
      orderId: order.id,
      orderNumber: order.orderNumber,
      item: { orderItemId: ticket.items[0].orderItemId, productName: "Kopi", quantity: 1 },
      productSoldOut: true,
    });
    expect(await soldOut).toMatchObject({ productId: s.kopi.id, soldOut: true });

    // Manager/owner refund tunai → semua layar kasir tahu order sudah ditindaklanjuti.
    const refunded = nextEvent<any>(socket, "cashier:order-refunded");
    await s.owner.post(`${s.O}/orders/${order.id}/cash-refunds`).send({ reason: "Kopi habis" });
    expect(await refunded).toMatchObject({ orderId: order.id, amount: "20000", orderStatus: "CANCELLED", needsAttention: false });
  });

  it("kasir menyalakan lagi menu → menu:sold-out; socket outlet lain tidak menerima", async () => {
    const s = await setup();
    const stranger = await createUser({ email: "x@test.com" });
    const other = await open(signAccessToken(stranger.id));
    await joinCashier(other, s.outletId); // ditolak, tidak masuk room
    let leaked = false;
    other.on("menu:sold-out", () => (leaked = true));

    const socket = await open(s.cashierToken);
    await joinCashier(socket, s.outletId);
    const event = nextEvent<any>(socket, "menu:sold-out");
    await s.cashier.put(`${s.O}/products/${s.kopi.id}/sold-out`).send({ soldOut: false });
    expect(await event).toEqual({ productId: s.kopi.id, variantId: null, soldOut: false, soldOutDate: null });
    expect(leaked).toBe(false);
  });
});
