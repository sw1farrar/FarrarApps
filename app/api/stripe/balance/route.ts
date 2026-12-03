import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";
import { fetchStripeBalanceSnapshot } from "@/lib/stripe/payout-balance";
import {
  getPayoutTrackingAvailability,
  getStripeLedgerBalanceCents,
  hasOpenAppPayout,
} from "@/lib/stripe/payout-ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const profile = await getCurrentProfile();
  if (!profile) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (profile.role !== "owner" && profile.role !== "staff") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const supabase = await createClient();
  const { data: stripeAccount } = await supabase
    .from("accounts")
    .select("id")
    .eq("type", "stripe")
    .eq("is_active", true)
    .order("name")
    .limit(1)
    .maybeSingle();

  const snapshot = await fetchStripeBalanceSnapshot().catch((err) => {
    console.error("stripe balance", err);
    return null;
  });

  if (!snapshot) {
    return NextResponse.json(
      { error: "Could not load Stripe balance." },
      { status: 503 }
    );
  }

  const ledgerCents = stripeAccount
    ? await getStripeLedgerBalanceCents(supabase, stripeAccount.id)
    : 0;
  const stripeTotalCents = snapshot.availableCents + snapshot.pendingCents;
  const ledgerMatch =
    Math.abs(ledgerCents - stripeTotalCents) <= 1; /* 1 cent tolerance */

  const payoutTracking = await getPayoutTrackingAvailability(supabase);
  const appOpenPayout = payoutTracking.available
    ? await hasOpenAppPayout(supabase)
    : false;

  return NextResponse.json({
    ok: true,
    liveMode: snapshot.liveMode,
    configured: snapshot.configured,
    currency: snapshot.currency,
    availableCents: snapshot.availableCents,
    pendingCents: snapshot.pendingCents,
    ledgerCents,
    ledgerMatch,
    defaultBank: snapshot.defaultBank,
    openPayouts: snapshot.openPayouts,
    appOpenPayout,
    payoutTrackingAvailable: payoutTracking.available,
    canPayout: profile.role === "owner" && payoutTracking.available,
  });
}