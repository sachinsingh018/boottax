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
import type { HookNetwork, HeavyDep, InstallHook, InstallHookName } from "./types";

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
    'PKG_NAME="$PKG_NAME" DISK_BYTES="$DISK_BYTES" FILE_COUNT="$FILE_COUNT" INSTALL_MS="$INSTALL_MS" IMPORT_MS="$IMPORT_MS" TOP5_FILE="$TOP5_FILE" STRACE_LOG="$STRACE_LOG" DNS_LOG="$DNS_LOG" node - <<\'NODE_EOF\'',
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "",
    "const pkgName = process.env.PKG_NAME;",
    'const diskBytes = Number(process.env.DISK_BYTES || "0");',
    'const fileCount = Number(process.env.FILE_COUNT || "0");',
    'const installMs = Number(process.env.INSTALL_MS || "0");',
    'const rawImport = (process.env.IMPORT_MS || "").trim();',
    'const importMs = /^\\d+$/.test(rawImport) ? Number(rawImport) : null;',
    "",
    'let resolvedVersion = "unknown";',
    "try {",
    '  const targetPkgJson = JSON.parse(fs.readFileSync(path.join("node_modules", pkgName, "package.json"), "utf8"));',
    '  if (typeof targetPkgJson.version === "string") resolvedVersion = targetPkgJson.version;',
    "} catch {}",
    "",
    "const hooks = [];",
    "let totalInstalledPackages = 0;",
    'const HOOK_NAMES = ["preinstall", "install", "postinstall"];',
    "",
    "function walkNodeModules(nmDir) {",
    "  let entries;",
    "  try {",
    "    entries = fs.readdirSync(nmDir, { withFileTypes: true });",
    "  } catch {",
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
    "      if (pj.scripts && typeof pj.scripts === \"object\" && hooks.length < 25) {",
    "        for (const h of HOOK_NAMES) {",
    "          const cmd = pj.scripts[h];",
    '          if (typeof cmd === "string" && cmd.trim()) {',
    "            hooks.push({ pkg: name, hook: h, command: cmd.trim().slice(0, 160) });",
    "          }",
    "        }",
    "      }",
    "    } catch {}",
    "  }",
    '  const nestedNm = path.join(pkgDir, "node_modules");',
    "  if (fs.existsSync(nestedNm)) walkNodeModules(nestedNm);",
    "}",
    "",
    'walkNodeModules("node_modules");',
    "const depCount = Math.max(0, totalInstalledPackages - 1);",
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
    'PKG_NAME="$PKG_NAME" INSTALL_MS="$INSTALL_MS" STRACE_LOG="$STRACE_LOG" DNS_LOG="$DNS_LOG" ERR_LOG="$ERR_LOG" "$VENV_DIR/bin/python" - <<\'PY_EOF\'',
    "import importlib, importlib.metadata, json, os, pathlib, re, sysconfig, time",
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
    "for root, _, files in os.walk(sp_path):",
    "    for f in files:",
    "        fp = os.path.join(root, f)",
    "        if not os.path.islink(fp):",
    "            try:",
    "                disk_bytes += os.path.getsize(fp)",
    "                file_count += 1",
    "            except OSError:",
    "                pass",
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
  };
}
