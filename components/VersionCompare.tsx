"use client";

import { useState } from "react";
import Link from "next/link";
import { compareMeasuredVersions } from "@/lib/version-comparison";
import { formatBytes } from "@/lib/format";
import type { Receipt } from "@/lib/types";

export function VersionCompare({ receipt, group }: { group?: string; receipt: Receipt }) {
  const [version, setVersion] = useState("");
  const [result, setResult] = useState<Receipt | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const target = version.trim();
  const spec = receipt.pkg + (receipt.ecosystem === "npm" ? "@" : "==") + target;

  async function compare() {
    if (busy || !target) return;
    setMessage("");
    setResult(null);
    if (target === receipt.resolvedVersion) {
      setMessage("This is the version on your receipt. Enter a different release.");
      return;
    }
    setBusy(true);
    try {
      const query = new URLSearchParams({ ecosystem: receipt.ecosystem, pkg: receipt.pkg, version: target });
      const response = await fetch(`/compare/api/version?${query}`, { cache: "no-store" });
      let body: { found?: boolean; message?: string; error?: string; receipt?: Receipt } | null = null;
      try {
        body = (await response.json()) as { found?: boolean; message?: string; error?: string; receipt?: Receipt };
      } catch {
        setMessage("Comparison service returned an unexpected response.");
        return;
      }
      if (!response.ok) setMessage(body?.error || "Comparison unavailable.");
      else if (body?.found === false || !body?.receipt) {
        setMessage(body?.message || "No matching receipt in the 24-hour cache. Profile that release in another tab and retry.");
      } else setResult(body.receipt);
    } catch {
      setMessage("Cannot reach the receipt store. Try again shortly.");
    } finally {
      setBusy(false);
    }
  }

  const delta = result ? compareMeasuredVersions(receipt, result) : null;
  const signed = (n: number) => (n > 0 ? "+" : "") + n.toLocaleString("en-US");
  return (
    <details name={group} className="mt-3 rounded border border-zinc-400 bg-white/50 px-3 text-xs">
      <summary className="min-h-11 cursor-pointer py-3 font-bold">Compare another version</summary>
      <p className="break-words text-[11px] leading-relaxed text-zinc-700">
        Compare {receipt.pkg} {receipt.resolvedVersion} with a release measured in the last 24 hours. No new install.
      </p>
      <form className="my-3 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void compare(); }}>
        <input aria-label="Exact version" required maxLength={80} disabled={busy} value={version}
          onChange={e => { setVersion(e.target.value); setResult(null); setMessage(""); }}
          placeholder="Exact version" className="min-h-11 w-28 min-w-0 flex-1 rounded border border-zinc-400 bg-white px-2 text-base" />
        <button disabled={!target || busy} className="min-h-11 rounded bg-zinc-900 px-3 font-bold text-white disabled:opacity-50">
          {busy ? "Checking…" : "Compare"}
        </button>
      </form>
      {message && <p role="status" className="mb-3 break-words text-amber-950">{message} <code className="break-all">{spec}</code></p>}
      {result && delta && (
        <div role="status" className="mb-3 space-y-2 break-words">
          <p className="font-semibold">{receipt.resolvedVersion} → {result.resolvedVersion}</p>
          <p className="text-base font-bold">{formatBytes(receipt.diskBytes)} → {formatBytes(result.diskBytes)}</p>
          <p>{signed(delta.bytesDelta)} bytes · {signed(delta.dependencyDelta)} dependencies · {signed(delta.hookDelta)} hook declarations</p>
          {delta.addedHooks.map(h => <p key={h}>Added · {h}</p>)}
          {delta.removedHooks.map(h => <p key={h}>Removed · {h}</p>)}
          <p>Install {signed(delta.installMsDelta)} ms · Import {delta.importMsDelta === null ? "unknown" : signed(delta.importMsDelta) + " ms"}</p>
          <p className="text-[11px] text-zinc-600">One run per release. Network and VM conditions affect timing.</p>
          <Link href={"/r/" + result.id} className="inline-flex min-h-11 items-center font-bold underline">Open comparison receipt ↗</Link>
        </div>
      )}
    </details>
  );
}
