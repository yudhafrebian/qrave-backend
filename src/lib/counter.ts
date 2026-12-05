import type { Prisma } from "../generated/prisma/client";
import type { CounterType } from "../generated/prisma/enums";

type Tx = Prisma.TransactionClient;

// Tanggal bisnis sesuai timezone outlet → "YYYY-MM-DD".
export const businessDate = (timezone: string, at: Date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);

// Increment atomic dengan INSERT ... ON CONFLICT: aman untuk request paralel.
// Panggil di dalam transaction yang sama dengan pembuatan order/tiket.
export const nextCounter = async (
  tx: Tx,
  outletId: string,
  type: CounterType,
  date: string,
): Promise<number> => {
  const rows = await tx.$queryRaw<{ lastValue: number }[]>`
    INSERT INTO "OutletCounter" ("id", "outletId", "type", "date", "lastValue", "createdAt", "updatedAt")
    VALUES (gen_random_uuid(), ${outletId}::uuid, ${type}::"CounterType", ${date}::date, 1, now(), now())
    ON CONFLICT ("outletId", "type", "date")
    DO UPDATE SET "lastValue" = "OutletCounter"."lastValue" + 1, "updatedAt" = now()
    RETURNING "lastValue"
  `;
  return rows[0]!.lastValue;
};

const PREFIX: Record<CounterType, string> = {
  ORDER: "ORD",
  KITCHEN_TICKET: "KT",
};

// ("ORDER", "2026-11-30", 7) → "ORD-261130-0007"
export const formatCounterNumber = (
  type: CounterType,
  date: string,
  value: number,
): string =>
  `${PREFIX[type]}-${date.replaceAll("-", "").slice(2)}-${String(value).padStart(4, "0")}`;
