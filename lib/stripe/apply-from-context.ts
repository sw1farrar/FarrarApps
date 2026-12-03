import "server-only";
import type Stripe from "stripe";
import { applyStripeInvoicePayment } from "@/lib/stripe/apply-payment";
import {
  buildCheckoutPaymentContext,
  type CheckoutPaymentContext,
} from "@/lib/stripe/checkout-payment-context";

export function applyInputFromCheckoutContext(
  ctx: CheckoutPaymentContext,
  raw?: unknown
) {
  return {
    invoiceId: ctx.invoiceId,
    customerId: ctx.customerId,
    chargeAmount: ctx.chargeAmount,
    amount: ctx.invoiceAmount,
    currency: ctx.currency,
    checkoutSessionId: ctx.checkoutSessionId,
    paymentIntentId: ctx.paymentIntentId,
    raw,
    customerFeeAmount: ctx.customerFeeAmount,
    stripeFeeAmount: ctx.stripeFeeAmount,
    ledgerNetAmount: ctx.ledgerNetAmount,
    deferLedger: !ctx.settlementReady,
  };
}

export type StripeCheckoutApplyResult =
  | {
      ok: true;
      transactionId?: string;
      firstApply?: boolean;
      /** Invoice paid but Stripe clearing income not booked yet (no balance txn). */
      ledgerPending?: boolean;
    }
  | { ok: false; error: string };

export async function applyStripeCheckoutSession(
  session: Stripe.Checkout.Session
): Promise<StripeCheckoutApplyResult> {
  const ctx = await buildCheckoutPaymentContext(session);
  if ("error" in ctx) {
    return { ok: false, error: ctx.error };
  }

  const result = await applyStripeInvoicePayment(
    applyInputFromCheckoutContext(ctx, session)
  );
  if (!result.ok) return result;

  const ledgerPending =
    result.ledgerPending !== undefined
      ? result.ledgerPending
      : result.transactionId == null;
  return { ...result, ledgerPending };
}