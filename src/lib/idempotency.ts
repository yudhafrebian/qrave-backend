import { createHash, randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { prisma } from "../config/prisma";
import type { Prisma } from "../generated/prisma/client";
import { HttpError } from "./errors";

// Kunci idempotensi (header `Idempotency-Key`), opsional.
//
// Client (aplikasi kasir) membuat satu key unik per aksi, mis. UUID, dan memakai key yang
// SAMA saat mengirim ulang aksi itu (timeout, koneksi putus, antrean offline).
// - Request pertama dijalankan; respons suksesnya disimpan di transaksi yang sama.
// - Request ulang dengan key + isi yang sama → respons yang tersimpan, header
//   `Idempotent-Replayed: true`, tanpa membuat data baru.
// - Key sama tapi isi berbeda → 422 idempotency_key_reused.
// - Request yang gagal (4xx/5xx) tidak disimpan, jadi boleh dicoba lagi dengan key yang sama.
// - Dua request paralel dengan key sama: yang kedua menunggu yang pertama selesai.
// Tanpa header → perilaku biasa.

export const IDEMPOTENCY_RETENTION_DAYS = 7;
export const REPLAYED_HEADER = "Idempotent-Replayed";
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

type Tx = Prisma.TransactionClient;

export type Idempotency = {
  scope: string;
  key: string;
  requestHash: string;
  // Diisi true bila respons diambil dari simpanan (dibaca controller untuk header).
  replayed: boolean;
};

// JSON dengan urutan key tetap, supaya isi yang sama selalu menghasilkan hash yang sama.
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
};

export const hashRequest = (payload: unknown) =>
  createHash("sha256").update(JSON.stringify(canonical(payload))).digest("hex");

// Dipanggil controller. scope = jenis aksi + pemilik (outlet / meja), payload = semua
// input yang menentukan hasil (param URL + body tervalidasi).
export const idempotencyFrom = (
  req: Request,
  scope: string,
  payload: unknown,
): Idempotency | null => {
  const raw = req.get("Idempotency-Key");
  if (raw === undefined) return null;
  const key = raw.trim();
  if (!KEY_PATTERN.test(key)) {
    throw new HttpError(
      400,
      "invalid_idempotency_key",
      { "Idempotency-Key": ["8-128 characters: letters, digits, '-' or '_'"] },
      "Invalid Idempotency-Key header",
    );
  }
  return { scope, key, requestHash: hashRequest(payload), replayed: false };
};

export const markReplayed = (res: Response, idem: Idempotency | null) => {
  if (idem?.replayed) res.set(REPLAYED_HEADER, "true");
};

const useStored = <T>(
  row: { requestHash: string; response: Prisma.JsonValue | null },
  idem: Idempotency,
): T => {
  if (row.requestHash !== idem.requestHash) {
    throw new HttpError(
      422,
      "idempotency_key_reused",
      undefined,
      "This Idempotency-Key was already used for a different request",
    );
  }
  idem.replayed = true;
  // Bentuknya JSON (Decimal → string, Date → ISO), sama persis dengan yang dulu dikirim.
  return row.response as T;
};

const where = (idem: Idempotency) => ({
  scope_key: { scope: idem.scope, key: idem.key },
});

// Sebelum transaksi: request ulang yang aslinya sudah selesai langsung dijawab dari simpanan,
// tanpa validasi ulang (meja bisa saja sudah nonaktif, order sudah lunas, dst.).
export const findStoredResponse = async <T>(
  idem: Idempotency | null,
): Promise<T | undefined> => {
  if (!idem) return undefined;
  const row = await prisma.idempotencyKey.findUnique({ where: where(idem) });
  return row ? useStored<T>(row, idem) : undefined;
};

// Langkah PERTAMA di dalam transaksi (sebelum lock lain). Request paralel dengan key yang
// sama tertahan di INSERT ini sampai transaksi pertama commit (→ pakai respons tersimpan)
// atau rollback (→ lanjut dijalankan).
export const claimIdempotencyKey = async <T>(
  tx: Tx,
  idem: Idempotency | null,
): Promise<T | undefined> => {
  if (!idem) return undefined;
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO "IdempotencyKey" ("id", "scope", "key", "requestHash", "createdAt")
    VALUES (${randomUUID()}::uuid, ${idem.scope}, ${idem.key}, ${idem.requestHash}, now())
    ON CONFLICT ("scope", "key") DO NOTHING
    RETURNING "id"`;
  if (inserted.length > 0) return undefined;
  const row = await tx.idempotencyKey.findUniqueOrThrow({ where: where(idem) });
  return useStored<T>(row, idem);
};

// Langkah TERAKHIR di dalam transaksi: simpan respons sukses.
export const saveIdempotentResponse = async (
  tx: Tx,
  idem: Idempotency | null,
  response: unknown,
) => {
  if (!idem) return;
  await tx.idempotencyKey.update({
    where: where(idem),
    data: { response: JSON.parse(JSON.stringify(response)) as Prisma.InputJsonValue },
  });
};

export const purgeIdempotencyKeys = async (now = new Date()) => {
  const before = new Date(now.getTime() - IDEMPOTENCY_RETENTION_DAYS * 86_400_000);
  const { count } = await prisma.idempotencyKey.deleteMany({
    where: { createdAt: { lt: before } },
  });
  return count;
};
