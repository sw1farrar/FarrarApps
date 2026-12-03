import { describe, expect, it } from "vitest";
import {
  checkoutWebhookShouldRetry,
  shouldCompleteDeferredLedger,
} from "@/lib/stripe/checkout-webhook";

describe("checkoutWebhookShouldRetry", () => {
  it("retries with 500 when apply failed", () => {
    expect(checkoutWebhookShouldRetry({ ok: false })).toBe(true);
  });

  it("retries when invoice is paid but clearing ledger is still pending", () => {
    expect(
      checkoutWebhookShouldRetry({ ok: true, ledgerPending: true })
    ).toBe(true);
  });

  it("acks when clearing ledger income is booked", () => {
    expect(
      checkoutWebhookShouldRetry({
        ok: true,
        ledgerPending: false,
      })
    ).toBe(false);
  });
});

describe("shouldCompleteDeferredLedger", () => {
  it("books deferred income once net is known and no duplicate transaction", () => {
    expect(
      shouldCompleteDeferredLedger({
        invoicePaid: true,
        ledgerNetAmount: 627.32,
        existingTransactionId: null,
      })
    ).toBe(true);
  });

  it("skips when ledger row already exists", () => {
    expect(
      shouldCompleteDeferredLedger({
        invoicePaid: true,
        ledgerNetAmount: 627.32,
        existingTransactionId: "tx_existing",
      })
    ).toBe(false);
  });

  it("waits when balance transaction net is not ready", () => {
    expect(
      shouldCompleteDeferredLedger({
        invoicePaid: true,
        ledgerNetAmount: null,
        existingTransactionId: null,
      })
    ).toBe(false);
  });
});