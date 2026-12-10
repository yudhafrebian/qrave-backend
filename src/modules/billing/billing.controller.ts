import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { paginationQuerySchema } from "../../lib/pagination";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import * as service from "./billing.service";
import * as invoices from "./invoice.service";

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

export const ListInvoices = async (req: Request, res: Response) => {
  const query = parseOrThrow(paginationQuerySchema, req.query);
  const result = await invoices.listInvoices(req.business!.id, query);
  res.status(200).send({ success: true, data: result.items, meta: result.meta });
};

export const InvoiceDetail = async (req: Request, res: Response) => {
  const invoiceId = parseIdOr404(req.params.invoiceId);
  const data = await invoices.getInvoice(invoiceId, req.business!.id);
  res.status(200).send({ success: true, data });
};
