// Menjalankan koleksi Postman (postman/qrave.postman_collection.json) terhadap app in-process (DB test).
// Regenerasi koleksi dulu bila scripts/postman-qrave.js berubah: npm run postman:generate.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import request from "supertest";
import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { createUser, DEFAULT_PASSWORD, resetDbWithPlans } from "./helpers/db";
import { lastEmailTo } from "./helpers/mail";
import { sendMail } from "../src/lib/mailer";

// Koleksi mengandalkan settlement langsung cair & penarikan Rp10.000.
const PITI_WEBHOOK_SECRET = "whsec_postman_collection_test";
const original = {
  hold: env.BALANCE_HOLD_DAYS,
  min: env.WITHDRAWAL_MIN_AMOUNT,
  pitiKey: env.PITI_SECRET_KEY,
  pitiSecret: env.PITI_WEBHOOK_SECRET,
};
beforeAll(() => {
  env.BALANCE_HOLD_DAYS = 0;
  env.WITHDRAWAL_MIN_AMOUNT = 10000;
  // Folder 30 (webhook Piti) tidak memanggil API Piti: kunci cukup ada.
  env.PITI_SECRET_KEY = "lbp_test_postman_collection";
  env.PITI_WEBHOOK_SECRET = PITI_WEBHOOK_SECRET;
});
afterAll(async () => {
  env.BALANCE_HOLD_DAYS = original.hold;
  env.WITHDRAWAL_MIN_AMOUNT = original.min;
  env.PITI_SECRET_KEY = original.pitiKey;
  env.PITI_WEBHOOK_SECRET = original.pitiSecret;
  await prisma.$disconnect();
});

// Midtrans di-mock: Snap memberi token, Status API bilang sudah settlement.
jest.spyOn(global, "fetch").mockImplementation(async (input) => {
  const url = String(input);
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  if (url.includes("/snap/v1/transactions")) return json(201, { token: "tok", redirect_url: "https://sandbox/redirect" });
  const [rawId, action] = url.split("/v2/")[1]!.split("/");
  const orderId = decodeURIComponent(rawId!);
  if (action === "cancel") return json(200, { status_code: "200" });
  if (orderId.startsWith("PAY-")) {
    return json(200, { status_code: "200", transaction_status: "settlement", gross_amount: "23100.00", payment_type: "qris", transaction_id: `trx-${orderId}` });
  }
  if (!orderId.startsWith("SUB-")) return json(404, { status_code: "404" });
  return json(200, { status_code: "200", transaction_status: "settlement", gross_amount: "249000.00", transaction_id: `trx-${orderId}` });
});

const CryptoJS = {
  SHA512: (v: string) => ({ toString: () => createHash("sha512").update(v).digest("hex") }),
  HmacSHA256: (v: string, key: string) => ({ toString: () => createHmac("sha256", key).update(v).digest("hex") }),
  enc: { Hex: {} },
};

type Item = { name: string; item?: Item[]; request?: any; event?: any[] };

const testImage = () =>
  sharp({ create: { width: 800, height: 600, channels: 3, background: "#6f4e37" } }).png().toBuffer();

it("koleksi Postman lolos semua test", async () => {
  await resetDbWithPlans();
  await createUser({ email: "owner@x.com" });
  await createUser({ email: "admin@x.com" });
  await createUser({ email: "kasir@x.com" });
  await createUser({ email: "sa@x.com", role: Role.SUPER_ADMIN });

  const col = JSON.parse(readFileSync("postman/qrave.postman_collection.json", "utf8"));
  const vars: Record<string, string> = Object.fromEntries(col.variable.map((v: any) => [v.key, v.value]));
  Object.assign(vars, {
    ownerEmail: "owner@x.com", ownerPassword: DEFAULT_PASSWORD,
    adminEmail: "admin@x.com", cashierEmail: "kasir@x.com",
    superAdminEmail: "sa@x.com", superAdminPassword: DEFAULT_PASSWORD,
    midtransServerKey: process.env.MIDTRANS_SERVER_KEY!,
    pitiWebhookSecret: PITI_WEBHOOK_SECRET,
  });

  const sub = (s: string) =>
    s.replace(/\{\{(\$?\w+)\}\}/g, (_, k) =>
      k === "$timestamp" ? String(Math.floor(Date.now() / 1000))
      : k === "$randomInt" ? String(Math.floor(Math.random() * 1000))
      : (vars[k] ?? `{{${k}}}`));

  const agent = request.agent(app);
  const failures: string[] = [];
  let count = 0;

  const run = async (items: Item[], path: string) => {
    for (const it of items) {
      if (it.item) { await run(it.item, `${path}${it.name} / `); continue; }
      const r = it.request;
      // Meniru orang yang menyalin link dari email aktivasi.
      if (it.name === "Staf Buat Password") {
        vars.setupToken = lastEmailTo(vars.newStaffEmail!).text.match(/https?:\S+token=\S+/)![0];
      }
      // Meniru orang yang menyalin kode OTP dari email.
      if (r.body?.raw?.includes("{{otpCode}}")) {
        const calls = jest.mocked(sendMail).mock.calls.filter(([m]) => m.to === vars.ownerEmail);
        const text = calls[calls.length - 1]?.[0].text ?? "";
        const m = text.match(/\b(\d{6})\b/);
        if (!m) throw new Error(`${it.name}: kode tidak ditemukan. calls=${calls.length} text=${text.slice(0, 200)}`);
        vars.otpCode = m[1]!;
      }
      let skip = false;
      const variablesShim = {
        replaceIn: (s: string) => sub(s.replace("{{$guid}}", randomUUID())),
      };
      const pmPre = {
        collectionVariables: { set: (k: string, v: string) => { vars[k] = v; }, get: (k: string) => vars[k] },
        variables: variablesShim,
        execution: { skipRequest: () => { skip = true; } },
      };
      for (const ev of it.event ?? []) {
        if (ev.listen === "prerequest") new Function("pm", "CryptoJS", "console", ev.script.exec.join("\n"))(pmPre, CryptoJS, { warn() {}, log() {} });
      }
      // Folder yang punya guard `pm.execution.skipRequest()` (mis. create live sub-merchant) dilewati.
      if (skip) continue;
      const url = sub(r.url).replace(vars.baseUrl!, "");
      let call = (agent as any)[r.method.toLowerCase()](url).set("X-Requested-With", "XMLHttpRequest");
      for (const h of r.header ?? []) {
        if (h.key !== "Content-Type") call = call.set(h.key, sub(h.value));
      }
      if (r.body?.mode === "formdata") {
        // Meniru orang yang memilih file gambar di Postman.
        for (const f of r.body.formdata) call = call.attach(f.key, await testImage(), "foto.png");
      } else if (r.body) {
        call = call.set("Content-Type", "application/json").send(sub(r.body.raw));
      }
      const res = await call;
      count++;

      const expectShim = (a: unknown) => ({
        to: {
          eql: (b: unknown) => expect(a).toEqual(b),
          include: (b: string) => expect(String(a)).toContain(b),
        },
      });
      const pm = {
        test: (name: string, fn: () => void) => {
          try { fn(); } catch (e) {
            failures.push(`${path}${it.name} → ${name} (status ${res.status}: ${JSON.stringify(res.body).slice(0, 200)})`);
          }
        },
        response: {
          to: { have: { status: (n: number) => expect(res.status).toBe(n) } },
          json: () => res.body,
          headers: { get: (name: string) => res.headers[name.toLowerCase()] },
        },
        expect: expectShim,
        variables: variablesShim,
        collectionVariables: { set: (k: string, v: string) => { vars[k] = v; }, get: (k: string) => vars[k] },
      };
      for (const ev of it.event ?? []) {
        if (ev.listen === "test") new Function("pm", "console", ev.script.exec.join("\n"))(pm, { warn() {}, log() {} });
      }
    }
  };

  // Folder 31 (onboarding sub-merchant Piti) bersifat LIVE & manual: membuat merchant
  // sungguhan di Piti, jadi tidak dijalankan otomatis.
  await run(col.item.filter((i: Item) => /^\d+\. /.test(i.name) && !i.name.startsWith("31. ")), "");
  console.log(`requests dijalankan: ${count}`);
  expect(failures).toEqual([]);
}, 60_000); // ratusan request dalam satu test: batas bawaan 20 detik terlalu mepet
