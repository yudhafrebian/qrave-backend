import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import request from "supertest";
import { app } from "../src/app";
import { env } from "../src/config/env";
import { prisma } from "../src/config/prisma";
import { createLocalStorage } from "../src/lib/storage/local";
import { addOutletMember, createUser, resetDbWithPlans, setPlan } from "./helpers/db";
import { loginAs } from "./helpers/http";
import { memoryStorage } from "./helpers/storage";

beforeEach(async () => {
  await resetDbWithPlans();
  memoryStorage.files.clear();
});
afterAll(() => prisma.$disconnect());

const { files } = memoryStorage;

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#c0ffee" } }).png().toBuffer();

const setup = async () => {
  await createUser({ email: "owner@test.com" });
  const { agent: owner } = await loginAs("owner@test.com");
  const biz = await owner.post("/api/v1/businesses").send({ name: "Kopi Senja" });
  const businessId = biz.body.data.id as string;
  await setPlan(businessId, "PRO");
  const outlet = await owner.post(`/api/v1/businesses/${businessId}/outlets`).send({ name: "Pusat", code: "PST" });
  const outletId = outlet.body.data.id as string;
  const B = `/api/v1/businesses/${businessId}`;
  const product = await owner.post(`${B}/products`).send({ name: "Kopi Susu" });
  const productId = product.body.data.id as string;
  return { owner, businessId, outletId, B, productId, P: `${B}/products/${productId}` };
};

// URL publik → key di storage.
const keyOf = (url: string) => url.replace(`${env.MEDIA_BASE_URL ?? `http://localhost:${env.PORT}/media`}/`, "");

describe("upload foto produk", () => {
  it("menyimpan WebP 2 ukuran, tampil di detail, daftar, dan menu", async () => {
    const { owner, outletId, B, P, productId } = await setup();
    expect((await owner.get(P)).body.data.image).toBeNull();

    const res = await owner.put(`${P}/image`).attach("image", await png(2000, 1000), "kopi.png");
    expect(res.status).toBe(200);
    const { small, large } = res.body.data.image;
    expect(small).toMatch(new RegExp(`/products/${productId}/[0-9a-f]{24}-sm\\.webp$`));
    expect(large).toBe(small.replace("-sm.webp", "-lg.webp"));
    expect(res.body.data).not.toHaveProperty("imageKey");

    expect([...files.keys()].sort()).toEqual([keyOf(large), keyOf(small)].sort());
    const sm = await sharp(files.get(keyOf(small))!).metadata();
    const lg = await sharp(files.get(keyOf(large))!).metadata();
    expect([sm.format, sm.width, sm.height]).toEqual(["webp", 400, 200]);
    expect([lg.format, lg.width, lg.height]).toEqual(["webp", 1200, 600]);

    expect((await owner.get(P)).body.data.image).toEqual({ small, large });
    expect((await owner.get(`${B}/products`)).body.data[0].image).toEqual({ small, large });
    await owner.put(`/api/v1/outlets/${outletId}/products/${productId}/price`).send({ price: 20000 });
    const menu = await owner.get(`/api/v1/outlets/${outletId}/menu`);
    expect(menu.body.data.categories[0].products[0].image).toEqual({ small, large });

    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "product.image.update" } });
    expect(log.newValues).toEqual({ imageKey: keyOf(small).replace("-sm.webp", "") });
  });

  it("gambar kecil tidak diperbesar; EXIF (mis. lokasi) dibuang; orientasi kamera diterapkan", async () => {
    const { owner, P } = await setup();
    // 300x100 dengan EXIF orientasi 6 (diputar 90°) dan data pribadi.
    const photo = await sharp({ create: { width: 300, height: 100, channels: 3, background: "#123456" } })
      .jpeg()
      .withExif({ IFD0: { Copyright: "rahasia" } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const res = await owner.put(`${P}/image`).attach("image", photo, "foto.jpg");
    expect(res.status).toBe(200);
    const meta = await sharp(files.get(keyOf(res.body.data.image.small))!).metadata();
    expect([meta.width, meta.height]).toEqual([100, 300]);
    expect(meta.exif).toBeUndefined();
  });

  it("ganti foto: file lama dihapus; hapus foto: file hilang, idempoten", async () => {
    const { owner, P } = await setup();
    const first = (await owner.put(`${P}/image`).attach("image", await png(500, 500), "a.png")).body.data.image;
    const second = (await owner.put(`${P}/image`).attach("image", await png(600, 600), "b.png")).body.data.image;
    expect(second.small).not.toBe(first.small);
    expect([...files.keys()].sort()).toEqual([keyOf(second.large), keyOf(second.small)].sort());

    const del = await owner.delete(`${P}/image`);
    expect(del.status).toBe(200);
    expect(del.body.data.image).toBeNull();
    expect(files.size).toBe(0);
    expect((await owner.get(P)).body.data.image).toBeNull();
    expect((await owner.delete(`${P}/image`)).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "product.image.delete" } })).toBe(1);
  });

  it("file bukan gambar / format lain → 422 invalid_image, tidak ada yang tersimpan", async () => {
    const { owner, P } = await setup();
    const text = await owner.put(`${P}/image`).attach("image", Buffer.from("bukan gambar"), "kopi.png");
    expect(text.status).toBe(422);
    expect(text.body.error.code).toBe("invalid_image");
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).gif().toBuffer();
    expect((await owner.put(`${P}/image`).attach("image", gif, "a.gif")).status).toBe(422);
    expect(files.size).toBe(0);
    expect((await owner.get(P)).body.data.image).toBeNull();
  });

  it("file > 5 MB → 413; tanpa file / field salah → 400", async () => {
    const { owner, P } = await setup();
    const big = await owner.put(`${P}/image`).attach("image", Buffer.alloc(5 * 1024 * 1024 + 1), "besar.png");
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe("payload_too_large");

    const none = await owner.put(`${P}/image`);
    expect(none.status).toBe(400);
    expect(none.body.error.fields.image).toBeDefined();
    const wrongField = await owner.put(`${P}/image`).attach("foto", await png(10, 10), "a.png");
    expect(wrongField.status).toBe(400);
    expect(wrongField.body.error.code).toBe("validation_failed");
    expect(files.size).toBe(0);
  });

  it("hanya OWNER/ADMIN business; produk business lain → 404 tanpa memproses file", async () => {
    const { outletId, P } = await setup();
    const manager = await createUser({ email: "manager@test.com" });
    await addOutletMember(outletId, manager.id, "MANAGER");
    const { agent: managerAgent } = await loginAs("manager@test.com");
    expect((await managerAgent.put(`${P}/image`).attach("image", await png(10, 10), "a.png")).status).toBe(404);

    await createUser({ email: "other@test.com" });
    const { agent: other } = await loginAs("other@test.com");
    const biz = await other.post("/api/v1/businesses").send({ name: "Lain" });
    const productId = P.split("/").pop();
    const res = await other
      .put(`/api/v1/businesses/${biz.body.data.id}/products/${productId}/image`)
      .attach("image", await png(10, 10), "a.png");
    expect(res.status).toBe(404);
    expect((await other.delete(`/api/v1/businesses/${biz.body.data.id}/products/${productId}/image`)).status).toBe(404);
    expect(memoryStorage.storage.put).not.toHaveBeenCalled();
  });

  it("storage gagal menyimpan → 500, foto lama tetap", async () => {
    const { owner, P } = await setup();
    const before = (await owner.put(`${P}/image`).attach("image", await png(50, 50), "a.png")).body.data.image;
    memoryStorage.storage.put.mockRejectedValueOnce(new Error("storage down"));
    const res = await owner.put(`${P}/image`).attach("image", await png(60, 60), "b.png");
    expect(res.status).toBe(500);
    expect((await owner.get(P)).body.data.image).toEqual(before);
    expect([...files.keys()].sort()).toEqual([keyOf(before.large), keyOf(before.small)].sort());
  });
});

describe("driver storage lokal", () => {
  it("menulis, menimpa aman, menghapus, dan menolak key di luar folder", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "qrave-media-"));
    try {
      const storage = createLocalStorage(dir);
      await storage.put("products/a/x-sm.webp", Buffer.from("1"), "image/webp");
      expect(await readdir(path.join(dir, "products/a"))).toEqual(["x-sm.webp"]);
      await storage.delete(["products/a/x-sm.webp", "products/a/tidak-ada.webp"]);
      expect(await readdir(path.join(dir, "products/a"))).toEqual([]);
      await expect(storage.put("../luar.webp", Buffer.from("1"), "image/webp")).rejects.toThrow("invalid storage key");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("/media melayani file dengan cache selamanya dan boleh dipakai domain frontend", async () => {
    const storage = createLocalStorage(env.MEDIA_LOCAL_DIR);
    const key = `products/tes/${Date.now()}-sm.webp`;
    await storage.put(key, await sharp(await png(4, 4)).webp().toBuffer(), "image/webp");
    try {
      const res = await request(app).get(`/media/${key}`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toBe("image/webp");
      expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
      expect(res.headers["cross-origin-resource-policy"]).toBe("cross-origin");
      expect((await request(app).get("/media/products/tidak-ada.webp")).status).toBe(404);
    } finally {
      await storage.delete([key]);
    }
  });
});
