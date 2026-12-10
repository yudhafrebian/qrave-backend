import type { Request, Response } from "express";
import z from "zod";
import { HttpError } from "../../lib/errors";
import * as adminService from "./admin.service";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404 } from "../../lib/validation";
import { listUsersQuerySchema, userIdParamSchema } from "./admin.schema";
import { paginationQuerySchema } from "../../lib/pagination";
import * as invoices from "../billing/invoice.service";

const parseOrThrow = <T extends z.ZodType>(
  schema: T,
  data: unknown,
): z.infer<T> => {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(
      400,
      "validation_failed",
      z.flattenError(result.error).fieldErrors,
      "Invalid Data",
    );
  }
  return result.data;
};

export const ListUsers = async (req: Request, res: Response) => {
  const query = parseOrThrow(listUsersQuerySchema, req.query);
  const result = await adminService.listUsers(query);
  res
    .status(200)
    .send({ success: true, data: result.items, meta: result.meta });
};

export const UpdateUserStatus = async (req: Request, res: Response) => {
  const { id } = parseOrThrow(userIdParamSchema, req.params);
  const user = await adminService.updateUserStatus(id, req.body, auditMetaFromReq(req));
  res.status(200).send({ success: true, data: user });
};

export const ActivateSubscription = async (req: Request, res: Response) => {
  const businessId = parseIdOr404(req.params.id);
  const data = await adminService.activateSubscription(businessId, req.body, auditMetaFromReq(req));
  res.status(201).send({ success: true, data });
};

export const ListBusinessInvoices = async (req: Request, res: Response) => {
  const businessId = parseIdOr404(req.params.id);
  const query = parseOrThrow(paginationQuerySchema, req.query);
  const result = await invoices.listInvoices(businessId, query);
  res.status(200).send({ success: true, data: result.items, meta: result.meta });
};

export const InvoiceDetail = async (req: Request, res: Response) => {
  const data = await invoices.getInvoice(parseIdOr404(req.params.id));
  res.status(200).send({ success: true, data });
};
