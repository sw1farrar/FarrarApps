-- Tracks Stripe payouts initiated from FarrarApps and links them to ledger transfers.

create table if not exists public.stripe_payouts (
  id uuid primary key default gen_random_uuid(),
  stripe_payout_id text not null,
  amount numeric not null check (amount > 0),
  currency text not null default 'usd',
  status text not null check (
    status in (
      'pending_stripe',
      'reconcile_pending',
      'abort_failed',
      'in_transit',
      'paid',
      'failed',
      'canceled'
    )
  ),
  idempotency_key text,
  transaction_id uuid not null references public.transactions (id) on delete restrict,
  stripe_account_id uuid not null references public.accounts (id) on delete restrict,
  checking_account_id uuid not null references public.accounts (id) on delete restrict,
  expected_available_cents bigint not null,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  constraint stripe_payouts_stripe_payout_id_key unique (stripe_payout_id)
);

create unique index if not exists stripe_payouts_idempotency_key_idx
  on public.stripe_payouts (idempotency_key)
  where idempotency_key is not null;

create index if not exists stripe_payouts_status_idx
  on public.stripe_payouts (status)
  where status in (
    'in_transit',
    'pending_stripe',
    'reconcile_pending',
    'abort_failed'
  );

alter table public.stripe_payouts enable row level security;

create policy "Staff read stripe_payouts"
  on public.stripe_payouts
  for select
  using (public.is_staff_or_owner());

create policy "Owners insert stripe_payouts"
  on public.stripe_payouts
  for insert
  with check (public.current_user_role() = 'owner');

create policy "Staff update stripe_payouts"
  on public.stripe_payouts
  for update
  using (public.is_staff_or_owner())
  with check (public.is_staff_or_owner());