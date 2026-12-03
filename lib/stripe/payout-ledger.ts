import "server-only";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { businessCalendarDate } from "@/lib/format";
import { calculateAccountBalance } from "@/lib/data/account-balances";
import {
  isStripePayoutsTableMissing,
  pendingStripePayoutId,
  type PayoutTrackingAvailability,
} from "@/lib/stripe/payout-table";
import type { StripePayoutStatus } from "@/lib/types/database";

const OPEN_PAYOUT_STATUSES: StripePayoutStatus[] = [
  "in_transit",
  "pending_stripe",
];

export async function getPayoutTrackingAvailability(
  supabase: SupabaseClient
): Promise<PayoutTrackingAvailability> {
  const { error } = await supabase
    .from("stripe_payouts")
    .select("id", { count: "exact", head: true })
    .limit(1);
  if (isStripePayoutsTableMissing(error)) {
    return { available: false, reason: "table_missing" };
  }
  if (error) {
    console.error("stripe_payouts probe", error.message);
    return { available: false, reason: "table_missing" };
  }
  return { available: true };
}

export async function getStripeLedgerBalanceCents(
  supabase: SupabaseClient,
  stripeAccountId: string
): Promise<number> {
  const [{ data: account }, { data: rows }] = await Promise.all([
    supabase
      .from("accounts")
      .select("id, type, opening_balance")
      .eq("id", stripeAccountId)
      .maybeSingle(),
    supabase
      .from("transactions")
      .select("account_id, transfer_account_id, type, amount"),
  ]);
  if (!account || account.type !== "stripe") return 0;
  const dollars = calculateAccountBalance(account, rows ?? []);
  return Math.round(dollars * 100);
}

export async function hasOpenAppPayout(
  supabase: SupabaseClient
): Promise<boolean> {
  const tracking = await getPayoutTrackingAvailability(supabase);
  if (!tracking.available) return false;

  const { count, error } = await supabase
    .from("stripe_payouts")
    .select("id", { count: "exact", head: true })
    .in("status", OPEN_PAYOUT_STATUSES);
  if (error) {
    if (isStripePayoutsTableMissing(error)) return false;
    throw new Error(error.message);
  }
  return (count ?? 0) > 0;
}

export async function settlePayoutInLedger(
  supabase: SupabaseClient,
  stripePayoutId: string
) {
  const { data: row, error } = await supabase
    .from("stripe_payouts")
    .select("id, status, transaction_id")
    .eq("stripe_payout_id", stripePayoutId)
    .maybeSingle();
  if (error) {
    if (isStripePayoutsTableMissing(error)) {
      return { ok: false as const, reason: "table_missing" as const };
    }
    throw new Error(error.message);
  }
  if (!row) return { ok: false as const, reason: "not_tracked" as const };
  if (row.status === "paid") return { ok: true as const, duplicate: true };
  if (row.status !== "in_transit") {
    return { ok: false as const, reason: "wrong_status" as const };
  }

  const now = new Date().toISOString();
  const { error: txErr } = await supabase
    .from("transactions")
    .update({ reconciled_at: now })
    .eq("id", row.transaction_id);
  if (txErr) throw new Error(txErr.message);

  const { error: payoutErr } = await supabase
    .from("stripe_payouts")
    .update({ status: "paid", settled_at: now })
    .eq("id", row.id);
  if (payoutErr) throw new Error(payoutErr.message);

  return { ok: true as const, duplicate: false };
}

export async function reversePayoutInLedger(
  supabase: SupabaseClient,
  stripePayoutId: string,
  finalStatus: "failed" | "canceled"
) {
  const { data: row, error } = await supabase
    .from("stripe_payouts")
    .select(
      "id, status, transaction_id, amount, stripe_account_id, checking_account_id"
    )
    .eq("stripe_payout_id", stripePayoutId)
    .maybeSingle();
  if (error) {
    if (isStripePayoutsTableMissing(error)) {
      return { ok: false as const, reason: "table_missing" as const };
    }
    throw new Error(error.message);
  }
  if (!row) return { ok: false as const, reason: "not_tracked" as const };
  if (row.status === "paid")
    return { ok: false as const, reason: "already_paid" as const };
  if (row.status === "failed" || row.status === "canceled") {
    return { ok: true as const, duplicate: true };
  }

  const { error: delErr } = await supabase
    .from("transactions")
    .delete()
    .eq("id", row.transaction_id);
  if (delErr) throw new Error(delErr.message);

  const { error: payoutErr } = await supabase
    .from("stripe_payouts")
    .update({ status: finalStatus, settled_at: new Date().toISOString() })
    .eq("id", row.id);
  if (payoutErr) throw new Error(payoutErr.message);

  return { ok: true as const, duplicate: false };
}

export async function insertPayoutTransfer(params: {
  supabase: SupabaseClient;
  amountDollars: number;
  stripeAccountId: string;
  checkingAccountId: string;
  reference: string;
  createdBy: string | null;
  description?: string;
}) {
  const { data, error } = await params.supabase
    .from("transactions")
    .insert({
      type: "transfer",
      amount: params.amountDollars,
      date: businessCalendarDate(),
      description:
        params.description ?? "Stripe payout to bank (in transit)",
      reference: params.reference,
      account_id: params.stripeAccountId,
      transfer_account_id: params.checkingAccountId,
      created_by: params.createdBy,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

export async function deletePayoutTransfer(
  supabase: SupabaseClient,
  transactionId: string
) {
  const { error } = await supabase
    .from("transactions")
    .delete()
    .eq("id", transactionId);
  if (error) throw new Error(error.message);
}

export async function writePendingPayoutBooks(params: {
  supabase: SupabaseClient;
  idempotencyKey: string;
  amountDollars: number;
  currency: string;
  stripeAccountId: string;
  checkingAccountId: string;
  expectedAvailableCents: number;
  createdBy: string;
}): Promise<{ pendingStripePayoutId: string; transactionId: string }> {
  const pendingId = pendingStripePayoutId(params.idempotencyKey);

  const transactionId = await insertPayoutTransfer({
    supabase: params.supabase,
    amountDollars: params.amountDollars,
    stripeAccountId: params.stripeAccountId,
    checkingAccountId: params.checkingAccountId,
    reference: pendingId,
    createdBy: params.createdBy,
    description: "Stripe payout to bank (pending)",
  });

  const { error: trackErr } = await params.supabase
    .from("stripe_payouts")
    .insert({
      stripe_payout_id: pendingId,
      amount: params.amountDollars,
      currency: params.currency,
      status: "pending_stripe",
      transaction_id: transactionId,
      stripe_account_id: params.stripeAccountId,
      checking_account_id: params.checkingAccountId,
      expected_available_cents: params.expectedAvailableCents,
      created_by: params.createdBy,
    });

  if (trackErr) {
    try {
      await deletePayoutTransfer(params.supabase, transactionId);
    } catch (rollbackErr) {
      console.error("rollback transaction after tracking insert failed", rollbackErr);
    }
    throw new Error(
      payoutInsertErrorMessage(trackErr) ??
        "Could not save payout tracking row. Books were not changed."
    );
  }

  return { pendingStripePayoutId: pendingId, transactionId };
}

export async function abortPendingPayoutBooks(
  supabase: SupabaseClient,
  pending: { pendingStripePayoutId: string; transactionId: string }
) {
  await deletePayoutTransfer(supabase, pending.transactionId);
  const { error } = await supabase
    .from("stripe_payouts")
    .update({
      status: "canceled",
      settled_at: new Date().toISOString(),
    })
    .eq("stripe_payout_id", pending.pendingStripePayoutId);
  if (error) throw new Error(error.message);
}

export async function confirmPayoutBooks(
  supabase: SupabaseClient,
  input: {
    pendingStripePayoutId: string;
    transactionId: string;
    stripePayoutId: string;
  }
) {
  const { error: txErr } = await supabase
    .from("transactions")
    .update({
      reference: input.stripePayoutId,
      description: "Stripe payout to bank (in transit)",
    })
    .eq("id", input.transactionId);
  if (txErr) throw new Error(txErr.message);

  const { error: payoutErr } = await supabase
    .from("stripe_payouts")
    .update({
      stripe_payout_id: input.stripePayoutId,
      status: "in_transit",
    })
    .eq("stripe_payout_id", input.pendingStripePayoutId);
  if (payoutErr) throw new Error(payoutErr.message);
}

function payoutInsertErrorMessage(error: PostgrestError): string | null {
  if (isStripePayoutsTableMissing(error)) {
    return "Payout tracking is not available until the stripe_payouts migration is applied.";
  }
  return null;
}