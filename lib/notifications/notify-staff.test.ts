import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CLIENT_BRIEF_TITLE,
  isInternalNotifyHref,
  parseClientBriefProjectId,
  validateClientBriefNotifyInput,
  validateStaffNotifyInput,
} from "@/lib/notifications/notify-staff";

const MIGRATION = path.resolve(
  __dirname,
  "../../supabase/migrations/20261230010000_security_notify_staff_and_payout_rls.sql"
);

describe("notify_staff input rules", () => {
  it("accepts staff titles, bodies, and internal hrefs", () => {
    expect(
      validateStaffNotifyInput({
        title: "Invoice 1001 emailed",
        body: "Sent to billing@example.com with pay link",
        href: "/finance/invoices/11111111-1111-4111-8111-111111111111",
      })
    ).toEqual({ ok: true });
  });

  it("rejects empty titles, oversized fields, and external hrefs", () => {
    expect(validateStaffNotifyInput({ title: "   " }).ok).toBe(false);
    expect(validateStaffNotifyInput({ title: "x".repeat(201) }).ok).toBe(false);
    expect(
      validateStaffNotifyInput({ title: "Hi", body: "y".repeat(2001) }).ok
    ).toBe(false);
    expect(isInternalNotifyHref("https://evil.example/phish")).toBe(false);
    expect(isInternalNotifyHref("//evil.example")).toBe(false);
    expect(isInternalNotifyHref("/projects/../admin")).toBe(false);
    expect(isInternalNotifyHref("/finance/invoices/abc")).toBe(true);
  });

  it("allows clients to notify only through a project href", () => {
    const projectId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    expect(validateClientBriefNotifyInput({ projectId })).toEqual({
      ok: true,
      href: `/projects/${projectId}`,
    });
    expect(parseClientBriefProjectId(`/projects/${projectId}`)).toBe(projectId);
    expect(parseClientBriefProjectId("/finance/invoices/abc")).toBeNull();
    expect(validateClientBriefNotifyInput({ projectId: "not-a-uuid" }).ok).toBe(
      false
    );
  });

  it("pins the same rules in the security migration", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).toContain(CLIENT_BRIEF_TITLE);
    expect(sql).toMatch(/current_user_role\(\)/);
    expect(sql).toMatch(/client_owns_customer/);
    expect(sql).toMatch(/char_length\(v_title\) > 200/);
    expect(sql).toMatch(/char_length\(coalesce\(v_body, ''\)\) > 2000/);
    expect(sql).toMatch(/\/projects\//);
    expect(sql).toMatch(/notify_staff requires an authenticated user/);
  });
});
