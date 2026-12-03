/**
 * Pure payout safeguards (unit-tested).
 * Amounts are integer cents.
 */

export type PayoutAuthRole = "owner" | "staff" | "client";

export function assertOwnerCanPayout(role: PayoutAuthRole): {
  ok: boolean;
  status: 403 | 401;
  error?: string;
} {
  if (role !== "owner") {
    return {
      ok: false,
      status: 403,
      error: "Only the workspace owner can trigger a Stripe payout.",
    };
  }
  return { ok: true, status: 403 };
}

export function validateLiveConfirmation(
  liveMode: boolean,
  confirmation: string | undefined,
  availableCents: number
): { ok: boolean; error?: string } {
  if (!liveMode) return { ok: true };
  const trimmed = (confirmation ?? "").trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Live mode requires typing LIVE or the exact payout amount.',
    };
  }
  if (trimmed === "LIVE") return { ok: true };
  const dollars = (availableCents / 100).toFixed(2);
  if (trimmed === dollars) return { ok: true };
  const normalized = trimmed.replace(/[$,]/g, "");
  if (normalized === dollars) return { ok: true };
  return {
    ok: false,
    error: 'Live confirmation must be LIVE or the exact available balance.',
  };
}

export function validateFullAvailableBalance(
  availableCents: number,
  expectedAvailableCents: number
): { ok: boolean; status: 409 | 400; error?: string } {
  if (!(availableCents > 0)) {
    return {
      ok: false,
      status: 400,
      error: "No available Stripe balance to pay out.",
    };
  }
  if (expectedAvailableCents !== availableCents) {
    return {
      ok: false,
      status: 409,
      error:
        "Available balance changed since you opened the dialog. Refresh and try again.",
    };
  }
  return { ok: true, status: 400 };
}

export function formatCentsToDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function formatOpenPayoutStatus(status: string): string {
  if (status === "in_transit" || status === "pending") return "In transit";
  if (status === "paid") return "Paid";
  if (status === "failed") return "Failed";
  if (status === "canceled") return "Canceled";
  return status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function payoutDisabledReason(opts: {
  canPayout: boolean;
  payoutTrackingAvailable: boolean;
  availableCents: number;
  inTransit: boolean;
}): string | null {
  if (!opts.payoutTrackingAvailable) {
    return "Payout setup is not complete for this environment yet.";
  }
  if (!opts.canPayout) {
    return "Only the workspace owner can trigger payouts.";
  }
  if (opts.inTransit) {
    return "A payout is already in transit.";
  }
  if (opts.availableCents <= 0) {
    return "No available Stripe balance to pay out.";
  }
  return null;
}