import { describe, it, expect } from "vitest";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { HOOK_OBSERVER, parseHookNetwork } from "@/lib/hook-observer";
import { buildNpmProbeScript, parseProbeOutput } from "@/lib/probes";

const hook = { pkg: "@demo/asset", hook: "postinstall" as const, command: "node fetch.js" };
const event = { pkg: hook.pkg, hook: hook.hook, remote: null };
describe("install-time hook observations", () => {
  it("keeps old receipts unknown, separates no observations and opt-in capture", () => {
    expect(parseHookNetwork(undefined, [hook])).toBeUndefined();
    expect(parseHookNetwork([], [hook])?.hooks).toEqual([]);
    expect(buildNpmProbeScript("zod", "zod", false)).not.toContain("hook-observer.cjs");
    const script = buildNpmProbeScript("zod", "zod", false, true);
    expect(script).toContain("npm_config_node_options");
    expect(script.indexOf("unset npm_config_node_options")).toBeLessThan(script.indexOf("IMPORT_MS="));
  });
  it("bounds and deduplicates endpoints, rejects non-IP data, unknown hooks and unrelated packages", () => {
    const hookEvents = [
      event, { ...event, pkg: "wrong" }, { ...event, remote: ["https://secret.invalid/key", 443] },
      { ...event, remote: ["203.0.113.1", 99999] },
      { ...event, remote: ["2001:db8::1", 443] }, { ...event, remote: ["2001:db8::1", 443] },
      ...Array.from({length: 35}, (_,i) => ({ ...event, remote: ["192.0.2.1", 100+i] })),
    ];
    const payload = { installHooks: [hook], hookEvents };
    const result = parseProbeOutput("__BOOTTAX_JSON__:" + JSON.stringify(payload), "");
    expect(result.hookNetwork?.hooks).toHaveLength(1);
    expect(result.hookNetwork?.hooks[0].endpoints).toHaveLength(20);
    expect(result.hookNetwork?.hooks[0].endpoints[0]).toBe("[2001:db8::1]:443");
    expect(JSON.stringify(result)).not.toContain("secret");
  });
  it("records a completed socket in a local Node lifecycle fixture without logging payloads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "boottax-hook-"));
    const server = createServer(socket => socket.end());
    try {
      await new Promise<void>((resolve,reject) => server.once("error",reject).listen(0,"127.0.0.1",resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw Error("missing local port");
      writeFileSync(join(dir,"hook-observer.cjs"), HOOK_OBSERVER);
      const log = join(dir,"hook-events.ndjson");
      writeFileSync(log,"");
      await promisify(execFile)(process.execPath, ["--require", "./hook-observer.cjs", "-e",
        "require('node:net').connect(" + address.port + ",'127.0.0.1').resume()"], {
        cwd: dir, timeout: 4000,
        env: {
          NODE_ENV: "test",
          npm_package_name: hook.pkg, npm_lifecycle_event: hook.hook,
        },
      });
      const rows = readFileSync(log,"utf8").trim().split("\n").map(line => JSON.parse(line));
      expect(rows).toEqual([event, { ...event, remote: ["127.0.0.1", address.port] }]);
    } finally {
      server.close();
      rmSync(dir,{recursive:true,force:true});
    }
  });
});
