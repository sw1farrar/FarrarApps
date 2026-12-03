import "server-only";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { businessCalendarDate } from "@/lib/format";
import { calculateAccountBalance } from "@/lib/data/account-balances";
import {
  isStripePayoutsTableMissing,
  pendingStripePayoutId,
  type PayoutTrackingAvailability,
} from "@/lib/stripe/payout-table";
import type { AbortPendingResult } from "@/lib/stripe/payout-flow";
import type { StripePayoutStatus } from "@/lib/types/database";

const OPEN_PAYOUT_STATUSES: StripePayoutStatus[] = [
  "in_transit",
  "pending_stripe",
  "reconcile_pending",
  "abort_failed",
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

type PayoutTrackRow = {
  id: string;
  status: string;
  transaction_id: string;
};

export async function findPayoutTrackingRow(
  supabase: SupabaseClient,
  stripePayoutId: string
): Promise<PayoutTrackRow | null> {
  const { data: direct, error } = await supabase
    .from("stripe_payouts")
    .select("id, status, transaction_id")
    .eq("stripe_payout_id", stripePayoutId)
    .maybeSingle();
  if (error && !isStripePayoutsTableMissing(error)) throw new Error(error.message);
  if (direct) return direct as PayoutTrackRow;

  const { data: tx } = await supabase
    .from("transactions")
    .select("id")
    .eq("reference", stripePayoutId)
    .maybeSingle();
  if (!tx) return null;

  const { data: byTx, error: byTxErr } = await supabase
    .from("stripe_payouts")
    .select("id, status, transaction_id")
    .eq("transaction_id", tx.id)
    .maybeSingle();
  if (byTxErr && !isStripePayoutsTableMissing(byTxErr)) {
    throw new Error(byTxErr.message);
  }
  return (byTx as PayoutTrackRow | null) ?? null;
}

export async function settlePayoutInLedger(
  supabase: SupabaseClient,
  stripePayoutId: string
) {
  const row = await findPayoutTrackingRow(supabase, stripePayoutId);
  if (!row) return { ok: false as const, reason: "not_tracked" as const };
  if (row.status === "paid") return { ok: true as const, duplicate: true };
  if (row.status === "pending_stripe") {
    await normalizePendingRowToInTransit(supabase, row.id, stripePayoutId);
  } else if (row.status !== "in_transit" && row.status !== "reconcile_pending") {
    return { ok: false as const, reason: "wrong_status" as const };
  }

  const refreshed =
    (await findPayoutTrackingRow(supabase, stripePayoutId)) ?? row;

  const now = new Date().toISOString();
  const { error: txErr } = await supabase
    .from("transactions")
    .update({ reconciled_at: now })
    .eq("id", refreshed.transaction_id);
  if (txErr) throw new Error(txErr.message);

  const { error: payoutErr } = await supabase
    .from("stripe_payouts")
    .update({ status: "paid", settled_at: now, stripe_payout_id: stripePayoutId })
    .eq("id", refreshed.id);
  if (payoutErr) throw new Error(payoutErr.message);

  return { ok: true as const, duplicate: false };
}

async function normalizePendingRowToInTransit(
  supabase: SupabaseClient,
  rowId: string,
  stripePayoutId: string
) {
  const { error } = await supabase
    .from("stripe_payouts")
    .update({ stripe_payout_id: stripePayoutId, status: "in_transit" })
    .eq("id", rowId);
  if (error) throw new Error(error.message);
}

export async function reversePayoutInLedger(
  supabase: SupabaseClient,
  stripePayoutId: string,
  finalStatus: "failed" | "canceled"
) {
  const row = await findPayoutTrackingRow(supabase, stripePayoutId);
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
    .update({
      status: finalStatus,
      settled_at: new Date().toISOString(),
      stripe_payout_id: stripePayoutId,
    })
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
      idempotency_key: params.idempotencyKey,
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

/** Cancel tracking first so a failed transfer delete cannot block the next payout. */
export async function abortPendingPayoutBooks(
  supabase: SupabaseClient,
  pending: { pendingStripePayoutId: string; transactionId: string }
): Promise<AbortPendingResult> {
  const { error: cancelErr } = await supabase
    .from("stripe_payouts")
    .update({
      status: "canceled",
      settled_at: new Date().toISOString(),
    })
    .eq("stripe_payout_id", pending.pendingStripePayoutId);

  if (cancelErr) {
    return {
      ok: false,
      booksNeedCleanup: true,
      message:
        "Stripe rejected the payout but the app could not cancel the payout tracking row. Your books may still show a pending payout — contact support or repair before trying again.",
    };
  }

  try {
    await deletePayoutTransfer(supabase, pending.transactionId);
    return { ok: true };
  } catch (deleteErr) {
    console.error("deletePayoutTransfer after cancel", deleteErr);
    const { error: markErr } = await supabase
      .from("stripe_payouts")
      .update({ status: "abort_failed" })
      .eq("stripe_payout_id", pending.pendingStripePayoutId);
    if (markErr) console.error("mark abort_failed", markErr);

    return {
      ok: false,
      booksNeedCleanup: true,
      message:
        "Stripe rejected the payout but the pending ledger transfer could not be removed. Your books still show a pending transfer — repair this record before paying out again.",
    };
  }
}

export async function markPayoutReconcilePending(
  supabase: SupabaseClient,
  pending: { pendingStripePayoutId: string }
) {
  const { error } = await supabase
    .from("stripe_payouts")
    .update({ status: "reconcile_pending" })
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

/** Best-effort partial updates so webhooks can find the payout by transaction reference. */
export async function emergencyLinkStripePayoutForWebhook(
  supabase: SupabaseClient,
  input: {
    pendingStripePayoutId: string;
    transactionId: string;
    stripePayoutId: string;
  }
): Promise<{ linked: boolean }> {
  let linked = false;

  const { error: txErr } = await supabase
    .from("transactions")
    .update({
      reference: input.stripePayoutId,
      description: "Stripe payout to bank (in transit)",
    })
    .eq("id", input.transactionId);
  if (!txErr) linked = true;

  const { error: payoutErr } = await supabase
    .from("stripe_payouts")
    .update({
      stripe_payout_id: input.stripePayoutId,
      status: "in_transit",
    })
    .eq("stripe_payout_id", input.pendingStripePayoutId);
  if (!payoutErr) linked = true;

  return { linked };
}

function payoutInsertErrorMessage(error: PostgrestError): string | null {
  if (isStripePayoutsTableMissing(error)) {
    return "Payout tracking is not available until the stripe_payouts migration is applied.";
  }
  return null;
}