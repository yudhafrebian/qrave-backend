import type { ChargeMode } from "../../generated/prisma/enums";
import {
  calcCharge,
  money,
  multiply,
  sum,
  ZERO,
  type Money,
  type MoneyInput,
} from "../../lib/money";

// Pricing engine: fungsi murni (tanpa database) supaya mudah dites.
//
// Aturan Qrave:
// 1. unitPrice  = harga dasar (produk / varian) + total priceAdjustment modifier
//    subtotal baris = unitPrice x quantity
// 2. base       = subtotal order - diskon
// 3. service    = dihitung dari base
//    - ADDED    : base x rate%            → menambah total
//    - INCLUDED : porsi di dalam base     → tidak menambah total
// 4. pajak      = dihitung dari base (+ service bila service ADDED)
//    - ADDED    : (base + service ADDED) x rate%  → menambah total
//    - INCLUDED : porsi di dalam base             → tidak menambah total
// 5. total      = base + service (jika ADDED) + pajak (jika ADDED)
// Nominal service & pajak dibulatkan ke rupiah utuh (calcCharge → roundIDR).

export type ChargeInput = { mode: ChargeMode; rate: MoneyInput };

export type PricingLine = {
  basePrice: MoneyInput;
  quantity: number;
  modifierPrices: MoneyInput[];
};

export const priceLine = (line: PricingLine) => {
  const unitPrice = sum([line.basePrice, ...line.modifierPrices]);
  return { unitPrice, subtotal: multiply(unitPrice, line.quantity) };
};

export const priceOrder = (input: {
  lines: PricingLine[];
  discount?: MoneyInput;
  serviceCharge: ChargeInput;
  tax: ChargeInput;
}) => {
  const lines = input.lines.map(priceLine);
  const subtotal = sum(lines.map((l) => l.subtotal));
  const discountAmount = money(input.discount ?? 0);
  const base = subtotal.minus(discountAmount);

  const serviceChargeAmount = calcCharge(
    base,
    input.serviceCharge.mode,
    input.serviceCharge.rate,
  );
  const serviceAdded: Money =
    input.serviceCharge.mode === "ADDED" ? serviceChargeAmount : ZERO;

  const taxAmount =
    input.tax.mode === "INCLUDED"
      ? calcCharge(base, "INCLUDED", input.tax.rate)
      : calcCharge(base.plus(serviceAdded), input.tax.mode, input.tax.rate);
  const taxAdded: Money = input.tax.mode === "ADDED" ? taxAmount : ZERO;

  return {
    lines,
    subtotal,
    discountAmount,
    serviceChargeAmount,
    taxAmount,
    total: base.plus(serviceAdded).plus(taxAdded),
  };
};
