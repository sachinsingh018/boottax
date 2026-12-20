import { execFileSync } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildNpmProbeScript,
  buildPypiProbeScript,
  parseProbeOutput,
} from "@/lib/probes";

const cleanupDirs: string[] = [];

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value), "utf8");
}

function extractNodeHeredoc(script: string): string {
  const marker = "node - <<'NODE_EOF'\n";
  const start = script.indexOf(marker);
  if (start < 0) throw new Error("NODE_EOF heredoc not found");
  const bodyStart = start + marker.length;
  const end = script.indexOf("\nNODE_EOF", bodyStart);
  if (end < 0) throw new Error("NODE_EOF terminator not found");
  return script.slice(bodyStart, end);
}

function extractPythonHeredoc(script: string): string {
  const marker = "<<'PY_EOF'";
  const start = script.indexOf(marker);
  if (start < 0) throw new Error("PY_EOF heredoc not found");
  const newline = script.indexOf("\n", start + marker.length);
  if (newline < 0) throw new Error("PY_EOF heredoc newline not found");
  const bodyStart = newline + 1;
  const end = script.indexOf("\nPY_EOF", bodyStart);
  if (end < 0) throw new Error("PY_EOF terminator not found");
  return script.slice(bodyStart, end);
}

function fixtureNodeModules(dir: string): void {
  mkdirSync(join(dir, "node_modules", "demo"), { recursive: true });
  writeJson(join(dir, "node_modules", "demo", "package.json"), {
    name: "demo",
    version: "1.2.3",
    optionalDependencies: { "opt-a": "^1.0.0", "missing-opt": "^1.0.0" },
  });
  mkdirSync(join(dir, "node_modules", "opt-a"), { recursive: true });
  writeJson(join(dir, "node_modules", "opt-a", "package.json"), {
    name: "opt-a",
    version: "1.0.0",
  });
  mkdirSync(join(dir, "node_modules", "native-a"), { recursive: true });
  writeJson(join(dir, "node_modules", "native-a", "package.json"), {
    name: "native-a",
    version: "2.0.0",
    os: ["linux"],
    cpu: ["x64"],
    gypfile: true,
  });
  mkdirSync(join(dir, "node_modules", "opt-a", "node_modules", "dup"), {
    recursive: true,
  });
  writeJson(
    join(dir, "node_modules", "opt-a", "node_modules", "dup", "package.json"),
    { name: "dup", version: "1.0.0" }
  );
  mkdirSync(join(dir, "node_modules", "native-a", "node_modules", "dup"), {
    recursive: true,
  });
  writeJson(
    join(dir, "node_modules", "native-a", "node_modules", "dup", "package.json"),
    { name: "dup", version: "2.0.0" }
  );
}

function runNpmHeredoc(dir: string) {
  const script = extractNodeHeredoc(buildNpmProbeScript("demo@1.2.3", "demo", false));
  const top5 = join(dir, "top5.tsv");
  writeFileSync(top5, "", "utf8");
  const stdout = execFileSync(process.execPath, ["-"], {
    cwd: dir,
    input: script,
    encoding: "utf8",
    timeout: 10_000,
    env: {
      ...process.env,
      PKG_NAME: "demo",
      DISK_BYTES: "1000000",
      DISK_ALLOCATED: "1048576",
      CACHE_APPARENT: "50000",
      CACHE_ALLOCATED: "49152",
      FILE_COUNT: "10",
      INSTALL_MS: "250",
      IMPORT_MS: "12",
      TOP5_FILE: top5,
      STRACE_LOG: join(dir, "missing-strace.log"),
      DNS_LOG: join(dir, "missing-dns.log"),
    },
  });
  return parseProbeOutput(stdout, "");
}

describe("offline probe fixture execution", () => {
  it("executes the actual emitted npm Node heredoc against a local fixture tree", () => {
    const dir = tempDir("boottax-npm-probe-");
    fixtureNodeModules(dir);

    const parsed = runNpmHeredoc(dir);
    expect(parsed.resolvedVersion).toBe("1.2.3");
    expect(parsed.diskBytes).toBe(1_000_000);
    expect(parsed.depCount).toBe(4);
    expect(parsed.opportunityMetadata).toEqual({
      declaredOptionalDependencies: ["opt-a", "missing-opt"],
      observedOptionalDependencies: ["opt-a"],
      duplicateVersions: [{ name: "dup", versions: ["1.0.0", "2.0.0"] }],
      nativeRisks: [
        {
          name: "native-a",
          reason: expect.stringContaining("declares os linux"),
        },
      ],
      scanComplete: true,
    });
    expect(parsed.diskAccounting).toEqual({
      apparentBytes: 1_000_000,
      allocatedBytes: 1_048_576,
      allocationUnitBytes: 1,
      allocationMethod: "gnu-du-B1",
      npmCache: {
        apparentBytes: 50_000,
        allocatedBytes: 49_152,
        basis: "ephemeral-fresh-install-cache",
      },
      python: null,
      notes: expect.arrayContaining([
        expect.stringContaining("primary apparent-byte footprint"),
      ]),
    });

    // A broken package.json makes the scan incomplete; lists stay null, never zero.
    mkdirSync(join(dir, "node_modules", "broken"), { recursive: true });
    writeFileSync(
      join(dir, "node_modules", "broken", "package.json"),
      "{not valid json",
      "utf8"
    );
    const incomplete = runNpmHeredoc(dir);
    expect(incomplete.diskBytes).toBe(1_000_000);
    expect(incomplete.opportunityMetadata).toEqual({
      declaredOptionalDependencies: null,
      observedOptionalDependencies: null,
      duplicateVersions: null,
      nativeRisks: [
        {
          name: "native-a",
          reason: expect.stringContaining("declares os linux"),
        },
      ],
      scanComplete: false,
    });
  });

  it("executes the actual emitted Python heredoc walk with a hardlinked fixture file", () => {
    const dir = tempDir("boottax-py-probe-");
    const site = join(dir, "site-packages");
    mkdirSync(site, { recursive: true });
    const file = join(site, "demo.py");
    writeFileSync(file, "x".repeat(1000), "utf8");
    linkSync(file, join(site, "demo_hardlink.py"));
    const errLog = join(dir, "err.log");
    writeFileSync(errLog, "", "utf8");

    const raw = extractPythonHeredoc(buildPypiProbeScript("demo==1.2.3", "demo", false));
    const targetLine = 'site_packages = sysconfig.get_paths()["purelib"]';
    expect(raw).toContain(targetLine);
    const pythonPath = site.replace(/\\/g, "/");
    const adapted = raw.replace(
      targetLine,
      `site_packages = ${JSON.stringify(pythonPath)}`
    );
    const python = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");
    const stdout = execFileSync(python, ["-"], {
      cwd: dir,
      input: adapted,
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        PKG_NAME: "demo",
        INSTALL_MS: "250",
        STRACE_LOG: "",
        DNS_LOG: "",
        ERR_LOG: errLog,
      },
    });
    const parsed = parseProbeOutput(stdout, "");
    expect(parsed.diskBytes).toBe(2000);
    expect(parsed.fileCount).toBe(2);
    expect(parsed.diskAccounting).toMatchObject({
      apparentBytes: 2000,
      allocationUnitBytes: process.platform === "win32" ? null : 512,
      npmCache: null,
      python: { cacheDisabled: true, hardlinksCountedOnce: true },
    });
    if (process.platform === "win32") {
      expect(parsed.diskAccounting?.allocatedBytes).toBeNull();
      expect(parsed.diskAccounting?.allocationMethod).toBeNull();
    } else {
      expect(typeof parsed.diskAccounting?.allocatedBytes).toBe("number");
      expect(parsed.diskAccounting?.allocationMethod).toBe("st_blocks-512");
    }

    // Simulate POSIX st_blocks on platforms (Windows) where os.stat omits it:
    // the hardlinked pair must count one inode once at 8 blocks * 512 bytes.
    const preamble = [
      "import os as _os",
      "_real_stat = _os.stat",
      "class _StatWithBlocks:",
      "    def __init__(self, inner, blocks):",
      "        self._inner = inner",
      "        self.st_blocks = blocks",
      "    def __getattr__(self, name):",
      "        return getattr(self._inner, name)",
      "def _stat_with_blocks(path, *args, **kwargs):",
      "    return _StatWithBlocks(_real_stat(path, *args, **kwargs), 8)",
      "_os.stat = _stat_with_blocks",
      "",
    ].join("\n");
    const simulatedStdout = execFileSync(python, ["-"], {
      cwd: dir,
      input: `${preamble}\n${adapted}`,
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        PKG_NAME: "demo",
        INSTALL_MS: "250",
        STRACE_LOG: "",
        DNS_LOG: "",
        ERR_LOG: errLog,
      },
    });
    const simulated = parseProbeOutput(simulatedStdout, "");
    expect(simulated.diskBytes).toBe(2000);
    expect(simulated.diskAccounting).toMatchObject({
      apparentBytes: 2000,
      allocatedBytes: 8 * 512,
      allocationUnitBytes: 512,
      allocationMethod: "st_blocks-512",
      python: { cacheDisabled: true, hardlinksCountedOnce: true },
    });
  });
});
