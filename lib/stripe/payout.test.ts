import { describe, expect, it, vi } from "vitest";
import {
  assertOwnerCanPayout,
  formatOpenPayoutStatus,
  payoutDisabledReason,
} from "@/lib/stripe/payout-validation";
import {
  abortPendingPayoutBooks,
  emergencyLinkStripePayoutForWebhook,
  findPayoutTrackingRow,
  reversePayoutInLedger,
  settlePayoutInLedger,
} from "@/lib/stripe/payout-ledger";
import { runPayoutFlow } from "@/lib/stripe/payout-flow";
import { classifyStripePayoutError } from "@/lib/stripe/payout-errors";
import { isStripePayoutsTableMissing } from "@/lib/stripe/payout-table";
import { stripeHoldingLoadErrorUi } from "@/lib/stripe/stripe-holding-load";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

const pending = {
  pendingStripePayoutId: "pending:key",
  transactionId: "tx-1",
};

function baseFlowDeps(
  overrides: Partial<Parameters<typeof runPayoutFlow>[0]> = {}
) {
  return {
    writePendingBooks: async () => pending,
    callStripePayout: async () => ({ id: "po_ok" }),
    classifyStripeError: () => "definite_rejection" as const,
    confirmBooks: async () => {},
    abortPendingBooks: async () => ({ ok: true as const }),
    markReconcilePending: async () => {},
    emergencyLinkForWebhook: async () => ({ linked: false }),
    ...overrides,
  };
}

describe("stripe holding panel helpers", () => {
  it("uses error-only card on first load failure", () => {
    expect(stripeHoldingLoadErrorUi("failed", false)).toBe("error_card");
  });

  it("keeps balances visible with inline banner after refresh failure", () => {
    expect(stripeHoldingLoadErrorUi("failed", true)).toBe("inline_banner");
  });

  it("formats in_transit for display", () => {
    expect(formatOpenPayoutStatus("in_transit")).toBe("In transit");
  });

  it("explains disabled pay out when balance is zero", () => {
    expect(
      payoutDisabledReason({
        canPayout: true,
        payoutTrackingAvailable: true,
        availableCents: 0,
        inTransit: false,
      })
    ).toContain("No available");
  });
});

describe("payout authorization", () => {
  it("rejects staff", () => {
    const r = assertOwnerCanPayout("staff");
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });
});

describe("stripe error classification", () => {
  it("treats connection errors as uncertain", () => {
    const err = Object.assign(new Error("network timeout"), {
      type: "StripeConnectionError",
    });
    expect(classifyStripePayoutError(err)).toBe("uncertain");
  });

  it("treats balance_insufficient as definite rejection", () => {
    const err = Object.assign(new Error("Insufficient funds"), {
      type: "StripeInvalidRequestError",
      code: "balance_insufficient",
      statusCode: 400,
    });
    expect(classifyStripePayoutError(err)).toBe("definite_rejection");
  });
});

describe("payout flow edge cases", () => {
  it("reports abort_failed when undo fails after definite Stripe rejection", async () => {
    const abort = vi.fn().mockResolvedValue({
      ok: false,
      booksNeedCleanup: true,
      message: "books still show pending transfer",
    });
    const result = await runPayoutFlow(
      baseFlowDeps({
        callStripePayout: async () => {
          throw new Error("balance_insufficient");
        },
        classifyStripeError: () => "definite_rejection",
        abortPendingBooks: abort,
      })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe("stripe_abort_failed");
      expect(result.error).toContain("pending transfer");
    }
  });

  it("keeps books on uncertain Stripe errors instead of aborting", async () => {
    const abort = vi.fn();
    const mark = vi.fn();
    const result = await runPayoutFlow(
      baseFlowDeps({
        callStripePayout: async () => {
          throw new Error("timeout");
        },
        classifyStripeError: () => "uncertain",
        recoverStripePayout: async () => {
          throw new Error("still down");
        },
        abortPendingBooks: abort,
        markReconcilePending: mark,
      })
    );
    expect(abort).not.toHaveBeenCalled();
    expect(mark).toHaveBeenCalled();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stage).toBe("stripe_uncertain");
  });

  it("recovers from uncertain errors when idempotent Stripe retry succeeds", async () => {
    const confirm = vi.fn();
    const result = await runPayoutFlow(
      baseFlowDeps({
        callStripePayout: async () => {
          throw new Error("timeout");
        },
        classifyStripeError: () => "uncertain",
        recoverStripePayout: async () => ({ id: "po_recovered" }),
        confirmBooks: confirm,
      })
    );
    expect(result.ok).toBe(true);
    expect(confirm).toHaveBeenCalled();
  });

  it("attempts webhook link when confirm fails after Stripe success", async () => {
    const link = vi.fn().mockResolvedValue({ linked: true });
    const result = await runPayoutFlow(
      baseFlowDeps({
        callStripePayout: async () => ({ id: "po_live" }),
        confirmBooks: async () => {
          throw new Error("db down");
        },
        emergencyLinkForWebhook: link,
      })
    );
    expect(link).toHaveBeenCalledWith({
      pendingStripePayoutId: pending.pendingStripePayoutId,
      transactionId: pending.transactionId,
      stripePayoutId: "po_live",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.stage).toBe("confirm");
      expect(result.webhookLinkAttempted).toBe(true);
    }
  });
});

describe("safe abort ordering", () => {
  it("marks abort_failed when transfer delete fails after tracking cancel", async () => {
    const updates: string[] = [];
    const supabase = {
      from: (table: string) => {
        if (table === "stripe_payouts") {
          return {
            update: (payload: { status: string }) => ({
              eq: async () => {
                updates.push(payload.status);
                return { error: null };
              },
            }),
          };
        }
        if (table === "transactions") {
          return {
            delete: () => ({
              eq: async () => ({ error: { message: "delete blocked" } }),
            }),
          };
        }
        throw new Error(table);
      },
    } as unknown as SupabaseClient;

    const result = await abortPendingPayoutBooks(supabase, pending);
    expect(result.ok).toBe(false);
    expect(updates).toEqual(["canceled", "abort_failed"]);
  });
});

describe("webhook lookup fallback", () => {
  it("finds tracking row via transaction reference", async () => {
    const supabase = {
      from: (table: string) => {
        if (table === "stripe_payouts") {
          return {
            select: () => ({
              eq: (col: string) => ({
                maybeSingle: async () => {
                  if (col === "stripe_payout_id") {
                    return { data: null, error: null };
                  }
                  return {
                    data: {
                      id: "row1",
                      status: "in_transit",
                      transaction_id: "tx1",
                    },
                    error: null,
                  };
                },
              }),
            }),
          };
        }
        if (table === "transactions") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: "tx1" },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(table);
      },
    } as unknown as SupabaseClient;

    const row = await findPayoutTrackingRow(supabase, "po_real");
    expect(row?.transaction_id).toBe("tx1");
  });
});

describe("emergency webhook link", () => {
  it("links when either transaction or tracking update succeeds", async () => {
    const supabase = {
      from: (table: string) => {
        if (table === "transactions") {
          return {
            update: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        }
        if (table === "stripe_payouts") {
          return {
            update: () => ({
              eq: async () => ({ error: { message: "fail" } }),
            }),
          };
        }
        throw new Error(table);
      },
    } as unknown as SupabaseClient;

    const { linked } = await emergencyLinkStripePayoutForWebhook(supabase, {
      pendingStripePayoutId: "pending:k",
      transactionId: "tx",
      stripePayoutId: "po_x",
    });
    expect(linked).toBe(true);
  });
});

describe("stripe_payouts table detection", () => {
  it("detects schema-cache missing table", () => {
    expect(
      isStripePayoutsTableMissing({
        code: "PGRST205",
        message: "Could not find stripe_payouts",
        details: "",
        hint: "",
        name: "",
      } as PostgrestError)
    ).toBe(true);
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
            maybeSingle: async () => ({
              data: handlers.selectPayout?.(),
              error: null,
            }),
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