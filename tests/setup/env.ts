import dotenv from "dotenv";
import { tmpdir } from "node:os";
import path from "node:path";

const { parsed = {} } = dotenv.config({ path: ".env.test", override: true, quiet: true });

// src/config/env.ts lalu memuat .env (dev) tanpa override: variabel yang tidak ada di
// .env.test akan terisi dari .env. String kosong = "tidak di-set" bagi schema env, dan
// dotenv tidak menimpanya. Daftar ini: nilai dev yang mengubah perilaku yang diuji.
for (const key of [
  "PAYMENT_GATEWAY_SUBSCRIPTION",
  "PAYMENT_GATEWAY_ORDER",
  "PITI_SECRET_KEY",
  "PITI_WEBHOOK_SECRET",
  "PITI_RETURN_URL",
  "INVOICE_ISSUER_NAME",
  "INVOICE_ISSUER_ADDRESS",
  "INVOICE_ISSUER_TAX_ID",
]) {
  if (!(key in parsed)) process.env[key] = "";
}

// Storage di test selalu lokal (lalu di-mock, lihat mocks.ts); folder /media di folder
// sementara, bukan di dalam repo.
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_LOCAL_DIR = path.join(tmpdir(), "qrave-test-media");
