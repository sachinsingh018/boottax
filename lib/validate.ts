// lib/validate.ts
import type { Ecosystem } from "./types";

export interface ValidatedSpec {
  ok: true;
  ecosystem: Ecosystem;
  /** Canonical package name without version (e.g. "@playwright/mcp" or "zod"). */
  pkg: string;
  /** Exact version or dist-tag ("latest" when omitted). */
  version: string;
  /** Exact install argument safe to pass to npm or uv (e.g. "zod@3.24.0" or "zod"). */
  installSpec: string;
  /** Original sanitized spec string. */
  requestedSpec: string;
}

export interface ValidationFailure {
  ok: false;
  error: string;
}

export type ValidationResult = ValidatedSpec | ValidationFailure;

const MAX_SPEC_LENGTH = 214;

const NPM_PKG_RE =
  /^(?:@[a-z0-9][a-z0-9._-]{0,99}\/)?[a-z0-9][a-z0-9._-]{0,213}$/;
const NPM_VER_RE =
  /^(?:latest|next|beta|canary|rc|\d+\.\d+\.\d+(?:-[a-z0-9][a-z0-9.-]{0,40})?)$/i;

const PYPI_PKG_RE = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/i;
const PYPI_VER_RE =
  /^\d+(?:\.\d+){0,3}(?:(?:a|b|rc|post|dev)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/i;

/**
 * Raw C0/C1 control characters, DEL and Unicode line separators.
 * Tested against the UNTRIMMED input on purpose: `String.prototype.trim()`
 * silently strips leading/trailing \n, \r and \t, so a post-trim deny-list
 * would let control characters reach Redis keys and Luxor probe arguments.
 */
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

/**
 * Shared deny-list applied after trimming. `=` is deliberately absent because
 * exact PyPI pins (`FastAPI==0.115.0`) require it; equality is policed
 * per-ecosystem by hasOnlyPinEquals() instead of being banned outright.
 */
const FORBIDDEN_PATTERNS: RegExp[] = [
  /\s/,
  /[;|&$`()<>\\"'*?!#~{}[\]]/,
  /^(?:https?|git\+https?|ssh|file|github|gitlab|bitbucket|npm|jsr):/i,
  /\.\./,
  /^[-./]/,
];

const INVALID_SPEC_ERROR =
  "Invalid package spec. Pass a plain registry package name (no URLs, paths, flags, or shell characters).";

const RECEIPT_ID_RE = /^[a-zA-Z0-9_-]{8,24}$/;

/**
 * npm specs never contain `=`; a PyPI spec may contain exactly one `==`
 * separator (PEP 440 exact pin). Every other equality shape (`=`, `===`,
 * repeated pins, flag assignments such as `--registry=...`) is rejected here
 * so it can never reach `npm install` or `uv pip install`.
 */
function hasOnlyPinEquals(input: string, ecosystem: Ecosystem): boolean {
  const firstEq = input.indexOf("=");
  if (firstEq === -1) return true;
  if (ecosystem !== "pypi") return false;
  return input[firstEq + 1] === "=" && input.indexOf("=", firstEq + 2) === -1;
}

const COMMAND_PREFIXES: ReadonlyArray<{
  re: RegExp;
  ecosystem: Ecosystem;
}> = [
  { re: /^uv\s+pip\s+install\s+/i, ecosystem: "pypi" },
  { re: /^pip3?\s+install\s+/i, ecosystem: "pypi" },
  { re: /^uvx\s+/i, ecosystem: "pypi" },
  { re: /^pip3?\s+/i, ecosystem: "pypi" },
  { re: /^npm\s+(?:i|install)\s+/i, ecosystem: "npm" },
  { re: /^pnpm\s+(?:add|dlx)\s+/i, ecosystem: "npm" },
  { re: /^yarn\s+add\s+/i, ecosystem: "npm" },
  { re: /^npx\s+/i, ecosystem: "npm" },
  { re: /^bunx\s+/i, ecosystem: "npm" },
];

/**
 * Extracts the package token and inferred ecosystem from pasted CLI snippets
 * such as `npx -y @playwright/mcp` or `uv pip install -U mcp-server-git`.
 * The returned `pkg` MUST still pass validatePackageSpec().
 */
export function extractCommandSpec(raw: string): {
  pkg: string;
  ecosystem: Ecosystem | null;
} {
  const trimmed = raw.trim();
  for (const { re, ecosystem } of COMMAND_PREFIXES) {
    const match = trimmed.match(re);
    if (match) {
      const rest = trimmed.slice(match[0].length).trim();
      const tokens = rest ? rest.split(/\s+/) : [];
      const pkg = tokens.find((t) => !t.startsWith("-")) ?? "";
      return { pkg, ecosystem };
    }
  }
  return { pkg: trimmed, ecosystem: null };
}

/**
 * Convenience helper for the UI search box: extracts a single package token
 * from pasted CLI snippets such as `npx -y @playwright/mcp` or `npm i zod`.
 * The returned token MUST still pass validatePackageSpec().
 */
export function extractPackageFromCommand(raw: string): string {
  return extractCommandSpec(raw).pkg;
}

export function isValidEcosystem(value: string): value is Ecosystem {
  return value === "npm" || value === "pypi";
}

export function isValidReceiptId(id: string): boolean {
  return RECEIPT_ID_RE.test(id);
}

export function validatePackageSpec(
  rawPkg: string,
  rawEcosystem: string = "npm"
): ValidationResult {
  if (CONTROL_CHAR_RE.test(rawEcosystem)) {
    return {
      ok: false,
      error: 'Unsupported ecosystem. Expected "npm" or "pypi".',
    };
  }

  const eco = rawEcosystem.trim().toLowerCase();
  if (!isValidEcosystem(eco)) {
    return {
      ok: false,
      error: `Unsupported ecosystem "${rawEcosystem.slice(0, 32)}". Expected "npm" or "pypi".`,
    };
  }

  // Checked before trimming so control characters at either end are rejected
  // instead of being silently stripped into a valid-looking spec.
  if (CONTROL_CHAR_RE.test(rawPkg)) {
    return { ok: false, error: INVALID_SPEC_ERROR };
  }

  const trimmed = rawPkg.trim();
  if (!trimmed) {
    return { ok: false, error: "Package name is required." };
  }

  if (trimmed.length > MAX_SPEC_LENGTH) {
    return {
      ok: false,
      error: `Package spec exceeds the ${MAX_SPEC_LENGTH}-character maximum length.`,
    };
  }

  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { ok: false, error: INVALID_SPEC_ERROR };
    }
  }

  if (!hasOnlyPinEquals(trimmed, eco)) {
    return { ok: false, error: INVALID_SPEC_ERROR };
  }

  if (eco === "npm") {
    return validateNpmSpec(trimmed);
  }
  return validatePypiSpec(trimmed);
}

function validateNpmSpec(input: string): ValidationResult {
  let rawName = input;
  let version = "latest";

  if (input.startsWith("@")) {
    const slashIdx = input.indexOf("/");
    if (slashIdx <= 1 || slashIdx === input.length - 1) {
      return {
        ok: false,
        error: "Scoped npm packages must use the form @scope/package.",
      };
    }
    const secondSlash = input.indexOf("/", slashIdx + 1);
    if (secondSlash !== -1) {
      return {
        ok: false,
        error: "Scoped npm package names cannot contain subpaths.",
      };
    }
    const verAtIdx = input.indexOf("@", slashIdx + 1);
    if (verAtIdx !== -1) {
      rawName = input.slice(0, verAtIdx);
      version = input.slice(verAtIdx + 1);
    }
  } else {
    if (input.includes("/")) {
      return {
        ok: false,
        error: "Unscoped npm package names cannot contain slashes or paths.",
      };
    }
    const verAtIdx = input.indexOf("@");
    if (verAtIdx > 0) {
      rawName = input.slice(0, verAtIdx);
      version = input.slice(verAtIdx + 1);
    }
  }

  const normalizedPkg = rawName.toLowerCase();
  if (
    !NPM_PKG_RE.test(normalizedPkg) ||
    normalizedPkg.endsWith(".") ||
    normalizedPkg === "node_modules" ||
    normalizedPkg === "favicon.ico"
  ) {
    return {
      ok: false,
      error: `Invalid npm package name "${rawName}".`,
    };
  }

  if (!version || !NPM_VER_RE.test(version)) {
    return {
      ok: false,
      error: `Invalid npm version "${version}". Use an exact version (e.g. 2.4.3) or tag (latest, next, beta).`,
    };
  }

  const normalizedVer = version.toLowerCase();
  const installSpec =
    normalizedVer === "latest"
      ? normalizedPkg
      : `${normalizedPkg}@${normalizedVer}`;

  return {
    ok: true,
    ecosystem: "npm",
    pkg: normalizedPkg,
    version: normalizedVer,
    installSpec,
    requestedSpec: installSpec,
  };
}

function validatePypiSpec(input: string): ValidationResult {
  if (input.includes("/") || input.includes("@")) {
    return {
      ok: false,
      error: "PyPI package specs must not contain slashes or @ references.",
    };
  }

  // hasOnlyPinEquals() guarantees at most one `==` (and no lone `=`), so the
  // first occurrence is the only possible version separator.
  const eqIdx = input.indexOf("==");
  let rawName = input;
  let version = "latest";

  if (eqIdx !== -1) {
    rawName = input.slice(0, eqIdx);
    version = input.slice(eqIdx + 2);
  }

  if (!PYPI_PKG_RE.test(rawName)) {
    return {
      ok: false,
      error: `Invalid PyPI package name "${rawName}".`,
    };
  }

  // Every explicit `==` pin must be a real PEP 440 version. Only an omitted
  // pin defaults to the unpinned "latest"; an explicit pin is never silently
  // downgraded to it (e.g. "fastapi==latest" must fail, not unpin).
  if (eqIdx !== -1 && !PYPI_VER_RE.test(version)) {
    return {
      ok: false,
      error: `Invalid PyPI version "${version}". Use an exact PEP 440 version (e.g. 2.32.3).`,
    };
  }

  // PEP 503 canonical normalization
  const normalizedPkg = rawName.toLowerCase().replace(/[-_.]+/g, "-");
  const normalizedVer = version.toLowerCase();
  const installSpec =
    normalizedVer === "latest"
      ? normalizedPkg
      : `${normalizedPkg}==${normalizedVer}`;

  return {
    ok: true,
    ecosystem: "pypi",
    pkg: normalizedPkg,
    version: normalizedVer,
    installSpec,
    requestedSpec: installSpec,
  };
}
