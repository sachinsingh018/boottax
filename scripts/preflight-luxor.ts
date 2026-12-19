// scripts/preflight-luxor.ts
// One-command Windows 11 verification of the Luxor + Upstash + Node toolchain.
// Usage: npm run preflight   (Node >= 22.12.0, never the `luxor` CLI)
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runPreflightBinaryProbe } from "../lib/luxor";
import { pingRedis } from "../lib/redis";

/**
 * Loads `.env.local` with Node's native `process.loadEnvFile()` (Node 20.12+,
 * so no dotenv dependency and no hand-rolled parser). Real environment
 * variables always win, and values are never printed by this loader.
 */
function loadDotEnvLocal(): void {
  const envPath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) {
    console.warn(
      "WARN: .env.local not found; falling back to process environment variables."
    );
    return;
  }
  try {
    process.loadEnvFile(envPath);
  } catch {
    // Fixed text only: parser errors can quote lines from .env.local.
    console.error(
      `FAIL: Could not parse ${envPath}. Remove malformed lines (expected KEY=value) and re-run.`
    );
    process.exit(1);
  }
}

function fail(message: string): never {
  console.error(`FAIL: ${message}`);
  process.exit(1);
}

/** Matches every value shipped in `.env.local.example` without risking false positives on real credentials. */
const PLACEHOLDER_RE = /replace[-_](with|me)|change[-_]?me/i;

const LUXOR_KEY_ENV_VARS = [
  "LUXOR_API_KEY",
  "LUXOR_AUTH_TOKEN",
  "TENKI_API_KEY",
  "TENKI_AUTH_TOKEN",
] as const;

/** package.json `engines` floor; @luxorai/sandbox and Vitest 5 both require it. */
const MIN_NODE_VERSION = [22, 12, 0] as const;

async function main(): Promise<void> {
  loadDotEnvLocal();
  console.log("=== BootTax Pre-Flight Verification ===\n");

  const [nodeMajor = 0, nodeMinor = 0, nodePatch = 0] = process.versions.node
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const [minMajor, minMinor, minPatch] = MIN_NODE_VERSION;
  const nodeSupported =
    nodeMajor > minMajor ||
    (nodeMajor === minMajor &&
      (nodeMinor > minMinor ||
        (nodeMinor === minMinor && nodePatch >= minPatch)));
  console.log(`Node.js: v${process.versions.node}`);
  if (!nodeSupported) {
    fail(
      `Node.js ${MIN_NODE_VERSION.join(
        "."
      )}+ is required (package.json engines: >=22.12.0). Install Node 22.12 LTS or newer.`
    );
  }
  if (typeof process.loadEnvFile !== "function") {
    fail(
      "This Node.js build does not expose process.loadEnvFile(); upgrade to Node 22.12 or newer."
    );
  }

  // Same resolution order as lib/luxor.ts so pre-flight never rejects a
  // configuration the sandbox runner would accept.
  const keyEnvName = LUXOR_KEY_ENV_VARS.find(
    (name) => process.env[name]?.trim()
  );
  const key = (keyEnvName ? process.env[keyEnvName] ?? "" : "").trim();
  if (!keyEnvName || !key) {
    fail(
      "LUXOR_API_KEY is missing. Copy .env.local.example to .env.local and set LUXOR_API_KEY=lx_..."
    );
  }
  if (!key.startsWith("lx_") && !key.startsWith("tk_")) {
    fail(
      "LUXOR_API_KEY has an invalid format (must start with 'lx_' or 'tk_'; other values are ignored by the SDK)."
    );
  }
  if (PLACEHOLDER_RE.test(key)) {
    fail(
      "LUXOR_API_KEY is still the .env.local.example placeholder. Replace it with a real Luxor Agent Cloud key before running pre-flight."
    );
  }
  console.log(`${keyEnvName}: present (prefix valid)`);

  const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.trim() || "";
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || "";
  if (!redisUrl || !redisToken) {
    fail(
      "UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must both be set in .env.local."
    );
  }
  if (PLACEHOLDER_RE.test(redisUrl) || PLACEHOLDER_RE.test(redisToken)) {
    fail(
      "Upstash credentials are still the .env.local.example placeholders. Replace them with the REST URL and REST token from the Upstash console."
    );
  }
  let parsedRedisUrl: URL;
  try {
    parsedRedisUrl = new URL(redisUrl);
  } catch {
    fail(
      "UPSTASH_REDIS_REST_URL is not a valid URL. Copy the https:// REST endpoint from the Upstash console."
    );
  }
  if (parsedRedisUrl.protocol !== "https:" || !parsedRedisUrl.hostname) {
    fail(
      "UPSTASH_REDIS_REST_URL must be the https:// REST endpoint copied from the Upstash console."
    );
  }

  // 1. Upstash Redis ping
  try {
    const ping = await pingRedis();
    if (!ping.ok) {
      fail("Upstash Redis PING returned an unexpected response.");
    }
    console.log(`Upstash Redis: OK (${ping.latencyMs}ms)`);
  } catch {
    // Fixed text only: SDK/Upstash errors can embed the REST URL or token.
    fail(
      "Upstash Redis ping failed. Verify UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN against the Upstash console."
    );
  }

  // 2. Luxor Sandbox create -> binary probe -> explicit close()
  try {
    console.log("Booting disposable Luxor Linux microVM...");
    const report = await runPreflightBinaryProbe();
    console.log(
      `Luxor VM: ${
        report.ok ? "OK" : "MISSING REQUIRED BINARIES"
      } (boot=${report.sandboxBootMs}ms, exec=${report.execMs}ms)`
    );
    console.log(`Guest Kernel: ${report.kernel} | User: ${report.user}`);
    console.table(
      Object.entries(report.binaries).map(([binary, version]) => ({
        binary,
        status: version ? "OK" : "MISSING",
        version: version ?? "—",
      }))
    );

    if (!report.ok) {
      fail(
        "One or more required v1 binaries (node/npm/du/timeout/base64) are missing."
      );
    }

    if (!report.binaries.uv) {
      console.warn(
        "NOTE (v2): `uv` not found on base image; v2 PyPI probe falls back to `python3 -m venv` + pip unless you bake `uv` into a Luxor snapshot."
      );
    }
    if (!report.binaries.strace && !report.binaries.tcpdump) {
      console.warn(
        "NOTE (v2): Neither `strace` nor `tcpdump` found on base image; install via `sudo apt-get update && sudo apt-get install -y strace tcpdump` inside a Luxor snapshot before enabling ENABLE_EGRESS_TRACE_V2."
      );
    }

    console.log("\nPRE-FLIGHT PASSED. Session closed cleanly.");
  } catch {
    // Fixed text only: Luxor SDK errors can embed the auth token or endpoint.
    fail(
      "Luxor Sandbox probe failed. Verify LUXOR_API_KEY and that the Luxor Agent Cloud account is active."
    );
  }
}

void main().catch(() => {
  fail("Unexpected pre-flight error.");
});
