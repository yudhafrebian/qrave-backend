import { priceLine, priceOrder } from "../src/modules/order/order.pricing";
import { canTransition } from "../src/modules/order/order.status";

const NONE = { mode: "NONE" as const, rate: 0 };
const str = (r: ReturnType<typeof priceOrder>) => ({
  subtotal: r.subtotal.toString(),
  service: r.serviceChargeAmount.toString(),
  tax: r.taxAmount.toString(),
  total: r.total.toString(),
});

describe("priceLine", () => {
  it("unitPrice = harga dasar + modifier; subtotal = unitPrice x qty", () => {
    const r = priceLine({ basePrice: "25000", quantity: 2, modifierPrices: ["2000", "3000.50"] });
    expect(r.unitPrice.toString()).toBe("30000.5");
    expect(r.subtotal.toString()).toBe("60001");
  });
});

describe("priceOrder", () => {
  const lines = (...subtotals: number[]) => subtotals.map((s) => ({ basePrice: s, quantity: 1, modifierPrices: [] }));

  it("tanpa pajak & service", () => {
    expect(str(priceOrder({ lines: lines(20000, 25000), tax: NONE, serviceCharge: NONE }))).toEqual({
      subtotal: "45000", service: "0", tax: "0", total: "45000",
    });
  });

  it("service ADDED 5% lalu pajak ADDED 10% dari (subtotal + service)", () => {
    const r = priceOrder({
      lines: lines(100000),
      serviceCharge: { mode: "ADDED", rate: 5 },
      tax: { mode: "ADDED", rate: 10 },
    });
    expect(str(r)).toEqual({ subtotal: "100000", service: "5000", tax: "10500", total: "115500" });
  });

  it("pajak INCLUDED tidak menambah total", () => {
    const r = priceOrder({ lines: lines(110000), serviceCharge: NONE, tax: { mode: "INCLUDED", rate: 10 } });
    expect(str(r)).toEqual({ subtotal: "110000", service: "0", tax: "10000", total: "110000" });
  });

  it("service INCLUDED + pajak ADDED: pajak dari base saja", () => {
    const r = priceOrder({
      lines: lines(105000),
      serviceCharge: { mode: "INCLUDED", rate: 5 },
      tax: { mode: "ADDED", rate: 10 },
    });
    expect(str(r)).toEqual({ subtotal: "105000", service: "5000", tax: "10500", total: "115500" });
  });

  it("pembulatan rupiah half-up", () => {
    const r = priceOrder({
      lines: lines(33333),
      serviceCharge: { mode: "ADDED", rate: 5 }, // 1666.65 → 1667
      tax: { mode: "ADDED", rate: 10 }, // (33333 + 1667) x 10% = 3500
    });
    expect(str(r)).toEqual({ subtotal: "33333", service: "1667", tax: "3500", total: "38500" });
  });

  it("diskon mengurangi base sebelum pajak", () => {
    const r = priceOrder({ lines: lines(100000), discount: 10000, serviceCharge: NONE, tax: { mode: "ADDED", rate: 10 } });
    expect(r.discountAmount.toString()).toBe("10000");
    expect(str(r)).toEqual({ subtotal: "100000", service: "0", tax: "9000", total: "99000" });
  });
});

describe("canTransition", () => {
  it("mengikuti alur status", () => {
    expect(canTransition("PENDING_PAYMENT", "PLACED")).toBe(true);
    expect(canTransition("PLACED", "IN_PREPARATION")).toBe(true);
    expect(canTransition("READY", "COMPLETED")).toBe(true);
    expect(canTransition("READY", "PLACED")).toBe(false);
    expect(canTransition("COMPLETED", "CANCELLED")).toBe(false);
    expect(canTransition("SERVED", "CANCELLED")).toBe(false);
  });
});
