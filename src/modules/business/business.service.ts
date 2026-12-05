import { randomBytes } from "node:crypto";
import { prisma } from "../../config/prisma";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError, notFoundError } from "../../lib/errors";
import { ensureFound } from "../../lib/tenant-guard";
import {
  assertCanAddOutlet,
  assertCanAddUser,
  getEntitlement,
  startFreeSubscription,
} from "../plan/plan.service";
import type {
  CreateBusinessInput,
  CreateOutletInput,
  UpdateBusinessInput,
} from "./business.schema";
import * as repo from "./business.repository";

// "Kopi Kenangan Senja!" → "kopi-kenangan-senja-3f9a1c"
const makeSlug = (name: string) => {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "business";
  return `${base}-${randomBytes(3).toString("hex")}`;
};

// User harus sudah terdaftar & aktif (untuk menambah OWNER/ADMIN business).
// Staf outlet dengan email baru dibuatkan akun di modul outlet (addOutletMember).
export const findActiveUserByEmail = async (email: string) => {
  const user = await repo.findUserByEmail(email);
  if (!user || !user.active) {
    throw new HttpError(404, "user_not_found", { email: ["not_registered"] }, "User is not registered");
  }
  return user;
};

// ---------------------------------------------------------------------------
// Business
// ---------------------------------------------------------------------------

// Business baru = OWNER + subscription FREE, dalam satu transaction.
export const createBusiness = (userId: string, input: CreateBusinessInput, meta: AuditMeta) =>
  prisma.$transaction(async (tx) => {
    const business = await repo.createBusinessWithOwner(
      tx,
      { ...input, slug: makeSlug(input.name) },
      userId,
    );
    await startFreeSubscription(tx, business.id);
    await writeAudit(tx, {
      ...meta,
      action: "business.create",
      entity: "Business",
      entityId: business.id,
      businessId: business.id,
      newValues: business,
    });
    return business;
  });

export const listMyBusinesses = async (userId: string) => {
  const businesses = await repo.findBusinessesForUser(userId);

  return businesses.map((b) => {
    const businessRole = b.members[0]?.role ?? null;
    return {
      id: b.id,
      name: b.name,
      slug: b.slug,
      role: businessRole,
      // OWNER/ADMIN melihat semua outlet; staf hanya outlet tempat dia jadi anggota.
      outlets: b.outlets
        .filter((o) => businessRole || o.members.length > 0)
        .map((o) => ({ id: o.id, name: o.name, code: o.code, role: o.members[0]?.role ?? null })),
    };
  });
};

export const getBusiness = async (businessId: string) => {
  const business = ensureFound(await repo.findBusinessById(prisma, businessId));
  const entitlement = await getEntitlement(prisma, businessId);
  return { ...business, entitlement };
};

export const updateBusiness = (businessId: string, input: UpdateBusinessInput, meta: AuditMeta) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(await repo.findBusinessById(tx, businessId));
    const after = await repo.updateBusiness(tx, businessId, input);
    await writeAudit(tx, {
      ...meta,
      action: "business.update",
      entity: "Business",
      entityId: businessId,
      businessId,
      oldValues: before,
      newValues: after,
    });
    return after;
  });

// ---------------------------------------------------------------------------
// Business member (ADMIN)
// ---------------------------------------------------------------------------

export const listBusinessMembers = (businessId: string) => repo.findBusinessMembers(businessId);

export const addBusinessAdmin = async (businessId: string, email: string, meta: AuditMeta) => {
  const user = await findActiveUserByEmail(email);

  return prisma.$transaction(async (tx) => {
    if (await repo.findBusinessMember(tx, businessId, user.id)) {
      throw new HttpError(409, "already_member", undefined, "User is already a member of this business");
    }
    await assertCanAddUser(tx, businessId, user.id);

    // Jadi ADMIN business = akses semua outlet; keanggotaan outlet lamanya tidak dibutuhkan lagi.
    await repo.deleteOutletMembershipsInBusiness(tx, businessId, user.id);

    const member = await repo.createBusinessAdmin(tx, businessId, user.id);
    await writeAudit(tx, {
      ...meta,
      action: "business-member.create",
      entity: "BusinessMember",
      entityId: member.id,
      businessId,
      newValues: { userId: user.id, role: "ADMIN" },
    });
    return member;
  });
};

export const removeBusinessMember = (businessId: string, memberId: string, meta: AuditMeta) =>
  prisma.$transaction(async (tx) => {
    const member = await repo.findBusinessMemberById(tx, businessId, memberId);
    if (!member) throw notFoundError();
    if (member.role === "OWNER") {
      throw new HttpError(403, "cannot_remove_owner", undefined, "The owner cannot be removed");
    }
    await repo.deleteBusinessMember(tx, member.id);
    await writeAudit(tx, {
      ...meta,
      action: "business-member.delete",
      entity: "BusinessMember",
      entityId: member.id,
      businessId,
      oldValues: member,
    });
  });

// ---------------------------------------------------------------------------
// Outlet (dari konteks business)
// ---------------------------------------------------------------------------

export const listOutlets = (businessId: string) => repo.findOutlets(businessId);

export const createOutlet = (businessId: string, input: CreateOutletInput, meta: AuditMeta) =>
  prisma.$transaction(async (tx) => {
    await assertCanAddOutlet(tx, businessId);

    const outlet = await repo.createOutletWithDefaults(tx, businessId, input);
    await writeAudit(tx, {
      ...meta,
      action: "outlet.create",
      entity: "Outlet",
      entityId: outlet.id,
      businessId,
      outletId: outlet.id,
      newValues: outlet,
    });
    return outlet;
  });

// Aktif/nonaktif outlet lewat konteks BUSINESS, karena outlet nonaktif
// tidak bisa diakses lagi lewat /outlets/:outletId (loadOutletContext → 404).
export const setOutletActive = (businessId: string, outletId: string, active: boolean, meta: AuditMeta) =>
  prisma.$transaction(async (tx) => {
    const before = await repo.findOutletInBusiness(tx, businessId, outletId);
    if (!before) throw notFoundError();
    if (before.active === active) return before;

    // Mengaktifkan lagi = menambah outlet aktif → cek kuota paket.
    if (active) await assertCanAddOutlet(tx, businessId);

    const after = await repo.setOutletActive(tx, outletId, active);
    await writeAudit(tx, {
      ...meta,
      action: active ? "outlet.activate" : "outlet.deactivate",
      entity: "Outlet",
      entityId: outletId,
      businessId,
      outletId,
      oldValues: { active: before.active },
      newValues: { active },
    });
    return after;
  });
