import "server-only";

export function stripeSecretLooksLive(secretKey: string | undefined): boolean {
  if (!secretKey) return false;
  return secretKey.startsWith("sk_live_");
}

export function isProductionDeployment(): boolean {
  return (
    process.env.VERCEL_ENV === "production" ||
    (process.env.NODE_ENV === "production" && !process.env.VERCEL_ENV)
  );
}

/** Allow sk_live payout API calls when not on production (off by default). */
export function livePayoutsAllowedOutsideProduction(): boolean {
  const v = process.env.STRIPE_ALLOW_LIVE_PAYOUTS_OUTSIDE_PRODUCTION?.trim();
  return v === "1" || v?.toLowerCase() === "true";
}

export function assertLivePayoutEnvironment(secretKey: string | undefined) {
  if (!stripeSecretLooksLive(secretKey)) return { ok: true as const };
  if (isProductionDeployment() || livePayoutsAllowedOutsideProduction()) {
    return { ok: true as const };
  }
  return {
    ok: false as const,
    error:
      "Live Stripe payouts are blocked outside production. Set STRIPE_ALLOW_LIVE_PAYOUTS_OUTSIDE_PRODUCTION=true only if you intend to send real payouts.",
  };
}