import { NextRequest, NextResponse } from "next/server";
import {
  escapeXml,
  formatBytes,
  formatDuration,
  getVerdictBadgeColor,
} from "@/lib/format";
import { getLatestCachedReceipt } from "@/lib/redis";
import type { Receipt } from "@/lib/types";
import { validatePackageSpec } from "@/lib/validate";

export const runtime = "nodejs";

const BADGE_HEIGHT = 20;
const LEFT_LABEL = "BootTax";
const LEFT_FILL = "#18181B";
const FONT_FAMILY = "Verdana,DejaVu Sans,Geneva,sans-serif";
const FONT_SIZE = 11;
/** Approximate Verdana advance width per glyph at font-size 11. */
const CHAR_WIDTH = 6.5;
const SEGMENT_PADDING = 12;
/** 1px gap between left and right segments plus 1px outer margins. */
const SEGMENT_GAP = 2;

const CACHE_CONTROL =
  "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400";

interface BadgeContent {
  rightText: string;
  rightColor: string;
  ariaLabel: string;
}

function renderBadge({ rightText, rightColor, ariaLabel }: BadgeContent): string {
  const leftWidth = Math.round(
    LEFT_LABEL.length * CHAR_WIDTH + SEGMENT_PADDING * 2
  );
  const rightWidth = Math.round(
    rightText.length * CHAR_WIDTH + SEGMENT_PADDING * 2
  );
  const totalWidth = leftWidth + rightWidth + SEGMENT_GAP;

  const safeLabel = escapeXml(LEFT_LABEL);
  const safeRight = escapeXml(rightText);
  const safeAria = escapeXml(ariaLabel);
  const safeTitle = escapeXml(`${LEFT_LABEL}: ${rightText}`);

  const leftCenter = leftWidth / 2;
  const rightCenter = leftWidth + SEGMENT_GAP + rightWidth / 2;
  const baseline = 14;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="${BADGE_HEIGHT}" role="img" aria-label="${safeAria}">
<title>${safeTitle}</title>
<linearGradient id="s" x2="0" y2="100%">
<stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
<stop offset="1" stop-opacity=".1"/>
</linearGradient>
<clipPath id="r"><rect width="${totalWidth}" height="${BADGE_HEIGHT}" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)">
<rect width="${leftWidth}" height="${BADGE_HEIGHT}" fill="${LEFT_FILL}"/>
<rect x="${leftWidth + SEGMENT_GAP}" width="${rightWidth}" height="${BADGE_HEIGHT}" fill="${rightColor}"/>
<rect width="${totalWidth}" height="${BADGE_HEIGHT}" fill="url(#s)"/>
</g>
<g fill="#fff" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}">
<text x="${leftCenter}" y="${baseline}" fill="#fff">${safeLabel}</text>
<text x="${rightCenter}" y="${baseline}" fill="#fff">${safeRight}</text>
</g>
</svg>`;
}

function badgeResponse(
  content: BadgeContent,
  init: { status?: number; cacheControl?: string } = {}
): NextResponse {
  return new NextResponse(renderBadge(content), {
    status: init.status ?? 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": init.cacheControl ?? CACHE_CONTROL,
    },
  });
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ ecosystem: string; pkg: string[] }> }
): Promise<NextResponse> {
  const { ecosystem, pkg: pkgSegments } = await params;

  let rawPkg = "";
  try {
    // Next.js may hand back already-decoded segments; decoding an unescaped
    // segment is idempotent, so both `/@scope/pkg` and `/%40scope%2Fpkg` resolve.
    rawPkg = (pkgSegments ?? []).map((s) => decodeURIComponent(s)).join("/");
  } catch {
    // Malformed percent-escapes leave rawPkg empty -> invalid-spec badge below.
  }

  const validated = validatePackageSpec(rawPkg, ecosystem);

  if (!validated.ok) {
    return badgeResponse({
      rightText: "invalid package",
      rightColor: "#991B1B",
      ariaLabel: "BootTax: invalid package",
    });
  }

  // Zero-compute surface: README crawlers read Redis only, never a Luxor VM.
  let receipt: Receipt | null = null;
  let storeUnavailable = false;
  try {
    receipt = await getLatestCachedReceipt(validated.ecosystem, validated.pkg);
  } catch {
    // Never log the upstream error object: SDK exceptions can embed credentials.
    storeUnavailable = true;
  }

  if (storeUnavailable) {
    // Distinct from a genuine cache miss: uncached-but-healthy badges stay
    // cacheable 200s, while an outage must not be cached as "click to profile".
    return badgeResponse(
      {
        rightText: "temporarily unavailable",
        rightColor: "#B45309",
        ariaLabel: "BootTax: receipt store temporarily unavailable",
      },
      { status: 503, cacheControl: "no-store" }
    );
  }

  if (!receipt) {
    return badgeResponse({
      rightText: "click to profile",
      rightColor: "#52525B",
      ariaLabel: `BootTax: ${validated.pkg} has not been profiled yet`,
    });
  }

  if (receipt.status === "TIMED_OUT_HEAVY") {
    const text = `HEAVY >10s · ${formatBytes(receipt.diskBytes)}+`;
    return badgeResponse({
      rightText: text,
      rightColor: "#DC2626",
      ariaLabel: `BootTax: ${receipt.pkg} timed out during cold install at ${formatBytes(receipt.diskBytes)} on disk`,
    });
  }

  const text = `${formatBytes(receipt.diskBytes)} · ${receipt.depCount} deps · ${formatDuration(receipt.installMs)}`;
  return badgeResponse({
    rightText: text,
    rightColor: getVerdictBadgeColor(receipt.verdict),
    ariaLabel: `BootTax: ${receipt.pkg} weighs ${formatBytes(receipt.diskBytes)} with ${receipt.depCount} dependencies and a ${formatDuration(receipt.installMs)} cold install`,
  });
}
