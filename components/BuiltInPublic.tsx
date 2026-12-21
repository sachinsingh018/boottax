"use client";

import Link from "next/link";
import { useId, useState } from "react";

interface BuiltInPublicProps {
  enableOptimizer?: boolean;
  enableRuntime?: boolean;
}

interface EvolutionChapter {
  id: string;
  number: string;
  title: string;
  originLabel: "Feedback" | "Engineering decision";
  origin: string;
  shipped: string;
  href: string;
  linkLabel: string;
}

const CHAPTERS: readonly EvolutionChapter[] = [
  {
    id: "measure",
    number: "01",
    title: "Measure",
    originLabel: "Feedback",
    origin:
      "Developers wanted clarity on what disk size includes, whether the entire dependency tree is measured and how reliable installation timings are.",
    shipped:
      "Transparent methodology, disk accounting breakdowns, dependency visibility and measurement limitations.",
    href: "/methodology",
    linkLabel: "Read methodology",
  },
  {
    id: "investigate",
    number: "02",
    title: "Investigate",
    originLabel: "Feedback",
    origin:
      "Developers questioned whether lifecycle hooks actually execute, what packages contact during installation, and whether they could audit an exact version before using it.",
    shipped:
      "Lifecycle hook visibility, network observations, exact-version pinning, pre-use verdicts and version comparisons.",
    href: "/methodology#hooks",
    linkLabel: "How hooks and traces work",
  },
  {
    id: "optimize",
    number: "03",
    title: "Optimize",
    originLabel: "Engineering decision",
    origin:
      "Identifying dependency bloat was only half the problem. We wanted to help developers actively reduce it.",
    shipped:
      "Lighter alternatives, capability-based recommendations, measured savings and experimental optional-dependency optimization.",
    href: "/compare/zod/vs/valibot",
    linkLabel: "Compare zod vs valibot",
  },
  {
    id: "beyond-installation",
    number: "04",
    title: "Beyond installation",
    originLabel: "Feedback",
    origin:
      "Developers pointed out that some packages appear lightweight during installation but download heavy binaries on first execution.",
    shipped:
      "Experimental Runtime Tax to investigate first-execution overhead. We independently extended this into MCP Context Tax, schema analysis and interactive tool selection.",
    href: "/methodology#runtime",
    linkLabel: "How Runtime Tax works",
  },
] as const;

function RedditMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
    >
      <circle cx="12" cy="12" r="10" className="fill-[#FF4500]/90" />
      <path
        d="M17.2 12.2a1.3 1.3 0 0 0-2.2-.9c-.9-.6-2.1-.9-3.4-1l.6-2.7 1.9.4a1 1 0 1 0 .2-.8l-2.4-.5a.4.4 0 0 0-.5.3l-.7 3.3c-1.3 0-2.6.4-3.5 1a1.3 1.3 0 1 0-1.4 2.1 2.4 2.4 0 0 0 0 .6c0 2.1 2.5 3.8 5.6 3.8s5.6-1.7 5.6-3.8c0-.2 0-.4-.1-.6.5-.3.8-.7.8-1.2ZM9.4 13a.9.9 0 1 1 1.8 0 .9.9 0 0 1-1.8 0Zm4.9 2.3c-.6.6-1.8.7-2.3.7s-1.7-.1-2.3-.7a.3.3 0 0 1 .4-.5c.4.4 1.3.5 1.9.5s1.5-.1 1.9-.5a.3.3 0 0 1 .4.5Zm-.1-1.4a.9.9 0 1 1 0-1.8.9.9 0 0 1 0 1.8Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

function DevToMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
    >
      <rect x="2" y="4" width="20" height="16" rx="2.5" className="fill-zinc-100" />
      <path
        d="M6.4 9H8c1.1 0 1.8.7 1.8 1.9v2.2c0 1.2-.7 1.9-1.8 1.9H6.4V9Zm1.1 1v4H8c.5 0 .8-.3.8-.9v-2.2c0-.6-.3-.9-.8-.9h-.5Zm3.5-1h2.5v1h-1.4v1.4h1.1v1h-1.1V14h1.4v1H11V9Zm3.4 0h1.1l.9 3.9.9-3.9h1.1l-1.4 6h-1.2l-1.4-6Z"
        className="fill-zinc-950"
      />
    </svg>
  );
}

function DiscordMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      fill="none"
    >
      <rect x="2" y="3" width="20" height="18" rx="4" fill="#5865F2" />
      <path
        d="M16.4 8.4a11 11 0 0 0-2.7-.8l-.3.7a10.2 10.2 0 0 0-2.8 0l-.3-.7a11 11 0 0 0-2.7.8C5.9 11 5.4 13.5 5.7 16a11.2 11.2 0 0 0 3.3 1.7l.7-1.1c-.4-.2-.8-.4-1.1-.6l.3-.2c2.1 1 4.1 1 6.2 0l.3.2c-.3.2-.7.4-1.1.6l.7 1.1A11.2 11.2 0 0 0 18.3 16c.3-2.9-.5-5.4-1.9-7.6ZM9.9 14.5c-.6 0-1.1-.6-1.1-1.3s.5-1.3 1.1-1.3 1.1.6 1.1 1.3-.5 1.3-1.1 1.3Zm4.2 0c-.6 0-1.1-.6-1.1-1.3s.5-1.3 1.1-1.3 1.1.6 1.1 1.3-.5 1.3-1.1 1.3Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

interface CommunityLink {
  label: string;
  href: string;
}

const REDDIT_COMMUNITIES: readonly CommunityLink[] = [
  { label: "r/mcp", href: "https://www.reddit.com/r/mcp/" },
  { label: "r/SideProject", href: "https://www.reddit.com/r/SideProject/" },
  { label: "r/webdev", href: "https://www.reddit.com/r/webdev/" },
  { label: "r/sideprojects", href: "https://www.reddit.com/r/sideprojects/" },
] as const;

const DISCORD_COMMUNITIES: readonly CommunityLink[] = [
  {
    label: "Model Context Protocol",
    href: "https://discord.com/servers/1312302100125843476",
  },
  {
    label: "Developers",
    href: "https://discord.com/servers/1369636126096097300",
  },
  {
    label: "UBITS.TECH",
    href: "https://discord.com/servers/ubitstech-1393015499243388948",
  },
  {
    label: "Hack2skill",
    href: "https://discord.com/servers/hack2skill-900275142217830402",
  },
] as const;

export function BuiltInPublic({
  enableOptimizer: _enableOptimizer,
  enableRuntime: _enableRuntime,
}: BuiltInPublicProps) {
  const headingId = useId();
  const baseId = useId();
  const [openId, setOpenId] = useState<string | null>(null);

  return (
    <section
      aria-labelledby={headingId}
      className="mt-4 border-t border-zinc-800 pt-3 text-sm text-zinc-300"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className="font-semibold text-white">
          Built in public
        </h2>
        <div
          aria-label="Feedback platforms"
          className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-zinc-300"
        >
          <span className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900/70 px-1.5 py-0.5">
            <RedditMark />
            <span>Reddit</span>
          </span>
          <span className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900/70 px-1.5 py-0.5">
            <DiscordMark />
            <span>Discord</span>
          </span>
          <a
            href="https://dev.to/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900/70 px-1.5 py-0.5 transition-colors hover:border-zinc-700 hover:text-white"
          >
            <DevToMark />
            <span>DEV.to</span>
          </a>
        </div>
      </div>

      <p className="mt-0.5 text-xs text-zinc-400">
        Shaped by developer feedback on Reddit, Discord and DEV.to.
      </p>

      <div className="mt-2.5 overflow-hidden rounded-md border border-zinc-800 bg-zinc-900/50">
        <ol className="divide-y divide-zinc-800/80">
          {CHAPTERS.map((chapter, index) => {
            const isOpen = openId === chapter.id;
            const isFirst = index === 0;
            const isLast = index === CHAPTERS.length - 1;
            const buttonId = `${baseId}-btn-${chapter.id}`;
            const panelId = `${baseId}-panel-${chapter.id}`;

            return (
              <li key={chapter.id} className="relative">
                <button
                  id={buttonId}
                  type="button"
                  aria-expanded={isOpen}
                  aria-controls={panelId}
                  onClick={() => setOpenId(isOpen ? null : chapter.id)}
                  className="group relative flex min-h-11 w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-zinc-900/90 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-amber-400 motion-reduce:transition-none"
                >
                  <span
                    aria-hidden="true"
                    className="relative flex w-3 shrink-0 items-center justify-center self-stretch"
                  >
                    {!isFirst && (
                      <span className="absolute top-0 bottom-1/2 w-px bg-zinc-700/80" />
                    )}
                    {(!isLast || isOpen) && (
                      <span className="absolute top-1/2 bottom-0 w-px bg-zinc-700/80" />
                    )}
                    <span className="relative z-10 h-2 w-2 rounded-full bg-amber-400/85 ring-2 ring-amber-400/20" />
                  </span>

                  <span className="font-mono text-[11px] font-semibold tabular-nums text-amber-400">
                    {chapter.number}
                  </span>
                  <span className="min-w-0 flex-1 text-xs font-medium text-zinc-100">
                    {chapter.title}
                  </span>

                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    fill="none"
                    className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform duration-150 motion-reduce:transition-none ${
                      isOpen ? "rotate-180 text-amber-300" : ""
                    }`}
                  >
                    <path
                      d="M4 6l4 4 4-4"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>

                {isOpen && (
                  <div
                    id={panelId}
                    role="region"
                    aria-labelledby={buttonId}
                    className="relative border-t border-zinc-800/70 bg-zinc-950/40 px-3 py-2.5 pl-8 text-xs leading-relaxed"
                  >
                    {!isLast && (
                      <span
                        aria-hidden="true"
                        className="absolute top-0 bottom-0 left-[17.5px] w-px bg-zinc-700/80"
                      />
                    )}
                    <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                      {chapter.originLabel}
                    </p>
                    <p className="mt-0.5 text-zinc-300">{chapter.origin}</p>
                    <p className="mt-2 font-mono text-[10px] uppercase tracking-wider text-amber-400/90">
                      What we shipped
                    </p>
                    <p className="mt-0.5 text-zinc-200">{chapter.shipped}</p>
                    <Link
                      href={chapter.href}
                      className="mt-2 inline-flex min-h-9 items-center font-mono text-[11px] text-amber-400 hover:underline"
                    >
                      {chapter.linkLabel} →
                    </Link>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        <div className="space-y-1.5 border-t border-zinc-800/80 bg-zinc-950/30 px-3 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
              <RedditMark />
              <span>Reddit:</span>
            </span>
            {REDDIT_COMMUNITIES.map((item) => (
              <a
                key={item.href}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-amber-400/90 hover:text-amber-300 hover:underline"
              >
                {item.label}
              </a>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
              <DiscordMark />
              <span>Discord:</span>
            </span>
            {DISCORD_COMMUNITIES.map((item) => (
              <a
                key={item.href}
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-amber-400/90 hover:text-amber-300 hover:underline"
              >
                {item.label}
              </a>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
