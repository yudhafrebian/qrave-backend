import { env } from "../config/env";
import { prisma } from "../config/prisma";
import { renderTemplate } from "./email-templates";
import type { MoneyInput } from "./money";
import { trySendMail } from "./mailer";

// 1000000 → "Rp1.000.000"
export const rupiah = (value: MoneyInput) =>
  `Rp${Number(value.toString()).toLocaleString("id-ID", { maximumFractionDigits: 0 })}`;

// Email ke semua OWNER business. Best effort: gagal kirim hanya dicatat di log.
// Panggil SETELAH transaction commit.
export const notifyBusinessOwners = async (
  businessId: string,
  title: string,
  lines: string[],
) => {
  const owners = await prisma.businessMember.findMany({
    where: { businessId, role: "OWNER", user: { active: true } },
    select: { user: { select: { email: true, name: true } } },
  });
  for (const { user } of owners) {
    await trySendMail({
      to: user.email,
      subject: `${title} - ${env.APP_NAME}`,
      ...renderTemplate("notification", { name: user.name, title, lines }),
    });
  }
};
