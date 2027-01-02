import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { listOutletsQuerySchema } from "./business.schema";
import * as service from "./business.service";

// req.user! dan req.business! aman: dijamin oleh requireAuth / loadBusinessContext di route.

export const Create = async (req: Request, res: Response) => {
  const business = await service.createBusiness(req.user!.id, req.body, auditMetaFromReq(req));
  res.status(201).send({ success: true, data: business });
};

export const ListMine = async (req: Request, res: Response) => {
  const data = await service.listMyBusinesses(req.user!.id);
  res.status(200).send({ success: true, data });
};

export const Detail = async (req: Request, res: Response) => {
  const data = await service.getBusiness(req.business!.id);
  res.status(200).send({ success: true, data: { ...data, myRole: req.business!.role } });
};

export const Update = async (req: Request, res: Response) => {
  const data = await service.updateBusiness(req.business!.id, req.body, auditMetaFromReq(req));
  res.status(200).send({ success: true, data });
};

export const CloseCheck = async (req: Request, res: Response) => {
  const data = await service.getCloseCheck(req.business!.id);
  res.status(200).send({ success: true, data });
};

export const Close = async (req: Request, res: Response) => {
  const data = await service.closeBusiness(req.business!.id, req.user!, req.body, auditMetaFromReq(req));
  res.status(200).send({ success: true, data });
};

export const ListMembers = async (req: Request, res: Response) => {
  const data = await service.listBusinessMembers(req.business!.id);
  res.status(200).send({ success: true, data });
};

export const AddMember = async (req: Request, res: Response) => {
  const data = await service.addBusinessAdmin(req.business!.id, req.body.email, auditMetaFromReq(req));
  res.status(201).send({ success: true, data });
};

export const RemoveMember = async (req: Request, res: Response) => {
  const memberId = parseIdOr404(req.params.memberId);
  await service.removeBusinessMember(req.business!.id, memberId, auditMetaFromReq(req));
  res.status(204).send();
};

export const ListOutlets = async (req: Request, res: Response) => {
  const query = parseOrThrow(listOutletsQuerySchema, req.query);
  const { items, meta } = await service.listOutlets(req.business!.id, query);
  res.status(200).send({ success: true, data: items, meta });
};

export const CreateOutlet = async (req: Request, res: Response) => {
  const data = await service.createOutlet(req.business!.id, req.body, auditMetaFromReq(req));
  res.status(201).send({ success: true, data });
};

export const SetOutletStatus = async (req: Request, res: Response) => {
  const outletId = parseIdOr404(req.params.outletId);
  const data = await service.setOutletActive(req.business!.id, outletId, req.body.active, auditMetaFromReq(req));
  res.status(200).send({ success: true, data });
};
