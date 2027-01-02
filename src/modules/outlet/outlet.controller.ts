import type { Request, Response } from "express";
import { auditMetaFromReq } from "../../lib/audit";
import { parseIdOr404, parseOrThrow } from "../../lib/validation";
import { listOutletMembersQuerySchema } from "./outlet.schema";
import * as service from "./outlet.service";

// req.outlet! aman: dijamin oleh loadOutletContext di route.

const outletFrom = (req: Request): service.OutletRef => ({
  id: req.outlet!.id,
  businessId: req.outlet!.businessId,
});

const actorFrom = (req: Request): service.Actor => ({
  meta: auditMetaFromReq(req),
  isBusinessAdmin: req.business?.id === req.outlet!.businessId,
});

export const Detail = async (req: Request, res: Response) => {
  const data = await service.getOutlet(req.outlet!.id);
  res.status(200).send({
    success: true,
    data: { ...data, myRole: req.outlet!.role, isBusinessAdmin: actorFrom(req).isBusinessAdmin },
  });
};

export const Update = async (req: Request, res: Response) => {
  const data = await service.updateOutlet(outletFrom(req), req.body, auditMetaFromReq(req));
  res.status(200).send({ success: true, data });
};

export const ListMembers = async (req: Request, res: Response) => {
  const query = parseOrThrow(listOutletMembersQuerySchema, req.query);
  const { items, meta } = await service.listOutletMembers(req.outlet!.id, query);
  res.status(200).send({ success: true, data: items, meta });
};

export const AddMember = async (req: Request, res: Response) => {
  const data = await service.addOutletMember(outletFrom(req), req.body, actorFrom(req));
  res.status(201).send({ success: true, data });
};

export const ResendAccountSetup = async (req: Request, res: Response) => {
  const memberId = parseIdOr404(req.params.memberId);
  await service.resendAccountSetup(outletFrom(req), memberId, actorFrom(req));
  res.status(204).send();
};

export const UpdateMember = async (req: Request, res: Response) => {
  const memberId = parseIdOr404(req.params.memberId);
  const data = await service.updateOutletMemberRole(outletFrom(req), memberId, req.body.role, actorFrom(req));
  res.status(200).send({ success: true, data });
};

export const RemoveMember = async (req: Request, res: Response) => {
  const memberId = parseIdOr404(req.params.memberId);
  await service.removeOutletMember(outletFrom(req), memberId, actorFrom(req));
  res.status(204).send();
};

export const GetChargeSetting = async (req: Request, res: Response) => {
  const data = await service.getChargeSetting(req.outlet!.id);
  res.status(200).send({ success: true, data });
};

export const ReplaceChargeSetting = async (req: Request, res: Response) => {
  const data = await service.replaceChargeSetting(outletFrom(req), req.body, auditMetaFromReq(req));
  res.status(200).send({ success: true, data });
};
