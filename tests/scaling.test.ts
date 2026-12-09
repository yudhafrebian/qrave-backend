import request from "supertest";
import { prisma } from "../src/config/prisma";
import * as redisConfig from "../src/config/redis";
import * as lifecycle from "../src/lib/lifecycle";
import { withLock } from "../src/lib/lock";
import app from "../src/app";

// Redis tiruan secukupnya: SET NX PX dan skrip lepas-kunci (bandingkan token lalu hapus).
const fakeRedis = () => {
  const store = new Map<string, string>();
  return {
    store,
    set: jest.fn(async (key: string, value: string, opts: { NX?: boolean }) => {
      if (opts.NX && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    }),
    // Skrip lepas-kunci selalu dipanggil dengan tepat satu key dan satu argumen (token).
    eval: jest.fn(async (_script: string, o: { keys: [string]; arguments: [string] }) => {
      if (store.get(o.keys[0]) !== o.arguments[0]) return 0;
      store.delete(o.keys[0]);
      return 1;
    }),
  };
};

afterEach(() => jest.restoreAllMocks());
afterAll(() => prisma.$disconnect());

describe("withLock (kunci job antar instance)", () => {
  it("tanpa Redis: langsung jalan", async () => {
    expect(await withLock("x", 1000, async () => 42)).toEqual({ acquired: true, result: 42 });
  });

  it("dengan Redis: instance kedua melewatkan putaran, kunci dilepas setelah selesai", async () => {
    const redis = fakeRedis();
    jest.spyOn(redisConfig, "getRedis").mockReturnValue(redis as never);

    let release!: () => void;
    const first = withLock("jobs:tick", 60_000, () => new Promise<string>((r) => (release = () => r("a"))));
    await new Promise((r) => setImmediate(r));

    const second = await withLock("jobs:tick", 60_000, async () => "b");
    expect(second).toEqual({ acquired: false });

    release();
    expect(await first).toEqual({ acquired: true, result: "a" });
    expect(redis.store.has("lock:jobs:tick")).toBe(false);
    expect(redis.set).toHaveBeenCalledWith("lock:jobs:tick", expect.any(String), { NX: true, PX: 60_000 });

    expect(await withLock("jobs:tick", 60_000, async () => "c")).toEqual({ acquired: true, result: "c" });
  });

  it("kunci tetap dilepas walau job error, dan tidak menghapus kunci milik instance lain", async () => {
    const redis = fakeRedis();
    jest.spyOn(redisConfig, "getRedis").mockReturnValue(redis as never);

    await expect(
      withLock("jobs:tick", 60_000, async () => {
        throw new Error("gagal");
      }),
    ).rejects.toThrow("gagal");
    expect(redis.store.has("lock:jobs:tick")).toBe(false);

    // Kunci kedaluwarsa lalu diambil instance lain: pelepasan kunci lama tidak menghapusnya.
    await withLock("jobs:tick", 60_000, async () => {
      redis.store.set("lock:jobs:tick", "milik-instance-lain");
    });
    expect(redis.store.get("lock:jobs:tick")).toBe("milik-instance-lain");
  });
});

describe("GET /api/health", () => {
  it("tanpa Redis: redis disabled, tetap sehat", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: "up", redis: "disabled" });
  });

  it("Redis putus: 503 supaya load balancer berhenti mengirim trafik", async () => {
    jest.spyOn(redisConfig, "pingRedis").mockResolvedValue("down");
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ ok: false, db: "up", redis: "down" });
  });

  it("sedang dimatikan (drain): 503 supaya trafik dipindah sebelum server ditutup", async () => {
    jest.spyOn(lifecycle, "isDraining").mockReturnValue(true);
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ ok: false, draining: true });
  });
});
