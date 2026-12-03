import { describe, expect, it } from "vitest";
import { resolveStripePaymentAmounts } from "@/lib/stripe/settlement";

describe("resolveStripePaymentAmounts", () => {
  it("card payment: estimated and actual Stripe fees match, ledger equals net", () => {
    const result = resolveStripePaymentAmounts({
      invoiceAmount: 5,
      chargeAmount: 5.46,
      estimatedFeeAmount: 0.46,
      balanceTransaction: {
        amountCents: 546,
        feeCents: 46,
        netCents: 500,
      },
    });

    expect(result.ready).toBe(true);
    expect(result.amounts?.stripeFeeAmount).toBe(0.46);
    expect(result.amounts?.ledgerNetAmount).toBe(5);
    expect(result.amounts?.customerFeeAmount).toBe(0.46);
    expect(result.amounts?.invoiceAmount).toBe(5);
    expect(result.amounts?.chargeAmount).toBe(5.46);
  });

  it("Link payment: lower actual fee than checkout estimate, ledger equals Stripe net", () => {
    const result = resolveStripePaymentAmounts({
      invoiceAmount: 625.38,
      chargeAmount: 644.37,
      estimatedFeeAmount: 18.99,
      balanceTransaction: {
        amountCents: 64437,
        feeCents: 1705,
        netCents: 62732,
      },
    });

    expect(result.ready).toBe(true);
    expect(result.amounts?.stripeFeeAmount).toBe(17.05);
    expect(result.amounts?.ledgerNetAmount).toBe(627.32);
    expect(result.amounts?.customerFeeAmount).toBe(18.99);
    expect(result.amounts?.ledgerNetAmount).not.toBe(result.amounts?.invoiceAmount);
    expect(
      Math.round(
        ((result.amounts?.ledgerNetAmount ?? 0) -
          (result.amounts?.invoiceAmount ?? 0)) *
          100
      )
    ).toBe(194);
  });

  it("missing balance transaction: not ready (do not book estimate as net)", () => {
    const result = resolveStripePaymentAmounts({
      invoiceAmount: 625.38,
      chargeAmount: 644.37,
      estimatedFeeAmount: 18.99,
      balanceTransaction: null,
    });

    expect(result.ready).toBe(false);
    expect(result.amounts).toBeUndefined();
  });
});