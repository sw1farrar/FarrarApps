export type StripeHoldingLoadErrorUi =
  | "none"
  | "error_card"
  | "inline_banner";

/** Keep last good balances on refresh failure; error-only card on first-load failure. */
export function stripeHoldingLoadErrorUi(
  loadError: string | null,
  hasCachedData: boolean
): StripeHoldingLoadErrorUi {
  if (!loadError) return "none";
  return hasCachedData ? "inline_banner" : "error_card";
}