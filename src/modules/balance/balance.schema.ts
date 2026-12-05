import z from "zod";
import {
  BalanceTransactionStatus,
  BalanceTransactionType,
} from "../../generated/prisma/enums";
import { paginationQuerySchema } from "../../lib/pagination";

export const listBalanceTransactionsQuerySchema = paginationQuerySchema.extend({
  type: z.enum(BalanceTransactionType).optional(),
  status: z.enum(BalanceTransactionStatus).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export type ListBalanceTransactionsQuery = z.infer<
  typeof listBalanceTransactionsQuerySchema
>;
