/**
 * Payout books ↔ Stripe ordering (unit-tested).
 */

import type { StripePayoutErrorClass } from "@/lib/stripe/payout-errors";

export type PendingPayoutBooks = {
  pendingStripePayoutId: string;
  transactionId: string;
};

export type ConfirmPayoutBooksInput = {
  pendingStripePayoutId: string;
  transactionId: string;
  stripePayoutId: string;
};

export type AbortPendingResult =
  | { ok: true }
  | {
      ok: false;
      booksNeedCleanup: true;
      message: string;
    };

export type PayoutFlowOutcome =
  | { ok: true; stripePayoutId: string; transactionId: string }
  | {
      ok: false;
      stage:
        | "tracking"
        | "stripe"
        | "stripe_uncertain"
        | "stripe_abort_failed"
        | "confirm";
      error: string;
      stripePayoutId?: string;
      transactionId?: string;
      pendingStripePayoutId?: string;
      webhookLinkAttempted?: boolean;
    };

export async function runPayoutFlow(deps: {
  writePendingBooks: () => Promise<PendingPayoutBooks>;
  callStripePayout: () => Promise<{ id: string }>;
  classifyStripeError: (err: unknown) => StripePayoutErrorClass;
  recoverStripePayout?: () => Promise<{ id: string } | null>;
  confirmBooks: (input: ConfirmPayoutBooksInput) => Promise<void>;
  abortPendingBooks: (
    pending: PendingPayoutBooks
  ) => Promise<AbortPendingResult>;
  markReconcilePending: (pending: PendingPayoutBooks) => Promise<void>;
  emergencyLinkForWebhook: (
    input: ConfirmPayoutBooksInput
  ) => Promise<{ linked: boolean }>;
}): Promise<PayoutFlowOutcome> {
  let pending: PendingPayoutBooks;
  try {
    pending = await deps.writePendingBooks();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Could not save payout to the books.";
    return { ok: false, stage: "tracking", error: message };
  }

  let stripePayout: { id: string } | null = null;

  try {
    stripePayout = await deps.callStripePayout();
  } catch (err) {
    const stripeFailure = await handleStripeCallFailure(err, pending, deps);
    if (stripeFailure.kind === "return") return stripeFailure.outcome;
    stripePayout = stripeFailure.payout;
  }

  if (!stripePayout) {
    return {
      ok: false,
      stage: "stripe",
      error: "Stripe payout did not return an id.",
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
    let webhookLinkAttempted = false;
    try {
      const link = await deps.emergencyLinkForWebhook({
        pendingStripePayoutId: pending.pendingStripePayoutId,
        transactionId: pending.transactionId,
        stripePayoutId: stripePayout.id,
      });
      webhookLinkAttempted = link.linked;
    } catch (linkErr) {
      console.error("emergencyLinkForWebhook failed", linkErr);
    }

    const message =
      err instanceof Error
        ? err.message
        : "Stripe payout succeeded but books could not be confirmed.";
    const suffix = webhookLinkAttempted
      ? " Partial link saved — webhooks may still settle this payout."
      : " Webhook auto-settle may fail until books are repaired.";
    return {
      ok: false,
      stage: "confirm",
      error: message + suffix,
      stripePayoutId: stripePayout.id,
      transactionId: pending.transactionId,
      pendingStripePayoutId: pending.pendingStripePayoutId,
      webhookLinkAttempted,
    };
  }

  return {
    ok: true,
    stripePayoutId: stripePayout.id,
    transactionId: pending.transactionId,
  };
}

async function handleStripeCallFailure(
  err: unknown,
  pending: PendingPayoutBooks,
  deps: {
    classifyStripeError: (err: unknown) => StripePayoutErrorClass;
    recoverStripePayout?: () => Promise<{ id: string } | null>;
    abortPendingBooks: (
      pending: PendingPayoutBooks
    ) => Promise<AbortPendingResult>;
    markReconcilePending: (pending: PendingPayoutBooks) => Promise<void>;
  }
): Promise<
  | { kind: "return"; outcome: PayoutFlowOutcome }
  | { kind: "continue"; payout: { id: string } }
> {
  const classification = deps.classifyStripeError(err);

  if (classification === "uncertain") {
    if (deps.recoverStripePayout) {
      try {
        const recovered = await deps.recoverStripePayout();
        if (recovered) return { kind: "continue", payout: recovered };
        const abortAfterRecover = await deps.abortPendingBooks(pending);
        if (!abortAfterRecover.ok) {
          return {
            kind: "return",
            outcome: {
              ok: false,
              stage: "stripe_abort_failed",
              error: `${abortAfterRecover.message} (After an unclear Stripe response, recovery found no payout.)`,
              transactionId: pending.transactionId,
              pendingStripePayoutId: pending.pendingStripePayoutId,
            },
          };
        }
        const message =
          err instanceof Error ? err.message : "Stripe payout failed.";
        return {
          kind: "return",
          outcome: {
            ok: false,
            stage: "stripe",
            error: message,
            transactionId: pending.transactionId,
            pendingStripePayoutId: pending.pendingStripePayoutId,
          },
        };
      } catch (recoverErr) {
        console.error("recoverStripePayout failed", recoverErr);
        try {
          await deps.markReconcilePending(pending);
        } catch (markErr) {
          console.error("markReconcilePending failed", markErr);
        }
        return {
          kind: "return",
          outcome: {
            ok: false,
            stage: "stripe_uncertain",
            error:
              "Stripe did not respond clearly. Pending books were kept on purpose — do not pay out again until this is reconciled.",
            transactionId: pending.transactionId,
            pendingStripePayoutId: pending.pendingStripePayoutId,
          },
        };
      }
    }

    try {
      await deps.markReconcilePending(pending);
    } catch (markErr) {
      console.error("markReconcilePending failed", markErr);
    }
    return {
      kind: "return",
      outcome: {
        ok: false,
        stage: "stripe_uncertain",
        error:
          "Stripe did not respond clearly. Pending books were kept on purpose — do not pay out again until this is reconciled.",
        transactionId: pending.transactionId,
        pendingStripePayoutId: pending.pendingStripePayoutId,
      },
    };
  }

  const abort = await deps.abortPendingBooks(pending);
  if (!abort.ok) {
    return {
      kind: "return",
      outcome: {
        ok: false,
        stage: "stripe_abort_failed",
        error: abort.message,
        transactionId: pending.transactionId,
        pendingStripePayoutId: pending.pendingStripePayoutId,
      },
    };
  }

  const message =
    err instanceof Error ? err.message : "Stripe rejected the payout.";
  return {
    kind: "return",
    outcome: {
      ok: false,
      stage: "stripe",
      error: message,
      transactionId: pending.transactionId,
      pendingStripePayoutId: pending.pendingStripePayoutId,
    },
  };
}