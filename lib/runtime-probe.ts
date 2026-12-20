// lib/runtime-probe.ts
// Builds the disposable guest runtime probe script. The server chooses the
// exact package spec, reviewed bin name, fixed args and budgets; none of these
// values can come from a client request.
import { MCP_GUEST_CLIENT_SOURCE } from "./mcp-guest-source";
import {
  RUNTIME_MAX_MESSAGE_BYTES,
  RUNTIME_MAX_PAGINATION_REQUESTS,
  RUNTIME_MAX_SCHEMA_DEPTH,
  RUNTIME_MAX_TOOLS,
  RUNTIME_MAX_TOTAL_OUTPUT_BYTES,
  RUNTIME_MAX_TOTAL_TOOL_BYTES,
  RUNTIME_MCP_REQUEST_TIMEOUT_MS,
  RUNTIME_MCP_STARTUP_TIMEOUT_MS,
  RUNTIME_MCP_TOTAL_TIMEOUT_MS,
} from "./runtime-contract";
import type { RuntimeProfile } from "./runtime-allowlist";

const SAFE_TOKEN_RE =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[a-z0-9][a-z0-9._+-]*)?$/i;
const SAFE_BIN_RE = /^[a-z0-9][a-z0-9._-]{0,100}$/;
const SAFE_ARG_RE = /^[A-Za-z0-9-][A-Za-z0-9._:=+-]{0,100}$/;

function assertSafeToken(token: string, label: string): void {
  if (!token || token.length > 214 || !SAFE_TOKEN_RE.test(token)) {
    throw new Error(`Unsafe ${label} passed to runtime probe builder.`);
  }
}

export function buildRuntimeProbeScript(
  exactSpec: string,
  profile: RuntimeProfile
): string {
  assertSafeToken(exactSpec, "npm installSpec");
  assertSafeToken(profile.pkg, "npm pkgName");
  if (!SAFE_BIN_RE.test(profile.binName)) {
    throw new Error("Unsafe runtime bin name.");
  }
  if (profile.fixedArgs.length > 10) {
    throw new Error("Too many fixed runtime arguments.");
  }
  for (const arg of profile.fixedArgs) {
    if (!SAFE_ARG_RE.test(arg)) {
      throw new Error("Unsafe fixed runtime argument.");
    }
  }
  const argsB64 = Buffer.from(JSON.stringify(profile.fixedArgs), "utf8").toString(
    "base64"
  );
  const guestB64 = Buffer.from(MCP_GUEST_CLIENT_SOURCE, "utf8").toString(
    "base64"
  );

  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "",
    `SPEC='${exactSpec}'`,
    `PKG_NAME='${profile.pkg}'`,
    `BIN_NAME='${profile.binName}'`,
    `ARGS_B64='${argsB64}'`,
    `REQUIRES_DIR='${profile.requiresSandboxDirectoryArg ? "1" : "0"}'`,
    "",
    'ROOT="$(mktemp -d /tmp/boottax-rt-XXXXXX)"',
    'PROJECT_DIR="$ROOT/project"',
    'HOME_DIR="$ROOT/home"',
    'WORKSPACE_DIR="$ROOT/workspace"',
    'INSTR_DIR="$ROOT/instr"',
    'CACHE_DIR="$INSTR_DIR/npm-cache"',
    'STRACE_LOG="$INSTR_DIR/strace.log"',
    'mkdir -p "$PROJECT_DIR" "$HOME_DIR" "$WORKSPACE_DIR" "$INSTR_DIR" "$CACHE_DIR"',
    'mkdir -p "$HOME_DIR/.cache" "$HOME_DIR/.config" "$HOME_DIR/.local/share" "$HOME_DIR/tmp" "$HOME_DIR/.npm"',
    'cd "$PROJECT_DIR"',
    'printf \'{"name":"boottax-runtime-probe","private":true}\\n\' > package.json',
    "",
    "INSTALL_RC=0",
    'npm install --no-audit --no-fund --prefer-online --cache "$CACHE_DIR" -- "$SPEC" >/dev/null 2>"$INSTR_DIR/npm-err.log" || INSTALL_RC=$?',
    'if [ "$INSTALL_RC" -ne 0 ]; then',
    '  if grep -qiE "E404|404 Not Found|is not in this registry|No matching version found" "$INSTR_DIR/npm-err.log"; then',
    '    printf "__BOOTTAX_RUNTIME_ERR__:NOT_FOUND\\n"',
    "    exit 2",
    "  fi",
    '  printf "__BOOTTAX_RUNTIME_ERR__:INSTALL_FAILED\\n"',
    "  exit 3",
    "fi",
    'if [ ! -d node_modules ]; then',
    '  printf "__BOOTTAX_RUNTIME_ERR__:INSTALL_FAILED\\n"',
    "  exit 3",
    "fi",
    "",
    `printf '%s' '${guestB64}' | base64 -d > "$INSTR_DIR/mcp-runtime.js"`,
    'STRACE_BIN=""',
    'STRACE_STATUS="absent"',
    'if command -v strace >/dev/null 2>&1; then',
    '  if strace -f -o /dev/null node -e "" >/dev/null 2>&1; then',
    '    STRACE_BIN="$(command -v strace)"',
    '    STRACE_STATUS="available"',
    '  else',
    '    STRACE_STATUS="unusable"',
    '  fi',
    'fi',
    "",
    'export RT_PROJECT_DIR="$PROJECT_DIR"',
    'export RT_HOME_DIR="$HOME_DIR"',
    'export RT_WORKSPACE_DIR="$WORKSPACE_DIR"',
    'export RT_INSTR_DIR="$INSTR_DIR"',
    'export RT_PKG="$PKG_NAME"',
    'export RT_BIN_NAME="$BIN_NAME"',
    'export RT_ARGS_B64="$ARGS_B64"',
    'export RT_REQUIRES_DIR="$REQUIRES_DIR"',
    `export RT_MCP_STARTUP_TIMEOUT_MS='${RUNTIME_MCP_STARTUP_TIMEOUT_MS}'`,
    `export RT_MCP_REQUEST_TIMEOUT_MS='${RUNTIME_MCP_REQUEST_TIMEOUT_MS}'`,
    `export RT_MCP_TOTAL_TIMEOUT_MS='${RUNTIME_MCP_TOTAL_TIMEOUT_MS}'`,
    `export RT_MAX_MESSAGE_BYTES='${RUNTIME_MAX_MESSAGE_BYTES}'`,
    `export RT_MAX_TOTAL_OUTPUT_BYTES='${RUNTIME_MAX_TOTAL_OUTPUT_BYTES}'`,
    `export RT_MAX_TOOLS='${RUNTIME_MAX_TOOLS}'`,
    `export RT_MAX_PAGINATION_REQUESTS='${RUNTIME_MAX_PAGINATION_REQUESTS}'`,
    `export RT_MAX_SCHEMA_DEPTH='${RUNTIME_MAX_SCHEMA_DEPTH}'`,
    `export RT_MAX_TOTAL_TOOL_BYTES='${RUNTIME_MAX_TOTAL_TOOL_BYTES}'`,
    'export RT_STRACE_BIN="$STRACE_BIN"',
    'export RT_STRACE_STATUS="$STRACE_STATUS"',
    'export RT_STRACE_LOG="$STRACE_LOG"',
    'node "$INSTR_DIR/mcp-runtime.js"',
  ].join("\n");
}
