import { describe, expect, it } from "vitest";
import { resolveCardFeeAmounts } from "@/lib/invoices/card-fee-display";

describe("resolveCardFeeAmounts customer pass-through", () => {
  it("shows charge minus invoice even when stored fee is actual Stripe processing fee", () => {
    const resolved = resolveCardFeeAmounts({
      invoiceTotal: 625.38,
      amount: 625.38,
      feeAmount: 17.05,
      chargeAmount: 644.37,
    });

    expect(resolved.invoiceAmount).toBe(625.38);
    expect(resolved.chargeAmount).toBe(644.37);
    expect(resolved.feeAmount).toBe(18.99);
  });

  it("matches card case when actual fee equals pass-through", () => {
    const resolved = resolveCardFeeAmounts({
      invoiceTotal: 5,
      amount: 5,
      feeAmount: 0.46,
      chargeAmount: 5.46,
    });

    expect(resolved.feeAmount).toBe(0.46);
    expect(resolved.chargeAmount).toBe(5.46);
  });
});