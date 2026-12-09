import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { compare, genSalt, hash } from "bcryptjs";

export const BCRYPT_COST = process.env.NODE_ENV === "test" ? 4 : 12;

// bcryptjs adalah JavaScript murni: satu hash/compare cost 12 memakan ±250 ms CPU.
// Di thread utama, selama itu semua request lain menunggu (terukur di load test:
// 3 login/detik membuat seluruh API melambat). Jadi bcrypt dijalankan di worker
// thread terpisah. Hash tetap format bcrypt yang sama (hash lama tetap valid).
//
// Saat test (cost 4) cukup langsung di thread utama.
const USE_WORKERS = process.env.NODE_ENV !== "test";
const POOL_SIZE = Math.min(2, Math.max(1, availableParallelism() - 1));

// Kode worker berupa JavaScript biasa (eval) supaya jalan sama di tsx (dev),
// dist (production), maupun skrip seed.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const bcrypt = require(workerData.bcryptPath);
parentPort.on("message", ({ id, op, password, hash, cost }) => {
  try {
    const result = op === "hash" ? bcrypt.hashSync(password, cost) : bcrypt.compareSync(password, hash);
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({ id, error: String((err && err.message) || err) });
  }
});
`;

type Job =
  | { op: "hash"; password: string; cost: number }
  | { op: "compare"; password: string; hash: string };
type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Slot = { worker: Worker; pending: Map<number, Pending> };

const slots: Slot[] = [];
let nextSlot = 0;
let nextId = 0;

const startWorker = (index: number): Slot => {
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: { bcryptPath: require.resolve("bcryptjs") },
  });
  const slot: Slot = { worker, pending: new Map() };

  worker.on("message", (msg: { id: number; result?: unknown; error?: string }) => {
    const job = slot.pending.get(msg.id);
    if (!job) return;
    slot.pending.delete(msg.id);
    if (slot.pending.size === 0) worker.unref();
    if (msg.error !== undefined) job.reject(new Error(msg.error));
    else job.resolve(msg.result);
  });
  // Worker mati: gagalkan job yang sedang menunggu, lalu ganti dengan worker baru.
  const fail = (err: Error) => {
    for (const job of slot.pending.values()) job.reject(err);
    slot.pending.clear();
    if (slots[index] === slot) slots[index] = startWorker(index);
  };
  worker.on("error", fail);
  worker.on("exit", (code) => {
    if (code !== 0) fail(new Error(`bcrypt worker exited with code ${code}`));
  });
  // Worker hanya menahan proses tetap hidup selama ada job (lihat runInWorker),
  // supaya skrip & shutdown tetap bisa selesai. Harus SETELAH memasang listener:
  // on("message") membuat worker ter-ref lagi.
  worker.unref();
  return slot;
};

const runInWorker = <T>(job: Job): Promise<T> => {
  if (slots.length === 0) {
    for (let i = 0; i < POOL_SIZE; i++) slots.push(startWorker(i));
  }
  const slot = slots[nextSlot]!;
  nextSlot = (nextSlot + 1) % slots.length;
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    if (slot.pending.size === 0) slot.worker.ref();
    slot.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    slot.worker.postMessage({ id, ...job });
  });
};

export const hashPassword = async (password: string) => {
  if (USE_WORKERS) {
    return runInWorker<string>({ op: "hash", password, cost: BCRYPT_COST });
  }
  const salt = await genSalt(BCRYPT_COST);
  return await hash(password, salt);
};

export const verifyPassword = async (password: string, hash: string) => {
  if (USE_WORKERS) {
    return runInWorker<boolean>({ op: "compare", password, hash });
  }
  return await compare(password, hash);
};
