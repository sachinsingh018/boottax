import { NextResponse } from "next/server";
import { handleAdviceRequest } from "@/lib/advice.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  let searchParams: URLSearchParams;
  try {
    searchParams = new URL(request.url).searchParams;
  } catch {
    return NextResponse.json({ state: "invalid" }, { status: 400, headers: NO_STORE });
  }

  const outcome = await handleAdviceRequest(searchParams);
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: NO_STORE,
  });
}
