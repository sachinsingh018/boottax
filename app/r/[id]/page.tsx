import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ThermalReceipt } from "@/components/ThermalReceipt";
import { formatBytes, formatDepCount, formatDuration } from "@/lib/format";
import { getReceiptById } from "@/lib/redis";
import type { Receipt } from "@/lib/types";
import { isValidReceiptId } from "@/lib/validate";

export const dynamic = "force-dynamic";

interface ReceiptPageProps {
  params: Promise<{ id: string }>;
}

/**
 * Deduplicates the receipt store read shared by generateMetadata and the page
 * render. Receipts are permanent records, so a store outage must never read as
 * a 404: it throws a sanitized error (500) instead. Only an invalid id or a
 * genuine miss returns null. The upstream error object is never logged — SDK
 * exceptions can embed credentials.
 */
const loadReceipt = cache(async (id: string): Promise<Receipt | null> => {
  if (!isValidReceiptId(id)) return null;
  try {
    return await getReceiptById(id);
  } catch {
    console.error("[boottax/receipt] receipt store unavailable");
    throw new Error("BootTax receipt store is temporarily unavailable.");
  }
});

export async function generateMetadata({
  params,
}: ReceiptPageProps): Promise<Metadata> {
  const { id } = await params;
  const receipt = await loadReceipt(id);
  if (!receipt) {
    return { title: "Receipt Not Found — BootTax" };
  }

  const title = `${receipt.pkg}@${receipt.resolvedVersion} — ${formatBytes(receipt.diskBytes)} (${formatDepCount(receipt.depCount, receipt.status)}) | BootTax`;
  const description = `Clean-room BootTax receipt: ${formatBytes(receipt.diskBytes)} on disk, ${formatDepCount(receipt.depCount, receipt.status)}, ${formatDuration(receipt.installMs)} cold install, verdict ${receipt.verdict}.`;
  const ogUrl = `/api/og/${receipt.id}`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      images: [{ url: ogUrl, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogUrl],
    },
  };
}

export default async function ReceiptPage({ params }: ReceiptPageProps) {
  const { id } = await params;
  const receipt = await loadReceipt(id);
  if (!receipt) notFound();

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-center gap-3 px-3 py-4 sm:gap-6 sm:px-4 sm:py-12">
      <div className="flex w-full max-w-2xl flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-xs">
        <Link href="/#profiler" className="text-amber-400 hover:underline">
          ← Profile another package
        </Link>
        <span className="text-[11px] text-zinc-400">RECEIPT #{receipt.id}</span>
      </div>
      <ThermalReceipt
        receipt={receipt}
        enableOptimizer={process.env.ENABLE_NPM_OPTIMIZER === "true"}
        enablePypi={process.env.ENABLE_PYPI_V2 === "true"}
        enableRuntime={process.env.ENABLE_RUNTIME_TAX === "true"}
      />
    </main>
  );
}
