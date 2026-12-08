import { randomUUID } from "node:crypto";
import { getRedis } from "../config/redis";

// Hapus kunci hanya bila masih milik pemanggil (bisa saja sudah kedaluwarsa
// lalu diambil instance lain).
const RELEASE_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

// Jalankan fn hanya bila kunci `name` berhasil diambil. Dipakai supaya job terjadwal
// hanya jalan di satu instance per putaran. Tanpa Redis (satu instance) fn langsung jalan.
// ttlMs = batas aman bila proses mati sebelum melepas kunci.
export const withLock = async <T>(
  name: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<{ acquired: true; result: T } | { acquired: false }> => {
  const redis = getRedis();
  if (!redis) return { acquired: true, result: await fn() };

  const key = `lock:${name}`;
  const token = randomUUID();
  const ok = await redis.set(key, token, { NX: true, PX: ttlMs });
  if (ok !== "OK") return { acquired: false };
  try {
    return { acquired: true, result: await fn() };
  } finally {
    await redis
      .eval(RELEASE_SCRIPT, { keys: [key], arguments: [token] })
      .catch(() => {});
  }
};
