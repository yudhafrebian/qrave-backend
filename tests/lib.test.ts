import { prisma } from "../src/config/prisma";
import { writeAudit } from "../src/lib/audit";
import {
  businessDate,
  formatCounterNumber,
  nextCounter,
} from "../src/lib/counter";
import { calcCharge, money, roundIDR, sum } from "../src/lib/money";
import {
  createBusiness,
  createOutlet,
  createUser,
  resetDb,
} from "./helpers/db";

beforeEach(resetDb);
afterAll(() => prisma.$disconnect());

const makeOutlet = async () => {
  const owner = await createUser({ email: "owner@test.com" });
  const business = await createBusiness(owner.id);
  const outlet = await createOutlet(business.id);
  return { owner, business, outlet };
};

describe("money", () => {
  it("tidak ada floating point error", () => {
    expect(sum([0.1, 0.2]).equals(0.3)).toBe(true);
  });

  it("roundIDR membulatkan half-up ke rupiah utuh", () => {
    expect(roundIDR("1500.5").toString()).toBe("1501");
    expect(roundIDR("1500.49").toString()).toBe("1500");
  });

  it("calcCharge: ADDED, INCLUDED, NONE", () => {
    expect(calcCharge(100000, "ADDED", 11).toString()).toBe("11000");
    expect(calcCharge(111000, "INCLUDED", 11).toString()).toBe("11000");
    expect(calcCharge(100000, "NONE", 11).isZero()).toBe(true);
    expect(calcCharge(money("33333"), "ADDED", 10).toString()).toBe("3333");
  });
});

describe("counter", () => {
  it("businessDate mengikuti timezone outlet", () => {
    const at = new Date("2026-11-30T18:00:00Z"); // = 2026-12-01 01:00 WIB
    expect(businessDate("Asia/Jakarta", at)).toBe("2026-12-01");
    expect(businessDate("UTC", at)).toBe("2026-11-30");
  });

  it("formatCounterNumber", () => {
    expect(formatCounterNumber("ORDER", "2026-11-30", 7)).toBe(
      "ORD-261130-0007",
    );
  });

  it("20 request paralel → 1..20 tanpa duplikat", async () => {
    const { outlet } = await makeOutlet();
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        prisma.$transaction((tx) =>
          nextCounter(tx, outlet.id, "ORDER", "2026-11-30"),
        ),
      ),
    );
    expect([...results].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });

  it("reset per tanggal dan terpisah per type", async () => {
    const { outlet } = await makeOutlet();
    const next = (type: "ORDER" | "KITCHEN_TICKET", date: string) =>
      prisma.$transaction((tx) => nextCounter(tx, outlet.id, type, date));
    expect(await next("ORDER", "2026-11-30")).toBe(1);
    expect(await next("ORDER", "2026-11-30")).toBe(2);
    expect(await next("ORDER", "2026-12-01")).toBe(1);
    expect(await next("KITCHEN_TICKET", "2026-11-30")).toBe(1);
  });
});

describe("audit", () => {
  it("ikut rollback bila transaction gagal", async () => {
    const { business } = await makeOutlet();
    await expect(
      prisma.$transaction(async (tx) => {
        await writeAudit(tx, {
          action: "business.update",
          entity: "Business",
          businessId: business.id,
        });
        throw new Error("gagal");
      }),
    ).rejects.toThrow("gagal");
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("menyimpan Decimal sebagai string dan membuang field sensitif", async () => {
    const { owner } = await makeOutlet();
    await prisma.$transaction((tx) =>
      writeAudit(tx, {
        action: "user.update",
        entity: "User",
        entityId: owner.id,
        userId: owner.id,
        newValues: { price: money("15000"), passwordHash: "rahasia" },
      }),
    );
    const log = await prisma.auditLog.findFirstOrThrow();
    expect(log.actorType).toBe("USER");
    expect(log.newValues).toEqual({ price: "15000" });
  });
});
