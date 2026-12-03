import { NextRequest, NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/auth/profile";
import { createClient } from "@/lib/supabase/server";
import { checkRateLimit } from "@/lib/mcp/rateLimit";
import { createStripePayout } from "@/lib/stripe/payout-create";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const profile = await getCurrentProfile();
  if (!profile) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (profile.role !== "owner") {
    return NextResponse.json(
      { error: "Only the workspace owner can trigger a Stripe payout." },
      { status: 403 }
    );
  }

  const rate = checkRateLimit(
    `stripe-payout-create:${profile.id}`,
    3,
    15 * 60 * 1000
  );
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many payout attempts. Try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSeconds) },
      }
    );
  }

  let body: {
    expectedAvailableCents?: number;
    liveConfirmation?: string;
    idempotencyKey?: string;
    checkingAccountId?: string;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const expectedAvailableCents = Number(body.expectedAvailableCents);
  if (!Number.isFinite(expectedAvailableCents) || expectedAvailableCents <= 0) {
    return NextResponse.json(
      { error: "expectedAvailableCents is required." },
      { status: 400 }
    );
  }

  const idempotencyKey = String(body.idempotencyKey || "").trim();
  if (!idempotencyKey || idempotencyKey.length > 255) {
    return NextResponse.json(
      { error: "idempotencyKey is required (max 255 chars)." },
      { status: 400 }
    );
  }

  const supabase = await createClient();
  const result = await createStripePayout({
    supabase,
    ownerId: profile.id,
    expectedAvailableCents,
    liveConfirmation: body.liveConfirmation,
    idempotencyKey,
    checkingAccountId: body.checkingAccountId,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        code: result.code,
        recovery: result.recovery,
      },
      { status: result.status }
    );
  }

  return NextResponse.json({
    ok: true,
    payoutId: result.payoutId,
    amountCents: result.amountCents,
    transactionId: result.transactionId,
  });
}