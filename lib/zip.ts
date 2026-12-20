// lib/zip.ts
// Minimal, deterministic, dependency-free ZIP writer (stored method, no
// compression). Only fixed, validated archive entry names are allowed. No
// external dependency is added; Node's built-ins cover everything else.
import { isExactResolvedVersion } from "./decision";
import { validatePackageSpec } from "./validate";

export const MAX_ZIP_ENTRIES = 32;
export const MAX_ZIP_ENTRY_BYTES = 512 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 2 * 1024 * 1024;

const SAFE_ENTRY_NAME_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const DOS_TIME = 0;
// 1980-01-01: fixed timestamp keeps output deterministic.
const DOS_DATE = 0x0021;

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  data: string | Uint8Array;
}

export function assertSafeZipEntryName(name: string): void {
  if (typeof name !== "string" || name.length === 0 || name.length > 200) {
    throw new Error("Unsafe archive entry name.");
  }
  if (
    name.startsWith("/") ||
    name.endsWith("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    throw new Error("Unsafe archive entry path.");
  }
  if (!SAFE_ENTRY_NAME_RE.test(name)) {
    throw new Error("Unsafe archive entry characters.");
  }
  const segments = name.split("/");
  if (segments.some((segment) => segment === "." || segment === ".." || segment === "")) {
    throw new Error("Unsafe archive entry traversal segment.");
  }
}

/**
 * Build a stored (uncompressed) ZIP archive. Entry names are validated
 * fail-closed; duplicate names are rejected.
 */
export function buildStoredZip(entries: readonly ZipEntry[]): Uint8Array {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("Archive requires at least one entry.");
  }
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error("Too many archive entries.");
  }
  const encoder = new TextEncoder();
  const seen = new Set<string>();
  const prepared: Array<{
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    offset: number;
  }> = [];
  let offset = 0;
  let totalData = 0;

  for (const entry of entries) {
    assertSafeZipEntryName(entry.name);
    if (seen.has(entry.name)) {
      throw new Error("Duplicate archive entry name.");
    }
    seen.add(entry.name);
    const data =
      typeof entry.data === "string"
        ? encoder.encode(entry.data)
        : entry.data;
    if (!(data instanceof Uint8Array)) {
      throw new Error("Archive entry data must be text or bytes.");
    }
    if (data.length > MAX_ZIP_ENTRY_BYTES) {
      throw new Error("Archive entry is too large.");
    }
    totalData += data.length;
    if (totalData > MAX_ZIP_TOTAL_BYTES) {
      throw new Error("Archive is too large.");
    }
    const nameBytes = encoder.encode(entry.name);
    if (nameBytes.length > 0xffff) {
      throw new Error("Archive entry name is too long.");
    }
    prepared.push({
      nameBytes,
      data,
      crc: crc32(data),
      offset,
    });
    offset += 30 + nameBytes.length + data.length;
  }

  const localSize = offset;
  const centralSize = prepared.reduce(
    (sum, entry) => sum + 46 + entry.nameBytes.length,
    0
  );
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const entry of prepared) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0x0800, true);
    view.setUint16(pos + 8, 0, true);
    view.setUint16(pos + 10, DOS_TIME, true);
    view.setUint16(pos + 12, DOS_DATE, true);
    view.setUint32(pos + 14, entry.crc, true);
    view.setUint32(pos + 18, entry.data.length, true);
    view.setUint32(pos + 22, entry.data.length, true);
    view.setUint16(pos + 26, entry.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    pos += 30;
    out.set(entry.nameBytes, pos);
    pos += entry.nameBytes.length;
    out.set(entry.data, pos);
    pos += entry.data.length;
  }

  const centralOffset = pos;
  for (const entry of prepared) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, DOS_TIME, true);
    view.setUint16(pos + 14, DOS_DATE, true);
    view.setUint32(pos + 16, entry.crc, true);
    view.setUint32(pos + 20, entry.data.length, true);
    view.setUint32(pos + 24, entry.data.length, true);
    view.setUint16(pos + 28, entry.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, entry.offset, true);
    pos += 46;
    out.set(entry.nameBytes, pos);
    pos += entry.nameBytes.length;
  }

  const centralEnd = pos;
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralEnd - centralOffset, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);
  return out;
}

/** Safe, filesystem-friendly package slug for exported filenames. */
export function buildSafePackageSlug(pkg: string, version: string): string {
  const parsed = validatePackageSpec(pkg, "npm");
  if (
    !parsed.ok ||
    parsed.version !== "latest" ||
    parsed.pkg !== pkg ||
    parsed.pkg !== pkg.trim().toLowerCase()
  ) {
    throw new Error("Unsafe package name for export.");
  }
  if (!isExactResolvedVersion("npm", version)) {
    throw new Error("Unsafe version for export.");
  }
  const raw = parsed.pkg.startsWith("@")
    ? parsed.pkg.slice(1).replace("/", "-")
    : parsed.pkg;
  const slug = raw
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  if (
    !slug ||
    slug.length > 120 ||
    slug.includes("..") ||
    !/^[a-z0-9][a-z0-9._-]*$/.test(slug)
  ) {
    throw new Error("Unsafe package slug for export.");
  }
  return slug;
}

export function buildOptimizedZipFilename(
  pkg: string,
  version: string
): string {
  const slug = buildSafePackageSlug(pkg, version);
  if (!/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version) || version.includes("..")) {
    throw new Error("Unsafe version for export filename.");
  }
  return `boottax-${slug}-${version}-optimized.zip`;
}
