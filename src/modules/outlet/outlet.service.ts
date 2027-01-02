import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { writeAudit, type AuditMeta } from "../../lib/audit";
import { HttpError, notFoundError } from "../../lib/errors";
import { paginated } from "../../lib/pagination";
import { ensureFound } from "../../lib/tenant-guard";
import { isPendingSetup, sendAccountSetup } from "../auth/auth.service";
import { assertCanAddUser } from "../plan/plan.service";
import type {
  ChargeSettingInput,
  ListOutletMembersQuery,
  OutletRoleInput,
  UpdateOutletInput,
} from "./outlet.schema";
import * as repo from "./outlet.repository";

type Db = Prisma.TransactionClient | typeof prisma;

// Outlet yang sedang diakses (dari req.outlet).
export type OutletRef = { id: string; businessId: string };

// Konteks pelaku: dipakai untuk aturan siapa boleh mengelola role apa.
export type Actor = { meta: AuditMeta; isBusinessAdmin: boolean };

// ---------------------------------------------------------------------------
// Charge setting (pajak & service charge)
// ---------------------------------------------------------------------------

// Dipakai juga oleh P4 (order) di dalam transaction.
export const getActiveChargeSetting = (db: Db, outletId: string, at: Date = new Date()) =>
  repo.findActiveChargeSetting(db, outletId, at);

export const getChargeSetting = (outletId: string) => getActiveChargeSetting(prisma, outletId);

// Tidak pernah mengedit setting lama (histori untuk laporan): tutup yang
// berjalan (effectiveUntil = now), lalu buat yang baru mulai now.
// Dengan cara ini periode tidak mungkin tumpang tindih.
export const replaceChargeSetting = (outlet: OutletRef, input: ChargeSettingInput, meta: AuditMeta) =>
  prisma.$transaction(async (tx) => {
    // Kunci outlet supaya dua request paralel tidak sama-sama membuat setting "berjalan".
    await repo.lockOutlet(tx, outlet.id);

    const now = new Date();
    const before = await repo.findActiveChargeSetting(tx, outlet.id, now);
    await repo.closeRunningChargeSettings(tx, outlet.id, now);
    const after = await repo.createChargeSetting(tx, {
      outletId: outlet.id,
      taxMode: input.tax.mode,
      taxName: input.tax.name,
      taxRate: input.tax.rate,
      serviceChargeMode: input.serviceCharge.mode,
      serviceChargeName: input.serviceCharge.name,
      serviceChargeRate: input.serviceCharge.rate,
      effectiveFrom: now,
    });
    await writeAudit(tx, {
      ...meta,
      action: "charge-setting.replace",
      entity: "OutletChargeSetting",
      entityId: after.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: before,
      newValues: after,
    });
    return after;
  });

// ---------------------------------------------------------------------------
// Outlet
// ---------------------------------------------------------------------------

export const getOutlet = async (outletId: string) => {
  const outlet = ensureFound(await repo.findOutletById(prisma, outletId));
  const chargeSetting = await getActiveChargeSetting(prisma, outletId);
  return { ...outlet, chargeSetting };
};

export const updateOutlet = (outlet: OutletRef, input: UpdateOutletInput, meta: AuditMeta) =>
  prisma.$transaction(async (tx) => {
    const before = ensureFound(await repo.findOutletById(tx, outlet.id));
    const after = await repo.updateOutlet(tx, outlet.id, input);
    await writeAudit(tx, {
      ...meta,
      action: "outlet.update",
      entity: "Outlet",
      entityId: outlet.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: before,
      newValues: after,
    });
    return after;
  });

// ---------------------------------------------------------------------------
// Outlet member
// ---------------------------------------------------------------------------

// MANAGER hanya boleh mengelola CASHIER & KITCHEN_STAFF.
// Menambah / mengubah / menghapus MANAGER = khusus OWNER/ADMIN business.
const assertCanManage = (actor: Actor, role: OutletRoleInput) => {
  if (role === "MANAGER" && !actor.isBusinessAdmin) {
    throw new HttpError(
      403,
      "forbidden",
      { role: ["manager_requires_business_admin"] },
      "Only business owner/admin can manage managers",
    );
  }
};

export const listOutletMembers = async (outletId: string, query: ListOutletMembersQuery) => {
  const [items, total] = await repo.findOutletMembers(outletId, query);
  return paginated(items, total, query);
};

const ROLE_LABEL: Record<OutletRoleInput, string> = {
  MANAGER: "Manager",
  CASHIER: "Kasir",
  KITCHEN_STAFF: "Staf Dapur",
};

const userNotFound = () =>
  new HttpError(404, "user_not_found", { email: ["not_registered"] }, "User is not registered");

// Email sudah terdaftar → user itu dijadikan anggota.
// Email belum terdaftar → akun staf dibuatkan (tanpa password), lalu staf
// menerima email untuk membuat password sendiri. Owner tidak pernah tahu password staf.
export const addOutletMember = async (
  outlet: OutletRef,
  input: { email: string; role: OutletRoleInput; name?: string | undefined },
  actor: Actor,
) => {
  assertCanManage(actor, input.role);

  const result = await prisma.$transaction(async (tx) => {
    let user = await repo.findUserByEmail(tx, input.email);
    if (user && !user.active) throw userNotFound();

    const accountCreated = !user;
    if (!user) {
      if (!input.name) {
        throw new HttpError(
          400,
          "validation_failed",
          { name: ["required_for_new_account"] },
          "Name is required to create a new staff account",
        );
      }
      // Ikut rollback bila langkah di bawah gagal (mis. kuota paket habis).
      user = await repo.createPendingUser(tx, { email: input.email, name: input.name });
    }

    const [businessMember, outletMember] = await Promise.all([
      repo.findBusinessMember(tx, outlet.businessId, user.id),
      repo.findOutletMember(tx, outlet.id, user.id),
    ]);
    if (businessMember) {
      throw new HttpError(409, "already_business_member", undefined, "User already has access as business owner/admin");
    }
    if (outletMember) {
      throw new HttpError(409, "already_member", undefined, "User is already a member of this outlet");
    }
    await assertCanAddUser(tx, outlet.businessId, user.id);

    const member = await repo.createOutletMember(tx, outlet.id, user.id, input.role);
    await writeAudit(tx, {
      ...actor.meta,
      action: "outlet-member.create",
      entity: "OutletMember",
      entityId: member.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      newValues: { userId: user.id, role: input.role, accountCreated },
    });
    const place = accountCreated ? await repo.findOutletPlace(tx, outlet.id) : null;
    return { member, user, place };
  });

  // Email dikirim SETELAH commit (jangan kirim link untuk akun yang ter-rollback).
  if (result.place) {
    await sendAccountSetup(result.user, {
      roleLabel: ROLE_LABEL[input.role],
      outletName: result.place.name,
      businessName: result.place.business.name,
    });
  }
  return { ...result.member, accountCreated: result.place !== null };
};

// Kirim ulang link "buat password" untuk staf yang belum mengaktifkan akun.
export const resendAccountSetup = async (outlet: OutletRef, memberId: string, actor: Actor) => {
  const member = await repo.findMemberAccount(prisma, outlet.id, memberId);
  if (!member) throw notFoundError();
  assertCanManage(actor, member.role);

  if (!member.user.active || !isPendingSetup(member.user)) {
    throw new HttpError(409, "account_already_active", undefined, "Staff has already activated the account");
  }

  const place = await repo.findOutletPlace(prisma, outlet.id);
  await sendAccountSetup(
    member.user,
    { roleLabel: ROLE_LABEL[member.role], outletName: place.name, businessName: place.business.name },
    { enforceCooldown: true },
  );
};

const findMemberOr404 = async (db: Db, outletId: string, memberId: string) => {
  const member = await repo.findOutletMemberById(db, outletId, memberId);
  if (!member) throw notFoundError();
  return member;
};

export const updateOutletMemberRole = (
  outlet: OutletRef,
  memberId: string,
  role: OutletRoleInput,
  actor: Actor,
) =>
  prisma.$transaction(async (tx) => {
    const member = await findMemberOr404(tx, outlet.id, memberId);
    assertCanManage(actor, member.role); // role lama
    assertCanManage(actor, role); // role baru

    const updated = await repo.updateOutletMemberRole(tx, member.id, role);
    await writeAudit(tx, {
      ...actor.meta,
      action: "outlet-member.update",
      entity: "OutletMember",
      entityId: member.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { role: member.role },
      newValues: { role },
    });
    return updated;
  });

export const removeOutletMember = (outlet: OutletRef, memberId: string, actor: Actor) =>
  prisma.$transaction(async (tx) => {
    const member = await findMemberOr404(tx, outlet.id, memberId);
    assertCanManage(actor, member.role);

    await repo.deleteOutletMember(tx, member.id);
    await writeAudit(tx, {
      ...actor.meta,
      action: "outlet-member.delete",
      entity: "OutletMember",
      entityId: member.id,
      businessId: outlet.businessId,
      outletId: outlet.id,
      oldValues: { userId: member.userId, role: member.role },
    });
  });
