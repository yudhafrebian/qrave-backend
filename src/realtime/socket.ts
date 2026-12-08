import type { Server as HttpServer } from "node:http";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server, type Socket } from "socket.io";
import z from "zod";
import { env } from "../config/env";
import { prisma } from "../config/prisma";
import { getRedis, type RedisClient } from "../config/redis";
import { logger } from "../lib/logger";
import { ACCESS_COOKIE, verifyAccessToken } from "../lib/token";
import { isSuspendedOutletMember, resolveOutletAccess } from "../middlewares/tenant";
import { getEntitlement } from "../modules/plan/plan.service";

// Realtime via Socket.IO.
//
// Alur client:
// 1. connect (cookie access_token ikut otomatis di browser; atau auth: { token })
// 2. join room → ack { ok: true } / { ok: false, error }
//    - layar dapur: emit("kitchen:join", { outletId })  (paket dengan fitur kds)
//    - layar kasir: emit("cashier:join", { outletId })  (MANAGER/CASHIER outlet, OWNER/ADMIN business)
// 3. dengarkan event:
//    dapur  "kitchen:ticket"         → tiket lengkap (bentuk sama dengan GET /kitchen/tickets)
//    kasir  "cashier:attention"      → dapur menandai item tidak tersedia (perlu ganti menu / refund tunai)
//           "cashier:order-refunded" → refund tunai tercatat (needsAttention = masih ada item yang perlu ditindaklanjuti)
//           "menu:sold-out"          → tanda habis produk berubah
//    semua  "business:suspended"     → business disuspend super admin; socket dikeluarkan dari room
//                                      outlet business itu (join ulang → error "business_suspended")
//           "business:closed"        → business ditutup owner; socket dikeluarkan dari room
//    User yang dinonaktifkan super admin / meminta hapus akun → socket-nya diputus (disconnect).
//
// Server hanya mengirim event; perubahan data tetap lewat REST API.

type Ack = (res: { ok: true } | { ok: false; error: string }) => void;

let io: Server | null = null;
let subClient: RedisClient | null = null;

const kitchenRoom = (outletId: string) => `kitchen:${outletId}`;
const cashierRoom = (outletId: string) => `cashier:${outletId}`;
// Room pribadi tiap user, untuk memutus semua koneksinya sekaligus.
const userRoom = (userId: string) => `user:${userId}`;

// Token dari auth.token (non-browser) atau dari cookie access_token (browser).
const readToken = (socket: Socket): string | undefined => {
  const fromAuth: unknown = socket.handshake.auth?.token;
  if (typeof fromAuth === "string" && fromAuth) return fromAuth;

  const pair = (socket.handshake.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${ACCESS_COOKIE}=`));
  return pair
    ? decodeURIComponent(pair.slice(ACCESS_COOKIE.length + 1))
    : undefined;
};

const joinPayloadSchema = z.object({ outletId: z.uuid() });

// Pastikan ack selalu berupa fungsi (client bisa saja tidak mengirim callback).
const toAck = (ack: unknown): Ack =>
  typeof ack === "function" ? (ack as Ack) : () => {};

// Tanpa akses: bedakan business yang disuspend (supaya layar bisa menampilkan alasannya)
// dari outlet yang memang tidak boleh diakses.
const accessError = async (socket: Socket, outletId: string) =>
  (await isSuspendedOutletMember(socket.data.userId as string, outletId))
    ? "business_suspended"
    : "not_found";

export const initRealtime = (httpServer: HttpServer) => {
  io = new Server(httpServer, {
    cors: { origin: env.WEB_ORIGIN, credentials: true },
  });

  // Banyak instance: event dari instance A diteruskan lewat Redis pub/sub ke klien
  // yang tersambung di instance B. Load balancer tetap wajib sticky session
  // (transport polling Socket.IO harus kembali ke instance yang sama).
  const pubClient = getRedis();
  if (pubClient) {
    subClient = pubClient.duplicate();
    subClient.on("error", (err) => logger.error({ err }, "realtime: redis sub error"));
    subClient
      .connect()
      .catch((err) => logger.error({ err }, "realtime: redis sub gagal terhubung"));
    io.adapter(createAdapter(pubClient, subClient));
    logger.info("realtime: Redis adapter aktif");
  }

  // Autentikasi saat handshake. Gagal → client menerima connect_error "unauthenticated".
  io.use(async (socket, next) => {
    try {
      const token = readToken(socket);
      const userId = token ? verifyAccessToken(token) : null;
      const user = userId
        ? await prisma.user.findUnique({
            where: { id: userId },
            select: { id: true, active: true, deletionScheduledAt: true },
          })
        : null;
      if (!user || !user.active || user.deletionScheduledAt) return next(new Error("unauthenticated"));
      socket.data.userId = user.id;
      next();
    } catch (err) {
      logger.error({ err }, "realtime: handshake error");
      next(new Error("internal_error"));
    }
  });

  io.on("connection", (socket) => {
    void socket.join(userRoom(socket.data.userId as string));

    // Masuk room dapur sebuah outlet. Aturan akses sama dengan REST:
    // anggota outlet / OWNER-ADMIN business, outlet aktif, paket punya fitur kds.
    socket.on("kitchen:join", async (payload: unknown, rawAck: unknown) => {
      const ack = toAck(rawAck);
      try {
        const parsed = joinPayloadSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "not_found" });

        const access = await resolveOutletAccess(
          socket.data.userId as string,
          parsed.data.outletId,
        );
        if (!access) return ack({ ok: false, error: await accessError(socket, parsed.data.outletId) });

        const { features } = await getEntitlement(
          prisma,
          access.outlet.businessId,
        );
        if (!features.kds)
          return ack({ ok: false, error: "plan_feature_unavailable" });

        await socket.join(kitchenRoom(access.outlet.id));
        ack({ ok: true });
      } catch (err) {
        logger.error({ err }, "realtime: kitchen:join error");
        ack({ ok: false, error: "internal_error" });
      }
    });

    socket.on("kitchen:leave", async (payload: unknown, rawAck: unknown) => {
      const parsed = joinPayloadSchema.safeParse(payload);
      if (parsed.success) await socket.leave(kitchenRoom(parsed.data.outletId));
      toAck(rawAck)({ ok: true });
    });

    // Masuk room kasir sebuah outlet. Semua paket (kasir ada di semua paket).
    // Akses sama dengan endpoint kasir: OWNER/ADMIN business, MANAGER/CASHIER outlet.
    socket.on("cashier:join", async (payload: unknown, rawAck: unknown) => {
      const ack = toAck(rawAck);
      try {
        const parsed = joinPayloadSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "not_found" });

        const access = await resolveOutletAccess(
          socket.data.userId as string,
          parsed.data.outletId,
        );
        if (!access) return ack({ ok: false, error: await accessError(socket, parsed.data.outletId) });
        const allowed =
          !!access.businessRole ||
          access.outletRole === "MANAGER" ||
          access.outletRole === "CASHIER";
        if (!allowed) return ack({ ok: false, error: "forbidden" });

        await socket.join(cashierRoom(access.outlet.id));
        ack({ ok: true });
      } catch (err) {
        logger.error({ err }, "realtime: cashier:join error");
        ack({ ok: false, error: "internal_error" });
      }
    });

    socket.on("cashier:leave", async (payload: unknown, rawAck: unknown) => {
      const parsed = joinPayloadSchema.safeParse(payload);
      if (parsed.success) await socket.leave(cashierRoom(parsed.data.outletId));
      toAck(rawAck)({ ok: true });
    });
  });

  return io;
};

export const isRealtimeEnabled = () => io !== null;

export const emitToKitchen = (
  outletId: string,
  event: string,
  payload: unknown,
) => {
  io?.to(kitchenRoom(outletId)).emit(event, payload);
};

export const emitToCashier = (
  outletId: string,
  event: string,
  payload: unknown,
) => {
  io?.to(cashierRoom(outletId)).emit(event, payload);
};

// Business disuspend / ditutup: beri tahu layar yang sedang terbuka, lalu keluarkan dari
// room outlet-outlet business itu. Socket tetap tersambung (user bisa anggota business lain).
export const detachBusinessOutlets = (
  businessId: string,
  outletIds: string[],
  event: "business:suspended" | "business:closed",
) => {
  if (!io || outletIds.length === 0) return;
  const rooms = outletIds.flatMap((id) => [kitchenRoom(id), cashierRoom(id)]);
  io.to(rooms).emit(event, { businessId });
  io.in(rooms).socketsLeave(rooms);
};

// User dinonaktifkan: putus semua koneksinya (di semua instance bila memakai Redis adapter).
export const disconnectUser = (userId: string) => {
  io?.in(userRoom(userId)).disconnectSockets(true);
};

export const closeRealtime = async () => {
  if (!io) return;
  await io.close();
  io = null;
  if (subClient?.isOpen) await subClient.quit().catch(() => {});
  subClient = null;
};
