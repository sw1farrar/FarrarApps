-- Reconcile supabase_migrations.schema_migrations with repo filenames.
-- NOT a migration. Safe to run once by hand in the SQL editor.
-- Idempotent: version UPDATEs are no-ops after the first run; INSERTs use
-- ON CONFLICT DO NOTHING. Touches only supabase_migrations.schema_migrations.
--
-- Apply BEFORE 20261230010000 and 20261230020000 if you use supabase db push /
-- migration list. Do not apply those new migrations until this repair has run,
-- otherwise the CLI will treat already-applied repo files as pending.
--
-- Live snapshot used to write this script (project rfzkzwrmvpdnbrvlhdmb,
-- 2026-12-30): 18 remote rows, 28 repo files. Every unrecorded repo file's
-- objects were confirmed present. Two remote-only MCP follow-ups have no repo
-- file and are left in place:
--   20260713034611 portal_invite_accept_customer_name
--   20260713035100 portal_invite_drop_for_update
--
-- After this script, supabase migration list should show every repo version
-- on both sides, plus those two remote-only historical rows.

begin;

-- Realign MCP-assigned timestamps to the repo filename versions.
update supabase_migrations.schema_migrations
set version = '20260713000000', name = 'create_profiles_and_storage'
where version = '20260713003321'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713000000'
  );

update supabase_migrations.schema_migrations
set version = '20260713000001', name = 'harden_profile_functions'
where version = '20260713003604'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713000001'
  );

update supabase_migrations.schema_migrations
set version = '20260713010000', name = 'create_core_business_schema'
where version = '20260713004036'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713010000'
  );

update supabase_migrations.schema_migrations
set version = '20260713020000', name = 'portal_claim_and_notify_staff'
where version = '20260713005514'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713020000'
  );

update supabase_migrations.schema_migrations
set version = '20260713030000', name = 'trusted_devices'
where version = '20260713013624'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713030000'
  );

update supabase_migrations.schema_migrations
set version = '20260713030528', name = 'add_customer_address_fields'
where version = '20260713030546'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713030528'
  );

update supabase_migrations.schema_migrations
set version = '20260713040000', name = 'staff_invites_saved_views'
where version = '20260713022715'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713040000'
  );

update supabase_migrations.schema_migrations
set version = '20260713060000', name = 'portal_invites'
where version = '20260713032026'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713060000'
  );

update supabase_migrations.schema_migrations
set version = '20260713070000', name = 'staff_invite_honor_role'
where version = '20260713032221'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713070000'
  );

update supabase_migrations.schema_migrations
set version = '20260713080000', name = 'portal_invite_set_password'
where version = '20260713034531'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713080000'
  );

update supabase_migrations.schema_migrations
set version = '20260713090000', name = 'customer_members_and_messaging'
where version = '20260713040335'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713090000'
  );

update supabase_migrations.schema_migrations
set version = '20260713090100', name = 'messaging_profile_fks'
where version = '20260713040532'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260713090100'
  );

update supabase_migrations.schema_migrations
set version = '20260715024000', name = 'finance_transactions'
where version = '20260715024135'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260715024000'
  );

update supabase_migrations.schema_migrations
set version = '20260715044000', name = 'public_logos_bucket'
where version = '20260715044759'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20260715044000'
  );

update supabase_migrations.schema_migrations
set version = '20261203010000', name = 'stripe_payouts'
where version = '20261203054709'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20261203010000'
  );

update supabase_migrations.schema_migrations
set version = '20261229010000', name = 'harden_function_execute_grants'
where version = '20261229222527'
  and not exists (
    select 1 from supabase_migrations.schema_migrations
    where version = '20261229010000'
  );

-- Record repo files that were applied by hand and never entered history.
-- Objects for every row below were confirmed present on the live database.
insert into supabase_migrations.schema_migrations (version, name)
values
  ('20260713050000', 'add_customer_address_fields'),
  ('20260716010000', 'finance_reconcile_stripe'),
  ('20260717010000', 'project_message_edit_delete'),
  ('20260718010000', 'invoice_payment_links'),
  ('20260719010000', 'stripe_fee_passthrough'),
  ('20260719020000', 'resolve_pay_token_rpc'),
  ('20260719030000', 'harden_pay_rpcs'),
  ('20260720010000', 'email_change_requests'),
  ('20260809010000', 'invoice_line_service_date'),
  ('20260809010001', 'pay_token_line_service_date'),
  ('20260809020000', 'invoice_draft_nullable_customer'),
  ('20260912010000', 'mcp_api_keys')
on conflict (version) do nothing;

commit;
