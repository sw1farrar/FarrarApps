import Stripe from "stripe";

export type StripePayoutErrorClass = "definite_rejection" | "uncertain";

export function classifyStripePayoutError(err: unknown): StripePayoutErrorClass {
  if (!(err instanceof Error)) return "uncertain";

  const stripeErr = err as Stripe.errors.StripeError;

  if (stripeErr.type === "StripeConnectionError") return "uncertain";
  if (stripeErr.type === "StripeAPIError") {
    const status = stripeErr.statusCode;
    if (status === 429 || (status != null && status >= 500)) return "uncertain";
  }

  if (stripeErr.type === "StripeRateLimitError") return "uncertain";

  const code = (stripeErr as { code?: string }).code;
  if (code === "balance_insufficient") return "definite_rejection";
  if (code === "payouts_not_allowed") return "definite_rejection";

  if (stripeErr.type === "StripeInvalidRequestError") {
    const status = stripeErr.statusCode;
    if (status != null && status >= 400 && status < 500 && status !== 409) {
      return "definite_rejection";
    }
  }

  const msg = stripeErr.message?.toLowerCase() ?? "";
  if (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("econnreset") ||
    msg.includes("network")
  ) {
    return "uncertain";
  }

  if (stripeErr.type === "StripeAuthenticationError") return "definite_rejection";

  return "uncertain";
}