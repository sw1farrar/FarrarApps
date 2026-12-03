import "server-only";
import type Stripe from "stripe";
import { getStripe, isStripeConfigured } from "@/lib/stripe/server";
import { stripeSecretLooksLive } from "@/lib/stripe/payout-env";

export type StripeBalanceSnapshot = {
  configured: boolean;
  liveMode: boolean;
  availableCents: number;
  pendingCents: number;
  currency: string;
  defaultBank: {
    bankName: string | null;
    last4: string | null;
  } | null;
  openPayouts: Array<{
    id: string;
    amountCents: number;
    status: string;
    arrivalDate: number | null;
  }>;
};

function sumByCurrency(
  items: Stripe.Balance.Available[] | Stripe.Balance.Pending[],
  currency = "usd"
): number {
  return items
    .filter((row) => row.currency === currency)
    .reduce((sum, row) => sum + row.amount, 0);
}

export async function fetchStripeBalanceSnapshot(): Promise<StripeBalanceSnapshot> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!isStripeConfigured() || !key) {
    return {
      configured: false,
      liveMode: false,
      availableCents: 0,
      pendingCents: 0,
      currency: "usd",
      defaultBank: null,
      openPayouts: [],
    };
  }

  const stripe = getStripe();
  const [balance, bankAccounts, payouts] = await Promise.all([
    stripe.balance.retrieve(),
    stripe.accounts
      .listExternalAccounts("self", { object: "bank_account", limit: 1 })
      .catch(() => ({ data: [] as Stripe.BankAccount[] })),
    stripe.payouts
      .list({ status: "in_transit", limit: 10 })
      .catch(() => ({ data: [] as Stripe.Payout[] })),
  ]);

  const currency = balance.available[0]?.currency ?? "usd";
  const bank = bankAccounts.data[0] as Stripe.BankAccount | undefined;
  const openFromStripe = payouts.data.map((p) => ({
    id: p.id,
    amountCents: p.amount,
    status: p.status,
    arrivalDate: p.arrival_date ?? null,
  }));

  // pending payouts at Stripe may also be in_transit or pending status
  const pendingList = await stripe.payouts
    .list({ status: "pending", limit: 10 })
    .catch(() => ({ data: [] as Stripe.Payout[] }));
  const mergedOpen = [...openFromStripe];
  for (const p of pendingList.data) {
    if (!mergedOpen.some((x) => x.id === p.id)) {
      mergedOpen.push({
        id: p.id,
        amountCents: p.amount,
        status: p.status,
        arrivalDate: p.arrival_date ?? null,
      });
    }
  }

  return {
    configured: true,
    liveMode: stripeSecretLooksLive(key),
    availableCents: sumByCurrency(balance.available, currency),
    pendingCents: sumByCurrency(balance.pending, currency),
    currency,
    defaultBank: bank
      ? {
          bankName:
            typeof bank.bank_name === "string" ? bank.bank_name : null,
          last4: typeof bank.last4 === "string" ? bank.last4 : null,
        }
      : null,
    openPayouts: mergedOpen,
  };
}