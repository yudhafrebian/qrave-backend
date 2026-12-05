import z from "zod";

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export const toSkipTake = ({ page, pageSize }: PaginationQuery) => ({
  skip: (page - 1) * pageSize,
  take: pageSize,
});

// Bentuk sama dengan response admin yang sudah ada: { items, meta }
export const paginated = <T>(
  items: T[],
  total: number,
  { page, pageSize }: PaginationQuery,
) => ({
  items,
  meta: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
});
