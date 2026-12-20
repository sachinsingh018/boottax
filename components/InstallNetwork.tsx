import Link from "next/link";
import type { Receipt } from "@/lib/types";

export function InstallNetwork({ receipt }: { receipt: Receipt }) {
  const trace = receipt.hookNetwork;
  const hooks = trace?.hooks ?? [];
  const egressHosts = Array.isArray(receipt.egressHosts) ? receipt.egressHosts : [];
  const targets = new Set(hooks.flatMap(item => item.endpoints));
  const connected = hooks.filter(item => item.endpoints.length);
  const count = new Set(connected.map(item => item.pkg)).size;
  return (
    <section aria-label="Install network activity" className="mt-4 border-t border-dashed border-zinc-400 pt-3 text-[11px] leading-relaxed text-zinc-700">
      <h3 className="font-bold uppercase tracking-widest text-zinc-900">Install network activity</h3>
      {trace ? (
        <>
          <p className="mt-1 font-bold text-zinc-900">
            {count ? `${count} package${count === 1 ? "" : "s"} · ${targets.size} TCP destination${targets.size === 1 ? "" : "s"} observed`
              : hooks.length ? "No TCP connections observed in these Node hooks."
              : "No matching Node hook process observed."}
          </p>
          {hooks.length > 0 && (
            <ul className="my-2 space-y-2">
              {hooks.map(item => (
                <li key={item.pkg + ":" + item.hook} className="break-all rounded border border-zinc-300 bg-white/50 p-2">
                  <strong>{item.pkg}</strong> · {item.hook}
                  <div>{item.endpoints.join(", ") || "No TCP destination recorded"}</div>
                </li>
              ))}
            </ul>
          )}
          <p>Node lifecycle processes only. Native programs may be missed. Connections do not prove a download.</p>
        </>
      ) : receipt.ecosystem === "npm" && <p className="mt-1">Hook-level connections weren’t recorded for this run.</p>}
      {egressHosts.length > 0 ? (
        <div className="mt-2">
          <p>Install-wide DNS queries or connection attempts, including possible registry traffic</p>
          <ul className="mt-2 flex flex-wrap gap-1">
            {egressHosts.map(host => <li key={host} className="break-all border border-amber-500/70 bg-amber-50 px-2 py-0.5 text-amber-900">{host}</li>)}
          </ul>
        </div>
      ) : !trace && <p>No install-wide trace data available. Network activity is unknown.</p>}
      <Link href="/methodology#hooks" className="mt-1 inline-flex min-h-11 items-center font-bold underline underline-offset-4">See a hook example and tracing limits ↗</Link>
    </section>
  );
}
