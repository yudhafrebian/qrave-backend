import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { listTicketsQuerySchema } from "./kitchen.schema";
import * as service from "./kitchen.service";

// req.outlet! aman: dijamin oleh loadOutletContext di route.

export const ListTickets = async (req: Request, res: Response) => {
  const query = parseOrThrow(listTicketsQuerySchema, req.query);
  // Diambil SEBELUM query, supaya perubahan yang terjadi selama query tidak terlewat.
  // Client memakai nilai ini sebagai `updatedSince` pada polling berikutnya.
  const serverTime = new Date().toISOString();
  const data = await service.listTickets(req.outlet!.id, query);
  res.status(200).send({ success: true, data, meta: { serverTime } });
};

export const UpdateTicketStatus = async (req: Request, res: Response) => {
  const ticketId = parseIdOr404(req.params.ticketId);
  const data = await service.updateTicketStatus(
    req.outlet!.id,
    ticketId,
    req.body.status,
  );
  res.status(200).send({ success: true, data });
};

export const UpdateTicketItemStatus = async (req: Request, res: Response) => {
  const ticketId = parseIdOr404(req.params.ticketId);
  const itemId = parseIdOr404(req.params.itemId);
  const data = await service.updateTicketItemStatus(
    req.outlet!.id,
    ticketId,
    itemId,
    req.body.status,
  );
  res.status(200).send({ success: true, data });
};

// Bahan habis: item tidak bisa dibuat → kasir menindaklanjuti, produk ditandai habis.
export const MarkTicketItemUnavailable = async (req: Request, res: Response) => {
  const ticketId = parseIdOr404(req.params.ticketId);
  const itemId = parseIdOr404(req.params.itemId);
  const data = await service.markTicketItemUnavailable(
    req.outlet!,
    ticketId,
    itemId,
    auditMetaFromReq(req),
  );
  res.status(200).send({ success: true, data });
};
