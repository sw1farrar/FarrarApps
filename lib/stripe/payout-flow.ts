/**
 * Payout books ↔ Stripe ordering (unit-tested).
 * Books are written first; Stripe is called only after tracking is saved.
 */

export type PendingPayoutBooks = {
  pendingStripePayoutId: string;
  transactionId: string;
};

export type ConfirmPayoutBooksInput = {
  pendingStripePayoutId: string;
  transactionId: string;
  stripePayoutId: string;
};

export type PayoutFlowOutcome =
  | { ok: true; stripePayoutId: string; transactionId: string }
  | {
      ok: false;
      stage: "tracking" | "stripe" | "confirm";
      error: string;
      stripePayoutId?: string;
      transactionId?: string;
      pendingStripePayoutId?: string;
    };

export async function runPayoutFlow(deps: {
  writePendingBooks: () => Promise<PendingPayoutBooks>;
  callStripePayout: () => Promise<{ id: string }>;
  confirmBooks: (input: ConfirmPayoutBooksInput) => Promise<void>;
  abortPendingBooks: (pending: PendingPayoutBooks) => Promise<void>;
}): Promise<PayoutFlowOutcome> {
  let pending: PendingPayoutBooks;
  try {
    pending = await deps.writePendingBooks();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Could not save payout to the books.";
    return { ok: false, stage: "tracking", error: message };
  }

  let stripePayout: { id: string };
  try {
    stripePayout = await deps.callStripePayout();
  } catch (err) {
    try {
      await deps.abortPendingBooks(pending);
    } catch (abortErr) {
      console.error("payout abort after Stripe failure", abortErr);
    }
    const message =
      err instanceof Error ? err.message : "Stripe rejected the payout.";
    return {
      ok: false,
      stage: "stripe",
      error: message,
      transactionId: pending.transactionId,
      pendingStripePayoutId: pending.pendingStripePayoutId,
    };
  }

  try {
    await deps.confirmBooks({
      pendingStripePayoutId: pending.pendingStripePayoutId,
      transactionId: pending.transactionId,
      stripePayoutId: stripePayout.id,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : "Stripe payout succeeded but books could not be confirmed.";
    return {
      ok: false,
      stage: "confirm",
      error: message,
      stripePayoutId: stripePayout.id,
      transactionId: pending.transactionId,
      pendingStripePayoutId: pending.pendingStripePayoutId,
    };
  }

  return {
    ok: true,
    stripePayoutId: stripePayout.id,
    transactionId: pending.transactionId,
  };
}