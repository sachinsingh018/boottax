import { NextResponse } from "next/server";
import { handleOptimizeRequest } from "@/lib/optimization.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  if (process.env.ENABLE_NPM_OPTIMIZER !== "true") {
    return NextResponse.json(
      {
        state: "disabled",
        message: "Experimental npm optimizer is disabled.",
      },
      { status: 404, headers: NO_STORE }
    );
  }
  const outcome = await handleOptimizeRequest(request);
  const headers: Record<string, string> = {
    ...NO_STORE,
    ...(outcome.headers ?? {}),
  };
  return NextResponse.json(outcome.body, {
    status: outcome.status,
    headers,
  });
}
