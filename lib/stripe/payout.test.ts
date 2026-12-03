import { describe, expect, it, vi } from "vitest";
import {
  assertOwnerCanPayout,
  validateFullAvailableBalance,
  validateLiveConfirmation,
} from "@/lib/stripe/payout-validation";
import {
  reversePayoutInLedger,
  settlePayoutInLedger,
} from "@/lib/stripe/payout-ledger";
import type { SupabaseClient } from "@supabase/supabase-js";

describe("payout authorization", () => {
  it("rejects staff", () => {
    const r = assertOwnerCanPayout("staff");
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });

  it("allows owner", () => {
    expect(assertOwnerCanPayout("owner").ok).toBe(true);
  });
});

describe("live confirmation", () => {
  it("skips in test mode", () => {
    expect(validateLiveConfirmation(false, undefined, 5000).ok).toBe(true);
  });

  it("requires phrase in live mode", () => {
    expect(validateLiveConfirmation(true, "", 12345).ok).toBe(false);
    expect(validateLiveConfirmation(true, "LIVE", 12345).ok).toBe(true);
    expect(validateLiveConfirmation(true, "123.45", 12345).ok).toBe(true);
    expect(validateLiveConfirmation(true, "wrong", 12345).ok).toBe(false);
  });
});

describe("full available balance", () => {
  it("rejects zero", () => {
    const r = validateFullAvailableBalance(0, 0);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(400);
  });

  it("rejects stale expected amount with 409", () => {
    const r = validateFullAvailableBalance(10000, 9000);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(409);
  });

  it("accepts matching amounts", () => {
    expect(validateFullAvailableBalance(10000, 10000).ok).toBe(true);
  });
});

function mockSupabase(handlers: {
  selectPayout?: () => unknown;
  updatePayout?: () => unknown;
  updateTx?: () => unknown;
  deleteTx?: () => unknown;
}) {
  const from = vi.fn((table: string) => {
    if (table === "stripe_payouts") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: handlers.selectPayout?.(), error: null }),
          }),
        }),
        update: () => ({
          eq: async () => ({ error: handlers.updatePayout?.() ?? null }),
        }),
      };
    }
    if (table === "transactions") {
      return {
        update: () => ({
          eq: async () => ({ error: handlers.updateTx?.() ?? null }),
        }),
        delete: () => ({
          eq: async () => ({ error: handlers.deleteTx?.() ?? null }),
        }),
      };
    }
    throw new Error(`unexpected table ${table}`);
  });
  return { from } as unknown as SupabaseClient;
}

describe("payout webhook ledger", () => {
  it("settles in-transit payout", async () => {
    const supabase = mockSupabase({
      selectPayout: () => ({
        id: "row1",
        status: "in_transit",
        transaction_id: "tx1",
      }),
    });
    const result = await settlePayoutInLedger(supabase, "po_123");
    expect(result.ok).toBe(true);
  });

  it("reverses failed payout", async () => {
    const supabase = mockSupabase({
      selectPayout: () => ({
        id: "row1",
        status: "in_transit",
        transaction_id: "tx1",
        amount: 50,
        stripe_account_id: "a1",
        checking_account_id: "a2",
      }),
    });
    const result = await reversePayoutInLedger(supabase, "po_456", "failed");
    expect(result.ok).toBe(true);
  });
});