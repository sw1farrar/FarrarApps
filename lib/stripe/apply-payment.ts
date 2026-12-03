import "server-only";
import pg from "pg";
import { createAdminClient } from "@/lib/supabase/admin";
import { businessCalendarDate, formatCurrency } from "@/lib/format";
import { expireOpenCheckoutSessionsAfterPaid } from "@/lib/stripe/expire-open-sessions";
import {
  interpretConditionalTransactionClaim,
  shouldBookClearingIncome,
  stripePaymentUpsertFields,
} from "@/lib/stripe/clearing-ledger-book";

type ApplyInput = {
  invoiceId: string;
  customerId: string;
  chargeAmount?: number;
  /** @deprecated use stripeFeeAmount + customerFeeAmount — kept for callers passing estimate */
  feeAmount?: number;
  amount?: number;
  currency: string;
  checkoutSessionId?: string | null;
  paymentIntentId?: string | null;
  raw?: unknown;
  /** Income amount on Stripe clearing (balance transaction net). */
  ledgerNetAmount?: number;
  /** Actual Stripe processing fee (balance transaction). */
  stripeFeeAmount?: number;
  /** Customer pass-through line on receipts (charge − invoice). */
  customerFeeAmount?: number;
  /** When settlement is not ready yet: mark paid and log payment, skip ledger income. */
  deferLedger?: boolean;
};

function invoicePrincipal(_input: ApplyInput, invoiceTotal: number) {
  return Number(invoiceTotal) || 0;
}

function chargeTotal(input: ApplyInput, invoiceAmount: number) {
  return Number(input.chargeAmount) || Number(input.amount) || invoiceAmount;
}

function feeTotal(input: ApplyInput, charge: number, invoiceAmount: number) {
  const derived = Math.max(
    0,
    Math.round((charge - invoiceAmount) * 100) / 100
  );
  if (input.feeAmount != null && Number.isFinite(Number(input.feeAmount))) {
    const explicit = Math.max(0, Number(input.feeAmount));
    // Prefer explicit fee when > 0; if caller passed 0 but charge > principal,
    // recover fee so PDF/email match the card charge.
    if (explicit > 0) return explicit;
    if (derived > 0) return derived;
    return 0;
  }
  return derived;
}

type LockedPaymentRow = {
  id: string;
  transaction_id: string | null;
  status: string;
};

async function lockPaymentRowPg(
  client: pg.Client,
  input: ApplyInput
): Promise<LockedPaymentRow | null> {
  if (input.checkoutSessionId) {
    const { rows } = await client.query(
      `select id, transaction_id, status from stripe_invoice_payments
       where checkout_session_id = $1
       for update`,
      [input.checkoutSessionId]
    );
    return rows[0] ?? null;
  }
  if (input.paymentIntentId) {
    const { rows } = await client.query(
      `select id, transaction_id, status from stripe_invoice_payments
       where payment_intent_id = $1
       for update`,
      [input.paymentIntentId]
    );
    return rows[0] ?? null;
  }
  return null;
}

async function bookClearingIncomeOncePg(
  client: pg.Client,
  params: {
    input: ApplyInput;
    ledgerNetAmount: number;
    invoice: {
      id: string;
      invoice_number: string;
      customer_id: string;
      project_id: string | null;
    };
    invoiceAmount: number;
    chargeAmount: number;
    stripeFeeAmount: number;
    stripeAccountId: string;
    categoryId: string | null;
  }
): Promise<{ transactionId: string; created: boolean }> {
  const locked = await lockPaymentRowPg(client, params.input);
  if (!shouldBookClearingIncome(locked?.transaction_id)) {
    return { transactionId: locked!.transaction_id!, created: false };
  }

  const { rows: txRows } = await client.query(
    `insert into transactions (
       type, amount, date, description, reference,
       account_id, category_id, customer_id, project_id, invoice_id
     ) values (
       'income', $1, $2::date, $3, $4,
       $5, $6, $7, $8, $9
     ) returning id`,
    [
      params.ledgerNetAmount,
      businessCalendarDate(),
      `Stripe payment for ${params.invoice.invoice_number}`,
      params.input.paymentIntentId || params.input.checkoutSessionId || null,
      params.stripeAccountId,
      params.categoryId,
      params.invoice.customer_id,
      params.invoice.project_id,
      params.invoice.id,
    ]
  );
  const insertedId = txRows[0].id as string;

  if (params.input.checkoutSessionId) {
    const update = await client.query(
      `update stripe_invoice_payments
       set
         transaction_id = $1,
         amount = $2,
         charge_amount = $3,
         fee_amount = $4,
         status = 'succeeded',
         updated_at = now()
       where checkout_session_id = $5
         and transaction_id is null`,
      [
        insertedId,
        params.invoiceAmount,
        params.chargeAmount,
        params.stripeFeeAmount,
        params.input.checkoutSessionId,
      ]
    );
    if ((update.rowCount ?? 0) === 0) {
      await client.query(`delete from transactions where id = $1`, [insertedId]);
      const lockedAgain = await lockPaymentRowPg(client, params.input);
      if (!lockedAgain?.transaction_id) {
        throw new Error("Clearing income claim race without winner transaction");
      }
      return { transactionId: lockedAgain.transaction_id, created: false };
    }
  } else if (params.input.paymentIntentId) {
    const update = await client.query(
      `update stripe_invoice_payments
       set
         transaction_id = $1,
         amount = $2,
         charge_amount = $3,
         fee_amount = $4,
         status = 'succeeded',
         updated_at = now()
       where payment_intent_id = $5
         and transaction_id is null`,
      [
        insertedId,
        params.invoiceAmount,
        params.chargeAmount,
        params.stripeFeeAmount,
        params.input.paymentIntentId,
      ]
    );
    if ((update.rowCount ?? 0) === 0) {
      await client.query(`delete from transactions where id = $1`, [insertedId]);
      const lockedAgain = await lockPaymentRowPg(client, params.input);
      if (!lockedAgain?.transaction_id) {
        throw new Error("Clearing income claim race without winner transaction");
      }
      return { transactionId: lockedAgain.transaction_id, created: false };
    }
  }

  return { transactionId: insertedId, created: true };
}

async function upsertPaymentRowPg(
  client: pg.Client,
  input: ApplyInput,
  row: {
    invoiceId: string;
    customerId: string;
    invoiceAmount: number;
    chargeAmount: number;
    stripeFeeAmount: number;
    currency: string;
    transactionId: string | null;
    raw?: unknown;
  }
) {
  if (input.checkoutSessionId) {
    await client.query(
      `insert into stripe_invoice_payments (
         invoice_id, customer_id, checkout_session_id, payment_intent_id,
         amount, charge_amount, fee_amount, currency, status, transaction_id, raw, updated_at
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,'succeeded',$9,$10::jsonb, now())
       on conflict (checkout_session_id) do update set
         amount = excluded.amount,
         charge_amount = excluded.charge_amount,
         fee_amount = excluded.fee_amount,
         payment_intent_id = coalesce(excluded.payment_intent_id, stripe_invoice_payments.payment_intent_id),
         status = 'succeeded',
         transaction_id = coalesce(stripe_invoice_payments.transaction_id, excluded.transaction_id),
         raw = coalesce(excluded.raw, stripe_invoice_payments.raw),
         updated_at = now()`,
      [
        row.invoiceId,
        row.customerId,
        input.checkoutSessionId,
        input.paymentIntentId || null,
        row.invoiceAmount,
        row.chargeAmount,
        row.stripeFeeAmount,
        row.currency,
        row.transactionId,
        row.raw ? JSON.stringify(row.raw) : null,
      ]
    );
    return;
  }
  if (input.paymentIntentId) {
    await client.query(
      `insert into stripe_invoice_payments (
         invoice_id, customer_id, checkout_session_id, payment_intent_id,
         amount, charge_amount, fee_amount, currency, status, transaction_id, raw, updated_at
       ) values ($1,$2,null,$3,$4,$5,$6,$7,'succeeded',$8,$9::jsonb, now())
       on conflict (payment_intent_id) do update set
         amount = excluded.amount,
         charge_amount = excluded.charge_amount,
         fee_amount = excluded.fee_amount,
         status = 'succeeded',
         transaction_id = coalesce(stripe_invoice_payments.transaction_id, excluded.transaction_id),
         raw = coalesce(excluded.raw, stripe_invoice_payments.raw),
         updated_at = now()`,
      [
        row.invoiceId,
        row.customerId,
        input.paymentIntentId,
        row.invoiceAmount,
        row.chargeAmount,
        row.stripeFeeAmount,
        row.currency,
        row.transactionId,
        row.raw ? JSON.stringify(row.raw) : null,
      ]
    );
  }
}

async function reloadPaymentRowSupabase(
  supabase: ReturnType<typeof createAdminClient>,
  input: ApplyInput
): Promise<LockedPaymentRow | null> {
  if (input.checkoutSessionId) {
    const { data } = await supabase
      .from("stripe_invoice_payments")
      .select("id, transaction_id, status")
      .eq("checkout_session_id", input.checkoutSessionId)
      .maybeSingle();
    return data ?? null;
  }
  if (input.paymentIntentId) {
    const { data } = await supabase
      .from("stripe_invoice_payments")
      .select("id, transaction_id, status")
      .eq("payment_intent_id", input.paymentIntentId)
      .maybeSingle();
    return data ?? null;
  }
  return null;
}

async function bookClearingIncomeOnceSupabase(
  supabase: ReturnType<typeof createAdminClient>,
  params: {
    input: ApplyInput;
    ledgerNetAmount: number;
    invoice: {
      id: string;
      invoice_number: string;
      customer_id: string;
      project_id: string | null;
    };
    stripeAccountId: string;
    categoryId: string | null;
  }
): Promise<{ transactionId: string; created: boolean }> {
  const locked = await reloadPaymentRowSupabase(supabase, params.input);
  if (!shouldBookClearingIncome(locked?.transaction_id)) {
    return { transactionId: locked!.transaction_id!, created: false };
  }

  const { data: tx, error: txError } = await supabase
    .from("transactions")
    .insert({
      type: "income",
      amount: params.ledgerNetAmount,
      date: businessCalendarDate(),
      description: `Stripe payment for ${params.invoice.invoice_number}`,
      reference: params.input.paymentIntentId || params.input.checkoutSessionId || null,
      account_id: params.stripeAccountId,
      category_id: params.categoryId,
      customer_id: params.invoice.customer_id,
      project_id: params.invoice.project_id,
      invoice_id: params.invoice.id,
    })
    .select("id")
    .single();

  if (txError || !tx) {
    throw new Error(txError?.message || "Failed to record Stripe clearing income");
  }

  const claimColumn = params.input.checkoutSessionId
    ? "checkout_session_id"
    : params.input.paymentIntentId
      ? "payment_intent_id"
      : null;
  const claimValue =
    params.input.checkoutSessionId || params.input.paymentIntentId || null;

  if (!claimColumn || !claimValue) {
    return { transactionId: tx.id, created: true };
  }

  const { data: claimedRows, error: claimError } = await supabase
    .from("stripe_invoice_payments")
    .update({
      transaction_id: tx.id,
      updated_at: new Date().toISOString(),
    })
    .eq(claimColumn, claimValue)
    .is("transaction_id", null)
    .select("id");

  const reloaded =
    claimError || (claimedRows?.length ?? 0) === 0
      ? await reloadPaymentRowSupabase(supabase, params.input)
      : null;

  const interpreted = interpretConditionalTransactionClaim({
    updateError: Boolean(claimError),
    matchedRow: (claimedRows?.length ?? 0) > 0,
    insertedTransactionId: tx.id,
    reloadedTransactionId: reloaded?.transaction_id,
  });

  if (!interpreted.ok || interpreted.discardInserted) {
    await supabase.from("transactions").delete().eq("id", tx.id);
  }

  if (!interpreted.ok) {
    throw new Error(claimError?.message || interpreted.error);
  }

  return {
    transactionId: interpreted.transactionId,
    created: !interpreted.discardInserted,
  };
}

async function postApplySideEffects(opts: {
  invoiceId: string;
  invoiceNumber: string;
  invoiceAmount: number;
  chargeAmount: number;
  /** Customer-facing pass-through fee (charge − invoice). */
  feeAmount: number;
  paymentIntentId?: string | null;
}) {
  // Best-effort only — never block payment apply
  try {
    const connectionString = process.env.DATABASE_URL;
    if (connectionString && !connectionString.includes("YOUR_PASSWORD")) {
      const client = new pg.Client({
        connectionString,
        ssl: { rejectUnauthorized: false },
      });
      try {
        await client.connect();
        await client.query(
          `insert into activity_logs (actor_id, action, entity_type, entity_id, meta)
           values (null, 'paid', 'invoice', $1, $2::jsonb)`,
          [
            opts.invoiceId,
            JSON.stringify({
              invoice_number: opts.invoiceNumber,
              amount: opts.invoiceAmount,
              charge_amount: opts.chargeAmount,
              fee_amount: opts.feeAmount,
              source: "stripe",
              payment_intent_id: opts.paymentIntentId ?? null,
            }),
          ]
        );
        const { rows: staff } = await client.query(
          `select id from profiles where role in ('owner', 'staff')`
        );
        const body =
          opts.feeAmount > 0
            ? `${formatCurrency(opts.invoiceAmount)} via Stripe (charged ${formatCurrency(opts.chargeAmount)})`
            : `${formatCurrency(opts.invoiceAmount)} via Stripe`;
        for (const s of staff) {
          await client.query(
            `insert into notifications (user_id, title, body, href)
             values ($1, $2, $3, $4)`,
            [
              s.id,
              `Invoice ${opts.invoiceNumber} paid`,
              body,
              `/finance/invoices/${opts.invoiceId}`,
            ]
          );
        }
      } finally {
        await client.end().catch(() => undefined);
      }
    } else {
      const supabase = createAdminClient();
      await supabase.from("activity_logs").insert({
        actor_id: null,
        action: "paid",
        entity_type: "invoice",
        entity_id: opts.invoiceId,
        meta: {
          invoice_number: opts.invoiceNumber,
          amount: opts.invoiceAmount,
          charge_amount: opts.chargeAmount,
          fee_amount: opts.feeAmount,
          source: "stripe",
          payment_intent_id: opts.paymentIntentId ?? null,
        },
      });
      const { data: staff } = await supabase
        .from("profiles")
        .select("id")
        .in("role", ["owner", "staff"]);
      if (staff?.length) {
        const body =
          opts.feeAmount > 0
            ? `${formatCurrency(opts.invoiceAmount)} via Stripe (charged ${formatCurrency(opts.chargeAmount)})`
            : `${formatCurrency(opts.invoiceAmount)} via Stripe`;
        await supabase.from("notifications").insert(
          staff.map((s) => ({
            user_id: s.id,
            title: `Invoice ${opts.invoiceNumber} paid`,
            body,
            href: `/finance/invoices/${opts.invoiceId}`,
          }))
        );
      }
    }
  } catch (e) {
    console.error(
      "postApplySideEffects",
      e instanceof Error ? e.message : e
    );
  }

  const paidAt = new Date().toISOString();

  // Customer payment receipt (invoice PDF + fee breakdown)
  try {
    const { sendPaymentReceiptEmail } = await import(
      "@/lib/email/send-payment-receipt"
    );
    const receipt = await sendPaymentReceiptEmail({
      invoiceId: opts.invoiceId,
      invoiceAmount: opts.invoiceAmount,
      feeAmount: opts.feeAmount,
      chargeAmount: opts.chargeAmount,
      paidAt,
    });
    if (!receipt.ok) {
      console.error("payment receipt email", receipt.error);
    }
  } catch (e) {
    console.error(
      "payment receipt email",
      e instanceof Error ? e.message : e
    );
  }

  // Staff notification (no attachments)
  try {
    const { sendStaffPaymentNotice } = await import(
      "@/lib/email/send-staff-payment-notice"
    );
    const notice = await sendStaffPaymentNotice({
      invoiceId: opts.invoiceId,
      invoiceAmount: opts.invoiceAmount,
      feeAmount: opts.feeAmount,
      chargeAmount: opts.chargeAmount,
      paidAt,
    });
    if (!notice.ok) {
      console.error("staff payment notice", notice.error);
    }
  } catch (e) {
    console.error(
      "staff payment notice",
      e instanceof Error ? e.message : e
    );
  }

  void expireOpenCheckoutSessionsAfterPaid(opts.invoiceId);
}

/**
 * Prefer direct Postgres (DATABASE_URL) for webhook writes.
 */
type ApplySuccess = {
  ok: true;
  transactionId?: string;
  firstApply?: boolean;
  ledgerPending?: boolean;
};

async function applyViaPg(
  input: ApplyInput
): Promise<ApplySuccess | { ok: false; error: string } | null> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString || connectionString.includes("YOUR_PASSWORD")) {
    return null;
  }

  const client = new pg.Client({
    connectionString,
    ssl: { rejectUnauthorized: false },
  });

  try {
    await client.connect();
    await client.query("begin");

    // Lock invoice row to prevent concurrent double-apply
    const { rows: invRows } = await client.query(
      `select id, invoice_number, status, customer_id, project_id, total
       from invoices where id = $1 for update`,
      [input.invoiceId]
    );
    const invoice = invRows[0];
    if (!invoice) {
      await client.query("rollback");
      return { ok: false, error: "Invoice not found" };
    }

    if (
      input.customerId &&
      invoice.customer_id &&
      input.customerId !== invoice.customer_id
    ) {
      await client.query("rollback");
      return { ok: false, error: "Customer mismatch for invoice" };
    }

    let { rows: acctRows } = await client.query(
      `select id from accounts
       where type = 'stripe' and is_active = true
       order by created_at asc limit 1`
    );
    if (!acctRows[0]) {
      const created = await client.query(
        `insert into accounts (name, type, opening_balance, is_active)
         values ('Stripe', 'stripe', 0, true)
         returning id`
      );
      acctRows = created.rows;
    }
    const stripeAccountId = acctRows[0]?.id;
    if (!stripeAccountId) {
      await client.query("rollback");
      return { ok: false, error: "Could not resolve Stripe clearing account" };
    }

    const { rows: catRows } = await client.query(
      `select id from categories where type = 'income' and name = 'Client Payment' limit 1`
    );
    const categoryId = catRows[0]?.id ?? null;

    const invoiceAmount = invoicePrincipal(input, Number(invoice.total));
    const chargeAmount = chargeTotal(input, invoiceAmount);
    const customerFeeAmount =
      input.customerFeeAmount ??
      (input.feeAmount != null && input.feeAmount > 0
        ? input.feeAmount
        : feeTotal(input, chargeAmount, invoiceAmount));
    const stripeFeeAmount =
      input.stripeFeeAmount != null && Number.isFinite(input.stripeFeeAmount)
        ? Math.max(0, Number(input.stripeFeeAmount))
        : customerFeeAmount;
    const ledgerNetAmount =
      input.ledgerNetAmount != null && Number.isFinite(input.ledgerNetAmount)
        ? Number(input.ledgerNetAmount)
        : null;
    const deferLedger = Boolean(input.deferLedger);

    let lockedPayment = await lockPaymentRowPg(client, input);
    if (lockedPayment?.transaction_id) {
      await client.query("commit");
      return {
        ok: true,
        transactionId: lockedPayment.transaction_id,
        firstApply: false,
        ledgerPending: false,
      };
    }

    const paymentRowPayload = {
      invoiceId: invoice.id,
      customerId: invoice.customer_id,
      invoiceAmount,
      chargeAmount,
      stripeFeeAmount,
      currency: input.currency || "usd",
    };

    const bookParams = () => ({
      input,
      ledgerNetAmount: ledgerNetAmount!,
      invoice,
      invoiceAmount,
      chargeAmount,
      stripeFeeAmount,
      stripeAccountId,
      categoryId,
    });

    if (invoice.status === "paid") {
      await upsertPaymentRowPg(client, input, {
        ...paymentRowPayload,
        transactionId: lockedPayment?.transaction_id ?? null,
        raw: input.raw,
      });
      lockedPayment = await lockPaymentRowPg(client, input);
      if (lockedPayment?.transaction_id) {
        await client.query("commit");
        void expireOpenCheckoutSessionsAfterPaid(invoice.id);
        return {
          ok: true,
          transactionId: lockedPayment.transaction_id,
          firstApply: false,
          ledgerPending: false,
        };
      }

      if (ledgerNetAmount != null) {
        const booked = await bookClearingIncomeOncePg(client, bookParams());
        await client.query("commit");
        void expireOpenCheckoutSessionsAfterPaid(invoice.id);
        return {
          ok: true,
          transactionId: booked.transactionId,
          firstApply: false,
          ledgerPending: false,
        };
      }

      await client.query("commit");
      void expireOpenCheckoutSessionsAfterPaid(invoice.id);
      return { ok: true, firstApply: false, ledgerPending: true };
    }

    if (ledgerNetAmount == null && !deferLedger) {
      await client.query("rollback");
      return {
        ok: false,
        error:
          "Stripe balance transaction required before booking clearing ledger income",
      };
    }

    // Conditional mark paid — only one winner
    const { rows: paidRows } = await client.query(
      `update invoices
       set status = 'paid', paid_at = now(), updated_at = now()
       where id = $1 and status in ('sent', 'overdue', 'draft')
       returning id`,
      [invoice.id]
    );
    const wonPaidClaim = Boolean(paidRows[0]);

    await upsertPaymentRowPg(client, input, {
      ...paymentRowPayload,
      transactionId: null,
      raw: input.raw,
    });

    lockedPayment = await lockPaymentRowPg(client, input);
    if (lockedPayment?.transaction_id) {
      await client.query("commit");
      if (wonPaidClaim) {
        await postApplySideEffects({
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoice_number,
          invoiceAmount,
          chargeAmount,
          feeAmount: customerFeeAmount,
          paymentIntentId: input.paymentIntentId,
        });
      }
      return {
        ok: true,
        transactionId: lockedPayment.transaction_id,
        firstApply: wonPaidClaim,
        ledgerPending: false,
      };
    }

    let transactionId: string | undefined;
    if (ledgerNetAmount != null) {
      const booked = await bookClearingIncomeOncePg(client, bookParams());
      transactionId = booked.transactionId;
    }

    await client.query("commit");

    if (wonPaidClaim) {
      await postApplySideEffects({
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoice_number,
        invoiceAmount,
        chargeAmount,
        feeAmount: customerFeeAmount,
        paymentIntentId: input.paymentIntentId,
      });
    }

    return {
      ok: true,
      transactionId,
      firstApply: wonPaidClaim,
      ledgerPending: transactionId == null,
    };
  } catch (e) {
    try {
      await client.query("rollback");
    } catch {
      /* ignore */
    }
    const message = e instanceof Error ? e.message : "DB apply failed";
    console.error("applyViaPg", message);
    return { ok: false, error: message };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function upsertPaymentRowSupabase(
  supabase: ReturnType<typeof createAdminClient>,
  input: ApplyInput,
  row: {
    invoiceId: string;
    customerId: string;
    invoiceAmount: number;
    chargeAmount: number;
    stripeFeeAmount: number;
    currency: string;
    transactionId: string | null;
    raw?: unknown;
  }
) {
  const payload = stripePaymentUpsertFields({
    invoiceId: row.invoiceId,
    customerId: row.customerId,
    checkoutSessionId: input.checkoutSessionId || null,
    paymentIntentId: input.paymentIntentId || null,
    invoiceAmount: row.invoiceAmount,
    chargeAmount: row.chargeAmount,
    stripeFeeAmount: row.stripeFeeAmount,
    currency: row.currency,
    transactionId: row.transactionId,
    raw: row.raw,
    updatedAt: new Date().toISOString(),
  });
  const { error } = await supabase.from("stripe_invoice_payments").upsert(
    payload,
    {
      onConflict: input.checkoutSessionId
        ? "checkout_session_id"
        : "payment_intent_id",
      ignoreDuplicates: false,
    }
  );
  if (error) {
    console.error("stripe_invoice_payments upsert", error.message);
  }
}

async function applyViaSupabase(
  input: ApplyInput
): Promise<ApplySuccess | { ok: false; error: string }> {
  const supabase = createAdminClient();

  const { data: invoice } = await supabase
    .from("invoices")
    .select("id, invoice_number, status, customer_id, project_id, total")
    .eq("id", input.invoiceId)
    .single();

  if (!invoice) return { ok: false, error: "Invoice not found" };
  if (
    input.customerId &&
    invoice.customer_id &&
    input.customerId !== invoice.customer_id
  ) {
    return { ok: false, error: "Customer mismatch for invoice" };
  }
  let { data: stripeAccount } = await supabase
    .from("accounts")
    .select("id")
    .eq("type", "stripe")
    .eq("is_active", true)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!stripeAccount) {
    const { data: created, error: createErr } = await supabase
      .from("accounts")
      .insert({
        name: "Stripe",
        type: "stripe",
        opening_balance: 0,
        is_active: true,
      })
      .select("id")
      .single();
    if (createErr) {
      return { ok: false, error: createErr.message };
    }
    stripeAccount = created;
  }

  if (!stripeAccount?.id) {
    return { ok: false, error: "Could not resolve Stripe clearing account" };
  }

  const { data: category } = await supabase
    .from("categories")
    .select("id")
    .eq("type", "income")
    .eq("name", "Client Payment")
    .maybeSingle();

  const invoiceAmount = invoicePrincipal(input, Number(invoice.total));
  const chargeAmount = chargeTotal(input, invoiceAmount);
  const customerFeeAmount =
    input.customerFeeAmount ??
    (input.feeAmount != null && input.feeAmount > 0
      ? input.feeAmount
      : feeTotal(input, chargeAmount, invoiceAmount));
  const stripeFeeAmount =
    input.stripeFeeAmount != null && Number.isFinite(input.stripeFeeAmount)
      ? Math.max(0, Number(input.stripeFeeAmount))
      : customerFeeAmount;
  const ledgerNetAmount =
    input.ledgerNetAmount != null && Number.isFinite(input.ledgerNetAmount)
      ? Number(input.ledgerNetAmount)
      : null;
  const deferLedger = Boolean(input.deferLedger);

  let lockedPayment = await reloadPaymentRowSupabase(supabase, input);
  if (lockedPayment?.transaction_id) {
    return {
      ok: true,
      transactionId: lockedPayment.transaction_id,
      firstApply: false,
      ledgerPending: false,
    };
  }

  const paymentRowPayload = {
    invoiceId: invoice.id,
    customerId: invoice.customer_id,
    invoiceAmount,
    chargeAmount,
    stripeFeeAmount,
    currency: input.currency || "usd",
  };

  const bookParams = () => ({
    input,
    ledgerNetAmount: ledgerNetAmount!,
    invoice,
    stripeAccountId: stripeAccount.id,
    categoryId: category?.id ?? null,
  });

  if (invoice.status === "paid") {
    await upsertPaymentRowSupabase(supabase, input, {
      ...paymentRowPayload,
      transactionId: null,
      raw: input.raw,
    });
    lockedPayment = await reloadPaymentRowSupabase(supabase, input);
    if (lockedPayment?.transaction_id) {
      return {
        ok: true,
        transactionId: lockedPayment.transaction_id,
        firstApply: false,
        ledgerPending: false,
      };
    }
    if (ledgerNetAmount != null) {
      try {
        const booked = await bookClearingIncomeOnceSupabase(
          supabase,
          bookParams()
        );
        await upsertPaymentRowSupabase(supabase, input, {
          ...paymentRowPayload,
          transactionId: booked.transactionId,
          raw: input.raw,
        });
        return {
          ok: true,
          transactionId: booked.transactionId,
          firstApply: false,
          ledgerPending: false,
        };
      } catch (e) {
        return {
          ok: false,
          error: e instanceof Error ? e.message : "Failed to record payment",
        };
      }
    }
    return { ok: true, firstApply: false, ledgerPending: true };
  }

  if (ledgerNetAmount == null && !deferLedger) {
    return {
      ok: false,
      error:
        "Stripe balance transaction required before booking clearing ledger income",
    };
  }

  // Conditional paid transition
  const { data: claimed, error: claimErr } = await supabase
    .from("invoices")
    .update({
      status: "paid",
      paid_at: new Date().toISOString(),
    })
    .eq("id", invoice.id)
    .in("status", ["sent", "overdue", "draft"])
    .select("id")
    .maybeSingle();

  if (claimErr) return { ok: false, error: claimErr.message };
  const wonPaidClaim = Boolean(claimed);

  await upsertPaymentRowSupabase(supabase, input, {
    ...paymentRowPayload,
    transactionId: null,
    raw: input.raw,
  });

  lockedPayment = await reloadPaymentRowSupabase(supabase, input);
  if (lockedPayment?.transaction_id) {
    if (wonPaidClaim) {
      await postApplySideEffects({
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoice_number,
        invoiceAmount,
        chargeAmount,
        feeAmount: customerFeeAmount,
        paymentIntentId: input.paymentIntentId,
      });
    }
    return {
      ok: true,
      transactionId: lockedPayment.transaction_id,
      firstApply: wonPaidClaim,
      ledgerPending: false,
    };
  }

  let transactionId: string | undefined;
  if (ledgerNetAmount != null) {
    try {
      const booked = await bookClearingIncomeOnceSupabase(supabase, bookParams());
      transactionId = booked.transactionId;
      await upsertPaymentRowSupabase(supabase, input, {
        ...paymentRowPayload,
        transactionId: booked.transactionId,
        raw: input.raw,
      });
    } catch (e) {
      if (wonPaidClaim) {
        await supabase
          .from("invoices")
          .update({ status: "sent", paid_at: null })
          .eq("id", invoice.id)
          .eq("status", "paid");
      }
      return {
        ok: false,
        error: e instanceof Error ? e.message : "Failed to record payment",
      };
    }
  }

  if (wonPaidClaim) {
    await postApplySideEffects({
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
      invoiceAmount,
      chargeAmount,
      feeAmount: customerFeeAmount,
      paymentIntentId: input.paymentIntentId,
    });
  }

  return {
    ok: true,
    transactionId,
    firstApply: wonPaidClaim,
    ledgerPending: transactionId == null,
  };
}

export async function applyStripeInvoicePayment(
  input: ApplyInput
): Promise<ApplySuccess | { ok: false; error: string }> {
  const viaPg = await applyViaPg(input);
  if (viaPg?.ok) return viaPg;

  // Prefer Supabase service-role path when PG missing or failed
  try {
    return await applyViaSupabase(input);
  } catch (e) {
    if (viaPg && !viaPg.ok) return viaPg;
    return {
      ok: false,
      error:
        e instanceof Error
          ? e.message
          : "Payment apply failed (no DATABASE_URL and service role unavailable)",
    };
  }
}
