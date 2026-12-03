/**
 * HTTP / retry policy for Checkout webhook application (pure — testable).
 */

export type CheckoutApplyResult = {
  ok: boolean;
  ledgerPending?: boolean;
};

/** Stripe should retry checkout.session.* until clearing ledger is booked (500). */
export function checkoutWebhookShouldRetry(result: CheckoutApplyResult): boolean {
  if (!result.ok) return true;
  return Boolean(result.ledgerPending);
}

export function shouldCompleteDeferredLedger(input: {
  invoicePaid: boolean;
  ledgerNetAmount: number | null;
  existingTransactionId: string | null | undefined;
}): boolean {
  return (
    input.invoicePaid &&
    input.ledgerNetAmount != null &&
    !input.existingTransactionId
  );
}