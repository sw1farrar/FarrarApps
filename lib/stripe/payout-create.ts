import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { getStripe, isStripeConfigured } from "@/lib/stripe/server";
import { assertLivePayoutEnvironment } from "@/lib/stripe/payout-env";
import { fetchStripeBalanceSnapshot } from "@/lib/stripe/payout-balance";
import {
  validateFullAvailableBalance,
  validateLiveConfirmation,
} from "@/lib/stripe/payout-validation";
import { classifyStripePayoutError } from "@/lib/stripe/payout-errors";
import {
  abortPendingPayoutBooks,
  confirmPayoutBooks,
  emergencyLinkStripePayoutForWebhook,
  getPayoutTrackingAvailability,
  hasOpenAppPayout,
  markPayoutReconcilePending,
  writePendingPayoutBooks,
} from "@/lib/stripe/payout-ledger";
import { runPayoutFlow } from "@/lib/stripe/payout-flow";
import { logActivity } from "@/lib/data/activity";

export type CreatePayoutInput = {
  supabase: SupabaseClient;
  ownerId: string;
  expectedAvailableCents: number;
  liveConfirmation?: string;
  idempotencyKey: string;
  checkingAccountId?: string;
};

export type CreatePayoutResult =
  | {
      ok: true;
      payoutId: string;
      amountCents: number;
      transactionId: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
      code?: string;
      recovery?: {
        stripePayoutId?: string;
        transactionId?: string;
        pendingStripePayoutId?: string;
        booksNeedCleanup?: boolean;
        webhookLinkAttempted?: boolean;
      };
    };

export async function createStripePayout(
  input: CreatePayoutInput
): Promise<CreatePayoutResult> {
  if (!isStripeConfigured()) {
    return { ok: false, status: 503, error: "Stripe is not configured." };
  }

  const tracking = await getPayoutTrackingAvailability(input.supabase);
  if (!tracking.available) {
    return {
      ok: false,
      status: 503,
      code: "payout_tracking_unavailable",
      error:
        "Payouts are disabled until the stripe_payouts database migration is applied to this environment.",
    };
  }

  const envCheck = assertLivePayoutEnvironment(process.env.STRIPE_SECRET_KEY);
  if (!envCheck.ok) {
    return { ok: false, status: 403, error: envCheck.error };
  }

  if (await hasOpenAppPayout(input.supabase)) {
    return {
      ok: false,
      status: 409,
      error: "Another payout is already in transit.",
    };
  }

  const snapshot = await fetchStripeBalanceSnapshot();
  if (!snapshot.configured) {
    return { ok: false, status: 503, error: "Stripe is not configured." };
  }

  if (snapshot.openPayouts.length > 0) {
    return {
      ok: false,
      status: 409,
      error: "Stripe already has a payout in transit.",
    };
  }

  const balanceCheck = validateFullAvailableBalance(
    snapshot.availableCents,
    input.expectedAvailableCents
  );
  if (!balanceCheck.ok) {
    return {
      ok: false,
      status: balanceCheck.status,
      error: balanceCheck.error!,
    };
  }

  const liveCheck = validateLiveConfirmation(
    snapshot.liveMode,
    input.liveConfirmation,
    snapshot.availableCents
  );
  if (!liveCheck.ok) {
    return { ok: false, status: 400, error: liveCheck.error! };
  }

  const { data: stripeAccount } = await input.supabase
    .from("accounts")
    .select("id, name, type, is_active")
    .eq("type", "stripe")
    .eq("is_active", true)
    .order("name")
    .limit(1)
    .maybeSingle();

  if (!stripeAccount) {
    return {
      ok: false,
      status: 400,
      error: "Add an active Stripe clearing account in Finance → Accounts first.",
    };
  }

  let checkingId = input.checkingAccountId;
  if (checkingId) {
    const { data: checking } = await input.supabase
      .from("accounts")
      .select("id, type, is_active")
      .eq("id", checkingId)
      .maybeSingle();
    if (!checking || checking.type !== "checking" || !checking.is_active) {
      return {
        ok: false,
        status: 400,
        error: "Choose an active checking account for the payout destination.",
      };
    }
  } else {
    const { data: checking } = await input.supabase
      .from("accounts")
      .select("id")
      .eq("type", "checking")
      .eq("is_active", true)
      .order("name")
      .limit(1)
      .maybeSingle();
    if (!checking) {
      return {
        ok: false,
        status: 400,
        error: "Add an active checking account before paying out.",
      };
    }
    checkingId = checking.id;
  }

  const stripe = getStripe();
  const amountCents = snapshot.availableCents;
  const currency = snapshot.currency;
  const amountDollars = Math.round(amountCents) / 100;

  const payoutParams = { amount: amountCents, currency };

  const flow = await runPayoutFlow({
    writePendingBooks: () =>
      writePendingPayoutBooks({
        supabase: input.supabase,
        idempotencyKey: input.idempotencyKey,
        amountDollars,
        currency,
        stripeAccountId: stripeAccount.id,
        checkingAccountId: checkingId!,
        expectedAvailableCents: input.expectedAvailableCents,
        createdBy: input.ownerId,
      }),
    callStripePayout: () =>
      stripe.payouts.create(payoutParams, {
        idempotencyKey: input.idempotencyKey,
      }),
    classifyStripeError: classifyStripePayoutError,
    recoverStripePayout: () =>
      recoverStripePayoutByIdempotency(stripe, payoutParams, input.idempotencyKey),
    confirmBooks: (confirm) =>
      confirmPayoutBooks(input.supabase, confirm),
    abortPendingBooks: (pending) =>
      abortPendingPayoutBooks(input.supabase, pending),
    markReconcilePending: (pending) =>
      markPayoutReconcilePending(input.supabase, pending),
    emergencyLinkForWebhook: (link) =>
      emergencyLinkStripePayoutForWebhook(input.supabase, link),
  });

  if (!flow.ok) {
    return mapFlowFailure(flow);
  }

  await logActivity({
    action: "stripe_payout_created",
    entity_type: "stripe_payout",
    entity_id: null,
    meta: {
      stripe_payout_id: flow.stripePayoutId,
      amount: amountDollars,
      currency,
      live_mode: snapshot.liveMode,
      transaction_id: flow.transactionId,
    },
  });

  return {
    ok: true,
    payoutId: flow.stripePayoutId,
    amountCents,
    transactionId: flow.transactionId,
  };
}

async function recoverStripePayoutByIdempotency(
  stripe: Stripe,
  payoutParams: { amount: number; currency: string },
  idempotencyKey: string
): Promise<{ id: string } | null> {
  try {
    return await stripe.payouts.create(payoutParams, { idempotencyKey });
  } catch (err) {
    if (classifyStripePayoutError(err) === "definite_rejection") return null;
    throw err;
  }
}

function mapFlowFailure(
  flow: Extract<Awaited<ReturnType<typeof runPayoutFlow>>, { ok: false }>
): CreatePayoutResult {
  const recovery = {
    stripePayoutId: flow.stripePayoutId,
    transactionId: flow.transactionId,
    pendingStripePayoutId: flow.pendingStripePayoutId,
    booksNeedCleanup:
      flow.stage === "stripe_abort_failed" || flow.stage === "stripe_uncertain",
    webhookLinkAttempted: flow.webhookLinkAttempted,
  };

  const status =
    flow.stage === "tracking"
      ? 500
      : flow.stage === "stripe"
        ? 502
        : flow.stage === "stripe_uncertain"
          ? 503
          : flow.stage === "stripe_abort_failed"
            ? 500
            : 500;

  const code =
    flow.stage === "confirm"
      ? "payout_confirm_failed"
      : flow.stage === "tracking"
        ? "payout_books_failed"
        : flow.stage === "stripe_uncertain"
          ? "stripe_outcome_unknown"
          : flow.stage === "stripe_abort_failed"
            ? "payout_abort_failed"
            : "stripe_payout_failed";

  return {
    ok: false,
    status,
    code,
    error: flow.error,
    recovery,
  };
}