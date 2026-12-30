# Migration history reconciliation

Read-only comparison of `supabase/migrations` against live project `rfzkzwrmvpdnbrvlhdmb` on 2026-12-30. Live `supabase_migrations.schema_migrations` is the history source of truth; live catalogs are the object source of truth.

Nothing in this document was applied to the live database.

## Summary

| | Count |
|---|---|
| Repo migration files | 28 |
| Remote history rows before repair | 18 |
| Repo files recorded under a different MCP timestamp | 16 |
| Repo files missing from remote history | 12 |
| Remote-only history rows (no repo file) | 2 |
| Repo files whose objects are missing live | **0** |

The 12 missing history rows are the hand-applied files (duplicate address columns, reconcile/Stripe, payment links, fee passthrough, pay RPCs, email change, service date, draft invoices, MCP keys). Their tables, columns, functions, indexes, and policies are present live, so the repair script records them.

`20260713030528_add_customer_address_fields.sql` is empty in the repo. Remote recorded `add_customer_address_fields` as `20260713030546`. The actual columns live on `customers` and are also created by `20260713050000`. Both files are treated as applied.

## Repair

Run `supabase/repair/20261229_reconcile_history.sql` once in the SQL editor. It:

1. Updates the 16 MCP timestamps to the matching repo filename versions.
2. Inserts the 12 missing repo versions with `ON CONFLICT DO NOTHING`.
3. Leaves the two remote-only rows in place.

It changes nothing outside `supabase_migrations`.

After repair, `supabase migration list` should show every repo version on both Local and Remote, plus:

- `20260713034611` `portal_invite_accept_customer_name`
- `20260713035100` `portal_invite_drop_for_update`

Those two MCP follow-ups patched `accept_portal_invite` after the repo `20260713080000` file. Live `accept_portal_invite` still locks the invite row with `FOR UPDATE`. The remote history name `portal_invite_drop_for_update` does not match the live body. They are historical leftovers, not missing objects.

Then apply, in order:

1. `supabase/migrations/20261230010000_security_notify_staff_and_payout_rls.sql`
2. `supabase/migrations/20261230020000_performance_fk_indexes_and_rls.sql`

## Repo file vs remote history vs live objects

| Repo file | Recorded before repair | Remote version | Objects present live |
|---|---|---|---|
| `20260713000000_create_profiles_and_storage.sql` | yes, different version | `20260713003321` | yes (`profiles`, roles, logos/receipts/project-files buckets) |
| `20260713000001_harden_profile_functions.sql` | yes, different version | `20260713003604` | yes (`current_user_role`, `is_staff_or_owner`, profile policies) |
| `20260713010000_create_core_business_schema.sql` | yes, different version | `20260713004036` | yes (core business tables) |
| `20260713020000_portal_claim_and_notify_staff.sql` | yes, different version | `20260713005514` | yes (`notify_staff`, customer claim policy) |
| `20260713030000_trusted_devices.sql` | yes, different version | `20260713013624` (`trusted_devices_and_challenges`) | yes (`trusted_devices`, `device_challenges`) |
| `20260713030528_add_customer_address_fields.sql` | yes, different version | `20260713030546` | yes (`customers.address/city/state/zip`; file itself is empty) |
| `20260713040000_staff_invites_saved_views.sql` | yes, different version | `20260713022715` (`staff_invites_saved_views_and_invite_role`) | yes (`staff_invites`, `saved_views`) |
| `20260713050000_add_customer_address_fields.sql` | **no** | — | yes (same address columns) |
| `20260713060000_portal_invites.sql` | yes, different version | `20260713032026` | yes (`portal_invites`) |
| `20260713070000_staff_invite_honor_role.sql` | yes, different version | `20260713032221` | yes (`accept_staff_invite`) |
| `20260713080000_portal_invite_set_password.sql` | yes, different version | `20260713034531` | yes (`set_password_for_portal_invite`, invite lookup returns `customer_name`) |
| `20260713090000_customer_members_and_messaging.sql` | yes, different version | `20260713040335` | yes (`customer_members`, threads, messages, reads) |
| `20260713090100_messaging_profile_fks.sql` | yes, different version | `20260713040532` (`messaging_profile_fks_and_thread_unread`) | yes (profile FKs, `thread_unread_counts`) |
| `20260715024000_finance_transactions.sql` | yes, different version | `20260715024135` | yes (`accounts`, `categories`, `transactions`) |
| `20260715044000_public_logos_bucket.sql` | yes, different version | `20260715044759` | yes (`storage.buckets.logos.public = true`) |
| `20260716010000_finance_reconcile_stripe.sql` | **no** | — | yes (`reconciliations`, `reconciliation_items`, `stripe_invoice_payments`, `account_type.stripe`) |
| `20260717010000_project_message_edit_delete.sql` | **no** | — | yes (`project_messages.updated_at`, CRUD policies) |
| `20260718010000_invoice_payment_links.sql` | **no** | — | yes (`invoice_payment_links`) |
| `20260719010000_stripe_fee_passthrough.sql` | **no** | — | yes (`stripe_fee_percent/fixed`, `charge_amount`, `fee_amount`) |
| `20260719020000_resolve_pay_token_rpc.sql` | **no** | — | yes (`resolve_invoice_pay_token`; later superseded in place) |
| `20260719030000_harden_pay_rpcs.sql` | **no** | — | yes (token-bound `upsert_stripe_checkout_pending`, one-active-link index) |
| `20260720010000_email_change_requests.sql` | **no** | — | yes (`email_change_requests`) |
| `20260809010000_invoice_line_service_date.sql` | **no** | — | yes (`invoice_line_items.service_date`) |
| `20260809010001_pay_token_line_service_date.sql` | **no** | — | yes (pay-token payload includes `service_date`) |
| `20260809020000_invoice_draft_nullable_customer.sql` | **no** | — | yes (`invoices.customer_id` is nullable) |
| `20260912010000_mcp_api_keys.sql` | **no** | — | yes (`mcp_access_tokens`, `mcp_oauth_jtis`) |
| `20261203010000_stripe_payouts.sql` | yes, different version | `20261203054709` | yes (`stripe_payouts`) |
| `20261229010000_harden_function_execute_grants.sql` | yes, different version | `20261229222527` | yes (anon EXECUTE only on the five intended pay/invite RPCs) |

## Remote-only history

| Remote version | Name | Repo file | Notes |
|---|---|---|---|
| `20260713034611` | `portal_invite_accept_customer_name` | none | Follow-up after portal invite set-password. Live accept function exists. |
| `20260713035100` | `portal_invite_drop_for_update` | none | History name says `FOR UPDATE` was dropped, but live `accept_portal_invite` still contains `select * into inv from public.portal_invites where token = p_token for update`. |

## Missing live objects

None. Every repo migration's intended objects are present on the live database, so every unrecorded file is safe to mark applied.

## Unused indexes (left in place)

Advisor `unused_index` findings were not dropped:

- `transactions_account_idx` — leftmost prefix of `transactions_account_date_idx`, but left because the instruction was to leave unused indexes unless clearly redundant; this one is a candidate, not removed.
- `transactions_type_idx`
- `staff_invites_email_idx`
- `staff_invites_token_idx` — unique `staff_invites_token_key` already covers token lookups; left in place.
- `transactions_unreconciled_idx`
- `invoice_payment_links_invoice_idx` — unique partial `invoice_payment_links_one_active_idx` covers active invoice lookups; left in place.
- `email_change_requests_new_email_idx`
- `idx_mcp_oauth_jtis_user`
- `idx_mcp_oauth_jtis_expires`
- `idx_mcp_oauth_jtis_active`
