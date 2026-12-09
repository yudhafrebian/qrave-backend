import dotenv from "dotenv";
import { tmpdir } from "node:os";
import path from "node:path";

dotenv.config({ path: ".env.test", override: true, quiet: true });

// Storage di test selalu lokal (lalu di-mock, lihat mocks.ts); folder /media di folder
// sementara, bukan di dalam repo.
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_LOCAL_DIR = path.join(tmpdir(), "qrave-test-media");
