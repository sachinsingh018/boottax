import Link from "next/link";
import { ProfileClient } from "@/components/ProfileClient";
import { formatBytes, formatDepCount, formatDuration } from "@/lib/format";
import { getRecentReceipts } from "@/lib/redis";
import type { Receipt } from "@/lib/types";

export const dynamic = "force-dynamic";

const FETCH_LIMIT = 40;
const RECENT_LIMIT = 8;
const LEADERBOARD_LIMIT = 5;

const COMPARE_LINKS = [
  { href: "/compare/zod/vs/valibot", label: "zod vs valibot" },
  {
    href: "/compare/%40modelcontextprotocol%2Fserver-filesystem/vs/%40playwright%2Fmcp",
    label: "@modelcontextprotocol/server-filesystem vs @playwright/mcp",
  },
] as const;

function dedupeByPkg(receipts: Receipt[]): Receipt[] {
  // Receipts arrive newest-first; keep the most recent receipt per package.
  const byPkg = new Map<string, Receipt>();
  for (const receipt of receipts) {
    if (!byPkg.has(receipt.pkg)) byPkg.set(receipt.pkg, receipt);
  }
  return Array.from(byPkg.values());
}

function LeaderboardColumn({
  title,
  items,
  emptyText,
}: {
  title: string;
  items: Receipt[];
  emptyText: string;
}) {
  return (
    <div className="rounded border border-zinc-800 bg-zinc-900/60 p-3">
      <h3 className="mb-2 font-mono text-xs uppercase tracking-widest text-amber-400">
        {title}
      </h3>
      {items.length === 0 ? (
        <p className="font-mono text-xs text-zinc-500">{emptyText}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {items.map((item, index) => (
            <li key={item.id} className="min-w-0">
              <Link
                href={`/r/${item.id}`}
                title={`${item.pkg}@${item.resolvedVersion} — ${formatBytes(item.diskBytes)} · ${formatDepCount(item.depCount, item.status)} · ${formatDuration(item.installMs)}`}
                className="flex items-center justify-between gap-2 rounded px-1.5 py-1 font-mono text-xs transition hover:bg-zinc-800/70"
              >
                <span className="min-w-0 truncate text-zinc-200">
                  <span className="mr-1.5 text-zinc-600">{index + 1}.</span>
                  {item.pkg}
                  {item.status === "TIMED_OUT_HEAVY" && (
                    <span className="ml-1.5 rounded border border-red-800 px-1 text-[10px] uppercase text-red-300">
                      heavy
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-zinc-400">
                  {formatBytes(item.diskBytes)}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export default async function HomePage() {
  let recent: Receipt[] = [];
  try {
    recent = await getRecentReceipts(FETCH_LIMIT);
  } catch {
    // Allow home page to render cleanly before Upstash credentials are configured locally
  }

  const uniqueReceipts = dedupeByPkg(recent);
  const heaviest = [...uniqueReceipts]
    .sort((a, b) => b.diskBytes - a.diskBytes)
    .slice(0, LEADERBOARD_LIMIT);
  const leanest = uniqueReceipts
    .filter((item) => item.status === "MEASURED" && item.diskBytes > 0)
    .sort((a, b) => a.diskBytes - b.diskBytes)
    .slice(0, LEADERBOARD_LIMIT);
  const recentFeed = recent.slice(0, RECENT_LIMIT);
  const rawSample =
    uniqueReceipts.find((r) => r.pkg === "@modelcontextprotocol/server-filesystem") ??
    uniqueReceipts[0] ??
    null;
  const sampleReceipt = rawSample ? { ...rawSample, cached: true } : null;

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

      <ProfileClient
        initialReceipt={sampleReceipt}
        enablePypi={process.env.ENABLE_PYPI_V2 === "true"}
      />

      {uniqueReceipts.length > 0 && (
        <section
          aria-labelledby="leaderboard-heading"
          className="mx-auto flex w-full max-w-2xl flex-col gap-3 border-t border-zinc-800 pt-8"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2
              id="leaderboard-heading"
              className="font-mono text-xs uppercase tracking-widest text-zinc-500"
            >
              Clean-Room Leaderboard
            </h2>
            <span className="font-mono text-[10px] uppercase tracking-widest text-zinc-600">
              Latest receipt per package
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <LeaderboardColumn
              title="Heaviest Measured"
              items={heaviest}
              emptyText="No receipts yet."
            />
            <LeaderboardColumn
              title="Leanest Measured"
              items={leanest}
              emptyText="No measured receipts yet."
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-xs">
            <span className="text-[10px] uppercase tracking-widest text-zinc-500">
              Compare:
            </span>
            {COMPARE_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="rounded border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-zinc-300 transition hover:border-amber-400/70 hover:text-amber-300"
              >
                {link.label} →
              </Link>
            ))}
          </div>
        </section>
      )}

      {recentFeed.length > 0 && (
        <section
          aria-labelledby="recent-receipts-heading"
          className="mx-auto w-full max-w-2xl border-t border-zinc-800 pt-8"
        >
          <h2
            id="recent-receipts-heading"
            className="mb-4 font-mono text-xs uppercase tracking-widest text-zinc-500"
          >
            Recent Clean-Room Receipts
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {recentFeed.map((item) => (
              <li key={item.id} className="min-w-0">
                <Link
                  href={`/r/${item.id}`}
                  title={`${item.pkg}@${item.resolvedVersion} — ${formatBytes(item.diskBytes)} · ${formatDepCount(item.depCount, item.status)} · ${formatDuration(item.installMs)}`}
                  className="flex items-center justify-between gap-2 rounded border border-zinc-800 bg-zinc-900/60 px-3 py-2 font-mono text-xs transition hover:border-amber-400/60"
                >
                  <span className="min-w-0 truncate text-zinc-200">
                    {item.pkg}
                    {item.status === "TIMED_OUT_HEAVY" && (
                      <span className="ml-2 rounded border border-red-800 px-1 text-[10px] uppercase text-red-300">
                        heavy
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-zinc-400">
                    {formatBytes(item.diskBytes)} ·{" "}
                    {formatDuration(item.installMs)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer className="mx-auto w-full max-w-2xl border-t border-zinc-900 pt-6 text-center font-mono text-xs text-zinc-600">
        Every run prints a permanent receipt permalink, a 1200×630 Open Graph
        card, and an embeddable README badge.
      </footer>
    </main>
  );
}
