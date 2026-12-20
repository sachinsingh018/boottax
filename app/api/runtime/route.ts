import { NextResponse } from "next/server";
import { handleRuntimeGet, handleRuntimePost } from "@/lib/runtime.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

function disabledResponse(): NextResponse {
  return NextResponse.json(
    {
      state: "disabled",
      message:
        "Experimental runtime tax measurement is disabled. Set ENABLE_RUNTIME_TAX=true to enable.",
    },
    { status: 404, headers: NO_STORE }
  );
}

export async function GET(request: Request): Promise<Response> {
  if (process.env.ENABLE_RUNTIME_TAX !== "true") {
    return disabledResponse();
  }
  let searchParams: URLSearchParams;
  try {
    searchParams = new URL(request.url).searchParams;
  } catch {
    return NextResponse.json(
      { state: "invalid", message: "Malformed request URL." },
      { status: 400, headers: NO_STORE }
    );
  }
  const outcome = await handleRuntimeGet(searchParams);
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: { ...NO_STORE, ...(outcome.headers ?? {}) },
  });
}

export async function POST(request: Request): Promise<Response> {
  if (process.env.ENABLE_RUNTIME_TAX !== "true") {
    return disabledResponse();
  }
  const outcome = await handleRuntimePost(request);
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers: { ...NO_STORE, ...(outcome.headers ?? {}) },
  });
}
