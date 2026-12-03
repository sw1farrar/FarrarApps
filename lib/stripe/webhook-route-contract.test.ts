import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const webhookRouteSource = readFileSync(
  resolve(process.cwd(), "app/api/stripe/webhook/route.ts"),
  "utf8"
);

describe("stripe webhook route contract", () => {
  it("handles payout.paid, payout.failed, and payout.canceled via handleStripePayoutWebhook", () => {
    expect(webhookRouteSource).toContain("handleStripePayoutWebhook");
    expect(webhookRouteSource).toContain('event.type === "payout.paid"');
    expect(webhookRouteSource).toContain('event.type === "payout.failed"');
    expect(webhookRouteSource).toContain('event.type === "payout.canceled"');
  });

  it("does not depend on payment_intent.succeeded (not on live endpoint)", () => {
    expect(webhookRouteSource).not.toContain("payment_intent.succeeded");
  });

  it("retries subscribed checkout events when clearing ledger is pending", () => {
    expect(webhookRouteSource).toContain("checkoutWebhookShouldRetry");
    expect(webhookRouteSource).toContain("applyStripeCheckoutSession");
    expect(webhookRouteSource).toContain("status: 500");
  });
});