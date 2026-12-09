// Skenario "jam ramai" untuk load test tahap 1 (lokal). Lihat loadtest/README.md.
//
//   node loadtest/run.js k6 peak                 profil penuh (± 9 menit)
//   node loadtest/run.js k6 peak -e PROFILE=smoke   cek cepat (± 1 menit, beban kecil)
//
// Env k6 (-e NAMA=nilai):
//   BASE_URL   default http://localhost:2000
//   PROFILE    peak | smoke | burst (langsung ke puncak 3 menit, untuk diagnosis)
//   RATE       puncak order pelanggan per detik (default 15)
//   SKIP       skenario yang dilewati, mis. logins,hotspot

import http from "k6/http";
import ws from "k6/ws";
import exec from "k6/execution";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";

const BASE = __ENV.BASE_URL || "http://localhost:2000";
const API = `${BASE}/api/v1`;
const PROFILE = __ENV.PROFILE || "peak";
const RATE = Number(__ENV.RATE || 15);
const SMOKE = PROFILE === "smoke";

const fixtures = JSON.parse(open("../.data/fixtures.json"));
const OUTLETS = fixtures.outlets;
// Satu outlet "ramai sekali" untuk menguji antrean lock (nomor order, pembayaran).
const HOT = OUTLETS[0];

const ordersCreated = new Counter("orders_created");
const ordersPaid = new Counter("orders_paid");
const realtimeEvents = new Counter("realtime_events");
const realtimeJoinFailed = new Counter("realtime_join_failed");

// ---------------------------------------------------------------------------
// Beban
// ---------------------------------------------------------------------------

const BURST = PROFILE === "burst";

const stages = (peak) =>
  BURST
    ? [{ duration: "1m", target: peak }, { duration: "2m", target: peak }]
    : SMOKE
    ? [{ duration: "20s", target: Math.max(1, Math.round(peak / 10)) }, { duration: "20s", target: Math.max(1, Math.round(peak / 10)) }]
    : [
        { duration: "1m", target: Math.round(peak / 3) }, // pemanasan
        { duration: "2m", target: Math.round(peak / 3) },
        { duration: "1m", target: peak }, // makan siang mulai
        { duration: "3m", target: peak }, // puncak
        { duration: "1m", target: 0 },
      ];

const TOTAL = SMOKE ? "40s" : BURST ? "3m" : "8m";

export const options = {
  setupTimeout: "3m",
  scenarios: {
    // Pelanggan scan QR → lihat menu → pesan → bayar online / di kasir.
    customers: {
      executor: "ramping-arrival-rate",
      exec: "customer",
      startRate: 1,
      timeUnit: "1s",
      preAllocatedVUs: 50,
      maxVUs: 400,
      stages: stages(RATE),
    },
    // Kasir: order takeaway + bayar tunai, buka daftar order.
    cashiers: {
      executor: "ramping-arrival-rate",
      exec: "cashier",
      startRate: 1,
      timeUnit: "1s",
      preAllocatedVUs: 20,
      maxVUs: 200,
      stages: stages(Math.max(1, Math.round(RATE / 3))),
    },
    // Layar dapur polling tiket tiap ± 3 detik per outlet dan memajukan status.
    kitchen: {
      executor: "constant-vus",
      exec: "kitchen",
      vus: SMOKE ? 4 : OUTLETS.length,
      duration: TOTAL,
    },
    // Owner / manager membuka laporan 30 hari.
    reports: {
      executor: "constant-arrival-rate",
      exec: "reports",
      rate: SMOKE ? 1 : 2,
      timeUnit: "1s",
      duration: TOTAL,
      preAllocatedVUs: 10,
      maxVUs: 60,
    },
    // Satu outlet diserbu order bersamaan (antrean lock nomor order & pembayaran).
    hotspot: {
      executor: "constant-vus",
      exec: "hotspot",
      vus: SMOKE ? 2 : 20,
      duration: SMOKE ? "20s" : "2m",
      startTime: SMOKE ? "10s" : "4m",
    },
    // Staf login bersamaan saat ganti shift (bcrypt memakai CPU).
    logins: {
      executor: "constant-arrival-rate",
      exec: "login",
      rate: SMOKE ? 1 : 3,
      timeUnit: "1s",
      duration: SMOKE ? "10s" : "1m",
      startTime: SMOKE ? "20s" : "5m",
      preAllocatedVUs: 10,
      maxVUs: 50,
    },
    // Koneksi realtime yang tetap terbuka: layar dapur + kasir tiap outlet.
    realtime: {
      executor: "per-vu-iterations",
      exec: "realtime",
      vus: SMOKE ? 4 : OUTLETS.length * 2,
      iterations: 1,
      maxDuration: SMOKE ? "50s" : BURST ? "4m" : "9m",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{kind:read}": ["p(95)<300"],
    "http_req_duration{kind:write}": ["p(95)<500"],
    "http_req_duration{kind:report}": ["p(95)<1000"],
    // Per endpoint, supaya ringkasan k6 menampilkan masing-masing.
    "http_req_duration{name:menu}": ["p(95)<300"],
    "http_req_duration{name:qr-order}": ["p(95)<500"],
    "http_req_duration{name:order-status}": ["p(95)<300"],
    "http_req_duration{name:online-pay}": ["p(95)<800"],
    "http_req_duration{name:webhook}": ["p(95)<800"],
    "http_req_duration{name:payment-status}": ["p(95)<300"],
    "http_req_duration{name:pos-order}": ["p(95)<500"],
    "http_req_duration{name:cash-payment}": ["p(95)<500"],
    "http_req_duration{name:order-list}": ["p(95)<300"],
    "http_req_duration{name:kitchen-tickets}": ["p(95)<300"],
    "http_req_duration{name:kitchen-update}": ["p(95)<500"],
    "http_req_duration{name:order-complete}": ["p(95)<500"],
    "http_req_duration{name:report-summary}": ["p(95)<1000"],
    "http_req_duration{name:report-daily}": ["p(95)<1000"],
    "http_req_duration{name:report-top}": ["p(95)<1000"],
    "http_req_duration{name:report-hourly}": ["p(95)<1000"],
    "http_req_duration{name:report-categories}": ["p(95)<1000"],
    "http_req_duration{name:report-outlets}": ["p(95)<1500"],
    "http_req_duration{name:hot-order}": ["p(95)<800"],
    "http_req_duration{name:hot-payment}": ["p(95)<800"],
    "http_req_duration{name:login}": ["p(95)<1000"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

// -e SKIP=logins,hotspot  → jalankan tanpa skenario tersebut (untuk mencari penyebab).
for (const name of (__ENV.SKIP || "").split(",").filter(Boolean)) {
  delete options.scenarios[name];
}

// ---------------------------------------------------------------------------
// Setup: login semua staf sekali, token dibagikan ke VU (access token 15 menit).
// ---------------------------------------------------------------------------

const JSON_HEADERS = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };

export function setup() {
  const tokens = {};
  // Batch kecil supaya setup tidak terlalu lama (bcrypt).
  const emails = [];
  for (const o of OUTLETS) emails.push(o.staff.cashier, o.staff.kitchen, o.staff.manager);
  for (const b of fixtures.businesses) emails.push(b.ownerEmail);
  for (let i = 0; i < emails.length; i += 8) {
    const batch = emails.slice(i, i + 8);
    const res = http.batch(
      batch.map((email) => ({
        method: "POST",
        url: `${API}/auth/login`,
        body: JSON.stringify({ email, password: fixtures.password }),
        params: { headers: JSON_HEADERS, tags: { name: "setup-login" } },
      })),
    );
    res.forEach((r, j) => {
      if (r.status !== 200) throw new Error(`login ${batch[j]} gagal: ${r.status} ${r.body}`);
      tokens[batch[j]] = r.cookies.access_token[0].value;
    });
  }
  return { tokens };
}

// ---------------------------------------------------------------------------
// Pembantu
// ---------------------------------------------------------------------------

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const params = (name, kind, token, extra = {}) => ({
  headers: token ? { ...JSON_HEADERS, Authorization: `Bearer ${token}` } : JSON_HEADERS,
  tags: { name, kind },
  ...extra,
});

// 409 = kalah balapan dengan VU lain (mis. dua layar dapur menekan tiket yang sama). Wajar.
const allow409 = { responseCallback: http.expectedStatuses({ min: 200, max: 299 }, 409) };

const today = () => new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() + 7 * 3600 * 1000 - n * 86400 * 1000).toISOString().slice(0, 10);

// 1–4 item acak: produk biasa, varian, dan modifier.
const randomItems = (o) => {
  const items = [];
  const count = 1 + Math.floor(Math.random() * 4);
  for (let i = 0; i < count; i++) {
    const roll = Math.random();
    if (roll < 0.2) {
      const vp = pick(o.variantProducts);
      items.push({ productId: vp.productId, variantId: pick(vp.variantIds), quantity: 1 + Math.floor(Math.random() * 2) });
    } else if (roll < 0.4) {
      const mp = pick(o.modifierProducts);
      items.push({ productId: mp.productId, quantity: 1, modifierOptionIds: [pick(mp.optionIds)] });
    } else {
      items.push({ productId: pick(o.products), quantity: 1 + Math.floor(Math.random() * 3) });
    }
  }
  return items;
};

const ok = (res, name, status = 200) => check(res, { [`${name} ${status}`]: (r) => r.status === status });

const json = (res) => {
  try {
    return res.json();
  } catch (_) {
    return null;
  }
};

// ---------------------------------------------------------------------------
// Pelanggan (QR)
// ---------------------------------------------------------------------------

export function customer(data) {
  const o = pick(OUTLETS);
  const qr = pick(o.qrTokens);

  const menu = http.get(`${API}/public/tables/${qr}`, params("menu", "read"));
  ok(menu, "menu");
  sleep(Math.random() * 2); // memilih menu

  const created = http.post(
    `${API}/public/tables/${qr}/orders`,
    JSON.stringify({ items: randomItems(o) }),
    params("qr-order", "write"),
  );
  if (!ok(created, "qr-order", 201)) return;
  ordersCreated.add(1);
  const orderId = json(created).data.id;

  http.get(`${API}/public/tables/${qr}/orders/${orderId}`, params("order-status", "read"));

  if (Math.random() < 0.6) {
    // Bayar online: mulai checkout → gateway (tiruan) mengirim webhook → cek status.
    const pay = http.post(`${API}/public/tables/${qr}/orders/${orderId}/pay`, null, params("online-pay", "write"));
    if (!ok(pay, "online-pay", 201)) return;
    sleep(1 + Math.random() * 2); // pelanggan membayar di aplikasi e-wallet
    const hook = http.post(
      `${API}/webhooks/fake`,
      JSON.stringify({ reference: `PAY-${json(pay).data.paymentId}` }),
      params("webhook", "write"),
    );
    ok(hook, "webhook");
    const status = http.get(`${API}/public/tables/${qr}/orders/${orderId}/payment`, params("payment-status", "read"));
    if (ok(status, "payment-status") && json(status).data.payment.status === "PAID") ordersPaid.add(1);
  } else {
    // Bayar tunai di kasir.
    sleep(1 + Math.random() * 2);
    const token = data.tokens[o.staff.cashier];
    const paid = http.post(
      `${API}/outlets/${o.outletId}/orders/${orderId}/payments`,
      JSON.stringify({ method: "CASH", cashReceived: 1000000 }),
      params("cash-payment", "write", token),
    );
    if (ok(paid, "cash-payment", 201)) ordersPaid.add(1);
  }

  // Pelanggan melihat status pesanan sekali lagi.
  http.get(`${API}/public/tables/${qr}/orders/${orderId}`, params("order-status", "read"));
}

// ---------------------------------------------------------------------------
// Kasir (POS)
// ---------------------------------------------------------------------------

export function cashier(data) {
  const o = pick(OUTLETS);
  const token = data.tokens[o.staff.cashier];

  const created = http.post(
    `${API}/outlets/${o.outletId}/orders`,
    JSON.stringify({ orderType: "TAKEAWAY", items: randomItems(o) }),
    params("pos-order", "write", token),
  );
  if (!ok(created, "pos-order", 201)) return;
  ordersCreated.add(1);
  const orderId = json(created).data.id;

  const paid = http.post(
    `${API}/outlets/${o.outletId}/orders/${orderId}/payments`,
    JSON.stringify({ method: "CASH", cashReceived: 1000000 }),
    params("cash-payment", "write", token),
  );
  if (ok(paid, "cash-payment", 201)) ordersPaid.add(1);

  if (Math.random() < 0.3) {
    ok(http.get(`${API}/outlets/${o.outletId}/orders?limit=20`, params("order-list", "read", token)), "order-list");
  }
}

// ---------------------------------------------------------------------------
// Dapur
// ---------------------------------------------------------------------------

export function kitchen(data) {
  // Tiap VU dapur memegang satu outlet.
  const o = OUTLETS[exec.vu.idInTest % OUTLETS.length];
  const token = data.tokens[o.staff.kitchen];

  const res = http.get(`${API}/outlets/${o.outletId}/kitchen/tickets`, params("kitchen-tickets", "read", token));
  if (ok(res, "kitchen-tickets")) {
    const tickets = (json(res) && json(res).data) || [];
    // Majukan beberapa tiket: PENDING → IN_PROGRESS → READY, lalu order selesai.
    for (const t of tickets.slice(0, 3)) {
      const next = t.status === "PENDING" ? "IN_PROGRESS" : t.status === "IN_PROGRESS" ? "READY" : null;
      if (next) {
        http.patch(
          `${API}/outlets/${o.outletId}/kitchen/tickets/${t.id}`,
          JSON.stringify({ status: next }),
          params("kitchen-update", "write", token, allow409),
        );
      } else if (t.status === "READY") {
        http.patch(
          `${API}/outlets/${o.outletId}/orders/${t.orderId}/status`,
          JSON.stringify({ status: "COMPLETED" }),
          params("order-complete", "write", token, allow409),
        );
      }
    }
  }
  sleep(2 + Math.random() * 2);
}

// ---------------------------------------------------------------------------
// Laporan
// ---------------------------------------------------------------------------

export function reports(data) {
  const o = pick(OUTLETS);
  const token = data.tokens[o.staff.manager];
  const range = `from=${daysAgo(30)}&to=${today()}`;
  const base = `${API}/outlets/${o.outletId}/reports`;

  const r = Math.random();
  if (r < 0.3) ok(http.get(`${base}/summary?${range}`, params("report-summary", "report", token)), "report-summary");
  else if (r < 0.5) ok(http.get(`${base}/daily?${range}`, params("report-daily", "report", token)), "report-daily");
  else if (r < 0.65) ok(http.get(`${base}/top-products?${range}`, params("report-top", "report", token)), "report-top");
  else if (r < 0.8) ok(http.get(`${base}/hourly?${range}`, params("report-hourly", "report", token)), "report-hourly");
  else if (r < 0.9) ok(http.get(`${base}/categories?${range}`, params("report-categories", "report", token)), "report-categories");
  else {
    const biz = fixtures.businesses.find((b) => b.businessId === o.businessId);
    ok(
      http.get(`${API}/businesses/${o.businessId}/reports/outlets?${range}`, params("report-outlets", "report", data.tokens[biz.ownerEmail])),
      "report-outlets",
    );
  }
}

// ---------------------------------------------------------------------------
// Hotspot: satu outlet, banyak order + bayar tunai bersamaan
// ---------------------------------------------------------------------------

export function hotspot(data) {
  const token = data.tokens[HOT.staff.cashier];
  const created = http.post(
    `${API}/outlets/${HOT.outletId}/orders`,
    JSON.stringify({ orderType: "TAKEAWAY", items: randomItems(HOT) }),
    params("hot-order", "write", token),
  );
  if (!ok(created, "hot-order", 201)) return;
  ordersCreated.add(1);
  const paid = http.post(
    `${API}/outlets/${HOT.outletId}/orders/${json(created).data.id}/payments`,
    JSON.stringify({ method: "CASH", cashReceived: 1000000 }),
    params("hot-payment", "write", token),
  );
  if (ok(paid, "hot-payment", 201)) ordersPaid.add(1);
}

// ---------------------------------------------------------------------------
// Login (ganti shift)
// ---------------------------------------------------------------------------

export function login() {
  const o = pick(OUTLETS);
  const res = http.post(
    `${API}/auth/login`,
    JSON.stringify({ email: pick([o.staff.cashier, o.staff.kitchen, o.staff.manager]), password: fixtures.password }),
    params("login", "auth"),
  );
  ok(res, "login");
}

// ---------------------------------------------------------------------------
// Realtime (Socket.IO lewat WebSocket mentah)
// ---------------------------------------------------------------------------

export function realtime(data) {
  // Satu iterasi per VU: 0..N-1 = layar dapur, N..2N-1 = layar kasir.
  const idx = exec.scenario.iterationInTest % (OUTLETS.length * 2);
  const o = OUTLETS[idx % OUTLETS.length];
  const isKitchen = idx < OUTLETS.length;
  const token = data.tokens[isKitchen ? o.staff.kitchen : o.staff.cashier];
  const room = isKitchen ? "kitchen:join" : "cashier:join";
  const url = `${BASE.replace(/^http/, "ws")}/socket.io/?EIO=4&transport=websocket`;
  const holdMs = SMOKE ? 45000 : BURST ? 3 * 60 * 1000 : 8 * 60 * 1000;

  const res = ws.connect(url, { tags: { name: "realtime" } }, (socket) => {
    socket.on("message", (msg) => {
      if (msg === "2") return socket.send("3"); // ping engine.io → pong
      if (msg.startsWith("0")) return socket.send(`40${JSON.stringify({ token })}`); // buka namespace "/"
      if (msg.startsWith("40")) return socket.send(`420${JSON.stringify([room, { outletId: o.outletId }])}`);
      if (msg.startsWith("430")) {
        const [ack] = JSON.parse(msg.slice(3));
        if (!ack || !ack.ok) realtimeJoinFailed.add(1);
        return;
      }
      if (msg.startsWith("44")) {
        realtimeJoinFailed.add(1); // connect_error
        return;
      }
      if (msg.startsWith("42")) realtimeEvents.add(1);
    });
    socket.setTimeout(() => socket.close(), holdMs);
  });
  check(res, { "realtime 101": (r) => r && r.status === 101 });
}

export function handleSummary(data) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return {
    [`loadtest/results/${PROFILE}-${stamp}.json`]: JSON.stringify(data, null, 2),
    stdout: textSummary(data),
  };
}

// Ringkasan ringkas: per endpoint p95/p99/max + jumlah request & gagal.
function textSummary(data) {
  const m = data.metrics;
  const lines = [];
  lines.push(`\n=== Qrave load test (${PROFILE}) ===`);
  const fmt = (v) => (v === undefined ? "-" : `${Math.round(v)}ms`);
  const rows = Object.keys(m)
    .filter((k) => k.startsWith("http_req_duration{name:"))
    .sort();
  lines.push("endpoint".padEnd(22) + "med".padStart(8) + "p95".padStart(8) + "p99".padStart(8) + "max".padStart(9) + "  status");
  for (const k of rows) {
    const name = k.slice("http_req_duration{name:".length, -1);
    const v = m[k].values;
    const failed = Object.entries(m[k].thresholds || {}).some(([, t]) => !t.ok);
    lines.push(
      name.padEnd(22) + fmt(v.med).padStart(8) + fmt(v["p(95)"]).padStart(8) + fmt(v["p(99)"]).padStart(8) + fmt(v.max).padStart(9) + (failed ? "  LAMBAT" : "  ok"),
    );
  }
  const reqs = m.http_reqs ? m.http_reqs.values : {};
  const failedRate = m.http_req_failed ? m.http_req_failed.values.rate : 0;
  lines.push("");
  lines.push(`request: ${reqs.count} (${(reqs.rate || 0).toFixed(1)}/detik), gagal: ${(failedRate * 100).toFixed(2)}%`);
  for (const name of ["orders_created", "orders_paid", "realtime_events", "realtime_join_failed"]) {
    if (m[name]) lines.push(`${name}: ${m[name].values.count}`);
  }
  const checks = m.checks ? m.checks.values : null;
  if (checks) lines.push(`checks lulus: ${(checks.rate * 100).toFixed(2)}%`);
  return lines.join("\n") + "\n";
}
