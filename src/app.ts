import express from "express";
import helmet from "helmet";
import cors from "cors";
import { env } from "./config/env";
import { prisma } from "./config/prisma";
import { pingRedis } from "./config/redis";
import { REPLAYED_HEADER } from "./lib/idempotency";
import { logger } from "./lib/logger";
import cookieParser from "cookie-parser";
import { notFoundError } from "./lib/errors";
import { isDraining } from "./lib/lifecycle";
import { IMMUTABLE_CACHE_CONTROL } from "./lib/storage";
import { errorHandler } from "./middlewares/errorHandler";
import { api } from "./routes";

export const app = express();
app.set("trust proxy", env.TRUST_PROXY);
app.use(helmet());
app.use(
  cors({
    origin: env.WEB_ORIGIN,
    credentials: true,
    // Supaya frontend bisa membaca header respons ini.
    exposedHeaders: [REPLAYED_HEADER],
  }),
);
app.use(
  express.json({
    limit: "100kb",
    verify: (req, _res, buf) => {
      (req as express.Request).rawBody = buf;
    },
  }),
);
app.use(cookieParser());

// Dipakai load balancer / platform untuk cek instance sehat.
// redis: "disabled" bila REDIS_URL kosong; "down" membuat instance dianggap tidak sehat.
app.get("/api/health", async (_req, res) => {
  if (isDraining()) {
    res.status(503).send({ ok: false, draining: true });
    return;
  }
  const redis = await pingRedis();
  try {
    await prisma.$queryRaw`SELECT 1`;
    const ok = redis !== "down";
    if (!ok) logger.error("health check: redis is down");
    res.status(ok ? 200 : 503).send({ ok, db: "up", redis });
  } catch (error) {
    logger.error({ err: error }, "health check: database is down");
    res.status(503).send({ ok: false, db: "down", redis });
  }
});

app.use("/api/v1", api);

// Foto (driver storage "local"): dilayani langsung dari folder. Dengan driver s3,
// file dibaca dari MEDIA_BASE_URL (CDN) dan route ini tidak ada.
if (env.STORAGE_DRIVER === "local") {
  app.use(
    "/media",
    express.static(env.MEDIA_LOCAL_DIR, {
      index: false,
      dotfiles: "ignore",
      redirect: false,
      setHeaders: (res) => {
        // Key tidak pernah ditimpa → boleh di-cache selamanya.
        res.setHeader("Cache-Control", IMMUTABLE_CACHE_CONTROL);
        // Helmet default "same-origin" memblokir <img> dari domain frontend.
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      },
    }),
  );
}

app.use((_req, _res, next) => next(notFoundError()));
app.use(errorHandler);

export default app;
