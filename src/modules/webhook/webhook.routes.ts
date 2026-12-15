import { Router } from "express";
import * as controller from "./webhook.controller";

// Publik, tanpa login & tanpa CSRF: keamanan dari signature + cek ulang status ke API gateway.
// Satu URL per gateway, didaftarkan di dashboard masing-masing.
// Midtrans: Dashboard → Settings → Payment → Notification URL.
export const webhookRouter = Router();

webhookRouter.post("/midtrans", controller.Notification("midtrans"));
webhookRouter.post("/doku", controller.Notification("doku"));
// Piti: Dashboard → Developer → Webhook, event payment.* dan refund.*.
webhookRouter.post("/piti", controller.Notification("piti"));
// Gateway tiruan untuk load test. Tanpa LOAD_TEST=true → 503.
webhookRouter.post("/fake", controller.Notification("fake"));
