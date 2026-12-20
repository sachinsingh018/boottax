import Link from "next/link";

export const metadata = { title: "How BootTax measures an install" };

const topics = [
  ["01", "What counts toward disk size?",
    "npm · We run du -sb on the whole node_modules directory. That includes the requested package, nested and scoped dependencies, hidden entries and files left there by install scripts. It measures apparent bytes, so filesystem allocation can differ.",
    "PyPI · We add the sizes of non-symlink files in the virtual environment’s purelib site-packages directory. This can include environment tooling. The interpreter and files elsewhere in the environment are excluded.",
    "Neither total includes the VM image, download cache or files written outside those directories. KB and MB use powers of 1,024. The top five entries are a breakdown, not an additional charge."],
  ["02", "What happens in the clean room?",
    "On a cache miss, BootTax starts an isolated Luxor Linux microVM. npm gets a fresh cache. Python uses a new virtual environment with uv or pip and caching disabled. We close the session after the probe. The package never needs to run on your device.",
    "Install time covers one package-manager run, including downloads and any scripts that run. VM boot and the separate import check are excluded. Registry load, network speed and VM scheduling vary. A small timing lead from one run is weak evidence."],
  ["03", "What does a hook mean?",
    "npm install runs without --ignore-scripts. Scripts allowed by the npm version and its configuration can execute inside the VM. BootTax also reads preinstall, install and postinstall declarations from installed manifests. A declaration alone cannot confirm execution.",
    "We display at most 25 declarations and truncate commands to 160 characters. Python build indicators come from installer logs and do not represent npm hooks."],
  ["04", "What does the network trace show?",
    "When enabled, a Node observer records completed TCP connections in npm lifecycle processes, grouped by package name and hook. It shows up to 20 distinct destinations across those groups. It does not read request paths, headers, payloads or downloaded files.",
    "The observer can miss native tools, subprocesses, non-TCP traffic and scripts that disable instrumentation. The package runs inside the same VM, so it can interfere with observation. Optional VM-level DNS queries and connection attempts are listed separately and can include registry traffic. They do not identify the calling hook."],
  ["05", "How fresh is this receipt?",
    "A receipt ID refers to a saved run. Package lookups can reuse a 24-hour cache. Pin the exact top-level version for a fairer comparison. Transitive versions can still change without a lockfile.",
    "If an install hits its time limit, a partial receipt may show registry metadata. Treat that as an estimate. The footprint rating describes size and dependency count. It cannot certify a package as safe."],
  ["06", "Disk breakdown and secondary metrics",
    "The primary installed-size number is unchanged: apparent bytes from du -sb on node_modules for npm, or the non-symlink purelib site-packages walk for Python. Allocated bytes are reported separately where supported: GNU du -s -B1 for npm, or st_blocks in 512-byte units for Python with hardlinked files counted once.",
    "The fresh npm cache directory is measured separately for that single run. It is never added into the installed total and is not permanent local consumption. Python runs use cache-disabled installation, so they do not measure a persistent Python cache saving.",
    "Unavailable secondary metrics stay null and old receipts never receive fabricated block totals. Apparent and allocated bytes are not mixed in savings or ranking claims. These are single-run observations: without a sampler we do not claim precise peak or temporary disk use, and timing varies between runs."],
  ["07", "Capabilities, matches and optimizer evidence",
    "Capability matches consider only reviewed package relationships and affirmative per-feature evidence for the versions shown. Conditional matches are listed separately with their condition; missing or unknown evidence never earns a match. Original packages remain a valid choice, and native options require no additional package.",
    "Measurement only runs after an explicit confirmation. The optimizer separates proposed, measured, both-imports-passed, selected-behavior-tested and application-tested levels; V7 records only the first three, and a passing module import is not a CLI, MCP, runtime or security guarantee. Optimized starter archives are limited to reviewed same-package versions with a verified reduction and no detected platform/native risk. Experimental dedupe is disabled in V7."],
  ["08", "Runtime Tax and MCP Context Tax (experimental)",
    "Runtime Tax is separate from the install receipt. It runs only after an explicit button click and only for reviewed, credential-free stdio MCP packages, using a separate disposable VM. The exact measured version is installed, a post-install filesystem baseline is recorded, the documented package bin is launched with fixed server-chosen arguments, MCP initialize and notifications/initialized are exchanged, bounded tools/list pagination runs, and the process group is terminated before a post-startup snapshot. MCP tools/call is never invoked, no credentials or host files are provided, and filesystem servers receive only one new empty sandbox-owned directory.",
    "Filesystem observations cover the project tree (including node_modules), an isolated HOME with cache/config/tmp subdirectories and the sandbox workspace. Instrumentation logs, the runtime client script, the guest probe script and the fresh npm install cache live outside measured roots and are excluded. Apparent bytes sum regular-file and symlink sizes with hardlinked inodes counted once and directory metadata excluded; allocated bytes use stat blocks × 512 when available and stay null otherwise. Deltas are signed so removed files show decreases. The fresh npm cache is not counted as retained runtime growth.",
    "Network coverage depends on what the guest provides. When strace is present and passes a functional trace check inside the guest, socket/connect/sendto syscalls around the MCP server group can report outbound destinations, connection attempts and successful TCP connects, plus DNS attempts to port 53. Nonblocking TCP connects and unknown socket types leave successful TCP counts null rather than guessed. DNS query names are not captured, and network transfer bytes are not directly measurable from syscall summaries so they remain null and are never inferred from disk growth. When strace is absent or unusable (for example ptrace denied), these fields are null and coverage is shown as unavailable rather than zero.",
    "Tool definitions are serialized as compact JSON (JSON.stringify, no whitespace) of each exact tools/list tool object in UTF-8; schema bytes are the sum of per-tool serialized byte lengths. Token counts are ESTIMATED as ceil(UTF-8 bytes / 4), a transparent heuristic labelled ESTIMATED, not exact billed tokens across models or MCP clients. Actual model context consumption can differ because tokenizers vary (especially for non-ASCII and JSON punctuation), clients rewrite MCP tool definitions into provider-specific function formats with wrapper fields, clients may defer/filter/search tools instead of loading every definition, and system prompts or per-request framing are not part of the schema bytes. Tool selection updates locally and only simulates potential client context savings; it is not a proxy, does not invoke tools and does not imply install disk savings. Discovery may be partial or truncated by bounded limits; missing or malformed schemas, non-string cursors and incomplete snapshots are reported as partial/unavailable, never as complete zero inventories. The client negotiates handshake-based MCP revisions 2024-11-05 through 2025-11-25; the 2026-07-28 per-request-metadata revision is not probed, and a server rejection listing only unsupported revisions is recorded separately. Whether a browser MCP server's startup launches a browser or fetches assets is reflected only in measured disk/network deltas; no browser tool is invoked, and browser binaries/assets may be downloaded when a browser launches. Startup measurements do not prove package safety."],
] as const;

export default function Methodology() {
  return (
    <main className="min-h-screen bg-zinc-950 px-5 py-8 text-zinc-100 sm:py-14">
      <article className="mx-auto max-w-2xl">
        <Link href="/" className="inline-flex min-h-11 items-center font-mono text-sm text-amber-400 hover:underline">← BootTax</Link>
        <p className="mt-7 font-mono text-xs uppercase tracking-widest text-amber-400">Measurement guide</p>
        <h1 className="mt-3 text-balance text-4xl font-semibold tracking-tight sm:text-5xl">How to read your receipt</h1>
        {topics.map(([number, title, ...paragraphs]) => (
          <section key={number} id={number === "03" ? "hooks" : number === "06" ? "disk" : number === "08" ? "runtime" : undefined} className="mt-8 border-t border-zinc-800 pt-6">
            <h2 className="text-xl font-semibold"><span className="mr-3 font-mono text-sm text-amber-400">{number}</span>{title}</h2>
            {paragraphs.map(text => <p key={text} className="mt-3 leading-relaxed text-zinc-300">{text}</p>)}
            {number === "03" && (
              <aside className="mt-5 rounded bg-[#FAF8F2] p-5 font-mono text-sm text-zinc-900">
                <p className="text-xs font-bold uppercase tracking-wide text-amber-900">Illustrative example · no live run</p>
                <p className="mt-3 border-y border-dashed border-zinc-400 py-3 font-bold">demo-assets · postinstall</p>
                <code className="mt-3 block break-all">node download-assets.js</code>
                <p className="mt-3 text-xs leading-relaxed">This package asks npm to run a file after installation. The name suggests a download. Only a network observation could show a connection, and even that wouldn’t prove what was downloaded.</p>
              </aside>
            )}
          </section>
        ))}
        <Link href="/#profiler" className="mt-10 inline-flex min-h-11 items-center rounded bg-amber-400 px-5 font-semibold text-zinc-950">Profile a package →</Link>
      </article>
    </main>
  );
}
