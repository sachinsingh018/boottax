"use client";

import { useState } from "react";
import { packageActions } from "@/lib/package-actions";

export function PackageActions({ item, group }: { group?: string; item: Parameters<typeof packageActions>[0] }) {
  const actions = packageActions(item);
  const [message, setMessage] = useState("");
  if (!actions) return null;
  return (
    <details name={group} className="my-3 min-w-0 rounded border border-stone-400 bg-white/50 px-3 font-mono text-xs text-stone-900"
      onToggle={event => { if (!event.currentTarget.open) setMessage(""); }}>
      <summary className="cursor-pointer py-3.5 font-bold [overflow-wrap:anywhere]">
        Review pinned command
      </summary>
      <p className="border-l-4 border-amber-500 bg-amber-50 p-2 font-sans text-xs"><strong>BootTax verdict: {actions.verdict}</strong> · A package footprint verdict, not a security assessment. Review the receipt and command before running it.</p>
      <p className="text-[11px] text-stone-600">Pinned to measured release {item.resolvedVersion}.</p>
      {actions.commands.map(([label, command]) => (
        <div key={label} className="mt-2 flex items-center gap-2 border-t border-dashed border-stone-300 pt-2">
          <code className="min-w-0 flex-1 select-all text-xs [overflow-wrap:anywhere]">{command}</code>
          <button type="button" aria-label={"Copy " + label + " for " + item.pkg}
            className="min-h-11 shrink-0 cursor-pointer rounded bg-stone-900 px-3 font-bold text-white hover:bg-stone-700"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(command);
                setMessage(label + " copied");
              } catch { setMessage("Select the text above to copy it manually."); }
            }}>Copy</button>
        </div>
      ))}
      <div role="status" className="text-[11px] font-bold">{message}</div>
      <div className="flex flex-wrap gap-x-4 text-[11px] underline underline-offset-4">
        <a href={actions.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center">{actions.registry} ↗</a>
        {actions.docs && <a href={actions.docs} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center">Import docs ↗</a>}
      </div>
    </details>
  );
}
