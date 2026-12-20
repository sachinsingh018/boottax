import { NextResponse } from "next/server";
import { handleFitRequest } from "@/lib/fit.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  let searchParams: URLSearchParams;
  try {
    searchParams = new URL(request.url).searchParams;
  } catch {
    return NextResponse.json(
      {
        state: "invalid",
        reason: "Malformed request URL.",
      },
      { status: 400, headers: NO_STORE }
    );
  }
  const outcome = await handleFitRequest(searchParams);
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: NO_STORE,
  });
}
