# Shelled AI Power-Up Slice Prompt (BootTax)

Copy everything inside the code block below and paste it directly into the **Shelled AI** workspace. Save workspace screenshots, the PR link, and 3 concrete private feedback lines (what worked, what broke, what you patched) for the Merry Shipmas Power-Up submission.

```markdown
You are building the **UI, Embeddable SVG Badge, and Unit Test Slice** for **BootTax** (Next.js 16.5 App Router, React 19, TypeScript strict mode, Tailwind CSS v4, Vitest 5).

### Ground Rules & Constraints
- **Zero Login Wall & Zero Payment UI:** Do NOT add login buttons, pricing tiers, or auth checks.
- **Next.js 16 Async Params:** Every dynamic Route Handler MUST type `{ params }: { params: Promise<...> }` and `await params`.
- **Next.js Route Export Rule:** Do NOT export non-HTTP helper functions from `route.ts` files (Next.js 16 build fails if arbitrary functions are exported from `route.ts`). Keep SVG helper functions private inside `route.ts`.
- **Tailwind CSS v4:** Use standard utility classes (custom theme tokens `--color-receipt-paper: #FAF8F2` and `--color-receipt-ink: #18181B` exist in `app/globals.css`, or use `bg-[#FAF8F2] text-[#18181B]`).
- **Exact Contract Alignment:** Import shared types and helpers ONLY from `@/lib/types`, `@/lib/format`, `@/lib/validate`, and `@/lib/redis`. Do NOT alter their exported signatures.

### Shared Contract Reference (Already Implemented in Repo)

\`\`\`ts
// lib/types.ts
export type Ecosystem = "npm" | "pypi";
export type ReceiptStatus = "MEASURED" | "TIMED_OUT_HEAVY" | "FAILED";
export type InstallHookName = "preinstall" | "install" | "postinstall" | "setup_py";
export type VerdictTier = "FEATHERWEIGHT" | "MODERATE" | "HEAVYWEIGHT" | "CHONKY" | "EXTREME";

export interface InstallHook {
  pkg: string;
  hook: InstallHookName;
  command: string;
}

export interface HeavyDep {
  name: string;     // Full scoped name preserved (e.g. "@modelcontextprotocol/server-filesystem")
  bytes: number;
  sharePct: number; // 0..100 rounded to 1 decimal
}

export interface Receipt {
  id: string;
  ecosystem: Ecosystem;
  pkg: string;
  requestedSpec: string;
  resolvedVersion: string;
  status: ReceiptStatus;
  verdict: VerdictTier;
  diskBytes: number;
  depCount: number;
  fileCount: number | null;
  installMs: number;
  importMs: number | null;
  coldBootMs: number;
  topHeavyDeps: HeavyDep[];
  installHooks: InstallHook[];
  hasInstallScripts: boolean;
  egressHosts: string[];
  sandboxBootMs: number | null;
  fallbackReason: string | null;
  createdAt: string;
  cached?: boolean;
}
\`\`\`

Available helpers already in the repo:
- `@/lib/format`: `formatBytes(bytes)`, `formatDuration(ms)`, `formatDepCount(count, status)`, `computeVerdict(diskBytes, depCount, status)`, `getVerdictLabel(verdict)`, `getVerdictBadgeColor(verdict)`, `truncateText(input, maxLen)`, `escapeXml(value)`, `encodePkgForBadgePath(pkg)`, `formatReceiptMarkdown(receipt, siteOrigin)`
- `@/lib/validate`: `validatePackageSpec(rawPkg, rawEcosystem)`, `extractPackageFromCommand(raw)`, `isValidEcosystem(value)`, `isValidReceiptId(id)`
- `@/lib/redis`: `getLatestCachedReceipt(ecosystem, pkg)`

---

### Deliverables to Create (3 Files Only)

#### 1. `components/ThermalReceipt.tsx` (`"use client"`)
Build a high-craft, memorable thermal-printer receipt component accepting `{ receipt: Receipt; compact?: boolean }`:
- **Paper & Typography:** Warm `#FAF8F2` thermal paper surface (`bg-[#FAF8F2] text-[#18181B] font-mono`), subtle paper elevation (`shadow-2xl`), crisp dashed horizontal rules (`border-dashed border-zinc-400`), and an inline **jagged sawtooth SVG bottom tear edge** spanning 100% width with `aria-hidden="true"`.
- **Header Block:**
  - `BOOTTAX // CLEAN-ROOM INSTALL RECEIPT` + `#${receipt.id.toUpperCase()}` + formatted UTC date (`receipt.createdAt.slice(0, 10)`) + ecosystem pill (`NPM` / `PYPI`) + optional `CACHED` indicator if `receipt.cached`.
  - Prominent full package header: `${receipt.pkg}@${receipt.resolvedVersion}` (`break-all` so long scoped MCP names never overflow mobile viewports).
- **High-Contrast Rubber Stamps (tilted `-rotate-2` bordered stamps):**
  - Verdict stamp colored by verdict (`FEATHERWEIGHT` emerald, `MODERATE` sky, `HEAVYWEIGHT` amber, `CHONKY` orange, `EXTREME` red).
  - If `receipt.status === "TIMED_OUT_HEAVY"`: prominent red rubber stamp `TIMED OUT — HEAVY (>10s)` + callout box displaying `receipt.fallbackReason`.
  - If `receipt.hasInstallScripts`: prominent crimson stamp `⚠ ${Math.max(1, receipt.installHooks.length)} INSTALL HOOKS`; otherwise muted green stamp `0 INSTALL HOOKS`.
- **3 Big Shock Metrics (3-column responsive grid):**
  1. `DISK WEIGHT`: `formatBytes(receipt.diskBytes)` (sublabel: `${receipt.fileCount.toLocaleString()} files` when non-null).
  2. `DEPENDENCY TREE`: `formatDepCount(receipt.depCount, receipt.status)` (sublabel: `transitive tree` or `registry baseline`).
  3. `COLD INSTALL`: `formatDuration(receipt.installMs)` (sublabel: `import ${formatDuration(receipt.importMs)}` when `importMs !== null`, else `clean-room install`).
- **Top-5 Heaviest Dependencies Table:**
  - Header: `TOP HEAVIEST PACKAGES ON DISK`
  - Renders every entry in `receipt.topHeavyDeps.slice(0, 5)` showing the **full scoped name** (`dep.name`), `formatBytes(dep.bytes)`, `${dep.sharePct.toFixed(1)}%`, and a crisp proportional horizontal carbon-ink bar (`width: ${Math.max(4, Math.min(100, dep.sharePct))}%`).
  - Clean empty-state notice if `topHeavyDeps.length === 0`.
- **Install Hooks Audit Section (render when `receipt.installHooks.length > 0`):**
  - Lists each hook (`hook.pkg`, uppercase `hook.hook` badge, monospace `hook.command`).
- **v2 Egress Hosts Section (render when `receipt.egressHosts.length > 0`):**
  - Lists observed outbound hosts/IPs under an amber header `OUTBOUND EGRESS OBSERVED`.
- **Interactive Action Bar (footer before jagged edge):**
  1. **Copy Permalink** button: copies `${origin}/r/${receipt.id}` via `navigator.clipboard.writeText`, shows `"COPIED ✓"` for 2 seconds.
  2. **Copy README Badge** button: copies `[![BootTax](${origin}/api/badge/${receipt.ecosystem}/${encodePkgForBadgePath(receipt.pkg)})](${origin}/r/${receipt.id})`, shows `"BADGE COPIED ✓"` for 2 seconds.
  3. **Compare** link/button: navigates via `next/link` to `/compare/${encodeURIComponent(receipt.pkg)}/vs/${receipt.pkg === "valibot" ? "zod" : "valibot"}`.
  4. **OG Card** link (`target="_blank"`): opens `/api/og/${receipt.id}`.

#### 2. `app/api/badge/[ecosystem]/[...pkg]/route.ts`
Build a crisp, Shields.io-style flat SVG badge Route Handler:
- Export `export const runtime = "nodejs";`
- Next.js 16 signature: `export async function GET(_req: NextRequest, { params }: { params: Promise<{ ecosystem: string; pkg: string[] }> })`.
- Decode and join `pkg` path segments: `const rawPkg = pkgSegments.map((s) => decodeURIComponent(s)).join("/");` so both `/api/badge/npm/@modelcontextprotocol/server-filesystem` and `/api/badge/npm/%40modelcontextprotocol%2Fserver-filesystem` resolve cleanly.
- Validate via `validatePackageSpec(rawPkg, ecosystem)`.
- **Never** launch a Luxor sandbox from the badge route (GitHub README crawlers must stay zero-compute). Read Redis cache via `getLatestCachedReceipt(validated.ecosystem, validated.pkg)`.
- Compute badge right-side text and hex color:
  - Invalid spec: `invalid package`, `#991B1B`
  - Uncached (`null`): `click to profile`, `#52525B`
  - Cached `TIMED_OUT_HEAVY`: `HEAVY >10s · ${formatBytes(r.diskBytes)}+`, `#DC2626`
  - Cached `MEASURED`: `${formatBytes(r.diskBytes)} · ${r.depCount} deps · ${formatDuration(r.installMs)}`, `getVerdictBadgeColor(r.verdict)`
- Render a clean 20px-tall flat Shields-style SVG with:
  - `<linearGradient id="s" x2="0" y2="100%">` subtle sheen + `<clipPath id="r"><rect width="..." height="20" rx="3" fill="#fff"/></clipPath>`
  - Left segment (`BootTax`, fill `#18181B`) and right segment (metric text, fill color above)
  - Accurate computed widths (approx `6.5px` per char at `font-size="11"` Verdana + `12px` horizontal padding) so labels never clip or overlap
  - Accessible `role="img"`, `aria-label`, and `<title>`
  - ALL interpolated text escaped via `escapeXml(...)` (zero XSS risk)
- Return `Content-Type: image/svg+xml; charset=utf-8` and `Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400`.

#### 3. `tests/validate-format.test.ts`
Write comprehensive Vitest tests (`import { describe, expect, it } from "vitest";`) covering:
1. **Valid npm packages:** unscoped (`zod`, `lodash`, `express`), scoped MCP servers (`@modelcontextprotocol/server-filesystem`, `@playwright/mcp`), version-pinned specs (`@modelcontextprotocol/server-filesystem@2.4.3`, `zod@3.24.0`, `express@latest`).
2. **Valid PyPI packages:** `mcp-server-git`, `FastAPI==0.115.0` (verifying PEP 503 normalization to `fastapi`), `pydantic_core`.
3. **Command extraction (`extractPackageFromCommand`):** `npx -y @playwright/mcp` -> `@playwright/mcp`, `npm install zod` -> `zod`, `uvx mcp-server-git` -> `mcp-server-git`, while verifying that `validatePackageSpec(extractPackageFromCommand("npx -y foo;rm"))` still returns `ok: false`.
4. **Injection & abuse payloads (every single one MUST return `ok: false`):**
   - `zod; rm -rf /`
   - `zod && curl http://evil.example`
   - `$(whoami)`
   - `` `id` ``
   - `zod | cat /etc/passwd`
   - `https://evil.example/pkg.tgz`
   - `git+https://github.com/evil/repo.git`
   - `file:../secret`
   - `../../etc/passwd`
   - `--registry=https://evil.example`
   - `@scope/`, `@/pkg`, and `@scope/pkg/subpath`
   - empty string, whitespace-only, `"a".repeat(215)`, strings containing `\n` or `\0`
   - invalid ecosystem `"cargo"`
5. **Formatting & Verdict Logic (`lib/format.ts`):**
   - `formatBytes`: `0` -> `"0 B"`, `512` -> `"512 B"`, `1536` -> `"1.5 KB"`, `14_889_779` -> `"14.2 MB"`, `1_331_439_862` -> `"1.24 GB"`, negative/NaN -> `"0 B"`.
   - `formatDuration`: `null` -> `"—"`, `420` -> `"420 ms"`, `2350` -> `"2.35 s"`, `12400` -> `"12.4 s"`.
   - `computeVerdict`: verifies `FEATHERWEIGHT`, `MODERATE`, `HEAVYWEIGHT`, `CHONKY`, `EXTREME`, and specifically verifies that `TIMED_OUT_HEAVY` ALWAYS returns `"EXTREME"` regardless of `diskBytes`.
   - `formatDepCount`: `0` -> `"0 deps"`, `1` -> `"1 dep"`, `18` -> `"18 deps"`, and `TIMED_OUT_HEAVY` with `5` -> `"5+ direct deps"`.
   - `escapeXml`: escapes `& < > " '` cleanly.
   - `encodePkgForBadgePath`: `@modelcontextprotocol/server-filesystem` -> `%40modelcontextprotocol/server-filesystem`.

### Verification Gate Before Opening PR
Run and ensure all three pass with zero errors:
1. `npm run typecheck` (`tsc --noEmit`)
2. `npm test` (`vitest run`)
3. `npm run build` (`next build` — verifies Next.js 16 route export rules and Tailwind v4 compilation)
```
