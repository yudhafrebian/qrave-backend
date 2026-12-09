import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { HttpError } from "./errors";
import { publicUrl } from "./storage";

// Batas ukuran file yang diterima (sebelum diproses). Hasil WebP jauh lebih kecil.
export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;

// Format masukan yang diterima. Dicek dari isi file (bukan nama/ekstensi/Content-Type).
const ACCEPTED_FORMATS = new Set(["jpeg", "png", "webp"]);

// Ukuran hasil (sisi terpanjang, px). sm = daftar menu, lg = detail produk.
export const IMAGE_SIZES = { sm: 400, lg: 1200 } as const;
type ImageSize = keyof typeof IMAGE_SIZES;

export type ProcessedImage = Record<ImageSize, Buffer>;

const invalidImage = () =>
  new HttpError(
    422,
    "invalid_image",
    undefined,
    "File must be a JPEG, PNG or WebP image",
  );

// Validasi lalu buat versi WebP per ukuran:
// - rotate(): putar sesuai orientasi EXIF dari kamera HP;
// - metadata (EXIF, termasuk lokasi GPS) tidak ikut ditulis ke hasil;
// - tidak diperbesar bila gambar asli lebih kecil.
// limitInputPixels menolak "decompression bomb" (file kecil, resolusi raksasa).
export const processImage = async (input: Buffer): Promise<ProcessedImage> => {
  const options = { limitInputPixels: 50_000_000, failOn: "error" } as const;
  let format: string | undefined;
  try {
    format = (await sharp(input, options).metadata()).format;
  } catch {
    throw invalidImage();
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) throw invalidImage();

  const render = (size: number) =>
    sharp(input, options)
      .rotate()
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();

  try {
    const [sm, lg] = await Promise.all([render(IMAGE_SIZES.sm), render(IMAGE_SIZES.lg)]);
    return { sm, lg };
  } catch {
    throw invalidImage();
  }
};

// Key dasar di database, mis. "products/<id>/<acak>". File: <key>-sm.webp dan <key>-lg.webp.
// Bagian acak membuat setiap upload punya URL baru → aman di-cache selamanya.
export const newImageKey = (folder: string) =>
  `${folder}/${randomBytes(12).toString("hex")}`;

export const imageFileKeys = (baseKey: string) =>
  (Object.keys(IMAGE_SIZES) as ImageSize[]).map((size) => ({
    size,
    key: `${baseKey}-${size}.webp`,
  }));

// Bentuk yang dikirim ke frontend.
export const imageUrls = (baseKey: string | null) =>
  baseKey
    ? {
        small: publicUrl(`${baseKey}-sm.webp`),
        large: publicUrl(`${baseKey}-lg.webp`),
      }
    : null;
