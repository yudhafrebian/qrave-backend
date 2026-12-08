import { createClient } from "redis";
import { env } from "./env";
import { logger } from "../lib/logger";

// Redis OPSIONAL. Hanya dibutuhkan saat backend dijalankan di lebih dari satu instance
// (di belakang load balancer):
// - rate limit: hitungan dibagi antar instance (bukan per proses)
// - Socket.IO: event realtime sampai ke klien yang tersambung ke instance lain
// - job terjadwal: hanya satu instance yang menjalankan tiap putaran
// Tanpa REDIS_URL semuanya memakai memori proses (cukup untuk satu instance).

export type RedisClient = ReturnType<typeof createClient>;

let client: RedisClient | null = null;

export const redisEnabled = () => Boolean(env.REDIS_URL);

// Client bersama (perintah biasa). Dibuat sekali; perintah sebelum terhubung diantrikan.
export const getRedis = (): RedisClient | null => {
  if (!env.REDIS_URL) return null;
  if (!client) {
    client = createClient({ url: env.REDIS_URL });
    client.on("error", (err) => logger.error({ err }, "redis: error"));
    client.connect().catch((err) => logger.error({ err }, "redis: gagal terhubung"));
  }
  return client;
};

export const pingRedis = async (): Promise<"up" | "down" | "disabled"> => {
  const c = getRedis();
  if (!c) return "disabled";
  try {
    await c.ping();
    return "up";
  } catch {
    return "down";
  }
};

export const closeRedis = async () => {
  if (client?.isOpen) await client.quit().catch(() => {});
  client = null;
};
