import { Router } from "express";
import { requireAuth } from "../../middlewares/requireAuth";
import { loadOutletContext, requireOutletRole } from "../../middlewares/tenant";
import { validateBody } from "../../middlewares/validate";
import * as controller from "./receipt.controller";
import { receiptSettingSchema } from "./receipt.schema";

// Di-mount di /outlets → /outlets/:outletId/...
export const outletReceiptRouter = Router();

const o = [requireAuth, loadOutletContext];

// Pengaturan struk: semua staf boleh melihat (kasir butuh lebar kertas), MANAGER mengubah.
outletReceiptRouter.get("/:outletId/receipt-setting", ...o, controller.GetReceiptSetting);
outletReceiptRouter.put(
  "/:outletId/receipt-setting",
  ...o,
  requireOutletRole("MANAGER"),
  validateBody(receiptSettingSchema),
  controller.ReplaceReceiptSetting,
);

// Pratinjau isi form pengaturan dengan order contoh; tidak menyimpan apa pun.
outletReceiptRouter.post(
  "/:outletId/receipt-setting/preview",
  ...o,
  requireOutletRole("MANAGER"),
  validateBody(receiptSettingSchema),
  controller.PreviewReceipt,
);

// Cetak struk / tagihan: kasir ke atas. POST karena mencatat hitungan cetak (salinan).
outletReceiptRouter.post(
  "/:outletId/orders/:orderId/receipt",
  ...o,
  requireOutletRole("MANAGER", "CASHIER"),
  controller.PrintReceipt,
);

// Slip dapur (tanpa harga): semua staf outlet.
outletReceiptRouter.get(
  "/:outletId/orders/:orderId/kitchen-slip",
  ...o,
  controller.GetKitchenSlip,
);
