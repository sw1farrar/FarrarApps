import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getStripe, isStripeConfigured } from "@/lib/stripe/server";
import { assertLivePayoutEnvironment } from "@/lib/stripe/payout-env";
import { fetchStripeBalanceSnapshot } from "@/lib/stripe/payout-balance";
import {
  validateFullAvailableBalance,
  validateLiveConfirmation,
} from "@/lib/stripe/payout-validation";
import {
  hasOpenAppPayout,
  insertPayoutTransfer,
} from "@/lib/stripe/payout-ledger";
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
    };

export async function createStripePayout(
  input: CreatePayoutInput
): Promise<CreatePayoutResult> {
  if (!isStripeConfigured()) {
    return { ok: false, status: 503, error: "Stripe is not configured." };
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

  const stripePayout = await stripe.payouts.create(
    { amount: amountCents, currency },
    { idempotencyKey: input.idempotencyKey }
  );

  const amountDollars = Math.round(amountCents) / 100;
  let transactionId: string;
  try {
    transactionId = await insertPayoutTransfer({
      supabase: input.supabase,
      amountDollars,
      stripeAccountId: stripeAccount.id,
      checkingAccountId: checkingId!,
      stripePayoutId: stripePayout.id,
      createdBy: input.ownerId,
    });
  } catch (err) {
    console.error("payout ledger insert failed after Stripe create", err);
    return {
      ok: false,
      status: 500,
      error:
        "Stripe payout was created but ledger update failed. Check Stripe Dashboard and books.",
    };
  }

  const { error: trackErr } = await input.supabase.from("stripe_payouts").insert({
    stripe_payout_id: stripePayout.id,
    amount: amountDollars,
    currency,
    status: "in_transit",
    transaction_id: transactionId,
    stripe_account_id: stripeAccount.id,
    checking_account_id: checkingId!,
    expected_available_cents: input.expectedAvailableCents,
    created_by: input.ownerId,
  });

  if (trackErr) {
    console.error("stripe_payouts insert failed", trackErr.message);
  }

  await logActivity({
    action: "stripe_payout_created",
    entity_type: "stripe_payout",
    entity_id: null,
    meta: {
      stripe_payout_id: stripePayout.id,
      amount: amountDollars,
      currency,
      live_mode: snapshot.liveMode,
      transaction_id: transactionId,
    },
  });

  return {
    ok: true,
    payoutId: stripePayout.id,
    amountCents,
    transactionId,
  };
}