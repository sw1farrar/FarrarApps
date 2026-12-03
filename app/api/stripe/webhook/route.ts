import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe/server";
import { applyStripeCheckoutSession } from "@/lib/stripe/apply-from-context";
import { checkoutWebhookShouldRetry } from "@/lib/stripe/checkout-webhook";
import { handleStripePayoutWebhook } from "@/lib/stripe/payout-webhook";

export const runtime = "nodejs";
/** Allow payment apply + receipt/staff emails to finish on Vercel */
export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "STRIPE_WEBHOOK_SECRET not configured" },
      { status: 503 }
    );
  }

  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  const rawBody = await request.text();
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(rawBody, signature, secret);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid signature";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  try {
    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      const session = event.data.object as Stripe.Checkout.Session;

      if (
        event.type === "checkout.session.completed" &&
        session.payment_status &&
        session.payment_status !== "paid" &&
        session.payment_status !== "no_payment_required"
      ) {
        // Wait for async_payment_succeeded for delayed methods
        return NextResponse.json({
          received: true,
          pending: true,
          payment_status: session.payment_status,
        });
      }

      const result = await applyStripeCheckoutSession(session);

      if (checkoutWebhookShouldRetry(result)) {
        const message =
          result.ok && result.ledgerPending
            ? "Awaiting Stripe balance transaction for clearing ledger"
            : !result.ok
              ? result.error
              : "Checkout payment apply incomplete";
        console.error("applyStripeCheckoutSession", message);
        return NextResponse.json({ error: message }, { status: 500 });
      }
    }

    if (
      event.type === "payout.paid" ||
      event.type === "payout.failed" ||
      event.type === "payout.canceled"
    ) {
      const payout = event.data.object as Stripe.Payout;
      try {
        await handleStripePayoutWebhook(payout, event.type);
      } catch (err) {
        console.error("payout webhook ledger", event.type, err);
        return NextResponse.json(
          { error: "Payout ledger update failed" },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("stripe webhook", err);
    return NextResponse.json(
      { error: "Webhook handler failed" },
      { status: 500 }
    );
  }
}