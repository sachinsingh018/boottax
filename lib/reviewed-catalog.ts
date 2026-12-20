// lib/reviewed-catalog.ts
// Reviewed, directional PyPI library and MCP candidate records verified against
// registry identifiers and primary project documentation on 2026-12-19.
// This module is standalone: it does not install packages, run sandboxes,
// infer savings or modify the existing alternatives index.
import type { Ecosystem } from "./types";

export const REVIEWED_CATALOG_VERIFIED_ON = "2026-12-19" as const;

export type ReviewedCatalogKind = "library" | "mcp";

export interface McpRequirementDetails {
  /** Concrete operations both servers provide. */
  readonly sharedOperations: readonly string[];
  readonly transport: { readonly pkg: string; readonly partnerPkg: string };
  readonly auth: { readonly pkg: string; readonly partnerPkg: string };
  readonly runtime: { readonly pkg: string; readonly partnerPkg: string };
}

export interface ReviewedCatalogRecord {
  /** Ecosystem of `pkg`. */
  readonly ecosystem: Ecosystem;
  /** Ecosystem of `partnerPkg`; may differ for MCP servers. */
  readonly partnerEcosystem: Ecosystem;
  readonly pkg: string;
  readonly partnerPkg: string;
  readonly sharedUseCase: string;
  readonly migrationCaveat: string;
  readonly sourceUrls: readonly string[];
  readonly verifiedOn: string;
  readonly kind: ReviewedCatalogKind;
  /** Present only for `kind: "mcp"`, verified from official project docs. */
  readonly mcp?: McpRequirementDetails;
}

interface CatalogPair {
  readonly id: string;
  readonly ecosystem: Ecosystem;
  readonly partnerEcosystem?: Ecosystem;
  readonly pkg: string;
  readonly partnerPkg: string;
  readonly sharedUseCase: string;
  readonly migrationCaveat: string;
  readonly sourceUrls: readonly string[];
  readonly kind: ReviewedCatalogKind;
  readonly mcp?: {
    readonly sharedOperations: readonly string[];
    readonly pkgTransport: string;
    readonly partnerTransport: string;
    readonly pkgAuth: string;
    readonly partnerAuth: string;
    readonly pkgRuntime: string;
    readonly partnerRuntime: string;
  };
}

const REVIEWED_PAIRS: readonly CatalogPair[] = [
  // --- Python libraries -----------------------------------------------------
  {
    id: "pypi-requests-httpx",
    ecosystem: "pypi",
    pkg: "requests",
    partnerPkg: "httpx",
    sharedUseCase:
      "Synchronous and asynchronous HTTP client requests from Python applications.",
    migrationCaveat:
      "Not drop-in: httpx offers sync/async clients and HTTP/2 while requests provides synchronous HTTP/1.1 sessions. APIs are similar but differ in exceptions, client/session defaults, proxy/TLS handling and transport behavior; review call sites and auth.",
    sourceUrls: [
      "https://requests.readthedocs.io/en/latest/",
      "https://www.python-httpx.org/",
    ],
    kind: "library",
  },
  {
    id: "pypi-flask-fastapi",
    ecosystem: "pypi",
    pkg: "Flask",
    partnerPkg: "fastapi",
    sharedUseCase:
      "Python web applications and HTTP APIs with routing, request handling and responses.",
    migrationCaveat:
      "Not drop-in: Flask is a WSGI framework built on Werkzeug and Jinja, while FastAPI is an ASGI framework built on Starlette and Pydantic with async handlers and typed request/response models. Routing, middleware, validation and server deployment differ; handlers need rewriting and an ASGI server is required.",
    sourceUrls: [
      "https://flask.palletsprojects.com/en/stable/",
      "https://fastapi.tiangolo.com/",
    ],
    kind: "library",
  },
  {
    id: "pypi-click-typer",
    ecosystem: "pypi",
    pkg: "click",
    partnerPkg: "typer",
    sharedUseCase:
      "Command-line interface applications with commands, arguments and options in Python.",
    migrationCaveat:
      "Not drop-in: Click uses explicit decorators and parameter classes, while Typer derives CLI parameters from Python type hints and has vendored Click since 0.26.0 with some Click functionality unavailable. Command definitions, help/error behavior and library internals need review.",
    sourceUrls: [
      "https://click.palletsprojects.com/en/stable/",
      "https://typer.tiangolo.com/",
    ],
    kind: "library",
  },
  {
    id: "pypi-pandas-polars",
    ecosystem: "pypi",
    pkg: "pandas",
    partnerPkg: "polars",
    sharedUseCase:
      "Tabular data analysis and transformation with DataFrame APIs in Python.",
    migrationCaveat:
      "Not drop-in: pandas is eager with index-centric Series/DataFrame semantics, while Polars provides eager and lazy query APIs with different indexing, dtype, string and null behavior. Operations need translation and result verification.",
    sourceUrls: [
      "https://pandas.pydata.org/docs/",
      "https://docs.pola.rs/",
      "https://docs.pola.rs/user-guide/migration/pandas/",
    ],
    kind: "library",
  },
  {
    id: "pypi-pyyaml-ruamel-yaml",
    ecosystem: "pypi",
    pkg: "PyYAML",
    partnerPkg: "ruamel.yaml",
    sharedUseCase: "Parsing and emitting YAML documents in Python.",
    migrationCaveat:
      "Not drop-in: PyYAML exposes load/safe_load/dump APIs with YAML 1.1-era defaults, while ruamel.yaml targets YAML 1.2 with a YAML() API and round-trip comment preservation by default. Loader safety, scalar resolution and dump formatting differ; review unsafe loaders and output formatting.",
    sourceUrls: [
      "https://pyyaml.org/wiki/PyYAMLDocumentation",
      "https://yaml.dev/doc/ruamel.yaml/",
    ],
    kind: "library",
  },

  // --- MCP servers ----------------------------------------------------------
  {
    id: "mcp-git-reference-cyanheads",
    ecosystem: "pypi",
    partnerEcosystem: "npm",
    pkg: "mcp-server-git",
    partnerPkg: "@cyanheads/git-mcp-server",
    sharedUseCase:
      "Local Git repository inspection and mutation through MCP tools, including status, diff, log, staging, commits and branches.",
    migrationCaveat:
      "Not a drop-in replacement: mcp-server-git runs on Python/uvx with git_* tools and repo_path/--repository scoping, while @cyanheads/git-mcp-server runs on Node.js/Bun and adds worktree, recovery-capture, hunk staging and GIT_BASE_DIR confinement. Tool schemas, transport flags and runtime versions differ.",
    sourceUrls: [
      "https://pypi.org/project/mcp-server-git/",
      "https://github.com/modelcontextprotocol/servers/tree/main/src/git",
      "https://github.com/cyanheads/git-mcp-server",
    ],
    kind: "mcp",
    mcp: {
      sharedOperations: [
        "git status",
        "git diff",
        "git log",
        "stage/add files",
        "commit changes",
        "branch operations",
      ],
      pkgTransport:
        "stdio by default; optional Streamable HTTP via --transport streamable-http, listening on 127.0.0.1:3001 unless HOST/PORT override it.",
      partnerTransport:
        "stdio by default (MCP_TRANSPORT_TYPE=stdio); optional Streamable HTTP via MCP_TRANSPORT_TYPE=http, default port 3010.",
      pkgAuth:
        "No built-in authentication documented for stdio; HTTP defaults to loopback with browser Origin/Host DNS-rebinding checks, so restrict network access and use --repository scoping.",
      partnerAuth:
        "MCP_AUTH_MODE selects none (default), jwt or oauth; default none means HTTP exposure beyond loopback must configure jwt/oauth.",
      pkgRuntime:
        "Python via uvx or pip; requires MCP Python SDK 2.x (mcp>=2.3,<3), local Git repositories, and Git author/committer configuration for commits.",
      partnerRuntime:
        "Node.js >=24.0.0 or Bun >=1.4.4, plus system git >=2.24 on PATH (git >=2.36/2.38 for optional worktree/merge features).",
    },
  },
  {
    id: "mcp-browser-playwright-browsermcp",
    ecosystem: "npm",
    pkg: "@playwright/mcp",
    partnerPkg: "@browsermcp/mcp",
    sharedUseCase:
      "Browser automation for MCP clients: navigate pages, click/type, inspect page content and capture screenshots.",
    migrationCaveat:
      "Not a drop-in replacement: @playwright/mcp launches and manages Playwright browsers with many browser_* tools, while @browsermcp/mcp drives the user's signed-in Chrome/Edge/Brave through an extension, local loopback daemon and manual pairing with one browser tool. Tool surface, profile isolation and setup differ.",
    sourceUrls: [
      "https://playwright.dev/mcp/introduction",
      "https://playwright.dev/mcp/configuration/options",
      "https://github.com/BrowserMCP/mcp",
      "https://browsermcp.io/docs",
    ],
    kind: "mcp",
    mcp: {
      sharedOperations: [
        "navigate to a URL",
        "click and type in page elements",
        "inspect page content/snapshot",
        "capture screenshots",
      ],
      pkgTransport:
        "stdio by default via npx @playwright/mcp; optional HTTP transport via --port (for example http://localhost:8931/mcp).",
      partnerTransport:
        "MCP client connects over stdio via npx @browsermcp/mcp; the thin process starts a loopback daemon on 127.0.0.1 (ports 9010-9012) relaying to the extension over local WebSocket.",
      pkgAuth:
        "No cloud API key; browser sessions authenticate via profile/--user-data-dir, --storage-state or a CDP endpoint. --allowed-hosts/--allowed-origins are convenience defenses, not a security boundary.",
      partnerAuth:
        "No API key; local pairing requires a matching six-digit code and one-time Allow click per computer, with token-protected loopback daemon sockets and Host checks.",
      pkgRuntime:
        "Node.js >=20 and Playwright browser binaries (Chrome by default, or Firefox/WebKit/Edge); headed by default with optional --headless.",
      partnerRuntime:
        "Node.js >=20 for the published quick start (source build requires Node.js >=24); Chromium browser (Chrome/Edge/Brave) plus the Browser MCP extension with debugger access.",
    },
  },
  {
    id: "mcp-search-firecrawl-tavily",
    ecosystem: "npm",
    pkg: "firecrawl-mcp",
    partnerPkg: "tavily-mcp",
    sharedUseCase:
      "Web search, page content extraction/scraping, site mapping and crawling through a local MCP server backed by a vendor web API.",
    migrationCaveat:
      "Not a drop-in replacement: Firecrawl exposes firecrawl_search/scrape/map/crawl and Tavily exposes search/extract/map/crawl with different parameters, result formats, pricing and separate API keys. Both run locally over stdio but call their own vendor APIs (Firecrawl also supports self-hosted APIs).",
    sourceUrls: [
      "https://github.com/firecrawl/firecrawl-mcp-server",
      "https://github.com/tavily-ai/tavily-mcp",
    ],
    kind: "mcp",
    mcp: {
      sharedOperations: [
        "web search",
        "page content extraction/scraping",
        "site map",
        "site crawl",
      ],
      pkgTransport:
        "stdio by default via npx firecrawl-mcp; optional local Streamable HTTP with HTTP_STREAMABLE_SERVER=true; hosted HTTP endpoints are also documented.",
      partnerTransport:
        "Local stdio via npx tavily-mcp@latest; remote Streamable HTTP hosted endpoint https://mcp.tavily.com/mcp is also documented.",
      pkgAuth:
        "FIRECRAWL_API_KEY required for Firecrawl Cloud API over stdio; FIRECRAWL_OAUTH_TOKEN (Bearer) is supported over stdio and HTTP transports accept Authorization: Bearer; self-hosted APIs may require separate auth.",
      partnerAuth:
        "TAVILY_API_KEY environment variable required for local stdio; remote endpoint supports tavilyApiKey query parameter, Authorization: Bearer or OAuth.",
      pkgRuntime:
        "Node.js >=22.18.0 (firecrawl-mcp npm engines).",
      partnerRuntime:
        "Node.js >=20 (Tavily local MCP prerequisites).",
    },
  },
];

function buildDirectionalRecords(): readonly ReviewedCatalogRecord[] {
  const records: ReviewedCatalogRecord[] = [];
  for (const pair of REVIEWED_PAIRS) {
    const ecosystem = pair.ecosystem;
    const partnerEcosystem = pair.partnerEcosystem ?? pair.ecosystem;
    const base = {
      sharedUseCase: pair.sharedUseCase,
      migrationCaveat: pair.migrationCaveat,
      sourceUrls: pair.sourceUrls,
      verifiedOn: REVIEWED_CATALOG_VERIFIED_ON,
      kind: pair.kind,
    } as const;
    const forward: ReviewedCatalogRecord = {
      ...base,
      ecosystem,
      partnerEcosystem,
      pkg: pair.pkg,
      partnerPkg: pair.partnerPkg,
      ...(pair.mcp
        ? {
            mcp: {
              sharedOperations: pair.mcp.sharedOperations,
              transport: {
                pkg: pair.mcp.pkgTransport,
                partnerPkg: pair.mcp.partnerTransport,
              },
              auth: {
                pkg: pair.mcp.pkgAuth,
                partnerPkg: pair.mcp.partnerAuth,
              },
              runtime: {
                pkg: pair.mcp.pkgRuntime,
                partnerPkg: pair.mcp.partnerRuntime,
              },
            },
          }
        : {}),
    };
    const reverse: ReviewedCatalogRecord = {
      ...base,
      ecosystem: partnerEcosystem,
      partnerEcosystem: ecosystem,
      pkg: pair.partnerPkg,
      partnerPkg: pair.pkg,
      ...(pair.mcp
        ? {
            mcp: {
              sharedOperations: pair.mcp.sharedOperations,
              transport: {
                pkg: pair.mcp.partnerTransport,
                partnerPkg: pair.mcp.pkgTransport,
              },
              auth: {
                pkg: pair.mcp.partnerAuth,
                partnerPkg: pair.mcp.pkgAuth,
              },
              runtime: {
                pkg: pair.mcp.partnerRuntime,
                partnerPkg: pair.mcp.pkgRuntime,
              },
            },
          }
        : {}),
    };
    records.push(forward, reverse);
  }
  return records;
}

/**
 * Directional reviewed candidates. Each pair has both directions with identical
 * caveats and mirrored MCP transport/auth/runtime details.
 */
export const REVIEWED_CATALOG: readonly ReviewedCatalogRecord[] =
  buildDirectionalRecords();
