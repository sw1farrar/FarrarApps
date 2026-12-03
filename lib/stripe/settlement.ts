/**
 * Resolve Stripe clearing ledger amounts from balance transactions (source of truth).
 * Checkout metadata only estimates the processing fee before the payment method is known.
 */

export type BalanceTransactionSnapshot = {
  /** Charge gross in cents (Stripe balance txn amount) */
  amountCents: number;
  /** Stripe processing fee in cents */
  feeCents: number;
  /** Net that lands in the Stripe balance in cents */
  netCents: number;
};

export type ResolvedStripePaymentAmounts = {
  /** Invoice principal (books / stripe_invoice_payments.amount) */
  invoiceAmount: number;
  /** Customer charge total (Checkout) */
  chargeAmount: number;
  /** Actual Stripe processing fee (balance txn fee) */
  stripeFeeAmount: number;
  /** Amount to book as income on the Stripe clearing account (balance txn net) */
  ledgerNetAmount: number;
  /** Pass-through line shown on receipts: charge − invoice */
  customerFeeAmount: number;
};

function moneyFromCents(cents: number) {
  return Math.round(Number(cents) || 0) / 100;
}

function money2(dollars: number) {
  return Math.round((Number(dollars) || 0) * 100) / 100;
}

/**
 * When balance transaction data is present, ledger income must equal Stripe net (to the penny).
 * When absent, callers must defer ledger booking — never treat the checkout estimate as final net.
 */
export function resolveStripePaymentAmounts(input: {
  invoiceAmount: number;
  chargeAmount: number;
  estimatedFeeAmount?: number | null;
  balanceTransaction?: BalanceTransactionSnapshot | null;
}): {
  ready: boolean;
  amounts?: ResolvedStripePaymentAmounts;
} {
  const invoiceAmount = money2(input.invoiceAmount);
  const chargeAmount = money2(input.chargeAmount);
  const customerFeeAmount = money2(Math.max(0, chargeAmount - invoiceAmount));

  const bt = input.balanceTransaction;
  if (
    !bt ||
    !Number.isFinite(bt.netCents) ||
    !Number.isFinite(bt.feeCents) ||
    !Number.isFinite(bt.amountCents)
  ) {
    return { ready: false };
  }

  const stripeFeeAmount = moneyFromCents(bt.feeCents);
  const ledgerNetAmount = moneyFromCents(bt.netCents);

  // Sanity: Stripe net should equal charge gross − processing fee (whole cents).
  const expectedNetCents = Math.round(bt.amountCents) - Math.round(bt.feeCents);
  if (Math.round(bt.netCents) !== expectedNetCents) {
    return { ready: false };
  }

  return {
    ready: true,
    amounts: {
      invoiceAmount,
      chargeAmount,
      stripeFeeAmount,
      ledgerNetAmount,
      customerFeeAmount,
    },
  };
}

/** @deprecated naming — prefer customerFeeAmount from resolveStripePaymentAmounts */
export function customerPassThroughFee(
  chargeAmount: number,
  invoiceAmount: number
) {
  return money2(Math.max(0, chargeAmount - invoiceAmount));
}