import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404 } from "../../lib/validation";
import { notFoundError } from "../../lib/errors";
import { idempotencyFrom, markReplayed } from "../../lib/idempotency";
import { qrTokenSchema } from "../table/table.schema";
import * as service from "./payment.service";

// req.user! / req.outlet! aman: dijamin oleh requireAuth / loadOutletContext di route.

const outletFrom = (req: Request): service.OutletRef => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
  timezone: req.outlet!.timezone,
});

export const RecordPayment = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  const idem = idempotencyFrom(req, `payment.record:${req.outlet!.id}`, {
    orderId,
    body: req.body,
  });
  const data = await service.recordPayment(
    outletFrom(req),
    orderId,
    req.body,
    { userId: req.user!.id, meta: auditMetaFromReq(req) },
    idem,
  );
  markReplayed(res, idem);
  res.status(201).send({ success: true, data });
};

export const RefundPayment = async (req: Request, res: Response) => {
  const paymentId = parseIdOr404(req.params.paymentId);
  const data = await service.refundPayment(
    outletFrom(req),
    paymentId,
    req.body,
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};

export const CreateCashRefund = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  const idem = idempotencyFrom(req, `order.cash-refund:${req.outlet!.id}`, {
    orderId,
    body: req.body,
  });
  const data = await service.createCashRefund(
    outletFrom(req),
    orderId,
    req.body,
    auditMetaFromReq(req),
    idem,
  );
  markReplayed(res, idem);
  res.status(201).send({ success: true, data });
};

// ---------------------------------------------------------------------------
// Publik: pelanggan membayar order QR secara online
// ---------------------------------------------------------------------------

const readQrToken = (req: Request) => {
  const parsed = qrTokenSchema.safeParse(req.params.qrToken);
  if (!parsed.success) throw notFoundError();
  return parsed.data;
};

export const StartOnlinePayment = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  const data = await service.startOnlinePayment(readQrToken(req), orderId, auditMetaFromReq(req));
  // 200 = checkout lama dipakai ulang, 201 = checkout baru.
  res.status(data.reused ? 200 : 201).send({ success: true, data });
};

export const OnlinePaymentStatus = async (req: Request, res: Response) => {
  const orderId = parseIdOr404(req.params.orderId);
  const data = await service.getOnlinePaymentStatus(readQrToken(req), orderId);
  res.status(200).send({ success: true, data });
};