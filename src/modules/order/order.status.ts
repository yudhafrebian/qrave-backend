import type { OrderStatus } from "../../generated/prisma/enums";

// State machine status order. Satu-satunya sumber aturan transisi.
//
// PENDING_PAYMENT ─(bayar, P5)─► PLACED ─► IN_PREPARATION ─► READY ─► SERVED ─► COMPLETED
//        │                         │             │             └──(takeaway)──────► COMPLETED
//        └──────────► CANCELLED ◄──┴─────────────┘
const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING_PAYMENT: ["PLACED", "CANCELLED"],
  PLACED: ["IN_PREPARATION", "CANCELLED"],
  IN_PREPARATION: ["READY", "CANCELLED"],
  READY: ["SERVED", "COMPLETED"],
  SERVED: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
};

export const canTransition = (from: OrderStatus, to: OrderStatus) =>
  TRANSITIONS[from].includes(to);

// Status yang boleh di-set manual lewat PATCH .../status.
// PLACED di-set oleh pembayaran (P5), CANCELLED lewat endpoint cancel.
export const MANUAL_STATUSES = [
  "IN_PREPARATION",
  "READY",
  "SERVED",
  "COMPLETED",
] as const;

// Status yang masih boleh dibatalkan, dan yang butuh MANAGER ke atas.
export const CANCELLABLE: OrderStatus[] = [
  "PENDING_PAYMENT",
  "PLACED",
  "IN_PREPARATION",
];
export const CANCEL_NEEDS_MANAGER: OrderStatus[] = ["IN_PREPARATION"];
