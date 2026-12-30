import { afterEach, describe, expect, it } from "vitest";
import { getMcpOAuthSigningSecret, OAuthError } from "@/lib/mcp/oauth";

const ORIGINAL = {
  MCP_OAUTH_SECRET: process.env.MCP_OAUTH_SECRET,
  OAUTH_SECRET: process.env.OAUTH_SECRET,
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  VERCEL_ENV: process.env.VERCEL_ENV,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(ORIGINAL)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => {
  restoreEnv();
});

describe("MCP OAuth signing secret", () => {
  it("requires MCP_OAUTH_SECRET in production and fails closed", () => {
    process.env.VERCEL_ENV = "production";
    delete process.env.MCP_OAUTH_SECRET;
    process.env.OAUTH_SECRET = "o".repeat(32);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "s".repeat(40);

    expect(() => getMcpOAuthSigningSecret()).toThrow(OAuthError);
    expect(() => getMcpOAuthSigningSecret()).toThrow(
      /MCP_OAUTH_SECRET is required in production/
    );
  });

  it("rejects a short MCP_OAUTH_SECRET in production", () => {
    process.env.VERCEL_ENV = "production";
    process.env.MCP_OAUTH_SECRET = "too-short";
    expect(() => getMcpOAuthSigningSecret()).toThrow(
      /at least 32 characters/
    );
  });

  it("uses MCP_OAUTH_SECRET in production when it is long enough", () => {
    process.env.VERCEL_ENV = "production";
    process.env.MCP_OAUTH_SECRET = "p".repeat(32);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "s".repeat(40);
    expect(getMcpOAuthSigningSecret()).toBe("p".repeat(32));
  });

  it("allows a development fallback when MCP_OAUTH_SECRET is unset", () => {
    process.env.VERCEL_ENV = "development";
    delete process.env.MCP_OAUTH_SECRET;
    delete process.env.OAUTH_SECRET;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(getMcpOAuthSigningSecret()).toBe(
      "local-development-mcp-oauth-secret-change-me"
    );
  });
});
