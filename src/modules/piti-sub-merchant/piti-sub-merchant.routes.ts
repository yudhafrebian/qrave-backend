import { Router } from "express";
import multer from "multer";
import { HttpError } from "../../lib/errors";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadBusinessContext, requireBusinessRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./piti-sub-merchant.controller";
import { createSchema, payoutAccountSchema, selfieLinkSchema, signLinkSchema, submitSchema, verificationSchema } from "./piti-sub-merchant.schema";

export const pitiSubMerchantRouter = Router();
const ctx = [requireAuth, loadBusinessContext, requireBusinessRole("OWNER")];

const uploadDocument = (req: any, res: any, next: any) => {
  multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 1, parts: 2 } }).single("file")(req, res, (err: any) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") return next(new HttpError(413, "payload_too_large", undefined, "Document must be at most 15 MB"));
    const reason = err instanceof multer.MulterError ? err.code : "invalid_multipart";
    next(new HttpError(400, "invalid_upload", { upload: [reason] }, "Send multipart/form-data with one file field named 'file' and one text field named 'kind'. Let the client set the Content-Type boundary."));
  });
};

pitiSubMerchantRouter.get("/:businessId/piti/sub-merchants", ...ctx, controller.List);
pitiSubMerchantRouter.post("/:businessId/piti/sub-merchants", ...ctx, validateBody(createSchema), controller.Create);
pitiSubMerchantRouter.get("/:businessId/piti/sub-merchants/:subMerchantId", ...ctx, controller.Detail);
pitiSubMerchantRouter.get("/:businessId/piti/sub-merchants/:subMerchantId/verification", ...ctx, controller.Verification);
pitiSubMerchantRouter.patch("/:businessId/piti/sub-merchants/:subMerchantId/verification", ...ctx, validateBody(verificationSchema), controller.UpdateVerification);
pitiSubMerchantRouter.post("/:businessId/piti/sub-merchants/:subMerchantId/verification/selfie-link", ...ctx, validateBody(selfieLinkSchema), controller.SelfieLink);
pitiSubMerchantRouter.put("/:businessId/piti/sub-merchants/:subMerchantId/payout-account", ...ctx, validateBody(payoutAccountSchema), controller.UpdatePayoutAccount);
pitiSubMerchantRouter.post("/:businessId/piti/sub-merchants/:subMerchantId/documents", ...ctx, uploadDocument, controller.UploadDocument);
pitiSubMerchantRouter.post("/:businessId/piti/sub-merchants/:subMerchantId/submit", ...ctx, validateBody(submitSchema), controller.Submit);
pitiSubMerchantRouter.post("/:businessId/piti/sub-merchants/:subMerchantId/agreement/sign-link", ...ctx, validateBody(signLinkSchema), controller.SignLink);
