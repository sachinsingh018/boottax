import type { NextRequest } from "next/server";
import { getCachedReceipt } from "@/lib/redis";
import { validatePackageSpec, isValidEcosystem } from "@/lib/validate";
import { isExactResolvedVersion, toCompactEvidence } from "@/lib/decision";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const ecosystem = params.get("ecosystem") ?? "";
  const pkg = params.get("pkg") ?? "";
  const version = params.get("version");
  const invalid = () => Response.json({ error: "Enter an exact version, without a tag or range." }, { status: 400 });
  if (!isValidEcosystem(ecosystem) || !isExactResolvedVersion(ecosystem, version)) return invalid();
  const validation = validatePackageSpec(pkg + (ecosystem === "pypi" ? "==" : "@") + version, ecosystem);
  if (!validation.ok || validation.pkg !== pkg || validation.version !== version.toLowerCase()) return invalid();
  try {
    const receipt = await getCachedReceipt(ecosystem, pkg, version);
    if (!receipt || receipt.resolvedVersion !== version || receipt.ecosystem !== ecosystem || receipt.pkg !== pkg) {
      return Response.json(
        { found: false, message: "No matching receipt in the 24-hour cache. Profile that release in another tab and retry." },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    if (receipt.status !== "MEASURED" || !toCompactEvidence(receipt).ok) {
      return Response.json({ error: "This release has no complete measurement to compare." }, { status: 409 });
    }
    return Response.json({ found: true, receipt }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Receipt storage is temporarily unavailable." }, { status: 503 });
  }
}
