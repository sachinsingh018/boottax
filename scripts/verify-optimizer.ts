// scripts/verify-optimizer.ts
// Standalone, Redis-free harness for the opt-in npm omit-optional experiment.
// It reuses the existing Luxor wrapper and the real probe builders with
// `buildOmitOptionalProbeScript` (npm_config_omit=optional), runs at most four
// sequential fresh VMs (two fixtures x normal/variant), and never writes
// receipts, cache entries, rate limits or optimizer keys.
//
// Usage:
//   npx tsx scripts/verify-optimizer.ts --dry-run
//   npx tsx scripts/verify-optimizer.ts --live --confirm-sandbox-budget
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { runScriptInLuxorSandbox } from "../lib/luxor";
import { buildOmitOptionalProbeScript } from "../lib/optimization.server";
import { buildNpmProbeScript, parseProbeOutput } from "../lib/probes";
import { validatePackageSpec } from "../lib/validate";

const MIN_NODE_VERSION = [22, 12, 0] as const;
const PROBE_GUEST_TIMEOUT_SEC = 10;
const PROBE_HOST_TIMEOUT_MS = 12_000;
const MAX_RUNS = 4;
const LIVE_COMMAND =
  "npx tsx scripts/verify-optimizer.ts --live --confirm-sandbox-budget";
const PLACEHOLDER_RE = /replace[-_](with|me)|change[-_]?me/i;
const LUXOR_KEY_ENV_VARS = [
  "LUXOR_API_KEY",
  "LUXOR_AUTH_TOKEN",
  "TENKI_API_KEY",
  "TENKI_AUTH_TOKEN",
] as const;

interface Fixture {
  readonly id: string;
  readonly pkg: string;
  readonly version: string;
  /** Optional dependency known to resolve on Linux, or null for the control. */
  readonly optionalDep: string | null;
  readonly rationale: string;
}

// Two reviewed fixtures, both pinned to exact versions. Versions and optional
// dependency declarations are re-checked against npm in dry-run.
const FIXTURES: readonly Fixture[] = [
  {
    id: "npm-pg-optional",
    pkg: "pg",
    version: "8.23.1",
    optionalDep: "pg-cloudflare",
    rationale:
      "pg declares pg-cloudflare (^1.4.1) as an optionalDependency; pg-cloudflare 1.4.1 has no os/cpu/engines restriction and no install lifecycle scripts (verified 2026-12-19), so it installs on Linux.",
  },
  {
    id: "npm-zod-control",
    pkg: "zod",
    version: "4.6.7",
    optionalDep: null,
    rationale: "Control package with no optionalDependencies.",
  },
];

interface StrictProbePayload {
  resolvedVersion: string;
  diskBytes: number;
  depCount: number;
  installMs: number;
  importMs: number | null;
  hasInstallScripts: boolean;
}

interface ProofObservation {
  raw: string;
  present: boolean | null;
  version: string | null;
}

interface PrerequisiteResult {
  ok: boolean;
  label: string;
  detail: string;
}

function loadDotEnvLocal(): void {
  const envPath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  try {
    process.loadEnvFile(envPath);
  } catch {
    // Never echo loader errors; credential checks below report presence only.
  }
}

function checkNodeVersion(): PrerequisiteResult {
  const [major = 0, minor = 0, patch = 0] = process.versions.node
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const [minMajor, minMinor, minPatch] = MIN_NODE_VERSION;
  const ok =
    major > minMajor ||
    (major === minMajor &&
      (minor > minMinor ||
        (minor === minMinor && patch >= minPatch)));
  return {
    ok,
    label: "Node.js >= 22.12.0",
    detail: ok ? `v${process.versions.node}` : `found v${process.versions.node}`,
  };
}

function checkLuxorCredentials(): PrerequisiteResult {
  const envName = LUXOR_KEY_ENV_VARS.find(
    (name) => process.env[name]?.trim()
  );
  if (!envName) {
    return {
      ok: false,
      label: "Luxor credentials",
      detail: "no LUXOR_API_KEY (or accepted alias) present",
    };
  }
  const key = (process.env[envName] ?? "").trim();
  if (!key.startsWith("lx_") && !key.startsWith("tk_")) {
    return {
      ok: false,
      label: "Luxor credentials",
      detail: `${envName} present but prefix is invalid`,
    };
  }
  if (key.length < 16 || PLACEHOLDER_RE.test(key)) {
    return {
      ok: false,
      label: "Luxor credentials",
      detail: `${envName} present but looks like a placeholder`,
    };
  }
  return {
    ok: true,
    label: "Luxor credentials",
    detail: `${envName} present (value not printed)`,
  };
}

function buildScripts(fixture: Fixture): {
  exactSpec: string;
  normalScript: string;
  variantScript: string;
} {
  const exactSpec = `${fixture.pkg}@${fixture.version}`;
  const validation = validatePackageSpec(exactSpec, "npm");
  if (
    !validation.ok ||
    validation.pkg !== fixture.pkg ||
    validation.version !== fixture.version ||
    validation.installSpec !== exactSpec
  ) {
    throw new Error(`Fixture ${fixture.id} failed exact-spec validation.`);
  }
  if (
    fixture.optionalDep !== null &&
    !/^[a-z0-9][a-z0-9._-]*$/.test(fixture.optionalDep)
  ) {
    throw new Error(`Fixture ${fixture.id} has an unsafe optional dependency.`);
  }
  const normalBase = buildNpmProbeScript(exactSpec, fixture.pkg, false);
  const variantBase = buildOmitOptionalProbeScript(exactSpec, fixture.pkg);
  if (!variantBase.startsWith("#!/usr/bin/env bash\nexport npm_config_omit=optional\n")) {
    throw new Error(`Fixture ${fixture.id} variant is missing the omit policy.`);
  }
  if (normalBase.includes("npm_config_omit")) {
    throw new Error(`Fixture ${fixture.id} normal probe unexpectedly sets omit policy.`);
  }
  return {
    exactSpec,
    normalScript: appendProof(normalBase, fixture),
    variantScript: appendProof(variantBase, fixture),
  };
}

function appendProof(script: string, fixture: Fixture): string {
  if (!fixture.optionalDep) {
    return `${script}\nprintf "__BOOTTAX_OPT_CHECK__:control:no-optional-dependency\\n"\n`;
  }
  const dep = fixture.optionalDep;
  return [
    script,
    `if [ -d "node_modules/${dep}" ]; then`,
    `  OPT_VER="$(node -p "require('./node_modules/${dep}/package.json').version" 2>/dev/null || printf 'unknown')"`,
    '  printf "__BOOTTAX_OPT_CHECK__:present:%s\\n" "$OPT_VER"',
    "else",
    '  printf "__BOOTTAX_OPT_CHECK__:absent\\n"',
    "fi",
    "",
  ].join("\n");
}

function parseStrictPayload(stdout: string): StrictProbePayload | null {
  const sentinel = "__BOOTTAX_JSON__:";
  const jsonLine = stdout
    .split("\n")
    .map((line) => line.trim())
    .reverse()
    .find((line) => line.startsWith(sentinel));
  if (!jsonLine) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonLine.slice(sentinel.length));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const p = parsed as Record<string, unknown>;
  if (typeof p.resolvedVersion !== "string" || p.resolvedVersion.length === 0) {
    return null;
  }
  if (
    typeof p.diskBytes !== "number" ||
    !Number.isFinite(p.diskBytes) ||
    !Number.isSafeInteger(p.diskBytes) ||
    p.diskBytes <= 0
  ) {
    return null;
  }
  if (
    typeof p.depCount !== "number" ||
    !Number.isFinite(p.depCount) ||
    !Number.isSafeInteger(p.depCount) ||
    p.depCount < 0
  ) {
    return null;
  }
  if (
    typeof p.installMs !== "number" ||
    !Number.isFinite(p.installMs) ||
    !Number.isSafeInteger(p.installMs) ||
    p.installMs < 0
  ) {
    return null;
  }
  if (
    p.importMs !== null &&
    !(
      typeof p.importMs === "number" &&
      Number.isFinite(p.importMs) &&
      Number.isSafeInteger(p.importMs) &&
      p.importMs >= 0
    )
  ) {
    return null;
  }
  if (!Array.isArray(p.installHooks)) return null;
  return {
    resolvedVersion: p.resolvedVersion,
    diskBytes: p.diskBytes,
    depCount: p.depCount,
    installMs: p.installMs,
    importMs: p.importMs,
    hasInstallScripts: p.installHooks.length > 0,
  };
}

function parseProof(stdout: string): ProofObservation | null {
  const sentinel = "__BOOTTAX_OPT_CHECK__:";
  const line = stdout
    .split("\n")
    .map((entry) => entry.trim())
    .reverse()
    .find((entry) => entry.startsWith(sentinel));
  if (!line) return null;
  const raw = line.slice(sentinel.length);
  if (raw === "absent") {
    return { raw, present: false, version: null };
  }
  if (raw.startsWith("present:")) {
    return {
      raw,
      present: true,
      version: raw.slice("present:".length) || "unknown",
    };
  }
  return { raw, present: null, version: null };
}

function selfCheckParsers(): PrerequisiteResult {
  const payload = JSON.stringify({
    resolvedVersion: "8.23.1",
    diskBytes: 1_234_567,
    depCount: 12,
    fileCount: 900,
    installMs: 4321,
    importMs: 25,
    topHeavyDeps: [],
    installHooks: [],
    egressHosts: [],
  });
  const presentStdout = `noise\n__BOOTTAX_JSON__:${payload}\n__BOOTTAX_OPT_CHECK__:present:1.4.1\n`;
  const absentStdout = `noise\n__BOOTTAX_JSON__:${payload}\n__BOOTTAX_OPT_CHECK__:absent\n`;
  const parsedPresent = parseStrictPayload(presentStdout);
  const parsedAbsent = parseStrictPayload(absentStdout);
  const proofPresent = parseProof(presentStdout);
  const proofAbsent = parseProof(absentStdout);
  const invalidStdout = presentStdout.replace('"diskBytes":1234567', '"diskBytes":0');
  const ok =
    parsedPresent !== null &&
    parsedAbsent !== null &&
    parsedPresent.resolvedVersion === "8.23.1" &&
    parsedPresent.diskBytes === 1_234_567 &&
    parsedPresent.depCount === 12 &&
    parsedPresent.importMs === 25 &&
    proofPresent?.present === true &&
    proofPresent.version === "1.4.1" &&
    proofAbsent?.present === false &&
    parseStrictPayload(invalidStdout) === null;
  return {
    ok,
    label: "Probe parser self-check",
    detail: ok
      ? "canned stdout parsed (present:1.4.1, absent, invalid disk rejected)"
      : "canned stdout failed strict payload/proof parsing",
  };
}

async function verifyRegistryFixture(
  fixture: Fixture
): Promise<PrerequisiteResult> {
  const url = `https://registry.npmjs.org/${encodeURIComponent(
    fixture.pkg
  )}/${encodeURIComponent(fixture.version)}`;
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return {
        ok: false,
        label: `Registry ${fixture.id}`,
        detail: `npm returned HTTP ${response.status} for ${fixture.pkg}@${fixture.version}`,
      };
    }
    const meta = (await response.json()) as {
      version?: unknown;
      optionalDependencies?: Record<string, unknown>;
    };
    if (meta.version !== fixture.version) {
      return {
        ok: false,
        label: `Registry ${fixture.id}`,
        detail: `version mismatch (${String(meta.version)})`,
      };
    }
    const optionalDeps = meta.optionalDependencies ?? {};
    const hasDep = Object.prototype.hasOwnProperty.call(
      optionalDeps,
      fixture.optionalDep ?? ""
    );
    if (fixture.optionalDep) {
      if (!hasDep) {
        return {
          ok: false,
          label: `Registry ${fixture.id}`,
          detail: `${fixture.pkg}@${fixture.version} no longer declares optionalDependency ${fixture.optionalDep}`,
        };
      }
      return {
        ok: true,
        label: `Registry ${fixture.id}`,
        detail: `${fixture.pkg}@${fixture.version} declares optionalDependency ${fixture.optionalDep}:${String(optionalDeps[fixture.optionalDep])}`,
      };
    }
    const optionalKeys = Object.keys(optionalDeps);
    if (optionalKeys.length > 0) {
      return {
        ok: false,
        label: `Registry ${fixture.id}`,
        detail: `control now declares optionalDependencies: ${optionalKeys.join(",")}`,
      };
    }
    return {
      ok: true,
      label: `Registry ${fixture.id}`,
      detail: `${fixture.pkg}@${fixture.version} has no optionalDependencies`,
    };
  } catch {
    return {
      ok: false,
      label: `Registry ${fixture.id}`,
      detail:
        "npm registry metadata could not be fetched (network or timeout); no live run should start",
    };
  }
}

interface RunObservation {
  mode: "normal" | "variant";
  exitCode: number;
  sandboxBootMs: number | null;
  execMs: number | null;
  resolvedVersion: string | null;
  diskBytes: number | null;
  depCount: number | null;
  installMs: number | null;
  importMs: number | null;
  loaded: boolean | null;
  hasInstallScripts: boolean | null;
  proof: ProofObservation | null;
  teardown: string;
  error: string | null;
}

async function runOne(
  fixture: Fixture,
  mode: "normal" | "variant",
  script: string
): Promise<RunObservation> {
  const base: RunObservation = {
    mode,
    exitCode: -1,
    sandboxBootMs: null,
    execMs: null,
    resolvedVersion: null,
    diskBytes: null,
    depCount: null,
    installMs: null,
    importMs: null,
    loaded: null,
    hasInstallScripts: null,
    proof: null,
    teardown: "runScriptInLuxorSandbox finally awaits session.close()",
    error: null,
  };
  try {
    const result = await runScriptInLuxorSandbox({
      script,
      guestTimeoutSec: PROBE_GUEST_TIMEOUT_SEC,
      hostTimeoutMs: PROBE_HOST_TIMEOUT_MS,
      namePrefix: "bt-verify",
    });
    base.exitCode = result.exitCode;
    base.sandboxBootMs = result.sandboxBootMs;
    base.execMs = result.execMs;
    if (result.exitCode !== 0) {
      base.error = `probe exited with code ${result.exitCode}`;
      return base;
    }
    try {
      parseProbeOutput(result.stdout, result.stderr);
    } catch (err) {
      base.error =
        err instanceof Error ? err.message : "probe output parsing failed";
      return base;
    }
    const payload = parseStrictPayload(result.stdout);
    if (!payload) {
      base.error = "strict probe payload was missing or invalid";
      return base;
    }
    base.resolvedVersion = payload.resolvedVersion;
    base.diskBytes = payload.diskBytes;
    base.depCount = payload.depCount;
    base.installMs = payload.installMs;
    base.importMs = payload.importMs;
    base.loaded = payload.importMs !== null;
    base.hasInstallScripts = payload.hasInstallScripts;
    base.proof = parseProof(result.stdout);
    if (payload.resolvedVersion !== fixture.version) {
      base.error = `resolved version ${payload.resolvedVersion} does not match pinned ${fixture.version}`;
    }
    if (!base.proof) {
      base.error = "direct optional-dependency proof line was missing";
    }
  } catch (err) {
    base.error = err instanceof Error ? err.message : "sandbox run failed";
  }
  return base;
}

interface FixtureResult {
  fixture: Fixture;
  normal: RunObservation | null;
  variant: RunObservation | null;
  comparison: Record<string, unknown> | null;
  directProof: Record<string, unknown>;
  defects: string[];
}

function comparePair(
  fixture: Fixture,
  normal: RunObservation,
  variant: RunObservation
): { comparison: Record<string, unknown> | null; directProof: Record<string, unknown>; defects: string[] } {
  const defects: string[] = [];
  if (normal.error) defects.push(`normal: ${normal.error}`);
  if (variant.error) defects.push(`variant: ${variant.error}`);
  if (normal.resolvedVersion !== fixture.version) {
    defects.push(`normal version identity mismatch: ${String(normal.resolvedVersion)}`);
  }
  if (variant.resolvedVersion !== fixture.version) {
    defects.push(`variant version identity mismatch: ${String(variant.resolvedVersion)}`);
  }

  const normalProof = normal.proof;
  const variantProof = variant.proof;
  const directProof: Record<string, unknown> = {
    expectation:
      fixture.optionalDep === null
        ? "control has no optional dependencies"
        : `${fixture.optionalDep} present in normal install and absent with omit=optional`,
    normal: normalProof,
    variant: variantProof,
  };
  if (fixture.optionalDep) {
    directProof.satisfied =
      normalProof?.present === true &&
      Boolean(normalProof.version && normalProof.version !== "unknown") &&
      variantProof?.present === false;
    if (!directProof.satisfied) {
      defects.push("direct optional-dependency proof did not show present then absent");
    }
  } else {
    directProof.satisfied =
      normalProof?.raw === "control:no-optional-dependency" &&
      variantProof?.raw === "control:no-optional-dependency";
    if (!directProof.satisfied) {
      defects.push("control proof marker was missing");
    }
  }

  const normalLoaded = normal.loaded;
  const variantLoaded = variant.loaded;
  const importCheck = {
    baselineLoaded: normalLoaded,
    variantLoaded,
    regression: normalLoaded === true && variantLoaded !== true,
    verified: normalLoaded === true && variantLoaded === true,
  };
  if (importCheck.regression) {
    defects.push("load regression: normal imported but omit=optional variant did not");
  }

  if (
    normal.diskBytes === null ||
    variant.diskBytes === null ||
    normal.depCount === null ||
    variant.depCount === null ||
    normal.installMs === null ||
    variant.installMs === null
  ) {
    return { comparison: null, directProof, defects };
  }

  const savedBytes = normal.diskBytes - variant.diskBytes;
  const savedPct = (100 * savedBytes) / normal.diskBytes;
  const depDelta = variant.depCount - normal.depCount;
  const installDeltaMs = variant.installMs - normal.installMs;
  return {
    comparison: {
      versionIdentity: {
        pinned: `${fixture.pkg}@${fixture.version}`,
        normal: normal.resolvedVersion,
        variant: variant.resolvedVersion,
      },
      normal: {
        diskBytes: normal.diskBytes,
        depCount: normal.depCount,
        installMs: normal.installMs,
        importMs: normal.importMs,
        hasInstallScripts: normal.hasInstallScripts,
      },
      variant: {
        diskBytes: variant.diskBytes,
        depCount: variant.depCount,
        installMs: variant.installMs,
        importMs: variant.importMs,
        hasInstallScripts: variant.hasInstallScripts,
      },
      delta: { savedBytes, savedPct, depDelta, installDeltaMs },
      importCheck,
      zeroImprovementIsValid: savedBytes <= 0,
    },
    directProof,
    defects,
  };
}

async function main(): Promise<void> {
  loadDotEnvLocal();
  const args = new Set(process.argv.slice(2));
  const allowedArgs = new Set([
    "--dry-run",
    "--live",
    "--confirm-sandbox-budget",
  ]);
  for (const arg of args) {
    if (!allowedArgs.has(arg)) {
      console.error(`Unknown argument: ${arg}`);
      process.exitCode = 2;
      return;
    }
  }
  const live = args.has("--live");
  if (live && args.has("--dry-run")) {
    console.error("Choose either --dry-run or --live, not both.");
    process.exitCode = 2;
    return;
  }
  const confirmBudget = args.has("--confirm-sandbox-budget");

  console.log("=== BootTax omit-optional verification harness ===");
  console.log("No Redis, receipt, cache, rate-limit or optimizer key writes.\n");

  const prerequisites: PrerequisiteResult[] = [
    checkNodeVersion(),
    checkLuxorCredentials(),
    selfCheckParsers(),
    {
      ok: confirmBudget,
      label: "Sandbox budget confirmation",
      detail: confirmBudget
        ? "--confirm-sandbox-budget supplied"
        : "not confirmed (live gate requires --confirm-sandbox-budget)",
    },
  ];
  for (const fixture of FIXTURES) {
    prerequisites.push(await verifyRegistryFixture(fixture));
    try {
      const scripts = buildScripts(fixture);
      prerequisites.push({
        ok: true,
        label: `Probe scripts ${fixture.id}`,
        detail: `${scripts.exactSpec}; normal probe without omit; variant probe has export npm_config_omit=optional`,
      });
    } catch (err) {
      prerequisites.push({
        ok: false,
        label: `Probe scripts ${fixture.id}`,
        detail: err instanceof Error ? err.message : "script build failed",
      });
    }
  }

  for (const item of prerequisites) {
    console.log(`${item.ok ? "PASS" : "FAIL"} ${item.label}: ${item.detail}`);
  }
  console.log("Fixtures (exact pins):");
  for (const fixture of FIXTURES) {
    console.log(
      `- ${fixture.id}: ${fixture.pkg}@${fixture.version}${
        fixture.optionalDep ? ` (optionalDependency ${fixture.optionalDep})` : " (control, no optional deps)"
      } — ${fixture.rationale}`
    );
  }
  console.log(
    `\nPlan: ${MAX_RUNS} sequential fresh Luxor VMs max (normal then variant per fixture).`
  );
  console.log(
    `ENABLE_NPM_OPTIMIZER untouched (currently ${
      process.env.ENABLE_NPM_OPTIMIZER === "true" ? "true" : "off/unset"
    }); harness never enables it.`
  );
  console.log(`Exact live command: ${LIVE_COMMAND}`);

  const structuralPrereqs = prerequisites.filter(
    (item) => item.label !== "Sandbox budget confirmation"
  );
  // The budget flag is a live gate, not a structural prerequisite for dry-run.
  const structuralOk = structuralPrereqs.every((item) => item.ok);

  if (!live) {
    const blockers: string[] = [];
    if (!confirmBudget) blockers.push("sandbox budget not confirmed");
    const creds = prerequisites.find((item) => item.label === "Luxor credentials");
    if (creds && !creds.ok) blockers.push(`credential prerequisite failed: ${creds.detail}`);
    console.log("\nDRY RUN COMPLETE — live VM run not attempted.");
    if (blockers.length > 0) {
      console.log(`Live blocker: ${blockers.join("; ")}`);
    } else {
      console.log("Live prerequisites look ready; run the exact live command above.");
    }
    if (!structuralOk) process.exitCode = 1;
    return;
  }

  const failed = prerequisites.filter((item) => !item.ok);
  if (failed.length > 0) {
    console.log("\nLIVE BLOCKED — no VM started.");
    for (const item of failed) {
      console.log(`- ${item.label}: ${item.detail}`);
    }
    console.log(`Exact command once resolved: ${LIVE_COMMAND}`);
    process.exitCode = 1;
    return;
  }

  const results: FixtureResult[] = [];
  let runs = 0;
  for (const fixture of FIXTURES) {
    const scripts = buildScripts(fixture);
    const result: FixtureResult = {
      fixture,
      normal: null,
      variant: null,
      comparison: null,
      directProof: {},
      defects: [],
    };
    for (const mode of ["normal", "variant"] as const) {
      if (runs >= MAX_RUNS) {
        throw new Error("Refusing to exceed the four-run cap.");
      }
      runs += 1;
      console.log(
        `\nRun ${runs}/${MAX_RUNS}: ${fixture.id} ${mode} (${scripts.exactSpec})`
      );
      const observation = await runOne(
        fixture,
        mode,
        mode === "normal" ? scripts.normalScript : scripts.variantScript
      );
      result[mode] = observation;
      console.log(
        `  exit=${observation.exitCode} boot=${observation.sandboxBootMs}ms exec=${observation.execMs}ms version=${observation.resolvedVersion} disk=${observation.diskBytes} deps=${observation.depCount} importMs=${observation.importMs} proof=${observation.proof?.raw ?? "missing"}${observation.error ? ` error=${observation.error}` : ""}`
      );
      if (mode === "normal" && observation.error) {
        // Keep the pair incomplete rather than spending another VM blindly.
        result.defects.push(`normal: ${observation.error}`);
        break;
      }
    }
    if (result.normal && result.variant) {
      const compared = comparePair(fixture, result.normal, result.variant);
      result.comparison = compared.comparison;
      result.directProof = compared.directProof;
      result.defects.push(...compared.defects);
    } else if (result.normal && !result.variant) {
      result.defects.push("variant not run after normal failure");
    }
    results.push(result);
  }

  const summary = {
    mode: "live",
    runs,
    storage: "none (no Redis writes, no receipts, no optimizer keys)",
    teardown:
      "Every VM is closed inside runScriptInLuxorSandbox's finally block via await session.close().",
    enableNpmOptimizer: "untouched",
    results: results.map((entry) => ({
      id: entry.fixture.id,
      pkg: entry.fixture.pkg,
      pinnedVersion: entry.fixture.version,
      optionalDep: entry.fixture.optionalDep,
      normal: entry.normal,
      variant: entry.variant,
      comparison: entry.comparison,
      directProof: entry.directProof,
      defects: entry.defects,
    })),
  };
  console.log("\n=== VERIFICATION SUMMARY ===");
  console.log(JSON.stringify(summary, null, 2));
  if (results.some((entry) => entry.defects.length > 0)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  // Luxor wrapper errors are sanitized; avoid dumping raw SDK payloads.
  console.error(
    `Verification harness failed: ${err instanceof Error ? err.message : "unknown error"}`
  );
  process.exitCode = 1;
});
