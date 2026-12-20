import { isIP } from "node:net";
import type { HookNetwork, InstallHook } from "./types";

// This file is written outside node_modules and preloaded only by npm lifecycle
// children. No HTTP bodies, URLs, arguments, headers or environment dumps.
export const HOOK_OBSERVER = String.raw`
const { channel } = require("node:diagnostics_channel");
const fs = require("node:fs");
const pkg = process.env.npm_package_name;
const hook = process.env.npm_lifecycle_event;
if (pkg && pkg.length <= 214 && ["preinstall","install","postinstall"].includes(hook)) {
  const file = __dirname + "/hook-events.ndjson";
  const observed = new Set();
  function record(remote) {
    if (observed.size >= 21 || observed.has(remote)) return;
    observed.add(remote);
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.size >= 32768) return;
      fs.appendFileSync(file, JSON.stringify({pkg, hook, remote}) + "\n", {
        flag: fs.constants.O_APPEND | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
      });
    } catch {}
  }
  record(null);
  channel("net.client.socket").subscribe(({socket}) => {
    socket.once("connect", () => {
      if (socket.remoteAddress && socket.remotePort) record([socket.remoteAddress, socket.remotePort]);
    });
  });
}
`;

export const HOOK_SETUP = [
  "cat > hook-observer.cjs <<'BOOTTAX_HOOK_EOF'",
  HOOK_OBSERVER,
  "BOOTTAX_HOOK_EOF",
  ": > hook-events.ndjson",
  'export npm_config_node_options="--require=$WORKDIR/hook-observer.cjs"',
];

// Keep guest reads bounded and reject symlinks. All guest data remains untrusted.
export const HOOK_COLLECT = String.raw`
let hookEvents;
try {
  const file = "hook-events.ndjson";
  if (fs.lstatSync(file).isFile()) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const buf = Buffer.alloc(32768);
    const size = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    hookEvents = [];
    for (const line of buf.toString("utf8", 0, size).split("\n").slice(0, 256)) {
      if (!line) continue;
      try { hookEvents.push(JSON.parse(line)); } catch {}
    }
  }
} catch {}
`;

export function parseHookNetwork(events: unknown, declarations: InstallHook[]): HookNetwork | undefined {
  if (!Array.isArray(events)) return undefined;
  const hooks = new Map<string, HookNetwork["hooks"][number]>();
  let count = 0;
  for (const row of events.slice(0, 256)) {
    if (!row || typeof row !== "object") continue;
    const { pkg, hook, remote } = row;
    if (typeof pkg !== "string" || pkg.length > 214 ||
        !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(pkg) ||
        !["preinstall", "install", "postinstall"].includes(hook) ||
        !declarations.some(d => d.pkg === pkg && d.hook === hook)) continue;
    const key = pkg + ":" + hook;
    if (remote === null) {
      if (!hooks.has(key)) hooks.set(key, { pkg, hook, endpoints: [] });
      continue;
    }
    const item = hooks.get(key);
    if (!item || !Array.isArray(remote) || remote.length !== 2 || count >= 20) continue;
    const [ip, port] = remote;
    if (typeof ip !== "string" || ip.length > 45 || ip.includes("%") || !isIP(ip) ||
        !Number.isInteger(port) || port < 1 || port > 65535) continue;
    const endpoint = isIP(ip) === 6 ? "[" + ip + "]:" + port : ip + ":" + port;
    if (item.endpoints.includes(endpoint)) continue;
    item.endpoints.push(endpoint);
    count++;
  }
  return { method: "node-tcp", hooks: Array.from(hooks.values()) };
}
