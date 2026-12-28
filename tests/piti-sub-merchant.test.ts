import { createHmac } from "node:crypto";
import { env } from "../src/config/env";
import { prisma } from "../src/config/prisma";
import { createUser, resetDbWithPlans } from "./helpers/db";
import { agent, loginAs, raw } from "./helpers/http";

// Modul sub-merchant Piti di-mock lewat fetch. Bentuk request/response mengikuti
// OpenAPI Piti (https://pay.piti.id/openapi.yaml). Signature webhook dihitung ulang
// di sini langsung dari spesifikasi, bukan memakai fungsi dari src.
const LIVE_KEY = "lbp_live_qrave_unit_test";
const WEBHOOK_SECRET = "whsec_qrave_sub_merchant_test";
const WEBHOOK = "/api/v1/webhooks/piti";

type Merchant = {
  id: string;
  kind: string;
  name: string;
  display_name: string;
  status: "sandbox" | "live" | "suspended";
  verification_status: "draft" | "submitted" | "approved" | "rejected";
  nmid?: string | null;
  agreement?: { status: "parent_to_sign" | "to_sign" | "signed"; signer_email?: string; link_expires_at?: string } | null;
};

type VerificationState = {
  status: "draft" | "submitted" | "approved" | "rejected";
  business_type: string | null;
  missing: string[];
  steps: unknown[];
  documents: unknown[];
  payout_account: unknown;
  review_note: string | null;
  review_items: unknown[];
};

const merchants = new Map<string, Merchant>();
const verifications = new Map<string, VerificationState>();
const requests: { method: string; url: URL; headers: Record<string, string>; body: unknown; raw?: string }[] = [];
const responses: { status: number; body: unknown }[] = [];

const fetchMock = jest.spyOn(global, "fetch");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const saved = { key: env.PITI_SECRET_KEY, secret: env.PITI_WEBHOOK_SECRET };
beforeAll(() => {
  env.PITI_SECRET_KEY = LIVE_KEY;
  env.PITI_WEBHOOK_SECRET = WEBHOOK_SECRET;
});
afterAll(async () => {
  env.PITI_SECRET_KEY = saved.key;
  env.PITI_WEBHOOK_SECRET = saved.secret;
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDbWithPlans();
  merchants.clear();
  verifications.clear();
  requests.length = 0;
  responses.length = 0;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const rawBody = typeof init?.body === "string" ? init.body : undefined;
    const body = rawBody !== undefined ? JSON.parse(rawBody) : undefined;
    requests.push({ method: init?.method ?? "GET", url, headers, body, raw: rawBody });

    if (url.origin !== "https://pay.piti.id") return json(500, {});
    if (headers.Authorization !== `Bearer ${LIVE_KEY}`) return json(401, { error: { code: "unauthorized", message: "Bad key" } });

    const path = url.pathname;
    if (path === "/v1/merchants" && init?.method === "POST") {
      const id = `mch_${merchants.size + 1}`;
      const m: Merchant = {
        id,
        kind: body.kind,
        name: body.name,
        display_name: body.display_name,
        status: "sandbox",
        verification_status: "draft",
      };
      merchants.set(id, m);
      verifications.set(id, {
        status: "draft",
        business_type: null,
        missing: ["business_type", "legal_name"],
        steps: [{ key: "business", title: "Business", complete: false, missing: ["legal_name"], fix_note: null }],
        documents: [],
        payout_account: null,
        review_note: null,
        review_items: [],
      });
      return json(201, { object: "merchant", ...m });
    }

    const rest = path.match(/^\/v1\/merchants\/([^/]+)(?:\/(.*))?$/);
    if (!rest) return json(404, { error: { code: "not_found", message: "Not found" } });
    const merchant = merchants.get(decodeURIComponent(rest[1]!));
    if (!merchant) return json(404, { error: { code: "not_found", message: "Not found" } });
    const v = verifications.get(merchant.id)!;
    const sub = rest[2] ?? "";

    if (sub === "" && init?.method === "GET") return json(200, { object: "merchant", ...merchant });
    if (sub === "verification" && init?.method === "GET") return json(200, { object: "merchant_verification", merchant_id: merchant.id, ...v });
    if (sub === "verification" && init?.method === "PATCH") {
      if (body.business_type) v.business_type = body.business_type;
      return json(200, { object: "merchant_verification", merchant_id: merchant.id, ...v });
    }
    if (sub === "verification/documents" && init?.method === "POST") {
      const kind = url.searchParams.get("kind");
      v.documents = [...v.documents, { id: `doc_${v.documents.length + 1}`, kind, filename: decodeURIComponent(headers["X-Filename"] ?? ""), content_type: headers["Content-Type"], size: (init?.body as Uint8Array | undefined)?.length ?? 0, source: "upload", created_at: new Date().toISOString() }];
      return json(201, { object: "merchant_verification", merchant_id: merchant.id, ...v });
    }
    if (sub === "payout-account" && init?.method === "PUT") {
      v.payout_account = { id: "po_1", ...body, account_number: "****7890", status: "pending", note: null };
      return json(200, { object: "merchant_verification", merchant_id: merchant.id, ...v });
    }
    if (sub === "verification/submit" && init?.method === "POST") {
      if (responses.length) {
        const next = responses.shift()!;
        return json(next.status, next.body);
      }
      if (v.missing.length) return json(400, { error: { code: "kyc_incomplete", message: `Missing: ${v.missing.join(", ")}` } });
      v.status = "submitted";
      v.missing = [];
      merchant.verification_status = "submitted";
      return json(200, { object: "merchant_verification", merchant_id: merchant.id, ...v });
    }
    if (sub === "verification/selfie-link" && init?.method === "POST") {
      if (v.business_type !== "individual") return json(400, { error: { code: "invalid_request", message: "Not an individual" } });
      return json(201, { object: "selfie_link", purpose: "owner", email: body.email, expires_at: "2027-01-04T03:00:00Z" });
    }
    if (sub === "agreement/sign-link" && init?.method === "POST") {
      merchant.agreement = { status: "to_sign" };
      return json(200, { object: "merchant", ...merchant });
    }
    return json(404, { error: { code: "not_found", message: "Not found" } });
  });
});

const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  // Staf biasa untuk menguji akses OWNER saja.
  const staffUser = await createUser({ email: "staff@test.com" });
  await prisma.businessMember.create({ data: { businessId, userId: staffUser.id, role: "ADMIN" } });
  const { agent: staff } = await loginAs("staff@test.com");
  const B = `/api/v1/businesses/${businessId}`;
  const P = `${B}/piti/sub-merchants`;
  return { owner, staff, businessId, B, P };
};

const createInput = {
  name: "PT Mitra Sejahtera",
  displayName: "Roti Mitra",
  owner: { name: "Budi Santoso", email: "budi@mitra.test" },
  consent: true,
};

const createMerchant = async (owner: ReturnType<typeof agent>, P: string, key = "idem-key-12345678") => {
  const res = await owner.post(P).set("Idempotency-Key", key).send(createInput);
  expect(res.status).toBe(201);
  return res.body.data.id as string;
};

describe("sub-merchant Piti: buat & akses", () => {
  it("OWNER membuat merchant mandiri; Idempotency-Key diteruskan; replay mengembalikan baris yang sama", async () => {
    const { owner, P, businessId } = await setup();

    const res = await owner.post(P).set("Idempotency-Key", "idem-key-12345678").send(createInput);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: createInput.name, displayName: createInput.displayName, status: "draft" });

    const call = requests[0]!;
    expect(call.method).toBe("POST");
    expect(call.url.pathname).toBe("/v1/merchants");
    expect(call.headers.Authorization).toBe(`Bearer ${LIVE_KEY}`);
    expect(call.headers["Idempotency-Key"]).toBe(`${businessId}:idem-key-12345678`);
    expect(call.body).toEqual({ kind: "mandiri", name: createInput.name, display_name: createInput.displayName, owner: createInput.owner });

    const replay = await owner.post(P).set("Idempotency-Key", "idem-key-12345678").send(createInput);
    expect(replay.status).toBe(201);
    expect(replay.body.data.id).toBe(res.body.data.id);
    expect(requests).toHaveLength(1); // tidak memanggil Piti lagi

    const conflict = await owner.post(P).set("Idempotency-Key", "idem-key-12345678").send({ ...createInput, name: "Nama Lain" });
    expect(conflict.status).toBe(422);
    expect(conflict.body.error.code).toBe("idempotency_conflict");
  });

  it("satu mitra per business: pembuatan kedua 409, juga setelah ditolak; request bersamaan hanya membuat satu", async () => {
    const { owner, P } = await setup();
    const both = await Promise.all(
      ["idem-key-aaaaaaaa", "idem-key-bbbbbbbb"].map((key) => owner.post(P).set("Idempotency-Key", key).send(createInput)),
    );
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(merchants.size).toBe(1);

    await prisma.pitiSubMerchant.updateMany({ data: { status: "rejected" } });
    const again = await owner.post(P).set("Idempotency-Key", "idem-key-cccccccc").send({ ...createInput, name: "Nama Lain" });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("sub_merchant_already_exists");
    expect(merchants.size).toBe(1);
  });

  it("butuh Idempotency-Key, consent true, dan kunci live", async () => {
    const { owner, P } = await setup();

    const noKey = await owner.post(P).send(createInput);
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe("idempotency_key_required");

    const noConsent = await owner.post(P).set("Idempotency-Key", "idem-key-12345678").send({ ...createInput, consent: false });
    expect(noConsent.status).toBe(400);

    env.PITI_SECRET_KEY = "lbp_test_other";
    const testKey = await owner.post(P).set("Idempotency-Key", "idem-key-12345678").send(createInput);
    expect(testKey.status).toBe(503);
    expect(testKey.body.error.code).toBe("piti_live_key_required");
    env.PITI_SECRET_KEY = LIVE_KEY;
  });

  it("hanya OWNER; business lain 404; daftar berisi pengajuan business itu saja", async () => {
    const { owner, staff, P } = await setup();
    await createMerchant(owner, P);

    const forbidden = await staff.post(P).set("Idempotency-Key", "idem-key-12345678").send(createInput);
    expect(forbidden.status).toBe(403);

    const list = await owner.get(P);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);

    await createUser({ email: "other@test.com" });
    const { agent: other } = await loginAs("other@test.com");
    const otherBusinessId = (await other.post("/api/v1/businesses").send({ name: "Lain" })).body.data.id as string;
    const otherList = await other.get(`/api/v1/businesses/${otherBusinessId}/piti/sub-merchants`);
    expect(otherList.body.data).toEqual([]);
  });
});

describe("sub-merchant Piti: verifikasi, rekening, dokumen, submit", () => {
  it("GET verification mengembalikan missing, steps, documents, payoutAccount, reviewNote", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);

    const res = await owner.get(`${P}/${id}/verification`);
    expect(res.status).toBe(200);
    expect(res.body.data.verification).toMatchObject({
      status: "draft",
      businessType: null,
      missing: ["business_type", "legal_name"],
      steps: [{ key: "business", title: "Business", complete: false, missing: ["legal_name"], fixNote: null }],
      documents: [],
      payoutAccount: null,
      reviewNote: null,
    });
    expect(requests.at(-1)!.url.pathname).toBe(`/v1/merchants/${(await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } })).pitiMerchantId}/verification`);
  });

  it("PATCH verification meneruskan field dan mengembalikan status terbaru", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);

    const res = await owner.patch(`${P}/${id}/verification`).send({ business_type: "company", legal_name: "PT Mitra Sejahtera" });
    expect(res.status).toBe(200);
    expect(requests.at(-1)!.method).toBe("PATCH");
    expect(requests.at(-1)!.body).toEqual({ business_type: "company", legal_name: "PT Mitra Sejahtera" });
    expect(res.body.data.verification.businessType).toBe("company");
  });

  it("PUT payout-account meneruskan rekening dan menampilkan nomor tersamar dari Piti", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);

    const body = { bank: "bca", account_number: "2234567890", holder_name: "PT Mitra Sejahtera" };
    const res = await owner.put(`${P}/${id}/payout-account`).send(body);
    expect(res.status).toBe(200);
    expect(requests.at(-1)!.url.pathname).toMatch(/\/v1\/merchants\/mch_1\/payout-account$/);
    expect(requests.at(-1)!.body).toEqual(body);
    expect(res.body.data.verification.payoutAccount).toMatchObject({ bank: "bca", accountNumber: "****7890", status: "pending" });
  });

  it("upload dokumen: PDF mentah, kind di query, X-Filename, Content-Type; tolak format & ukuran", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(100)]);

    const res = await owner.post(`${P}/${id}/documents`).field("kind", "ktp").attach("file", pdf, "ktp.pdf");
    expect(res.status).toBe(201);
    const call = requests.at(-1)!;
    expect(call.url.pathname).toMatch(/\/v1\/merchants\/mch_1\/verification\/documents$/);
    expect(call.url.searchParams.get("kind")).toBe("ktp");
    expect(call.headers["Content-Type"]).toBe("application/pdf");
    expect(call.headers["X-Filename"]).toBe("ktp.pdf");
    expect(res.body.data.verification.documents).toHaveLength(1);

    const badMime = await owner.post(`${P}/${id}/documents`).field("kind", "ktp").attach("file", Buffer.from("teks biasa"), "ktp.txt");
    expect(badMime.status).toBe(400);
    expect(badMime.body.error.code).toBe("invalid_file");

    const badKind = await owner.post(`${P}/${id}/documents`).field("kind", "paspor").attach("file", pdf, "ktp.pdf");
    expect(badKind.status).toBe(400);

    // Piti menolak swafoto sebagai file (camera_required), jadi tidak diteruskan.
    const before = requests.length;
    const selfie = await owner.post(`${P}/${id}/documents`).field("kind", "selfie").attach("file", pdf, "selfie.pdf");
    expect(selfie.status).toBe(400);
    expect(requests).toHaveLength(before);

    const tooBig = await owner.post(`${P}/${id}/documents`).field("kind", "ktp").attach("file", Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(5 * 1024 * 1024)]), "ktp.pdf");
    expect(tooBig.status).toBe(413);
  });

  it("selfie-link: email diteruskan ke Piti; bukan perorangan → 400; email wajib; hanya OWNER", async () => {
    const { owner, staff, P } = await setup();
    const id = await createMerchant(owner, P);
    const url = `${P}/${id}/verification/selfie-link`;

    expect((await owner.post(url).send({ email: "sari@warung.test" })).status).toBe(400);
    await owner.patch(`${P}/${id}/verification`).send({ business_type: "individual" });

    const res = await owner.post(url).send({ email: "sari@warung.test" });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ email: "sari@warung.test", expiresAt: "2027-01-04T03:00:00Z" });
    expect(requests.at(-1)!.url.pathname).toBe("/v1/merchants/mch_1/verification/selfie-link");
    expect(requests.at(-1)!.body).toEqual({ email: "sari@warung.test" });

    expect((await owner.post(url).send({})).status).toBe(400);
    expect((await staff.post(url).send({ email: "sari@warung.test" })).status).toBe(403);
  });

  it("submit: missing → 422; terms_required → 400 dengan kode Piti; sukses → submitted", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);

    const incomplete = await owner.post(`${P}/${id}/submit`).send({ consent: true });
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error.code).toBe("piti_verification_incomplete");
    expect(incomplete.body.error.fields.missing).toEqual(["business_type", "legal_name"]);

    // Fill verification so Piti accepts submit next.
    await owner.patch(`${P}/${id}/verification`).send({ business_type: "individual" });
    const b = (await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } }));
    verifications.get(b.pitiMerchantId)!.missing = [];
    verifications.get(b.pitiMerchantId)!.business_type = "individual";

    responses.push({ status: 400, body: { error: { code: "terms_required", message: "Accept terms version 2026-01" } } });
    const terms = await owner.post(`${P}/${id}/submit`).send({ consent: true });
    expect(terms.status).toBe(400);
    expect(terms.body.error.code).toBe("piti_request_rejected");
    expect(terms.body.error.fields.piti).toEqual(["terms_required"]);

    const ok = await owner.post(`${P}/${id}/submit`).send({ consent: true, acceptTerms: "2026-01", ownerEmail: "budi@mitra.test" });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe("submitted");
    expect(ok.body.data.verification.status).toBe("submitted");
    expect(requests.at(-1)!.body).toEqual({ accept_terms: "2026-01", owner_email: "budi@mitra.test" });
    expect(requests.at(-1)!.headers["Idempotency-Key"]).toBeUndefined();
  });
});

describe("sub-merchant Piti: sinkronisasi detail & webhook", () => {
  it("detail memetakan status Piti ke kosakata Qrave (bukan 'sandbox') dan memakai review_note dari verification", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);
    const row = await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } });

    const sandbox = await owner.get(`${P}/${id}`);
    expect(sandbox.status).toBe(200);
    expect(sandbox.body.data.status).toBe("draft");
    expect(sandbox.body.data.verificationStatus).toBe("draft");

    const v = verifications.get(row.pitiMerchantId)!;
    v.status = "rejected";
    v.review_note = "Foto KTP buram";
    v.review_items = [{ step: "ktp", note: "Foto KTP buram" }];
    merchants.get(row.pitiMerchantId)!.verification_status = "rejected";

    const rejected = await owner.get(`${P}/${id}`);
    expect(rejected.body.data.status).toBe("rejected");
    expect(rejected.body.data.verificationStatus).toBe("rejected");
    expect(rejected.body.data.verificationNote).toBe("Foto KTP buram");
    expect(rejected.body.data.verification.reviewNote).toBe("Foto KTP buram");
    expect(rejected.body.data.verification.reviewItems).toEqual([{ step: "ktp", note: "Foto KTP buram" }]);

    v.status = "approved";
    v.review_note = null;
    v.review_items = [];
    merchants.get(row.pitiMerchantId)!.verification_status = "approved";
    const approved = await owner.get(`${P}/${id}`);
    expect(approved.body.data.status).toBe("submitted"); // belum live
    expect(approved.body.data.verificationStatus).toBe("approved");
    expect(approved.body.data.verificationNote).toBeNull();

    Object.assign(merchants.get(row.pitiMerchantId)!, {
      status: "live",
      nmid: "ID1020300040",
      agreement: { status: "signed", signer_email: "budi@mitra.test", link_expires_at: "2027-01-27T00:00:00Z" },
    });
    const live = await owner.get(`${P}/${id}`);
    expect(live.body.data.status).toBe("live");
    expect(live.body.data.nmid).toBe("ID1020300040");
    expect(live.body.data.agreement).toMatchObject({ status: "signed", signerEmail: "budi@mitra.test", linkExpiresAt: "2027-01-27T00:00:00Z" });
  });

  it("GET verification ikut memperbarui status, tanpa menurunkan merchant yang sudah live", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);
    const v = verifications.get("mch_1")!;

    v.status = "rejected";
    expect((await owner.get(`${P}/${id}/verification`)).body.data.status).toBe("rejected");

    v.status = "approved";
    merchants.get("mch_1")!.status = "live";
    await owner.get(`${P}/${id}`);
    expect((await owner.get(`${P}/${id}/verification`)).body.data.status).toBe("live");
  });

  it("kirim ulang tautan tanda tangan PKS dan perbarui status agreement", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);

    const res = await owner.post(`${P}/${id}/agreement/sign-link`).send({ name: "Budi Santoso", email: "budi@mitra.test" });
    expect(res.status).toBe(200);
    expect(requests.at(-1)!.url.pathname).toMatch(/\/v1\/merchants\/mch_1\/agreement\/sign-link$/);
    expect(requests.at(-1)!.body).toEqual({ name: "Budi Santoso", email: "budi@mitra.test" });
    expect(res.body.data.agreementStatus).toBe("to_sign");

    const empty = await owner.post(`${P}/${id}/agreement/sign-link`).send({});
    expect(empty.status).toBe(200);
    expect(requests.at(-1)!.body).toBeUndefined();
  });

  it("webhook merchant.* memperbarui status lokal; signature tetap wajib", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);
    const row = await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } });

    const send = (event: { type: string; data: Record<string, unknown> }, secret = WEBHOOK_SECRET) => {
      const body = JSON.stringify({ id: `evt_${Date.now()}`, object: "event", mode: "live", created_at: new Date().toISOString(), ...event });
      const t = String(Math.floor(Date.now() / 1000));
      const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
      return raw().post(WEBHOOK).set("Content-Type", "application/json").set("LayerbeatPay-Signature", `t=${t},v1=${v1}`).send(body);
    };

    const badSig = await send({ type: "merchant.live", data: { id: row.pitiMerchantId } }, "whsec_wrong");
    expect(badSig.status).toBe(401);

    const merchant = merchants.get(row.pitiMerchantId)!;
    const v = verifications.get(row.pitiMerchantId)!;

    v.status = "approved";
    expect((await send({ type: "merchant.verification.approved", data: { id: row.pitiMerchantId } })).status).toBe(200);
    expect((await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } })).verificationStatus).toBe("approved");

    v.status = "rejected";
    v.review_note = "NPWP tidak terbaca";
    expect((await send({ type: "merchant.verification.rejected", data: { id: row.pitiMerchantId, note: "NPWP tidak terbaca" } })).status).toBe(200);
    let updated = await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } });
    expect(updated.verificationStatus).toBe("rejected");
    expect(updated.status).toBe("rejected");
    expect(updated.verificationNote).toBe("NPWP tidak terbaca");

    v.status = "approved";
    v.review_note = null;
    merchant.agreement = { status: "signed" };
    merchant.status = "live";
    expect((await send({ type: "merchant.agreement.signed", data: { id: row.pitiMerchantId } })).status).toBe(200);
    expect((await send({ type: "merchant.live", data: { id: row.pitiMerchantId } })).status).toBe(200);
    updated = await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } });
    expect(updated.agreementStatus).toBe("signed");
    expect(updated.status).toBe("live");

    // Event lama yang datang terlambat tidak menimpa keadaan terbaru.
    expect((await send({ type: "merchant.verification.rejected", data: { id: row.pitiMerchantId, note: "lama" } })).status).toBe(200);
    updated = await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } });
    expect(updated.status).toBe("live");
    expect(updated.verificationNote).toBeNull();

    // Merchant tak dikenal diabaikan (200), id bukan string juga aman.
    expect((await send({ type: "merchant.live", data: { id: "mch_unknown" } })).status).toBe(200);
  });

  it("Piti 500 → 502; 429 → 429; 413 → 413", async () => {
    const { owner, P } = await setup();
    const id = await createMerchant(owner, P);
    const row = await prisma.pitiSubMerchant.findUniqueOrThrow({ where: { id } });
    verifications.get(row.pitiMerchantId)!.missing = [];

    responses.push({ status: 500, body: { error: { code: "internal", message: "boom" } } });
    const fail = await owner.post(`${P}/${id}/submit`).send({ consent: true });
    expect(fail.status).toBe(502);
    expect(fail.body.error.code).toBe("piti_request_rejected");

    responses.push({ status: 429, body: { error: { code: "rate_limited", message: "slow down" } } });
    const limited = await owner.post(`${P}/${id}/submit`).send({ consent: true });
    expect(limited.status).toBe(429);

    responses.push({ status: 413, body: { error: { code: "image_too_large", message: "too large" } } });
    const large = await owner.post(`${P}/${id}/submit`).send({ consent: true });
    expect(large.status).toBe(413);
    expect(large.body.error.fields.piti).toEqual(["image_too_large"]);
  });
});
