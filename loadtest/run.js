// Pembantu load test: semua perintah memakai database terpisah "<nama db>_loadtest"
// (diturunkan dari DATABASE_URL di .env), jadi database dev & test tidak tersentuh.
//
//   node loadtest/run.js db       buat database load test + jalankan migration
//   node loadtest/run.js seed     isi data uji (menghapus isi database load test)
//   node loadtest/run.js server   build lalu jalankan server dalam mode LOAD_TEST
//   node loadtest/run.js k6 <skenario> [argumen k6...]   jalankan skenario k6

const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
require("dotenv").config({ path: join(__dirname, "..", ".env"), quiet: true });

const root = join(__dirname, "..");

const loadtestUrl = () => {
  const url = new URL(process.env.DATABASE_URL);
  const name = url.pathname.slice(1);
  url.pathname = `/${name.includes("loadtest") ? name : `${name}_loadtest`}`;
  return url;
};

const ltEnv = () => {
  const url = loadtestUrl().toString();
  return {
    ...process.env,
    DATABASE_URL: url,
    DIRECT_URL: url,
    NODE_ENV: "development",
    LOAD_TEST: "true",
    // Job terjadwal tetap jalan seperti di server sungguhan.
    RUN_JOBS: process.env.RUN_JOBS ?? "true",
  };
};

const run = (cmd, args, env = ltEnv()) => {
  const res = spawnSync(cmd, args, { cwd: root, env, stdio: "inherit", shell: true });
  if (res.status !== 0) process.exit(res.status ?? 1);
};

const createDatabase = async () => {
  const { Client } = require("pg");
  const target = loadtestUrl();
  const dbName = target.pathname.slice(1);
  const admin = new URL(target);
  admin.pathname = "/postgres";
  const client = new Client({ connectionString: admin.toString() });
  await client.connect();
  const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  if (rowCount === 0) {
    await client.query(`CREATE DATABASE "${dbName.replace(/"/g, "")}"`);
    console.log(`Database ${dbName} dibuat.`);
  } else {
    console.log(`Database ${dbName} sudah ada.`);
  }
  await client.end();
};

const findK6 = () => {
  const candidates = ["C:\\Program Files\\k6\\k6.exe"];
  return candidates.find((p) => existsSync(p)) ?? "k6";
};

const main = async () => {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "db":
      await createDatabase();
      run("npx", ["prisma", "migrate", "deploy"]);
      run("npx", ["prisma", "generate"]);
      break;
    case "seed":
      run("npx", ["tsx", "loadtest/seed.ts"]);
      break;
    case "server":
      run("npm", ["run", "build"]);
      run("node", ["dist/server.js"]);
      break;
    case "k6": {
      const [scenario, ...k6Args] = rest;
      if (!scenario) throw new Error("Contoh: node loadtest/run.js k6 peak");
      const k6 = findK6();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      // Dashboard grafik live di http://localhost:5665 selama test berjalan, lalu
      // disimpan jadi HTML di loadtest/results/ (bisa dibuka lagi kapan saja).
      // Matikan dengan LT_DASHBOARD=false.
      const dashboard =
        process.env.LT_DASHBOARD === "false"
          ? {}
          : {
              K6_WEB_DASHBOARD: "true",
              K6_WEB_DASHBOARD_EXPORT: `loadtest/results/${scenario}-${stamp}.html`,
            };
      run(`"${k6}"`, ["run", ...k6Args, `loadtest/scenarios/${scenario}.js`], {
        ...process.env,
        ...dashboard,
      });
      break;
    }
    default:
      console.log("Perintah: db | seed | server | k6 <skenario>");
      process.exit(1);
  }
};

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
