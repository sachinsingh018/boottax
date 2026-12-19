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

Send any natural-language request containing one npm package name (scoped or unscoped, with an optional version pin or dist-tag). Install commands such as `npx -y @playwright/mcp` are understood as-is.

### Example Inputs

```text
Profile @modelcontextprotocol/server-filesystem
How heavy is @playwright/mcp?
Audit express cold install weight and install scripts
Check zod disk size and postinstall hooks
npx -y @playwright/mcp
npm i -g typescript
```

### Example Output Format (Illustrative)

Values in angle brackets are placeholders for a real measurement, not sample results.

```markdown
### BootTax Receipt: `@modelcontextprotocol/server-filesystem@<version>` (npm)
- **Verdict:** <TIER> | **Disk:** <X.X MB> | **Deps:** <N> | **Cold Install:** <X.XX s>
- **Lifecycle Install Hooks:** None (or `YES (<count>)` when hooks exist)
- **Heaviest Dependencies:**
  - `@modelcontextprotocol/server`: <X.X MB> (<X.X>%)
  - `zod`: <X.X MB> (<X.X>%)
- **Full Thermal Receipt:** https://boottax.vercel.app/r/<receipt-id>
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
- Comparing competing JavaScript libraries (`zod` vs `valibot`, `express` vs `lodash`) by actual on-disk footprint and install speed — send one package per request.
- Screening unfamiliar npm packages for hidden `postinstall` lifecycle scripts prior to installation.
- Generating live BootTax SVG badges for open-source repository READMEs from the receipt permalink.

## Limitations & Known Issues

- Packages whose clean-room install exceeds the 10-second sandbox ceiling are stamped `TIMED_OUT_HEAVY` and return an abbreviated npm registry packument baseline (root unpacked size + direct dependency count).
- Private registry packages, local file paths, Git URLs, and shell metacharacters are intentionally rejected for sandbox safety.
- PyPI / `uv` profiling activates in v2; v1 focuses on the npm ecosystem, so Python package requests return an "unsupported ecosystem" message.
- A message naming two packages at once (for example `Compare zod vs valibot`) asks you to pick one rather than guessing.
- Receipts are immutable snapshots: re-profile a package to mint a fresh measurement.

## Agentverse Dashboard Configuration

- **Agent Name:** `BootTax Profiler`
- **Custom Handle:** `@BootTax`
- **Short Description:** `Clean-room npm & MCP server cold-install profiler returning exact disk weight, transitive deps, install hooks, and a shareable thermal receipt.`
- **Discovery Keywords (paste in Agentverse Keywords field):** `npm package size, mcp server audit, cold install benchmark, node_modules disk weight, postinstall security check, npx boot time, dependency bloat, playwright mcp, zod valibot compare, boottax, package weight, install time, supply chain, lifecycle scripts, thermal receipt, package profiler, claude desktop mcp, cursor mcp, typescript dependencies, bundle bloat`
- **Agent Settings → Secrets:** `BOOTTAX_AGENT_SECRET` — the shared secret sent as the `x-boottax-agent-secret` header so ASI:One traffic bypasses the public per-IP rate limit. Never paste it into this README or the agent source.
- **Optional overrides:** `BOOTTAX_API_URL` (defaults to `https://boottax.vercel.app/api/profile`) and `BOOTTAX_SITE_URL` (defaults to the public site used for receipt permalinks).
- **Secret transport rules:** when `BOOTTAX_AGENT_SECRET` is set, `BOOTTAX_API_URL` must be configured explicitly — the agent will not fall back to a default domain — and the endpoint must use `https` (plain `http` is accepted only for loopback development hosts such as `localhost` or `127.0.0.1`). HTTP redirects are never followed, so the secret is never replayed to a redirect target.
