import { Router } from "express";
import * as controller from "./plan.controller";

export const router = Router();

// Publik (tanpa login): untuk halaman harga.
router.get("/", controller.ListPlans);
