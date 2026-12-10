import { prisma } from "../../config/prisma";
import type { Prisma } from "../../generated/prisma/client";
import { PaginationQuery, toSkipTake } from "../../lib/pagination";

const publicUserSelect = {
  id: true,
  email: true,
  name: true,
  avatarUrl: true,
  role: true,
  active: true,
  emailVerifiedAt: true,
  deletionScheduledAt: true,
  deletedAt: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

export const listUsers = async (
  params: PaginationQuery & { search?: string | undefined },
) => {
  const where: Prisma.UserWhereInput = params.search
    ? {
        OR: [
          { email: { contains: params.search, mode: "insensitive" } },
          { name: { contains: params.search, mode: "insensitive" } },
        ],
      }
    : {};

  const [items, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      select: publicUserSelect,
      orderBy: { createdAt: "desc" },
      ...toSkipTake(params),
    }),
    prisma.user.count({ where }),
  ]);

  return { items, total };
};

export const findUserById = (id: string) =>
  prisma.user.findUnique({ where: { id }, select: publicUserSelect });

// Nonaktif → cabut semua refresh token sekaligus.
export const setUserActive = async (
  tx: Prisma.TransactionClient,
  id: string,
  active: boolean,
) => {
  const user = await tx.user.update({
    where: { id },
    data: { active },
    select: publicUserSelect,
  });
  if (!active) {
    await tx.refreshToken.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  return user;
};

export const findManualPaymentByReference = (reference: string) =>
  prisma.subscriptionPayment.findFirst({
    where: { provider: "manual", providerReference: reference },
    select: { id: true },
  });
