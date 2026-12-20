"use client";

import type { ReactNode } from "react";
import { OptimizePanel } from "@/components/OptimizePanel";
import type { Receipt } from "@/lib/types";

interface LighterSectionProps {
  receipt: Receipt;
  enableOptimizer: boolean;
  /** AdvicePanel slot (package alternatives / migration path). */
  advice?: ReactNode;
}

export function LighterSection({
  receipt,
  enableOptimizer,
  advice,
}: LighterSectionProps) {
  const showOptimize = enableOptimizer && receipt.ecosystem === "npm";
  if (!advice && !showOptimize) return null;
  return (
    <section
      aria-label="Can we make it lighter?"
      className="flex flex-col gap-2.5"
    >
      <div>
        <h3 className="font-mono text-[10px] font-bold uppercase tracking-widest text-zinc-600">
          Can we make it lighter?
        </h3>
        {showOptimize && (
          <p className="mt-1 text-[11px] leading-relaxed text-zinc-700">
            Compare alternatives or test this version without optional dependencies.
          </p>
        )}
      </div>
      {advice}
      {showOptimize && (
        <OptimizePanel receipt={receipt} enabled={enableOptimizer} />
      )}
    </section>
  );
}
