import type { PostgrestError } from "@supabase/supabase-js";

export function isStripePayoutsTableMissing(
  error: PostgrestError | null | undefined
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const msg = (error.message ?? "").toLowerCase();
  return (
    msg.includes("stripe_payouts") &&
    (msg.includes("does not exist") ||
      msg.includes("schema cache") ||
      msg.includes("could not find"))
  );
}

export type PayoutTrackingAvailability =
  | { available: true }
  | { available: false; reason: "table_missing" };

export function pendingStripePayoutId(idempotencyKey: string) {
  return `pending:${idempotencyKey}`;
}