import { HttpError, notFoundError } from "./errors";

// Pastikan satu row tenant ditemukan; kalau tidak → 404.
// Pakai bersama query yang SELALU memfilter businessId/outletId.
export const ensureFound = <T>(row: T | null | undefined): T => {
  if (!row) throw notFoundError();
  return row;
};

// Untuk referensi di body (mis. categoryId, modifierGroupIds[]):
// bandingkan id yang diminta vs id yang ditemukan di business yang sama.
export const assertAllFound = (
  field: string,
  requestedIds: string[],
  found: { id: string }[],
) => {
  const foundIds = new Set(found.map((row) => row.id));
  const missing = [...new Set(requestedIds)].filter((id) => !foundIds.has(id));
  if (missing.length > 0) {
    throw new HttpError(
      400,
      "invalid_reference",
      { [field]: missing },
      "Some referenced data was not found",
    );
  }
};
