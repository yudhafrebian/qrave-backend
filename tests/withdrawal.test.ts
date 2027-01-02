import { prisma } from "../src/config/prisma";
import { Role } from "../src/generated/prisma/enums";
import { sendMail } from "../src/lib/mailer";
import { addOutletMember, createUser, resetDbWithPlans } from "./helpers/db";
import { loginAs } from "./helpers/http";
import { emailsTo, lastEmailTo } from "./helpers/mail";

beforeEach(resetDbWithPlans);
afterAll(() => prisma.$disconnect());

const OWNER = "owner@test.com";
const ACCOUNT = "1234567890";

// Kode OTP dikirim lewat sendMail (bukan trySendMail).
const lastOtp = (to = OWNER) => {
  const calls = jest.mocked(sendMail).mock.calls.filter(([m]) => m.to === to);
  const msg = calls[calls.length - 1]?.[0];
  const code = msg?.text.match(/\b(\d{6})\b/)?.[1];
  if (!code) throw new Error("kode OTP tidak ditemukan");
  return code;
};

const setup = async () => {
  await createUser({ email: OWNER });
  const { agent: owner } = await loginAs(OWNER);
  const businessId = (await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" })).body.data.id as string;
  const outletId = (await owner.post(`/api/v1/businesses/${businessId}/outlets`).send({ name: "Pusat", code: "PST" }))
    .body.data.id as string;
  const O = `/api/v1/outlets/${outletId}`;

  await createUser({ email: "sa@test.com", role: Role.SUPER_ADMIN });
  const { agent: sa } = await loginAs("sa@test.com");

  // Minta kode baru (lewati jeda 60 detik dengan memundurkan kode lama).
  const otp = async (purpose: "WITHDRAWAL" | "BANK_ACCOUNT") => {
    await prisma.oneTimeCode.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
    const res = await owner.post("/api/v1/auth/otp").send({ purpose });
    expect(res.status).toBe(204);
    return lastOtp();
  };

  const putBank = async (accountNumber = ACCOUNT, code?: string) =>
    owner.put(`${O}/bank-account`).send({
      bankName: "BCA",
      accountName: "Budi Santoso",
      accountNumber,
      otpCode: code ?? (await otp("BANK_ACCOUNT")),
    });

  const verifiedBank = async () => {
    const id = (await putBank()).body.data.id as string;
    expect((await sa.post(`/api/v1/admin/bank-accounts/${id}/verify`)).status).toBe(200);
    return id;
  };

  const fund = (available: number) =>
    prisma.outletBalance.upsert({
      where: { outletId },
      create: { outletId, availableBalance: available },
      update: { availableBalance: available },
    });

  const withdraw = async (amount: number, code?: string) =>
    owner.post(`${O}/withdrawals`).send({ amount, otpCode: code ?? (await otp("WITHDRAWAL")) });

  const balance = async () => (await owner.get(`${O}/balance`)).body.data;
  return { owner, sa, businessId, outletId, O, otp, putBank, verifiedBank, fund, withdraw, balance };
};

describe("OTP email", () => {
  it("kirim kode 6 digit; minta lagi < 60 detik → 429; purpose salah → 400", async () => {
    const s = await setup();
    expect((await s.owner.post("/api/v1/auth/otp").send({ purpose: "WITHDRAWAL" })).status).toBe(204);
    expect(lastOtp()).toMatch(/^\d{6}$/);
    const db = await prisma.oneTimeCode.findFirstOrThrow();
    expect(db.codeHash).not.toContain(lastOtp()); // hanya hash
    expect((await s.owner.post("/api/v1/auth/otp").send({ purpose: "WITHDRAWAL" })).status).toBe(429);
    expect((await s.owner.post("/api/v1/auth/otp").send({ purpose: "NGAWUR" })).status).toBe(400);
  });

  it("salah 5x → kode hangus walau kode benar dimasukkan setelahnya", async () => {
    const s = await setup();
    const code = await s.otp("BANK_ACCOUNT");
    const wrong = code === "000000" ? "111111" : "000000";
    for (let left = 4; left >= 1; left--) {
      const res = await s.putBank(ACCOUNT, wrong);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("otp_invalid");
      expect(JSON.stringify(res.body)).toContain(`"remainingAttempts":${left}`);
    }
    expect((await s.putBank(ACCOUNT, wrong)).status).toBe(400); // ke-5
    const res = await s.putBank(ACCOUNT, code);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("expired");
  });

  it("kode terikat tujuan, sekali pakai, dan kedaluwarsa 10 menit", async () => {
    const s = await setup();
    const bankCode = await s.otp("BANK_ACCOUNT");
    await s.fund(100000);
    expect((await s.withdraw(60000, bankCode)).body.error.code).toBe("otp_invalid"); // salah tujuan

    expect((await s.putBank(ACCOUNT, bankCode)).status).toBe(200);
    expect((await s.putBank("9999999999", bankCode)).status).toBe(400); // sudah dipakai

    const code = await s.otp("BANK_ACCOUNT");
    await prisma.oneTimeCode.updateMany({ where: { usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await s.putBank(ACCOUNT, code)).status).toBe(400);
  });
});

describe("rekening pencairan", () => {
  it("owner menambah rekening → ter-mask, terenkripsi di DB, menunggu verifikasi, owner dapat email", async () => {
    const s = await setup();
    const res = await s.putBank("1234-567 890");
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      bankName: "BCA",
      accountName: "Budi Santoso",
      accountNumberMasked: "******7890",
      status: "PENDING_VERIFICATION",
    });
    expect(JSON.stringify(res.body)).not.toContain(ACCOUNT);

    const row = await prisma.bankAccount.findFirstOrThrow();
    expect(row.accountNumber).not.toContain(ACCOUNT);
    expect(row.accountNumber.startsWith("v1.")).toBe(true);
    expect(lastEmailTo(OWNER).subject).toContain("Rekening pencairan diubah");

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "bank-account.create" } });
    expect(JSON.stringify(audit)).not.toContain(ACCOUNT);
  });

  it("super admin melihat nomor lengkap, verifikasi / tolak; status tidak bisa diproses dua kali", async () => {
    const s = await setup();
    const id = (await s.putBank()).body.data.id;

    const list = await s.sa.get("/api/v1/admin/bank-accounts?status=PENDING_VERIFICATION");
    expect(list.body.data[0]).toMatchObject({ id, accountNumber: ACCOUNT, outlet: { name: "Pusat" } });

    expect((await s.sa.post(`/api/v1/admin/bank-accounts/${id}/verify`)).status).toBe(200);
    expect((await s.sa.post(`/api/v1/admin/bank-accounts/${id}/verify`)).status).toBe(409);
    expect(lastEmailTo(OWNER).subject).toContain("terverifikasi");
    expect((await s.owner.get(`${s.O}/bank-account`)).body.data.status).toBe("VERIFIED");

    // Ganti rekening → lama INACTIVE, baru menunggu verifikasi → ditolak.
    const id2 = (await s.putBank("5555666677")).body.data.id;
    expect((await prisma.bankAccount.findUniqueOrThrow({ where: { id } })).status).toBe("INACTIVE");
    const rej = await s.sa.post(`/api/v1/admin/bank-accounts/${id2}/reject`).send({ reason: "Nama tidak cocok" });
    expect(rej.status).toBe(200);
    expect((await s.owner.get(`${s.O}/bank-account`)).body.data).toMatchObject({
      status: "REJECTED",
      rejectionReason: "Nama tidak cocok",
    });
    expect(lastEmailTo(OWNER).text).toContain("Nama tidak cocok");
  });

  it("akses: manager lihat (ter-mask) tapi tidak bisa ubah; kasir 403; owner bukan super admin → admin 403", async () => {
    const s = await setup();
    await s.putBank();
    for (const [email, role] of [["mgr@test.com", "MANAGER"], ["kasir@test.com", "CASHIER"]] as const) {
      const u = await createUser({ email });
      await addOutletMember(s.outletId, u.id, role);
      const { agent } = await loginAs(email);
      expect((await agent.get(`${s.O}/bank-account`)).status).toBe(role === "MANAGER" ? 200 : 403);
      const put = await agent.put(`${s.O}/bank-account`).send({ bankName: "BCA", accountName: "X Y", accountNumber: ACCOUNT, otpCode: "123456" });
      expect(put.status).toBe(403);
      expect((await agent.post(`${s.O}/withdrawals`).send({ amount: 60000, otpCode: "123456" })).status).toBe(403);
      expect((await agent.get(`${s.O}/withdrawals`)).status).toBe(role === "MANAGER" ? 200 : 403);
    }
    expect((await s.owner.get("/api/v1/admin/bank-accounts")).status).toBe(403);
    expect((await s.owner.get("/api/v1/admin/withdrawals")).status).toBe(403);
  });
});

describe("penarikan dana", () => {
  it("alur lengkap: ajukan → saldo ditahan → diproses → selesai", async () => {
    const s = await setup();
    await s.verifiedBank();
    await s.fund(1_000_000);

    const res = await s.withdraw(1_000_000);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      amount: "1000000",
      adminFee: "5000",
      netAmount: "995000",
      status: "PENDING",
      bankAccount: { bankName: "BCA", accountNumberMasked: "******7890" },
    });
    expect(JSON.stringify(res.body)).not.toContain(ACCOUNT);
    const id = res.body.data.id;
    expect((await s.balance()).availableBalance).toBe("0");
    expect(lastEmailTo(OWNER).subject).toContain("Penarikan dana diajukan");

    // Masih berjalan → tidak bisa ajukan lagi / ganti rekening.
    await s.fund(500_000);
    expect((await s.withdraw(100_000)).body.error.code).toBe("withdrawal_in_progress");
    expect((await s.putBank("5555666677")).body.error.code).toBe("withdrawal_in_progress");

    const queue = await s.sa.get("/api/v1/admin/withdrawals?status=PENDING");
    expect(queue.body.data[0]).toMatchObject({ id, bankAccount: { accountNumber: ACCOUNT }, outlet: { name: "Pusat" } });

    expect((await s.sa.post(`/api/v1/admin/withdrawals/${id}/process`)).body.data.status).toBe("PROCESSING");
    expect((await s.sa.post(`/api/v1/admin/withdrawals/${id}/reject`).send({ reason: "x x x" })).status).toBe(409);
    const done = await s.sa.post(`/api/v1/admin/withdrawals/${id}/complete`).send({ transferReference: "TRF-001" });
    expect(done.body.data).toMatchObject({ status: "COMPLETED", transferReference: "TRF-001" });
    expect(lastEmailTo(OWNER).text).toContain("TRF-001");

    const debit = await prisma.outletBalanceTransaction.findFirstOrThrow({ where: { withdrawalId: id } });
    expect(debit).toMatchObject({ type: "WITHDRAWAL_DEBIT", status: "COMPLETED" });
    expect((await s.sa.post(`/api/v1/admin/withdrawals/${id}/fail`).send({ reason: "x x x" })).status).toBe(409);

    const mine = await s.owner.get(`${s.O}/withdrawals`);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ status: "COMPLETED", transferReference: "TRF-001" });
  });

  it("daftar outlet & antrean admin bisa difilter rentang waktu pengajuan", async () => {
    const s = await setup();
    await s.verifiedBank();
    await s.fund(300_000);
    const ids: string[] = [];
    for (const requestedAt of ["2020-01-01T00:00:00Z", "2020-02-01T00:00:00Z"]) {
      const id = (await s.withdraw(100_000)).body.data.id as string;
      await s.sa.post(`/api/v1/admin/withdrawals/${id}/reject`).send({ reason: "Data uji" });
      await prisma.withdrawal.update({ where: { id }, data: { requestedAt: new Date(requestedAt) } });
      ids.push(id);
    }
    const [jan, feb] = ids;

    for (const [client, url] of [[s.owner, `${s.O}/withdrawals`], [s.sa, "/api/v1/admin/withdrawals"]] as const) {
      const list = async (q: string) => {
        const res = await client.get(`${url}?${q}`);
        expect(res.status).toBe(200);
        expect(res.body.meta.total).toBe(res.body.data.length);
        return res.body.data.map((w: any) => w.id);
      };
      // `to` eksklusif, `from` inklusif.
      expect(await list("from=2020-01-01T00:00:00Z&to=2020-02-01T00:00:00Z")).toEqual([jan]);
      expect(await list("from=2020-02-01T00:00:00Z&status=REJECTED")).toEqual([feb]);
      expect(await list("to=2020-03-01T00:00:00Z&status=COMPLETED")).toEqual([]);
      expect((await client.get(`${url}?from=2020-01-01`)).status).toBe(400);
    }
  });

  it("ditolak (PENDING) / gagal (PROCESSING) → saldo kembali + WITHDRAWAL_REVERSAL", async () => {
    const s = await setup();
    await s.verifiedBank();
    await s.fund(300_000);

    const a = (await s.withdraw(100_000)).body.data.id;
    await s.sa.post(`/api/v1/admin/withdrawals/${a}/reject`).send({ reason: "Data rekening janggal" });
    expect((await s.balance()).availableBalance).toBe("300000");
    expect(lastEmailTo(OWNER).subject).toContain("ditolak");

    const b = (await s.withdraw(200_000)).body.data.id;
    expect((await s.sa.post(`/api/v1/admin/withdrawals/${b}/fail`).send({ reason: "x x x" })).status).toBe(409); // belum PROCESSING
    await s.sa.post(`/api/v1/admin/withdrawals/${b}/process`);
    const failed = await s.sa.post(`/api/v1/admin/withdrawals/${b}/fail`).send({ reason: "Bank tujuan menolak" });
    expect(failed.body.data).toMatchObject({ status: "FAILED", failureReason: "Bank tujuan menolak" });
    expect((await s.balance()).availableBalance).toBe("300000");

    const ledger = await prisma.outletBalanceTransaction.findMany({ where: { withdrawalId: b }, orderBy: { createdAt: "asc" } });
    expect(ledger.map((e) => [e.type, e.status])).toEqual([
      ["WITHDRAWAL_DEBIT", "REVERSED"],
      ["WITHDRAWAL_REVERSAL", "COMPLETED"],
    ]);
  });

  it("validasi: minimal, saldo kurang (kode tetap bisa dipakai), rekening belum terverifikasi, utang refund", async () => {
    const s = await setup();
    await s.fund(100_000);

    expect((await s.withdraw(60_000)).body.error.code).toBe("bank_account_not_verified");
    await s.verifiedBank();

    const small = await s.withdraw(10_000);
    expect(small.status).toBe(400);
    expect(small.body.error.code).toBe("amount_too_small");

    const code = await s.otp("WITHDRAWAL");
    expect((await s.withdraw(150_000, code)).body.error.code).toBe("insufficient_balance");
    expect((await s.withdraw(100_000, code)).status).toBe(201); // kode belum terpakai

    // Utang refund memblok penarikan.
    const w = (await prisma.withdrawal.findFirstOrThrow()).id;
    await s.sa.post(`/api/v1/admin/withdrawals/${w}/complete`).send({ transferReference: "TRF-9" });
    await s.fund(100_000);
    const bal = await prisma.outletBalance.findUniqueOrThrow({ where: { outletId: s.outletId } });
    await prisma.outletBalanceTransaction.create({
      data: { outletId: s.outletId, balanceId: bal.id, type: "REFUND_DEBIT", status: "PENDING", amount: 20_000 },
    });
    expect((await s.withdraw(60_000)).body.error.code).toBe("outstanding_refund");
  });

  it("dua request paralel dengan kode yang sama → hanya satu berhasil, saldo dipotong sekali", async () => {
    const s = await setup();
    await s.verifiedBank();
    await s.fund(200_000);
    const code = await s.otp("WITHDRAWAL");
    const res = await Promise.all([s.withdraw(100_000, code), s.withdraw(100_000, code)]);
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(res.find((r) => r.status !== 201)!.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.withdrawal.count()).toBe(1);
    expect((await s.balance()).availableBalance).toBe("100000");
    expect(emailsTo(OWNER).filter((m) => m.subject.includes("diajukan"))).toHaveLength(1);
  });
});
