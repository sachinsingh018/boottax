# BootTax Implementation Plan (Merry Shipmas 2026)

This document is the complete, execution-ready engineering specification for BootTax, a zero-login clean-room package profiler that measures the real cold-install disk weight, transitive dependency explosion, lifecycle install hooks, and cold-boot latency of any npm package (v1) or PyPI package via `uv` (v2) inside an ephemeral Luxor Agent Cloud microVM. Every run issues a permanent thermal-receipt permalink, a 1200x630 Open Graph card, an embeddable Shields-style README SVG badge, and a Fetch.ai Agentverse Hosted Agent discoverable on ASI:One. All four mandatory engineering fixes are baked directly into the drop-in modules below: explicit `try/finally { await session.close(); }` lifecycle disposal in `lib/luxor.ts` (zero `await using` or `session.release()`), scoped `@org/pkg` expansion for `du -sb` in `lib/probes.ts`, an env-driven `<MerryShipmasCounter />` mount point in `app/layout.tsx`, dual `GET` (SSE) and `POST` (JSON with `x-boottax-agent-secret` rate-limit bypass) on `/api/profile`, and zero login or payment UI across six pre-seeded demo pills.

Three December 2026 toolchain realities govern the dependency pins and configuration files so `npm run build` passes on the first run. First, Next.js 16.5.3 enforces strictly asynchronous `params` (`Promise<{ ... }>`) in every dynamic Route Handler and page, and wires Tailwind CSS v4 (4.3.5) through `@tailwindcss/turbopack` in `next.config.ts` without a `postcss.config.mjs` file, deliberately omitting `as: "*.css"`, which breaks CSS modules in Tailwind 4.3.5. Second, `typescript` is pinned to `^5.9.3` while keeping `tsconfig.json` compliant with TypeScript 6 and 7 defaults (no deprecated `baseUrl`, explicit `"types": ["node"]`), because TypeScript 7.0.2 does not yet expose a JavaScript compiler API for third-party tooling and surfaced detection issues in Next.js 16. Third, `@upstash/redis` (`^1.41.1`) does not implement `zrevrange` (requiring `zrange(..., { rev: true })` instead), and `next/og` (`ImageResponse`) requires a local `.ttf` or `.otf` font loaded via a literal `join(process.cwd(), ...)` path plus `outputFileTracingIncludes` (never `.woff2`, and staying well within Next.js's 500 KB `ImageResponse` asset budget).

Separating read-heavy viral surfaces (`/r/[id]`, `/api/og/[id]`, `/api/badge/...`) from compute-backed profiling (`/api/profile`) protects both Luxor's 5-concurrent-sandbox Starter tier limit and Upstash's free-tier command budget during a Show HN or Reddit traffic spike. Resolving the npm abbreviated packument and checking the 24-hour cache before touching the sliding-window rate limiter or booting a Luxor VM guarantees that typo queries fail rapidly over a single registry HTTP check at zero sandbox cost, while clicks on the six pre-seeded demo pills return instantaneously without consuming per-IP quotas.

## Section 1: Exact File Tree, `package.json` and `.env.local.example`

### Exact Repository File Tree

Files marked `[Shelled AI Slice]` are generated and tested inside the Shelled AI multi-agent workspace (Section 4) against the immutable TypeScript contracts in `lib/types.ts`, `lib/validate.ts`, and `lib/format.ts`; all remaining files are scaffolded directly by your primary coding agent.

```text
boottax/
├── agent/
│   ├── boottax_agent.py                 # Fetch.ai Agentverse Hosted Blank Agent (ACP 0.3.0)
│   └── AGENTVERSE_README.md             # ASI:One discovery-tuned README & keywords
├── app/
│   ├── api/
│   │   ├── badge/
│   │   │   └── [ecosystem]/
│   │   │       └── [...pkg]/
│   │   │           └── route.ts         # [Shelled AI Slice] Shields-style SVG badge
│   │   ├── og/
│   │   │   └── [id]/
│   │   │       └── route.ts             # 1200x630 Satori ImageResponse thermal receipt PNG
│   │   ├── profile/
│   │   │   └── route.ts                 # Dual GET (SSE progress) + POST (JSON) profiler
│   │   └── receipts/
│   │       └── route.ts                 # GET recent receipts list (live feed + v3 leaderboard)
│   ├── r/
│   │   └── [id]/
│   │       └── page.tsx                 # Permanent receipt permalink w/ dynamic OG metadata
│   ├── globals.css                      # Tailwind v4 @import "tailwindcss"; + theme tokens
│   ├── layout.tsx                       # Root layout with <MerryShipmasCounter /> (Fix 3)
│   └── page.tsx                         # Zero-login paste-and-run home + 6 demo pills
├── components/
│   ├── MerryShipmasCounter.tsx          # Fix 3: Env-driven / drop-in Real Users Counter mount
│   ├── ProfileClient.tsx                # Paste-and-run input, 6 demo pills, live SSE ticker
│   └── ThermalReceipt.tsx               # [Shelled AI Slice] #FAF8F2 thermal receipt component
├── lib/
│   ├── format.ts                        # Byte, duration, verdict, XML & markdown formatters
│   ├── luxor.ts                         # Fix 1: @luxorai/sandbox try/finally close + preflight
│   ├── npm-registry.ts                  # Abbreviated packument pre-check & TIMED_OUT_HEAVY fallback
│   ├── probes.ts                        # Fix 2: v1 npm scoped du -sb + v2 uv/PyPI & strace/tcpdump
│   ├── redis.ts                         # Upstash: receipts, 24h cache, singleflight, ratelimit, zset
│   ├── types.ts                         # Shared TypeScript data contract
│   └── validate.ts                      # Strict allowlist regexes rejecting injection/URLs/paths
├── public/
│   └── fonts/
│       └── JetBrainsMono-Regular.ttf    # Bundled local TTF font for next/og (never .woff2)
├── scripts/
│   ├── preflight-luxor.ts               # 1-command Windows 11 Luxor + Upstash verification
│   └── seed-demos.ts                    # Post-deploy seeder for the 6 pre-seeded demo pills
├── tests/
│   └── validate-format.test.ts          # [Shelled AI Slice] Vitest unit test suite
├── .env.local.example                   # Environment template
├── next.config.ts                       # Turbopack Tailwind v4, serverExternalPackages, NFT fonts
├── package.json                         # Pinned Node 22+ & Next.js 16.5 dependencies
├── tsconfig.json                        # Strict TypeScript config (TS 5.9/6/7 clean)
└── vitest.config.ts                     # Vitest 5 config with @/ path alias
```

### `package.json`

All packages below are pinned to current December 2026 majors compatible with Node.js `>=22.12.0` (the minimum floor required by Vitest 5 and `@luxorai/sandbox`) and Next.js 16.5 App Router. Because the `luxor` CLI only supports `linux/amd64` and `darwin/arm64` (no native Windows binary), Windows 11 development relies exclusively on `@luxorai/sandbox` via `tsx`.

```json
{
  "name": "boottax",
  "version": "0.1.0",
  "private": true,
  "engines": {
    "node": ">=22.12.0"
  },
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest",
    "preflight": "tsx scripts/preflight-luxor.ts",
    "seed:demos": "tsx scripts/seed-demos.ts"
  },
  "dependencies": {
    "@luxorai/sandbox": "^1.12.2",
    "@upstash/ratelimit": "^2.2.4",
    "@upstash/redis": "^1.41.1",
    "next": "^16.5.3",
    "react": "^19.3.1",
    "react-dom": "^19.3.1"
  },
  "devDependencies": {
    "@tailwindcss/turbopack": "^4.3.5",
    "@types/node": "^22.15.0",
    "@types/react": "^19.3.0",
    "@types/react-dom": "^19.3.0",
    "tailwindcss": "^4.3.5",
    "tsx": "^4.23.16",
    "typescript": "^5.9.3",
    "vite": "^6.4.1",
    "vitest": "^5.1.2"
  }
}
```

### `next.config.ts`, `tsconfig.json` and `vitest.config.ts`

Three keys in `next.config.ts` prevent Vercel deployment traps: `serverExternalPackages` keeps `@luxorai/sandbox`'s ConnectRPC and `node:http2` transport unbundled, `outputFileTracingIncludes` ensures Vercel packages `public/fonts/JetBrainsMono-Regular.ttf` into the `/api/og/[id]` serverless archive despite dynamic `readFile` resolution, and `turbopack.rules` activates Tailwind CSS v4 directly under Next.js 16.5's default Turbopack pipeline without a `postcss.config.mjs` file.

```ts
// next.config.ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["@luxorai/sandbox"],
  outputFileTracingIncludes: {
    "/api/og/[id]": ["./public/fonts/**"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
      },
    },
  },
};

export default nextConfig;
```

`tsconfig.json` enables `strict: true`, targets `ES2022` (removing any reliance on `ESNext.Disposable` because Fix 1 uses explicit `try/finally`), omits deprecated `baseUrl`, and lists `"types": ["node"]` explicitly for clean forward compatibility with TypeScript 6 and 7.

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["dom", "dom.iterable", "es2022"],
    "allowJs": false,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "react-jsx",
    "incremental": true,
    "types": ["node"],
    "plugins": [{ "name": "next" }],
    "paths": {
      "@/*": ["./*"]
    }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

```ts
// vitest.config.ts
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(__dirname, "."),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
```

### `.env.local.example`

```ini
# Required: Luxor Agent Cloud Sandbox key (MUST start with lx_ or tk_; other values are ignored by SDK)
LUXOR_API_KEY=lx_replace_with_your_luxor_api_key

# Required: Upstash Redis REST credentials (free tier)
UPSTASH_REDIS_REST_URL=https://replace-me.upstash.io
UPSTASH_REDIS_REST_TOKEN=replace_with_your_upstash_rest_token

# Required: Shared secret bypassing per-IP rate limits for Fetch.ai Agentverse & demo seeding
# Generate in PowerShell: -join ((1..32) | % { "{0:x2}" -f (Get-Random -Max 256) })
BOOTTAX_AGENT_SECRET=replace_with_64_char_random_hex_secret

# Required in production: Canonical origin (no trailing slash) for permalinks, OG tags & README badges
NEXT_PUBLIC_SITE_URL=http://localhost:3000

# Optional (Fix 3): Merry Shipmas Real Users Counter snippet attributes from app.merryshipmas.com
# Leave blank until you copy your exact snippet after registering the live URL
NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC=
NEXT_PUBLIC_MERRYSHIPMAS_PROJECT_ID=

# Feature flags (enable during v2 Friday night sprint)
ENABLE_PYPI_V2=false
ENABLE_EGRESS_TRACE_V2=false
# Optional v2 snapshot ID if uv/strace were baked into a custom Luxor snapshot
LUXOR_SNAPSHOT_ID=
```

## Section 2: Shared Data Contract (`lib/types.ts`)

This single file serves as the canonical contract shared across `/api/profile`, Upstash Redis persistence, `app/api/og/[id]/route.ts`, `app/api/badge/[ecosystem]/[...pkg]/route.ts`, `components/ThermalReceipt.tsx`, `components/ProfileClient.tsx`, and the Shelled AI Power-Up slice.

```ts
// lib/types.ts

export type Ecosystem = "npm" | "pypi";

export type ReceiptStatus = "MEASURED" | "TIMED_OUT_HEAVY" | "FAILED";

export type InstallHookName =
  | "preinstall"
  | "install"
  | "postinstall"
  | "setup_py";

export type VerdictTier =
  | "FEATHERWEIGHT"
  | "MODERATE"
  | "HEAVYWEIGHT"
  | "CHONKY"
  | "EXTREME";

export interface InstallHook {
  /** Full package name declaring the hook (preserves @scope/pkg). */
  pkg: string;
  hook: InstallHookName;
  /** Command string truncated to 160 chars for safe storage and display. */
  command: string;
}

export interface HeavyDep {
  /** Full package name, preserving @scope/pkg for scoped npm packages (Fix 2). */
  name: string;
  /** Unpacked directory size in bytes via du -sb (or PyPI RECORD sum). */
  bytes: number;
  /** Percentage of total installed diskBytes, rounded to 1 decimal place (0..100). */
  sharePct: number;
}

export interface Receipt {
  /** 10-char URL-safe permanent receipt identifier. */
  id: string;
  ecosystem: Ecosystem;
  /** Canonical normalized package name (e.g. "@modelcontextprotocol/server-filesystem"). */
  pkg: string;
  /** Original validated package spec (e.g. "@playwright/mcp@0.0.87" or "zod"). */
  requestedSpec: string;
  /** Exact installed version or registry-resolved dist-tag version. */
  resolvedVersion: string;
  status: ReceiptStatus;
  verdict: VerdictTier;
  /** Total unpacked disk footprint in bytes (node_modules or venv site-packages). */
  diskBytes: number;
  /** Transitive dependency count excluding the target package itself (direct dep count on fallback). */
  depCount: number;
  /** Total regular files written to disk during install (null if unavailable on fallback). */
  fileCount: number | null;
  /** Clean-room package install wall-clock duration in milliseconds. */
  installMs: number;
  /** Cold require/import check in milliseconds (null if CLI stdio server or fallback). */
  importMs: number | null;
  /** Total perceived cold-boot tax: installMs + (importMs ?? 0). */
  coldBootMs: number;
  /** Top 5 heaviest dependencies sorted descending by bytes. */
  topHeavyDeps: HeavyDep[];
  /** Lifecycle scripts detected across the installed dependency tree. */
  installHooks: InstallHook[];
  /** True if installHooks is non-empty OR registry metadata sets hasInstallScript=true. */
  hasInstallScripts: boolean;
  /** v2: Unique remote hosts or IP:port targets contacted during install under strace/tcpdump. */
  egressHosts: string[];
  /** Luxor microVM boot overhead in ms (reported separately; excluded from installMs). */
  sandboxBootMs: number | null;
  /** Human-readable explanation when status === "TIMED_OUT_HEAVY". */
  fallbackReason: string | null;
  /** ISO-8601 UTC timestamp of measurement. */
  createdAt: string;
  /** Transient API response hint indicating a 24h Redis cache hit. */
  cached?: boolean;
}

export type SseStage =
  | "validating"
  | "cache_hit"
  | "waiting_inflight"
  | "booting_vm"
  | "installing"
  | "measuring"
  | "complete"
  | "fallback"
  | "error";

export type ProfileErrorCode =
  | "INVALID_PACKAGE"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "UNSUPPORTED_ECOSYSTEM"
  | "INTERNAL_ERROR";

export interface SseProgressEvent {
  stage: SseStage;
  message: string;
  elapsedMs: number;
  receipt?: Receipt;
  error?: {
    code: ProfileErrorCode;
    message: string;
    retryAfterSeconds?: number;
  };
}

export interface ProfileJsonResponse {
  ok: boolean;
  receipt?: Receipt;
  error?: {
    code: ProfileErrorCode;
    message: string;
    retryAfterSeconds?: number;
  };
}

export interface DemoPackagePill {
  ecosystem: Ecosystem;
  pkg: string;
  label: string;
  hint: string;
}

export const DEMO_PACKAGES: readonly DemoPackagePill[] = [
  {
    ecosystem: "npm",
    pkg: "@modelcontextprotocol/server-filesystem",
    label: "@modelcontextprotocol/server-filesystem",
    hint: "Official MCP server",
  },
  {
    ecosystem: "npm",
    pkg: "@playwright/mcp",
    label: "@playwright/mcp",
    hint: "Browser MCP server",
  },
  {
    ecosystem: "npm",
    pkg: "zod",
    label: "zod",
    hint: "Schema validator",
  },
  {
    ecosystem: "npm",
    pkg: "valibot",
    label: "valibot",
    hint: "Lean validator",
  },
  {
    ecosystem: "npm",
    pkg: "express",
    label: "express",
    hint: "Web framework",
  },
  {
    ecosystem: "npm",
    pkg: "lodash",
    label: "lodash",
    hint: "Zero-dep utility",
  },
] as const;
```

## Section 3: Complete Production-Ready Implementation Code for Core Modules

### 3.1 Input Validation and Formatters (`lib/validate.ts` and `lib/format.ts`)

`lib/validate.ts` rejects shell metacharacters, URL schemes, path traversal, CLI flags, and overlong inputs before any value touches Redis keys, registry fetches, or Luxor bash probes. `extractPackageFromCommand()` is strictly a UI convenience helper for users pasting commands such as `npx -y @playwright/mcp`; its output is still validated by `validatePackageSpec()` on the server boundary.

```ts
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

const NPM_PKG_RE =
  /^(?:@[a-z0-9][a-z0-9._-]{0,99}\/)?[a-z0-9][a-z0-9._-]{0,213}$/;
const NPM_VER_RE =
  /^(?:latest|next|beta|canary|rc|\d+\.\d+\.\d+(?:-[a-z0-9][a-z0-9.-]{0,40})?)$/i;

const PYPI_PKG_RE = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/i;
const PYPI_VER_RE =
  /^\d+(?:\.\d+){0,3}(?:(?:a|b|rc|post|dev)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/i;

const FORBIDDEN_PATTERNS = [
  /[\s\r\n\t\0]/,
  /[;|&$`()<>\\"'*?!#~={}[\]]/,
  /^(?:https?|git\+https?|ssh|file|github|gitlab|bitbucket|npm|jsr):/i,
  /\.\./,
  /^[-./]/,
];

const RECEIPT_ID_RE = /^[a-zA-Z0-9_-]{8,24}$/;

/**
 * Convenience helper for the UI search box: extracts a single package token
 * from pasted CLI snippets such as `npx -y @playwright/mcp` or `npm i zod`.
 * The returned token MUST still pass validatePackageSpec().
 */
export function extractPackageFromCommand(raw: string): string {
  const trimmed = raw.trim();
  const prefixRe =
    /^(?:npx(?:\s+-y|\s+--yes)?|npm\s+(?:i|install)(?:\s+-g|\s+--global|\s+-D|\s+--save-dev)?|pnpm\s+(?:add|dlx)|yarn\s+add|bunx|uvx|uv\s+pip\s+install|pip3?\s+install)\s+/i;
  const stripped = trimmed.replace(prefixRe, "").trim();
  if (stripped !== trimmed) {
    return stripped.split(/\s+/)[0] ?? "";
  }
  return trimmed;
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
  const eco = rawEcosystem.trim().toLowerCase();
  if (!isValidEcosystem(eco)) {
    return {
      ok: false,
      error: `Unsupported ecosystem "${rawEcosystem}". Expected "npm" or "pypi".`,
    };
  }

  const trimmed = rawPkg.trim();
  if (!trimmed) {
    return { ok: false, error: "Package name is required." };
  }

  if (trimmed.length > 214) {
    return {
      ok: false,
      error: "Package spec exceeds the 214-character maximum length.",
    };
  }

  for (const pattern of FORBIDDEN_PATTERNS) {
    if (pattern.test(trimmed)) {
      return {
        ok: false,
        error:
          "Invalid package spec. Pass a plain registry package name (no URLs, paths, flags, or shell characters).",
      };
    }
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

  const eqIdx = input.indexOf("==");
  let rawName = input;
  let version = "latest";

  if (eqIdx !== -1) {
    if (input.indexOf("==", eqIdx + 2) !== -1) {
      return { ok: false, error: "Invalid PyPI version specifier." };
    }
    rawName = input.slice(0, eqIdx);
    version = input.slice(eqIdx + 2);
  }

  if (!PYPI_PKG_RE.test(rawName)) {
    return {
      ok: false,
      error: `Invalid PyPI package name "${rawName}".`,
    };
  }

  if (version !== "latest" && !PYPI_VER_RE.test(version)) {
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
```

```ts
// lib/format.ts
import type { Receipt, ReceiptStatus, VerdictTier } from "./types";

const KB = 1024;
const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < KB) return `${Math.round(bytes)} B`;
  if (bytes < MB) {
    const val = bytes / KB;
    return val >= 100 ? `${Math.round(val)} KB` : `${val.toFixed(1)} KB`;
  }
  if (bytes < GB) {
    const val = bytes / MB;
    return val >= 100 ? `${Math.round(val)} MB` : `${val.toFixed(1)} MB`;
  }
  return `${(bytes / GB).toFixed(2)} GB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatDepCount(count: number, status: ReceiptStatus): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  if (status === "TIMED_OUT_HEAVY") {
    return `${safe}+ direct deps`;
  }
  if (safe === 1) return "1 dep";
  return `${safe} deps`;
}

export function computeVerdict(
  diskBytes: number,
  depCount: number,
  status: ReceiptStatus
): VerdictTier {
  if (status === "TIMED_OUT_HEAVY") return "EXTREME";
  if (diskBytes >= 100 * MB || depCount >= 250) return "EXTREME";
  if (diskBytes >= 35 * MB || depCount >= 80) return "CHONKY";
  if (diskBytes >= 10 * MB || depCount >= 25) return "HEAVYWEIGHT";
  if (diskBytes >= 2 * MB || depCount >= 5) return "MODERATE";
  return "FEATHERWEIGHT";
}

export function getVerdictLabel(verdict: VerdictTier): string {
  switch (verdict) {
    case "FEATHERWEIGHT":
      return "FEATHERWEIGHT";
    case "MODERATE":
      return "MODERATE";
    case "HEAVYWEIGHT":
      return "HEAVYWEIGHT";
    case "CHONKY":
      return "CHONKY";
    case "EXTREME":
      return "EXTREME TAX";
  }
}

export function getVerdictBadgeColor(verdict: VerdictTier): string {
  switch (verdict) {
    case "FEATHERWEIGHT":
      return "#16A34A";
    case "MODERATE":
      return "#0284C7";
    case "HEAVYWEIGHT":
      return "#D97706";
    case "CHONKY":
      return "#EA580C";
    case "EXTREME":
      return "#DC2626";
  }
}

export function truncateText(input: string, maxLen: number): string {
  if (input.length <= maxLen) return input;
  if (maxLen <= 1) return input.slice(0, maxLen);
  return `${input.slice(0, maxLen - 1)}…`;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function encodePkgForBadgePath(pkg: string): string {
  // Keeps @scope/pkg readable as two clean path segments for [...pkg] route
  return pkg
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function formatReceiptMarkdown(
  receipt: Receipt,
  siteOrigin: string
): string {
  const cleanOrigin = siteOrigin.replace(/\/+$/, "");
  const permalink = `${cleanOrigin}/r/${receipt.id}`;
  const badgeUrl = `${cleanOrigin}/api/badge/${receipt.ecosystem}/${encodePkgForBadgePath(receipt.pkg)}`;
  const lines = [
    `**BootTax Receipt: \`${receipt.pkg}@${receipt.resolvedVersion}\` (${receipt.ecosystem})**`,
    `- **Verdict:** ${getVerdictLabel(receipt.verdict)}${receipt.status === "TIMED_OUT_HEAVY" ? " *(TIMED_OUT_HEAVY fallback)*" : ""}`,
    `- **Disk Weight:** ${formatBytes(receipt.diskBytes)}`,
    `- **Transitive Deps:** ${formatDepCount(receipt.depCount, receipt.status)}`,
    `- **Cold Install:** ${formatDuration(receipt.installMs)}${receipt.importMs !== null ? ` (+${formatDuration(receipt.importMs)} import)` : ""}`,
    `- **Install Hooks:** ${receipt.hasInstallScripts ? `YES (${receipt.installHooks.length || "1+"} detected)` : "None"}`,
  ];

  if (receipt.topHeavyDeps.length > 0) {
    lines.push("- **Heaviest Deps:**");
    for (const dep of receipt.topHeavyDeps.slice(0, 5)) {
      lines.push(
        `  - \`${dep.name}\` - ${formatBytes(dep.bytes)} (${dep.sharePct.toFixed(1)}%)`
      );
    }
  }

  if (receipt.egressHosts.length > 0) {
    lines.push(
      `- **Outbound Egress Observed:** ${receipt.egressHosts.slice(0, 5).join(", ")}`
    );
  }

  lines.push(`- **Permalink:** ${permalink}`);
  lines.push(
    `- **README Badge:** \`[![BootTax](${badgeUrl})](${permalink})\``
  );
  return lines.join("\n");
}
```


### 3.2 Upstash Redis State, Singleflight Lock and Rate Limiter (`lib/redis.ts`)

`lib/redis.ts` lazily constructs `@upstash/redis` and `@upstash/ratelimit` (preventing build-time errors when environment variables are absent during static page compilation), writes permanent receipts at `receipt:<id>`, caches lookups for 24 hours at `cache:<eco>:<pkg>:<ver>`, deduplicates concurrent misses via an atomic `SET NX EX 30` singleflight lock with 500 ms polling up to 18 seconds, applies a sliding-window IP rate limit of 6 uncached runs per 10 minutes with `analytics: false` and `enableTelemetry: false` to stay comfortably within Upstash's free-tier command allowance (commonly cited as 10,000 commands/day), and queries `recent:receipts` using `zrange(..., { rev: true })` because `zrevrange` is unsupported in `@upstash/redis`. Note that `inflightKey` scopes `inflight:<eco>:<pkg>` with an optional resolved version suffix so simultaneous runs for two different pinned versions of the same package never collide on cache reads.

```ts
// lib/redis.ts
import { randomUUID, timingSafeEqual } from "node:crypto";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import type { Ecosystem, Receipt } from "./types";

const CACHE_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const INFLIGHT_LOCK_TTL_SECONDS = 30; // SET NX EX 30
const RECENT_FEED_KEY = "recent:receipts";
const RECENT_FEED_MAX = 200;

let cachedRedis: Redis | null = null;
let cachedLimiter: Ratelimit | null = null;

export function getRedis(): Redis {
  if (cachedRedis) return cachedRedis;
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) {
    throw new Error(
      "Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN environment variables."
    );
  }
  cachedRedis = new Redis({ url, token });
  return cachedRedis;
}

function getRateLimiter(): Ratelimit {
  if (cachedLimiter) return cachedLimiter;
  cachedLimiter = new Ratelimit({
    redis: getRedis(),
    limiter: Ratelimit.slidingWindow(6, "10 m"),
    prefix: "boottax:rl",
    analytics: false,
    enableTelemetry: false,
  });
  return cachedLimiter;
}

export function receiptKey(id: string): string {
  return `receipt:${id}`;
}

export function cacheKey(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): string {
  return `cache:${ecosystem}:${pkg}:${version}`;
}

export function inflightKey(
  ecosystem: Ecosystem,
  pkg: string,
  version?: string
): string {
  // Base key inflight:<eco>:<pkg>; appends resolved version when supplied to avoid cross-version waits
  return version && version !== "latest"
    ? `inflight:${ecosystem}:${pkg}:${version}`
    : `inflight:${ecosystem}:${pkg}`;
}

export async function pingRedis(): Promise<{ ok: boolean; latencyMs: number }> {
  const started = Date.now();
  const pong = await getRedis().ping();
  return { ok: pong === "PONG", latencyMs: Date.now() - started };
}

export async function getReceiptById(id: string): Promise<Receipt | null> {
  const data = await getRedis().get<Receipt | string>(receiptKey(id));
  return normalizeReceipt(data);
}

export async function getCachedReceipt(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): Promise<Receipt | null> {
  const data = await getRedis().get<Receipt | string>(
    cacheKey(ecosystem, pkg, version)
  );
  return normalizeReceipt(data);
}

export async function getLatestCachedReceipt(
  ecosystem: Ecosystem,
  pkg: string
): Promise<Receipt | null> {
  return getCachedReceipt(ecosystem, pkg, "latest");
}

export async function saveReceipt(
  receipt: Receipt,
  options: { alsoCacheAsLatest?: boolean } = {}
): Promise<void> {
  const redis = getRedis();
  const pipeline = redis.pipeline();

  // Permanent receipt record (no TTL)
  pipeline.set(receiptKey(receipt.id), receipt);

  // 24h version-pinned cache
  pipeline.set(
    cacheKey(receipt.ecosystem, receipt.pkg, receipt.resolvedVersion),
    receipt,
    { ex: CACHE_TTL_SECONDS }
  );

  // 24h "latest" alias for instant demo pills, badges, and /compare lookups
  if (options.alsoCacheAsLatest) {
    pipeline.set(cacheKey(receipt.ecosystem, receipt.pkg, "latest"), receipt, {
      ex: CACHE_TTL_SECONDS,
    });
  } else {
    // Populate "latest" only if empty so pinned-version runs still power badges without clobbering newer latest
    pipeline.set(cacheKey(receipt.ecosystem, receipt.pkg, "latest"), receipt, {
      nx: true,
      ex: CACHE_TTL_SECONDS,
    });
  }

  // Recent receipts sorted set for live feed & v3 leaderboard
  pipeline.zadd(RECENT_FEED_KEY, {
    score: Date.now(),
    member: receipt.id,
  });
  pipeline.zremrangebyrank(RECENT_FEED_KEY, 0, -(RECENT_FEED_MAX + 1));

  await pipeline.exec();
}

export interface SingleflightLock {
  acquired: boolean;
  key: string;
  token: string;
}

export async function acquireInflightLock(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): Promise<SingleflightLock> {
  const key = inflightKey(ecosystem, pkg, version);
  const token = randomUUID();
  const res = await getRedis().set(key, token, {
    nx: true,
    ex: INFLIGHT_LOCK_TTL_SECONDS,
  });
  return {
    acquired: res === "OK",
    key,
    token,
  };
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export async function releaseInflightLock(
  lock: SingleflightLock
): Promise<void> {
  if (!lock.acquired) return;
  try {
    await getRedis().eval(RELEASE_LOCK_LUA, [lock.key], [lock.token]);
  } catch {
    // 30s EX TTL guarantees automatic lock expiration even on transient REST failures.
  }
}

export async function waitForInflightReceipt(
  ecosystem: Ecosystem,
  pkg: string,
  version: string,
  maxWaitMs = 18_000,
  pollIntervalMs = 500
): Promise<Receipt | null> {
  const deadline = Date.now() + maxWaitMs;
  const redis = getRedis();
  const lockKey = inflightKey(ecosystem, pkg, version);

  while (Date.now() < deadline) {
    await sleep(pollIntervalMs);

    const cached = await getCachedReceipt(ecosystem, pkg, version);
    if (cached) return cached;

    const lockExists = await redis.exists(lockKey);
    if (lockExists === 0) {
      return getCachedReceipt(ecosystem, pkg, version);
    }
  }

  return getCachedReceipt(ecosystem, pkg, version);
}

export interface RateLimitCheck {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
  retryAfterSeconds: number;
}

export async function checkUncachedRateLimit(
  ip: string
): Promise<RateLimitCheck> {
  const res = await getRateLimiter().limit(ip);
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((res.reset - Date.now()) / 1000)
  );
  return {
    allowed: res.success,
    limit: res.limit,
    remaining: res.remaining,
    resetMs: res.reset,
    retryAfterSeconds,
  };
}

export async function getRecentReceipts(limit = 20): Promise<Receipt[]> {
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const redis = getRedis();
  const ids = await redis.zrange<string[]>(RECENT_FEED_KEY, 0, safeLimit - 1, {
    rev: true,
  });

  if (!ids || ids.length === 0) return [];

  const keys = ids.map((id) => receiptKey(id));
  const rawList = await redis.mget<(Receipt | string | null)[]>(...keys);

  const receipts: Receipt[] = [];
  for (const entry of rawList) {
    const normalized = normalizeReceipt(entry);
    if (normalized) receipts.push(normalized);
  }
  return receipts;
}

export function extractClientIp(headers: Headers): string {
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "127.0.0.1";
}

export function isAuthorizedAgentRequest(headers: Headers): boolean {
  const expected = process.env.BOOTTAX_AGENT_SECRET?.trim();
  const provided = headers.get("x-boottax-agent-secret")?.trim();
  if (!expected || !provided) return false;

  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return timingSafeEqual(expectedBuf, providedBuf);
}

function normalizeReceipt(raw: Receipt | string | null): Receipt | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as Receipt;
    } catch {
      return null;
    }
  }
  return raw;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
```

### 3.3 Luxor Sandbox Runner (`lib/luxor.ts`) - Fix 1 Baked In

`lib/luxor.ts` enforces Fix 1: every VM session is explicitly torn down inside `try { ... } finally { await session.close(); }` with zero `await using` syntax and zero `session.release()` calls. It validates the `lx_` / `tk_` token prefix required by Luxor, delivers probe scripts via base64 into `/tmp/boottax-probe.sh` (avoiding shell quoting bugs and the `/home/tenki`-only restriction on SDK file APIs), applies a guest-side GNU `timeout -k 2`, and wraps the RPC call in a host-side `Promise.race` 12-second ceiling. Because Luxor's npm package README shows `session.exec(["bash", "-lc", cmd])` while several Luxor docs pages show `session.exec("bash", { args: ["-lc", cmd], timeoutMs })`, running `npm run typecheck` and `npm run preflight` in Section 5 immediately confirms the installed `@luxorai/sandbox` overload before deployment.

```ts
// lib/luxor.ts
import { randomUUID } from "node:crypto";
import { LuxorSandbox } from "@luxorai/sandbox";

export class LuxorTimeoutError extends Error {
  readonly elapsedMs: number;
  constructor(message: string, elapsedMs: number) {
    super(message);
    this.name = "LuxorTimeoutError";
    this.elapsedMs = elapsedMs;
  }
}

export class LuxorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LuxorConfigError";
  }
}

export interface SandboxExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  sandboxBootMs: number;
  execMs: number;
}

export interface RunProbeOptions {
  /** Shell script transferred via base64 into /tmp/boottax-probe.sh. */
  script: string;
  /** GNU timeout inside guest VM in seconds (default 10). */
  guestTimeoutSec?: number;
  /** Host-side Promise.race hard ceiling in milliseconds (default 12_000). */
  hostTimeoutMs?: number;
  /** Human-readable session name prefix. */
  namePrefix?: string;
  /** Optional hook fired once VM reaches RUNNING state. */
  onVmReady?: (bootMs: number) => void;
}

let cachedClient: LuxorSandbox | null = null;

function resolveLuxorToken(): string {
  const token = (
    process.env.LUXOR_API_KEY ||
    process.env.LUXOR_AUTH_TOKEN ||
    process.env.TENKI_API_KEY ||
    process.env.TENKI_AUTH_TOKEN ||
    ""
  ).trim();

  if (!token) {
    throw new LuxorConfigError(
      "Missing LUXOR_API_KEY. Set LUXOR_API_KEY=lx_... in .env.local or Vercel Environment Variables."
    );
  }
  if (!token.startsWith("lx_") && !token.startsWith("tk_")) {
    throw new LuxorConfigError(
      "Invalid LUXOR_API_KEY format. Luxor Sandbox keys must start with 'lx_' or 'tk_'."
    );
  }
  return token;
}

function getLuxorClient(): LuxorSandbox {
  if (cachedClient) return cachedClient;
  const authToken = resolveLuxorToken();
  cachedClient = new LuxorSandbox({
    authToken,
    warningHandler: null,
  });
  return cachedClient;
}

function decodeOutput(value: Uint8Array | string | undefined | null): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return new TextDecoder().decode(value);
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const started = Date.now();

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new LuxorTimeoutError(
          `${label} exceeded ${timeoutMs}ms host ceiling.`,
          Date.now() - started
        )
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Boots a fresh isolated Luxor Linux microVM, transfers `script` via base64,
 * runs it under GNU `timeout` AND a host-side Promise.race 12s ceiling, and
 * unconditionally terminates the VM in `finally` via `await session.close()`.
 */
export async function runScriptInLuxorSandbox(
  options: RunProbeOptions
): Promise<SandboxExecResult> {
  const guestTimeoutSec = options.guestTimeoutSec ?? 10;
  const hostTimeoutMs = options.hostTimeoutMs ?? 12_000;
  const namePrefix = options.namePrefix ?? "boottax";
  const snapshotId = process.env.LUXOR_SNAPSHOT_ID?.trim() || undefined;

  const client = getLuxorClient();
  const bootStart = Date.now();

  // create() waits until VM is RUNNING with data-plane primed; 60s server backstop prevents orphan billing
  const session = await raceWithTimeout(
    client.create({
      name: `${namePrefix}-${randomUUID().slice(0, 8)}`,
      cpuCores: 2,
      memoryMb: 4096,
      allowInbound: false,
      allowOutbound: true,
      maxDurationMs: 60_000,
      ...(snapshotId ? { snapshotId } : {}),
    }),
    15_000,
    "Luxor sandbox.create()"
  );

  const sandboxBootMs = Date.now() - bootStart;
  options.onVmReady?.(sandboxBootMs);

  const execStart = Date.now();
  try {
    const b64 = Buffer.from(options.script, "utf8").toString("base64");
    const wrappedCommand = [
      "set -o pipefail",
      `printf '%s' '${b64}' | base64 -d > /tmp/boottax-probe.sh`,
      "chmod +x /tmp/boottax-probe.sh",
      `timeout -k 2 ${guestTimeoutSec} bash /tmp/boottax-probe.sh`,
    ].join(" && ");

    // Uses @luxorai/sandbox 1.12.x argv signature; if your installed minor expects
    // session.exec("bash", { args: ["-lc", wrappedCommand], timeoutMs: hostTimeoutMs }),
    // `npm run typecheck` and `npm run preflight` catch it on the very first run.
    const rawResult = await raceWithTimeout(
      session.exec(["bash", "-lc", wrappedCommand]),
      hostTimeoutMs,
      "Luxor probe execution"
    );

    const execMs = Date.now() - execStart;
    const exitCode =
      typeof rawResult.exitCode === "number" ? rawResult.exitCode : -1;
    const stdout = decodeOutput(rawResult.stdout);
    const stderr = decodeOutput(rawResult.stderr);

    // GNU timeout exits 124 on SIGTERM timeout or 137 on SIGKILL (-k 2)
    if (exitCode === 124 || exitCode === 137) {
      throw new LuxorTimeoutError(
        `Guest probe exceeded ${guestTimeoutSec}s GNU timeout (exit ${exitCode}).`,
        execMs
      );
    }

    return {
      exitCode,
      stdout,
      stderr,
      sandboxBootMs,
      execMs,
    };
  } finally {
    // Fix 1: Explicit termination only. NEVER call session.release() and NEVER rely on `await using`.
    try {
      await session.close();
    } catch (closeErr) {
      console.error("[boottax/luxor] session.close() failed:", closeErr);
    }
  }
}

export interface PreflightProbeReport {
  ok: boolean;
  sandboxBootMs: number;
  execMs: number;
  kernel: string;
  user: string;
  binaries: Record<string, string | null>;
}

/**
 * One-shot binary availability check used by `scripts/preflight-luxor.ts`
 * before writing or deploying probes.
 */
export async function runPreflightBinaryProbe(): Promise<PreflightProbeReport> {
  const probeScript = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'printf "KERNEL=%s\\n" "$(uname -srm)"',
    'printf "USER=%s\\n" "$(whoami)"',
    'for bin in node npm python3 uv du timeout base64 strace tcpdump; do',
    '  if command -v "$bin" >/dev/null 2>&1; then',
    '    ver="$("$bin" --version 2>&1 | head -n 1 | tr -d "\\r" || true)"',
    '    printf "BIN:%s=%s\\n" "$bin" "${ver:-present}"',
    "  else",
    '    printf "BIN:%s=MISSING\\n" "$bin"',
    "  fi",
    "done",
  ].join("\n");

  const res = await runScriptInLuxorSandbox({
    script: probeScript,
    guestTimeoutSec: 10,
    hostTimeoutMs: 15_000,
    namePrefix: "boottax-preflight",
  });

  let kernel = "unknown";
  let user = "unknown";
  const binaries: Record<string, string | null> = {};

  for (const line of res.stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("KERNEL=")) {
      kernel = trimmed.slice("KERNEL=".length);
    } else if (trimmed.startsWith("USER=")) {
      user = trimmed.slice("USER=".length);
    } else if (trimmed.startsWith("BIN:")) {
      const rest = trimmed.slice("BIN:".length);
      const eq = rest.indexOf("=");
      if (eq > 0) {
        const name = rest.slice(0, eq);
        const val = rest.slice(eq + 1);
        binaries[name] = val === "MISSING" ? null : val;
      }
    }
  }

  const requiredPresent = Boolean(
    binaries.node &&
      binaries.npm &&
      binaries.du &&
      binaries.timeout &&
      binaries.base64
  );

  return {
    ok: res.exitCode === 0 && requiredPresent,
    sandboxBootMs: res.sandboxBootMs,
    execMs: res.execMs,
    kernel,
    user,
    binaries,
  };
}
```

### 3.4 Clean-Room Probe Scripts (`lib/probes.ts`) - Fix 2 Baked In Plus v2 PyPI and Egress

`lib/probes.ts` implements Fix 2 inside the `du -sb` top-5 calculation by expanding every `node_modules/@*` directory one level into `node_modules/@*/*` while measuring unscoped directories directly (`node_modules/*` excluding `@*` and hidden `.*` directories). Consequently, scoped MCP servers like `@modelcontextprotocol/server-filesystem` and `@modelcontextprotocol/server` report their exact package names instead of collapsing into `@modelcontextprotocol`. Every probe frames its final object behind a `__BOOTTAX_JSON__:` sentinel so noisy postinstall output never corrupts JSON parsing, passes the package name via environment variable to the Node cold-import check (preventing argv indexing bugs across Node 22-26), and ships full v2 `uv`/PyPI and `strace`/`tcpdump` egress capture ready to activate with environment flags.

```ts
// lib/probes.ts
import type { HeavyDep, InstallHook, InstallHookName } from "./types";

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

function assertShellSafeToken(token: string, label: string): void {
  if (!token || /['"`$\\;\r\n\0\s]/.test(token)) {
    throw new Error(`Unsafe ${label} passed to probe builder.`);
  }
}

/**
 * v1 npm clean-room bash+node probe.
 * Fix 2: Explicitly expands `node_modules/@*/*` plus unscoped `node_modules/*`
 * (excluding `@*` and `.*`) when running `du -sb`.
 * v2-ready: Optional `strace -f -e trace=connect` + `tcpdump` DNS capture.
 */
export function buildNpmProbeScript(
  installSpec: string,
  pkgName: string,
  enableEgressTrace = false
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
    'START_MS="$(date +%s%3N)"',
    "INSTALL_RC=0",
    'if [ "$ENABLE_TRACE" = "1" ] && command -v strace >/dev/null 2>&1; then',
    '  strace -f -e trace=connect -o "$STRACE_LOG" npm install --no-audit --no-fund --prefer-online --cache "$CACHE_DIR" -- "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "else",
    '  npm install --no-audit --no-fund --prefer-online --cache "$CACHE_DIR" -- "$SPEC" >/dev/null 2>"$ERR_LOG" || INSTALL_RC=$?',
    "fi",
    'END_MS="$(date +%s%3N)"',
    "INSTALL_MS=$((END_MS - START_MS))",
    'if [ -n "$TCPDUMP_PID" ]; then sudo kill "$TCPDUMP_PID" 2>/dev/null || kill "$TCPDUMP_PID" 2>/dev/null || true; TCPDUMP_PID=""; fi',
    "",
    'if [ "$INSTALL_RC" -ne 0 ]; then',
    '  if grep -qiE "E404|404 Not Found|is not in this registry|No matching version found" "$ERR_LOG"; then',
    '    printf "__BOOTTAX_ERR__:NOT_FOUND\\n"',
    "    exit 2",
    "  fi",
    '  ERR_TAIL="$(tail -n 6 "$ERR_LOG" | tr "\\n" " " | cut -c1-240)"',
    '  printf "__BOOTTAX_ERR__:INSTALL_FAILED:%s\\n" "$ERR_TAIL"',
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
    '      if (pj.scripts && typeof pj.scripts === "object" && hooks.length < 25) {',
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
    '    const [rawBytes, rawPath] = line.split("\\t");',
    "    const bytes = Number(rawBytes);",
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
    "const payload = {",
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
    '  if grep -qiE "No matching distribution found|was not found in the package registry|not found" "$ERR_LOG"; then',
    '    printf "__BOOTTAX_ERR__:NOT_FOUND\\n"',
    "    exit 2",
    "  fi",
    '  ERR_TAIL="$(tail -n 6 "$ERR_LOG" | tr "\\n" " " | cut -c1-240)"',
    '  printf "__BOOTTAX_ERR__:INSTALL_FAILED:%s\\n" "$ERR_TAIL"',
    "  exit 3",
    "fi",
    "",
    'PKG_NAME="$PKG_NAME" INSTALL_MS="$INSTALL_MS" STRACE_LOG="$STRACE_LOG" DNS_LOG="$DNS_LOG" ERR_LOG="$ERR_LOG" "$VENV_DIR/bin/python" - <<\'PY_EOF\'',
    "import importlib, importlib.metadata, json, os, pathlib, re, sysconfig, time",
    "",
    'pkg_name = os.environ["PKG_NAME"]',
    'install_ms = int(os.environ.get("INSTALL_MS", "0"))',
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

const VALID_HOOKS = new Set<InstallHookName>([
  "preinstall",
  "install",
  "postinstall",
  "setup_py",
]);

export function parseProbeOutput(
  stdout: string,
  stderr: string
): RawProbeMetrics {
  const combined = `${stdout}\n${stderr}`;

  for (const line of combined.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "__BOOTTAX_ERR__:NOT_FOUND") {
      throw new ProbeNotFoundError(
        "Package or version was not found in the registry."
      );
    }
    if (trimmed.startsWith("__BOOTTAX_ERR__:INSTALL_FAILED:")) {
      const detail = trimmed.slice("__BOOTTAX_ERR__:INSTALL_FAILED:".length);
      throw new ProbeExecutionError(`Package installation failed: ${detail}`);
    }
  }

  const jsonLine = stdout
    .split("\n")
    .map((l) => l.trim())
    .reverse()
    .find((l) => l.startsWith("__BOOTTAX_JSON__:"));

  if (!jsonLine) {
    throw new ProbeExecutionError(
      `Probe finished without a JSON payload. stderr=${stderr.slice(0, 240)}`
    );
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(jsonLine.slice("__BOOTTAX_JSON__:".length)) as Record<
      string,
      unknown
    >;
  } catch (err) {
    throw new ProbeExecutionError(
      `Malformed probe JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const rawTop = Array.isArray(parsed.topHeavyDeps) ? parsed.topHeavyDeps : [];
  const topHeavyDeps: HeavyDep[] = rawTop
    .filter((d): d is Record<string, unknown> =>
      Boolean(d && typeof d === "object")
    )
    .slice(0, 5)
    .map((d) => ({
      name: String(d.name ?? "unknown"),
      bytes: Math.max(0, Number(d.bytes ?? 0)),
      sharePct: Math.max(0, Math.min(100, Number(d.sharePct ?? 0))),
    }));

  const rawHooks = Array.isArray(parsed.installHooks)
    ? parsed.installHooks
    : [];
  const installHooks: InstallHook[] = rawHooks
    .filter((h): h is Record<string, unknown> =>
      Boolean(h && typeof h === "object")
    )
    .slice(0, 25)
    .map((h) => {
      const hookStr = String(h.hook ?? "install") as InstallHookName;
      return {
        pkg: String(h.pkg ?? "unknown"),
        hook: VALID_HOOKS.has(hookStr) ? hookStr : "install",
        command: String(h.command ?? "").slice(0, 160),
      };
    });

  const rawEgress = Array.isArray(parsed.egressHosts) ? parsed.egressHosts : [];
  const egressHosts = rawEgress
    .map((h) => String(h).trim())
    .filter(Boolean)
    .slice(0, 20);

  return {
    resolvedVersion: String(parsed.resolvedVersion ?? "unknown"),
    diskBytes: Math.max(0, Number(parsed.diskBytes ?? 0)),
    depCount: Math.max(0, Number(parsed.depCount ?? 0)),
    fileCount: Math.max(0, Number(parsed.fileCount ?? 0)),
    installMs: Math.max(0, Number(parsed.installMs ?? 0)),
    importMs:
      typeof parsed.importMs === "number" && Number.isFinite(parsed.importMs)
        ? Math.max(0, parsed.importMs)
        : null,
    topHeavyDeps,
    installHooks,
    egressHosts,
  };
}
```


### 3.5 Abbreviated Packument Pre-Check and `TIMED_OUT_HEAVY` Fallback (`lib/npm-registry.ts`)

`lib/npm-registry.ts` encodes scoped packages with `%2F` (`@modelcontextprotocol%2Fserver-filesystem`) and fetches the compact abbreviated install packument using `Accept: application/vnd.npm.install-v1+json`. Running this lookup before launching a Luxor VM rejects 404 typos without consuming compute, resolves `"latest"` to an exact semver cache key, and supplies `dist.unpackedSize`, `dist.fileCount`, direct dependencies, and `hasInstallScript` whenever an oversized package exceeds the 10-second guest timeout.

```ts
// lib/npm-registry.ts
import { randomBytes } from "node:crypto";
import type { Ecosystem, Receipt } from "./types";

export interface NpmAbbreviatedVersion {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  hasInstallScript?: boolean;
  dist?: {
    tarball?: string;
    shasum?: string;
    unpackedSize?: number;
    fileCount?: number;
  };
}

export interface NpmAbbreviatedPackument {
  name: string;
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, NpmAbbreviatedVersion>;
}

export interface ResolvedNpmMetadata {
  exists: true;
  pkg: string;
  resolvedVersion: string;
  unpackedSize: number;
  fileCount: number | null;
  directDepCount: number;
  hasInstallScript: boolean;
}

export type NpmLookupResult =
  | ResolvedNpmMetadata
  | { exists: false; reason: "NOT_FOUND" | "UNAVAILABLE" };

export function encodeNpmRegistryPath(pkg: string): string {
  if (pkg.startsWith("@")) {
    return `@${encodeURIComponent(pkg.slice(1))}`;
  }
  return encodeURIComponent(pkg);
}

export async function fetchAbbreviatedPackument(
  pkg: string,
  requestedVersion: string = "latest",
  timeoutMs = 3500
): Promise<NpmLookupResult> {
  const url = `https://registry.npmjs.org/${encodeNpmRegistryPath(pkg)}`;

  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.npm.install-v1+json",
        "User-Agent": "BootTax/1.0 (+https://merryshipmas.com)",
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });

    if (res.status === 404) {
      return { exists: false, reason: "NOT_FOUND" };
    }
    if (!res.ok) {
      return { exists: false, reason: "UNAVAILABLE" };
    }

    const doc = (await res.json()) as NpmAbbreviatedPackument;
    const distTags = doc["dist-tags"] ?? {};
    const versions = doc.versions ?? {};

    const resolvedVersion =
      distTags[requestedVersion] ??
      (versions[requestedVersion] ? requestedVersion : undefined);

    if (!resolvedVersion || !versions[resolvedVersion]) {
      return { exists: false, reason: "NOT_FOUND" };
    }

    const meta = versions[resolvedVersion];
    const directDepCount = Object.keys(meta.dependencies ?? {}).length;

    return {
      exists: true,
      pkg: doc.name || pkg,
      resolvedVersion,
      unpackedSize: Math.max(0, Number(meta.dist?.unpackedSize ?? 0)),
      fileCount:
        typeof meta.dist?.fileCount === "number" ? meta.dist.fileCount : null,
      directDepCount,
      hasInstallScript: Boolean(meta.hasInstallScript),
    };
  } catch {
    return { exists: false, reason: "UNAVAILABLE" };
  }
}

export function generateReceiptId(): string {
  // 10-character URL-safe base64url ID (~60 bits of entropy)
  return randomBytes(8).toString("base64url").slice(0, 10);
}

export function buildTimedOutHeavyReceipt(params: {
  ecosystem: Ecosystem;
  pkg: string;
  requestedSpec: string;
  fallbackMeta: ResolvedNpmMetadata | null;
  elapsedMs: number;
  sandboxBootMs: number | null;
}): Receipt {
  const {
    ecosystem,
    pkg,
    requestedSpec,
    fallbackMeta,
    elapsedMs,
    sandboxBootMs,
  } = params;
  const unpackedSize = fallbackMeta?.unpackedSize ?? 0;
  const directDeps = fallbackMeta?.directDepCount ?? 0;

  return {
    id: generateReceiptId(),
    ecosystem,
    pkg,
    requestedSpec,
    resolvedVersion: fallbackMeta?.resolvedVersion ?? "latest",
    status: "TIMED_OUT_HEAVY",
    verdict: "EXTREME",
    diskBytes: unpackedSize,
    depCount: directDeps,
    fileCount: fallbackMeta?.fileCount ?? null,
    installMs: Math.max(10_000, Math.round(elapsedMs)),
    importMs: null,
    coldBootMs: Math.max(10_000, Math.round(elapsedMs)),
    topHeavyDeps:
      unpackedSize > 0
        ? [
            {
              name: `${pkg} (root tarball unpacked)`,
              bytes: unpackedSize,
              sharePct: 100,
            },
          ]
        : [],
    installHooks: fallbackMeta?.hasInstallScript
      ? [
          {
            pkg,
            hook: "install",
            command: "Declared hasInstallScript=true in npm registry packument",
          },
        ]
      : [],
    hasInstallScripts: Boolean(fallbackMeta?.hasInstallScript),
    egressHosts: [],
    sandboxBootMs,
    fallbackReason:
      ecosystem === "npm"
        ? "Clean-room install exceeded the 10s sandbox ceiling. Displaying npm abbreviated packument baseline (root unpacked size + direct dependencies)."
        : "Clean-room Python install exceeded the 10s sandbox ceiling (likely large wheels or native sdist compilation).",
    createdAt: new Date().toISOString(),
    cached: false,
  };
}
```

### 3.6 Dual-Interface Profiler Route (`app/api/profile/route.ts`) - Fix 4 Baked In

`app/api/profile/route.ts` runs on Vercel Fluid Compute (`runtime = "nodejs"`, `maxDuration = 60`), exposing both live SSE progress (`GET /api/profile?ecosystem=npm&pkg=...`, sending `X-Accel-Buffering: no` and an immediate comment frame so reverse proxies flush chunks immediately) and clean JSON (`POST /api/profile`, honoring `x-boottax-agent-secret` to bypass IP rate limits for Fetch.ai Agentverse ASI:One requests and demo seeding).

```ts
// app/api/profile/route.ts
import { NextRequest, NextResponse } from "next/server";
import { computeVerdict } from "@/lib/format";
import { LuxorTimeoutError, runScriptInLuxorSandbox } from "@/lib/luxor";
import {
  buildTimedOutHeavyReceipt,
  fetchAbbreviatedPackument,
  generateReceiptId,
  type ResolvedNpmMetadata,
} from "@/lib/npm-registry";
import {
  buildNpmProbeScript,
  buildPypiProbeScript,
  parseProbeOutput,
  ProbeNotFoundError,
} from "@/lib/probes";
import {
  acquireInflightLock,
  checkUncachedRateLimit,
  extractClientIp,
  getCachedReceipt,
  isAuthorizedAgentRequest,
  releaseInflightLock,
  saveReceipt,
  waitForInflightReceipt,
} from "@/lib/redis";
import type {
  ProfileErrorCode,
  ProfileJsonResponse,
  Receipt,
  SseProgressEvent,
  SseStage,
} from "@/lib/types";
import { validatePackageSpec } from "@/lib/validate";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

type EmitFn = (
  stage: SseStage,
  message: string,
  extra?: Pick<SseProgressEvent, "receipt" | "error">
) => void;

interface PipelineOutcome {
  httpStatus: number;
  body: ProfileJsonResponse;
  headers?: Record<string, string>;
}

async function runProfilePipeline(
  rawPkg: string,
  rawEcosystem: string,
  reqHeaders: Headers,
  emit: EmitFn
): Promise<PipelineOutcome> {
  const startedAt = Date.now();
  emit("validating", "Validating package specifier...");

  const validated = validatePackageSpec(rawPkg, rawEcosystem);
  if (!validated.ok) {
    emit("error", validated.error, {
      error: { code: "INVALID_PACKAGE", message: validated.error },
    });
    return {
      httpStatus: 400,
      body: {
        ok: false,
        error: { code: "INVALID_PACKAGE", message: validated.error },
      },
    };
  }

  if (
    validated.ecosystem === "pypi" &&
    process.env.ENABLE_PYPI_V2 !== "true"
  ) {
    const msg = "PyPI/uv profiling launches in v2. Use ecosystem=npm for v1.";
    emit("error", msg, {
      error: { code: "UNSUPPORTED_ECOSYSTEM", message: msg },
    });
    return {
      httpStatus: 400,
      body: {
        ok: false,
        error: { code: "UNSUPPORTED_ECOSYSTEM", message: msg },
      },
    };
  }

  // Fast npm abbreviated packument pre-check: resolves exact version & rejects 404 typos without booting a VM
  let npmMeta: ResolvedNpmMetadata | null = null;
  let cacheVersion = validated.version;
  const requestedLatest = validated.version === "latest";

  if (validated.ecosystem === "npm") {
    const lookup = await fetchAbbreviatedPackument(
      validated.pkg,
      validated.version
    );
    if (!lookup.exists && lookup.reason === "NOT_FOUND") {
      const msg = `Package "${validated.requestedSpec}" was not found on npm.`;
      emit("error", msg, { error: { code: "NOT_FOUND", message: msg } });
      return {
        httpStatus: 404,
        body: { ok: false, error: { code: "NOT_FOUND", message: msg } },
      };
    }
    if (lookup.exists) {
      npmMeta = lookup;
      cacheVersion = lookup.resolvedVersion;
    }
  }

  // 1. Check 24h Redis cache (zero Luxor cost, zero rate-limit penalty)
  const cached = await getCachedReceipt(
    validated.ecosystem,
    validated.pkg,
    cacheVersion
  );
  if (cached) {
    const hit: Receipt = { ...cached, cached: true };
    emit(
      "cache_hit",
      `Served cached receipt for ${hit.pkg}@${hit.resolvedVersion}.`
    );
    emit(
      hit.status === "TIMED_OUT_HEAVY" ? "fallback" : "complete",
      "Receipt ready (cached).",
      { receipt: hit }
    );
    return { httpStatus: 200, body: { ok: true, receipt: hit } };
  }

  // 2. Distributed singleflight lock (SET NX EX 30) to prevent duplicate VM boots
  const lock = await acquireInflightLock(
    validated.ecosystem,
    validated.pkg,
    cacheVersion
  );

  if (!lock.acquired) {
    emit(
      "waiting_inflight",
      `Another clean-room run is already profiling ${validated.pkg}. Waiting for result...`
    );
    const awaited = await waitForInflightReceipt(
      validated.ecosystem,
      validated.pkg,
      cacheVersion,
      18_000,
      500
    );
    if (awaited) {
      const hit: Receipt = { ...awaited, cached: true };
      emit(
        hit.status === "TIMED_OUT_HEAVY" ? "fallback" : "complete",
        "Receipt ready (shared inflight run).",
        { receipt: hit }
      );
      return { httpStatus: 200, body: { ok: true, receipt: hit } };
    }
    const msg =
      "Concurrent profiling run timed out before writing cache. Please retry.";
    emit("error", msg, { error: { code: "INTERNAL_ERROR", message: msg } });
    return {
      httpStatus: 504,
      body: { ok: false, error: { code: "INTERNAL_ERROR", message: msg } },
    };
  }

  // Leader owns `lock` and MUST release it in finally
  const extraHeaders: Record<string, string> = {};
  try {
    // 3. Sliding-window rate limit (6 uncached runs / 10 min) unless authorized Agentverse secret matches
    const isAgentBypass = isAuthorizedAgentRequest(reqHeaders);
    if (!isAgentBypass) {
      const ip = extractClientIp(reqHeaders);
      const rl = await checkUncachedRateLimit(ip);
      extraHeaders["X-RateLimit-Limit"] = String(rl.limit);
      extraHeaders["X-RateLimit-Remaining"] = String(rl.remaining);
      extraHeaders["X-RateLimit-Reset"] = String(Math.ceil(rl.resetMs / 1000));

      if (!rl.allowed) {
        const msg = `Rate limit reached (${rl.limit} uncached profiles per 10 min). Try a cached demo or retry in ${rl.retryAfterSeconds}s.`;
        extraHeaders["Retry-After"] = String(rl.retryAfterSeconds);
        emit("error", msg, {
          error: {
            code: "RATE_LIMITED",
            message: msg,
            retryAfterSeconds: rl.retryAfterSeconds,
          },
        });
        return {
          httpStatus: 429,
          headers: extraHeaders,
          body: {
            ok: false,
            error: {
              code: "RATE_LIMITED",
              message: msg,
              retryAfterSeconds: rl.retryAfterSeconds,
            },
          },
        };
      }
    }

    // 4. Provision ephemeral Luxor microVM & run clean-room probe
    const enableEgress = process.env.ENABLE_EGRESS_TRACE_V2 === "true";
    const probeScript =
      validated.ecosystem === "npm"
        ? buildNpmProbeScript(validated.installSpec, validated.pkg, enableEgress)
        : buildPypiProbeScript(
            validated.installSpec,
            validated.pkg,
            enableEgress
          );

    emit("booting_vm", "Booting isolated Luxor Linux microVM...");

    let sandboxBootMs: number | null = null;
    try {
      const execResult = await runScriptInLuxorSandbox({
        script: probeScript,
        guestTimeoutSec: 10,
        hostTimeoutMs: 12_000,
        namePrefix: `bt-${validated.ecosystem}`,
        onVmReady: (bootMs) => {
          sandboxBootMs = bootMs;
          emit(
            "installing",
            `VM ready in ${bootMs}ms. Clean-room installing ${validated.installSpec}...`
          );
        },
      });

      emit(
        "measuring",
        "Measuring unpacked disk weight, deps, and install hooks..."
      );

      const raw = parseProbeOutput(execResult.stdout, execResult.stderr);
      const resolvedVersion =
        raw.resolvedVersion !== "unknown"
          ? raw.resolvedVersion
          : npmMeta?.resolvedVersion ?? validated.version;

      const coldBootMs = raw.installMs + (raw.importMs ?? 0);
      const hasInstallScripts =
        raw.installHooks.length > 0 || Boolean(npmMeta?.hasInstallScript);

      const receipt: Receipt = {
        id: generateReceiptId(),
        ecosystem: validated.ecosystem,
        pkg: validated.pkg,
        requestedSpec: validated.requestedSpec,
        resolvedVersion,
        status: "MEASURED",
        verdict: computeVerdict(raw.diskBytes, raw.depCount, "MEASURED"),
        diskBytes: raw.diskBytes,
        depCount: raw.depCount,
        fileCount: raw.fileCount,
        installMs: raw.installMs,
        importMs: raw.importMs,
        coldBootMs,
        topHeavyDeps: raw.topHeavyDeps,
        installHooks: raw.installHooks,
        hasInstallScripts,
        egressHosts: raw.egressHosts,
        sandboxBootMs: execResult.sandboxBootMs,
        fallbackReason: null,
        createdAt: new Date().toISOString(),
        cached: false,
      };

      await saveReceipt(receipt, { alsoCacheAsLatest: requestedLatest });
      emit("complete", "Clean-room receipt sealed.", { receipt });
      return {
        httpStatus: 200,
        headers: extraHeaders,
        body: { ok: true, receipt },
      };
    } catch (err) {
      // Heavy package exceeded 10s guest / 12s host ceiling -> graceful TIMED_OUT_HEAVY fallback
      if (err instanceof LuxorTimeoutError) {
        const fallbackMeta =
          validated.ecosystem === "npm"
            ? npmMeta ??
              (await fetchAbbreviatedPackument(
                validated.pkg,
                validated.version
              ).then((r) => (r.exists ? r : null)))
            : null;

        const fallbackReceipt = buildTimedOutHeavyReceipt({
          ecosystem: validated.ecosystem,
          pkg: validated.pkg,
          requestedSpec: validated.requestedSpec,
          fallbackMeta,
          elapsedMs: Date.now() - startedAt,
          sandboxBootMs,
        });

        await saveReceipt(fallbackReceipt, {
          alsoCacheAsLatest: requestedLatest,
        });

        emit(
          "fallback",
          "Install exceeded 10s sandbox ceiling; stamped TIMED_OUT_HEAVY.",
          { receipt: fallbackReceipt }
        );

        return {
          httpStatus: 200,
          headers: extraHeaders,
          body: { ok: true, receipt: fallbackReceipt },
        };
      }

      if (err instanceof ProbeNotFoundError) {
        const msg = `Package "${validated.requestedSpec}" was not found in ${validated.ecosystem}.`;
        emit("error", msg, { error: { code: "NOT_FOUND", message: msg } });
        return {
          httpStatus: 404,
          headers: extraHeaders,
          body: { ok: false, error: { code: "NOT_FOUND", message: msg } },
        };
      }

      const code: ProfileErrorCode = "INTERNAL_ERROR";
      const msg =
        err instanceof Error
          ? err.message
          : "Unexpected error while profiling package.";
      console.error("[boottax/profile] Probe error:", err);
      emit("error", msg, { error: { code, message: msg } });
      return {
        httpStatus: 500,
        headers: extraHeaders,
        body: { ok: false, error: { code, message: msg } },
      };
    }
  } finally {
    await releaseInflightLock(lock);
  }
}

/**
 * GET /api/profile?ecosystem=npm&pkg=@playwright/mcp
 * Streams live Server-Sent Events (SSE) progress updates for the web UI.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const { searchParams } = request.nextUrl;
  const rawPkg = searchParams.get("pkg") ?? "";
  const rawEco = searchParams.get("ecosystem") ?? "npm";

  const encoder = new TextEncoder();
  const startedAt = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;

      const sendChunk = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const emit: EmitFn = (stage, message, extra) => {
        const evt: SseProgressEvent = {
          stage,
          message,
          elapsedMs: Date.now() - startedAt,
          ...extra,
        };
        sendChunk(`event: progress\ndata: ${JSON.stringify(evt)}\n\n`);
      };

      // Flush SSE headers immediately through Vercel Fluid Compute / reverse proxies
      sendChunk(": boottax-sse-open\n\n");

      try {
        await runProfilePipeline(rawPkg, rawEco, request.headers, emit);
      } catch (err) {
        emit(
          "error",
          err instanceof Error
            ? err.message
            : "Stream terminated unexpectedly.",
          {
            error: {
              code: "INTERNAL_ERROR",
              message:
                err instanceof Error ? err.message : "Unexpected SSE error.",
            },
          }
        );
      } finally {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Client already disconnected
          }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

/**
 * POST /api/profile
 * Clean JSON endpoint for Fetch.ai Agentverse Hosted Agent, demo seeding, and curl.
 * Honors optional `x-boottax-agent-secret` header to bypass IP rate limiting.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  let payload: { ecosystem?: unknown; pkg?: unknown };
  try {
    payload = (await request.json()) as { ecosystem?: unknown; pkg?: unknown };
  } catch {
    return NextResponse.json<ProfileJsonResponse>(
      {
        ok: false,
        error: {
          code: "INVALID_PACKAGE",
          message: "Request body must be valid JSON with a 'pkg' string field.",
        },
      },
      { status: 400 }
    );
  }

  const rawPkg = typeof payload.pkg === "string" ? payload.pkg : "";
  const rawEco =
    typeof payload.ecosystem === "string" ? payload.ecosystem : "npm";

  const noopEmit: EmitFn = () => {};
  const outcome = await runProfilePipeline(
    rawPkg,
    rawEco,
    request.headers,
    noopEmit
  );

  return NextResponse.json<ProfileJsonResponse>(outcome.body, {
    status: outcome.httpStatus,
    headers: outcome.headers,
  });
}
```

### 3.7 1200x630 Thermal Receipt OG Card (`app/api/og/[id]/route.ts`)

`app/api/og/[id]/route.ts` runs on the Node.js runtime, reads `public/fonts/JetBrainsMono-Regular.ttf` once at module scope via a literal `join(process.cwd(), ...)` call (never `.woff2`), awaits Next.js 16's `Promise<{ id: string }>` route parameters, and uses Satori-safe Flexbox (`display: "flex"` on every container, uniform `weight: 400` matching the single bundled `.ttf` so Satori never falls back to a generic font).

```tsx
// app/api/og/[id]/route.ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";
import {
  formatBytes,
  formatDepCount,
  formatDuration,
  getVerdictBadgeColor,
  getVerdictLabel,
  truncateText,
} from "@/lib/format";
import { getReceiptById } from "@/lib/redis";
import { isValidReceiptId } from "@/lib/validate";

export const runtime = "nodejs";

let fontPromise: Promise<Buffer> | null = null;

function loadJetBrainsMono(): Promise<Buffer> {
  if (!fontPromise) {
    // Literal path guarantees Vercel NFT bundles the TTF alongside outputFileTracingIncludes
    fontPromise = readFile(
      join(process.cwd(), "public/fonts/JetBrainsMono-Regular.ttf")
    );
  }
  return fontPromise;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await params;
  const fontData = await loadJetBrainsMono();

  const receipt = isValidReceiptId(id) ? await getReceiptById(id) : null;

  if (!receipt) {
    return new ImageResponse(
      (
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "#18181B",
            color: "#FAF8F2",
            fontFamily: "JetBrains Mono",
            padding: "48px",
          }}
        >
          <div style={{ display: "flex", fontSize: 58, letterSpacing: "0.06em" }}>
            BOOTTAX
          </div>
          <div
            style={{
              display: "flex",
              fontSize: 24,
              color: "#A1A1AA",
              marginTop: "16px",
            }}
          >
            Clean-Room Package Cold-Install Receipts
          </div>
        </div>
      ),
      {
        width: 1200,
        height: 630,
        fonts: [
          {
            name: "JetBrains Mono",
            data: fontData,
            style: "normal",
            weight: 400,
          },
        ],
        headers: {
          "Cache-Control": "public, max-age=300",
        },
      }
    );
  }

  const verdictColor = getVerdictBadgeColor(receipt.verdict);
  const verdictLabel = getVerdictLabel(receipt.verdict);
  const displayPkg = truncateText(
    `${receipt.pkg}@${receipt.resolvedVersion}`,
    42
  );
  const topThree = receipt.topHeavyDeps.slice(0, 3);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#18181B",
          padding: "32px 44px",
          fontFamily: "JetBrains Mono",
        }}
      >
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            backgroundColor: "#FAF8F2",
            color: "#18181B",
            border: "3px solid #27272A",
            borderRadius: "10px",
            padding: "34px 42px",
          }}
        >
          {/* Top header bar */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              borderBottom: "2px dashed #A1A1AA",
              paddingBottom: "18px",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column" }}>
              <div
                style={{
                  display: "flex",
                  fontSize: 18,
                  color: "#52525B",
                  letterSpacing: "0.08em",
                }}
              >
                BOOTTAX // CLEAN-ROOM RECEIPT #{receipt.id.toUpperCase()}
              </div>
              <div
                style={{
                  display: "flex",
                  fontSize: 34,
                  marginTop: "6px",
                }}
              >
                {displayPkg}
              </div>
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-end",
              }}
            >
              <div
                style={{
                  display: "flex",
                  padding: "8px 16px",
                  border: `3px solid ${verdictColor}`,
                  color: verdictColor,
                  fontSize: 20,
                  borderRadius: "4px",
                }}
              >
                {verdictLabel}
              </div>
              {receipt.status === "TIMED_OUT_HEAVY" ? (
                <div
                  style={{
                    display: "flex",
                    marginTop: "8px",
                    fontSize: 14,
                    color: "#DC2626",
                  }}
                >
                  TIMED OUT (&gt;10s) · REGISTRY BASELINE
                </div>
              ) : receipt.hasInstallScripts ? (
                <div
                  style={{
                    display: "flex",
                    marginTop: "8px",
                    fontSize: 14,
                    color: "#DC2626",
                  }}
                >
                  ! {Math.max(1, receipt.installHooks.length)} INSTALL HOOKS
                </div>
              ) : (
                <div
                  style={{
                    display: "flex",
                    marginTop: "8px",
                    fontSize: 14,
                    color: "#15803D",
                  }}
                >
                  0 INSTALL HOOKS · {receipt.ecosystem.toUpperCase()}
                </div>
              )}
            </div>
          </div>

          {/* 3 big shock metrics */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              gap: "24px",
              padding: "20px 0",
              borderBottom: "2px dashed #A1A1AA",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
              <div style={{ display: "flex", fontSize: 16, color: "#52525B" }}>
                DISK WEIGHT
              </div>
              <div
                style={{
                  display: "flex",
                  fontSize: 52,
                  marginTop: "4px",
                }}
              >
                {formatBytes(receipt.diskBytes)}
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
              <div style={{ display: "flex", fontSize: 16, color: "#52525B" }}>
                DEPENDENCY TREE
              </div>
              <div
                style={{
                  display: "flex",
                  fontSize: 52,
                  marginTop: "4px",
                }}
              >
                {formatDepCount(receipt.depCount, receipt.status)}
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", flex: 1 }}>
              <div style={{ display: "flex", fontSize: 16, color: "#52525B" }}>
                COLD INSTALL
              </div>
              <div
                style={{
                  display: "flex",
                  fontSize: 52,
                  marginTop: "4px",
                }}
              >
                {formatDuration(receipt.installMs)}
              </div>
            </div>
          </div>

          {/* Top heaviest deps preview */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              paddingTop: "12px",
            }}
          >
            <div style={{ display: "flex", fontSize: 15, color: "#52525B" }}>
              HEAVIEST PACKAGES ON DISK
            </div>
            {topThree.length > 0 ? (
              topThree.map((dep) => (
                <div
                  key={dep.name}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 20,
                  }}
                >
                  <div style={{ display: "flex" }}>
                    {truncateText(dep.name, 48)}
                  </div>
                  <div style={{ display: "flex", color: "#3F3F46" }}>
                    {formatBytes(dep.bytes)} ({dep.sharePct.toFixed(1)}%)
                  </div>
                </div>
              ))
            ) : (
              <div style={{ display: "flex", fontSize: 18, color: "#71717A" }}>
                No transitive breakdown available for this fallback receipt.
              </div>
            )}
          </div>

          {/* Receipt footer */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontSize: 15,
              color: "#71717A",
              borderTop: "2px dashed #D4D4D8",
              paddingTop: "12px",
            }}
          >
            <div style={{ display: "flex" }}>
              MEASURED IN ISOLATED LUXOR MICROVM
            </div>
            <div style={{ display: "flex" }}>
              {receipt.createdAt.slice(0, 10)} · BOOTTAX
            </div>
          </div>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      fonts: [
        {
          name: "JetBrains Mono",
          data: fontData,
          style: "normal",
          weight: 400,
        },
      ],
      headers: {
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    }
  );
}
```

### 3.8 Fetch.ai Agentverse Hosted Blank Agent (`agent/boottax_agent.py` and `agent/AGENTVERSE_README.md`)

`agent/boottax_agent.py` is structured specifically for Agentverse's Hosted Blank Agent runtime: bare `Agent()`, omitted `agent.run()` block, canonical `uagents_core.contrib.protocols.chat` imports (`AgentChatProtocol 0.3.0`), `asyncio.to_thread` around blocking `requests.post` calls, `x-boottax-agent-secret` loaded from Agentverse Dashboard -> Build -> Agent Settings, and `publish_manifest=True` for ASI:One discovery.

```python
# agent/boottax_agent.py
import asyncio
import os
import re
from datetime import datetime, timezone
from uuid import uuid4

import requests
from uagents import Agent, Context, Protocol
from uagents_core.contrib.protocols.chat import (
    ChatAcknowledgement,
    ChatMessage,
    EndSessionContent,
    StartSessionContent,
    TextContent,
    chat_protocol_spec,
)

API_URL = os.environ.get("BOOTTAX_API_URL", "https://boottax.vercel.app/api/profile").strip()
SITE_URL = API_URL.replace("/api/profile", "").rstrip("/")
AGENT_SECRET = os.environ.get("BOOTTAX_AGENT_SECRET", "").strip()

PKG_TOKEN_RE = re.compile(r"(@[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+(?:@[a-zA-Z0-9._-]+)?|[a-zA-Z0-9][a-zA-Z0-9._-]{1,80}(?:(?:@|==)[a-zA-Z0-9._-]+)?)")
STOP_WORDS = {
    "a", "an", "and", "audit", "bloat", "boot", "boottax", "can", "check", "cold",
    "cost", "deps", "dependencies", "does", "for", "get", "give", "heavy", "hooks",
    "how", "in", "inspect", "install", "is", "it", "mcp", "me", "measure", "much",
    "my", "npm", "npx", "of", "on", "package", "pip", "please", "profile", "pypi",
    "python", "receipt", "run", "scripts", "server", "show", "size", "tax", "tell",
    "the", "to", "uv", "uvx", "weight", "what", "you",
}

agent = Agent()
chat_proto = Protocol(spec=chat_protocol_spec)


def parse_query(prompt: str) -> tuple[str, str]:
    eco = "pypi" if re.search(r"\b(pypi|python|pip|uvx?)\b", prompt, re.I) else "npm"
    scoped = re.search(r"@[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+(?:@[a-zA-Z0-9._-]+)?", prompt)
    if scoped:
        return eco, scoped.group(0)
    candidates = [t for t in PKG_TOKEN_RE.findall(prompt) if t.lower() not in STOP_WORDS]
    return eco, (candidates[-1] if candidates else "")


def call_boottax(ecosystem: str, pkg: str) -> dict:
    headers = {"Content-Type": "application/json"}
    if AGENT_SECRET:
        headers["x-boottax-agent-secret"] = AGENT_SECRET
    resp = requests.post(API_URL, json={"ecosystem": ecosystem, "pkg": pkg}, headers=headers, timeout=35)
    return resp.json()


def format_receipt(data: dict) -> str:
    if not data.get("ok") or not data.get("receipt"):
        err = (data.get("error") or {}).get("message", "Unable to profile package.")
        return f"**BootTax Error:** {err}\n\nTry asking: `Profile @modelcontextprotocol/server-filesystem` or `Audit @playwright/mcp`."
    r = data["receipt"]
    mb = r["diskBytes"] / (1024 * 1024)
    size_str = f"{mb:.1f} MB" if mb >= 1 else f"{r['diskBytes'] / 1024:.1f} KB"
    sec_str = f"{r['installMs'] / 1000:.2f}s" if r["installMs"] >= 1000 else f"{r['installMs']}ms"
    hooks = f"YES ({len(r.get('installHooks', []))})" if r.get("hasInstallScripts") else "None"
    deps_lines = "\n".join(f"- `{d['name']}`: {d['bytes'] / (1024 * 1024):.1f} MB ({d['sharePct']}%)" for d in r.get("topHeavyDeps", [])[:5])
    link = f"{SITE_URL}/r/{r['id']}"
    stamp = " [TIMED_OUT_HEAVY FALLBACK]" if r.get("status") == "TIMED_OUT_HEAVY" else ""
    return (
        f"### BootTax Receipt: `{r['pkg']}@{r['resolvedVersion']}` ({r['ecosystem']}){stamp}\n"
        f"- **Verdict:** {r['verdict']} | **Disk:** {size_str} | **Deps:** {r['depCount']} | **Cold Install:** {sec_str}\n"
        f"- **Lifecycle Install Hooks:** {hooks}\n"
        + (f"- **Heaviest Dependencies:**\n{deps_lines}\n" if deps_lines else "")
        + f"- **Full Thermal Receipt:** {link}"
    )


@chat_proto.on_message(ChatMessage)
async def handle_chat(ctx: Context, sender: str, msg: ChatMessage):
    await ctx.send(sender, ChatAcknowledgement(timestamp=datetime.now(timezone.utc), acknowledged_msg_id=msg.msg_id))
    user_text = " ".join(item.text for item in msg.content if isinstance(item, TextContent)).strip()
    if not user_text:
        if any(isinstance(item, StartSessionContent) for item in msg.content):
            return
        reply = "Send an npm or MCP package name (e.g. `@playwright/mcp` or `express`) to get a clean-room BootTax receipt."
    else:
        eco, pkg = parse_query(user_text)
        if not pkg:
            reply = "I couldn't detect a package name. Example: `Check @modelcontextprotocol/server-filesystem` or `Audit zod`."
        else:
            try:
                data = await asyncio.to_thread(call_boottax, eco, pkg)
                reply = format_receipt(data)
            except Exception as exc:
                ctx.logger.exception("BootTax API call failed: %s", exc)
                reply = f"**BootTax Timeout/Error:** Could not reach the clean-room profiler ({exc})."
    await ctx.send(
        sender,
        ChatMessage(
            timestamp=datetime.now(timezone.utc),
            msg_id=uuid4(),
            content=[TextContent(type="text", text=reply), EndSessionContent(type="end-session")],
        ),
    )


@chat_proto.on_message(ChatAcknowledgement)
async def handle_ack(ctx: Context, sender: str, msg: ChatAcknowledgement):
    pass


agent.include(chat_proto, publish_manifest=True)
```

#### `agent/AGENTVERSE_README.md`

```markdown
# BootTax — Clean-Room MCP & npm Package Profiler

## Summary
BootTax measures the real-world cold-install cost ("boot tax") of any npm package, CLI tool, or Model Context Protocol (MCP) server inside a fresh, hardware-isolated Linux microVM. Instead of relying on client-bundle estimates, BootTax actually installs the package in a clean room and returns an audited thermal receipt containing exact unpacked disk weight, transitive dependency count, cold-install latency, top-5 heaviest dependencies, and detected lifecycle install scripts (`preinstall`, `install`, `postinstall`).

## Key Features
- **Real Clean-Room Measurement:** Installs packages inside disposable Luxor Linux microVMs and measures true `node_modules` disk weight, file count, and cold-install milliseconds.
- **MCP Server Audits:** Instantly audits popular MCP servers such as `@modelcontextprotocol/server-filesystem` and `@playwright/mcp` before you add `npx -y` to Claude Desktop, Cursor, or IDE configs.
- **Supply-Chain Lifecycle Hook Detection:** Flags every transitive package that runs `preinstall`, `install`, or `postinstall` scripts on install.
- **Scoped Dependency Breakdown:** Expands scoped packages (`@org/pkg`) to pinpoint the exact top-5 heaviest packages on disk.
- **Shareable Thermal Receipts & Badges:** Returns a permanent receipt URL (`/r/<id>`) with an Open Graph receipt card and GitHub README SVG badge.

## Usage Instructions
Send any natural-language request containing an npm package name (scoped or unscoped, with an optional version pin):

### Example Inputs
```text
Profile @modelcontextprotocol/server-filesystem
How heavy is @playwright/mcp?
Audit express cold install weight and install scripts
Check zod disk size and postinstall hooks
```

### Example Output Format (Illustrative)
```markdown
### BootTax Receipt: `@modelcontextprotocol/server-filesystem@<version>` (npm)
- **Verdict:** <TIER> | **Disk:** <X.X MB> | **Deps:** <N> | **Cold Install:** <X.XXs>
- **Lifecycle Install Hooks:** None (or count of hooks)
- **Heaviest Dependencies:**
  - `@modelcontextprotocol/server`: <X.X MB> (<X.X>%)
  - `zod`: <X.X MB> (<X.X>%)
- **Full Thermal Receipt:** https://boottax.vercel.app/r/<receipt-id>
```

## Use Cases
- Auditing `npx -y` MCP servers before adding them to local coding agents or CI runners.
- Comparing competing JavaScript libraries (`zod` vs `valibot`, `express` vs `lodash`) by actual on-disk footprint and install speed.
- Screening unfamiliar npm packages for hidden `postinstall` lifecycle scripts prior to installation.
- Generating live BootTax SVG badges for open-source repository READMEs.

## Limitations & Known Issues
- Packages whose clean-room install exceeds the 10-second sandbox ceiling are stamped `TIMED_OUT_HEAVY` and return an abbreviated npm registry packument baseline (root unpacked size + direct dependency count).
- Private registry packages, local file paths, and Git URLs are intentionally rejected for sandbox safety.
- PyPI / `uv` profiling activates in v2; v1 focuses on the npm ecosystem.
```

**Agentverse Dashboard Configuration:**
- **Agent Name:** `BootTax Profiler`
- **Custom Handle:** `@BootTax`
- **Short Description:** `Clean-room npm & MCP server cold-install profiler returning exact disk weight, transitive deps, install hooks, and a shareable thermal receipt.`
- **Discovery Keywords (paste in Agentverse Keywords field):** `npm package size, mcp server audit, cold install benchmark, node_modules disk weight, postinstall security check, npx boot time, dependency bloat, playwright mcp, zod valibot compare, boottax`


### 3.9 Minimal App Shell, Fix 3 Real Users Counter Mount and Live Feed Route

These compact glue modules connect the core backend above to the Shelled AI UI slice (`ThermalReceipt.tsx`), reserve **Fix 3** cleanly inside `app/layout.tsx`, and keep the entire product 100% free with zero login or payment friction.

```tsx
// components/MerryShipmasCounter.tsx
"use client";

import Script from "next/script";

/**
 * Fix 3: Dedicated Real Users Counter mount point for Merry Shipmas 2026.
 *
 * Option A (env-driven): Set NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC (and optional
 * NEXT_PUBLIC_MERRYSHIPMAS_PROJECT_ID) in Vercel Environment Variables once you
 * copy your counter snippet from https://app.merryshipmas.com.
 *
 * Option B (direct drop-in): Replace the body of this component with the exact
 * <Script> tag provided by app.merryshipmas.com (zero business logic touched).
 */
export function MerryShipmasCounter() {
  const src = process.env.NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC?.trim();
  const projectId = process.env.NEXT_PUBLIC_MERRYSHIPMAS_PROJECT_ID?.trim();

  if (!src) {
    return null;
  }

  return (
    <Script
      src={src}
      strategy="afterInteractive"
      {...(projectId ? { "data-project-id": projectId } : {})}
    />
  );
}
```

```tsx
// app/layout.tsx
import type { Metadata } from "next";
import { MerryShipmasCounter } from "@/components/MerryShipmasCounter";
import "./globals.css";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "BootTax — Clean-Room Cold-Install Receipts for npm & MCP",
  description:
    "Paste any npm package or MCP server. We install it in an isolated Linux microVM and print an audited thermal receipt of its real disk weight, transitive deps, and install hooks.",
  openGraph: {
    title: "BootTax — Clean-Room Cold-Install Receipts",
    description:
      "Measure the real disk weight, dependency explosion, and install hooks of any npm or MCP package in seconds.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased selection:bg-amber-300 selection:text-zinc-950">
        {children}
        {/* Fix 3: Merry Shipmas Real Users Counter mount point */}
        <MerryShipmasCounter />
      </body>
    </html>
  );
}
```

```css
/* app/globals.css */
@import "tailwindcss";

@theme {
  --color-receipt-paper: #FAF8F2;
  --color-receipt-ink: #18181B;
  --font-mono: ui-monospace, "JetBrains Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
```

```ts
// app/api/receipts/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getRecentReceipts } from "@/lib/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const limitParam = Number(request.nextUrl.searchParams.get("limit") ?? "12");
  const limit = Number.isFinite(limitParam)
    ? Math.min(Math.max(1, Math.floor(limitParam)), 50)
    : 12;

  try {
    const receipts = await getRecentReceipts(limit);
    return NextResponse.json(
      { ok: true, receipts },
      { headers: { "Cache-Control": "public, max-age=15, s-maxage=30" } }
    );
  } catch (err) {
    console.error("[boottax/receipts] Redis error:", err);
    return NextResponse.json({ ok: false, receipts: [] }, { status: 500 });
  }
}
```

```tsx
// components/ProfileClient.tsx
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ThermalReceipt } from "@/components/ThermalReceipt";
import {
  DEMO_PACKAGES,
  type Ecosystem,
  type Receipt,
  type SseProgressEvent,
} from "@/lib/types";
import { extractPackageFromCommand } from "@/lib/validate";

interface ProfileClientProps {
  initialReceipt?: Receipt | null;
  enablePypi?: boolean;
}

export function ProfileClient({
  initialReceipt = null,
  enablePypi = false,
}: ProfileClientProps) {
  const [ecosystem, setEcosystem] = useState<Ecosystem>("npm");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [events, setEvents] = useState<SseProgressEvent[]>([]);
  const [receipt, setReceipt] = useState<Receipt | null>(initialReceipt);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  const closeStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  }, []);

  useEffect(() => closeStream, [closeStream]);

  const startProfile = useCallback(
    (rawPkg: string, eco: Ecosystem) => {
      const cleaned = extractPackageFromCommand(rawPkg);
      if (!cleaned) {
        setErrorMsg(
          "Enter an npm package or MCP server name (e.g. @playwright/mcp)."
        );
        return;
      }

      closeStream();
      setInput(cleaned);
      setEcosystem(eco);
      setLoading(true);
      setErrorMsg(null);
      setEvents([]);

      const url = `/api/profile?ecosystem=${encodeURIComponent(eco)}&pkg=${encodeURIComponent(cleaned)}`;
      const es = new EventSource(url);
      esRef.current = es;

      es.addEventListener("progress", (ev) => {
        try {
          const parsed = JSON.parse(
            (ev as MessageEvent).data
          ) as SseProgressEvent;
          setEvents((prev) => [...prev, parsed]);

          if (parsed.stage === "complete" || parsed.stage === "fallback") {
            if (parsed.receipt) {
              setReceipt(parsed.receipt);
            }
            setLoading(false);
            closeStream();
          } else if (parsed.stage === "error") {
            setErrorMsg(parsed.error?.message || parsed.message);
            setLoading(false);
            closeStream();
          }
        } catch {
          setErrorMsg("Received malformed progress frame from profiler.");
          setLoading(false);
          closeStream();
        }
      });

      es.onerror = () => {
        setErrorMsg(
          (prev) => prev || "Connection interrupted while profiling package."
        );
        setLoading(false);
        closeStream();
      };
    },
    [closeStream]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    startProfile(input, ecosystem);
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          {enablePypi && (
            <select
              aria-label="Ecosystem"
              value={ecosystem}
              onChange={(e) => setEcosystem(e.target.value as Ecosystem)}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-3 font-mono text-sm text-zinc-100 focus:border-amber-400 focus:outline-none"
            >
              <option value="npm">npm</option>
              <option value="pypi">pypi (uv)</option>
            </select>
          )}
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste package or command: npx -y @playwright/mcp"
            aria-label="Package name"
            className="flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-3 font-mono text-sm text-zinc-100 placeholder-zinc-500 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="cursor-pointer rounded-md bg-amber-400 px-6 py-3 font-mono text-sm font-bold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "PROFILING..." : "PRINT RECEIPT"}
          </button>
        </div>

        {/* 6 pre-seeded instant demo pills */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs uppercase tracking-wider text-zinc-500">
            Instant demos:
          </span>
          {DEMO_PACKAGES.map((demo) => (
            <button
              key={demo.pkg}
              type="button"
              disabled={loading}
              onClick={() => startProfile(demo.pkg, demo.ecosystem)}
              className="cursor-pointer rounded border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 font-mono text-xs text-zinc-300 transition hover:border-amber-400/70 hover:text-amber-300 disabled:opacity-50"
              title={demo.hint}
            >
              {demo.label}
            </button>
          ))}
        </div>
      </form>

      {/* Live SSE terminal log */}
      {(loading || events.length > 0) && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-zinc-800 bg-zinc-900/80 p-3 font-mono text-xs text-zinc-300"
        >
          {events.map((evt, idx) => (
            <div
              key={`${evt.stage}-${idx}`}
              className="flex items-center gap-2 py-0.5"
            >
              <span className="text-zinc-500">
                [{(evt.elapsedMs / 1000).toFixed(2)}s]
              </span>
              <span className="uppercase text-amber-400">{evt.stage}</span>
              <span className="truncate text-zinc-200">{evt.message}</span>
            </div>
          ))}
          {loading && events.length === 0 && (
            <div className="text-zinc-400">
              Opening clean-room telemetry stream...
            </div>
          )}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-md border border-red-800 bg-red-950/60 p-3 font-mono text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {receipt && <ThermalReceipt receipt={receipt} />}
    </div>
  );
}
```

```tsx
// app/page.tsx
import Link from "next/link";
import { ProfileClient } from "@/components/ProfileClient";
import { formatBytes, formatDuration } from "@/lib/format";
import { getRecentReceipts } from "@/lib/redis";
import type { Receipt } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  let recent: Receipt[] = [];
  try {
    recent = await getRecentReceipts(8);
  } catch {
    // Allow home page to render cleanly before Upstash credentials are configured locally
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col gap-10 px-4 py-12">
      <header className="flex flex-col items-center gap-3 text-center">
        <div className="rounded border border-zinc-800 bg-zinc-900 px-3 py-1 font-mono text-xs uppercase tracking-widest text-amber-400">
          100% Free · Isolated Luxor MicroVM · Zero Login
        </div>
        <h1 className="font-mono text-4xl font-bold tracking-tight text-zinc-50 sm:text-5xl">
          BOOTTAX
        </h1>
        <p className="max-w-xl font-mono text-sm text-zinc-400">
          See the real disk bloat, transitive dependency explosion, and hidden{" "}
          <span className="text-zinc-200">postinstall</span> hooks behind any{" "}
          <code className="text-amber-300">npx -y</code> MCP server or npm
          package.
        </p>
      </header>

      <ProfileClient enablePypi={process.env.ENABLE_PYPI_V2 === "true"} />

      {recent.length > 0 && (
        <section className="mx-auto w-full max-w-2xl border-t border-zinc-800 pt-8">
          <h2 className="mb-4 font-mono text-xs uppercase tracking-widest text-zinc-500">
            Recent Clean-Room Receipts
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {recent.map((item) => (
              <Link
                key={item.id}
                href={`/r/${item.id}`}
                className="flex items-center justify-between rounded border border-zinc-800 bg-zinc-900/60 px-3 py-2 font-mono text-xs transition hover:border-amber-400/60"
              >
                <span className="truncate pr-2 text-zinc-200">{item.pkg}</span>
                <span className="shrink-0 text-zinc-400">
                  {formatBytes(item.diskBytes)} ·{" "}
                  {formatDuration(item.installMs)}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
```

```tsx
// app/r/[id]/page.tsx
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ThermalReceipt } from "@/components/ThermalReceipt";
import { formatBytes, formatDepCount, formatDuration } from "@/lib/format";
import { getReceiptById } from "@/lib/redis";
import { isValidReceiptId } from "@/lib/validate";

export const dynamic = "force-dynamic";

interface ReceiptPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({
  params,
}: ReceiptPageProps): Promise<Metadata> {
  const { id } = await params;
  const receipt = isValidReceiptId(id) ? await getReceiptById(id) : null;
  if (!receipt) {
    return { title: "Receipt Not Found — BootTax" };
  }

  const title = `${receipt.pkg}@${receipt.resolvedVersion} — ${formatBytes(receipt.diskBytes)} (${formatDepCount(receipt.depCount, receipt.status)}) | BootTax`;
  const description = `Clean-room BootTax receipt: ${formatBytes(receipt.diskBytes)} on disk, ${formatDepCount(receipt.depCount, receipt.status)}, ${formatDuration(receipt.installMs)} cold install, verdict ${receipt.verdict}.`;
  const ogUrl = `/api/og/${receipt.id}`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      images: [{ url: ogUrl, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogUrl],
    },
  };
}

export default async function ReceiptPage({ params }: ReceiptPageProps) {
  const { id } = await params;
  if (!isValidReceiptId(id)) notFound();

  const receipt = await getReceiptById(id);
  if (!receipt) notFound();

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-center gap-6 px-4 py-12">
      <div className="flex w-full max-w-2xl items-center justify-between font-mono text-xs">
        <Link href="/" className="text-amber-400 hover:underline">
          ← Profile another package
        </Link>
        <span className="text-zinc-500">PERMANENT RECEIPT #{receipt.id}</span>
      </div>
      <ThermalReceipt receipt={receipt} />
    </main>
  );
}
```

## Section 4: Standalone Copy-Paste Prompt for Shelled AI Workspace (Power-Up Slice)

Shelled AI coordinates five specialist agents (architect, coder, tester, reviewer, and deployer) inside one workspace to deliver a reviewed pull request. The full standalone copy-paste prompt is extracted into `SHELLED_AI_PROMPT.md` right next to this file.

| Surface | Structural Band / State | Visual & Data Requirement |
| :--- | :--- | :--- |
| `ThermalReceipt.tsx` | 1. Header & Verdict Stamp | Warm `#FAF8F2` paper, `#18181B` monospace carbon text, receipt ID/date/ecosystem tag, full `pkg@resolvedVersion`, and tilted `-rotate-2` bordered verdict stamp |
| `ThermalReceipt.tsx` | 2. Three Shock Metrics | Responsive 3-column grid showing `DISK WEIGHT` (MB + file count), `DEPENDENCY TREE` (dep count or baseline), and `COLD INSTALL` (ms/s + import timing) |
| `ThermalReceipt.tsx` | 3. Top-5 Heaviest Deps | Proportional horizontal carbon-ink bars preserving full scoped names (`@modelcontextprotocol/server-filesystem`, `@playwright/mcp`), bytes, and share % |
| `ThermalReceipt.tsx` | 4. Lifecycle Hook & Fallback Stamps | High-contrast red `TIMED OUT — HEAVY (>10s)` callout on fallback, crimson `INSTALL HOOKS` warning table when hooks exist, and v2 egress list when non-empty |
| `ThermalReceipt.tsx` | 5. Interactive Action Bar | Four compact controls: Copy Permalink, Copy README Badge Markdown, Compare link (`/compare/...`), and OG Card link (`/api/og/[id]`) |
| `ThermalReceipt.tsx` | 6. Sawtooth Paper Tear Edge | Full-width decorative inline SVG jagged bottom edge (`aria-hidden="true"`) matching `#FAF8F2` |
| `/api/badge/...` | Measured / Heavy Fallback / Uncached | 20px flat Shields-style SVG (`#18181B` left `BootTax` label + dynamic color right segment): green-to-red verdict metrics, red `HEAVY >10s` baseline, or slate `click to profile` |

## Section 5: Ordered Build & Verification Playbook (v1 -> v2 -> v3)

### 5.1 Pre-Flight Verification & Demo Seeding Scripts

```ts
// scripts/preflight-luxor.ts
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runPreflightBinaryProbe } from "../lib/luxor";
import { pingRedis } from "../lib/redis";

function loadDotEnvLocal(): void {
  const envPath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function main(): Promise<void> {
  loadDotEnvLocal();
  console.log("=== BootTax Pre-Flight Verification ===\n");

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  console.log(`Node.js: v${process.versions.node}`);
  if (nodeMajor < 22) {
    console.error("FAIL: @luxorai/sandbox requires Node.js 22+.");
    process.exit(1);
  }

  const key = (
    process.env.LUXOR_API_KEY ||
    process.env.LUXOR_AUTH_TOKEN ||
    ""
  ).trim();
  if (!key || (!key.startsWith("lx_") && !key.startsWith("tk_"))) {
    console.error(
      "FAIL: LUXOR_API_KEY missing or invalid (must start with 'lx_' or 'tk_')."
    );
    process.exit(1);
  }
  console.log(`LUXOR_API_KEY: ${key.slice(0, 6)}... (prefix valid)`);

  // 1. Upstash Redis ping
  try {
    const ping = await pingRedis();
    if (!ping.ok) throw new Error("Unexpected PING response");
    console.log(`Upstash Redis: OK (${ping.latencyMs}ms)`);
  } catch (err) {
    console.error("FAIL: Upstash Redis ping failed:", err);
    process.exit(1);
  }

  // 2. Luxor Sandbox create -> binary probe -> explicit close()
  try {
    console.log("Booting disposable Luxor Linux microVM...");
    const report = await runPreflightBinaryProbe();
    console.log(
      `Luxor VM: ${report.ok ? "OK" : "MISSING REQUIRED BINARIES"} (boot=${report.sandboxBootMs}ms, exec=${report.execMs}ms)`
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
      console.error(
        "FAIL: One or more required v1 binaries (node/npm/du/timeout/base64) are missing."
      );
      process.exit(1);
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
  } catch (err) {
    console.error("FAIL: Luxor Sandbox probe failed:", err);
    process.exit(1);
  }
}

main();
```

```ts
// scripts/seed-demos.ts
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatBytes, formatDepCount, formatDuration } from "../lib/format";
import { DEMO_PACKAGES, type ProfileJsonResponse } from "../lib/types";

function loadDotEnvLocal(): void {
  const envPath = resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line
      .slice(eqIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function main(): Promise<void> {
  loadDotEnvLocal();

  const targetOrigin = (
    process.env.SEED_TARGET_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");

  const secret = process.env.BOOTTAX_AGENT_SECRET?.trim() || "";
  if (!secret) {
    console.warn(
      "WARN: BOOTTAX_AGENT_SECRET is empty; seeding may hit the 6-run IP rate limit."
    );
  }

  console.log(
    `Seeding ${DEMO_PACKAGES.length} demo packages against ${targetOrigin}/api/profile\n`
  );

  let failures = 0;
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
      });

      const data = (await res.json()) as ProfileJsonResponse;
      if (!res.ok || !data.ok || !data.receipt) {
        failures += 1;
        console.log(
          `FAIL (${res.status}): ${data.error?.message || "Unknown error"}`
        );
        continue;
      }

      const r = data.receipt;
      console.log(
        `OK [${r.status}] ${formatBytes(r.diskBytes)} | ${formatDepCount(r.depCount, r.status)} | ${formatDuration(r.installMs)} | ${r.verdict} | ${targetOrigin}/r/${r.id}`
      );
    } catch (err) {
      failures += 1;
      console.log(
        `ERROR: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  if (failures > 0) {
    console.error(`\nSeeding completed with ${failures} failure(s).`);
    process.exit(1);
  }
  console.log(
    "\nAll 6 demo pills cached in Upstash Redis and ready for instant clicks."
  );
}

main();
```

Run the one-command Windows 11 PowerShell pre-flight verification as soon as `.env.local` is populated:

```powershell
node -v; npm run preflight
```

### 5.2 v1 Ship Checklist (3 Hours — Friday)

Execute these seven steps sequentially on Windows 11 PowerShell to go from an empty folder to a live Vercel deployment, seeded cache, ASI:One agent, and active peer-feedback loop:

1. **Bootstrap Repo, Dependencies and Local TTF Font (15 min):** Create the project folder, write all files from Sections 1–3, merge the Shelled AI PR from Section 4, install packages, download `JetBrainsMono-Regular.ttf`, and copy `.env.local.example` to `.env.local` with real `LUXOR_API_KEY` (`lx_...`), Upstash REST credentials, and a generated 64-char hex `BOOTTAX_AGENT_SECRET`. Verify the downloaded TTF file is a valid binary font (not an HTML error page) and never `.woff2`, keeping well inside Next.js's 500 KB `ImageResponse` bundle budget.

```powershell
mkdir boottax; cd boottax
npm install
New-Item -ItemType Directory -Force -Path public\fonts | Out-Null
Invoke-WebRequest `
  -Uri "https://raw.githubusercontent.com/JetBrains/JetBrainsMono/master/fonts/ttf/JetBrainsMono-Regular.ttf" `
  -OutFile "public\fonts\JetBrainsMono-Regular.ttf"
Copy-Item .env.local.example .env.local
```

2. **Run Pre-Flight, Typecheck, Tests and Production Build Locally (20 min):** Run all four local gates back-to-back. Inspect the `npm run preflight` table to verify `node`, `npm`, `du`, `timeout`, and `base64` are `OK`, confirm `session.exec(...)` compiles cleanly against your installed `@luxorai/sandbox` version, and note whether `uv`, `strace`, or `tcpdump` are preinstalled on the Luxor base image for v2 planning.

```powershell
npm run preflight
npm run typecheck
npm test
npm run build
```

3. **Run Local End-to-End Smoke Tests (SSE, JSON, OG PNG and SVG Badge) (15 min):** Start `npm run dev` in Terminal 1, then run the PowerShell verification sequence in Terminal 2. Confirm that `topHeavyDeps` lists full scoped names (e.g., `@modelcontextprotocol/server`, not a collapsed `@modelcontextprotocol` directory), that the SSE stream flushes `booting_vm` through `complete`, that `/api/og/<id>` returns `200 OK` with `image/png`, and that `/api/badge/npm/@modelcontextprotocol/server-filesystem` returns valid SVG XML.

```powershell
$secret = (Get-Content .env.local | Select-String '^BOOTTAX_AGENT_SECRET=').ToString().Split('=',2)[1]
$resp = Invoke-RestMethod -Method Post -Uri "http://localhost:3000/api/profile" `
  -Headers @{ "x-boottax-agent-secret" = $secret } `
  -ContentType "application/json" `
  -Body '{"ecosystem":"npm","pkg":"@modelcontextprotocol/server-filesystem"}'
$resp.receipt | Select-Object id, pkg, resolvedVersion, status, diskBytes, depCount, installMs, verdict
$resp.receipt.topHeavyDeps | Format-Table -AutoSize

curl.exe -N "http://localhost:3000/api/profile?ecosystem=npm&pkg=zod"
curl.exe -sI "http://localhost:3000/api/og/$($resp.receipt.id)"
curl.exe -s "http://localhost:3000/api/badge/npm/@modelcontextprotocol/server-filesystem" | Select-Object -First 3
```

4. **Deploy to Vercel with Fluid Compute and Seed All Six Demo Pills (25 min):** Run `npx vercel --prod`, add `LUXOR_API_KEY`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `BOOTTAX_AGENT_SECRET`, and `NEXT_PUBLIC_SITE_URL` (`https://<your-prod-domain>`) in Vercel Project Settings -> Environment Variables, confirm **Fluid Compute** is enabled under Settings -> Functions (default on new projects since April 2025, enabling 60-second+ `maxDuration` even on Hobby), redeploy once so env vars bind, and seed all six instant demo pills against production.

```powershell
npx vercel --prod
$env:SEED_TARGET_URL = "https://<your-prod-domain>"
npm run seed:demos
```

5. **Wire the Merry Shipmas Real Users Counter (Fix 3) (10 min):** Register your live production URL on `app.merryshipmas.com` (Main Challenge: **Fetch.ai · Get your agent hired**; Power-Ups: **Luxor Agent Cloud** and **Shelled AI**). Copy your Real Users Counter snippet from `app.merryshipmas.com`, populate `NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC` and `NEXT_PUBLIC_MERRYSHIPMAS_PROJECT_ID` in Vercel Environment Variables (or paste the exact `<Script>` snippet directly inside `components/MerryShipmasCounter.tsx`), and redeploy with `npx vercel --prod`.

6. **Deploy and Test the Fetch.ai Agentverse Hosted Agent in ASI:One Chat (25 min):** Open `agentverse.ai` -> Agents -> New Agent -> Hosted Blank Agent, paste `agent/boottax_agent.py` verbatim into `agent.py`, and set `BOOTTAX_API_URL` (`https://<your-prod-domain>/api/profile`) and `BOOTTAX_AGENT_SECRET` inside Build -> Agent Settings. Click Start, verify `AgentChatProtocol 0.3.0` in Agent Logs, fill out Profile (`BootTax Profiler`, custom handle `@BootTax`, receipt avatar, `agent/AGENTVERSE_README.md`, and discovery keywords), click **Chat with Agent** with the **Agents** toggle enabled in ASI:One Chat, and execute at least **10 real test queries** to satisfy Agentverse's discovery ranking threshold.

7. **Clear the 2/2/1 Peer Feedback Gate (20 min):** Confirm your v1 live link is open for peer review on `app.merryshipmas.com`, test two other builders' live projects for **at least 45 seconds each** via the in-app tester link while writing actionable feedback notes (sessions under 45 seconds do not count toward the gate), and collect at least two incoming peer notes to anchor your v2 shipped change.

### 5.3 v2 Ship Plan (1 Hour — Friday Night): PyPI via `uv`, Egress Logging and Peer-Feedback Change

Because `lib/probes.ts`, `lib/validate.ts`, and `app/api/profile/route.ts` already ship complete `uv`/PyPI and `strace`/`tcpdump` egress instrumentation behind feature flags, v2 requires minimal targeted diffs.

1. **Bake an Optional v2 Luxor Snapshot (Only If Pre-Flight Flagged Missing Binaries):** If `npm run preflight` reported `uv`, `strace`, or `tcpdump` missing on Luxor's Ubuntu 24.04 base image, run a one-time builder script that executes `sudo apt-get update && sudo apt-get install -y strace tcpdump && curl -LsSf https://astral.sh/uv/install.sh | sh`, captures a reusable snapshot via `sandbox.createSnapshotAndWait(session.id, { name: "boottax-v2" })`, calls `await session.close()`, and sets `LUXOR_SNAPSHOT_ID` in Vercel Environment Variables (`lib/luxor.ts` already forwards `LUXOR_SNAPSHOT_ID` automatically).
2. **Enable v2 Feature Flags:** Set `ENABLE_PYPI_V2=true` and `ENABLE_EGRESS_TRACE_V2=true` in Vercel Environment Variables.
3. **Add Two Python MCP Demo Pills to `lib/types.ts`:** Append `{ ecosystem: "pypi", pkg: "mcp-server-git", label: "pypi:mcp-server-git", hint: "Official Python MCP" }` and `{ ecosystem: "pypi", pkg: "mcp-server-fetch", label: "pypi:mcp-server-fetch", hint: "Fetch MCP server" }` to `DEMO_PACKAGES`.
4. **Surface Egress Hosts in `agent/boottax_agent.py`:** Inside `format_receipt()`, compute `egress = ", ".join(r.get("egressHosts", [])[:5])` and append `+ (f"- **Outbound Egress:** {egress}\n" if egress else "")` right above the permalink line, then restart the Hosted Agent in Agentverse.
5. **Ship One Peer-Feedback Fix and Unlock Submit:** Implement at least one concrete UX or telemetry improvement requested in your 2/2/1 peer notes, run `npm run typecheck && npm test && npm run build && npx vercel --prod`, seed the two Python MCP demos, and record the shipped change on `app.merryshipmas.com` to unlock submission.

### 5.4 v3 Ship Plan (1 Hour — Saturday): Head-to-Head Compare, Leaderboard and Organic Launch

Deploy v3 Saturday morning so organic developer traffic accumulates across Saturday before the December 19, 23:59 PT deadline.

Create `app/compare/[pkgA]/vs/[pkgB]/page.tsx` for side-by-side thermal receipt comparisons (for scoped npm names, encode `/` as `%2F`, e.g., `/compare/%40modelcontextprotocol%2Fserver-filesystem/vs/%40playwright%2Fmcp`, while unscoped pairs work cleanly at `/compare/zod/vs/valibot`):

```tsx
// app/compare/[pkgA]/vs/[pkgB]/page.tsx
import Link from "next/link";
import { ThermalReceipt } from "@/components/ThermalReceipt";
import { formatBytes, formatDuration } from "@/lib/format";
import { getLatestCachedReceipt } from "@/lib/redis";
import { validatePackageSpec } from "@/lib/validate";

export const dynamic = "force-dynamic";

interface CompareProps {
  params: Promise<{ pkgA: string; pkgB: string }>;
}

export default async function ComparePage({ params }: CompareProps) {
  const { pkgA, pkgB } = await params;
  const aVal = validatePackageSpec(decodeURIComponent(pkgA), "npm");
  const bVal = validatePackageSpec(decodeURIComponent(pkgB), "npm");

  const [recA, recB] = await Promise.all([
    aVal.ok ? getLatestCachedReceipt(aVal.ecosystem, aVal.pkg) : null,
    bVal.ok ? getLatestCachedReceipt(bVal.ecosystem, bVal.pkg) : null,
  ]);

  const ratio =
    recA && recB && Math.min(recA.diskBytes, recB.diskBytes) > 0
      ? (
          Math.max(recA.diskBytes, recB.diskBytes) /
          Math.min(recA.diskBytes, recB.diskBytes)
        ).toFixed(1)
      : null;
  const lighter =
    recA && recB
      ? recA.diskBytes <= recB.diskBytes
        ? recA.pkg
        : recB.pkg
      : null;

  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-4 py-10">
      <div className="flex items-center justify-between font-mono text-xs">
        <Link href="/" className="text-amber-400 hover:underline">
          ← Back to BootTax
        </Link>
        <span className="text-zinc-500">HEAD-TO-HEAD RECEIPT COMPARISON</span>
      </div>

      {recA && recB && ratio && lighter ? (
        <div className="rounded-md border border-amber-400/50 bg-zinc-900 p-4 text-center font-mono">
          <div className="text-xs uppercase tracking-widest text-amber-400">
            Clean-Room Delta
          </div>
          <div className="mt-1 text-lg font-bold text-zinc-50">
            {lighter} is {ratio}x lighter on disk (
            {formatBytes(Math.abs(recA.diskBytes - recB.diskBytes))} saved ·{" "}
            {Math.abs(recA.depCount - recB.depCount)} fewer deps ·{" "}
            {formatDuration(Math.abs(recA.installMs - recB.installMs))} install
            delta)
          </div>
        </div>
      ) : (
        <div className="rounded-md border border-zinc-800 bg-zinc-900 p-4 font-mono text-xs text-zinc-400">
          One or both packages have not been profiled yet. Profile both on the{" "}
          <Link href="/" className="text-amber-400 underline">
            home page
          </Link>{" "}
          to unlock instant head-to-head comparison.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          {recA ? (
            <ThermalReceipt receipt={recA} />
          ) : (
            <div className="rounded border border-zinc-800 p-6 font-mono text-sm text-zinc-400">
              No cached receipt for <code>{decodeURIComponent(pkgA)}</code>.
            </div>
          )}
        </div>
        <div>
          {recB ? (
            <ThermalReceipt receipt={recB} />
          ) : (
            <div className="rounded border border-zinc-800 p-6 font-mono text-sm text-zinc-400">
              No cached receipt for <code>{decodeURIComponent(pkgB)}</code>.
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
```

Next, upgrade `app/page.tsx` to load `getRecentReceipts(40)`, deduplicate by `pkg`, and render two compact 5-row columns above the recent feed: **Heaviest Measured** (`sort((a, b) => b.diskBytes - a.diskBytes).slice(0, 5)`) and **Leanest Measured** (`filter((r) => r.status === "MEASURED" && r.diskBytes > 0).sort((a, b) => a.diskBytes - b.diskBytes).slice(0, 5)`), paired with two one-click compare links (`/compare/zod/vs/valibot` and `/compare/%40modelcontextprotocol%2Fserver-filesystem/vs/%40playwright%2Fmcp`).

Finally, publish organic launch posts using **clean public URLs** (`/`, `/r/<id>`, `/compare/zod/vs/valibot`), never tester-tagged feedback URLs, which Merry Shipmas's Real Users Counter explicitly excludes from outside-user counts.

| Channel | Title | Body Copy |
| :--- | :--- | :--- |
| **Show HN** | `Show HN: BootTax – Clean-room cold-install receipts for npm and MCP servers` | Every MCP README tells you to paste `npx -y @some-org/mcp-server` into Claude Desktop or Cursor, but bundle size tools only inspect the client JS bundle, not what `npx` actually pulls onto disk, how many transitive packages it unpacks, or which `postinstall` hooks execute on your machine. I built BootTax (`https://<your-prod-domain>`): paste any npm or PyPI package (or `npx -y` snippet) and it boots an ephemeral hardware-isolated Linux microVM (Luxor Sandbox), runs a clean-room install with a cold cache, measures true `du -sb` disk weight (expanding scoped `@org/pkg` directories individually), walks `node_modules` for every `preinstall`/`install`/`postinstall` hook, and prints a permanent thermal receipt + 1200x630 OG card + live README SVG badge. Zero login, 100% free, 24h Redis cache with singleflight locking, and an automatic abbreviated-packument fallback (`TIMED_OUT_HEAVY`) for giant packages exceeding 10s. Curious which MCP servers or CLI tools surprise you most. Try `zod` vs `valibot` or `@playwright/mcp`. |
| **Reddit (`r/mcp`)** | `I built a free tool that installs any MCP server in a disposable Linux microVM and prints a "BootTax" receipt of its real npx bloat + postinstall hooks` | Before adding another `npx -y` server to your MCP config, you can now inspect what it actually downloads and runs on cold boot without running it on your own laptop. BootTax (`https://<your-prod-domain>`) spins up a clean Linux VM per uncached package, runs the install cold, and returns a shareable thermal receipt showing unpacked MB, transitive dependency count, cold-install latency, top-5 heaviest scoped packages, and every `preinstall`/`install`/`postinstall` script in the tree. Pre-seeded examples ready to click immediately: `@modelcontextprotocol/server-filesystem` vs `@playwright/mcp`. No login or API key needed. Drop your favorite MCP server in the comments or paste a receipt link! |
| **Reddit (`r/node`)** | `BootTax: See the real node_modules disk weight, cold install time, and postinstall hooks of any npm package (with live README SVG badges)` | Bundlephobia tells you browser bundle size, not what `npm install` actually dumps into `node_modules` or executes via lifecycle hooks. I shipped BootTax (`https://<your-prod-domain>`) as a zero-login clean-room profiler: every uncached package installs inside a fresh isolated Linux microVM with an empty npm cache, measures exact `du -sb` per package (including full `@scope/pkg` names), flags all `preinstall`/`install`/`postinstall` hooks, and generates a permanent receipt URL plus an embeddable Shields-style README SVG badge. Check out `zod` vs `valibot` (`https://<your-prod-domain>/compare/zod/vs/valibot`) or run your own package to grab a badge. |
| **Reddit (`r/SideProject`)** | `I built BootTax in 48h: paste any npm package or MCP server and get a thermal-printer receipt of its real cold-install weight` | Built this for Merry Shipmas 2026: instead of another SaaS dashboard, BootTax prints a tactile thermal-paper receipt of what a package actually costs to install from scratch: unpacked MB, transitive deps, cold-install ms, top-5 heaviest dependencies, and hidden install scripts, measured inside a throwaway Linux microVM. It's 100% free with zero sign-up, generates custom 1200x630 receipt cards for sharing and live SVG badges for GitHub READMEs, and also works as an autonomous agent on ASI:One (`@BootTax`). Would love feedback on what metrics you'd want stamped on the receipt next: `https://<your-prod-domain>` |
