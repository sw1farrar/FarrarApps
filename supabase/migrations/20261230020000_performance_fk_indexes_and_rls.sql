-- Performance: covering FK indexes, auth_rls_initplan wraps, consolidate
-- overlapping permissive policies without changing who can see or do what.
-- Idempotent. Run after 20261230010000_security_notify_staff_and_payout_rls.sql.
-- Unused indexes are left in place.

-- ---------------------------------------------------------------------------
-- Covering indexes for unindexed foreign keys (advisor unindexed_foreign_keys).
-- ---------------------------------------------------------------------------

create index if not exists activity_logs_actor_id_idx
  on public.activity_logs (actor_id);
create index if not exists customer_members_invited_by_idx
  on public.customer_members (invited_by);
create index if not exists customers_created_by_idx
  on public.customers (created_by);
create index if not exists invoice_line_items_invoice_id_idx
  on public.invoice_line_items (invoice_id);
create index if not exists invoice_payment_links_created_by_idx
  on public.invoice_payment_links (created_by);
create index if not exists invoice_payment_links_customer_id_idx
  on public.invoice_payment_links (customer_id);
create index if not exists invoices_created_by_idx
  on public.invoices (created_by);
create index if not exists invoices_project_id_idx
  on public.invoices (project_id);
create index if not exists portal_invites_invited_by_idx
  on public.portal_invites (invited_by);
create index if not exists project_files_project_id_idx
  on public.project_files (project_id);
create index if not exists project_files_uploaded_by_idx
  on public.project_files (uploaded_by);
create index if not exists project_messages_author_id_idx
  on public.project_messages (author_id);
create index if not exists project_milestones_project_id_idx
  on public.project_milestones (project_id);
create index if not exists project_thread_reads_user_id_idx
  on public.project_thread_reads (user_id);
create index if not exists project_threads_created_by_idx
  on public.project_threads (created_by);
create index if not exists projects_created_by_idx
  on public.projects (created_by);
create index if not exists reconciliations_started_by_idx
  on public.reconciliations (started_by);
create index if not exists staff_invites_invited_by_idx
  on public.staff_invites (invited_by);
create index if not exists stripe_invoice_payments_customer_id_idx
  on public.stripe_invoice_payments (customer_id);
create index if not exists stripe_invoice_payments_transaction_id_idx
  on public.stripe_invoice_payments (transaction_id);
create index if not exists stripe_payouts_checking_account_id_idx
  on public.stripe_payouts (checking_account_id);
create index if not exists stripe_payouts_created_by_idx
  on public.stripe_payouts (created_by);
create index if not exists stripe_payouts_stripe_account_id_idx
  on public.stripe_payouts (stripe_account_id);
create index if not exists stripe_payouts_transaction_id_idx
  on public.stripe_payouts (transaction_id);
create index if not exists transactions_category_id_idx
  on public.transactions (category_id);
create index if not exists transactions_created_by_idx
  on public.transactions (created_by);
create index if not exists transactions_customer_id_idx
  on public.transactions (customer_id);
create index if not exists transactions_invoice_id_idx
  on public.transactions (invoice_id);
create index if not exists transactions_project_id_idx
  on public.transactions (project_id);
create index if not exists transactions_reconciled_by_idx
  on public.transactions (reconciled_by);

-- ---------------------------------------------------------------------------
-- profiles: merge SELECT and UPDATE pairs; wrap auth.uid().
-- ---------------------------------------------------------------------------

drop policy if exists "Users can view own profile" on public.profiles;
drop policy if exists "Staff and owners can view all profiles" on public.profiles;
drop policy if exists "Users read profiles" on public.profiles;
create policy "Users read profiles"
  on public.profiles
  for select
  to authenticated
  using (
    (select auth.uid()) = id
    or (select public.is_staff_or_owner())
  );

drop policy if exists "Users can update own profile" on public.profiles;
drop policy if exists "Owners can update any profile" on public.profiles;
drop policy if exists "Users update profiles" on public.profiles;
-- WITH CHECK must not subquery public.profiles. The merged SELECT policy
-- "Users read profiles" calls is_staff_or_owner(), and a profiles subquery
-- here re-enters that SELECT policy and raises 42P17 infinite recursion on
-- every UPDATE. current_user_role() is SECURITY DEFINER and returns the
-- stored role without applying profiles RLS, so non-owners still cannot
-- change role or id, and owners can still edit any profile.
create policy "Users update profiles"
  on public.profiles
  for update
  to authenticated
  using (
    (select public.current_user_role()) = 'owner'
    or (select auth.uid()) = id
  )
  with check (
    (select public.current_user_role()) = 'owner'
    or (
      (select auth.uid()) = id
      and role = (select public.current_user_role())
    )
  );

-- ---------------------------------------------------------------------------
-- customers: drop redundant portal_user_id SELECT; merge staff + client.
-- Split staff ALL so UPDATE can include the email-claim path.
-- ---------------------------------------------------------------------------

drop policy if exists "Clients read own customer" on public.customers;
drop policy if exists "Clients read own customers" on public.customers;
drop policy if exists "Staff full access customers" on public.customers;
drop policy if exists "Clients can claim customer by email" on public.customers;
drop policy if exists "Users read customers" on public.customers;
drop policy if exists "Staff insert customers" on public.customers;
drop policy if exists "Users update customers" on public.customers;
drop policy if exists "Staff delete customers" on public.customers;

create policy "Users read customers"
  on public.customers
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or public.client_owns_customer(id)
  );

create policy "Staff insert customers"
  on public.customers
  for insert
  to authenticated
  with check ((select public.is_staff_or_owner()));

create policy "Users update customers"
  on public.customers
  for update
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or (
      portal_user_id is null
      and email is not null
      and lower(email) = lower(coalesce((select auth.jwt() ->> 'email'), ''))
    )
  )
  with check (
    (select public.is_staff_or_owner())
    or (
      portal_user_id = (select auth.uid())
      and email is not null
      and lower(email) = lower(coalesce((select auth.jwt() ->> 'email'), ''))
    )
  );

create policy "Staff delete customers"
  on public.customers
  for delete
  to authenticated
  using ((select public.is_staff_or_owner()));

-- ---------------------------------------------------------------------------
-- notifications
-- ---------------------------------------------------------------------------

drop policy if exists "Users read own notifications" on public.notifications;
create policy "Users read own notifications"
  on public.notifications
  for select
  to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "Users update own notifications" on public.notifications;
create policy "Users update own notifications"
  on public.notifications
  for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Own-row tables flagged auth_rls_initplan
-- ---------------------------------------------------------------------------

drop policy if exists "Users manage own trusted devices" on public.trusted_devices;
create policy "Users manage own trusted devices"
  on public.trusted_devices
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage own device challenges" on public.device_challenges;
create policy "Users manage own device challenges"
  on public.device_challenges
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users manage own saved views" on public.saved_views;
create policy "Users manage own saved views"
  on public.saved_views
  for all
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "Access project_thread_reads" on public.project_thread_reads;
create policy "Access project_thread_reads"
  on public.project_thread_reads
  for all
  to authenticated
  using (
    user_id = (select auth.uid())
    and public.can_access_thread(thread_id)
  )
  with check (
    user_id = (select auth.uid())
    and public.can_access_thread(thread_id)
  );

drop policy if exists "Users select own email change requests" on public.email_change_requests;
create policy "Users select own email change requests"
  on public.email_change_requests
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own email change requests" on public.email_change_requests;
create policy "Users insert own email change requests"
  on public.email_change_requests
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users update own email change requests" on public.email_change_requests;
create policy "Users update own email change requests"
  on public.email_change_requests
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- project_messages: wrap auth.uid(); access rules unchanged
-- ---------------------------------------------------------------------------

drop policy if exists "Insert project_messages" on public.project_messages;
create policy "Insert project_messages"
  on public.project_messages
  for insert
  to authenticated
  with check (
    public.can_access_thread(thread_id)
    and author_id = (select auth.uid())
  );

drop policy if exists "Update own project_messages" on public.project_messages;
create policy "Update own project_messages"
  on public.project_messages
  for update
  to authenticated
  using (
    author_id = (select auth.uid())
    and public.can_access_thread(thread_id)
  )
  with check (
    author_id = (select auth.uid())
    and public.can_access_thread(thread_id)
  );

drop policy if exists "Delete project_messages" on public.project_messages;
create policy "Delete project_messages"
  on public.project_messages
  for delete
  to authenticated
  using (
    public.can_access_thread(thread_id)
    and (
      author_id = (select auth.uid())
      or (select public.is_staff_or_owner())
    )
  );

-- invoice_payment_links / reconciliations were rewritten in the security
-- migration with (select ...) already. Recreate idempotently in case this
-- file is applied alone after a partial run.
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

-- ---------------------------------------------------------------------------
-- Consolidate staff ALL + client SELECT/INSERT/DELETE overlaps
-- ---------------------------------------------------------------------------

drop policy if exists "Staff full access customer_members" on public.customer_members;
drop policy if exists "Members read customer_members" on public.customer_members;
drop policy if exists "Company admins manage customer_members" on public.customer_members;
drop policy if exists "Users read customer_members" on public.customer_members;
drop policy if exists "Staff insert customer_members" on public.customer_members;
drop policy if exists "Staff update customer_members" on public.customer_members;
drop policy if exists "Users delete customer_members" on public.customer_members;

create policy "Users read customer_members"
  on public.customer_members
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or public.client_owns_customer(customer_id)
  );

create policy "Staff insert customer_members"
  on public.customer_members
  for insert
  to authenticated
  with check ((select public.is_staff_or_owner()));

create policy "Staff update customer_members"
  on public.customer_members
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

create policy "Users delete customer_members"
  on public.customer_members
  for delete
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or public.is_customer_company_admin(customer_id)
  );

drop policy if exists "Staff full access line items" on public.invoice_line_items;
drop policy if exists "Clients read own line items" on public.invoice_line_items;
drop policy if exists "Users read invoice line items" on public.invoice_line_items;
drop policy if exists "Staff insert invoice line items" on public.invoice_line_items;
drop policy if exists "Staff update invoice line items" on public.invoice_line_items;
drop policy if exists "Staff delete invoice line items" on public.invoice_line_items;

create policy "Users read invoice line items"
  on public.invoice_line_items
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or exists (
      select 1 from public.invoices i
      where i.id = invoice_line_items.invoice_id
        and public.client_owns_customer(i.customer_id)
    )
  );

create policy "Staff insert invoice line items"
  on public.invoice_line_items
  for insert
  to authenticated
  with check ((select public.is_staff_or_owner()));

create policy "Staff update invoice line items"
  on public.invoice_line_items
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

create policy "Staff delete invoice line items"
  on public.invoice_line_items
  for delete
  to authenticated
  using ((select public.is_staff_or_owner()));

drop policy if exists "Staff full access invoices" on public.invoices;
drop policy if exists "Clients read own invoices" on public.invoices;
drop policy if exists "Users read invoices" on public.invoices;
drop policy if exists "Staff insert invoices" on public.invoices;
drop policy if exists "Staff update invoices" on public.invoices;
drop policy if exists "Staff delete invoices" on public.invoices;

create policy "Users read invoices"
  on public.invoices
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or public.client_owns_customer(customer_id)
  );

create policy "Staff insert invoices"
  on public.invoices
  for insert
  to authenticated
  with check ((select public.is_staff_or_owner()));

create policy "Staff update invoices"
  on public.invoices
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

create policy "Staff delete invoices"
  on public.invoices
  for delete
  to authenticated
  using ((select public.is_staff_or_owner()));

-- Staff manage portal invites is a subset of Company admins manage
-- (that policy already includes is_staff_or_owner()).
drop policy if exists "Staff manage portal invites" on public.portal_invites;

drop policy if exists "Staff full access project_files" on public.project_files;
drop policy if exists "Clients read own project_files" on public.project_files;
drop policy if exists "Clients insert own project_files" on public.project_files;
drop policy if exists "Users read project_files" on public.project_files;
drop policy if exists "Users insert project_files" on public.project_files;
drop policy if exists "Staff update project_files" on public.project_files;
drop policy if exists "Staff delete project_files" on public.project_files;

create policy "Users read project_files"
  on public.project_files
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or exists (
      select 1 from public.projects p
      where p.id = project_files.project_id
        and public.client_owns_customer(p.customer_id)
    )
  );

create policy "Users insert project_files"
  on public.project_files
  for insert
  to authenticated
  with check (
    (select public.is_staff_or_owner())
    or exists (
      select 1 from public.projects p
      where p.id = project_files.project_id
        and public.client_owns_customer(p.customer_id)
    )
  );

create policy "Staff update project_files"
  on public.project_files
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

create policy "Staff delete project_files"
  on public.project_files
  for delete
  to authenticated
  using ((select public.is_staff_or_owner()));

drop policy if exists "Staff full access milestones" on public.project_milestones;
drop policy if exists "Clients read own milestones" on public.project_milestones;
drop policy if exists "Users read project_milestones" on public.project_milestones;
drop policy if exists "Staff insert project_milestones" on public.project_milestones;
drop policy if exists "Staff update project_milestones" on public.project_milestones;
drop policy if exists "Staff delete project_milestones" on public.project_milestones;

create policy "Users read project_milestones"
  on public.project_milestones
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or exists (
      select 1 from public.projects p
      where p.id = project_milestones.project_id
        and public.client_owns_customer(p.customer_id)
    )
  );

create policy "Staff insert project_milestones"
  on public.project_milestones
  for insert
  to authenticated
  with check ((select public.is_staff_or_owner()));

create policy "Staff update project_milestones"
  on public.project_milestones
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

create policy "Staff delete project_milestones"
  on public.project_milestones
  for delete
  to authenticated
  using ((select public.is_staff_or_owner()));

drop policy if exists "Staff full access projects" on public.projects;
drop policy if exists "Clients read own projects" on public.projects;
drop policy if exists "Clients insert own projects" on public.projects;
drop policy if exists "Clients insert own project briefs" on public.projects;
drop policy if exists "Users read projects" on public.projects;
drop policy if exists "Users insert projects" on public.projects;
drop policy if exists "Staff update projects" on public.projects;
drop policy if exists "Staff delete projects" on public.projects;

create policy "Users read projects"
  on public.projects
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or public.client_owns_customer(customer_id)
  );

create policy "Users insert projects"
  on public.projects
  for insert
  to authenticated
  with check (
    (select public.is_staff_or_owner())
    or public.client_owns_customer(customer_id)
  );

create policy "Staff update projects"
  on public.projects
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

create policy "Staff delete projects"
  on public.projects
  for delete
  to authenticated
  using ((select public.is_staff_or_owner()));

drop policy if exists "Staff full access stripe_invoice_payments" on public.stripe_invoice_payments;
drop policy if exists "Clients read own stripe_invoice_payments" on public.stripe_invoice_payments;
drop policy if exists "Users read stripe_invoice_payments" on public.stripe_invoice_payments;
drop policy if exists "Staff insert stripe_invoice_payments" on public.stripe_invoice_payments;
drop policy if exists "Staff update stripe_invoice_payments" on public.stripe_invoice_payments;
drop policy if exists "Staff delete stripe_invoice_payments" on public.stripe_invoice_payments;

create policy "Users read stripe_invoice_payments"
  on public.stripe_invoice_payments
  for select
  to authenticated
  using (
    (select public.is_staff_or_owner())
    or exists (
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

create policy "Staff insert stripe_invoice_payments"
  on public.stripe_invoice_payments
  for insert
  to authenticated
  with check ((select public.is_staff_or_owner()));

create policy "Staff update stripe_invoice_payments"
  on public.stripe_invoice_payments
  for update
  to authenticated
  using ((select public.is_staff_or_owner()))
  with check ((select public.is_staff_or_owner()));

create policy "Staff delete stripe_invoice_payments"
  on public.stripe_invoice_payments
  for delete
  to authenticated
  using ((select public.is_staff_or_owner()));
