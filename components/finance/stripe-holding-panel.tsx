"use client";

import * as React from "react";
import { Loader2, RefreshCw, Wallet } from "lucide-react";
import { toast } from "sonner";
import { formatCurrency } from "@/lib/format";
import { formatCentsToDollars } from "@/lib/stripe/payout-validation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/ui/confirm-dialog";

type BalancePayload = {
  ok: boolean;
  liveMode: boolean;
  configured: boolean;
  availableCents: number;
  pendingCents: number;
  ledgerCents: number;
  ledgerMatch: boolean;
  defaultBank: { bankName: string | null; last4: string | null } | null;
  openPayouts: Array<{
    id: string;
    amountCents: number;
    status: string;
  }>;
  appOpenPayout: boolean;
  payoutTrackingAvailable?: boolean;
  canPayout: boolean;
};

function centsToDollars(cents: number) {
  return cents / 100;
}

export function StripeHoldingPanel({ className }: { className?: string }) {
  const confirm = useConfirm();
  const [data, setData] = React.useState<BalancePayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [payoutOpen, setPayoutOpen] = React.useState(false);
  const [liveConfirmation, setLiveConfirmation] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [snapshotCents, setSnapshotCents] = React.useState(0);

  const load = React.useCallback(async (silent?: boolean) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await fetch("/api/stripe/balance", { cache: "no-store" });
      const json = (await res.json()) as BalancePayload & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || "Could not load Stripe balance");
      }
      setData(json);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Load failed";
      if (!silent) toast.error(message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function beginPayout() {
    if (!data?.canPayout) return;
    if (data.availableCents <= 0) {
      toast.error("No available Stripe balance to pay out.");
      return;
    }
    if (data.appOpenPayout || data.openPayouts.length > 0) {
      toast.error("A payout is already in transit.");
      return;
    }

    const amountLabel = formatCurrency(centsToDollars(data.availableCents));
    const bankLabel = data.defaultBank?.last4
      ? `${data.defaultBank.bankName ?? "Bank"} ···· ${data.defaultBank.last4}`
      : "your bank account on file with Stripe";

    const ok = await confirm({
      title: "Pay out full available balance?",
      description: `${amountLabel} will be sent to ${bankLabel}. Pending funds stay in Stripe until they become available.`,
      confirmLabel: "Continue",
    });
    if (!ok) return;
    setSnapshotCents(data.availableCents);
    setLiveConfirmation("");
    setPayoutOpen(true);
  }

  async function submitPayout() {
    if (!data) return;
    setSubmitting(true);
    try {
      const idempotencyKey = `fa-payout-${snapshotCents}-${crypto.randomUUID()}`;
      const res = await fetch("/api/stripe/payout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedAvailableCents: snapshotCents,
          liveConfirmation: liveConfirmation.trim() || undefined,
          idempotencyKey,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        ok?: boolean;
        code?: string;
        recovery?: { stripePayoutId?: string };
      };
      if (!res.ok) {
        const base = json.error || "Payout failed";
        let extra = "";
        if (json.code === "payout_confirm_failed" && json.recovery?.stripePayoutId) {
          extra = ` Stripe payout ${json.recovery.stripePayoutId} may need manual reconciliation.`;
        } else if (json.code === "payout_abort_failed") {
          extra =
            " Your books may still show a pending transfer — repair before trying again.";
        } else if (json.code === "stripe_outcome_unknown") {
          extra =
            " Pending books were kept until Stripe's outcome is known — do not retry payout yet.";
        }
        throw new Error(base + extra);
      }
      toast.success("Payout started — funds are in transit to your bank.");
      setPayoutOpen(false);
      await load(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Payout failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading && !data) {
    return (
      <Card className={className}>
        <CardContent className="flex h-32 items-center justify-center p-4">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  if (!data?.configured) {
    return null;
  }

  const inTransit =
    data.appOpenPayout || data.openPayouts.length > 0;
  const available = centsToDollars(data.availableCents);
  const pending = centsToDollars(data.pendingCents);
  const ledger = centsToDollars(data.ledgerCents);

  return (
    <>
      <Card className={className}>
        <CardHeader className="flex flex-row items-start justify-between gap-3 p-4 pb-2">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Wallet className="size-4 text-muted-foreground" />
              Stripe holding
            </CardTitle>
            <CardDescription className="text-xs">
              Live balance from Stripe vs your Stripe clearing ledger
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge variant={data.liveMode ? "destructive" : "secondary"}>
              {data.liveMode ? "Live" : "Test"}
            </Badge>
            <Badge variant={data.ledgerMatch ? "secondary" : "destructive"}>
              {data.ledgerMatch ? "Match" : "Off"}
            </Badge>
            {inTransit ? (
              <Badge variant="outline">In transit</Badge>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2"
              onClick={() => void load(true)}
              disabled={refreshing}
            >
              <RefreshCw
                className={refreshing ? "size-3.5 animate-spin" : "size-3.5"}
              />
              <span className="sr-only">Refresh</span>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-4 pt-0">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <p className="text-xs text-muted-foreground">Available</p>
              <p className="text-lg font-semibold tabular-nums">
                {formatCurrency(available)}
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Pending</p>
              <p className="text-lg font-semibold tabular-nums">
                {formatCurrency(pending)}
              </p>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <p className="text-xs text-muted-foreground">Ledger (Stripe acct)</p>
              <p className="text-lg font-semibold tabular-nums">
                {formatCurrency(ledger)}
              </p>
            </div>
          </div>

          {inTransit && data.openPayouts.length > 0 ? (
            <ul className="space-y-1 text-xs text-muted-foreground">
              {data.openPayouts.map((p) => (
                <li key={p.id}>
                  {formatCurrency(centsToDollars(p.amountCents))} · {p.status}
                </li>
              ))}
            </ul>
          ) : null}

          {data.payoutTrackingAvailable === false ? (
            <p className="text-xs text-amber-800 dark:text-amber-200">
              Balances work without the payout migration; paying out is disabled
              until <code className="text-xs">stripe_payouts</code> is applied.
            </p>
          ) : data.canPayout ? (
            <Button
              type="button"
              size="sm"
              disabled={inTransit || data.availableCents <= 0}
              onClick={() => void beginPayout()}
            >
              Pay out
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground">
              Only the workspace owner can trigger payouts.
            </p>
          )}
        </CardContent>
      </Card>

      <Dialog open={payoutOpen} onOpenChange={setPayoutOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm Stripe payout</DialogTitle>
            <DialogDescription>
              Pay out the full available balance (
              {formatCurrency(centsToDollars(snapshotCents))}) to{" "}
              {data.defaultBank?.last4
                ? `${data.defaultBank.bankName ?? "Bank"} ···· ${data.defaultBank.last4}`
                : "your linked bank account"}
              .
            </DialogDescription>
          </DialogHeader>
          {data.liveMode ? (
            <div className="space-y-2">
              <Label htmlFor="live-confirm">
                Type LIVE or {formatCentsToDollars(snapshotCents)} to confirm
              </Label>
              <Input
                id="live-confirm"
                value={liveConfirmation}
                onChange={(e) => setLiveConfirmation(e.target.value)}
                autoComplete="off"
                placeholder="LIVE"
              />
            </div>
          ) : null}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPayoutOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void submitPayout()}
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Sending…
                </>
              ) : (
                "Create payout"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}