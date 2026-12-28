import type { Request, Response } from "express";
import { HttpError } from "../../lib/errors";
import { parseIdOr404 } from "../../lib/validation";
import * as service from "./piti-sub-merchant.service";

export const List = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.list(req.business!.id) });

export const Create = async (req: Request, res: Response) => {
  const key = req.get("Idempotency-Key")?.trim();
  if (!key || key.length < 8 || key.length > 200)
    throw new HttpError(400, "idempotency_key_required", undefined, "Send an Idempotency-Key header (8-200 characters)");
  const data = await service.create(req.business!.id, req.user!.id, req.body, key);
  res.status(201).send({ success: true, data });
};

export const Detail = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.detail(req.business!.id, parseIdOr404(req.params.subMerchantId)) });

export const Verification = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.getVerification(req.business!.id, parseIdOr404(req.params.subMerchantId)) });

export const SignLink = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.resendSignLink(req.business!.id, parseIdOr404(req.params.subMerchantId), req.body) });

export const SelfieLink = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.sendSelfieLink(req.business!.id, parseIdOr404(req.params.subMerchantId), req.body) });

export const UpdateVerification = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.updateVerification(req.business!.id, parseIdOr404(req.params.subMerchantId), req.body) });

export const UpdatePayoutAccount = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.updatePayoutAccount(req.business!.id, parseIdOr404(req.params.subMerchantId), req.body) });

export const UploadDocument = async (req: Request, res: Response) => {
  if (!req.file) throw new HttpError(400, "validation_failed", { file: ["required"] }, "Invalid Data");
  const kind = typeof req.body?.kind === "string" ? req.body.kind.trim().toLowerCase() : "";
  // selfie/selfie_pose hanya lewat kamera Piti (SelfieLink); business_photo hanya untuk cabang.
  const allowedKinds = ["ktp", "npwp", "nib", "akta", "akta_perubahan", "sk_kemenkumham", "bank_book", "other"];
  if (!allowedKinds.includes(kind)) {
    throw new HttpError(400, "validation_failed", { kind: [`must be one of: ${allowedKinds.join(", ")}`] }, "Invalid Data");
  }
  res.status(201).send({ success: true, data: await service.uploadDocument(req.business!.id, parseIdOr404(req.params.subMerchantId), req.file, kind) });
};

export const Submit = async (req: Request, res: Response) =>
  res.status(200).send({ success: true, data: await service.submit(req.business!.id, parseIdOr404(req.params.subMerchantId), req.body) });
