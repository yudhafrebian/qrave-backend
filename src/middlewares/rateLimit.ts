import rateLimit from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { env } from "../config/env";
import { getRedis } from "../config/redis";
import { HttpError } from "../lib/errors";

// Dengan REDIS_URL, hitungan disimpan di Redis supaya dibagi antar instance;
// tanpa itu di memori proses. Prefix per limiter supaya hitungannya tidak tercampur.
const storeFor = (name: string) => {
  const redis = getRedis();
  if (!redis || env.NODE_ENV === "test") return undefined;
  return new RedisStore({
    prefix: `rl:${name}:`,
    sendCommand: (...args: string[]) => redis.sendCommand(args),
  });
};

const createLimiter = (name: string, limit: number, windowMs = 15 * 60 * 1000) =>
  rateLimit({
    windowMs,
    limit,
    store: storeFor(name),
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: () => env.NODE_ENV === "test" || env.LOAD_TEST,
    handler: (_req, _res, next) =>
      next(
        new HttpError(
          429,
          "too_many_attempts",
          undefined,
          "Too many attempts, try again later",
        ),
      ),
  });

export const loginLimiter = createLimiter("login", 10);
export const emailLimiter = createLimiter("email", 5);
export const passwordResetLimiter = createLimiter("password-reset", 10);
export const publicLimiter = createLimiter("public", 120, 60 * 1000);
// Upload foto: memproses gambar memakan CPU, batasi per IP.
export const uploadLimiter = createLimiter("upload", 60);
