/**
 * Pure helpers for at-most-once Stripe clearing income booking.
 */

export function shouldBookClearingIncome(lockedTransactionId: string | null | undefined) {
  return !lockedTransactionId;
}

/**
 * Supabase upsert must not write transaction_id when it is still unknown.
 * A null write would clear a concurrent claim on stripe_invoice_payments.
 */
export function stripePaymentUpsertFields(row: {
  invoiceId: string;
  customerId: string;
  checkoutSessionId: string | null;
  paymentIntentId: string | null;
  invoiceAmount: number;
  chargeAmount: number;
  stripeFeeAmount: number;
  currency: string;
  transactionId: string | null;
  raw?: unknown;
  updatedAt: string;
}): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    invoice_id: row.invoiceId,
    customer_id: row.customerId,
    checkout_session_id: row.checkoutSessionId,
    payment_intent_id: row.paymentIntentId,
    amount: row.invoiceAmount,
    charge_amount: row.chargeAmount,
    fee_amount: row.stripeFeeAmount,
    currency: row.currency,
    status: "succeeded",
    raw: row.raw ?? null,
    updated_at: row.updatedAt,
  };
  if (row.transactionId) {
    fields.transaction_id = row.transactionId;
  }
  return fields;
}

/**
 * Result of UPDATE ... WHERE transaction_id IS NULL (no database function).
 * One row matched means this insert won. Zero rows means keep the existing link.
 */
export function interpretConditionalTransactionClaim(input: {
  updateError: boolean;
  matchedRow: boolean;
  insertedTransactionId: string;
  reloadedTransactionId: string | null | undefined;
}):
  | { ok: true; transactionId: string; discardInserted: boolean }
  | { ok: false; error: string } {
  if (input.updateError) {
    return { ok: false, error: "Clearing income claim update failed" };
  }
  if (input.matchedRow) {
    return {
      ok: true,
      transactionId: input.insertedTransactionId,
      discardInserted: false,
    };
  }
  if (input.reloadedTransactionId) {
    return {
      ok: true,
      transactionId: input.reloadedTransactionId,
      discardInserted: true,
    };
  }
  return {
    ok: false,
    error: "Clearing income claim race without winner transaction",
  };
}

export function resolveIncomeClaimOutcome(input: {
  insertedTransactionId: string;
  claimWon: boolean;
  peerTransactionId: string | null | undefined;
}): { transactionId: string; discardInserted: boolean } {
  if (input.claimWon) {
    return {
      transactionId: input.insertedTransactionId,
      discardInserted: false,
    };
  }
  if (input.peerTransactionId) {
    return {
      transactionId: input.peerTransactionId,
      discardInserted: true,
    };
  }
  return {
    transactionId: input.insertedTransactionId,
    discardInserted: false,
  };
}

export type ClearingSimState = {
  paymentTransactionId: string | null;
  incomeIds: string[];
};

/**
 * Models two applies after the fix: re-read payment row before insert; claim is conditional.
 */
export function simulateConcurrentClearingApplies(
  firstStaleRead: string | null,
  secondStaleRead: string | null
): ClearingSimState {
  const state: ClearingSimState = {
    paymentTransactionId: null,
    incomeIds: [],
  };

  const runApply = (staleRead: string | null, label: string) => {
    const lockedTxId = state.paymentTransactionId ?? staleRead;
    if (!shouldBookClearingIncome(lockedTxId)) {
      return lockedTxId;
    }

    const insertedId = `income_${label}`;
    state.incomeIds.push(insertedId);

    const claimWon = state.paymentTransactionId == null;
    const outcome = resolveIncomeClaimOutcome({
      insertedTransactionId: insertedId,
      claimWon,
      peerTransactionId: state.paymentTransactionId,
    });

    if (outcome.discardInserted) {
      state.incomeIds = state.incomeIds.filter((id) => id !== insertedId);
    }
    state.paymentTransactionId = outcome.transactionId;
    return outcome.transactionId;
  };

  runApply(firstStaleRead, "webhook");
  runApply(secondStaleRead, "success_page");
  return state;
}