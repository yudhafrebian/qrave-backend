import z from "zod";
import { forbiddenError, HttpError, notFoundError } from "../lib/errors";
import type { NextFunction, Request, Response } from "express";
import { prisma } from "../config/prisma";
import type { BusinessRole, OutletRole } from "../generated/prisma/enums";

const uuidSchema = z.uuid();

const unauthenticated = () =>
  new HttpError(401, "unauthenticated", undefined, "Please login first");

// Business disuspend super admin. Hanya untuk anggotanya; orang luar tetap 404.
export const businessSuspendedError = () =>
  new HttpError(
    403,
    "business_suspended",
    undefined,
    "This business has been suspended. Please contact support",
  );

const readIdParam = (req: Request, name: string): string => {
  const result = uuidSchema.safeParse(req.params[name]);

  if (!result.success) throw notFoundError();
  return result.data;
};

export const loadBusinessContext = async (
  req: Request,
  _res: Response,
  next: NextFunction,
) => {
  if (!req.user) throw unauthenticated();
  const businessId = readIdParam(req, "businessId");

  const member = await prisma.businessMember.findFirst({
    where: { businessId, userId: req.user.id },
    select: { role: true, business: { select: { active: true, closedAt: true } } },
  });

  // Business yang ditutup owner sudah "tidak ada" → 404, sama seperti orang luar.
  if (!member || member.business.closedAt) throw notFoundError();
  if (!member.business.active) throw businessSuspendedError();

  req.business = { id: businessId, role: member.role };
  next();
};

// Akses user ke outlet: OWNER/ADMIN business pemilik outlet, ATAU anggota outlet.
// null = tidak punya akses (atau outlet/business nonaktif).
// Dipakai oleh loadOutletContext dan oleh koneksi realtime (Socket.IO).
export const resolveOutletAccess = async (userId: string, outletId: string) => {
  const outlet = await prisma.outlet.findFirst({
    where: { id: outletId, active: true, business: { active: true } },
    select: {
      id: true,
      businessId: true,
      timezone: true,
      members: { where: { userId }, select: { role: true }, take: 1 },
      business: {
        select: {
          members: { where: { userId }, select: { role: true }, take: 1 },
        },
      },
    },
  });
  if (!outlet) return null;

  const businessRole = outlet.business.members[0]?.role ?? null;
  const outletRole = outlet.members[0]?.role ?? null;
  if (!businessRole && !outletRole) return null;

  return {
    outlet: { id: outlet.id, businessId: outlet.businessId, timezone: outlet.timezone },
    businessRole,
    outletRole,
  };
};

// Outlet aktif milik business yang disuspend, dan user adalah anggota outlet/business-nya.
// Dipanggil hanya saat resolveOutletAccess gagal, untuk memilih 403 vs 404.
export const isSuspendedOutletMember = async (userId: string, outletId: string) =>
  (await prisma.outlet.count({
    where: {
      id: outletId,
      active: true,
      business: { active: false, closedAt: null },
      OR: [
        { members: { some: { userId } } },
        { business: { members: { some: { userId } } } },
      ],
    },
  })) > 0;

export const loadOutletContext = async (req: Request, _res: Response, next: NextFunction) => {
  if (!req.user) throw unauthenticated();
  const outletId = readIdParam(req, "outletId");

  const access = await resolveOutletAccess(req.user.id, outletId);
  if (!access) {
    if (await isSuspendedOutletMember(req.user.id, outletId)) throw businessSuspendedError();
    throw notFoundError();
  }

  req.outlet = { ...access.outlet, role: access.outletRole };
  if (access.businessRole) {
    req.business = { id: access.outlet.businessId, role: access.businessRole };
  }
  next();
};

export const requireBusinessRole =
  (...allowed: [BusinessRole, ...BusinessRole[]]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    // Lupa memasang loadBusinessContext/loadOutletContext = bug developer.
        if (!req.business) {
          // Di route outlet, staf outlet (bukan anggota business) memang tidak
          // punya req.business → bukan bug, cukup 403.
          if (req.outlet) return next(forbiddenError());
          return next(
            new Error("requireBusinessRole: business context belum dimuat"),
          );
        }
    if (!allowed.includes(req.business.role)) return next(forbiddenError());
    next();
  };

export const requireOutletRole =
  (...allowed: [OutletRole, ...OutletRole[]]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.outlet) {
      return next(new Error("requireOutletRole: outlet context belum dimuat"));
    }
    if (req.business && req.business.id === req.outlet.businessId)
      return next();
    if (req.outlet.role && allowed.includes(req.outlet.role)) return next();
    next(forbiddenError());
  };
