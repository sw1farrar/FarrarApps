import "server-only";
import type Stripe from "stripe";
import type { BalanceTransactionSnapshot } from "@/lib/stripe/settlement";

function snapshotFromBalanceTransaction(
  bt: Stripe.BalanceTransaction
): BalanceTransactionSnapshot {
  return {
    amountCents: bt.amount,
    feeCents: bt.fee,
    netCents: bt.net,
  };
}

async function balanceTransactionFromCharge(
  stripe: Stripe,
  charge: Stripe.Charge
): Promise<BalanceTransactionSnapshot | null> {
  let bt = charge.balance_transaction;
  if (!bt) return null;
  if (typeof bt === "string") {
    try {
      bt = await stripe.balanceTransactions.retrieve(bt);
    } catch {
      return null;
    }
  }
  if (typeof bt === "string") return null;
  return snapshotFromBalanceTransaction(bt);
}

/**
 * Load Stripe's balance transaction for a Checkout payment (via PaymentIntent → latest charge).
 */
export async function fetchBalanceTransactionForPaymentIntent(
  stripe: Stripe,
  paymentIntentId: string
): Promise<BalanceTransactionSnapshot | null> {
  if (!paymentIntentId) return null;
  try {
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
      expand: ["latest_charge.balance_transaction"],
    });
    const charge = pi.latest_charge;
    if (!charge || typeof charge === "string") return null;
    return balanceTransactionFromCharge(stripe, charge);
  } catch (e) {
    console.error(
      "fetchBalanceTransactionForPaymentIntent",
      e instanceof Error ? e.message : e
    );
    return null;
  }
}