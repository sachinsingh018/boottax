import type { Receipt, ToolReview } from "./types";
import { isExactResolvedVersion } from "./decision";
import { validatePackageSpec } from "./validate";

/** Returned with POST /api/profile for review before a caller runs a local tool. */
export function toolReview(receipt: Receipt): ToolReview {
  const actions = packageActions(receipt);
  const join = receipt.ecosystem === "npm" ? "@" : "==";
  return {
    receiptId: receipt.id,
    status: actions ? "review_required" : "incomplete",
    footprintVerdict: actions?.verdict ?? null,
    pinnedSpec: actions ? receipt.pkg + join + receipt.resolvedVersion : null,
    installCommand: actions?.commands[0][1] ?? null,
    installScriptsFlagged: receipt.hasInstallScripts || receipt.installHooks.length > 0,
    securityClearance: false,
  };
}

type Release = Pick<Receipt, "pkg" | "ecosystem" | "resolvedVersion" | "status" | "verdict">;

// Only show documented examples for known release lines. A distribution name
// does not necessarily match its import name or expose a library at all.
const examples = new Map<string, [string, string]>([
  ["npm:zod:4", ['import * as z from "zod";', "https://zod.dev/basics"]],
  ["npm:valibot:1", ['import * as v from "valibot";', "https://valibot.dev/guides/introduction/"]],
  ["npm:axios:1", ['import axios from "axios";', "https://axios-http.com/docs/example"]],
  ["pypi:requests:2", ["import requests", "https://requests.readthedocs.io/en/latest/user/quickstart/"]],
]);

export function packageActions({pkg, ecosystem, resolvedVersion: version, status, verdict}: Release) {
  if (status !== "MEASURED" || !["FEATHERWEIGHT", "MODERATE", "HEAVYWEIGHT", "CHONKY", "EXTREME"].includes(verdict) || !isExactResolvedVersion(ecosystem, version)) return null;
  const npm = ecosystem === "npm";
  const spec = pkg + (npm ? "@" : "==") + version;
  const parsed = validatePackageSpec(spec, ecosystem);
  if (!parsed.ok || parsed.pkg !== pkg || parsed.version !== version.toLowerCase()) return null;
  const example = examples.get([ecosystem, pkg, version.split(".")[0]].join(":"));
  const commands = npm
    ? [["npm", "npm install -- " + spec]]
    : [["pip", "python -m pip install " + spec], ["uv", "uv add " + spec]];
  if (example) commands.push(["Import", example[0]]);
  return {
    verdict,
    commands,
    docs: example?.[1],
    registry: npm ? "npm" : "PyPI",
    url: npm ? "https://www.npmjs.com/package/" + pkg + "/v/" + version
      : "https://pypi.org/project/" + pkg + "/" + version + "/",
  };
}
