// scripts/seed-demos.ts
// Post-deploy seeder for the pre-seeded demo pills (sequential: Luxor Starter
// tier allows only 5 concurrent sandboxes, so never profile in parallel).
// Usage: npm run seed:demos            (local dev server)
//        SEED_TARGET_URL=https://<prod-domain> npm run seed:demos
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { formatBytes, formatDepCount, formatDuration } from "../lib/format";
import { DEMO_PACKAGES, type ProfileJsonResponse } from "../lib/types";

/** Native `.env.local` loading; real environment variables always win. */
function loadDotEnvLocal(): void {
  const envPath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  process.loadEnvFile(envPath);
}

/** Hosts where plain HTTP cannot carry the agent secret off the machine. */
const LOOPBACK_HOSTS: Record<string, true> = {
  localhost: true,
  "127.0.0.1": true,
  "[::1]": true,
  "::1": true,
};

function fail(message: string): never {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

function parseSeedTarget(
  raw: string
): { origin: string; secure: boolean } | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return {
    // `.origin` drops any path/query a user pasted, so the seeder can never be
    // pointed at an attacker-chosen path on the deployment host.
    origin: parsed.origin,
    // The agent secret travels in a request header: plain HTTP is only safe
    // against loopback, everything else must be https.
    secure:
      parsed.protocol === "https:" ||
      Object.hasOwn(LOOPBACK_HOSTS, parsed.hostname.toLowerCase()),
  };
}

/** Fixed diagnostics keyed by HTTP status; never echoes remote response content. */
function describeFailure(status: number, hasJsonBody: boolean): string {
  if (status === 400) return "Invalid package spec rejected by the API.";
  if (status === 404) return "Package not found on the registry.";
  if (status === 429) {
    return "Rate limited (6 uncached runs per 10 minutes); set BOOTTAX_AGENT_SECRET.";
  }
  if (status >= 500) {
    return "Server error while profiling; check the Vercel function logs.";
  }
  if (!hasJsonBody) return "Non-JSON response (proxy or platform error page).";
  return "Unexpected response shape (expected ProfileJsonResponse).";
}

async function main(): Promise<void> {
  loadDotEnvLocal();

  const rawTarget = (
    process.env.SEED_TARGET_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "http://localhost:3000"
  ).trim();

  const target = parseSeedTarget(rawTarget);
  if (!target) {
    // Fixed text only: never echo the configured URL back to the console.
    fail(
      "SEED_TARGET_URL/NEXT_PUBLIC_SITE_URL must be an absolute http:// or https:// origin."
    );
  }
  const { origin: targetOrigin, secure: targetIsSecure } = target;

  const secret = process.env.BOOTTAX_AGENT_SECRET?.trim() || "";
  if (!secret) {
    console.warn(
      "WARN: BOOTTAX_AGENT_SECRET is empty; seeding may hit the 6-run IP rate limit."
    );
  } else if (!targetIsSecure) {
    fail(
      "Refusing to send BOOTTAX_AGENT_SECRET over plain HTTP to a non-loopback host. Use an https:// SEED_TARGET_URL."
    );
  }

  console.log(
    `Seeding ${DEMO_PACKAGES.length} demo packages against ${targetOrigin}/api/profile\n`
  );

  let failures = 0;
  // Strictly sequential: each POST boots a Luxor microVM and holds it until the
  // receipt is persisted, so parallel requests would exhaust the sandbox quota.
  for (const demo of DEMO_PACKAGES) {
    process.stdout.write(`Profiling ${demo.ecosystem}:${demo.pkg} ... `);
    try {
      const res = await fetch(`${targetOrigin}/api/profile`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(secret ? { "x-boottax-agent-secret": secret } : {}),
        },
        body: JSON.stringify({ ecosystem: demo.ecosystem, pkg: demo.pkg }),
        // Never follow redirects: a 30x would replay the secret header to
        // whatever host the redirect names.
        redirect: "error",
        signal: AbortSignal.timeout(90_000),
      });

      const rawBody = await res.text();
      let data: ProfileJsonResponse | null = null;
      try {
        data = JSON.parse(rawBody) as ProfileJsonResponse;
      } catch {
        data = null;
      }

      if (!res.ok || !data?.ok || !data.receipt) {
        failures += 1;
        // Status + fixed text only: remote error bodies and proxy pages can
        // echo the request headers (including the agent secret) back to us.
        console.log(
          `FAIL (${res.status}): ${describeFailure(res.status, data !== null)}`
        );
        continue;
      }

      const r = data.receipt;
      console.log(
        `OK [${r.status}] ${formatBytes(r.diskBytes)} | ${formatDepCount(
          r.depCount,
          r.status
        )} | ${formatDuration(r.installMs)} | ${r.verdict} | ${targetOrigin}/r/${r.id}`
      );
    } catch (err) {
      failures += 1;
      // Fixed text only: undici errors can embed the request URL and headers.
      const timedOut = err instanceof Error && err.name === "TimeoutError";
      console.log(
        timedOut
          ? "ERROR: request timed out after 90s."
          : "ERROR: request failed (network error or refused redirect)."
      );
    }
  }

  if (failures > 0) {
    console.error(`\nSeeding completed with ${failures} failure(s).`);
    process.exit(1);
  }
  console.log(
    `\nAll ${DEMO_PACKAGES.length} demo pills cached in Upstash Redis and ready for instant clicks.`
  );
}

void main().catch(() => {
  fail("Unexpected seeder error.");
});
