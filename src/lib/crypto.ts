import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { env } from "../config/env";

// ---------------------------------------------------------------------------
// Enkripsi data sensitif (AES-256-GCM). Format tersimpan: "v1.<iv>.<tag>.<data>" (base64url).
// GCM juga mendeteksi data yang diubah (decrypt gagal).
// ---------------------------------------------------------------------------

const KEY = () => Buffer.from(env.DATA_ENCRYPTION_KEY, "base64");

export const encrypt = (plain: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", KEY(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv, tag, data]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
};

export const decrypt = (stored: string) => {
  const [version, iv, tag, data] = stored.split(".");
  if (version !== "v1" || !iv || !tag || !data)
    throw new Error("decrypt: format tidak dikenal");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    KEY(),
    Buffer.from(iv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(data, "base64url")),
    decipher.final(),
  ]).toString("utf8");
};

// "1234567890" → "******7890"
export const maskTail = (value: string, visible = 4) =>
  value.length <= visible
    ? value
    : `${"*".repeat(value.length - visible)}${value.slice(-visible)}`;

// ---------------------------------------------------------------------------
// Kode OTP
// ---------------------------------------------------------------------------

export const generateOtpCode = () =>
  randomInt(0, 1_000_000).toString().padStart(6, "0");

// HMAC (bukan SHA polos): 6 digit = 1 juta kombinasi, hash polos mudah ditebak bila DB bocor.
// `scope` (userId + tujuan) membuat hash kode yang sama berbeda antar user/tujuan.
export const hashOtpCode = (scope: string, code: string) =>
  createHmac("sha256", env.JWT_SECRET).update(`${scope}:${code}`).digest("hex");

export const safeEqualHex = (a: string, b: string) => {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
};
