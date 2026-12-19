# BootTax Engineering Rules (for `omp` & Subagents)

- **`lib/luxor.ts` disposal:** Always terminate Luxor sessions with explicit `try { ... } finally { await session.close(); }`. Never use `await using` and never call `session.release()`.
- **`lib/probes.ts` scoped disk calc:** When running `du -sb` for top-5 heaviest dependencies, always expand scoped npm packages (`node_modules/@*/*`) plus unscoped `node_modules/*` excluding `@*` and `.*`. Never collapse `@org/pkg` into `@org`.
- **Next.js 16.5 & Tailwind v4:** Type dynamic route/page `params` as `Promise<{ ... }>` and `await params`. Do not export non-HTTP helper functions from `route.ts`. Wire Tailwind v4 via `@tailwindcss/turbopack` in `next.config.ts` with no `postcss.config.mjs` and no `as: "*.css"`.
- **Upstash Redis:** Use `zrange(..., { rev: true })`, never `zrevrange`. Keep `analytics: false` and `enableTelemetry: false` on `@upstash/ratelimit`.
- **OG images (`next/og`):** Load local `.ttf` font (`public/fonts/JetBrainsMono-Regular.ttf`) via `join(process.cwd(), "public/fonts/JetBrainsMono-Regular.ttf")` with `outputFileTracingIncludes` for `./public/fonts/**`. Never use `.woff2`.
- **Windows 11 local dev:** Never invoke the `luxor` CLI. Drive Luxor strictly through `@luxorai/sandbox` on Node `>=22.12.0`.
- **Product & security guardrails:** 100% free, zero login wall, zero payment UI, strict regex package-spec allowlists before Redis/VM calls, and never store or echo secrets outside `.env.local`.
- **Real Users Counter hook:** Keep `<MerryShipmasCounter />` mounted cleanly in `app/layout.tsx` (env-driven via `NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC`).
- **Verification before done:** `npm run typecheck`, `npm test`, and `npm run build` must all pass with zero errors.
