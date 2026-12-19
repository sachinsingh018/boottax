import Link from "next/link";
import { ProfileClient } from "@/components/ProfileClient";
import { formatBytes, formatDepCount, formatDuration } from "@/lib/format";
import { getRecentReceipts } from "@/lib/redis";
import type { Receipt } from "@/lib/types";

export const dynamic = "force-dynamic";

const RECENT_LIMIT = 8;

export default async function HomePage() {
  let recent: Receipt[] = [];
  try {
    recent = await getRecentReceipts(RECENT_LIMIT);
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
            {recent.map((item) => (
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
