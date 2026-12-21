"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CapabilityFitPanel } from "@/components/CapabilityFitPanel";
import { OptimizePanel } from "@/components/OptimizePanel";
import type { Receipt } from "@/lib/types";

interface LighterSectionProps {
  receipt: Receipt;
  enableOptimizer: boolean;
  onRefresh?: (pin: string) => void;
  preferOptimizer?: boolean;
  enablePypi?: boolean;
  /** AdvicePanel slot (package alternatives / migration path). */
  advice?: ReactNode;
}

type LighterTab = "alternatives" | "same-package";

export function LighterSection({
  receipt,
  enableOptimizer,
  onRefresh,
  preferOptimizer = false,
  enablePypi = false,
  advice,
}: LighterSectionProps) {
  const showSamePackage = enableOptimizer && receipt.ecosystem === "npm";
  const [tab, setTab] = useState<LighterTab>(preferOptimizer ? "same-package" : "alternatives");
  const [fitSupport, setFitSupport] = useState<{
    id: string;
    supported: boolean;
  } | null>(null);
  const hasAdvice = advice !== null && advice !== undefined;
  const fitAvailable =
    fitSupport?.id === receipt.id ? fitSupport.supported : true;
  const alternativesAvailable = fitAvailable || hasAdvice;
  const showTabs = showSamePackage && alternativesAvailable;

  const handleFitAvailability = useCallback(
    (supported: boolean) => {
      setFitSupport({ id: receipt.id, supported });
    },
    [receipt.id]
  );

  useEffect(() => {
    setTab(!preferOptimizer && alternativesAvailable ? "alternatives" : "same-package");
  }, [receipt.id, alternativesAvailable, preferOptimizer]);

  if (!alternativesAvailable && !showSamePackage) return null;

  return (
    <section
      aria-label="Can we make it lighter?"
      className="flex flex-col gap-2.5"
    >
      {showTabs && (
        <p className="font-sans text-xs leading-relaxed text-zinc-700">
          {tab === "same-package"
            ? "Test the same version without optional dependencies. Some features may stop working."
            : "Compare alternatives against the features you need."}
        </p>
      )}

      {showTabs && (
        <div
          role="group"
          aria-label="Lighter options"
          className="grid grid-cols-2 gap-1.5"
        >
          <button
            type="button"
            aria-pressed={tab === "alternatives"}
            onClick={() => setTab("alternatives")}
            className={`min-h-11 cursor-pointer rounded-md border px-1 py-2 font-sans text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] ${
              tab === "alternatives"
                ? "border-[#18181B] bg-[#18181B] text-[#FAF8F2]"
                : "border-zinc-500 bg-white/60 text-zinc-800 hover:border-[#18181B]"
            }`}
          >
            Switch package
          </button>
          <button
            type="button"
            aria-pressed={tab === "same-package"}
            onClick={() => setTab("same-package")}
            className={`min-h-11 cursor-pointer rounded-md border px-1 py-2 font-sans text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] ${
              tab === "same-package"
                ? "border-[#18181B] bg-[#18181B] text-[#FAF8F2]"
                : "border-zinc-500 bg-white/60 text-zinc-800 hover:border-[#18181B]"
            }`}
          >
            Keep package
          </button>
        </div>
      )}

      {alternativesAvailable && (
        <div
          hidden={showTabs && tab === "same-package"}
          className="flex flex-col gap-2.5"
        >
          <CapabilityFitPanel
            receipt={receipt}
            enablePypi={enablePypi}
            onAvailabilityChange={handleFitAvailability}
          />
          {advice}
        </div>
      )}

      {showSamePackage && (
        <div hidden={showTabs && tab !== "same-package"}>
          <OptimizePanel onRefresh={onRefresh} receipt={receipt} enabled={enableOptimizer} />
        </div>
      )}
    </section>
  );
}
