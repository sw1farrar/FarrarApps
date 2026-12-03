import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { businessCalendarDate } from "@/lib/format";
import { calculateAccountBalance } from "@/lib/data/account-balances";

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

export async function hasOpenAppPayout(supabase: SupabaseClient): Promise<boolean> {
  const { count } = await supabase
    .from("stripe_payouts")
    .select("id", { count: "exact", head: true })
    .eq("status", "in_transit");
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
  if (error) throw new Error(error.message);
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
    .select("id, status, transaction_id, amount, stripe_account_id, checking_account_id")
    .eq("stripe_payout_id", stripePayoutId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return { ok: false as const, reason: "not_tracked" as const };
  if (row.status === "paid") return { ok: false as const, reason: "already_paid" as const };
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
  stripePayoutId: string;
  createdBy: string | null;
}) {
  const { data, error } = await params.supabase
    .from("transactions")
    .insert({
      type: "transfer",
      amount: params.amountDollars,
      date: businessCalendarDate(),
      description: "Stripe payout to bank (in transit)",
      reference: params.stripePayoutId,
      account_id: params.stripeAccountId,
      transfer_account_id: params.checkingAccountId,
      created_by: params.createdBy,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}