import { monitorEventLoopDelay } from "node:perf_hooks";
import { env } from "../config/env";
import { pool } from "../config/prisma";
import { logger } from "./logger";

// Hanya saat LOAD_TEST=true: tiap 5 detik catat keterlambatan event loop (CPU Node
// sibuk) dan antrean pool database (request menunggu koneksi). Dua angka ini yang
// menentukan apakah hambatan ada di CPU atau di database.
export const startLoadMonitor = () => {
  if (!env.LOAD_TEST) return;
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  let maxWaiting = 0;
  const sampler = setInterval(() => {
    maxWaiting = Math.max(maxWaiting, pool.waitingCount);
  }, 100);
  sampler.unref();
  const reporter = setInterval(() => {
    logger.info(
      {
        loopP99Ms: Math.round(loop.percentile(99) / 1e6),
        loopMaxMs: Math.round(loop.max / 1e6),
        dbTotal: pool.totalCount,
        dbIdle: pool.idleCount,
        dbWaitingMax: maxWaiting,
        cpuMs: Math.round(process.cpuUsage().user / 1000),
      },
      "load-monitor",
    );
    loop.reset();
    maxWaiting = 0;
  }, 5000);
  reporter.unref();
};
