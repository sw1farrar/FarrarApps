import "server-only";
import type Stripe from "stripe";
import { fetchBalanceTransactionForPaymentIntent } from "@/lib/stripe/fetch-balance-settlement";
import {
  resolveStripePaymentAmounts,
  type BalanceTransactionSnapshot,
} from "@/lib/stripe/settlement";
import { getStripe } from "@/lib/stripe/server";

export type CheckoutPaymentContext = {
  invoiceId: string;
  customerId: string;
  currency: string;
  checkoutSessionId: string;
  paymentIntentId: string | null;
  invoiceAmount: number;
  chargeAmount: number;
  estimatedFeeAmount: number;
  /** Set when Stripe balance transaction is available */
  balanceTransaction: BalanceTransactionSnapshot | null;
  settlementReady: boolean;
  ledgerNetAmount?: number;
  stripeFeeAmount?: number;
  customerFeeAmount: number;
};

function sessionChargeDollars(session: Stripe.Checkout.Session) {
  return (
    (session.amount_total ?? 0) / 100 ||
    Number(session.amount_subtotal ?? 0) / 100
  );
}

function sessionPrincipalAndFee(session: Stripe.Checkout.Session) {
  const chargeAmount = sessionChargeDollars(session);
  const metaInvoice = Number(session.metadata?.invoice_amount);
  const metaFee = Number(session.metadata?.fee_amount);
  let feeAmount = Number.isFinite(metaFee) ? metaFee : NaN;
  if (!Number.isFinite(feeAmount) || feeAmount <= 0) {
    if (Number.isFinite(metaInvoice) && chargeAmount > metaInvoice) {
      feeAmount = Math.max(0, chargeAmount - metaInvoice);
    } else {
      feeAmount = Number.isFinite(metaFee) ? metaFee : 0;
    }
  }
  const principal = Number.isFinite(metaInvoice)
    ? metaInvoice
    : chargeAmount - (Number.isFinite(feeAmount) ? feeAmount : 0);
  return { chargeAmount, principal, estimatedFee: feeAmount };
}

export async function buildCheckoutPaymentContext(
  session: Stripe.Checkout.Session,
  options?: {
    stripe?: ReturnType<typeof getStripe>;
    balanceTransaction?: BalanceTransactionSnapshot | null;
  }
): Promise<CheckoutPaymentContext | { error: string }> {
  const invoiceId = session.metadata?.invoice_id;
  const customerId = session.metadata?.customer_id;
  if (!invoiceId || !customerId) {
    return { error: "Missing invoice_id or customer_id in session metadata" };
  }

  const { chargeAmount, principal, estimatedFee } =
    sessionPrincipalAndFee(session);

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : session.payment_intent?.id ?? null;

  const stripe = options?.stripe ?? getStripe();
  const balanceTransaction =
    options?.balanceTransaction !== undefined
      ? options.balanceTransaction
      : paymentIntentId
        ? await fetchBalanceTransactionForPaymentIntent(stripe, paymentIntentId)
        : null;

  const resolved = resolveStripePaymentAmounts({
    invoiceAmount: principal,
    chargeAmount,
    estimatedFeeAmount: estimatedFee,
    balanceTransaction,
  });

  const customerFeeAmount =
    resolved.amounts?.customerFeeAmount ??
    Math.max(0, Math.round((chargeAmount - principal) * 100) / 100);

  return {
    invoiceId,
    customerId,
    currency: session.currency || "usd",
    checkoutSessionId: session.id,
    paymentIntentId,
    invoiceAmount: principal,
    chargeAmount,
    estimatedFeeAmount: estimatedFee,
    balanceTransaction,
    settlementReady: resolved.ready,
    ledgerNetAmount: resolved.amounts?.ledgerNetAmount,
    stripeFeeAmount: resolved.amounts?.stripeFeeAmount,
    customerFeeAmount,
  };
}