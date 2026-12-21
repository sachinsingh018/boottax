// lib/probes.ts
//
// Fix 2: the top-5 heaviest dependency measurement expands every scoped npm
// package one level (`node_modules/@*/*`) and measures unscoped packages
// directly (`node_modules/*`, excluding `@*` and hidden `.*`), so
// `@modelcontextprotocol/server-filesystem` never collapses into
// `@modelcontextprotocol`.
//
// Every probe frames its result behind a `__BOOTTAX_JSON__:` sentinel so noisy
// postinstall output cannot corrupt parsing, passes the package name through the
// environment for the cold-import check, and emits no guest output into errors
// that reach the API: `parseProbeOutput` only ever reports a fixed reason code.
import { HOOK_SETUP, HOOK_COLLECT, parseHookNetwork } from "./hook-observer";
import type {
  CaBundleEntry,
  DiskAccounting,
  DuplicateVersionGroup,
  FileTypeBreakdown,
  HookNetwork,
  HeavyDep,
  InstallHook,
  InstallHookName,
  NativeRisk,
  OpportunityMetadata,
  SandboxEnvironment,
} from "./types";

export interface RawProbeMetrics {
  resolvedVersion: string;
  diskBytes: number;
  depCount: number;
  fileCount: number;
  installMs: number;
  importMs: number | null;
  topHeavyDeps: HeavyDep[];
  installHooks: InstallHook[];
  egressHosts: string[];
  hookNetwork?: HookNetwork;
  caBundles?: string[];
  caBundleEntries?: CaBundleEntry[];
  fileTypeBreakdown?: FileTypeBreakdown;
  sandboxEnv?: SandboxEnvironment;
  opportunityMetadata?: OpportunityMetadata;
  diskAccounting?: DiskAccounting;
}

export class ProbeNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProbeNotFoundError";
  }
}

export class ProbeExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProbeExecutionError";
  }
}

const MAX_HOOKS = 25;
const MAX_HEAVY_DEPS = 5;
const MAX_EGRESS_HOSTS = 20;
const HOOK_COMMAND_MAX = 160;
const MAX_CA_BUNDLES = 10;
const CA_BUNDLE_PATH_MAX = 160;

/**
 * Tokens are interpolated into single-quoted guest shell positions, so the
 * only characters allowed are the registry name/spec characters produced by
 * `validatePackageSpec()`.
 */
const SAFE_TOKEN_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:(?:@|==)[a-z0-9][a-z0-9._+-]*)?$/i;

function assertShellSafeToken(token: string, label: string): void {
  if (!token || token.length > 214 || !SAFE_TOKEN_RE.test(token)) {
    throw new Error(`Unsafe ${label} passed to probe builder.`);
  }
}

/**
 * v1 npm clean-room bash+node probe.
 * Fix 2: Expands every scoped directory one level (`node_modules/@scope/pkg`)
 * and measures unscoped `node_modules/<pkg>` directly, excluding `@scope`
 * and hidden directories, when running `du -sb`.
 * v2-ready: Optional `strace -f -e trace=connect` + `tcpdump` DNS capture.
 */
export function buildNpmProbeScript(
  installSpec: string,
  pkgName: string,
  enableEgressTrace = false,
  observeNodeHooks = false
): string {
  assertShellSafeToken(installSpec, "npm installSpec");
  assertShellSafeToken(pkgName, "npm pkgName");

  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "shopt -s nullglob",
    "",
    `SPEC='${installSpec}'`,
    `PKG_NAME='${pkgName}'`,
    `ENABLE_TRACE='${enableEgressTrace ? "1" : "0"}'`,
    "",
    'WORKDIR="$(mktemp -d /tmp/boottax-npm-XXXXXX)"',
    'CACHE_DIR="$(mktemp -d /tmp/boottax-cache-XXXXXX)"',
    'ERR_LOG="$WORKDIR/npm-err.log"',
    'STRACE_LOG="$WORKDIR/strace.log"',
    'DNS_LOG="$WORKDIR/dns.log"',
    'TOP5_FILE="$WORKDIR/top5.tsv"',
    'TCPDUMP_PID=""',
    'cleanup() { if [ -n "$TCPDUMP_PID" ]; then sudo kill "$TCPDUMP_PID" 2>/dev/null || kill "$TCPDUMP_PID" 2>/dev/null || true; fi; }',
    "trap cleanup EXIT",
    'cd "$WORKDIR"',
    'printf \'{"name":"boottax-probe","private":true}\\n\' > package.json',
    "",
    'if [ "$ENABLE_TRACE" = "1" ] && command -v tcpdump >/dev/null 2>&1; then',
    '  (sudo -n tcpdump -l -n -i any "udp port 53" >"$DNS_LOG" 2>/dev/null || true) &',
    "  TCPDUMP_PID=$!",
    "  sleep 0.15",
    "fi",
    "",
    ...(observeNodeHooks ? HOOK_SETUP : []),
    'START_MS="$(date +%s%3N)"',
    "INSTALL_RC=0",
    'if [ "$ENABLE_TRACE" = "1" ] && command -v strace >/dev/null 2>&1; then',
    '  strace -f -e trace=connect -o "$STRACE_LOG" npm install --no-audit --no-fund --prefer-online --cache "$CACHE_DIR" -- "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "else",
    '  npm install --no-audit --no-fund --prefer-online --cache "$CACHE_DIR" -- "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "fi",
    'END_MS="$(date +%s%3N)"',
    ...(observeNodeHooks ? ["unset npm_config_node_options"] : []),
    "INSTALL_MS=$((END_MS - START_MS))",
    'if [ -n "$TCPDUMP_PID" ]; then sudo kill "$TCPDUMP_PID" 2>/dev/null || kill "$TCPDUMP_PID" 2>/dev/null || true; TCPDUMP_PID=""; fi',
    "",
    'if [ "$INSTALL_RC" -ne 0 ]; then',
    '  if grep -qiE "E404|404 Not Found|is not in this registry|No matching version found" "$ERR_LOG"; then',
    '    printf "__BOOTTAX_ERR__:NOT_FOUND\\n"',
    "    exit 2",
    "  fi",
    '  printf "__BOOTTAX_ERR__:INSTALL_FAILED\\n"',
    "  exit 3",
    "fi",
    "",
    'if [ ! -d node_modules ]; then',
    '  printf "__BOOTTAX_ERR__:INSTALL_FAILED\\n"',
    "  exit 3",
    "fi",
    "",
    'DISK_BYTES="$(du -sb node_modules | awk \'{print $1}\')"',
    'DISK_ALLOCATED=""',
    'if DISK_ALLOCATED="$(du -s -B1 node_modules 2>/dev/null | awk \'{print $1}\')"; then :; else DISK_ALLOCATED=""; fi',
    'CACHE_APPARENT=""',
    'if CACHE_APPARENT="$(du -sb "$CACHE_DIR" 2>/dev/null | awk \'{print $1}\')"; then :; else CACHE_APPARENT=""; fi',
    'CACHE_ALLOCATED=""',
    'if CACHE_ALLOCATED="$(du -s -B1 "$CACHE_DIR" 2>/dev/null | awk \'{print $1}\')"; then :; else CACHE_ALLOCATED=""; fi',
    'FILE_COUNT="$(find node_modules -type f | wc -l | tr -d " ")"',
    "",
    "# Fix 2: Expand scoped packages (node_modules/@*/*) + unscoped packages (excluding @* and .*)",
    "PKG_PATHS=()",
    'for entry in node_modules/*; do',
    '  [ -d "$entry" ] || continue',
    '  base="${entry#node_modules/}"',
    '  if [[ "$base" == @* ]]; then',
    '    for scoped in "$entry"/*; do',
    '      [ -d "$scoped" ] && PKG_PATHS+=("$scoped")',
    "    done",
    '  elif [[ "$base" != .* ]]; then',
    '    PKG_PATHS+=("$entry")',
    "  fi",
    "done",
    "",
    ': > "$TOP5_FILE"',
    'if [ "${#PKG_PATHS[@]}" -gt 0 ]; then',
    '  du -sb "${PKG_PATHS[@]}" 2>/dev/null | sort -rn | head -n 5 > "$TOP5_FILE" || true',
    "fi",
    "",
    "# Bounded cold import check (max 2s; env-passed PKG_NAME avoids argv offset bugs)",
    'IMPORT_MS="$(PKG_NAME="$PKG_NAME" timeout 2 node --input-type=module -e \'',
    'import { performance } from "node:perf_hooks";',
    'import { createRequire } from "node:module";',
    "const pkg = process.env.PKG_NAME;",
    "const t0 = performance.now();",
    "try {",
    "  await import(pkg);",
    "  console.log(Math.round(performance.now() - t0));",
    "  process.exit(0);",
    "} catch {",
    "  try {",
    '    const req = createRequire(process.cwd() + "/package.json");',
    "    req(pkg);",
    "    console.log(Math.round(performance.now() - t0));",
    "    process.exit(0);",
    "  } catch {",
    '    console.log("null");',
    "    process.exit(0);",
    "  }",
    "}",
    '\' </dev/null 2>/dev/null | tail -n 1 || echo "null")"',
    "",
    "# Emit structured JSON via Node (no jq dependency, safe JSON serialization)",
    'NPM_VER="$(npm -v 2>/dev/null || true)"',
    'PKG_NAME="$PKG_NAME" NPM_VER="$NPM_VER" DISK_BYTES="$DISK_BYTES" DISK_ALLOCATED="$DISK_ALLOCATED" CACHE_APPARENT="$CACHE_APPARENT" CACHE_ALLOCATED="$CACHE_ALLOCATED" FILE_COUNT="$FILE_COUNT" INSTALL_MS="$INSTALL_MS" IMPORT_MS="$IMPORT_MS" TOP5_FILE="$TOP5_FILE" STRACE_LOG="$STRACE_LOG" DNS_LOG="$DNS_LOG" node - <<\'NODE_EOF\'',
    'const crypto = require("node:crypto");',
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "",
    "const pkgName = process.env.PKG_NAME;",
    'const diskBytes = Number(process.env.DISK_BYTES || "0");',
    'const fileCount = Number(process.env.FILE_COUNT || "0");',
    'const installMs = Number(process.env.INSTALL_MS || "0");',
    'const rawImport = (process.env.IMPORT_MS || "").trim();',
    'const importMs = /^\\d+$/.test(rawImport) ? Number(rawImport) : null;',
    "function safeCount(raw) {",
    '  const text = String(raw || "").trim();',
    '  if (!/^\\d+$/.test(text)) return null;',
    "  const n = Number(text);",
    "  return Number.isSafeInteger(n) && n >= 0 ? n : null;",
    "}",
    'const diskAllocatedBytes = safeCount(process.env.DISK_ALLOCATED);',
    'const cacheApparentBytes = safeCount(process.env.CACHE_APPARENT);',
    'const cacheAllocatedBytes = safeCount(process.env.CACHE_ALLOCATED);',
    "",
    'let resolvedVersion = "unknown";',
    "try {",
    '  const targetPkgJson = JSON.parse(fs.readFileSync(path.join("node_modules", pkgName, "package.json"), "utf8"));',
    '  if (typeof targetPkgJson.version === "string") resolvedVersion = targetPkgJson.version;',
    "} catch {}",
    "",
    "const hooks = [];",
    "let totalInstalledPackages = 0;",
    "let scanIncomplete = false;",
    "const installedVersions = new Map();",
    "const nativeRisks = [];",
    "let declaredOptional = null;",
    "try {",
    '  const rootPkgJson = JSON.parse(fs.readFileSync(path.join("node_modules", pkgName, "package.json"), "utf8"));',
    '  const od = rootPkgJson.optionalDependencies;',
    '  if (od && typeof od === "object" && !Array.isArray(od)) declaredOptional = Object.keys(od).slice(0, 50);',
    "  else declaredOptional = [];",
    "} catch {",
    "  scanIncomplete = true;",
    "}",
    'const HOOK_NAMES = ["preinstall", "install", "postinstall"];',
    "",
    "function walkNodeModules(nmDir) {",
    "  let entries;",
    "  try {",
    "    entries = fs.readdirSync(nmDir, { withFileTypes: true });",
    "  } catch {",
    "    scanIncomplete = true;",
    "    return;",
    "  }",
    "  for (const ent of entries) {",
    '    if (ent.name.startsWith(".") || !ent.isDirectory()) continue;',
    '    if (ent.name.startsWith("@")) {',
    "      const scopePath = path.join(nmDir, ent.name);",
    "      let scopedEntries;",
    "      try {",
    "        scopedEntries = fs.readdirSync(scopePath, { withFileTypes: true });",
    "      } catch {",
    "        continue;",
    "      }",
    "      for (const sEnt of scopedEntries) {",
    "        if (!sEnt.isDirectory()) continue;",
    "        inspectPackageDir(path.join(scopePath, sEnt.name), `${ent.name}/${sEnt.name}`);",
    "      }",
    "    } else {",
    "      inspectPackageDir(path.join(nmDir, ent.name), ent.name);",
    "    }",
    "  }",
    "}",
    "",
    "function inspectPackageDir(pkgDir, fallbackName) {",
    '  const pjPath = path.join(pkgDir, "package.json");',
    "  if (fs.existsSync(pjPath)) {",
    "    totalInstalledPackages += 1;",
    "    try {",
    '      const pj = JSON.parse(fs.readFileSync(pjPath, "utf8"));',
    '      const name = typeof pj.name === "string" ? pj.name : fallbackName;',
    '      if (typeof pj.version === "string" && pj.version.trim()) {',
    "        let seenVersions = installedVersions.get(name);",
    "        if (!seenVersions) { seenVersions = new Set(); installedVersions.set(name, seenVersions); }",
    "        seenVersions.add(pj.version.trim().slice(0, 80));",
    "      }",
    "      const riskReasons = [];",
    '      if (Array.isArray(pj.os) && pj.os.length > 0) riskReasons.push(`declares os ${pj.os.join(",")}`);',
    '      if (Array.isArray(pj.cpu) && pj.cpu.length > 0) riskReasons.push(`declares cpu ${pj.cpu.join(",")}`);',
    '      if (pj.gypfile === true || fs.existsSync(path.join(pkgDir, "binding.gyp"))) riskReasons.push("declares native gyp build");',
    "      try {",
    "        const entries = fs.readdirSync(pkgDir, { withFileTypes: true });",
    '        if (entries.some((e) => e.isFile() && e.name.endsWith(".node"))) riskReasons.push("ships .node binary");',
    '        if (entries.some((e) => e.isDirectory() && e.name === "prebuilds")) riskReasons.push("ships prebuilt binaries");',
    "      } catch {}",
    "      if (riskReasons.length > 0 && nativeRisks.length < 10) {",
    "        nativeRisks.push({ name, reason: riskReasons.join(\"; \") });",
    "      }",
    "      if (pj.scripts && typeof pj.scripts === \"object\" && hooks.length < 25) {",
    "        for (const h of HOOK_NAMES) {",
    "          const cmd = pj.scripts[h];",
    '          if (typeof cmd === "string" && cmd.trim()) {',
    "            hooks.push({ pkg: name, hook: h, command: cmd.trim().slice(0, 160) });",
    "          }",
    "        }",
    "      }",
    "    } catch { scanIncomplete = true; }",
    "  }",
    '  const nestedNm = path.join(pkgDir, "node_modules");',
    "  if (fs.existsSync(nestedNm)) walkNodeModules(nestedNm);",
    "}",
    "",
    'walkNodeModules("node_modules");',
    "const depCount = Math.max(0, totalInstalledPackages - 1);",
    "const duplicateVersions = [];",
    "for (const [name, versionSet] of installedVersions) {",
    "  if (versionSet.size > 1) {",
    "    duplicateVersions.push({ name, versions: Array.from(versionSet).sort() });",
    "  }",
    "}",
    "duplicateVersions.sort((a, b) => a.name.localeCompare(b.name));",
    "const observedOptional = declaredOptional === null ? null : declaredOptional.filter((name) => installedVersions.has(name));",
    "const opportunityMetadata = {",
    "  declaredOptionalDependencies: scanIncomplete ? null : declaredOptional,",
    "  observedOptionalDependencies: scanIncomplete ? null : observedOptional,",
    "  duplicateVersions: scanIncomplete ? null : duplicateVersions.slice(0, 10),",
    "  // Positive native/platform risks are never discarded just because a later manifest broke.",
    "  nativeRisks: scanIncomplete ? (nativeRisks.length > 0 ? nativeRisks.slice(0, 10) : null) : nativeRisks.slice(0, 10),",
    "  scanComplete: !scanIncomplete,",
    "};",
    "",
    "// Parse Fix 2 top-5 heaviest deps with full @scope/pkg names",
    "const topHeavyDeps = [];",
    "try {",
    '  const lines = fs.readFileSync(process.env.TOP5_FILE, "utf8").split("\\n").filter(Boolean);',
    "  for (const line of lines) {",
    '    const tab = line.indexOf("\\t");',
    "    if (tab === -1) continue;",
    "    const bytes = Number(line.slice(0, tab));",
    '    const rawPath = line.slice(tab + 1).trim();',
    "    if (!Number.isFinite(bytes) || !rawPath) continue;",
    '    const name = rawPath.replace(/^node_modules\\//, "");',
    "    const sharePct = diskBytes > 0 ? Math.round((bytes / diskBytes) * 1000) / 10 : 0;",
    "    topHeavyDeps.push({ name, bytes, sharePct });",
    "  }",
    "} catch {}",
    "",
    "// Optional v2 egress extraction: prefer DNS hostnames from tcpdump, augment with strace IP:port",
    "const egressSet = new Set();",
    "try {",
    "  if (fs.existsSync(process.env.DNS_LOG)) {",
    '    const dns = fs.readFileSync(process.env.DNS_LOG, "utf8");',
    '    const qRe = /\\b(?:A|AAAA)\\?\\s+([a-zA-Z0-9.-]+)\\./g;',
    "    let m;",
    "    while ((m = qRe.exec(dns)) !== null) {",
    "      const host = m[1].toLowerCase();",
    '      if (!host || host === "localhost") continue;',
    "      egressSet.add(host);",
    "      if (egressSet.size >= 20) break;",
    "    }",
    "  }",
    "  if (egressSet.size < 20 && fs.existsSync(process.env.STRACE_LOG)) {",
    '    const trace = fs.readFileSync(process.env.STRACE_LOG, "utf8");',
    '    const cRe = /sin_port=htons\\((\\d+)\\),\\s*sin_addr=inet_addr\\("([^"]+)"\\)/g;',
    "    let m;",
    "    while ((m = cRe.exec(trace)) !== null) {",
    "      const port = m[1];",
    "      const ip = m[2];",
    '      if (ip === "127.0.0.1" || ip === "0.0.0.0" || ip.startsWith("127.") || port === "53") continue;',
    "      egressSet.add(`${ip}:${port}`);",
    "      if (egressSet.size >= 20) break;",
    "    }",
    "  }",
    "} catch {}",
    "",
    ...(observeNodeHooks ? [HOOK_COLLECT] : []),
    "const CA_BUNDLE_NAMES = new Set(['cacert.pem','cacerts.pem','ca-bundle.crt','ca-certificates.crt','ca-bundle.pem','roots.pem','root_certs.pem','cert.pem','certs.pem','cacerts']);",
    "const caBundleMap = new Map();",
    "const fileTypeBreakdown = { runtimeBytes: 0, sourceAndTestsBytes: 0, typesBytes: 0, otherBytes: 0 };",
    "function classifyNpmFile(rel, lower) {",
    "  if (lower.endsWith('.d.ts') || lower.endsWith('.d.cts') || lower.endsWith('.d.mts')) return 'typesBytes';",
    "  if (/(?:^|\\/)__(?:tests|mocks)__\\//i.test(rel) || /(?:^|\\/)tests?\\//i.test(rel) || /\\.(?:test|spec)\\.[^.]+$/i.test(lower) || lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.cts') || lower.endsWith('.mts')) return 'sourceAndTestsBytes';",
    "  if (lower.endsWith('.js') || lower.endsWith('.cjs') || lower.endsWith('.mjs') || lower.endsWith('.node') || lower.endsWith('.wasm')) return 'runtimeBytes';",
    "  return 'otherBytes';",
    "}",
    "function walkTree(dir, relPrefix) {",
    "  let ents;",
    "  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }",
    "  for (const ent of ents) {",
    "    const full = path.join(dir, ent.name);",
    "    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;",
    "    if (ent.isSymbolicLink()) continue;",
    "    if (ent.isDirectory()) { walkTree(full, rel); continue; }",
    "    if (!ent.isFile()) continue;",
    "    const lower = ent.name.toLowerCase();",
    "    let st = null;",
    "    try { st = fs.statSync(full); } catch {}",
    "    if (st) fileTypeBreakdown[classifyNpmFile(rel, lower)] += st.size;",
    "    if (caBundleMap.size < 10) {",
    "      let matched = CA_BUNDLE_NAMES.has(lower);",
    "      let buf = null;",
    "      if (!matched && (lower.endsWith('.pem') || lower.endsWith('.crt')) && st && st.size >= 10000) {",
    "        try {",
    "          buf = fs.readFileSync(full);",
    "          const txt = buf.toString('utf8');",
    "          const first = txt.indexOf('-----BEGIN CERTIFICATE-----');",
    "          if (first !== -1 && txt.indexOf('-----BEGIN CERTIFICATE-----', first + 27) !== -1) matched = true;",
    "        } catch {}",
    "      }",
    "      if (matched) {",
    "        try {",
    "          const data = buf || fs.readFileSync(full);",
    "          const sha256 = crypto.createHash('sha256').update(data).digest('hex');",
    "          caBundleMap.set(rel, sha256);",
    "        } catch {}",
    "      }",
    "    }",
    "  }",
    "}",
    "walkTree('node_modules', '');",
    "const caBundles = Array.from(caBundleMap.keys()).sort().slice(0, 10);",
    "const caBundleEntries = caBundles.map((p) => ({ path: p, sha256: caBundleMap.get(p) }));",
    "const sandboxEnv = {",
    "  os: process.platform,",
    "  arch: process.arch,",
    "  runtime: 'node ' + process.versions.node,",
    "  installer: process.env.NPM_VER ? 'npm ' + process.env.NPM_VER : 'npm',",
    "};",
    "const payload = {",
    ...(observeNodeHooks ? ["  hookEvents,"] : []),
    "  resolvedVersion,",
    "  diskBytes,",
    "  depCount,",
    "  fileCount,",
    "  installMs,",
    "  importMs,",
    "  topHeavyDeps,",
    "  installHooks: hooks,",
    "  egressHosts: Array.from(egressSet),",
    "  caBundles,",
    "  caBundleEntries,",
    "  fileTypeBreakdown,",
    "  sandboxEnv,",
    "  opportunityMetadata,",
    "  diskAccounting: {",
    "    apparentBytes: diskBytes,",
    "    allocatedBytes: diskAllocatedBytes,",
    "    allocationUnitBytes: 1,",
    "    allocationMethod: diskAllocatedBytes !== null ? 'gnu-du-B1' : null,",
    "    npmCache: {",
    "      apparentBytes: cacheApparentBytes,",
    "      allocatedBytes: cacheAllocatedBytes,",
    "      basis: 'ephemeral-fresh-install-cache',",
    "    },",
    "    python: null,",
    "    notes: [",
    "      'diskBytes remains the primary apparent-byte footprint; allocated bytes are reported separately.',",
    "      'The fresh npm cache is measured separately for this run and is not persistent local consumption.',",
    "    ],",
    "  },",
    "};",
    'process.stdout.write("__BOOTTAX_JSON__:" + JSON.stringify(payload) + "\\n");',
    "NODE_EOF",
  ].join("\n");
}

/**
 * v2 PyPI clean-room probe using `uv` (with automatic `python3 -m venv` + pip fallback)
 * and optional `strace` + `tcpdump` egress capture.
 * Enable in v2 via ENABLE_PYPI_V2=true and ENABLE_EGRESS_TRACE_V2=true.
 */
export function buildPypiProbeScript(
  installSpec: string,
  pkgName: string,
  enableEgressTrace = false
): string {
  assertShellSafeToken(installSpec, "pypi installSpec");
  assertShellSafeToken(pkgName, "pypi pkgName");

  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "",
    `SPEC='${installSpec}'`,
    `PKG_NAME='${pkgName}'`,
    `ENABLE_TRACE='${enableEgressTrace ? "1" : "0"}'`,
    "",
    'WORKDIR="$(mktemp -d /tmp/boottax-pypi-XXXXXX)"',
    'ERR_LOG="$WORKDIR/pypi-err.log"',
    'STRACE_LOG="$WORKDIR/strace.log"',
    'DNS_LOG="$WORKDIR/dns.log"',
    'VENV_DIR="$WORKDIR/.venv"',
    'TCPDUMP_PID=""',
    'cleanup() { if [ -n "$TCPDUMP_PID" ]; then sudo kill "$TCPDUMP_PID" 2>/dev/null || kill "$TCPDUMP_PID" 2>/dev/null || true; fi; }',
    "trap cleanup EXIT",
    'cd "$WORKDIR"',
    "",
    "USE_UV=0",
    'if command -v uv >/dev/null 2>&1; then',
    "  USE_UV=1",
    '  uv venv --quiet "$VENV_DIR"',
    "else",
    '  python3 -m venv "$VENV_DIR"',
    "fi",
    "",
    'if [ "$ENABLE_TRACE" = "1" ] && command -v tcpdump >/dev/null 2>&1; then',
    '  (sudo -n tcpdump -l -n -i any "udp port 53" >"$DNS_LOG" 2>/dev/null || true) &',
    "  TCPDUMP_PID=$!",
    "  sleep 0.15",
    "fi",
    "",
    'START_MS="$(date +%s%3N)"',
    "INSTALL_RC=0",
    'if [ "$USE_UV" = "1" ]; then',
    '  if [ "$ENABLE_TRACE" = "1" ] && command -v strace >/dev/null 2>&1; then',
    '    strace -f -e trace=connect -o "$STRACE_LOG" uv pip install --python "$VENV_DIR/bin/python" --no-cache --quiet "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "  else",
    '    uv pip install --python "$VENV_DIR/bin/python" --no-cache --quiet "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "  fi",
    "else",
    '  if [ "$ENABLE_TRACE" = "1" ] && command -v strace >/dev/null 2>&1; then',
    '    strace -f -e trace=connect -o "$STRACE_LOG" "$VENV_DIR/bin/pip" install --no-cache-dir --quiet "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "  else",
    '    "$VENV_DIR/bin/pip" install --no-cache-dir --quiet "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "  fi",
    "fi",
    'END_MS="$(date +%s%3N)"',
    "INSTALL_MS=$((END_MS - START_MS))",
    'if [ -n "$TCPDUMP_PID" ]; then sudo kill "$TCPDUMP_PID" 2>/dev/null || kill "$TCPDUMP_PID" 2>/dev/null || true; TCPDUMP_PID=""; fi',
    "",
    'if [ "$INSTALL_RC" -ne 0 ]; then',
    '  if grep -qiE "No matching distribution found|was not found in the package registry" "$ERR_LOG"; then',
    '    printf "__BOOTTAX_ERR__:NOT_FOUND\\n"',
    "    exit 2",
    "  fi",
    '  printf "__BOOTTAX_ERR__:INSTALL_FAILED\\n"',
    "  exit 3",
    "fi",
    "",
    'if [ "$USE_UV" = "1" ]; then INSTALLER_VER="$(uv --version 2>/dev/null || echo uv)"; else INSTALLER_VER="$("$VENV_DIR/bin/pip" --version 2>/dev/null | awk \'{print $1" "$2}\' || echo pip)"; fi',
    'PKG_NAME="$PKG_NAME" INSTALLER_VER="$INSTALLER_VER" INSTALL_MS="$INSTALL_MS" STRACE_LOG="$STRACE_LOG" DNS_LOG="$DNS_LOG" ERR_LOG="$ERR_LOG" "$VENV_DIR/bin/python" - <<\'PY_EOF\'',
    "import hashlib, importlib, importlib.metadata, json, os, pathlib, platform, re, sysconfig, time",
    "",
    "def mark_walk_incomplete(_error):",
    "    global allocation_complete",
    "    allocation_complete = False",
    "",
    'pkg_name = os.environ["PKG_NAME"]',
    'install_ms = int(os.environ.get("INSTALL_MS", "0") or 0)',
    'strace_log = os.environ.get("STRACE_LOG", "")',
    'dns_log = os.environ.get("DNS_LOG", "")',
    'err_log = os.environ.get("ERR_LOG", "")',
    "",
    "def norm(name: str) -> str:",
    '    return re.sub(r"[-_.]+", "-", name).lower()',
    "",
    'site_packages = sysconfig.get_paths()["purelib"]',
    "sp_path = pathlib.Path(site_packages)",
    "disk_bytes = 0",
    "file_count = 0",
    "allocated_bytes = 0",
    "allocation_complete = True",
    "seen_inodes = set()",
    "for root, _, files in os.walk(sp_path, onerror=mark_walk_incomplete):",
    "    for f in files:",
    "        fp = os.path.join(root, f)",
    "        if not os.path.islink(fp):",
    "            try:",
    "                disk_bytes += os.path.getsize(fp)",
    "                file_count += 1",
    "                st = os.stat(fp)",
    '                if hasattr(st, "st_blocks"):',
    "                    key = (st.st_dev, st.st_ino)",
    "                    if key not in seen_inodes:",
    "                        allocated_bytes += int(st.st_blocks) * 512",
    "                        seen_inodes.add(key)",
    "                else:",
    "                    allocation_complete = False",
    "            except OSError:",
    "                allocation_complete = False",
    "disk_allocated_bytes = allocated_bytes if allocation_complete else None",
    "",
    "dists = list(importlib.metadata.distributions(path=[site_packages]))",
    'resolved_version = "unknown"',
    "dist_sizes = []",
    "target_top_module = None",
    "for d in dists:",
    '    name = d.metadata["Name"] or "unknown"',
    "    if norm(name) == norm(pkg_name):",
    '        resolved_version = d.version or "unknown"',
    '        top_txt = d.read_text("top_level.txt") or ""',
    "        first_mod = next((ln.strip() for ln in top_txt.splitlines() if ln.strip()), None)",
    '        target_top_module = first_mod or pkg_name.replace("-", "_")',
    "    total = 0",
    "    for f in (d.files or []):",
    "        try:",
    "            loc = d.locate_file(f)",
    "            if loc.is_file() and not loc.is_symlink():",
    "                total += loc.stat().st_size",
    "        except OSError:",
    "            pass",
    "    dist_sizes.append((name, total))",
    "",
    "dist_sizes.sort(key=lambda x: x[1], reverse=True)",
    "top_heavy = [",
    "    {",
    '        "name": name,',
    '        "bytes": sz,',
    '        "sharePct": round((sz / disk_bytes) * 100, 1) if disk_bytes > 0 else 0.0,',
    "    }",
    "    for name, sz in dist_sizes[:5]",
    "]",
    "",
    'baseline = {"pip", "setuptools", "wheel"}',
    "non_base = [d for d in dists if norm(d.metadata['Name'] or '') not in baseline or norm(pkg_name) in baseline]",
    "dep_count = max(0, len(non_base) - 1)",
    "",
    "hooks = []",
    "try:",
    '    err_text = pathlib.Path(err_log).read_text(errors="ignore")',
    '    if "Building wheel" in err_text or "setup.py" in err_text:',
    '        hooks.append({"pkg": pkg_name, "hook": "setup_py", "command": "Source distribution build executed during install"})',
    "except OSError:",
    "    pass",
    "",
    "import_ms = None",
    "if target_top_module:",
    "    t0 = time.perf_counter()",
    "    try:",
    "        importlib.import_module(target_top_module)",
    "        import_ms = round((time.perf_counter() - t0) * 1000)",
    "    except Exception:",
    "        import_ms = None",
    "",
    "seen = set()",
    "if dns_log and os.path.exists(dns_log):",
    '    dns_txt = pathlib.Path(dns_log).read_text(errors="ignore")',
    '    for host in re.findall(r"\\b(?:A|AAAA)\\?\\s+([a-zA-Z0-9.-]+)\\.", dns_txt):',
    '        h = host.lower()',
    '        if h and h != "localhost":',
    "            seen.add(h)",
    "        if len(seen) >= 20:",
    "            break",
    "if len(seen) < 20 and strace_log and os.path.exists(strace_log):",
    '    trace = pathlib.Path(strace_log).read_text(errors="ignore")',
    '    for port, ip in re.findall(r\'sin_port=htons\\((\\d+)\\),\\s*sin_addr=inet_addr\\("([^"]+)"\\)\', trace):',
    '        if ip.startswith("127.") or ip == "0.0.0.0" or port == "53":',
    "            continue",
    '        seen.add(f"{ip}:{port}")',
    "        if len(seen) >= 20:",
    "            break",
    "",
    "ca_bundle_names = {'cacert.pem', 'cacerts.pem', 'ca-bundle.crt', 'ca-certificates.crt', 'ca-bundle.pem', 'roots.pem', 'root_certs.pem', 'cert.pem', 'certs.pem', 'cacerts'}",
    "ca_bundle_map = {}",
    "ftb = {'runtimeBytes': 0, 'sourceAndTestsBytes': 0, 'typesBytes': 0, 'otherBytes': 0}",
    "sp_root = pathlib.Path(site_packages)",
    "for root_dir, _, filenames in os.walk(site_packages, followlinks=False):",
    "    for fn in filenames:",
    "        p = pathlib.Path(root_dir) / fn",
    "        if p.is_symlink():",
    "            continue",
    "        lower = fn.lower()",
    "        rel = p.relative_to(sp_root).as_posix()",
    "        try:",
    "            sz = p.stat().st_size",
    "        except OSError:",
    "            sz = 0",
    "        if lower.endswith('.pyi') or lower == 'py.typed':",
    "            ftb['typesBytes'] += sz",
    "        elif '/tests/' in ('/' + rel.lower()) or '/test/' in ('/' + rel.lower()) or lower.startswith('test_') or lower.endswith('_test.py'):",
    "            ftb['sourceAndTestsBytes'] += sz",
    "        elif lower.endswith(('.py', '.pyc', '.so', '.pyd')):",
    "            ftb['runtimeBytes'] += sz",
    "        else:",
    "            ftb['otherBytes'] += sz",
    "        if len(ca_bundle_map) < 10:",
    "            matched = lower in ca_bundle_names",
    "            raw_bytes = None",
    "            if not matched and (lower.endswith('.pem') or lower.endswith('.crt')) and sz >= 10000:",
    "                try:",
    "                    raw_bytes = p.read_bytes()",
    "                    txt = raw_bytes.decode('utf-8', errors='ignore')",
    "                    first = txt.find('-----BEGIN CERTIFICATE-----')",
    "                    if first != -1 and txt.find('-----BEGIN CERTIFICATE-----', first + 27) != -1:",
    "                        matched = True",
    "                except OSError:",
    "                    pass",
    "            if matched:",
    "                try:",
    "                    data = raw_bytes if raw_bytes is not None else p.read_bytes()",
    "                    ca_bundle_map[rel] = hashlib.sha256(data).hexdigest()",
    "                except OSError:",
    "                    pass",
    "ca_bundles = sorted(ca_bundle_map.keys())[:10]",
    "ca_bundle_entries = [{'path': k, 'sha256': ca_bundle_map[k]} for k in ca_bundles]",
    "sandbox_env = {",
    "    'os': platform.system().lower(),",
    "    'arch': platform.machine(),",
    "    'runtime': 'python ' + platform.python_version(),",
    "    'installer': os.environ.get('INSTALLER_VER', 'pip'),",
    "}",
    "",
    "payload = {",
    '    "resolvedVersion": resolved_version,',
    '    "diskBytes": disk_bytes,',
    '    "depCount": dep_count,',
    '    "fileCount": file_count,',
    '    "installMs": install_ms,',
    '    "importMs": import_ms,',
    '    "topHeavyDeps": top_heavy,',
    '    "installHooks": hooks,',
    '    "egressHosts": sorted(seen),',
    '    "caBundles": ca_bundles,',
    '    "caBundleEntries": ca_bundle_entries,',
    '    "fileTypeBreakdown": ftb,',
    '    "sandboxEnv": sandbox_env,',
    '    "diskAccounting": {',
    '        "apparentBytes": disk_bytes,',
    '        "allocatedBytes": disk_allocated_bytes,',
    '        "allocationUnitBytes": 512,',
    '        "allocationMethod": "st_blocks-512" if disk_allocated_bytes is not None else None,',
    '        "npmCache": None,',
    '        "python": {"cacheDisabled": True, "hardlinksCountedOnce": True},',
    '        "notes": [',
    '            "diskBytes remains the primary apparent-byte footprint from the purelib site-packages walk.",',
    '            "Allocated bytes use st_blocks in 512-byte units and count hardlinked files once; unavailable metrics stay null.",',
    '            "Python runs use cache-disabled installs, so no persistent cache saving is measured.",',
    '        ],',
    '    },',
    "}",
    'print("__BOOTTAX_JSON__:" + json.dumps(payload))',
    "PY_EOF",
  ].join("\n");
}

const VALID_HOOKS: Record<InstallHookName, true> = {
  preinstall: true,
  install: true,
  postinstall: true,
  setup_py: true,
};

function safeNonNegativeSafeInteger(value: unknown): number | null {
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  ) {
    return value;
  }
  return null;
}

function parseBoundedStringList(raw: unknown, max: number): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 214) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function parseOpportunityMetadata(raw: unknown): OpportunityMetadata | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const scanComplete = obj.scanComplete === true;
  const declared = scanComplete
    ? parseBoundedStringList(obj.declaredOptionalDependencies, 50)
    : null;
  const observed =
    scanComplete && declared !== null
      ? parseBoundedStringList(obj.observedOptionalDependencies, 50)
      : null;
  let duplicateVersions: DuplicateVersionGroup[] | null = null;
  if (scanComplete && Array.isArray(obj.duplicateVersions)) {
    duplicateVersions = [];
    for (const item of obj.duplicateVersions) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const group = item as Record<string, unknown>;
      if (typeof group.name !== "string" || group.name.trim().length === 0) continue;
      const versions = Array.isArray(group.versions)
        ? group.versions
            .filter((v): v is string => typeof v === "string")
            .map((v) => v.trim().slice(0, 80))
            .filter(Boolean)
            .slice(0, 8)
        : [];
      duplicateVersions.push({ name: group.name.trim().slice(0, 214), versions });
      if (duplicateVersions.length >= 10) break;
    }
  }
  let nativeRisks: NativeRisk[] | null = null;
  if (Array.isArray(obj.nativeRisks)) {
    nativeRisks = [];
    for (const item of obj.nativeRisks) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const risk = item as Record<string, unknown>;
      if (typeof risk.name !== "string" || risk.name.trim().length === 0) continue;
      nativeRisks.push({
        name: risk.name.trim().slice(0, 214),
        reason:
          typeof risk.reason === "string"
            ? risk.reason.trim().slice(0, 200)
            : "Platform-sensitive package metadata detected.",
      });
      if (nativeRisks.length >= 10) break;
    }
  }
  return {
    declaredOptionalDependencies: declared,
    observedOptionalDependencies: observed,
    duplicateVersions,
    nativeRisks,
    scanComplete,
  };
}

function parseDiskAccounting(raw: unknown): DiskAccounting | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const apparentBytes = safeNonNegativeSafeInteger(obj.apparentBytes);
  if (apparentBytes === null) return undefined;
  const allocatedBytes =
    obj.allocatedBytes === null || obj.allocatedBytes === undefined
      ? null
      : safeNonNegativeSafeInteger(obj.allocatedBytes);
  const rawMethod = obj.allocationMethod;
  const allocationMethod =
    allocatedBytes !== null &&
    (rawMethod === "gnu-du-B1" || rawMethod === "st_blocks-512")
      ? rawMethod
      : null;
  let npmCache: DiskAccounting["npmCache"] = null;
  if (obj.npmCache && typeof obj.npmCache === "object" && !Array.isArray(obj.npmCache)) {
    const cache = obj.npmCache as Record<string, unknown>;
    npmCache = {
      apparentBytes: safeNonNegativeSafeInteger(cache.apparentBytes),
      allocatedBytes: safeNonNegativeSafeInteger(cache.allocatedBytes),
      basis: "ephemeral-fresh-install-cache",
    };
  }
  let python: DiskAccounting["python"] = null;
  if (obj.python && typeof obj.python === "object" && !Array.isArray(obj.python)) {
    const py = obj.python as Record<string, unknown>;
    python = {
      cacheDisabled: py.cacheDisabled === true,
      hardlinksCountedOnce: py.hardlinksCountedOnce === true,
    };
  }
  const notes = Array.isArray(obj.notes)
    ? obj.notes
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().slice(0, 300))
        .filter(Boolean)
        .slice(0, 10)
    : [];
  const allocationUnitBytes =
    allocationMethod === "gnu-du-B1"
      ? 1
      : allocationMethod === "st_blocks-512"
        ? 512
        : null;
  return {
    apparentBytes,
    allocatedBytes,
    allocationUnitBytes,
    allocationMethod,
    npmCache,
    python,
    notes,
  };
}

const JSON_SENTINEL = "__BOOTTAX_JSON__:";
const NOT_FOUND_SENTINEL = "__BOOTTAX_ERR__:NOT_FOUND";
const INSTALL_FAILED_SENTINEL = "__BOOTTAX_ERR__:INSTALL_FAILED";

/**
 * Sentinel-driven parser. Errors carry fixed reason text only: guest stdout and
 * stderr (registry URLs, tokens echoed by npm, file paths) never reach the API.
 */
export function parseProbeOutput(
  stdout: string,
  stderr: string
): RawProbeMetrics {
  const combined = `${stdout}\n${stderr}`;

  for (const line of combined.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === NOT_FOUND_SENTINEL) {
      throw new ProbeNotFoundError(
        "Package or version was not found in the registry."
      );
    }
    if (trimmed.startsWith(INSTALL_FAILED_SENTINEL)) {
      throw new ProbeExecutionError(
        "Package installation failed inside the clean-room sandbox."
      );
    }
  }

  const jsonLine = stdout
    .split("\n")
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith(JSON_SENTINEL));

  if (!jsonLine) {
    throw new ProbeExecutionError(
      `Probe finished without a JSON payload${stderr.trim() ? " (guest stderr omitted)" : ""}.`
    );
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonLine.slice(JSON_SENTINEL.length)) as Record<
      string,
      unknown
    >;
  } catch {
    throw new ProbeExecutionError("Malformed probe JSON payload.");
  }

  const rawTop = Array.isArray(parsed.topHeavyDeps) ? parsed.topHeavyDeps : [];
  const topHeavyDeps: HeavyDep[] = rawTop
    .filter((d): d is Record<string, unknown> =>
      Boolean(d && typeof d === "object")
    )
    .slice(0, MAX_HEAVY_DEPS)
    .map((d) => ({
      name: String(d.name ?? "unknown"),
      bytes: Math.max(0, Number(d.bytes ?? 0) || 0),
      sharePct: Math.max(0, Math.min(100, Number(d.sharePct ?? 0) || 0)),
    }));

  const rawHooks = Array.isArray(parsed.installHooks)
    ? parsed.installHooks
    : [];
  const installHooks: InstallHook[] = rawHooks
    .filter((h): h is Record<string, unknown> =>
      Boolean(h && typeof h === "object")
    )
    .slice(0, MAX_HOOKS)
    .map((h) => {
      const hookStr = String(h.hook ?? "install") as InstallHookName;
      return {
        pkg: String(h.pkg ?? "unknown"),
        hook: VALID_HOOKS[hookStr] ? hookStr : "install",
        command: String(h.command ?? "").slice(0, HOOK_COMMAND_MAX),
      };
    });

  const rawEgress = Array.isArray(parsed.egressHosts) ? parsed.egressHosts : [];
  const egressHosts = rawEgress
    .map((h) => String(h).trim())
    .filter(Boolean)
    .slice(0, MAX_EGRESS_HOSTS);

  const rawCaBundles = Array.isArray(parsed.caBundles) ? parsed.caBundles : [];
  const caBundles = Array.from(
    new Set(
      rawCaBundles
        .filter((b): b is string => typeof b === "string")
        .map((b) => b.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, CA_BUNDLE_PATH_MAX))
        .filter(Boolean)
    )
  ).slice(0, MAX_CA_BUNDLES);

  const rawCaEntries = Array.isArray(parsed.caBundleEntries) ? parsed.caBundleEntries : [];
  const caBundleSeen = new Set<string>();
  const caBundleEntries: CaBundleEntry[] = [];
  for (const item of rawCaEntries) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const pathVal =
      typeof rec.path === "string"
        ? rec.path.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, CA_BUNDLE_PATH_MAX)
        : "";
    const shaVal = typeof rec.sha256 === "string" ? rec.sha256.trim().toLowerCase() : "";
    if (!pathVal || !/^[0-9a-f]{64}$/.test(shaVal) || caBundleSeen.has(pathVal)) continue;
    caBundleSeen.add(pathVal);
    caBundleEntries.push({ path: pathVal, sha256: shaVal });
    if (caBundleEntries.length >= MAX_CA_BUNDLES) break;
  }

  let fileTypeBreakdown: FileTypeBreakdown | undefined;
  if (parsed.fileTypeBreakdown && typeof parsed.fileTypeBreakdown === "object") {
    const ftb = parsed.fileTypeBreakdown as Record<string, unknown>;
    const runtimeBytes = safeNonNegativeSafeInteger(ftb.runtimeBytes);
    const sourceAndTestsBytes = safeNonNegativeSafeInteger(ftb.sourceAndTestsBytes);
    const typesBytes = safeNonNegativeSafeInteger(ftb.typesBytes);
    const otherBytes = safeNonNegativeSafeInteger(ftb.otherBytes);
    if (
      runtimeBytes !== null &&
      sourceAndTestsBytes !== null &&
      typesBytes !== null &&
      otherBytes !== null
    ) {
      fileTypeBreakdown = { runtimeBytes, sourceAndTestsBytes, typesBytes, otherBytes };
    }
  }

  let sandboxEnv: SandboxEnvironment | undefined;
  if (parsed.sandboxEnv && typeof parsed.sandboxEnv === "object") {
    const envObj = parsed.sandboxEnv as Record<string, unknown>;
    const cleanEnvStr = (v: unknown) =>
      typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 48) : "";
    const os = cleanEnvStr(envObj.os);
    const arch = cleanEnvStr(envObj.arch);
    const runtime = cleanEnvStr(envObj.runtime);
    const installer = cleanEnvStr(envObj.installer);
    if (os && arch && runtime && installer) {
      sandboxEnv = { os, arch, runtime, installer };
    }
  }

  const opportunityMetadata = parseOpportunityMetadata(parsed.opportunityMetadata);
  const diskAccounting = parseDiskAccounting(parsed.diskAccounting);
  return {
    resolvedVersion: String(parsed.resolvedVersion ?? "unknown"),
    diskBytes: Math.max(0, Number(parsed.diskBytes ?? 0) || 0),
    depCount: Math.max(0, Math.round(Number(parsed.depCount ?? 0) || 0)),
    fileCount: Math.max(0, Math.round(Number(parsed.fileCount ?? 0) || 0)),
    installMs: Math.max(0, Math.round(Number(parsed.installMs ?? 0) || 0)),
    importMs:
      typeof parsed.importMs === "number" && Number.isFinite(parsed.importMs)
        ? Math.max(0, Math.round(parsed.importMs))
        : null,
    topHeavyDeps,
    installHooks,
    egressHosts,
    hookNetwork: parseHookNetwork(parsed.hookEvents, installHooks),
    ...(caBundles.length > 0 ? { caBundles } : {}),
    ...(caBundleEntries.length > 0 ? { caBundleEntries } : {}),
    ...(fileTypeBreakdown ? { fileTypeBreakdown } : {}),
    ...(sandboxEnv ? { sandboxEnv } : {}),
    ...(opportunityMetadata ? { opportunityMetadata } : {}),
    ...(diskAccounting ? { diskAccounting } : {}),
  };
}
