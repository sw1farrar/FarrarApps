import type { InvoiceCardFeeDisplay } from "@/lib/invoices/card-fee-display";

/**
 * Display-only remittance for a customer receipt.
 * Invoice totals stay at the booked amount (what Farrar Apps received).
 * The fee is paid to the card processor and is never company income.
 */
export type InvoiceCardRemittance = InvoiceCardFeeDisplay;

export function remittanceCompanyName(companyName?: string | null) {
  const name = companyName?.trim();
  return name || "Farrar Apps";
}

export function shouldShowCardRemittance(
  includeCardRemittance: boolean | undefined,
  cardFee: InvoiceCardFeeDisplay | null | undefined
): cardFee is InvoiceCardFeeDisplay {
  return Boolean(includeCardRemittance && cardFee && cardFee.feeAmount > 0);
}

/** Show “How this was paid” whenever a pass-through card fee exists (any audience). */
export function includeCardRemittanceForCardFee(
  cardFee: InvoiceCardFeeDisplay | null | undefined
) {
  return Boolean(cardFee && cardFee.feeAmount > 0);
}

/** Invoice footer label: principal total, not card charge. */
export function invoiceTotalFooterLabel(isPaid: boolean) {
  return isPaid ? "Invoice total" : "Total";
}

export function remittanceCopy(_companyName?: string | null) {
  return {
    heading: "How this was paid",
    paidToLabel: "Invoice",
    feeLabel: "Card fee",
    cardTotalLabel: "Charged",
  };
}
