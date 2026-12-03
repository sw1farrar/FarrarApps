import { describe, expect, it } from "vitest";
import {
  resolveIncomeClaimOutcome,
  shouldBookClearingIncome,
  simulateConcurrentClearingApplies,
} from "@/lib/stripe/clearing-ledger-book";

describe("shouldBookClearingIncome", () => {
  it("skips insert when payment row already has transaction_id", () => {
    expect(shouldBookClearingIncome("tx_existing")).toBe(false);
  });
});

describe("simulateConcurrentClearingApplies", () => {
  it("books only one income when webhook and success page both read stale null", () => {
    const end = simulateConcurrentClearingApplies(null, null);
    expect(end.incomeIds).toHaveLength(1);
    expect(end.paymentTransactionId).toBe(end.incomeIds[0]);
  });

  it("books zero new income when second apply sees winner transaction_id", () => {
    const end = simulateConcurrentClearingApplies(null, "income_webhook");
    expect(end.incomeIds).toEqual(["income_webhook"]);
    expect(end.paymentTransactionId).toBe("income_webhook");
  });
});

describe("resolveIncomeClaimOutcome", () => {
  it("discards duplicate insert when claim loses", () => {
    const out = resolveIncomeClaimOutcome({
      insertedTransactionId: "income_b",
      claimWon: false,
      peerTransactionId: "income_a",
    });
    expect(out.discardInserted).toBe(true);
    expect(out.transactionId).toBe("income_a");
  });
});