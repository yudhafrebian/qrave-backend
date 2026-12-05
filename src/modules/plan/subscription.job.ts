import { prisma } from "../../config/prisma";
import { writeAudit } from "../../lib/audit";
import { logger } from "../../lib/logger";
import { notifyBusinessOwners } from "../../lib/notify";
import { GRACE_PERIOD_DAYS, RENEWAL_REMINDER_DAYS } from "./plan.constants";
import * as repo from "./plan.repository";
import type { LifecycleSubscription } from "./plan.repository";
import { GRACE_PERIOD_MS, startFreeSubscription } from "./plan.service";

// Siklus langganan berbayar, dijalankan berkala oleh scheduler:
//   H-7, H-3, H-1  → email pengingat perpanjangan
//   periode habis  → PAST_DUE, fitur tetap jalan selama masa tenggang
//   tenggang habis → EXPIRED + paket FREE baru (data outlet & staf tetap ada)
// Entitlement sudah menghitung status dari tanggal; job ini menyimpan statusnya
// ke database dan mengirim email. Email dikirim SETELAH commit, maksimal sekali.

const DAY_MS = 24 * 60 * 60 * 1000;

// "31 Januari 2027" (kalender Jakarta)
const formatDate = (d: Date) =>
  d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  });

// Satu subscription gagal tidak menghentikan yang lain.
const each = async (
  subs: LifecycleSubscription[],
  step: (sub: LifecycleSubscription) => Promise<boolean>,
) => {
  let done = 0;
  for (const sub of subs) {
    try {
      if (await step(sub)) done++;
    } catch (err) {
      logger.error(
        { err, subscriptionId: sub.id },
        "jobs: siklus langganan gagal",
      );
    }
  }
  return done;
};

// Masa tenggang habis → EXPIRED + FREE.
const expire = async (sub: LifecycleSubscription, now: Date) => {
  const cutoff = new Date(now.getTime() - GRACE_PERIOD_MS);
  const changed = await prisma.$transaction(async (tx) => {
    // Kunci business: antre dengan aktivasi pembayaran perpanjangan.
    await repo.lockBusiness(tx, sub.businessId);
    const { count } = await repo.expireSubscription(tx, sub.id, cutoff);
    if (count === 0) return false;
    const free = await startFreeSubscription(tx, sub.businessId);
    await writeAudit(tx, {
      action: "subscription.expired",
      entity: "Subscription",
      entityId: sub.id,
      businessId: sub.businessId,
      actorType: "SYSTEM",
      newValues: { status: "EXPIRED", freeSubscriptionId: free.id },
    });
    return true;
  });
  if (changed) {
    await notifyBusinessOwners(
      sub.businessId,
      `${sub.business.name} sekarang memakai paket Free`,
      [
        `Masa tenggang paket ${sub.plan.name} sudah habis, sehingga ${sub.business.name} sekarang memakai paket Free.`,
        "Data outlet, menu, dan staf tetap tersimpan. Fitur berbayar serta penambahan outlet atau staf baru tersedia lagi setelah kamu berlangganan.",
      ],
    );
  }
  return changed;
};

// Periode habis → PAST_DUE (masa tenggang dimulai).
const markPastDue = async (sub: LifecycleSubscription, now: Date) => {
  const changed = await prisma.$transaction(async (tx) => {
    const { count } = await repo.markPastDue(tx, sub.id, now);
    if (count === 0) return false;
    await writeAudit(tx, {
      action: "subscription.past-due",
      entity: "Subscription",
      entityId: sub.id,
      businessId: sub.businessId,
      actorType: "SYSTEM",
      oldValues: { status: "ACTIVE" },
      newValues: { status: "PAST_DUE" },
    });
    return true;
  });
  if (changed) {
    const end = sub.currentPeriodEnd!;
    const graceEnd = new Date(end.getTime() + GRACE_PERIOD_MS);
    await notifyBusinessOwners(
      sub.businessId,
      `Paket ${sub.plan.name} sudah berakhir`,
      [
        `Paket ${sub.plan.name} untuk ${sub.business.name} berakhir pada ${formatDate(end)}.`,
        `Fitur paket masih bisa dipakai selama masa tenggang ${GRACE_PERIOD_DAYS} hari, sampai ${formatDate(graceEnd)}.`,
        "Perpanjang sebelum itu. Jika tidak, usaha kamu otomatis pindah ke paket Free.",
      ],
    );
  }
  return changed;
};

// Pengingat terdekat yang sudah jatuh tempo. Contoh: sisa 2,5 hari → pengingat "3 hari".
// Job sempat mati beberapa hari → hanya pengingat terdekat yang dikirim, bukan semuanya.
const remind = async (sub: LifecycleSubscription, now: Date) => {
  const end = sub.currentPeriodEnd!;
  const left = end.getTime() - now.getTime();
  const due = RENEWAL_REMINDER_DAYS.filter((d) => left <= d * DAY_MS);
  if (due.length === 0) return false;
  const days = Math.min(...due);
  if (sub.lastReminderDays !== null && sub.lastReminderDays <= days)
    return false;

  const { count } = await repo.markReminderSent(sub.id, days);
  if (count === 0) return false;
  await notifyBusinessOwners(
    sub.businessId,
    `Paket ${sub.plan.name} berakhir ${formatDate(end)}`,
    [
      `Paket ${sub.plan.name} untuk ${sub.business.name} berakhir pada ${formatDate(end)}.`,
      "Perpanjang sebelum tanggal tersebut agar pembayaran online, layar dapur, dan fitur paket lainnya tetap berjalan.",
    ],
  );
  return true;
};

export const runSubscriptionJobs = async (now = new Date()) => {
  // Urutan: yang paling lanjut dulu, supaya satu subscription tidak dapat dua email.
  const expired = await each(
    await repo.findGraceEndedSubscriptions(
      new Date(now.getTime() - GRACE_PERIOD_MS),
    ),
    (s) => expire(s, now),
  );
  const pastDue = await each(
    await repo.findEndedActiveSubscriptions(now),
    (s) => markPastDue(s, now),
  );
  const maxDays = Math.max(...RENEWAL_REMINDER_DAYS);
  const reminded = await each(
    await repo.findSubscriptionsEndingBy(
      now,
      new Date(now.getTime() + maxDays * DAY_MS),
    ),
    (s) => remind(s, now),
  );
  return { expired, pastDue, reminded };
};
