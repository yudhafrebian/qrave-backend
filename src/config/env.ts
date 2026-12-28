import dotenv from "dotenv";
import z = require("zod");

dotenv.config({ quiet: true });

// "" (baris env kosong) dianggap tidak diisi.
const optionalText = (max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().trim().max(max).optional(),
  );

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: z.string().min(1).optional(),
  // Maksimal koneksi database per instance. Total semua instance harus di bawah
  // max_connections PostgreSQL (default 100, sisakan untuk migrasi & admin).
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(200).default(10),
  // Saat SIGTERM: berapa ms instance tetap melayani sambil /api/health = 503,
  // supaya load balancer sempat memindahkan trafik sebelum server ditutup.
  SHUTDOWN_DRAIN_MS: z.coerce.number().int().min(0).max(60_000).default(0),
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be at least 32 characters long"),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  APP_NAME: z.string().min(1).default("Qrave"),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  SMTP_USER: z.string().min(1),
  SMTP_PASS: z.string().min(1),
  MAIL_FROM: z.string().min(1),
  // Midtrans (opsional): tanpa server key, fitur pembayaran online mati (503).
  MIDTRANS_SERVER_KEY: z.string().min(1).optional(),
  MIDTRANS_IS_PRODUCTION: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // DOKU Checkout (opsional): Client ID & Secret Key dari Back Office → API Keys.
  DOKU_CLIENT_ID: z.string().min(1).optional(),
  DOKU_SECRET_KEY: z.string().min(1).optional(),
  DOKU_IS_PRODUCTION: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  // Piti by Layerbeat (opsional): secret key dari dashboard → Developer → API key.
  // lbp_test_… = mode test, lbp_live_… = live (base URL sama).
  PITI_SECRET_KEY: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().regex(/^lbp_(test|live)_\S+$/, "must start with lbp_test_ or lbp_live_").optional(),
  ),
  // Secret webhook (whsec_…). Kosong = webhook Piti ditolak 503; status tetap bisa dicek lewat polling.
  PITI_WEBHOOK_SECRET: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().regex(/^whsec_\S+$/, "must start with whsec_").optional(),
  ),
  // Halaman frontend tujuan pembeli setelah membayar (https). Kosong = URL bawaan di dashboard Piti.
  PITI_RETURN_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.string().url().optional(),
  ),
  // Dana online ditahan X hari sebelum bisa ditarik (settlement Midtrans ±D+1..D+2).
  BALANCE_HOLD_DAYS: z.coerce.number().int().min(0).default(2),
  // Interval semua job berkala (settlement saldo + siklus langganan). 0 = tidak jalan otomatis.
  SETTLEMENT_INTERVAL_MINUTES: z.coerce.number().int().min(0).default(60),
  // Order QR yang menahan stok dan tidak dibayar dibatalkan otomatis setelah X menit tanpa
  // aktivitas (stok kembali). 0 = tidak pernah.
  UNPAID_ORDER_EXPIRY_MINUTES: z.coerce.number().int().min(0).default(30),
  // Kunci AES-256 (32 byte, base64) untuk data sensitif mis. nomor rekening.
  // Buat: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  // HILANG = semua nomor rekening tidak bisa dibaca lagi. Simpan di password manager.
  DATA_ENCRYPTION_KEY: z
    .string()
    .refine(
      (v) => Buffer.from(v, "base64").length === 32,
      "must be 32 bytes base64",
    ),
  // Penarikan dana (Rupiah).
  WITHDRAWAL_MIN_AMOUNT: z.coerce.number().int().min(1).default(50000),
  WITHDRAWAL_FEE: z.coerce.number().int().min(0).default(0),
  // Gateway untuk checkout baru. Transaksi lama tetap memakai gateway di kolom `provider`.
  PAYMENT_GATEWAY: z.enum(["midtrans", "doku", "piti"]).default("midtrans"),
  // Opsional: gateway terpisah per jenis pembayaran. Kosong = ikut PAYMENT_GATEWAY.
  // Langganan = owner membayar Qrave. Order = pelanggan membayar makanan di halaman QR;
  // "none" mematikan bayar online order di seluruh platform (pelanggan bayar di kasir).
  PAYMENT_GATEWAY_SUBSCRIPTION: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["midtrans", "doku", "piti"]).optional(),
  ),
  PAYMENT_GATEWAY_ORDER: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(["midtrans", "doku", "piti", "none"]).optional(),
  ),
  // Opsional, untuk banyak instance di belakang load balancer (rate limit, realtime,
  // kunci job dibagi lewat Redis). Kosong = semua di memori proses (satu instance).
  REDIS_URL: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z
      .string()
      .regex(/^rediss?:\/\//, "must start with redis:// or rediss://")
      .optional(),
  ),
  // false = instance ini tidak menjalankan job terjadwal (mis. hanya worker yang menjalankan).
  RUN_JOBS: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  // Penyimpanan foto (produk). local = folder di server, dilayani di /media
  // (development, atau satu VPS dengan volume bersama). s3 = object storage
  // kompatibel S3 (Cloudflare R2, dll.). Lihat doc 23 bagian Foto produk.
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  MEDIA_LOCAL_DIR: z.string().min(1).default("uploads"),
  // URL publik awal file, tanpa "/" di akhir. Kosong + local = http://localhost:PORT/media.
  MEDIA_BASE_URL: z
    .string()
    .url()
    .transform((v) => v.replace(/\/+$/, ""))
    .optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).default("auto"),
  S3_BUCKET: z.string().min(1).optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // Penerbit invoice langganan (opsional). Kosong = bagian itu tidak ditampilkan.
  INVOICE_ISSUER_NAME: optionalText(200),
  INVOICE_ISSUER_ADDRESS: optionalText(500),
  INVOICE_ISSUER_TAX_ID: optionalText(50),
  // Mode load test (lokal / staging): payment gateway & email tiruan, rate limit mati.
  // Ditolak saat NODE_ENV=production. Lihat loadtest/README.md.
  LOAD_TEST: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
})
  .refine((v) => !(v.NODE_ENV === "production" && v.LOAD_TEST), {
    path: ["LOAD_TEST"],
    message: "must not be true in production",
  })
  .superRefine((v, ctx) => {
    if (v.STORAGE_DRIVER !== "s3") return;
    const required = [
      "S3_ENDPOINT",
      "S3_BUCKET",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
      "MEDIA_BASE_URL",
    ] as const;
    for (const key of required) {
      if (!v[key]) {
        ctx.addIssue({ code: "custom", path: [key], message: "required when STORAGE_DRIVER=s3" });
      }
    }
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error(`Missing required env:`);
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
