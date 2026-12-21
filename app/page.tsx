import { BootTaxShell } from "@/components/BootTaxShell";
import { buildExploreData, EXPLORE_WINDOW_LIMIT } from "@/lib/explore";
import { getRecentReceipts } from "@/lib/redis";
import { pickSampleReceipt } from "@/lib/sample-receipt";
import type { Receipt } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  let recent: Receipt[] = [];
  let storageState: "ok" | "unavailable" = "ok";
  try {
    recent = await getRecentReceipts(EXPLORE_WINDOW_LIMIT);
  } catch {
    // Storage outage must stay explicit: never present an outage as an empty feed.
    storageState = "unavailable";
  }

  // Never synthesize a live/cached flag from feed membership; pass the raw
  // receipt and let the receipt surface label it as a sample measurement.
  const enableOptimizer = process.env.ENABLE_NPM_OPTIMIZER === "true";
  const enableRuntime = process.env.ENABLE_RUNTIME_TAX === "true";
  const sampleReceipt =
    storageState === "ok" ? pickSampleReceipt(recent, enableOptimizer, enableRuntime) : null;
  const exploreData = buildExploreData(recent, storageState);

  return (
    <BootTaxShell
      initialReceipt={sampleReceipt}
      initialProvenance={sampleReceipt ? "sample" : "saved"}
      storageState={storageState}
      enablePypi={process.env.ENABLE_PYPI_V2 === "true"}
      enableOptimizer={enableOptimizer}
      enableRuntime={enableRuntime}
      exploreData={exploreData}
    />
  );
}
