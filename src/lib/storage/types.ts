// Penyimpanan file publik (foto produk). Key = path relatif, mis. "products/<id>/<acak>-sm.webp".
// Key yang sama tidak pernah ditimpa: setiap upload memakai key acak baru, sehingga
// file boleh di-cache selamanya oleh browser/CDN.
export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  // Key yang tidak ada diabaikan (tidak error).
  delete(keys: string[]): Promise<void>;
}

// Header cache untuk file yang tidak pernah berubah isinya.
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
