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
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            fill="none"
            className="h-4 w-4 shrink-0 text-amber-400"
          >
            <circle cx="8" cy="8" r="2.2" fill="currentColor" />
            <circle cx="3.5" cy="4.5" r="1.2" fill="currentColor" />
            <circle cx="12.5" cy="4.5" r="1.2" fill="currentColor" />
            <circle cx="3.5" cy="11.5" r="1.2" fill="currentColor" />
            <circle cx="12.5" cy="11.5" r="1.2" fill="currentColor" />
            <path
              d="m4.5 5.3 2.1 1.6m4.9-1.6-2.1 1.6m-4.9 3.8 2.1-1.6m4.9 1.6-2.1-1.6"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </svg>
          <span>Ask BootTax in ASI:One</span>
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
