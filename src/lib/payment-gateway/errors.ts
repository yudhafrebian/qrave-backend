import { HttpError } from "../errors";
import { logger } from "../logger";

export const gatewayUnavailable = () =>
  new HttpError(
    503,
    "payment_gateway_unavailable",
    undefined,
    "Online payment is not configured",
  );

export const gatewayError = (gateway: string, detail: unknown) => {
  logger.error({ gateway, detail }, "payment gateway: request gagal");
  return new HttpError(
    502,
    "payment_gateway_error",
    undefined,
    "Payment gateway error, please try again",
  );
};
