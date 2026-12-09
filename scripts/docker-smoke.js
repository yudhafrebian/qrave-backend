// Uji asap image Docker runtime (dipakai CI). Dijalankan DI DALAM container:
//   docker run --rm -v "$PWD/scripts/docker-smoke.js:/app/smoke.js:ro" --entrypoint node qrave-backend:ci smoke.js
// Menangkap masalah yang tidak terlihat di test biasa karena hanya muncul di image Alpine:
// format modul Prisma Client, binary native sharp, dan file yang tidak ikut ter-copy.
const assert = require("node:assert/strict");

// Env dummy secukupnya supaya validasi env lolos. Tidak ada koneksi yang dibuka.
Object.assign(process.env, {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://smoke:smoke@127.0.0.1:1/smoke",
  JWT_SECRET: "x".repeat(32),
  GOOGLE_CLIENT_ID: "smoke.apps.googleusercontent.com",
  SMTP_HOST: "localhost",
  SMTP_USER: "smoke",
  SMTP_PASS: "smoke",
  MAIL_FROM: "Smoke <smoke@example.com>",
  DATA_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
});

(async () => {
  // Memuat seluruh aplikasi (route, Prisma Client, template email) tanpa menyalakan server.
  require("./dist/app.js");
  console.log("ok: aplikasi termuat");

  const sharp = require("sharp");
  const { processImage } = require("./dist/lib/image.js");
  const png = await sharp({
    create: { width: 2000, height: 1000, channels: 3, background: "#6f4e37" },
  })
    .png()
    .toBuffer();
  const out = await processImage(png);
  const sm = await sharp(out.sm).metadata();
  const lg = await sharp(out.lg).metadata();
  assert.deepEqual([sm.format, sm.width, sm.height], ["webp", 400, 200]);
  assert.deepEqual([lg.format, lg.width, lg.height], ["webp", 1200, 600]);
  console.log(`ok: sharp ${sharp.versions.vips} (${process.platform}-${process.arch})`);

  process.exit(0);
})().catch((err) => {
  console.error("GAGAL:", err);
  process.exit(1);
});
