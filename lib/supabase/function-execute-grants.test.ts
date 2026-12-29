import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATION = path.resolve(
  __dirname,
  "../../supabase/migrations/20261229010000_harden_function_execute_grants.sql"
);

/** Functions that signed-out flows must still call through PostgREST. */
export const EXPECTED_ANON_EXECUTABLE_FUNCTIONS = [
  "get_portal_invite_by_token",
  "get_staff_invite_by_token",
  "resolve_invoice_pay_token",
  "set_password_for_portal_invite",
  "upsert_stripe_checkout_pending",
] as const;

const AUTHENTICATED_ONLY_FUNCTIONS = [
  "accept_portal_invite",
  "accept_staff_invite",
  "can_access_project",
  "can_access_thread",
  "client_owns_customer",
  "current_user_role",
  "is_customer_company_admin",
  "is_staff_or_owner",
  "notify_staff",
  "project_unread_counts",
  "thread_unread_counts",
] as const;

const TRIGGER_ONLY_FUNCTIONS = [
  "bump_thread_last_message",
  "handle_new_user",
  "notify_project_message",
  "set_updated_at",
  "sync_customer_portal_user_id",
] as const;

function grantRoles(sql: string, functionName: string): string[] {
  const pattern = new RegExp(
    `grant execute on function public\\.${functionName}\\([^)]*\\) to ([^;]+);`,
    "i"
  );
  const match = sql.match(pattern);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((role) => role.trim().toLowerCase())
    .filter(Boolean);
}

describe("hardened function EXECUTE grants", () => {
  const sql = readFileSync(MIGRATION, "utf8");

  it("lists the expected anon-executable functions", () => {
    const grantedToAnon = [
      ...EXPECTED_ANON_EXECUTABLE_FUNCTIONS,
      ...AUTHENTICATED_ONLY_FUNCTIONS,
      ...TRIGGER_ONLY_FUNCTIONS,
    ].filter((name) => grantRoles(sql, name).includes("anon"));

    expect(grantedToAnon.sort()).toEqual(
      [...EXPECTED_ANON_EXECUTABLE_FUNCTIONS].sort()
    );
  });

  it("keeps RLS helpers and signed-in RPCs executable by authenticated", () => {
    for (const name of AUTHENTICATED_ONLY_FUNCTIONS) {
      expect(grantRoles(sql, name), name).toEqual(
        expect.arrayContaining(["authenticated", "service_role"])
      );
      expect(grantRoles(sql, name), name).not.toContain("anon");
    }
  });

  it("does not grant trigger functions to anon or authenticated", () => {
    for (const name of TRIGGER_ONLY_FUNCTIONS) {
      expect(grantRoles(sql, name), name).toEqual(["service_role"]);
    }
  });

  it("revokes PUBLIC execute and pins search_path", () => {
    expect(sql).toMatch(/revoke execute on functions from public/i);
    expect(sql).toMatch(
      /alter function public\.set_password_for_portal_invite\(text, text\)\s+set search_path = public, auth, extensions;/i
    );
    for (const name of [
      ...EXPECTED_ANON_EXECUTABLE_FUNCTIONS,
      ...AUTHENTICATED_ONLY_FUNCTIONS,
      ...TRIGGER_ONLY_FUNCTIONS,
    ]) {
      expect(sql, name).toMatch(
        new RegExp(
          `revoke all on function public\\.${name}\\([^)]*\\) from public, anon, authenticated;`,
          "i"
        )
      );
    }
  });
});
