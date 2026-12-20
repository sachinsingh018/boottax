// app/api/og/[id]/route.ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { NextRequest } from "next/server";
import {
  createElement,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  formatBytes,
  formatDepCount,
  formatDuration,
  getVerdictBadgeColor,
  getVerdictLabel,
  truncateText,
} from "@/lib/format";
import { getReceiptById } from "@/lib/redis";
import type { Receipt } from "@/lib/types";
import { isValidReceiptId } from "@/lib/validate";

export const runtime = "nodejs";

const FONT_FAMILY = "JetBrains Mono";
const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;

/** Receipts are permanent, so a rendered card never changes and may be frozen forever. */
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
/**
 * A missing receipt can still appear (typo link, Redis replica lag right after a
 * profile), so the brand fallback must never be cached immutably.
 */
const FALLBACK_CACHE_CONTROL = "public, max-age=300";

type CardOptions = NonNullable<ConstructorParameters<typeof ImageResponse>[1]>;
type CardFonts = NonNullable<CardOptions["fonts"]>;

type BoxProps = CSSProperties & { key?: string };

let fontPromise: Promise<Buffer> | null = null;

function loadJetBrainsMono(): Promise<Buffer> {
  const cached = fontPromise;
  if (cached) return cached;

  // Literal path guarantees Vercel NFT bundles the TTF alongside outputFileTracingIncludes.
  const pending = readFile(
    join(process.cwd(), "public/fonts/JetBrainsMono-Regular.ttf")
  );
  fontPromise = pending;
  // A transient read failure must not poison the module-scoped cache for every later request.
  pending.catch(() => {
    if (fontPromise === pending) fontPromise = null;
  });
  return pending;
}

/** Satori requires `display: "flex"` on every container holding more than one child. */
function box(props: BoxProps, ...children: ReactNode[]): ReactElement {
  const { key, ...rest } = props;
  const style: CSSProperties = { display: "flex", ...rest };
  return createElement("div", { key, style }, ...children);
}

function statusNote(
  receipt: Receipt,
  hookCount: number
): { text: string; color: string } {
  if (receipt.status === "TIMED_OUT_HEAVY") {
    return { text: "TIMED OUT (>10s) · REGISTRY BASELINE", color: "#DC2626" };
  }
  if (receipt.status === "FAILED") {
    return { text: "MEASUREMENT FAILED · NO CLEAN-ROOM DATA", color: "#DC2626" };
  }
  if (receipt.hasInstallScripts) {
    return {
      text: `! ${Math.max(1, hookCount)} INSTALL HOOKS`,
      color: "#DC2626",
    };
  }
  return {
    text: `0 INSTALL HOOKS · ${receipt.ecosystem.toUpperCase()}`,
    color: "#15803D",
  };
}

function emptyDepsText(status: Receipt["status"]): string {
  if (status === "TIMED_OUT_HEAVY") {
    return "No transitive breakdown available for this registry-baseline receipt.";
  }
  if (status === "FAILED") {
    return "No dependency breakdown was recorded for this failed run.";
  }
  return "No dependencies on disk — this package installs standalone.";
}

function footerText(status: Receipt["status"]): string {
  if (status === "TIMED_OUT_HEAVY") {
    return "REGISTRY BASELINE · CLEAN-ROOM INSTALL TIMED OUT";
  }
  if (status === "FAILED") {
    return "MEASUREMENT FAILED · RE-PROFILE FOR A FRESH RECEIPT";
  }
  return "MEASURED IN ISOLATED LUXOR MICROVM";
}

function metric(label: string, value: string): ReactElement {
  return box(
    { flexDirection: "column", flex: 1 },
    box({ fontSize: 16, color: "#52525B" }, label),
    box({ fontSize: 52, marginTop: "4px" }, value)
  );
}

/**
 * Brand card for unknown ids. It states plainly that no receipt exists instead of
 * implying measurements, and never reuses a receipt layout with invented numbers.
 */
function renderFallbackCard(): ReactElement {
  return box(
    {
      width: "100%",
      height: "100%",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "#18181B",
      color: "#FAF8F2",
      fontFamily: FONT_FAMILY,
      padding: "48px",
    },
    box({ fontSize: 58, letterSpacing: "0.06em" }, "BOOTTAX"),
    box(
      { fontSize: 24, color: "#A1A1AA", marginTop: "16px" },
      "Clean-Room Package Cold-Install Receipts"
    ),
    box(
      { fontSize: 20, color: "#A1A1AA", marginTop: "28px" },
      "No receipt found for this link — profile any npm package to mint one."
    )
  );
}

function renderReceiptCard(receipt: Receipt, id: string): ReactElement {
  const verdictColor = getVerdictBadgeColor(receipt.verdict);
  const verdictLabel = getVerdictLabel(receipt.verdict);
  const displayPkg = truncateText(
    `${receipt.pkg}@${receipt.resolvedVersion}`,
    42
  );
  const topThree = Array.isArray(receipt.topHeavyDeps)
    ? receipt.topHeavyDeps.slice(0, 3)
    : [];
  const hookCount = Array.isArray(receipt.installHooks)
    ? receipt.installHooks.length
    : 0;
  const createdAt = typeof receipt.createdAt === "string" ? receipt.createdAt : "";
  const createdDate = createdAt.slice(0, 10) || "—";
  const receiptLabel = (
    typeof receipt.id === "string" && receipt.id.length > 0 ? receipt.id : id
  ).toUpperCase();
  const note = statusNote(receipt, hookCount);

  return box(
    {
      width: "100%",
      height: "100%",
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "#18181B",
      padding: "32px 44px",
      fontFamily: FONT_FAMILY,
    },
    box(
      {
        width: "100%",
        height: "100%",
        flexDirection: "column",
        justifyContent: "space-between",
        backgroundColor: "#FAF8F2",
        color: "#18181B",
        border: "3px solid #27272A",
        borderRadius: "10px",
        padding: "34px 42px",
      },
      // Header: package identity on the left, verdict stamp on the right.
      box(
        {
          justifyContent: "space-between",
          alignItems: "center",
          borderBottom: "2px dashed #A1A1AA",
          paddingBottom: "18px",
        },
        box(
          { flexDirection: "column" },
          box(
            { fontSize: 18, color: "#52525B", letterSpacing: "0.08em" },
            `BOOTTAX // CLEAN-ROOM RECEIPT #${receiptLabel}`
          ),
          box({ fontSize: 34, marginTop: "6px" }, displayPkg)
        ),
        box(
          { flexDirection: "column", alignItems: "flex-end" },
          box(
            {
              padding: "8px 16px",
              border: `3px solid ${verdictColor}`,
              color: verdictColor,
              fontSize: 20,
              borderRadius: "4px",
            },
            verdictLabel
          ),
          box({ marginTop: "8px", fontSize: 14, color: note.color }, note.text)
        )
      ),
      // Three shock metrics.
      box(
        {
          justifyContent: "space-between",
          gap: "24px",
          padding: "20px 0",
          borderBottom: "2px dashed #A1A1AA",
        },
        metric("DISK WEIGHT", formatBytes(receipt.diskBytes)),
        metric("DEPENDENCY TREE", formatDepCount(receipt.depCount, receipt.status)),
        metric("COLD INSTALL", formatDuration(receipt.installMs))
      ),
      // Heaviest packages preview.
      box(
        { flexDirection: "column", gap: "8px", paddingTop: "12px" },
        box({ fontSize: 15, color: "#52525B" }, "HEAVIEST PACKAGES ON DISK"),
        ...(topThree.length > 0
          ? topThree.map((dep) =>
              box(
                { key: dep.name, justifyContent: "space-between", fontSize: 20 },
                box({}, truncateText(dep.name, 48)),
                box(
                  { color: "#3F3F46" },
                  `${formatBytes(dep.bytes)} (${
                    Number.isFinite(dep.sharePct) ? dep.sharePct.toFixed(1) : "0.0"
                  }%)`
                )
              )
            )
          : [
              box(
                { fontSize: 18, color: "#52525B" },
                emptyDepsText(receipt.status)
              ),
            ])
      ),
      // Receipt footer.
      box(
        {
          justifyContent: "space-between",
          fontSize: 15,
          color: "#71717A",
          borderTop: "2px dashed #D4D4D8",
          paddingTop: "12px",
        },
        box({}, footerText(receipt.status)),
        box({}, `${createdDate} · BOOTTAX`)
      )
    )
  );
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await params;
  const fontData = await loadJetBrainsMono();
  // Single bundled weight: Satori falls back to a generic font if another weight is requested.
  const fonts: CardFonts = [
    { name: FONT_FAMILY, data: fontData, style: "normal", weight: 400 },
  ];

  // Allowlist before touching Redis: junk ids never reach the network.
  let receipt: Receipt | null = null;
  if (isValidReceiptId(id)) {
    try {
      receipt = await getReceiptById(id);
    } catch {
      return new Response("Receipt store unavailable.", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }
  }

  if (!receipt) {
    return new ImageResponse(renderFallbackCard(), {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      fonts,
      headers: { "Cache-Control": FALLBACK_CACHE_CONTROL },
    });
  }

  return new ImageResponse(renderReceiptCard(receipt, id), {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    fonts,
    headers: { "Cache-Control": IMMUTABLE_CACHE_CONTROL },
  });
}
