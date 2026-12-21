import { createHash, randomUUID } from "node:crypto";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { HttpError, notFoundError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import type { CreateInput, SubmitInput } from "./piti-sub-merchant.schema";

const PITI_URL = "https://pay.piti.id";
const requireLiveOwnerKey = () => {
  const key = env.PITI_SECRET_KEY;
  if (!key?.startsWith("lbp_live_")) {
    throw new HttpError(503, "piti_live_key_required", undefined, "Sub-merchant onboarding needs a Piti live owner API key");
  }
  return key;
};

const pitiCall = async (method: string, path: string, opts: { body?: unknown; idempotencyKey?: string; file?: { buffer: Buffer; originalname: string; mimetype: string; documentType: string } } = {}) => {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${requireLiveOwnerKey()}`,
    Accept: "application/json",
    ...(opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
  };
  let body: BodyInit | undefined;
  if (opts.file) {
    headers["Content-Type"] = opts.file.mimetype;
    headers["X-Filename"] = encodeURIComponent(opts.file.originalname);
    body = new Uint8Array(opts.file.buffer);
  } else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }

  let res: Response;
  try {
    res = await fetch(`${PITI_URL}${path}`, { method, headers, body, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    logger.error({ err, method, path }, "piti sub-merchant: request failed");
    throw new HttpError(502, "piti_unavailable", undefined, "Piti could not be reached");
  }
  const data = await res.json().catch(() => null) as any;
  if (!res.ok) {
    const pitiError = data?.error;
    const pitiCode = typeof pitiError?.code === "string" ? pitiError.code : undefined;
    const pitiMessage = typeof pitiError?.message === "string" ? pitiError.message : undefined;
    logger.warn({
      status: res.status,
      method,
      path,
      error: pitiError,
      documentKind: opts.file?.documentType,
      documentMimeType: opts.file?.mimetype,
      documentBytes: opts.file?.buffer.length,
    }, "piti sub-merchant: rejected request");
    // 400/409/422 adalah kesalahan input / keadaan dari mitra (mis. terms_required,
    // kyc_locked, agreement_not_open) → teruskan statusnya. 401/403 berarti kunci kita
    // bermasalah, jadi diperlakukan sebagai kegagalan server.
    const forwardStatus = res.status === 400 || res.status === 409 || res.status === 422;
    const status = res.status === 429 ? 429 : forwardStatus ? res.status : 502;
    throw new HttpError(
      status,
      "piti_request_rejected",
      { piti: [pitiCode ?? "request_rejected"] },
      pitiMessage ? `Piti: ${pitiMessage}` : "Piti rejected the request",
    );
  }
  return data?.data ?? data;
};

const findOwned = async (businessId: string, id: string) => {
  const row = await prisma.pitiSubMerchant.findFirst({ where: { id, businessId } });
  if (!row) throw notFoundError();
  return row;
};

const safeView = (row: any) => ({
  id: row.id,
  name: row.name,
  displayName: row.displayName,
  status: row.status,
  verificationStatus: row.verificationStatus,
  agreementStatus: row.agreementStatus,
  verificationNote: row.verificationNote,
  submittedAt: row.submittedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

// Piti `Merchant.status` = sandbox | live | suspended; Qrave memakai status pengajuan
// sendiri (draft | submitted | rejected | live | suspended). Jangan menyalin mentah.
// Verifikasi `approved` tetap berstatus `submitted` sampai merchant benar-benar `live`.
const deriveStatus = (
  current: string,
  merchantStatus: unknown,
  verificationStatus: unknown,
): string => {
  if (verificationStatus === "rejected") return "rejected";
  if (merchantStatus === "live") return "live";
  if (merchantStatus === "suspended") return "suspended";
  if (verificationStatus === "submitted" || verificationStatus === "approved") return "submitted";
  return current;
};

// Hanya metadata yang dikembalikan Piti (nilai form tidak pernah dikembalikan).
const mapVerification = (v: any) => {
  if (!v || typeof v !== "object") return null;
  const str = (x: unknown) => (typeof x === "string" ? x : null);
  return {
    status: str(v.status),
    businessType: str(v.business_type),
    missing: Array.isArray(v.missing) ? v.missing.filter((x: unknown) => typeof x === "string") : [],
    steps: Array.isArray(v.steps)
      ? v.steps.map((s: any) => ({
          key: str(s?.key),
          title: str(s?.title),
          complete: Boolean(s?.complete),
          missing: Array.isArray(s?.missing) ? s.missing.filter((x: unknown) => typeof x === "string") : [],
          fixNote: str(s?.fix_note),
        }))
      : [],
    documents: Array.isArray(v.documents)
      ? v.documents.map((d: any) => ({
          id: str(d?.id),
          kind: str(d?.kind),
          filename: str(d?.filename),
          contentType: str(d?.content_type),
          size: typeof d?.size === "number" ? d.size : null,
          source: str(d?.source),
          createdAt: str(d?.created_at),
        }))
      : [],
    payoutAccount: v.payout_account
      ? {
          bank: str(v.payout_account.bank),
          bankName: str(v.payout_account.bank_name),
          accountNumber: str(v.payout_account.account_number),
          holderName: str(v.payout_account.holder_name),
          status: str(v.payout_account.status),
          note: str(v.payout_account.note),
        }
      : null,
    submittedAt: str(v.submitted_at),
    reviewedAt: str(v.reviewed_at),
    reviewNote: str(v.review_note),
    reviewItems: Array.isArray(v.review_items)
      ? v.review_items.map((r: any) => ({ step: str(r?.step), note: str(r?.note) }))
      : [],
  };
};

const withVerification = (row: any, verification: unknown) => ({
  ...safeView(row),
  verification: mapVerification(verification),
});

const merchantPath = (pitiMerchantId: string) => `/v1/merchants/${encodeURIComponent(pitiMerchantId)}`;

// Sinkronkan ringkasan verifikasi (status + catatan reviewer) ke baris lokal.
// `review_note` hanya ada di respons MerchantVerification, bukan di GET merchant.
const syncVerification = async (row: any, verification: unknown) => {
  const v = mapVerification(verification);
  if (!v) return row;
  const data: Record<string, unknown> = {};
  if (v.status && v.status !== row.verificationStatus) data.verificationStatus = v.status;
  const note = v.reviewNote ? v.reviewNote.slice(0, 2000) : null;
  if (note !== row.verificationNote) data.verificationNote = note;
  if (!Object.keys(data).length) return row;
  return prisma.pitiSubMerchant.update({ where: { id: row.id }, data });
};

export const list = async (businessId: string) =>
  (await prisma.pitiSubMerchant.findMany({ where: { businessId }, orderBy: { createdAt: "desc" } })).map(safeView);

export const create = async (businessId: string, userId: string, input: CreateInput, idempotencyKey: string) => {
  const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const previous = await prisma.pitiSubMerchant.findUnique({ where: { businessId_idempotencyKey: { businessId, idempotencyKey } } });
  if (previous) {
    if (previous.requestHash !== requestHash) throw new HttpError(422, "idempotency_conflict", undefined, "Idempotency-Key was already used with different data");
    return safeView(previous);
  }
  const existing = await prisma.pitiSubMerchant.findFirst({ where: { businessId, createdById: userId, name: input.name, status: { not: "rejected" } } });
  if (existing) throw new HttpError(409, "sub_merchant_already_exists", { name: ["already_exists"] }, "A sub-merchant with this name already exists");
  const created = await pitiCall("POST", "/v1/merchants", {
    idempotencyKey,
    body: { kind: "mandiri", name: input.name, display_name: input.displayName, owner: input.owner },
  });
  const pitiMerchantId = created?.id ?? created?.merchant?.id;
  if (typeof pitiMerchantId !== "string") {
    logger.error({ response: created }, "piti sub-merchant: create response missing merchant id");
    throw new HttpError(502, "piti_invalid_response", undefined, "Piti returned an invalid merchant response");
  }
  const row = await prisma.pitiSubMerchant.create({ data: { businessId, createdById: userId, idempotencyKey, requestHash, pitiMerchantId, name: input.name, displayName: input.displayName } });
  return safeView(row);
};

export const updateVerification = async (businessId: string, id: string, body: Record<string, unknown>) => {
  const row = await findOwned(businessId, id);
  const result = await pitiCall("PATCH", `${merchantPath(row.pitiMerchantId)}/verification`, { body });
  return withVerification(await syncVerification(row, result), result);
};

export const getVerification = async (businessId: string, id: string) => {
  const row = await findOwned(businessId, id);
  const result = await pitiCall("GET", `${merchantPath(row.pitiMerchantId)}/verification`);
  return withVerification(await syncVerification(row, result), result);
};

export const uploadDocument = async (businessId: string, id: string, file: { buffer: Buffer; originalname: string; mimetype: string }, documentType: string) => {
  const row = await findOwned(businessId, id);
  const bytes = file.buffer;
  let mimetype: string | undefined;
  if (bytes.subarray(0, 5).toString("ascii") === "%PDF-") mimetype = "application/pdf";
  else if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) mimetype = "image/jpeg";
  else if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mimetype = "image/png";
  if (!mimetype) {
    throw new HttpError(400, "invalid_file", { file: ["Upload a PDF, JPEG or PNG file"] }, "Unsupported document format");
  }
  const maxBytes = documentType === "akta" ? 15 * 1024 * 1024 : 5 * 1024 * 1024;
  if (bytes.length > maxBytes) {
    throw new HttpError(413, "payload_too_large", { file: [`must be at most ${documentType === "akta" ? 15 : 5} MB`] }, "Document is too large");
  }
  const query = new URLSearchParams({ kind: documentType });
  const result = await pitiCall("POST", `${merchantPath(row.pitiMerchantId)}/verification/documents?${query}`, {
    idempotencyKey: randomUUID(),
    file: { ...file, mimetype, documentType },
  });
  return withVerification(await syncVerification(row, result), result);
};

export const updatePayoutAccount = async (businessId: string, id: string, body: Record<string, unknown>) => {
  const row = await findOwned(businessId, id);
  const result = await pitiCall("PUT", `${merchantPath(row.pitiMerchantId)}/payout-account`, { body });
  return withVerification(await syncVerification(row, result), result);
};

export const submit = async (businessId: string, id: string, input: SubmitInput) => {
  const row = await findOwned(businessId, id);
  const pitiBody = {
    ...(input.acceptTerms ? { accept_terms: input.acceptTerms } : {}),
    ...(input.ownerEmail ? { owner_email: input.ownerEmail } : {}),
  };
  const result = await pitiCall("POST", `${merchantPath(row.pitiMerchantId)}/verification/submit`, {
    idempotencyKey: `submit-${row.id}`,
    ...(Object.keys(pitiBody).length ? { body: pitiBody } : {}),
  });
  const missing = Array.isArray(result?.missing) ? result.missing : [];
  if (missing.length) throw new HttpError(422, "piti_verification_incomplete", { missing }, "Piti requires more verification information");
  const v = mapVerification(result);
  const updated = await prisma.pitiSubMerchant.update({
    where: { id: row.id },
    data: {
      status: "submitted",
      verificationStatus: v?.status ?? "submitted",
      submittedAt: new Date(),
    },
  });
  return withVerification(updated, result);
};

export const detail = async (businessId: string, id: string) => {
  const row = await findOwned(businessId, id);
  const [result, verification] = await Promise.all([
    pitiCall("GET", merchantPath(row.pitiMerchantId)),
    pitiCall("GET", `${merchantPath(row.pitiMerchantId)}/verification`),
  ]);
  const v = mapVerification(verification);
  const verificationStatus =
    v?.status ?? (typeof result?.verification_status === "string" ? result.verification_status : row.verificationStatus);
  const updated = await prisma.pitiSubMerchant.update({
    where: { id: row.id },
    data: {
      status: deriveStatus(row.status, result?.status, verificationStatus),
      verificationStatus,
      agreementStatus:
        typeof result?.agreement?.status === "string" ? result.agreement.status : row.agreementStatus,
      verificationNote: v ? (v.reviewNote ? v.reviewNote.slice(0, 2000) : null) : row.verificationNote,
    },
  });
  return withVerification(updated, verification);
};

export const resendSignLink = async (businessId: string, id: string, input: { name?: string; email?: string }) => {
  const row = await findOwned(businessId, id);
  const body = {
    ...(input.name ? { name: input.name } : {}),
    ...(input.email ? { email: input.email } : {}),
  };
  const merchant = await pitiCall("POST", `${merchantPath(row.pitiMerchantId)}/agreement/sign-link`, {
    ...(Object.keys(body).length ? { body } : {}),
  });
  const updated = await prisma.pitiSubMerchant.update({
    where: { id: row.id },
    data: {
      agreementStatus:
        typeof merchant?.agreement?.status === "string" ? merchant.agreement.status : row.agreementStatus,
    },
  });
  return safeView(updated);
};

export const applyWebhook = async (event: any) => {
  // For merchant.* events, `data` is the merchant object and its `id` is the
  // sub-merchant ID. `business_id` identifies the parent account, not the merchant.
  const merchantId = event?.data?.id;
  if (typeof merchantId !== "string") return;
  const row = await prisma.pitiSubMerchant.findUnique({ where: { pitiMerchantId: merchantId } });
  if (!row) return;
  const type = String(event.type ?? "");
  const data: Record<string, unknown> = {};
  if (type === "merchant.verification.approved") data.verificationStatus = "approved";
  if (type === "merchant.verification.rejected") {
    data.verificationStatus = "rejected";
    data.verificationNote = typeof event.data.note === "string" ? event.data.note.slice(0, 2000) : null;
    data.status = "rejected";
  }
  if (type === "merchant.agreement.signed") data.agreementStatus = "signed";
  if (type === "merchant.live") data.status = "live";
  if (Object.keys(data).length) await prisma.pitiSubMerchant.update({ where: { id: row.id }, data });
};
