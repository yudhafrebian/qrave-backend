import type { Request, Response } from "express";
import { parseOrThrow } from "../../lib/validation";
import { reportRangeQuerySchema, topProductsQuerySchema } from "./report.schema";
import * as service from "./report.service";

export const GetSummary = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const data = await service.getSummary(req.outlet!, query);
  res.status(200).send({ success: true, data });
};

export const GetDailySales = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const data = await service.getDailySales(req.outlet!, query);
  res.status(200).send({ success: true, data });
};

export const GetTopProducts = async (req: Request, res: Response) => {
  const query = parseOrThrow(topProductsQuerySchema, req.query);
  const data = await service.getTopProducts(req.outlet!, query);
  res.status(200).send({ success: true, data });
};

// ---------------------------------------------------------------------------
// Laporan lanjutan (fitur advancedReports)
// ---------------------------------------------------------------------------

export const GetHourlySales = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const data = await service.getHourlySales(req.outlet!, query);
  res.status(200).send({ success: true, data });
};

export const GetCategorySales = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const data = await service.getCategorySales(req.outlet!, query);
  res.status(200).send({ success: true, data });
};

export const ExportOrdersCsv = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const { filename, content } = await service.exportOrdersCsv(req.outlet!, query);
  res.status(200).type("text/csv; charset=utf-8").attachment(filename).send(content);
};

export const GetStockReport = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const data = await service.getStockReport(req.outlet!, query);
  res.status(200).send({ success: true, data });
};

export const ExportStockCsv = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const { filename, content } = await service.exportStockCsv(req.outlet!, query);
  res.status(200).type("text/csv; charset=utf-8").attachment(filename).send(content);
};

export const GetOutletComparison = async (req: Request, res: Response) => {
  const query = parseOrThrow(reportRangeQuerySchema, req.query);
  const data = await service.getOutletComparison(req.business!.id, query);
  res.status(200).send({ success: true, data });
};
