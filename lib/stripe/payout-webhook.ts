import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  reversePayoutInLedger,
  settlePayoutInLedger,
} from "@/lib/stripe/payout-ledger";

export async function handleStripePayoutWebhook(
  payout: Stripe.Payout,
  eventType: string
) {
  const supabase = createAdminClient();

  if (eventType === "payout.paid") {
    const result = await settlePayoutInLedger(supabase, payout.id);
    return { handled: true, result };
  }

  if (eventType === "payout.failed") {
    const result = await reversePayoutInLedger(supabase, payout.id, "failed");
    return { handled: true, result };
  }

  if (eventType === "payout.canceled") {
    const result = await reversePayoutInLedger(supabase, payout.id, "canceled");
    return { handled: true, result };
  }

  return { handled: false };
}