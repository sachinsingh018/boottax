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
] as const;

export default function Methodology() {
  return (
    <main className="min-h-screen bg-zinc-950 px-5 py-8 text-zinc-100 sm:py-14">
      <article className="mx-auto max-w-2xl">
        <Link href="/" className="inline-flex min-h-11 items-center font-mono text-sm text-amber-400 hover:underline">← BootTax</Link>
        <p className="mt-7 font-mono text-xs uppercase tracking-widest text-amber-400">Measurement guide</p>
        <h1 className="mt-3 text-balance text-4xl font-semibold tracking-tight sm:text-5xl">How to read your receipt</h1>
        {topics.map(([number, title, ...paragraphs]) => (
          <section key={number} id={number === "03" ? "hooks" : undefined} className="mt-8 border-t border-zinc-800 pt-6">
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
        <Link href="/" className="mt-10 inline-flex min-h-11 items-center rounded bg-amber-400 px-5 font-semibold text-zinc-950">Profile a package →</Link>
      </article>
    </main>
  );
}
