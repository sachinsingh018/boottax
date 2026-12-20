import { NextResponse } from "next/server";
import { handleOptimizeExportRequest } from "@/lib/optimization.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  if (process.env.ENABLE_NPM_OPTIMIZER !== "true") {
    return NextResponse.json(
      {
        state: "disabled",
        message: "Experimental npm optimizer is disabled.",
      },
      { status: 404, headers: NO_STORE }
    );
  }
  const outcome = await handleOptimizeExportRequest(request);
  const headers = {
    ...NO_STORE,
    ...(outcome.headers ?? {}),
  };
  if (outcome.body instanceof Uint8Array) {
    return new Response(outcome.body.slice(), {
      status: outcome.status,
      headers,
    });
  }
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers,
  });
}
