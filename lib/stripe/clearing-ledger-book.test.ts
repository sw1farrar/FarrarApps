import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  interpretConditionalTransactionClaim,
  resolveIncomeClaimOutcome,
  shouldBookClearingIncome,
  simulateConcurrentClearingApplies,
  stripePaymentUpsertFields,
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

describe("supabase clearing claim without claim_stripe_payment_transaction_id", () => {
  it("treats a conditional update match as the winner", () => {
    const out = interpretConditionalTransactionClaim({
      updateError: false,
      matchedRow: true,
      insertedTransactionId: "income_new",
      reloadedTransactionId: null,
    });
    expect(out).toEqual({
      ok: true,
      transactionId: "income_new",
      discardInserted: false,
    });
  });

  it("drops the orphan income when another apply already linked transaction_id", () => {
    const out = interpretConditionalTransactionClaim({
      updateError: false,
      matchedRow: false,
      insertedTransactionId: "income_orphan",
      reloadedTransactionId: "income_winner",
    });
    expect(out).toEqual({
      ok: true,
      transactionId: "income_winner",
      discardInserted: true,
    });
  });

  it("fails closed when the update errors or no winner row exists", () => {
    expect(
      interpretConditionalTransactionClaim({
        updateError: true,
        matchedRow: false,
        insertedTransactionId: "income_orphan",
        reloadedTransactionId: "income_winner",
      }).ok
    ).toBe(false);
    expect(
      interpretConditionalTransactionClaim({
        updateError: false,
        matchedRow: false,
        insertedTransactionId: "income_orphan",
        reloadedTransactionId: null,
      })
    ).toMatchObject({
      ok: false,
      error: "Clearing income claim race without winner transaction",
    });
  });

  it("omits transaction_id on upsert until a claim has a value", () => {
    const base = {
      invoiceId: "inv",
      customerId: "cus",
      checkoutSessionId: "cs",
      paymentIntentId: "pi",
      invoiceAmount: 625.38,
      chargeAmount: 644.37,
      stripeFeeAmount: 17.05,
      currency: "usd",
      raw: null,
      updatedAt: "2026-12-03T00:00:00.000Z",
    };
    expect(
      stripePaymentUpsertFields({ ...base, transactionId: null })
    ).not.toHaveProperty("transaction_id");
    expect(
      stripePaymentUpsertFields({ ...base, transactionId: "income_winner" })
        .transaction_id
    ).toBe("income_winner");
  });

  it("applyViaSupabase claims with a null transaction_id filter and does not call the missing RPC", () => {
    const source = readFileSync(
      resolve(process.cwd(), "lib/stripe/apply-payment.ts"),
      "utf8"
    );
    expect(source).not.toContain("claim_stripe_payment_transaction_id");
    expect(source).toContain('.is("transaction_id", null)');
    expect(source).toContain("interpretConditionalTransactionClaim");
    expect(
      existsSync(
        resolve(
          process.cwd(),
          "supabase/migrations/20261203020000_stripe_clearing_income_claim.sql"
        )
      )
    ).toBe(false);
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