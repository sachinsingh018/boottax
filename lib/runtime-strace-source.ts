// lib/runtime-strace-source.ts
// Pure parser source injected into the guest runtime client and evaluated
// directly by fixture tests so the exact same code handles untrusted strace
// output (IPv4/IPv6, errno-bearing connect results and DNS sendto counts).
export const STRACE_PARSER_SOURCE = String.raw`function parseStraceText(text) {
  const socketTypes = new Map();
  const destinations = new Set();
  let attempts = 0;
  let successfulTcp = 0;
  let tcpUnresolved = false;
  let dnsAttempts = 0;

  function parseDest(body) {
    const portMatch = body.match(/sin6?_port=htons\((\d+)\)/);
    if (!portMatch) return null;
    const port = portMatch[1];
    const v4 = body.match(/sin_addr=inet_addr\("([^"]+)"\)/);
    if (v4) return { ip: v4[1], port };
    const v6 = body.match(/inet_pton\(AF_INET6,\s*"([^"]+)"/);
    if (v6) return { ip: v6[1], port };
    return null;
  }

  function isLocal(ip) {
    return ip === "127.0.0.1" || ip === "0.0.0.0" || ip === "::1" || ip === "::" || ip.indexOf("127.") === 0 || ip === "::ffff:127.0.0.1";
  }

  function formatDestination(ip, port) {
    return ip.indexOf(":") !== -1 ? "[" + ip + "]:" + port : ip + ":" + port;
  }

  const lines = text.split("\n");
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    let pid = "0";
    const prefix = line.match(/^(?:(\d+)\s+|\[pid\s+(\d+)\]\s+)(.*)$/);
    if (prefix && (prefix[1] || prefix[2])) {
      pid = prefix[1] || prefix[2];
      line = prefix[3];
    }
    if (line.indexOf("<unfinished ...>") !== -1) continue;
    const socketMatch = line.match(/^socket\(([^,]+),\s*([^,]+),/);
    if (socketMatch) {
      const ret = line.match(/=\s*(\d+)\s*$/);
      if (ret) {
        const kind = socketMatch[2];
        const type = kind.indexOf("SOCK_STREAM") !== -1 ? "tcp" : kind.indexOf("SOCK_DGRAM") !== -1 ? "udp" : "other";
        socketTypes.set(pid + ":" + ret[1], type);
      }
      continue;
    }
    const connectMatch = line.match(/^connect\((\d+),\s*\{(.*)\},\s*\d+\)\s*=\s*(.+)$/);
    if (connectMatch) {
      const fd = connectMatch[1];
      const dest = parseDest(connectMatch[2]);
      if (!dest || isLocal(dest.ip)) continue;
      const resultText = connectMatch[3].trim();
      const codeMatch = resultText.match(/^(-?\d+)/);
      const code = codeMatch ? Number(codeMatch[1]) : null;
      const inProgress = code === -1 && /\bEINPROGRESS\b/.test(resultText);
      attempts += 1;
      destinations.add(formatDestination(dest.ip, dest.port));
      const type = socketTypes.get(pid + ":" + fd) || "unknown";
      if (type === "tcp" || type === "unknown") {
        if (code === 0) {
          if (type === "tcp") successfulTcp += 1;
          else tcpUnresolved = true;
        } else if (inProgress) {
          tcpUnresolved = true;
        }
      }
      continue;
    }
    const sendtoMatch = line.match(/^sendto\(\d+,\s*.*\{(.*)\},\s*\d+\)\s*=\s*(.+)$/);
    if (sendtoMatch) {
      const dest = parseDest(sendtoMatch[1]);
      if (dest && !isLocal(dest.ip) && dest.port === "53") {
        dnsAttempts += 1;
        destinations.add(formatDestination(dest.ip, "53"));
      }
    }
  }

  const notes = [
    "Network observations come from strace socket/connect/sendto syscall traces around the MCP server process group.",
    "Observed outbound destinations include non-local connect attempts and DNS sendto destinations.",
    "DNS query names are not captured; dnsQueryAttempts counts sendto calls to port 53 only.",
    "Network transfer bytes are not directly measurable from syscall summaries and are never inferred from disk growth.",
  ];
  if (tcpUnresolved) {
    notes.push("At least one TCP connect was nonblocking or had an unknown socket type; successfulTcpConnections is left null rather than guessed.");
  }
  return {
    observedOutboundDestinations: Array.from(destinations).sort().slice(0, 20),
    dnsQueries: [],
    dnsQueryAttempts: dnsAttempts,
    connectionAttempts: attempts,
    successfulTcpConnections: tcpUnresolved ? null : successfulTcp,
    notes,
  };
}`;
