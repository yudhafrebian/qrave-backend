import { createServer } from "node:http";
import { app } from "./app";
import { env } from "./config/env";
import { prisma } from "./config/prisma";
import { closeRedis } from "./config/redis";
import { startDraining } from "./lib/lifecycle";
import { logger } from "./lib/logger";
import { startLoadMonitor } from "./lib/load-monitor";
import { verifyMailer } from "./lib/mailer";
import { closeRealtime, initRealtime } from "./realtime/socket";
import { startJobs, stopJobs } from "./jobs/scheduler";

// Express + Socket.IO berbagi satu HTTP server (satu port).
const server = createServer(app);
initRealtime(server);

server.listen(env.PORT, () => {
  logger.info (`project starter running on port ${env.PORT}`);
});

startJobs();
startLoadMonitor();

verifyMailer()
  .then(() => logger.info("SMTP ready"))
  .catch((err) => logger.warn({ err }, "SMTP not reachable"));

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  stopJobs();
  logger.info(`${signal} received, shutting down...`);
  // Drain: health check 503 dulu, tetap melayani sampai load balancer memindahkan trafik.
  if (env.SHUTDOWN_DRAIN_MS > 0) {
    startDraining();
    await new Promise((resolve) => setTimeout(resolve, env.SHUTDOWN_DRAIN_MS));
  }
  // Tutup koneksi WebSocket dulu; tanpa ini server.close() menunggu socket terbuka.
  await closeRealtime();
  server.close(async () => {
    await prisma.$disconnect();
    await closeRedis();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
