import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404 } from "../../lib/validation";
import * as service from "./billing.service";

export const Checkout = async (req: Request, res: Response) => {
  const data = await service.createCheckout(
    req.business!.id,
    req.body.planPriceId,
    auditMetaFromReq(req),
  );
  res.status(201).send({ success: true, data });
};

export const PaymentDetail = async (req: Request, res: Response) => {
  const paymentId = parseIdOr404(req.params.paymentId);
  const data = await service.getPayment(req.business!.id, paymentId);
  res.status(200).send({ success: true, data });
};
