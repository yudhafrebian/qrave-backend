import type { BillingInterval } from "../../generated/prisma/enums";

export const FREE_PLAN_CODE = "FREE";

// Email pengingat perpanjangan dikirim N hari sebelum periode berakhir.
export const RENEWAL_REMINDER_DAYS = [7, 3, 1] as const;

// Setelah periode berakhir: status PAST_DUE, fitur paket tetap jalan selama masa tenggang.
// Lewat masa tenggang: EXPIRED, business pindah ke paket FREE.
export const GRACE_PERIOD_DAYS = 3;

// Daftar flag fitur yang dikenal aplikasi. Tambah di sini dulu sebelum dipakai.
// Penarikan dana sengaja BUKAN fitur paket: saldo adalah uang milik outlet, jadi tetap
// bisa ditarik walau paket turun ke Free. Yang dibatasi paket cukup pemasukan online-nya.
export const FEATURES = [
  "qrOrdering",
  "onlinePayment",
  "kds",
  "advancedReports",
] as const;

export type Feature = (typeof FEATURES)[number];
export type FeatureFlags = Record<Feature, boolean>;

type PlanDefinition = {
  code: string;
  name: string;
  description: string;
  maxOutlets: number | null; // null = tanpa batas
  maxUsers: number | null;
  features: FeatureFlags;
  prices: {
    interval: BillingInterval;
    amount: number;
    discountAmount?: number;
  }[];
};

// Sumber kebenaran paket. Dipakai oleh prisma/seed.ts dan test.
export const PLAN_DEFINITIONS: PlanDefinition[] = [
  {
    code: FREE_PLAN_CODE,
    name: "Free",
    description: "Untuk mulai mencoba Qrave",
    maxOutlets: 1,
    maxUsers: 2,
    features: {
      qrOrdering: true,
      onlinePayment: false,
      kds: false,
      advancedReports: false,
    },
    prices: [{ interval: "MONTHLY", amount: 0 }],
  },
  {
    code: "BASIC",
    name: "Basic",
    description: "Untuk satu outlet yang sudah berjalan",
    maxOutlets: 1,
    maxUsers: 5,
    features: {
      qrOrdering: true,
      onlinePayment: true,
      kds: true,
      advancedReports: false,
    },
    prices: [
      { interval: "MONTHLY", amount: 99000 },
      { interval: "YEARLY", amount: 1188000, discountAmount: 198000 },
    ],
  },
  {
    code: "PRO",
    name: "Pro",
    description: "Untuk usaha dengan banyak outlet",
    maxOutlets: null,
    maxUsers: null,
    features: {
      qrOrdering: true,
      onlinePayment: true,
      kds: true,
      advancedReports: true,
    },
    prices: [
      { interval: "MONTHLY", amount: 249000 },
      { interval: "YEARLY", amount: 2988000, discountAmount: 498000 },
    ],
  },
];
