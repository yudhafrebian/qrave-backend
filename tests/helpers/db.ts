import { prisma } from "../../src/config/prisma";
import { hashPassword } from "../../src/lib/hash-password";
import { OutletRole, Role } from "../../src/generated/prisma/enums";
import { randomUUID } from "node:crypto";
import { seedPlans } from "../../src/modules/plan/plan.seed";
import { startSubscription } from "../../src/modules/plan/plan.service";

export const DEFAULT_PASSWORD = "password-tes-12345";

export const resetDb = async () => {
  const dbName = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  if (!dbName.includes("test"))
    throw new Error("resetDb hanya boleh di database test");

  // Truncate SEMUA tabel (kecuali histori migration) supaya tabel baru
  // otomatis ikut dibersihkan tanpa perlu update daftar manual.
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
  `;
  if (tables.length === 0) return;

  const list = tables.map((t) => `"public"."${t.tablename}"`).join(", ");
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`,
  );
};

const shortId = () => randomUUID().slice(0, 8);

// resetDb menghapus tabel Plan juga → seed ulang di test yang butuh paket.
export const resetDbWithPlans = async () => {
  await resetDb();
  await seedPlans(prisma);
};

// Ganti paket business langsung (tanpa lewat API admin).
export const setPlan = async (businessId: string, planCode: string) => {
  const price = await prisma.planPrice.findFirstOrThrow({
    where: { plan: { code: planCode }, interval: "MONTHLY" },
  });
  return prisma.$transaction((tx) =>
    startSubscription(tx, { businessId, planPriceId: price.id, periodEnd: null }),
  );
};

// Business + owner-nya sebagai BusinessMember OWNER.
export const createBusiness = (
  ownerId: string,
  overrides: { name?: string; active?: boolean } = {},
) =>
  prisma.business.create({
    data: {
      name: overrides.name ?? "Business Test",
      slug: `business-${shortId()}`,
      active: overrides.active ?? true,
      members: { create: { userId: ownerId, role: "OWNER" } },
    },
  });

export const createOutlet = (
  businessId: string,
  overrides: { name?: string; active?: boolean; timezone?: string } = {},
) =>
  prisma.outlet.create({
    data: {
      businessId,
      name: overrides.name ?? "Outlet Test",
      code: `OUT-${shortId()}`,
      active: overrides.active ?? true,
      timezone: overrides.timezone ?? "Asia/Jakarta",
    },
  });

export const addOutletMember = (
  outletId: string,
  userId: string,
  role: OutletRole,
) => prisma.outletMember.create({ data: { outletId, userId, role } });

// Pembayaran / refund tunai butuh shift kasir yang buka. Test yang tidak sedang
// menguji shift cukup membuka satu shift langsung di database.
export const openShift = (outletId: string, openingCash = 0) =>
  prisma.cashShift.create({ data: { outletId, openingCash } });

type CreateUserOptions = {
  email: string;
  name: string;
  password: string | null;
  role: Role;
  active: boolean;
  verified: boolean;
};

export const createUser = async (
  overrides: Partial<CreateUserOptions> = {},
) => {
  const password =
    overrides.password === undefined ? DEFAULT_PASSWORD : overrides.password;
  return prisma.user.create({
    data: {
      email: overrides.email ?? "user@test.com",
      name: overrides.name ?? "User Test",
      passwordHash: password ? await hashPassword(password) : null,
      role: overrides.role ?? Role.USER,
      active: overrides.active ?? true,
      emailVerifiedAt: overrides.verified === false ? null : new Date(),
    },
  });
};
