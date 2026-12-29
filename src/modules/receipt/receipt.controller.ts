import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404 } from "../../lib/validation";
import * as service from "./receipt.service";

// req.outlet! aman: dijamin oleh loadOutletContext di route.

const outletFrom = (req: Request): service.OutletRef => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
});

const ok = (res: Response, data: unknown) =>
  res.status(200).send({ success: true, data });

export const GetReceiptSetting = async (req: Request, res: Response) => {
  ok(res, await service.getReceiptSetting(req.outlet!.id));
};

export const ReplaceReceiptSetting = async (req: Request, res: Response) => {
  ok(res, await service.replaceReceiptSetting(outletFrom(req), req.body, auditMetaFromReq(req)));
};

export const PreviewReceipt = async (req: Request, res: Response) => {
  ok(res, await service.previewReceipt(req.outlet!.id, req.body));
};

export const PrintReceipt = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  ok(res, await service.printReceipt(outletFrom(req), orderId, auditMetaFromReq(req)));
};

export const GetKitchenSlip = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  ok(res, await service.getKitchenSlip(req.outlet!.id, orderId));
};
