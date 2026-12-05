import { Prisma } from "../generated/prisma/client";
import type { ChargeMode } from "../generated/prisma/enums";

const Decimal = Prisma.Decimal;

export type Money = Prisma.Decimal;
export type MoneyInput = Prisma.Decimal | string | number;

export const ZERO: Money = new Decimal(0);

export const money = (value: MoneyInput): Money => new Decimal(value);

export const sum = (values: MoneyInput[]): Money =>
  values.reduce<Money>((acc, v) => acc.plus(v), ZERO);

export const multiply = (value: MoneyInput, qty: number): Money =>
  money(value).times(qty);

// Aturan Qrave: nominal akhir dibulatkan ke rupiah utuh, ROUND_HALF_UP.
export const roundIDR = (value: MoneyInput): Money =>
  money(value).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);

// rate dalam persen, mis. 11 untuk 11%.
export const percentOf = (amount: MoneyInput, rate: MoneyInput): Money =>
  money(amount).times(rate).dividedBy(100);

// Porsi pajak yang SUDAH termasuk di dalam `total` (mode INCLUDED).
// total 111.000, rate 11 → 11.000
export const extractIncluded = (total: MoneyInput, rate: MoneyInput): Money =>
  money(total).times(rate).dividedBy(money(rate).plus(100));

// Nominal charge (pajak / service) sesuai mode, sudah dibulatkan.
export const calcCharge = (
  base: MoneyInput,
  mode: ChargeMode,
  rate: MoneyInput,
): Money => {
  if (mode === "NONE" || money(rate).isZero()) return ZERO;
  return roundIDR(
    mode === "ADDED" ? percentOf(base, rate) : extractIncluded(base, rate),
  );
};
