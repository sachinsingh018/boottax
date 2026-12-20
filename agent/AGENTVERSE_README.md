# BootTax — Clean-Room MCP & npm Package Profiler

The JSON profile response includes a `toolReview` next to the receipt. Show it before launching a local tool. Incomplete results withhold commands. A footprint verdict never grants security clearance. For an explicit npx request the chat reply previews a pinned npx command without auto-confirmation or user-supplied arguments. BootTax does not intercept calls made by other clients.

## Summary

BootTax measures the real-world cold-install cost ("boot tax") of any npm package, CLI tool, or Model Context Protocol (MCP) server inside a fresh, hardware-isolated Linux microVM. Instead of relying on client-bundle estimates, BootTax actually installs the package in a clean room and returns an audited thermal receipt containing exact unpacked disk weight, transitive dependency count, cold-install latency, top-5 heaviest dependencies, and detected lifecycle install scripts (`preinstall`, `install`, `postinstall`).

## Key Features

- **Real Clean-Room Measurement:** Installs packages inside disposable Luxor Linux microVMs and measures true `node_modules` disk weight, file count, and cold-install milliseconds.
- **MCP Server Audits:** Instantly audits popular MCP servers such as `@modelcontextprotocol/server-filesystem` and `@playwright/mcp` before you add `npx -y` to Claude Desktop, Cursor, or IDE configs.
- **Supply-Chain Lifecycle Hook Detection:** Flags every transitive package that runs `preinstall`, `install`, or `postinstall` scripts on install.
- **Scoped Dependency Breakdown:** Expands scoped packages (`@org/pkg`) to pinpoint the exact top-5 heaviest packages on disk.
- **Shareable Thermal Receipts & Badges:** Returns a permanent receipt URL (`/r/<id>`) with an Open Graph receipt card and GitHub README SVG badge.
- **Budget-Aware Advice (cached receipts only):** Explicit chat forms such as `Compare zod vs valibot under 3 MB` and `Find a lighter alternative to zod` read `/api/advice`. The server checks up to three alternatives from manually reviewed mappings plus the offline MIT-licensed e18e/module-replacements manifests (npm registry verified, directional). Replies include exact cached versions, installed sizes, signed disk delta when both receipts are MEASURED, budget fit, migration caveats, source attribution and evidence links. Native/non-package suggestions are reported separately and never treated as npm packages. Advice is read-only: it never starts a VM, never silently profiles the first package and never promises automatic migration.

## Usage Instructions

Send any natural-language request containing one npm package name (scoped or unscoped, with an optional version pin or dist-tag). Install commands such as `npx -y @playwright/mcp` are understood as-is.

### Example Inputs

For Python advice, qualify the first name, e.g. `Compare pypi:requests vs httpx` or `Find a lighter alternative to pypi:mcp-server-git`. Results depend on cached receipts.

```text
Profile @modelcontextprotocol/server-filesystem
How heavy is @playwright/mcp?
Audit express cold install weight and install scripts
Check zod disk size and postinstall hooks
npx -y @playwright/mcp
npm i -g typescript
Compare zod vs valibot under 3 MB
Find a lighter alternative to zod
Find a lighter alternative to express
```

### Example Output Format (Illustrative)

Values in angle brackets are placeholders for a real measurement, not sample results.

```markdown
### BootTax Receipt: `@modelcontextprotocol/server-filesystem@<version>` (npm)
- **Verdict:** <TIER> | **Disk:** <X.X MB> | **Deps:** <N> | **Cold Install:** <X.XX s>
- **Review before running** · <TIER> footprint · hooks <indicator>
- **Pinned command** `npm install -- @modelcontextprotocol/server-filesystem@<version>`
- **Lifecycle Install Hooks:** None (or `YES (<count>)` when hooks exist)
- **Heaviest Dependencies:**
  - `@modelcontextprotocol/server`: <X.X MB> (<X.X>%)
  - `zod`: <X.X MB> (<X.X>%)
- **Full Thermal Receipt:** https://boottax.vercel.app/r/<receipt-id>
```

For explicit advice forms, both packages must already have cached measured receipts. The reply is plain Markdown with both names/versions, size, signed delta, dependency/time direction, budget result, caveat and both receipt evidence links:

```markdown
### BootTax Advice: `zod@<version>` vs `valibot@<version>`
- **Installed disk:** `zod` <X.X MB> · `valibot` <Y.Y MB>
- **Disk delta:** `valibot` is <N.N MB> smaller on disk (<P.P%>).
- **Disk limit result:** Only Valibot meets your disk limit (<Z.Z MB>).
- **Dependencies:** `valibot` has <N> fewer deps than `zod`.
- **Cold install:** `valibot` installed <X.XX s> faster/slower than `zod` in these separate runs.
- **Compatibility caveat:** Different APIs. Review schema behavior and migration effort.
- **Evidence:** https://boottax.vercel.app/r/<base-id> · https://boottax.vercel.app/r/<candidate-id>
```

If the clean-room install exceeds the sandbox ceiling, the reply is stamped `TIMED_OUT_HEAVY` and shows the registry baseline instead of measured dependencies:

```markdown
### BootTax Receipt: `<pkg>@<version>` (npm) [TIMED_OUT_HEAVY FALLBACK]
- **Verdict:** EXTREME | **Disk:** <X.X MB> | **Deps:** <N>+ direct deps (registry baseline) | **Cold Install:** <X.X s>
- **Lifecycle Install Hooks:** None (or `YES (<count>)`)
- **Baseline Note:** <reason>
- **Full Thermal Receipt:** https://boottax.vercel.app/r/<receipt-id>
```

## Use Cases

- Auditing `npx -y` MCP servers before adding them to local coding agents or CI runners.
- Comparing competing JavaScript libraries by actual on-disk footprint and install speed. Explicit reviewed pairs such as `Compare zod vs valibot under 3 MB` and directional manifest suggestions such as `Find a lighter alternative to express` can be answered from cached receipts; arbitrary pairs still require profiling each package and manual comparison.
- Screening unfamiliar npm packages for hidden `postinstall` lifecycle scripts prior to installation.
- Generating live BootTax SVG badges for open-source repository READMEs from the receipt permalink.

## Limitations & Known Issues

- Packages whose clean-room install exceeds the 10-second sandbox ceiling are stamped `TIMED_OUT_HEAVY` and return an abbreviated npm registry packument baseline (root unpacked size + direct dependency count).
- Private registry packages, local file paths, Git URLs, and shell metacharacters are intentionally rejected for sandbox safety.
- PyPI / `uv` profiling activates behind `ENABLE_PYPI_V2`; reviewed and manifest-backed advice alternatives currently cover npm. Other packages remain profileable and manually comparable.
- Advice answers only explicit forms (`Compare <a> vs <b> under N MB`, `Find a lighter alternative to <pkg>`). Alternatives come from reviewed mappings and the offline module-replacements dataset, capped at three per receipt; savings are calculated only when both sides have valid cached MEASURED receipts. Missing, partial or unverified entries return a profile path or retry guidance instead of guessing; nothing is profiled automatically. Manifest source attribution (MIT, upstream revision and source URLs) and migration caveats are included; native APIs are shown separately from npm package candidates.
- Advice reads use a short connect/read timeout and a 12-second overall reply budget; they never send the agent secret. Normal profile requests keep their existing timeout.
- Receipts are immutable snapshots: re-profile a package to mint a fresh measurement.

## Agentverse Dashboard Configuration

- **Agent Name:** `BootTax Profiler`
- **Custom Handle:** `@BootTax`
- **Short Description:** `Clean-room npm & MCP server cold-install profiler returning exact disk weight, transitive deps, install hooks, and a shareable thermal receipt.`
- **Discovery Keywords (paste in Agentverse Keywords field):** `npm package size, mcp server audit, cold install benchmark, node_modules disk weight, postinstall security check, npx boot time, dependency bloat, playwright mcp, zod valibot compare, boottax, package weight, install time, supply chain, lifecycle scripts, thermal receipt, package profiler, claude desktop mcp, cursor mcp, typescript dependencies, bundle bloat`
- **Agent Settings → Secrets:** `BOOTTAX_AGENT_SECRET` — the shared secret sent as the `x-boottax-agent-secret` header so ASI:One traffic bypasses the public per-IP rate limit. Never paste it into this README or the agent source.
- **Optional overrides:** `BOOTTAX_API_URL` (defaults to `https://boottax.vercel.app/api/profile`) and `BOOTTAX_SITE_URL` (defaults to the public site used for receipt permalinks). The public `/api/advice` URL is derived from the configured BootTax origin, never from chat text.
- **Secret transport rules:** when `BOOTTAX_AGENT_SECRET` is set, `BOOTTAX_API_URL` must be configured explicitly — the agent will not fall back to a default domain — and the endpoint must use `https` (plain `http` is accepted only for loopback development hosts such as `localhost` or `127.0.0.1`). HTTP redirects are never followed, so the secret is never replayed to a redirect target.
- **Hosted copy note:** update the hosted Agentverse script only after the website deployment serving `/api/advice` is live and verified; a local edit alone does not update Agentverse.
