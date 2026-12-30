import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const repair = readFileSync(
  path.resolve(__dirname, "../../supabase/repair/20261229_reconcile_history.sql"),
  "utf8"
);
const security = readFileSync(
  path.resolve(
    __dirname,
    "../../supabase/migrations/20261230010000_security_notify_staff_and_payout_rls.sql"
  ),
  "utf8"
);
const performance = readFileSync(
  path.resolve(
    __dirname,
    "../../supabase/migrations/20261230020000_performance_fk_indexes_and_rls.sql"
  ),
  "utf8"
);

describe("history repair script", () => {
  it("only writes supabase_migrations and is idempotent", () => {
    expect(repair).toMatch(/on conflict \(version\) do nothing/i);
    expect(repair).not.toMatch(/\b(insert|update|delete)\b[\s\S]*\bpublic\./i);
    expect(repair).toContain("20261203010000");
    expect(repair).toContain("20261229010000");
    expect(repair).toContain("20260912010000");
  });
});

describe("security migration", () => {
  it("retargets stripe_payouts policies to authenticated", () => {
    expect(security).toMatch(
      /create policy "Staff read stripe_payouts"[\s\S]*to authenticated/
    );
    expect(security).toMatch(
      /create policy "Owners insert stripe_payouts"[\s\S]*to authenticated/
    );
    expect(security).toMatch(
      /create policy "Staff update stripe_payouts"[\s\S]*to authenticated/
    );
  });

  it("rejects unauthenticated notify_staff callers via auth.uid()", () => {
    expect(security).toMatch(/if v_uid is null then/);
    expect(security).toMatch(/v_jwt_role is distinct from 'service_role'/);
    expect(security).not.toMatch(/current_user not in/);
  });
});

describe("performance migration", () => {
  it("adds covering indexes and wraps auth.uid()", () => {
    expect(performance).toMatch(/invoice_line_items_invoice_id_idx/);
    expect(performance).toMatch(/transactions_invoice_id_idx/);
    expect(performance).toMatch(/\(select auth\.uid\(\)\)/);
    expect(performance).not.toMatch(/drop index/i);
  });

  it("locks profile role changes without subquerying profiles", () => {
    expect(performance).toMatch(
      /role = \(select public\.current_user_role\(\)\)/
    );
    expect(performance).not.toMatch(
      /select p\.role\s+from public\.profiles p/
    );
  });
});
