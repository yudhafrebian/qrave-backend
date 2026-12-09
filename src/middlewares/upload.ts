import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { HttpError } from "../lib/errors";
import { MAX_IMAGE_UPLOAD_BYTES } from "../lib/image";

const fieldError = (field: string, message: string) =>
  new HttpError(400, "validation_failed", { [field]: [message] }, "Invalid Data");

// Terima tepat satu file gambar (multipart/form-data) di field `field`, disimpan di memori
// (maks 5 MB) lalu diproses sharp di service. Isi file divalidasi di lib/image.ts.
export const uploadSingleImage = (field = "image") => {
  const handler = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_UPLOAD_BYTES, files: 1, fields: 5, parts: 10 },
  }).single(field);

  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return next(
            new HttpError(413, "payload_too_large", undefined, "Image must be at most 5 MB"),
          );
        }
        return next(fieldError(field, `Send exactly one file in field "${field}"`));
      }
      // Body multipart rusak (dari busboy).
      if (err) return next(new HttpError(400, "invalid_request", undefined, "Invalid request"));
      if (!req.file) return next(fieldError(field, "Required"));
      next();
    });
  };
};
