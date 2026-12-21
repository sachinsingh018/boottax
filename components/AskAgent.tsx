"use client";

import { useState } from "react";

const prompt = "Profile @modelcontextprotocol/server-filesystem";
const handle = "@boottax-npm-receipt";
const configured = process.env.NEXT_PUBLIC_ASI_ONE_URL?.trim();
const direct = configured && /^https:\/\/asi1\.ai\/ai\/[^\s/?#]+/.test(configured);

export function AskAgent() {
  const [status, setStatus] = useState("");
  return (
    <aside className="mt-4 border-t border-zinc-800 pt-3 text-sm text-zinc-300">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="flex items-center gap-2 text-base font-semibold text-white">
          <span>Ask BootTax in</span>
          <img
            src="/logos/asi-one.png"
            alt="ASI:One"
            className="h-4 w-auto object-contain"
          />
        </h2>
        <a href={direct ? configured : "https://asi1.ai/"} target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center font-semibold text-amber-400 hover:underline">
          {direct ? "Chat with BootTax" : "Open ASI:One"} ↗
        </a>
      </div>
      <p className="text-[13px] text-zinc-400">{direct ? "Message" : "Search for"} <code className="text-zinc-200">{handle}</code> and try this prompt.</p>
      <div className="mt-2 flex items-center gap-3 rounded border border-zinc-800 bg-zinc-900/60 px-3">
        <code className="min-w-0 flex-1 select-all py-2 text-[13px] [overflow-wrap:anywhere]">{prompt}</code>
        <button type="button" aria-label="Copy agent prompt" className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center text-[13px] font-bold text-amber-300" onClick={async () => {
          try { await navigator.clipboard.writeText(prompt); setStatus("Copied"); }
          catch { setStatus("Select the prompt to copy it manually."); }
        }}>Copy</button>
      </div>
      <span role="status" className="text-xs">{status}</span>
    </aside>
  );
}
