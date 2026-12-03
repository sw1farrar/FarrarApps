import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cardFeeDisplayFromPayment,
  cardFeeDisplayFromStripeRow,
  resolveCardFeeAmounts,
} from "@/lib/invoices/card-fee-display";
import { includeCardRemittanceForCardFee } from "@/lib/invoices/card-fee-remittance";

/** INV-2026-0004-style Link: stored fee is Stripe actual; display is pass-through. */
const LINK_INVOICE = 625.38;
const LINK_STORED_STRIPE_FEE = 17.05;
const LINK_CHARGE = 644.37;
const LINK_CUSTOMER_FEE = 18.99;

describe("paid-invoice surfaces use customer pass-through fee", () => {
  const stripeRow = {
    amount: LINK_INVOICE,
    fee_amount: LINK_STORED_STRIPE_FEE,
    charge_amount: LINK_CHARGE,
    status: "succeeded" as const,
  };

  it("load-card-fee path (Stripe row) never surfaces stored Stripe fee on display", () => {
    const display = cardFeeDisplayFromStripeRow(
      LINK_INVOICE,
      "2026-01-01T00:00:00Z",
      stripeRow
    );
    expect(display).not.toBeNull();
    expect(display!.feeAmount).toBe(LINK_CUSTOMER_FEE);
    expect(display!.feeAmount).not.toBe(LINK_STORED_STRIPE_FEE);
    expect(display!.chargeAmount).toBe(LINK_CHARGE);
    expect(display!.invoiceAmount).toBe(LINK_INVOICE);
  });

  it("guest receipt PDF path matches pass-through fee", () => {
    const display = cardFeeDisplayFromPayment({
      invoiceTotal: LINK_INVOICE,
      paidAt: "2026-01-01T00:00:00Z",
      amount: stripeRow.amount,
      feeAmount: stripeRow.fee_amount,
      chargeAmount: stripeRow.charge_amount,
    });
    expect(display!.feeAmount).toBe(LINK_CUSTOMER_FEE);
    expect(display!.chargeAmount).toBe(LINK_CHARGE);
  });

  it("email receipt context amounts match pass-through", () => {
    const resolved = resolveCardFeeAmounts({
      invoiceTotal: LINK_INVOICE,
      amount: LINK_INVOICE,
      feeAmount: LINK_STORED_STRIPE_FEE,
      chargeAmount: LINK_CHARGE,
    });
    expect(resolved.feeAmount).toBe(LINK_CUSTOMER_FEE);
    expect(resolved.chargeAmount).toBe(LINK_CHARGE);
  });

  it("Preview button loads the paid-invoice card fee before opening", () => {
    const source = readFileSync(
      resolve(process.cwd(), "components/invoices/invoice-actions.tsx"),
      "utf8"
    );
    expect(source).toContain("openPaidInvoicePreview");
    expect(source).toContain("onClick={() => void openPaidInvoicePreview()}");
    expect(source).not.toContain("onClick={() => setPreviewOpen(true)}");
    expect(source).toContain("getPaymentReceiptContext");
  });

  it("PDF/preview remittance is shown whenever pass-through fee exists (any role)", () => {
    const display = cardFeeDisplayFromStripeRow(LINK_INVOICE, null, stripeRow);
    expect(includeCardRemittanceForCardFee(display)).toBe(true);
    expect(includeCardRemittanceForCardFee(null)).toBe(false);
  });
});