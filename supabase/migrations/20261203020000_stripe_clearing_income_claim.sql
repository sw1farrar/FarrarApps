-- Atomic link of one clearing income row per Stripe checkout / payment intent.

create or replace function public.claim_stripe_payment_transaction_id(
  p_checkout_session_id text,
  p_payment_intent_id text,
  p_transaction_id uuid
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  winner uuid;
begin
  if p_transaction_id is null then
    return null;
  end if;

  if p_checkout_session_id is not null then
    update public.stripe_invoice_payments
    set
      transaction_id = p_transaction_id,
      updated_at = now()
    where checkout_session_id = p_checkout_session_id
      and transaction_id is null;

    if found then
      return p_transaction_id;
    end if;

    select transaction_id into winner
    from public.stripe_invoice_payments
    where checkout_session_id = p_checkout_session_id;

    return winner;
  end if;

  if p_payment_intent_id is not null then
    update public.stripe_invoice_payments
    set
      transaction_id = p_transaction_id,
      updated_at = now()
    where payment_intent_id = p_payment_intent_id
      and transaction_id is null;

    if found then
      return p_transaction_id;
    end if;

    select transaction_id into winner
    from public.stripe_invoice_payments
    where payment_intent_id = p_payment_intent_id;

    return winner;
  end if;

  return p_transaction_id;
end;
$$;

revoke all on function public.claim_stripe_payment_transaction_id(text, text, uuid) from public;
grant execute on function public.claim_stripe_payment_transaction_id(text, text, uuid) to service_role;