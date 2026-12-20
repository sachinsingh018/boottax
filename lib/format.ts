// lib/format.ts
import type { Receipt, ReceiptStatus, VerdictTier } from "./types";

const KB = 1024;
const MB = 1024 * 1024;
const GB = 1024 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < KB) return `${Math.round(bytes)} B`;
  if (bytes < MB) {
    const val = bytes / KB;
    return val >= 100 ? `${Math.round(val)} KB` : `${val.toFixed(1)} KB`;
  }
  if (bytes < GB) {
    const val = bytes / MB;
    return val >= 100 ? `${Math.round(val)} MB` : `${val.toFixed(1)} MB`;
  }
  return `${(bytes / GB).toFixed(2)} GB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function formatDepCount(count: number, status: ReceiptStatus): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  if (status === "TIMED_OUT_HEAVY") {
    return `${safe}+ direct deps`;
  }
  if (safe === 1) return "1 dep";
  return `${safe} deps`;
}

export function computeVerdict(
  diskBytes: number,
  depCount: number,
  status: ReceiptStatus
): VerdictTier {
  if (status === "TIMED_OUT_HEAVY") return "EXTREME";
  if (diskBytes >= 100 * MB || depCount >= 250) return "EXTREME";
  if (diskBytes >= 35 * MB || depCount >= 80) return "CHONKY";
  if (diskBytes >= 10 * MB || depCount >= 25) return "HEAVYWEIGHT";
  if (diskBytes >= 2 * MB || depCount >= 5) return "MODERATE";
  return "FEATHERWEIGHT";
}

export function getVerdictReason(
  diskBytes: number,
  depCount: number,
  status: ReceiptStatus
): string {
  if (status === "TIMED_OUT_HEAVY") {
    return "Exceeded 10s clean-room install ceiling";
  }
  const size = formatBytes(diskBytes);
  const deps = formatDepCount(depCount, status);
  if (diskBytes >= 100 * MB || depCount >= 250) {
    return diskBytes >= 100 * MB
      ? `Disk >= 100 MB (${size}, ${deps})`
      : `Tree >= 250 deps (${deps}, ${size})`;
  }
  if (diskBytes >= 35 * MB || depCount >= 80) {
    return diskBytes >= 35 * MB
      ? `Disk >= 35 MB (${size}, ${deps})`
      : `Tree >= 80 deps (${deps}, ${size})`;
  }
  if (diskBytes >= 10 * MB || depCount >= 25) {
    return diskBytes >= 10 * MB
      ? `Disk >= 10 MB (${size}, ${deps})`
      : `Tree >= 25 deps (${deps}, ${size})`;
  }
  if (diskBytes >= 2 * MB || depCount >= 5) {
    return diskBytes >= 2 * MB
      ? `Disk >= 2 MB (${size}, ${deps})`
      : `Tree >= 5 deps (${deps}, ${size})`;
  }
  return `Under 2 MB disk and <5 deps (${size}, ${deps})`;
}

export function getVerdictLabel(verdict: VerdictTier): string {
  switch (verdict) {
    case "FEATHERWEIGHT":
      return "FEATHERWEIGHT";
    case "MODERATE":
      return "MODERATE";
    case "HEAVYWEIGHT":
      return "HEAVYWEIGHT";
    case "CHONKY":
      return "CHONKY";
    case "EXTREME":
      return "EXTREME TAX";
  }
}

export function getVerdictBadgeColor(verdict: VerdictTier): string {
  switch (verdict) {
    case "FEATHERWEIGHT":
      return "#16A34A";
    case "MODERATE":
      return "#0284C7";
    case "HEAVYWEIGHT":
      return "#D97706";
    case "CHONKY":
      return "#EA580C";
    case "EXTREME":
      return "#DC2626";
  }
}

export function truncateText(input: string, maxLen: number): string {
  // Clamp negative budgets to 0; a raw slice(0, -n) would drop characters from
  // the END of the string instead of truncating.
  const safeMax = Math.max(0, maxLen);
  if (input.length <= safeMax) return input;
  if (safeMax <= 1) return input.slice(0, safeMax);
  return `${input.slice(0, safeMax - 1)}…`;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function encodePkgForBadgePath(pkg: string): string {
  // Keeps @scope/pkg readable as two clean path segments for [...pkg] route
  return pkg
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

export function formatReceiptMarkdown(
  receipt: Receipt,
  siteOrigin: string
): string {
  const cleanOrigin = siteOrigin.replace(/\/+$/, "");
  const permalink = `${cleanOrigin}/r/${receipt.id}`;
  const badgeUrl = `${cleanOrigin}/api/badge/${receipt.ecosystem}/${encodePkgForBadgePath(receipt.pkg)}`;
  const lines = [
    `**BootTax Receipt: \`${receipt.pkg}@${receipt.resolvedVersion}\` (${receipt.ecosystem})**`,
    `- **Verdict:** ${getVerdictLabel(receipt.verdict)}${receipt.status === "TIMED_OUT_HEAVY" ? " *(TIMED_OUT_HEAVY fallback)*" : ""}`,
    `- **Disk Weight:** ${formatBytes(receipt.diskBytes)}`,
    `- **Transitive Deps:** ${formatDepCount(receipt.depCount, receipt.status)}`,
    `- **Cold Install:** ${formatDuration(receipt.installMs)}${receipt.importMs !== null ? ` (+${formatDuration(receipt.importMs)} import)` : ""}`,
    `- **Install Hooks:** ${receipt.hasInstallScripts ? `YES (${receipt.installHooks.length || "1+"} detected)` : "None"}`,
  ];

  if (receipt.topHeavyDeps.length > 0) {
    lines.push("- **Heaviest Deps:**");
    for (const dep of receipt.topHeavyDeps.slice(0, 5)) {
      lines.push(
        `  - \`${dep.name}\` - ${formatBytes(dep.bytes)} (${dep.sharePct.toFixed(1)}%)`
      );
    }
  }

  if (receipt.egressHosts.length > 0) {
    lines.push(
      `- **Install DNS queries or connection attempts:** ${receipt.egressHosts.slice(0, 5).join(", ")}`
    );
  }

  lines.push(`- **Permalink:** ${permalink}`);
  lines.push(
    `- **README Badge:** \`[![BootTax](${badgeUrl})](${permalink})\``
  );
  return lines.join("\n");
}
