import { env } from "../config/env";
import { logger } from "../lib/logger";
import { settleDueBalances } from "../modules/balance/balance.service";
import { runSubscriptionJobs } from "../modules/plan/subscription.job";

let timer: NodeJS.Timeout | null = null;
let running = false;

const tick = async () => {
  if (running) return; // run sebelumnya belum selesai
  running = true;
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
  } finally {
    running = false;
  }
};

export const startJobs = () => {
  const minutes = env.SETTLEMENT_INTERVAL_MINUTES;
  if (minutes <= 0) return logger.info("jobs: job otomatis dimatikan");
  timer = setInterval(tick, minutes * 60_000);
  timer.unref();
  void tick();
};

export const stopJobs = () => {
  if (timer) clearInterval(timer);
  timer = null;
};
