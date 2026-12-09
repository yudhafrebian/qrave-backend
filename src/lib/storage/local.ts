import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Storage } from "./types";

// Folder di server, dilayani express.static di /media (lihat app.ts).
// Dengan beberapa instance, folder ini harus dibagi (volume Docker yang sama).
export const createLocalStorage = (dir: string): Storage => {
  const root = path.resolve(dir);

  // Key berasal dari kode kita sendiri, tapi tetap dijaga agar tidak keluar dari root.
  const resolve = (key: string) => {
    const file = path.resolve(root, key);
    if (!file.startsWith(root + path.sep)) throw new Error(`invalid storage key: ${key}`);
    return file;
  };

  return {
    async put(key, body) {
      const file = resolve(key);
      await mkdir(path.dirname(file), { recursive: true });
      // Tulis ke file sementara lalu rename: pembaca tidak pernah melihat file setengah jadi.
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, body);
      await rename(tmp, file);
    },
    async delete(keys) {
      await Promise.all(keys.map((key) => rm(resolve(key), { force: true })));
    },
  };
};
