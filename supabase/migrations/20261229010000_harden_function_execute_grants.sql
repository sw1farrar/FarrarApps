-- Least-privilege EXECUTE grants for public functions.
--
-- Live source of truth (project rfzkzwrmvpdnbrvlhdmb, Dec 2026): Postgres still
-- grants EXECUTE to PUBLIC on most of these SECURITY DEFINER functions, so the
-- anon role can call them through PostgREST. Repo migrations are out of sync
-- with remote history; this file only changes grants and search_path.
--
-- Safe to run once by hand in the SQL editor. Idempotent: REVOKE/GRANT and
-- ALTER FUNCTION SET search_path can be reapplied.
--
-- Does not change function bodies, RLS policies, table grants, or data.
-- Trigger functions keep firing after EXECUTE is revoked from API roles;
-- PostgreSQL does not require the DML role to hold EXECUTE on a trigger
-- function. RLS helpers stay executable by authenticated because policies
-- evaluate them as the current user.
--
-- Anon EXECUTE is retained only where a signed-out flow calls the RPC:
--   * Guest invoice pay (/pay/[token], checkout-public) uses a cookieless
--     anon client for resolve_invoice_pay_token and upsert_stripe_checkout_pending.
--   * Login invite pages call get_*_invite_by_token while signed out.
--   * Portal invite set-password runs before sign-in.
-- Invite lookup and set-password also keep authenticated EXECUTE because the
-- login page uses the cookie client, which is authenticated if a session exists.
--
-- stripe_payouts policies are TO public and call current_user_role() /
-- is_staff_or_owner(). Those helpers are already not executable by anon on
-- live, and guest pay does not query stripe_payouts. This migration leaves
-- that pre-existing policy/grant mismatch unchanged.

-- Pin search_path on every SECURITY DEFINER function the advisor flagged.
-- Live definitions already set search_path; these ALTERs are idempotent.
alter function public.accept_portal_invite(text, uuid) set search_path = public;
alter function public.accept_staff_invite(text, uuid) set search_path = public;
alter function public.bump_thread_last_message() set search_path = public;
alter function public.can_access_project(uuid) set search_path = public;
alter function public.can_access_thread(uuid) set search_path = public;
alter function public.client_owns_customer(uuid) set search_path = public;
alter function public.current_user_role() set search_path = public;
alter function public.get_portal_invite_by_token(text) set search_path = public;
alter function public.get_staff_invite_by_token(text) set search_path = public;
alter function public.is_customer_company_admin(uuid) set search_path = public;
alter function public.is_staff_or_owner() set search_path = public;
alter function public.notify_project_message() set search_path = public;
alter function public.notify_staff(text, text, text) set search_path = public;
alter function public.project_unread_counts(uuid[]) set search_path = public;
alter function public.resolve_invoice_pay_token(text) set search_path = public;
alter function public.set_password_for_portal_invite(text, text)
  set search_path = public, auth, extensions;
alter function public.sync_customer_portal_user_id() set search_path = public;
alter function public.thread_unread_counts(uuid[]) set search_path = public;
alter function public.upsert_stripe_checkout_pending(text, text, text)
  set search_path = public;

-- Trigger-only helpers that are not SECURITY DEFINER, but are PUBLIC-executable.
alter function public.handle_new_user() set search_path = public;
alter function public.set_updated_at() set search_path = public;

-- ---------------------------------------------------------------------------
-- Trigger functions: not part of the API. Revoke PUBLIC/anon/authenticated.
-- ---------------------------------------------------------------------------

revoke all on function public.bump_thread_last_message() from public, anon, authenticated;
grant execute on function public.bump_thread_last_message() to service_role;

revoke all on function public.notify_project_message() from public, anon, authenticated;
grant execute on function public.notify_project_message() to service_role;

revoke all on function public.sync_customer_portal_user_id() from public, anon, authenticated;
grant execute on function public.sync_customer_portal_user_id() to service_role;

revoke all on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.handle_new_user() to service_role;

revoke all on function public.set_updated_at() from public, anon, authenticated;
grant execute on function public.set_updated_at() to service_role;

-- ---------------------------------------------------------------------------
-- RLS helpers. Policies that call these are TO authenticated, except
-- stripe_payouts (TO public; see header). Keep authenticated + service_role.
-- Nested calls from other SECURITY DEFINER helpers run as the owner.
-- ---------------------------------------------------------------------------

revoke all on function public.current_user_role() from public, anon, authenticated;
grant execute on function public.current_user_role() to authenticated, service_role;

revoke all on function public.is_staff_or_owner() from public, anon, authenticated;
grant execute on function public.is_staff_or_owner() to authenticated, service_role;

revoke all on function public.client_owns_customer(uuid) from public, anon, authenticated;
grant execute on function public.client_owns_customer(uuid) to authenticated, service_role;

revoke all on function public.is_customer_company_admin(uuid) from public, anon, authenticated;
grant execute on function public.is_customer_company_admin(uuid) to authenticated, service_role;

revoke all on function public.can_access_project(uuid) from public, anon, authenticated;
grant execute on function public.can_access_project(uuid) to authenticated, service_role;

revoke all on function public.can_access_thread(uuid) from public, anon, authenticated;
grant execute on function public.can_access_thread(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Signed-in RPCs.
-- ---------------------------------------------------------------------------

-- accept_* check auth.uid() = p_user_id, so they already fail for anon.
-- Called from login-form server actions after the browser session is established.
revoke all on function public.accept_portal_invite(text, uuid) from public, anon, authenticated;
grant execute on function public.accept_portal_invite(text, uuid) to authenticated, service_role;

revoke all on function public.accept_staff_invite(text, uuid) from public, anon, authenticated;
grant execute on function public.accept_staff_invite(text, uuid) to authenticated, service_role;

-- Staff invoice email and client portal brief submission.
revoke all on function public.notify_staff(text, text, text) from public, anon, authenticated;
grant execute on function public.notify_staff(text, text, text) to authenticated, service_role;

-- Staff project pages and the client portal unread badges.
revoke all on function public.project_unread_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.project_unread_counts(uuid[]) to authenticated, service_role;

revoke all on function public.thread_unread_counts(uuid[]) from public, anon, authenticated;
grant execute on function public.thread_unread_counts(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Signed-out flows that genuinely need anon EXECUTE.
-- ---------------------------------------------------------------------------

-- Guest /pay/[token] and checkout-public resolve the payment link with a
-- cookieless anon client. Keep anon. Also keep authenticated: a signed-in
-- visitor can open the same public pay URL, and the function is token-bound.
revoke all on function public.resolve_invoice_pay_token(text) from public, anon, authenticated;
grant execute on function public.resolve_invoice_pay_token(text) to anon, authenticated, service_role;

-- checkout-public records the pending Stripe session with the same anon client.
revoke all on function public.upsert_stripe_checkout_pending(text, text, text) from public, anon, authenticated;
grant execute on function public.upsert_stripe_checkout_pending(text, text, text) to anon, authenticated, service_role;

-- /login?portal_invite=... loads invite metadata before the visitor signs in.
-- Keep authenticated as well: the login page uses the cookie SSR client.
revoke all on function public.get_portal_invite_by_token(text) from public, anon, authenticated;
grant execute on function public.get_portal_invite_by_token(text) to anon, authenticated, service_role;

-- /login?invite=... loads staff invite metadata while signed out.
revoke all on function public.get_staff_invite_by_token(text) from public, anon, authenticated;
grant execute on function public.get_staff_invite_by_token(text) to anon, authenticated, service_role;

-- Portal invite set-password runs before sign-up/sign-in. Possession of the
-- invite token is the only authorization; keep anon, and authenticated for a
-- visitor who already has a session cookie.
revoke all on function public.set_password_for_portal_invite(text, text) from public, anon, authenticated;
grant execute on function public.set_password_for_portal_invite(text, text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Future functions in public should not be PUBLIC/anon/authenticated by default.
-- New RPCs must GRANT EXECUTE explicitly. service_role keeps the default so
-- MCP/admin clients continue to work. Safe because this app already grants
-- EXECUTE in migrations for every API function it needs.
-- ---------------------------------------------------------------------------

alter default privileges for role postgres in schema public
  revoke execute on functions from public;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;
