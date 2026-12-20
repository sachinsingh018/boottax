// lib/mcp-guest-source.ts
// Bounded MCP stdio client + filesystem auditor executed inside the disposable
// Linux guest. No credentials, host files or MCP tools/call are used. The
// source is embedded into the guest probe script so the host never executes
// third-party packages or local fixture servers in production.
import { STRACE_PARSER_SOURCE } from "./runtime-strace-source";

const GUEST_BODY = String.raw`"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const JSON_SENTINEL = "__BOOTTAX_RUNTIME_JSON__:";
const ERROR_SENTINEL = "__BOOTTAX_RUNTIME_ERR__:";

function envInt(name, fallback) {
  const raw = process.env[name];
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function decodeArgs(raw) {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(decoded);
    if (!Array.isArray(parsed)) return [];
    const out = [];
    for (const item of parsed) {
      if (typeof item !== "string" || item.length > 120 || item.indexOf("\u0000") !== -1) return [];
      out.push(item);
      if (out.length >= 10) break;
    }
    return out;
  } catch {
    return [];
  }
}

let outputWritten = false;

function writePayload(payload) {
  outputWritten = true;
  process.stdout.write(JSON_SENTINEL + JSON.stringify(payload) + "\n");
}

function fatal(code) {
  outputWritten = true;
  process.stdout.write(ERROR_SENTINEL + code + "\n");
  process.exitCode = 1;
}

async function main() {
  const PROJECT_DIR = process.env.RT_PROJECT_DIR;
  const HOME_DIR = process.env.RT_HOME_DIR;
  const WORKSPACE_DIR = process.env.RT_WORKSPACE_DIR;
  const INSTR_DIR = process.env.RT_INSTR_DIR;
  const PKG = process.env.RT_PKG;
  const BIN_NAME = process.env.RT_BIN_NAME;
  const REQUIRES_DIR = process.env.RT_REQUIRES_DIR === "1";
  const STRACE_BIN = process.env.RT_STRACE_BIN || "";
  const STRACE_LOG = process.env.RT_STRACE_LOG || "";
  if (!PROJECT_DIR || !HOME_DIR || !WORKSPACE_DIR || !INSTR_DIR || !PKG || !BIN_NAME) {
    fatal("INVALID_CONFIG");
    return;
  }

  const budgets = {
    startupMs: envInt("RT_MCP_STARTUP_TIMEOUT_MS", 6000),
    requestMs: envInt("RT_MCP_REQUEST_TIMEOUT_MS", 4000),
    totalMs: envInt("RT_MCP_TOTAL_TIMEOUT_MS", 12000),
    maxMessageBytes: envInt("RT_MAX_MESSAGE_BYTES", 262144),
    maxTotalOutputBytes: envInt("RT_MAX_TOTAL_OUTPUT_BYTES", 2097152),
    maxTools: envInt("RT_MAX_TOOLS", 200),
    maxPagination: envInt("RT_MAX_PAGINATION_REQUESTS", 10),
    maxSchemaDepth: envInt("RT_MAX_SCHEMA_DEPTH", 12),
    maxTotalToolBytes: envInt("RT_MAX_TOTAL_TOOL_BYTES", 524288),
    maxDescriptionLength: 1000000,
  };

  const PREFERRED_PROTOCOL = "2025-06-18";
  const SUPPORTED_PROTOCOLS = new Set([
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
  ]);

  function walkRoot(rootPath, labelPrefix, files, totals) {
    const stack = [rootPath];
    while (stack.length > 0) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        totals.complete = false;
        continue;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        let st;
        try {
          st = fs.lstatSync(full);
        } catch {
          totals.complete = false;
          continue;
        }
        if (st.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!st.isFile() && !st.isSymbolicLink()) continue;
        const rel = path.relative(rootPath, full).split(path.sep).join("/");
        const key = labelPrefix + "/" + rel;
        const size = typeof st.size === "number" && st.size > 0 ? st.size : 0;
        const inoKey = String(st.dev) + ":" + String(st.ino);
        files.set(key, { size, mtimeMs: st.mtimeMs, inoKey });
        if (totals.seen.has(inoKey)) continue;
        totals.seen.add(inoKey);
        totals.apparent += size;
        if (typeof st.blocks === "number" && st.blocks >= 0) {
          totals.allocated += st.blocks * 512;
        } else {
          totals.allocatedComplete = false;
        }
      }
    }
  }

  function takeSnapshot() {
    const files = new Map();
    const totals = {
      apparent: 0,
      allocated: 0,
      allocatedComplete: true,
      seen: new Set(),
      complete: true,
    };
    walkRoot(PROJECT_DIR, "project", files, totals);
    walkRoot(HOME_DIR, "home", files, totals);
    walkRoot(WORKSPACE_DIR, "workspace", files, totals);
    return {
      files,
      apparentBytes: totals.apparent,
      allocatedBytes: totals.allocatedComplete ? totals.allocated : null,
      complete: totals.complete,
    };
  }

  function sumPrefix(snapshot, prefix) {
    let total = 0;
    const seen = new Set();
    for (const [key, info] of snapshot.files) {
      if (!key.startsWith(prefix)) continue;
      if (seen.has(info.inoKey)) continue;
      seen.add(info.inoKey);
      total += info.size;
    }
    return total;
  }

  function buildFilesystem(before, after, launched) {
    const beforeComplete = before.complete === true;
    const afterAvailable = launched && after !== null;
    const afterComplete = afterAvailable && after.complete === true;
    const created = [];
    const removed = [];
    let changedCount = 0;
    if (beforeComplete && afterComplete) {
      for (const [key, info] of after.files) {
        const prev = before.files.get(key);
        if (!prev) {
          created.push(key);
        } else if (prev.size !== info.size || prev.mtimeMs !== info.mtimeMs) {
          changedCount += 1;
        }
      }
      for (const key of before.files.keys()) {
        if (!after.files.has(key)) removed.push(key);
      }
      created.sort();
      removed.sort();
    }
    const homeSubdirs = [".cache", ".config", ".local", "tmp", ".npm"];
    const homeCacheDirectories = homeSubdirs.map((name) => {
      const prefix = "home/" + name + "/";
      const b = beforeComplete ? sumPrefix(before, prefix) : null;
      const a = afterComplete ? sumPrefix(after, prefix) : null;
      return {
        name,
        apparentBeforeBytes: b,
        apparentAfterBytes: a,
        deltaBytes: b !== null && a !== null ? a - b : null,
      };
    });
    const nodeBefore = beforeComplete ? sumPrefix(before, "project/node_modules/") : null;
    const nodeAfter = afterComplete ? sumPrefix(after, "project/node_modules/") : null;
    const homeBefore = beforeComplete ? sumPrefix(before, "home/") : null;
    const homeAfter = afterComplete ? sumPrefix(after, "home/") : null;
    const wsBefore = beforeComplete ? sumPrefix(before, "workspace/") : null;
    const wsAfter = afterComplete ? sumPrefix(after, "workspace/") : null;
    const postInstallApparentBytes = beforeComplete ? before.apparentBytes : null;
    const postStartupApparentBytes = afterComplete ? after.apparentBytes : null;
    const postInstallAllocatedBytes = beforeComplete ? before.allocatedBytes : null;
    const postStartupAllocatedBytes = afterComplete ? after.allocatedBytes : null;
    const notes = [
      "Apparent bytes sum regular-file and symlink sizes across project, isolated HOME and sandbox workspace; directory metadata is excluded.",
      "Hardlinked inodes are counted once. Allocated bytes use stat blocks x 512 when available and stay null otherwise.",
      "Instrumentation logs, the npm install cache and the probe script live outside measured roots and are not counted.",
    ];
    if (!launched) {
      notes.push("MCP process did not launch; post-startup filesystem metrics are unavailable rather than reported as unchanged.");
    }
    if (!beforeComplete || (launched && !afterComplete)) {
      notes.push("Filesystem snapshot was incomplete; affected totals, deltas and file counts are left null rather than undercounting.");
    }
    return {
      basis: "apparent-bytes-excluding-directories",
      measuredRoots: ["project", "home", "workspace"],
      excludedFromMeasurement: [
        "instrumentation logs and runtime client script",
        "npm install cache directory",
        "guest probe script",
      ],
      postInstallApparentBytes,
      postStartupApparentBytes,
      additionalRetainedApparentBytes:
        postInstallApparentBytes !== null && postStartupApparentBytes !== null
          ? postStartupApparentBytes - postInstallApparentBytes
          : null,
      postInstallAllocatedBytes,
      postStartupAllocatedBytes,
      additionalRetainedAllocatedBytes:
        postInstallAllocatedBytes !== null && postStartupAllocatedBytes !== null
          ? postStartupAllocatedBytes - postInstallAllocatedBytes
          : null,
      allocationMethod:
        postInstallAllocatedBytes !== null && postStartupAllocatedBytes !== null
          ? "stat-blocks-512"
          : null,
      nodeModules: {
        apparentBeforeBytes: nodeBefore,
        apparentAfterBytes: nodeAfter,
        deltaBytes: nodeBefore !== null && nodeAfter !== null ? nodeAfter - nodeBefore : null,
      },
      homeDirectory: {
        apparentBeforeBytes: homeBefore,
        apparentAfterBytes: homeAfter,
        deltaBytes: homeBefore !== null && homeAfter !== null ? homeAfter - homeBefore : null,
      },
      workspace: {
        apparentBeforeBytes: wsBefore,
        apparentAfterBytes: wsAfter,
        deltaBytes: wsBefore !== null && wsAfter !== null ? wsAfter - wsBefore : null,
      },
      homeCacheDirectories,
      filesCreated: beforeComplete && afterComplete ? created.length : null,
      filesRemoved: beforeComplete && afterComplete ? removed.length : null,
      filesChanged: beforeComplete && afterComplete ? changedCount : null,
      createdPaths: beforeComplete && afterComplete ? created.slice(0, 20) : [],
      removedPaths: beforeComplete && afterComplete ? removed.slice(0, 20) : [],
      notes,
    };
  }

  function straceUnavailableNotes() {
    if (process.env.RT_STRACE_STATUS === "unusable") {
      return [
        "strace was present but could not trace a trivial guest Node process (ptrace may be unavailable); network observations are unavailable rather than zero.",
        "Network transfer bytes are not directly measured and are never inferred from disk growth.",
      ];
    }
    return [
      "strace was not available in the sandbox; network observations are unavailable rather than zero.",
      "Network transfer bytes are not directly measured and are never inferred from disk growth.",
    ];
  }

  function unavailableNetwork(notes) {
    return {
      available: false,
      method: "none",
      observedOutboundDestinations: [],
      dnsQueries: [],
      dnsQueryAttempts: null,
      connectionAttempts: null,
      successfulTcpConnections: null,
      networkTransferBytes: null,
      notes: notes || [
        "strace was not available in the sandbox; network observations are unavailable rather than zero.",
        "Network transfer bytes are not directly measured and are never inferred from disk growth.",
      ],
    };
  }

  /*__STRACE_PARSER__*/

  function parseStraceLog(logPath) {
    let text;
    try {
      const stat = fs.statSync(logPath);
      if (!stat.isFile() || stat.size > 1048576) throw new Error("log too large");
      text = fs.readFileSync(logPath, "utf8");
    } catch {
      return unavailableNetwork([
        "Network trace log was missing or unreadable; network observations are unavailable rather than zero.",
        "Network transfer bytes are not directly measured and are never inferred from disk growth.",
      ]);
    }
    const parsed = parseStraceText(text);
    return {
      available: true,
      method: "strace-connect-sendto",
      observedOutboundDestinations: parsed.observedOutboundDestinations,
      dnsQueries: parsed.dnsQueries,
      dnsQueryAttempts: parsed.dnsQueryAttempts,
      connectionAttempts: parsed.connectionAttempts,
      successfulTcpConnections: parsed.successfulTcpConnections,
      networkTransferBytes: null,
      notes: parsed.notes,
    };
  }

  function schemaDepth(value, maxDepth) {
    const stack = [{ value, depth: 1 }];
    let deepest = 0;
    while (stack.length > 0) {
      const item = stack.pop();
      const v = item.value;
      const d = item.depth;
      if (d > deepest) deepest = d;
      if (deepest > maxDepth) return maxDepth + 1;
      if (v && typeof v === "object") {
        if (Array.isArray(v)) {
          for (const child of v) stack.push({ value: child, depth: d + 1 });
        } else {
          for (const key of Object.keys(v)) stack.push({ value: v[key], depth: d + 1 });
        }
      }
    }
    return deepest;
  }

  function resolvePackageEntry() {
    const pkgDir = path.join(PROJECT_DIR, "node_modules", ...PKG.split("/"));
    let pj = null;
    let resolvedVersion = "unknown";
    try {
      pj = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
      if (pj && typeof pj.version === "string" && pj.version.trim()) {
        resolvedVersion = pj.version.trim().slice(0, 100);
      }
    } catch {
      return { resolvedVersion, error: "packageUnreadable" };
    }
    if (!pj || typeof pj !== "object") return { resolvedVersion, error: "packageUnreadable" };
    let rel = null;
    if (typeof pj.bin === "string") rel = pj.bin;
    else if (pj.bin && typeof pj.bin === "object" && typeof pj.bin[BIN_NAME] === "string") rel = pj.bin[BIN_NAME];
    if (typeof rel !== "string" || rel.trim().length === 0 || rel.indexOf("\u0000") !== -1) {
      return { resolvedVersion, error: "entrypointUnavailable" };
    }
    let pkgReal;
    try {
      pkgReal = fs.realpathSync(pkgDir);
    } catch {
      return { resolvedVersion, error: "entrypointUnavailable" };
    }
    const resolved = path.resolve(pkgDir, rel);
    if (resolved !== pkgDir && resolved.indexOf(pkgDir + path.sep) !== 0) {
      return { resolvedVersion, error: "entrypointOutsidePackage" };
    }
    let real;
    try {
      real = fs.realpathSync(resolved);
    } catch {
      return { resolvedVersion, error: "entrypointUnavailable" };
    }
    if (real !== pkgReal && real.indexOf(pkgReal + path.sep) !== 0) {
      return { resolvedVersion, error: "entrypointOutsidePackage" };
    }
    try {
      if (!fs.statSync(real).isFile()) return { resolvedVersion, error: "entrypointUnavailable" };
    } catch {
      return { resolvedVersion, error: "entrypointUnavailable" };
    }
    return { resolvedVersion, entryPath: real };
  }

  function baseMcp() {
    return {
      attempted: false,
      status: "error",
      serverInfo: { name: null, version: null, title: null },
      requestedProtocolVersion: PREFERRED_PROTOCOL,
      negotiatedProtocolVersion: null,
      protocolSupported: null,
      serverSupportedProtocolVersions: [],
      tools: [],
      toolsListCaptured: false,
      complete: false,
      truncated: false,
      paginationRequests: 0,
      nextCursorPresent: false,
      serverRequestsObserved: 0,
      stdoutNonJsonLines: 0,
      malformedJsonRpcMessages: 0,
      invalidToolsSkipped: 0,
      error: null,
      notes: [],
      startupMs: null,
      initializationMs: null,
    };
  }

  const baseline = takeSnapshot();
  const pkgInfo = resolvePackageEntry();
  const resolvedVersion = pkgInfo.resolvedVersion;
  const mcp = baseMcp();
  let network = unavailableNetwork();
  let child = null;
  let launched = false;

  if (!pkgInfo.entryPath) {
    mcp.error = pkgInfo.error || "entrypointUnavailable";
    mcp.notes.push("The documented MCP entrypoint could not be resolved inside the installed package.");
  } else {
    mcp.attempted = true;
    const serverArgs = decodeArgs(process.env.RT_ARGS_B64 || "");
    if (REQUIRES_DIR) serverArgs.push(WORKSPACE_DIR);
    const childEnv = {
      PATH: process.env.PATH || "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: HOME_DIR,
      XDG_CACHE_HOME: path.join(HOME_DIR, ".cache"),
      XDG_CONFIG_HOME: path.join(HOME_DIR, ".config"),
      XDG_DATA_HOME: path.join(HOME_DIR, ".local", "share"),
      TMPDIR: path.join(HOME_DIR, "tmp"),
      LANG: "C.UTF-8",
      NODE_NO_WARNINGS: "1",
    };
    if (process.env.SYSTEMROOT) childEnv.SYSTEMROOT = process.env.SYSTEMROOT;
    const useStrace = Boolean(STRACE_BIN) && process.platform !== "win32";
    const spawnCommand = useStrace ? STRACE_BIN : process.execPath;
    const spawnArgs = useStrace
      ? ["-f", "-e", "trace=socket,connect,sendto", "-o", STRACE_LOG, process.execPath, pkgInfo.entryPath, ...serverArgs]
      : [pkgInfo.entryPath, ...serverArgs];

    let exited = false;
    let shuttingDown = false;
    let spawnFailed = false;
    let totalTimedOut = false;
    let protocolError = null;
    let pendingOut = Buffer.alloc(0);
    let totalOutputBytes = 0;
    let nextId = 1;
    const pending = new Map();

    function killGroup(signal) {
      if (!child) return;
      if (process.platform === "win32") {
        try {
          spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
        } catch {}
        try { if (!exited) child.kill(signal); } catch {}
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch {
        try { if (!exited) child.kill(signal); } catch {}
      }
    }

    function groupAlive() {
      if (!child) return false;
      if (process.platform === "win32") return !exited;
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (err) {
        return Boolean(err && err.code === "EPERM");
      }
    }

    function rejectPending(code) {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        pending.delete(id);
        const err = new Error(code);
        err.code = code;
        entry.reject(err);
      }
    }

    function writeLine(obj) {
      if (!child || !child.stdin || child.stdin.destroyed || exited || spawnFailed) {
        const err = new Error("processExited");
        err.code = "processExited";
        throw err;
      }
      try {
        child.stdin.write(JSON.stringify(obj) + "\n");
      } catch {
        const err = new Error("writeFailed");
        err.code = "writeFailed";
        throw err;
      }
    }

    function handleMessage(msg) {
      if (typeof msg.method === "string") {
        if (Object.prototype.hasOwnProperty.call(msg, "id")) {
          mcp.serverRequestsObserved = Math.min(1000, mcp.serverRequestsObserved + 1);
          const reply = msg.method === "ping"
            ? { jsonrpc: "2.0", id: msg.id, result: {} }
            : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not supported by BootTax runtime probe" } };
          try { writeLine(reply); } catch {}
        }
        return;
      }
      if (Object.prototype.hasOwnProperty.call(msg, "id")) {
        const entry = pending.get(msg.id);
        if (!entry) {
          mcp.malformedJsonRpcMessages += 1;
          return;
        }
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error("rpcError");
          err.code = "rpcError";
          err.rpcData = msg.error && typeof msg.error === "object" ? msg.error.data : undefined;
          entry.reject(err);
        } else if (Object.prototype.hasOwnProperty.call(msg, "result")) {
          entry.resolve(msg.result);
        } else {
          mcp.malformedJsonRpcMessages = Math.min(10000, mcp.malformedJsonRpcMessages + 1);
          const err = new Error("malformedJsonRpc");
          err.code = "malformedJsonRpc";
          entry.reject(err);
        }
        return;
      }
      mcp.malformedJsonRpcMessages += 1;
    }

    function consumeLine(buffer) {
      let line = buffer.toString("utf8");
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.length === 0) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        mcp.stdoutNonJsonLines = Math.min(10000, mcp.stdoutNonJsonLines + 1);
        return;
      }
      if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0") {
        mcp.malformedJsonRpcMessages = Math.min(10000, mcp.malformedJsonRpcMessages + 1);
        return;
      }
      handleMessage(msg);
    }

    function onStdoutData(chunk) {
      totalOutputBytes += chunk.length;
      if (totalOutputBytes > budgets.maxTotalOutputBytes) {
        protocolError = "outputLimitExceeded";
        rejectPending("outputLimitExceeded");
        killGroup("SIGKILL");
        return;
      }
      pendingOut = pendingOut.length === 0 ? chunk : Buffer.concat([pendingOut, chunk]);
      while (true) {
        const idx = pendingOut.indexOf(10);
        if (idx === -1) {
          if (pendingOut.length > budgets.maxMessageBytes) {
            protocolError = "messageTooLarge";
            rejectPending("messageTooLarge");
            killGroup("SIGKILL");
          }
          break;
        }
        const lineBuf = pendingOut.subarray(0, idx);
        pendingOut = pendingOut.subarray(idx + 1);
        if (lineBuf.length > budgets.maxMessageBytes) {
          protocolError = "messageTooLarge";
          rejectPending("messageTooLarge");
          killGroup("SIGKILL");
          break;
        }
        consumeLine(lineBuf);
      }
    }

    function sendRequest(method, params, timeoutMs) {
      return new Promise((resolve, reject) => {
        if (!child || exited || spawnFailed) {
          const err = new Error("processExited");
          err.code = "processExited";
          reject(err);
          return;
        }
        const id = nextId;
        nextId += 1;
        const timer = setTimeout(() => {
          pending.delete(id);
          const err = new Error("requestTimeout");
          err.code = "requestTimeout";
          reject(err);
        }, Math.max(1, timeoutMs));
        pending.set(id, { resolve, reject, timer });
        try {
          writeLine({ jsonrpc: "2.0", id, method, params: params || {} });
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          reject(err);
        }
      });
    }

    function mapErrorCode(err, fallback) {
      if (protocolError) return protocolError;
      if (totalTimedOut) return "totalTimeout";
      const code = err && typeof err === "object" && typeof err.code === "string" ? err.code : "";
      if (code === "requestTimeout" || code === "totalTimeout" || code === "processExited" || code === "malformedJsonRpc" || code === "writeFailed") return code;
      if (code === "rpcError") return fallback;
      return fallback;
    }

    async function waitExit(ms) {
      if (exited) return true;
      return new Promise((resolve) => {
        let done = false;
        const timer = setTimeout(() => {
          if (!done) { done = true; resolve(false); }
        }, ms);
        child.once("exit", () => {
          if (!done) { done = true; clearTimeout(timer); resolve(true); }
        });
      });
    }

    async function runSession() {
      const spawnPromise = new Promise((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", (err) => {
          spawnFailed = true;
          exited = true;
          launched = false;
          const code = err && err.code === "ENOENT" ? "spawnUnavailable" : "spawnFailed";
          protocolError = protocolError || code;
          reject(new Error(code));
        });
      });
      child.on("error", () => {
        spawnFailed = true;
        exited = true;
        rejectPending(protocolError || "spawnFailed");
      });
      child.on("exit", () => {
        exited = true;
        if (!shuttingDown) rejectPending(protocolError || "processExited");
      });
      child.stdout.on("data", onStdoutData);
      child.stdout.on("error", () => {});
      child.stderr.on("data", (chunk) => {
        totalOutputBytes += chunk.length;
        if (totalOutputBytes > budgets.maxTotalOutputBytes) {
          protocolError = protocolError || "outputLimitExceeded";
          rejectPending(protocolError);
          killGroup("SIGKILL");
          try { child.stderr.destroy(); } catch {}
        }
      });
      child.stderr.on("error", () => {});
      child.stdin.on("error", () => {});

      const deadlineTimer = setTimeout(() => {
        totalTimedOut = true;
        rejectPending("totalTimeout");
        killGroup("SIGKILL");
      }, budgets.totalMs);
      const mcpDeadline = tLaunch + budgets.totalMs;

      try {
        await spawnPromise;
      } catch (err) {
        clearTimeout(deadlineTimer);
        launched = false;
        mcp.error = mapErrorCode(err, "spawnFailed");
        mcp.status = "error";
        return;
      }

      let initResult;
      const tReq = Date.now();
      try {
        initResult = await sendRequest(
          "initialize",
          {
            protocolVersion: PREFERRED_PROTOCOL,
            capabilities: {},
            clientInfo: { name: "boottax-runtime-probe", version: "1.0.0" },
          },
          budgets.startupMs
        );
      } catch (err) {
        clearTimeout(deadlineTimer);
        if (err && err.code === "rpcError") {
          const data = err.rpcData;
          const listed = [];
          if (data && typeof data === "object" && Array.isArray(data.supported)) {
            for (const version of data.supported) {
              if (typeof version === "string" && /^\d{4}-\d{2}-\d{2}$/.test(version) && listed.indexOf(version) === -1) {
                listed.push(version);
              }
              if (listed.length >= 5) break;
            }
          }
          mcp.serverSupportedProtocolVersions = listed;
          const mutuallySupported = listed.some(function (version) { return SUPPORTED_PROTOCOLS.has(version); });
          mcp.error = listed.length > 0 && !mutuallySupported ? "protocolEraUnsupported" : "initializeFailed";
          mcp.status = "error";
          if (mcp.error === "protocolEraUnsupported") {
            mcp.notes.push("Server rejected initialize and listed only protocol versions this handshake-based probe does not support.");
          }
          return;
        }
        const code = mapErrorCode(err, "initializeFailed");
        mcp.error = code;
        mcp.status = code === "requestTimeout" || code === "totalTimeout" ? "timeout" : "error";
        return;
      }
      const tRes = Date.now();
      mcp.startupMs = Math.max(0, tRes - tLaunch);
      mcp.initializationMs = Math.max(0, tRes - tReq);
      if (!initResult || typeof initResult !== "object" || Array.isArray(initResult)) {
        clearTimeout(deadlineTimer);
        mcp.error = "invalidInitializeResult";
        mcp.status = "error";
        return;
      }
      const pv = initResult.protocolVersion;
      if (typeof pv === "string" && pv.length <= 40) {
        mcp.negotiatedProtocolVersion = pv;
        mcp.protocolSupported = SUPPORTED_PROTOCOLS.has(pv);
      } else {
        mcp.protocolSupported = false;
      }
      if (!mcp.protocolSupported) {
        clearTimeout(deadlineTimer);
        mcp.error = "unsupportedProtocolVersion";
        mcp.status = "error";
        mcp.notes.push("Server returned a missing or unsupported MCP protocol version.");
        return;
      }
      const info = initResult.serverInfo;
      if (info && typeof info === "object" && !Array.isArray(info)) {
        if (typeof info.name === "string") mcp.serverInfo.name = info.name.slice(0, 200);
        if (typeof info.version === "string") mcp.serverInfo.version = info.version.slice(0, 100);
        if (typeof info.title === "string") mcp.serverInfo.title = info.title.slice(0, 200);
      }
      try {
        writeLine({ jsonrpc: "2.0", method: "notifications/initialized" });
      } catch (err) {
        clearTimeout(deadlineTimer);
        mcp.error = mapErrorCode(err, "writeFailed");
        mcp.status = "error";
        return;
      }

      let cursor = null;
      const seenCursors = new Set();
      let complete = true;
      let totalToolBytes = 0;
      while (true) {
        if (mcp.paginationRequests >= budgets.maxPagination) {
          complete = false;
          mcp.truncated = true;
          mcp.notes.push("Maximum tools/list pagination request count reached.");
          break;
        }
        const remaining = mcpDeadline - Date.now();
        if (remaining <= 0) {
          totalTimedOut = true;
          mcp.error = "totalTimeout";
          mcp.status = "timeout";
          complete = false;
          break;
        }
        const requestBudget = Math.min(budgets.requestMs, remaining);
        mcp.paginationRequests += 1;
        let page;
        try {
          page = await sendRequest("tools/list", cursor ? { cursor } : {}, requestBudget);
        } catch (err) {
          const code = mapErrorCode(err, "toolsListError");
          mcp.error = code;
          mcp.status = code === "requestTimeout" || code === "totalTimeout" ? "timeout" : "error";
          complete = false;
          break;
        }
        if (!page || typeof page !== "object" || Array.isArray(page) || !Array.isArray(page.tools)) {
          mcp.error = "invalidToolsList";
          mcp.status = "error";
          complete = false;
          break;
        }
        mcp.toolsListCaptured = true;
        let stop = false;
        for (const tool of page.tools) {
          if (mcp.tools.length >= budgets.maxTools) {
            mcp.truncated = true;
            complete = false;
            mcp.notes.push("Maximum tool count reached; remaining tools were not captured.");
            stop = true;
            break;
          }
          if (!tool || typeof tool !== "object" || Array.isArray(tool)) {
            mcp.invalidToolsSkipped += 1;
            complete = false;
            continue;
          }
          const rawName = typeof tool.name === "string" ? tool.name : "";
        if (rawName.trim().length === 0 || rawName.length > 200 || /[\u0000-\u001f\u007f]/.test(rawName)) {
          mcp.invalidToolsSkipped += 1;
          complete = false;
          continue;
        }
        if (!tool.inputSchema || typeof tool.inputSchema !== "object" || Array.isArray(tool.inputSchema)) {
          mcp.invalidToolsSkipped += 1;
          complete = false;
          mcp.notes.push("Tool with missing or malformed inputSchema was skipped.");
          continue;
        }
        let rawJson;
          try {
            rawJson = JSON.stringify(tool);
          } catch {
            mcp.invalidToolsSkipped += 1;
            complete = false;
            continue;
          }
          if (typeof rawJson !== "string") {
            mcp.invalidToolsSkipped += 1;
            complete = false;
            continue;
          }
          const serializedBytes = Buffer.byteLength(rawJson, "utf8");
          if (totalToolBytes + serializedBytes > budgets.maxTotalToolBytes) {
            mcp.truncated = true;
            complete = false;
            mcp.notes.push("Maximum total tool-definition byte size reached.");
            stop = true;
            break;
          }
          let schemaBytes = 0;
          let depth = 0;
          if (tool.inputSchema !== undefined && tool.inputSchema !== null) {
            try {
              const schemaJson = JSON.stringify(tool.inputSchema);
              if (typeof schemaJson === "string") schemaBytes = Buffer.byteLength(schemaJson, "utf8");
            } catch {}
            depth = schemaDepth(tool.inputSchema, budgets.maxSchemaDepth);
          }
          const schemaTruncated = depth > budgets.maxSchemaDepth;
          if (schemaTruncated) {
            mcp.truncated = true;
            complete = false;
            mcp.notes.push("Input schema nesting limit exceeded.");
          }
          const rawDescriptionLength = typeof tool.description === "string" ? tool.description.length : 0;
          const descriptionLength = Math.min(rawDescriptionLength, budgets.maxDescriptionLength);
          const descriptionTruncated = rawDescriptionLength > budgets.maxDescriptionLength;
          if (descriptionTruncated) {
            mcp.truncated = true;
            complete = false;
            mcp.notes.push("Description length limit exceeded; only the bounded length is recorded.");
          }
          mcp.tools.push({
            name: rawName,
            descriptionLength,
            descriptionTruncated,
            inputSchemaBytes: schemaBytes,
            serializedBytes,
            schemaDepth: Math.min(depth, budgets.maxSchemaDepth + 1),
            schemaTruncated,
          });
          totalToolBytes += serializedBytes;
        }
        if (stop) break;
        const nextCursor = page.nextCursor;
        if (nextCursor === undefined || nextCursor === null) break;
        if (typeof nextCursor !== "string" || nextCursor.length === 0) {
          complete = false;
          mcp.notes.push("Invalid pagination cursor value returned; stopped discovery.");
          break;
        }
        mcp.nextCursorPresent = true;
        if (nextCursor.length > 1024) {
          mcp.truncated = true;
          complete = false;
          mcp.notes.push("Pagination cursor length limit exceeded.");
          break;
        }
        if (seenCursors.has(nextCursor)) {
          complete = false;
          mcp.notes.push("Repeated pagination cursor returned; stopped instead of looping.");
          break;
        }
        seenCursors.add(nextCursor);
        cursor = nextCursor;
        continue;
      }
      clearTimeout(deadlineTimer);
      mcp.complete = complete && !mcp.error && !mcp.truncated && !protocolError;
      if (protocolError && !mcp.error) mcp.error = protocolError;
      if (mcp.complete) mcp.status = "complete";
      else if (!mcp.error && mcp.status !== "timeout") mcp.status = "partial";
    }

    const tLaunch = Date.now();
    try {
      child = spawn(spawnCommand, spawnArgs, {
        cwd: WORKSPACE_DIR,
        env: childEnv,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      spawnFailed = true;
      exited = true;
    }
    if (spawnFailed) {
      mcp.error = protocolError || "spawnFailed";
      mcp.status = "error";
      launched = false;
    } else {
      launched = true;
      try {
        await runSession();
      } catch (err) {
        mcp.error = mapErrorCode(err, "mcpError");
        mcp.status = "error";
      } finally {
        shuttingDown = true;
        try { if (child && child.stdin) child.stdin.end(); } catch {}
        if (process.platform === "win32") {
          await waitExit(200);
          killGroup("SIGKILL");
          await waitExit(300);
          if (!exited) await waitExit(200);
        } else {
          await waitExit(200);
          if (groupAlive()) killGroup("SIGTERM");
          const gracefulUntil = Date.now() + 300;
          while (Date.now() < gracefulUntil && (groupAlive() || !exited)) {
            await new Promise((r) => setTimeout(r, 25));
          }
          if (groupAlive() || !exited) {
            killGroup("SIGKILL");
            const killUntil = Date.now() + 500;
            while (Date.now() < killUntil && groupAlive()) {
              await new Promise((r) => setTimeout(r, 25));
            }
          }
          if (!exited) await waitExit(150);
        }
        try { if (child && child.stdout) child.stdout.destroy(); } catch {}
        try { if (child && child.stderr) child.stderr.destroy(); } catch {}
      }
    }
    if (useStrace && STRACE_LOG) {
      try { await new Promise((r) => setTimeout(r, 30)); } catch {}
      network = parseStraceLog(STRACE_LOG);
    } else {
      network = unavailableNetwork(straceUnavailableNotes());
    }
  }

  const after = launched ? takeSnapshot() : null;
  const filesystem = buildFilesystem(baseline, after, launched);
  writePayload({
    resolvedVersion,
    filesystem,
    network,
    mcp,
  });
}

main().catch(() => {
  fatal("INTERNAL");
});

process.on("beforeExit", function () {
  if (!outputWritten) {
    fatal("NO_PAYLOAD");
  }
});
`;

export const MCP_GUEST_CLIENT_SOURCE = GUEST_BODY.replace(
  "/*__STRACE_PARSER__*/",
  STRACE_PARSER_SOURCE
);
