// app/api/receipts/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getRecentReceipts } from "@/lib/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 12;
const MAX_LIMIT = 50;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const rawLimit = request.nextUrl.searchParams.get("limit");
  const parsedLimit = rawLimit === null ? NaN : Number(rawLimit);
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(1, Math.floor(parsedLimit)), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const rawOffset = request.nextUrl.searchParams.get("offset");
  const parsedOffset = rawOffset === null ? 0 : Number(rawOffset);
  const offset = Number.isFinite(parsedOffset)
    ? Math.min(Math.max(0, Math.floor(parsedOffset)), 199)
    : 0;

  try {
    const receipts = await getRecentReceipts(limit, offset);
    return NextResponse.json(
      { ok: true, receipts },
      { headers: { "Cache-Control": "public, max-age=15, s-maxage=30" } }
    );
  } catch {
    // Fixed text only: upstream error objects may embed the REST endpoint or credentials.
    console.error("[boottax/receipts] Receipt feed unavailable.");
    return NextResponse.json(
      {
        ok: false,
        receipts: [],
        error: "Receipt feed is temporarily unavailable.",
      },
      { status: 500 }
    );
  }
}
