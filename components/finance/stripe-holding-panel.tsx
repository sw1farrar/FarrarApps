"use client";

import * as React from "react";
import { Loader2, RefreshCw, Wallet } from "lucide-react";
import { toast } from "sonner";
import { formatCurrency } from "@/lib/format";
import {
  formatOpenPayoutStatus,
  payoutDisabledReason,
  validateLiveConfirmation,
} from "@/lib/stripe/payout-validation";
import { stripeHoldingLoadErrorUi } from "@/lib/stripe/stripe-holding-load";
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
  const [data, setData] = React.useState<BalancePayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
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
      if (!json.configured) {
        setData(null);
        setLoadError(null);
        return;
      }
      setData(json);
      setLoadError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Load failed";
      setLoadError(message);
      if (!silent) toast.error(message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  function openPayoutDialog() {
    if (!data?.canPayout || data.availableCents <= 0) return;
    if (data.appOpenPayout || data.openPayouts.length > 0) return;
    setSnapshotCents(data.availableCents);
    setLiveConfirmation("");
    setPayoutOpen(true);
  }

  const liveConfirmOk = data?.liveMode
    ? validateLiveConfirmation(true, liveConfirmation, snapshotCents).ok
    : true;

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

  if (loading && !data && !loadError) {
    return (
      <Card className={className}>
        <CardContent className="flex h-32 items-center justify-center p-4">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  const loadErrorUi = stripeHoldingLoadErrorUi(loadError, Boolean(data));

  if (loadErrorUi === "error_card") {
    return (
      <Card className={className}>
        <CardHeader className="p-4 pb-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Wallet className="size-4 text-muted-foreground" />
            Stripe holding
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 p-4 pt-0">
          <p className="text-sm text-destructive">{loadError}</p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => void load()}
          >
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!data?.configured) {
    return null;
  }

  const showRefreshErrorBanner = loadErrorUi === "inline_banner";

  const inTransit = data.appOpenPayout || data.openPayouts.length > 0;
  const available = centsToDollars(data.availableCents);
  const pending = centsToDollars(data.pendingCents);
  const ledger = centsToDollars(data.ledgerCents);
  const payoutBlocked =
    inTransit || data.availableCents <= 0 || !data.canPayout;
  const disabledReason = payoutDisabledReason({
    canPayout: data.canPayout,
    payoutTrackingAvailable: data.payoutTrackingAvailable !== false,
    availableCents: data.availableCents,
    inTransit,
  });
  const snapshotAmount = formatCurrency(centsToDollars(snapshotCents));
  const bankLabel = data.defaultBank?.last4
    ? `${data.defaultBank.bankName ?? "Bank"} ···· ${data.defaultBank.last4}`
    : "your linked bank account";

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
            <Badge variant={data.liveMode ? "outline" : "secondary"}>
              {data.liveMode ? "Live" : "Test"}
            </Badge>
            <Badge variant={data.ledgerMatch ? "secondary" : "destructive"}>
              {data.ledgerMatch ? "Match" : "Off"}
            </Badge>
            {inTransit ? <Badge variant="outline">In transit</Badge> : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11 min-w-11 px-2"
              onClick={() => void load(true)}
              disabled={refreshing}
            >
              <RefreshCw
                className={refreshing ? "size-4 animate-spin" : "size-4"}
              />
              <span className="sr-only">Refresh</span>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 p-4 pt-0">
          {showRefreshErrorBanner && loadError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2">
              <p className="text-sm text-destructive">{loadError}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                onClick={() => void load()}
              >
                Retry
              </Button>
            </div>
          ) : null}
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
                  {formatCurrency(centsToDollars(p.amountCents))} ·{" "}
                  {formatOpenPayoutStatus(p.status)}
                </li>
              ))}
            </ul>
          ) : null}

          {data.payoutTrackingAvailable === false ? (
            <p className="text-xs text-amber-800 dark:text-amber-200">
              Balances still load here, but payouts aren&apos;t set up yet for
              this environment. Apply the database migration, then refresh.
            </p>
          ) : data.canPayout ? (
            <div className="space-y-1.5">
              <Button
                type="button"
                size="sm"
                className="min-h-11"
                disabled={payoutBlocked}
                onClick={openPayoutDialog}
              >
                Pay out
              </Button>
              {payoutBlocked && disabledReason ? (
                <p className="text-xs text-muted-foreground">{disabledReason}</p>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{disabledReason}</p>
          )}
        </CardContent>
      </Card>

      <Dialog open={payoutOpen} onOpenChange={setPayoutOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pay out full available balance?</DialogTitle>
            <DialogDescription>
              {snapshotAmount} will be sent to {bankLabel}. Pending funds stay in
              Stripe until they become available.
            </DialogDescription>
          </DialogHeader>
          {data.liveMode ? (
            <div className="space-y-2">
              <Label htmlFor="live-confirm">
                Type LIVE or {snapshotAmount} to confirm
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
              className="min-h-11"
              onClick={() => setPayoutOpen(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="min-h-11"
              onClick={() => void submitPayout()}
              disabled={submitting || !liveConfirmOk}
            >
              {submitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Sending…
                </>
              ) : (
                "Pay out"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}