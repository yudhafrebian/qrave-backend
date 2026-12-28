import { env } from "../config/env";
import { purgeIdempotencyKeys } from "../lib/idempotency";
import { purgeExpiredPersonalData, runAccountDeletions } from "../modules/account/account.service";
import { withLock } from "../lib/lock";
import { logger } from "../lib/logger";
import { settleDueBalances } from "../modules/balance/balance.service";
import { cancelAbandonedOrders } from "../modules/order/order.service";
import { runSubscriptionJobs } from "../modules/plan/subscription.job";

let timer: NodeJS.Timeout | null = null;
let running = false;
let orderTimer: NodeJS.Timeout | null = null;
let orderRunning = false;

// Order yang ditinggal menahan stok, jadi dicek jauh lebih sering dari job lain.
const ORDER_INTERVAL_MS = 5 * 60_000;

// Batas aman kunci bila instance mati di tengah putaran.
const LOCK_TTL_MS = 10 * 60_000;

const runAll = async () => {
  // Tiap job punya try/catch sendiri: satu gagal, yang lain tetap jalan.
  try {
    const r = await settleDueBalances();
    if (r.settled || r.debited) logger.info(r, "jobs: settlement selesai");
  } catch (err) {
    logger.error({ err }, "jobs: settlement gagal");
  }
  try {
    const r = await runSubscriptionJobs();
    if (r.expired || r.pastDue || r.reminded)
      logger.info(r, "jobs: siklus langganan selesai");
  } catch (err) {
    logger.error({ err }, "jobs: siklus langganan gagal");
  }
  try {
    const purged = await purgeIdempotencyKeys();
    if (purged) logger.info({ purged }, "jobs: kunci idempotensi lama dihapus");
  } catch (err) {
    logger.error({ err }, "jobs: hapus kunci idempotensi gagal");
  }
  try {
    const r = await runAccountDeletions();
    if (r.deleted || r.skipped) logger.info(r, "jobs: hapus akun selesai");
  } catch (err) {
    logger.error({ err }, "jobs: hapus akun gagal");
  }
  try {
    const r = await purgeExpiredPersonalData();
    if (r.customerNames || r.auditNetworkInfo || r.refreshTokens)
      logger.info(r, "jobs: data pribadi lama dibersihkan");
  } catch (err) {
    logger.error({ err }, "jobs: bersihkan data pribadi gagal");
  }
};

// Banyak instance (REDIS_URL): hanya instance yang mendapat kunci yang menjalankan putaran
// ini; yang lain melewatkannya. Job tetap aman dijalankan dobel (lock baris / updateMany),
// kunci ini hanya menghindari kerja ganda.
export const tick = async () => {
  if (running) return; // run sebelumnya belum selesai
  running = true;
  try {
    const r = await withLock("jobs:tick", LOCK_TTL_MS, runAll);
    if (!r.acquired) logger.debug("jobs: putaran dijalankan instance lain");
  } catch (err) {
    logger.error({ err }, "jobs: gagal mengambil kunci");
  } finally {
    running = false;
  }
};

export const orderTick = async () => {
  if (orderRunning) return;
  orderRunning = true;
  try {
    await withLock("jobs:abandoned-orders", LOCK_TTL_MS, async () => {
      const r = await cancelAbandonedOrders();
      if (r.cancelled) logger.info(r, "jobs: order QR yang tidak dibayar dibatalkan");
    });
  } catch (err) {
    logger.error({ err }, "jobs: pembatalan order yang tidak dibayar gagal");
  } finally {
    orderRunning = false;
  }
};

export const startJobs = () => {
  const minutes = env.SETTLEMENT_INTERVAL_MINUTES;
  if (!env.RUN_JOBS) return logger.info("jobs: RUN_JOBS=false, instance ini tidak menjalankan job");
  if (minutes <= 0) return logger.info("jobs: job otomatis dimatikan");
  timer = setInterval(tick, minutes * 60_000);
  timer.unref();
  void tick();

  if (env.UNPAID_ORDER_EXPIRY_MINUTES > 0) {
    orderTimer = setInterval(orderTick, ORDER_INTERVAL_MS);
    orderTimer.unref();
    void orderTick();
  }
};

export const stopJobs = () => {
  if (timer) clearInterval(timer);
  timer = null;
  if (orderTimer) clearInterval(orderTimer);
  orderTimer = null;
};
