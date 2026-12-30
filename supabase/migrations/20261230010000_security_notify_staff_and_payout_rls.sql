-- Security: lock notify_staff, retarget stripe_payouts RLS, cheap grant hardening.
-- Idempotent. Safe to run once by hand after supabase/repair/20261229_reconcile_history.sql.
-- Does not change table data.

-- ---------------------------------------------------------------------------
-- notify_staff: authenticated clients could insert arbitrary staff notifications.
-- Keep the RPC for the two existing server-action callers:
--   * staff invoice email (lib/data/invoices.ts)
--   * client portal brief submission (lib/data/portal-briefs.ts)
-- Chosen approach: keep EXECUTE on authenticated, but authorize inside the
-- SECURITY DEFINER body. Clients cannot supply title/body/href; the function
-- builds those from the owned project. Staff keep custom text with length and
-- internal-href limits. A service-role-only move was rejected because both
-- callers already use the user session client and production brief submit
-- should not start depending on SUPABASE_SERVICE_ROLE_KEY.
-- ---------------------------------------------------------------------------

create or replace function public.notify_staff(
  p_title text,
  p_body text default null,
  p_href text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_role public.user_role;
  v_jwt_role text := coalesce(auth.jwt() ->> 'role', '');
  v_title text;
  v_body text;
  v_href text;
  v_project_id uuid;
  v_project_name text;
  v_customer_id uuid;
  v_recent int;
  v_staff_count int;
begin
  -- SECURITY DEFINER makes current_user the function owner (postgres), so a
  -- current_user check never fires. auth.uid() is null for anon/unauthenticated
  -- callers; service_role is allowed because MCP/admin clients have no uid.
  if v_uid is null then
    if v_jwt_role is distinct from 'service_role' then
      raise exception 'notify_staff requires an authenticated user';
    end if;
    v_title := btrim(coalesce(p_title, ''));
    v_body := nullif(btrim(coalesce(p_body, '')), '');
    v_href := nullif(btrim(coalesce(p_href, '')), '');
  else
    select p.role into v_role
    from public.profiles p
    where p.id = v_uid;

    if v_role in ('owner', 'staff') then
      v_title := btrim(coalesce(p_title, ''));
      v_body := nullif(btrim(coalesce(p_body, '')), '');
      v_href := nullif(btrim(coalesce(p_href, '')), '');
    elsif v_role = 'client' then
      v_href := nullif(btrim(coalesce(p_href, '')), '');
      if v_href is null
         or v_href !~* '^/projects/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'clients may only notify staff about a project brief';
      end if;

      v_project_id := substring(v_href from 11)::uuid;

      select p.name, p.customer_id
      into v_project_name, v_customer_id
      from public.projects p
      where p.id = v_project_id;

      if v_project_name is null or not public.client_owns_customer(v_customer_id) then
        raise exception 'clients may only notify staff about a project brief';
      end if;

      -- Ignore caller-supplied title/body so a client cannot phish staff.
      v_title := 'New client project brief';
      v_body := left(v_project_name, 2000);
      v_href := '/projects/' || v_project_id::text;

      select count(*) into v_staff_count
      from public.profiles
      where role in ('owner', 'staff');

      select count(*) into v_recent
      from public.notifications n
      where n.title = 'New client project brief'
        and n.href = v_href
        and n.created_at > now() - interval '10 minutes';

      if v_staff_count > 0 and v_recent >= (5 * v_staff_count) then
        raise exception 'notify_staff rate limit exceeded';
      end if;
    else
      raise exception 'notify_staff is not allowed for this role';
    end if;
  end if;

  if v_title is null or v_title = '' then
    raise exception 'notify_staff title is required';
  end if;
  if char_length(v_title) > 200 then
    raise exception 'notify_staff title is too long';
  end if;
  if char_length(coalesce(v_body, '')) > 2000 then
    raise exception 'notify_staff body is too long';
  end if;
  if v_href is not null then
    if char_length(v_href) > 300
       or v_href !~ '^/[A-Za-z0-9/_\-?=&%.]*$'
       or v_href like '//%'
       or position('://' in v_href) > 0
       or position('..' in v_href) > 0 then
      raise exception 'notify_staff href must be an internal path';
    end if;
  end if;

  insert into public.notifications (user_id, title, body, href)
  select p.id, v_title, v_body, v_href
  from public.profiles p
  where p.role in ('owner', 'staff');
end;
$$;

revoke all on function public.notify_staff(text, text, text) from public, anon, authenticated;
grant execute on function public.notify_staff(text, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- stripe_payouts policies were TO public and called current_user_role() /
-- is_staff_or_owner(). Those helpers are not executable by anon. Retarget to
-- authenticated; owner insert and staff read/update semantics stay the same.
-- service_role (payout API + MCP) bypasses RLS.
-- ---------------------------------------------------------------------------

drop policy if exists "Staff read stripe_payouts" on public.stripe_payouts;
create policy "Staff read stripe_payouts"
  on public.stripe_payouts
  for select
  to authenticated
  using ((select public.is_staff_or_owner()));

drop policy if exists "Owners insert stripe_payouts" on public.stripe_payouts;
create policy "Owners insert stripe_payouts"
  on public.stripe_payouts
  for insert
  to authenticated
  with check ((select public.current_user_role()) = 'owner');

drop policy if exists "Staff update stripe_payouts" on public.stripe_payouts;
create policy "Staff update stripe_payouts"
  on public.stripe_payouts
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

-- ---------------------------------------------------------------------------
-- Other TO public staff policies. Guest pay uses RPCs / service role, not
-- these tables, so retargeting to authenticated preserves row access.
-- ---------------------------------------------------------------------------

drop policy if exists "Staff full access invoice_payment_links" on public.invoice_payment_links;
create policy "Staff full access invoice_payment_links"
  on public.invoice_payment_links
  for all
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

drop policy if exists "Staff full access reconciliations" on public.reconciliations;
create policy "Staff full access reconciliations"
  on public.reconciliations
  for all
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

drop policy if exists "Staff full access reconciliation_items" on public.reconciliation_items;
create policy "Staff full access reconciliation_items"
  on public.reconciliation_items
  for all
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

drop policy if exists "Staff full access stripe_invoice_payments" on public.stripe_invoice_payments;
create policy "Staff full access stripe_invoice_payments"
  on public.stripe_invoice_payments
  for all
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

drop policy if exists "Clients read own stripe_invoice_payments" on public.stripe_invoice_payments;
create policy "Clients read own stripe_invoice_payments"
  on public.stripe_invoice_payments
  for select
  to authenticated
  using (
    exists (
      select 1 from public.customer_members m
      where m.customer_id = stripe_invoice_payments.customer_id
        and m.user_id = (select auth.uid())
    )
    or exists (
      select 1 from public.customers c
      where c.id = stripe_invoice_payments.customer_id
        and c.portal_user_id = (select auth.uid())
    )
  );

-- MCP token tables are service-role only. RLS with no policies already denies
-- anon/authenticated, but default table grants still include TRUNCATE.
revoke all on table public.mcp_access_tokens from public, anon, authenticated;
grant all on table public.mcp_access_tokens to service_role;

revoke all on table public.mcp_oauth_jtis from public, anon, authenticated;
grant all on table public.mcp_oauth_jtis to service_role;
