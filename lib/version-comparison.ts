import type { Receipt } from "./types";

export interface VersionComparison {
  bytesDelta: number; dependencyDelta: number; hookDelta: number;
  installMsDelta: number; importMsDelta: number | null; coldBootMsDelta: number;
  addedHooks: string[]; removedHooks: string[];
}

/** Compare completed measurements only; callers must check statuses first. */
export function compareMeasuredVersions(a: Receipt, b: Receipt): VersionComparison {
  const keys = (receipt: Receipt) => new Set(receipt.installHooks.map((h) => `${h.pkg}:${h.hook}`));
  const left = keys(a), right = keys(b);
  return {
    bytesDelta: b.diskBytes - a.diskBytes,
    dependencyDelta: b.depCount - a.depCount,
    hookDelta: right.size - left.size,
    installMsDelta: b.installMs - a.installMs,
    importMsDelta: a.importMs === null || b.importMs === null ? null : b.importMs - a.importMs,
    coldBootMsDelta: b.coldBootMs - a.coldBootMs,
    addedHooks: [...right].filter((hook) => !left.has(hook)),
    removedHooks: [...left].filter((hook) => !right.has(hook)),
  };
}
