import { env } from "../../config/env";
import { createLocalStorage } from "./local";
import { createS3Storage } from "./s3";
import type { Storage } from "./types";

export { IMMUTABLE_CACHE_CONTROL, type Storage } from "./types";

let instance: Storage | undefined;

// Dibuat saat pertama dipakai, sesuai STORAGE_DRIVER. Test mengganti modul ini (tests/setup/mocks.ts).
export const getStorage = (): Storage => {
  if (!instance) {
    instance =
      env.STORAGE_DRIVER === "s3"
        ? createS3Storage({
            // Sudah dipastikan terisi oleh validasi env saat driver = s3.
            endpoint: env.S3_ENDPOINT!,
            region: env.S3_REGION,
            bucket: env.S3_BUCKET!,
            accessKeyId: env.S3_ACCESS_KEY_ID!,
            secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
          })
        : createLocalStorage(env.MEDIA_LOCAL_DIR);
  }
  return instance;
};

// URL publik untuk sebuah key.
export const mediaBaseUrl = () =>
  env.MEDIA_BASE_URL ?? `http://localhost:${env.PORT}/media`;

export const publicUrl = (key: string) => `${mediaBaseUrl()}/${key}`;
