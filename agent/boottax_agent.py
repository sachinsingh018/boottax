# agent/boottax_agent.py
#
# Fetch.ai Agentverse Hosted Blank Agent (AgentChatProtocol 0.3.0).
#
# Hosted-runtime constraints honored here:
#   * bare `Agent()` — Agentverse injects name/seed/endpoint/storage
#   * no `agent.run()` block — the hosted runtime owns the event loop
#   * canonical `uagents_core.contrib.protocols.chat` imports
#   * blocking `requests` calls wrapped in `asyncio.to_thread`
#   * `publish_manifest=True` so ASI:One can discover the chat protocol
#
# Required Agentverse Dashboard -> Build -> Agent Settings secret:
#   BOOTTAX_AGENT_SECRET  (sent as the `x-boottax-agent-secret` header)
# Optional overrides:
#   BOOTTAX_API_URL   (defaults to the production /api/profile endpoint; MUST be
#                      set explicitly — and over https, except loopback dev
#                      hosts — whenever BOOTTAX_AGENT_SECRET is configured)
#   BOOTTAX_SITE_URL  (defaults to the public site used for receipt permalinks)

from __future__ import annotations

import asyncio
import ipaddress
import os
import re
from datetime import datetime, timezone
from typing import NamedTuple
from urllib.parse import urlsplit
from uuid import uuid4

import requests
from uagents import Agent, Context, Protocol
from uagents_core.contrib.protocols.chat import (
    ChatAcknowledgement,
    ChatMessage,
    EndSessionContent,
    StartSessionContent,
    TextContent,
    chat_protocol_spec,
)

DEFAULT_API_URL = "https://boottax.vercel.app/api/profile"
DEFAULT_SITE_URL = "https://boottax.vercel.app"

# Connect and read ceilings: the profiler itself may run for up to 60s, so a
# single short socket timeout would abort legitimate heavy installs.
CONNECT_TIMEOUT_S = 5
READ_TIMEOUT_S = 45

MAX_ERROR_CHARS = 240
MAX_DEP_LINES = 5

NPM_SCOPED_RE = re.compile(
    r"@[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}"
    r"/[a-zA-Z0-9][a-zA-Z0-9._-]{0,213}"
    r"(?:@(?:latest|next|beta|canary|rc"
    r"|\d+\.\d+\.\d+(?:-[a-zA-Z0-9][a-zA-Z0-9.-]{0,40})?))?",
    re.IGNORECASE,
)
NPM_PINNED_RE = re.compile(
    r"\b[a-zA-Z0-9][a-zA-Z0-9._-]{0,213}"
    r"@(?:latest|next|beta|canary|rc"
    r"|\d+\.\d+\.\d+(?:-[a-zA-Z0-9][a-zA-Z0-9.-]{0,40})?)\b",
    re.IGNORECASE,
)
PYPI_PINNED_RE = re.compile(
    r"\b[a-zA-Z0-9][a-zA-Z0-9._-]{0,126}"
    r"==\d+(?:\.\d+){0,3}(?:(?:a|b|rc|post|dev)\d+)?(?:\.post\d+)?(?:\.dev\d+)?\b",
    re.IGNORECASE,
)
BARE_TOKEN_RE = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,213}")

# `npx -y @playwright/mcp`, `npm i -g typescript`, `uvx ruff`, `pip install requests==2.32.3`
INSTALL_CMD_RE = re.compile(
    r"\b(?:"
    r"npx"
    r"|npm\s+(?:i|install|add)"
    r"|pnpm\s+(?:add|dlx)"
    r"|yarn\s+add"
    r"|bunx"
    r"|uvx"
    r"|uv\s+(?:pip|tool)\s+install"
    r"|pip3?\s+install"
    r")\b(?P<rest>[^\n]*)",
    re.IGNORECASE,
)
PYPI_CMD_RE = re.compile(r"\b(?:uvx|uv\s+(?:pip|tool)\s+install|pip3?\s+install)\b", re.IGNORECASE)
PYPI_HINT_RE = re.compile(r"\b(?:pypi|python|pip3?|uv|uvx)\b", re.IGNORECASE)
URL_RE = re.compile(r"\b(?:https?|git\+https?|ssh|file|github|gitlab|bitbucket|npm|jsr)://\S+", re.IGNORECASE)

# Prose and BootTax vocabulary. Real package names used in the documented
# examples (`express`, `zod`, `typescript`, `requests`, `ruff`, ...) are
# deliberately absent so every README example resolves to its package.
STOP_WORDS = frozenset(
    """
    a about actual add after all also an and any are as ask at audit average
    bloat boot boottax both by can check clean cleanroom cli cold compare cost
    could count counts deep dependency dependencies deps depth did disk do does
    each ecosystem every exact fast file files footprint for from full get give
    got has have heavy heaviest help hook hooks how i if in inspect install
    installed installs is it its just kb latency latest lifecycle light
    lightweight list local mb mcp me measure measured memory module modules most
    much my name need node_modules npm npx of on once only or package packages
    please postinstall preinstall profile profiling pypi python pip quick
    receipt receipts registry report run runs sandbox script scripts second
    seconds see send server servers show size sizes slow so some speed start
    startup take tax tell than that the their them then there this time times
    to tool tools total tree try unpacked use using uv uvx verdict version vs
    want was weight weights what when where which while who why will with would
    you your
    """.split()
)

agent = Agent()
chat_proto = Protocol(spec=chat_protocol_spec)


def _is_loopback_host(host: str) -> bool:
    """True for local development hosts (localhost, 127.0.0.0/8, ::1)."""
    name = (host or "").strip().strip("[]").lower()
    if not name:
        return False
    if name == "localhost" or name.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def _secret_transport_is_safe(url: str) -> bool:
    """The agent secret may only travel over https, except to a loopback dev host."""
    parts = urlsplit(url)
    return parts.scheme.lower() == "https" or _is_loopback_host(parts.hostname or "")


# Never logged, never echoed into chat replies.
AGENT_SECRET = os.environ.get("BOOTTAX_AGENT_SECRET", "").strip()


def _resolve_api_url() -> str:
    configured = os.environ.get("BOOTTAX_API_URL", "").strip()
    if configured and re.match(r"^https?://", configured, re.IGNORECASE):
        return configured
    # Never hand the shared secret to a default third-party domain: with a secret
    # configured, the endpoint must be set explicitly.
    if AGENT_SECRET:
        return ""
    return DEFAULT_API_URL


def _clean_site_url() -> str:
    configured = os.environ.get("BOOTTAX_SITE_URL", "").strip()
    if configured and re.match(r"^https?://", configured, re.IGNORECASE):
        return configured.rstrip("/")
    if API_URL.endswith("/api/profile"):
        return API_URL[: -len("/api/profile")].rstrip("/")
    return DEFAULT_SITE_URL


API_URL = _resolve_api_url()
SITE_URL = _clean_site_url()


class ParseResult(NamedTuple):
    ecosystem: str
    spec: str
    candidates: tuple[str, ...]


def _trim(token: str) -> str:
    """Drop sentence punctuation that the token regex may have absorbed."""
    return token.strip().strip("._-")


def _dedupe(tokens: list[str]) -> list[str]:
    seen: set[str] = set()
    unique: list[str] = []
    for token in tokens:
        key = token.lower()
        if key not in seen:
            seen.add(key)
            unique.append(token)
    return unique


def _spec_from_command(rest: str) -> str:
    for raw in rest.split():
        if raw.startswith("-"):
            continue
        scoped = NPM_SCOPED_RE.search(raw)
        if scoped:
            return _trim(scoped.group(0))
        pinned = PYPI_PINNED_RE.search(raw) or NPM_PINNED_RE.search(raw)
        if pinned:
            return _trim(pinned.group(0))
        bare = BARE_TOKEN_RE.fullmatch(_trim(raw))
        if bare:
            return bare.group(0)
    return ""


def parse_query(prompt: str) -> ParseResult:
    """Extract (ecosystem, package spec) from free-form chat text.

    Resolution order: explicit install command, scoped npm name, version-pinned
    name, then a single unambiguous bare package token.
    """
    text = URL_RE.sub(" ", prompt or "")

    command = INSTALL_CMD_RE.search(text)
    if command:
        spec = _spec_from_command(command.group("rest"))
        if spec:
            prefix = text[: command.start()]
            ecosystem = "pypi" if PYPI_CMD_RE.search(command.group(0)) else "npm"
            if ecosystem == "npm" and PYPI_HINT_RE.search(prefix) and "@" not in spec:
                ecosystem = "pypi"
            return ParseResult(ecosystem, spec, ())

    ecosystem = "pypi" if PYPI_HINT_RE.search(text) else "npm"

    scoped = NPM_SCOPED_RE.search(text)
    if scoped:
        return ParseResult("npm", _trim(scoped.group(0)), ())

    pypi_pinned = PYPI_PINNED_RE.search(text)
    if pypi_pinned:
        return ParseResult("pypi", _trim(pypi_pinned.group(0)), ())

    npm_pinned = NPM_PINNED_RE.search(text)
    if npm_pinned:
        return ParseResult("npm", _trim(npm_pinned.group(0)), ())

    candidates = _dedupe(
        [
            token
            for token in (_trim(raw) for raw in BARE_TOKEN_RE.findall(text))
            if len(token) >= 2
            and token.lower() not in STOP_WORDS
            and not re.fullmatch(r"[\d._-]+", token)
        ]
    )
    if len(candidates) == 1:
        return ParseResult(ecosystem, candidates[0], ())
    return ParseResult(ecosystem, "", tuple(candidates[:4]))


def call_boottax(ecosystem: str, pkg: str) -> tuple[int, dict | None]:
    """POST to /api/profile. Returns (HTTP status, parsed JSON body or None).

    Status 0 means the request was refused before any network call (missing or
    unsafe endpoint for the configured secret). Redirects are never followed:
    `requests` replays custom headers on a 3xx, so following one could leak
    `x-boottax-agent-secret` to the redirect target.
    """
    if not API_URL:
        return 0, None
    headers = {"Content-Type": "application/json"}
    if AGENT_SECRET:
        if not _secret_transport_is_safe(API_URL):
            # Refuse to transmit the secret over an untrusted transport.
            return 0, None
        headers["x-boottax-agent-secret"] = AGENT_SECRET
    resp = requests.post(
        API_URL,
        json={"ecosystem": ecosystem, "pkg": pkg},
        headers=headers,
        timeout=(CONNECT_TIMEOUT_S, READ_TIMEOUT_S),
        allow_redirects=False,
    )
    try:
        payload = resp.json()
    except ValueError:
        return resp.status_code, None
    return resp.status_code, payload if isinstance(payload, dict) else None


def _human_bytes(value: object) -> str:
    if not isinstance(value, (int, float)) or value < 0:
        return "unknown"
    if value < 1024:
        return f"{int(value)} B"
    if value < 1024 * 1024:
        return f"{value / 1024:.1f} KB"
    if value < 1024 ** 3:
        return f"{value / (1024 * 1024):.1f} MB"
    return f"{value / 1024 ** 3:.2f} GB"


def _human_ms(value: object) -> str:
    if not isinstance(value, (int, float)) or value < 0:
        return "unknown"
    if value < 1000:
        return f"{int(value)} ms"
    if value < 10_000:
        return f"{value / 1000:.2f} s"
    return f"{value / 1000:.1f} s"


def _error_reply(status: int, data: dict | None) -> str:
    if status == 0:
        detail = (
            "BootTax profiler endpoint is unusable for the configured agent secret. "
            "Set BOOTTAX_API_URL to an https endpoint in Agent Settings."
        )
    elif data is None:
        detail = f"BootTax returned HTTP {status} without a JSON receipt."
    else:
        error = data.get("error") if isinstance(data.get("error"), dict) else {}
        message = str(error.get("message") or "Unable to profile that package.").strip()
        retry = error.get("retryAfterSeconds")
        detail = message[:MAX_ERROR_CHARS]
        if isinstance(retry, int) and retry > 0:
            detail = f"{detail} Retry in {retry}s."
    return (
        f"**BootTax Error:** {detail}\n\n"
        "Try asking: `Profile @modelcontextprotocol/server-filesystem` or `Audit @playwright/mcp`."
    )


def format_receipt(data: dict) -> str:
    receipt = data.get("receipt")
    if not data.get("ok") or not isinstance(receipt, dict):
        return _error_reply(200, data)

    pkg = str(receipt.get("pkg") or "unknown")
    version = str(receipt.get("resolvedVersion") or "unknown")
    ecosystem = str(receipt.get("ecosystem") or "npm")
    status = str(receipt.get("status") or "MEASURED")
    verdict = str(receipt.get("verdict") or "UNKNOWN")
    receipt_id = str(receipt.get("id") or "")
    fallback = status == "TIMED_OUT_HEAVY"

    stamp = " [TIMED_OUT_HEAVY FALLBACK]" if fallback else ""
    dep_count = receipt.get("depCount")
    deps_label = (
        f"{dep_count}+ direct deps (registry baseline)"
        if fallback and isinstance(dep_count, int)
        else f"{dep_count if isinstance(dep_count, int) else 'unknown'}"
    )

    hooks = receipt.get("installHooks")
    hook_list = hooks if isinstance(hooks, list) else []
    if receipt.get("hasInstallScripts"):
        hooks_label = f"YES ({len(hook_list)})"
    else:
        hooks_label = "None"

    heavy = receipt.get("topHeavyDeps")
    dep_lines = []
    if isinstance(heavy, list):
        for dep in heavy[:MAX_DEP_LINES]:
            if not isinstance(dep, dict):
                continue
            share = dep.get("sharePct")
            share_text = f"{share:.1f}%" if isinstance(share, (int, float)) else "?"
            dep_lines.append(
                f"- `{dep.get('name', 'unknown')}`: {_human_bytes(dep.get('bytes'))} ({share_text})"
            )

    lines = [
        f"### BootTax Receipt: `{pkg}@{version}` ({ecosystem}){stamp}",
        f"- **Verdict:** {verdict} | **Disk:** {_human_bytes(receipt.get('diskBytes'))}"
        f" | **Deps:** {deps_label} | **Cold Install:** {_human_ms(receipt.get('installMs'))}",
        f"- **Lifecycle Install Hooks:** {hooks_label}",
    ]
    if dep_lines:
        lines.append("- **Heaviest Dependencies:**")
        lines.extend(dep_lines)
    if fallback:
        reason = receipt.get("fallbackReason")
        if isinstance(reason, str) and reason.strip():
            lines.append(f"- **Baseline Note:** {reason.strip()[:MAX_ERROR_CHARS]}")
    egress = receipt.get("egressHosts")
    if isinstance(egress, list):
        hosts = [
            host.strip()
            for host in egress[:5]
            if isinstance(host, str) and host.strip()
        ]
        if hosts:
            lines.append(f"- **Outbound Egress:** {', '.join(hosts)}")
    if receipt_id:
        lines.append(f"- **Full Thermal Receipt:** {SITE_URL}/r/{receipt_id}")
    return "\n".join(lines)


@chat_proto.on_message(ChatMessage)
async def handle_chat(ctx: Context, sender: str, msg: ChatMessage):
    await ctx.send(
        sender,
        ChatAcknowledgement(
            timestamp=datetime.now(timezone.utc),
            acknowledged_msg_id=msg.msg_id,
        ),
    )

    content = msg.content if isinstance(msg.content, list) else []
    user_text = " ".join(
        item.text for item in content if isinstance(item, TextContent)
    ).strip()

    if not user_text:
        if any(isinstance(item, StartSessionContent) for item in content):
            return
        reply = (
            "Send an npm or MCP package name (e.g. `@playwright/mcp` or `express`) "
            "to get a clean-room BootTax receipt."
        )
    else:
        parsed = parse_query(user_text)
        if not parsed.spec:
            if parsed.candidates:
                options = ", ".join(f"`{name}`" for name in parsed.candidates)
                reply = (
                    f"I found several possible packages ({options}). "
                    "Send exactly one package name for a receipt."
                )
            else:
                reply = (
                    "I couldn't detect a package name. Example: "
                    "`Check @modelcontextprotocol/server-filesystem` or `Audit zod`."
                )
        else:
            # Log the shape of the request only — never the prompt, headers, or secret.
            ctx.logger.info(
                f"BootTax request: ecosystem={parsed.ecosystem} spec_detected={bool(parsed.spec)}"
            )
            try:
                status, data = await asyncio.to_thread(
                    call_boottax, parsed.ecosystem, parsed.spec
                )
                reply = (
                    _error_reply(status, data)
                    if data is None or not data.get("ok")
                    else format_receipt(data)
                )
            except Exception as exc:  # noqa: BLE001 - chat must always get a reply
                ctx.logger.warning(
                    f"BootTax API call failed ({type(exc).__name__})"
                )
                reply = (
                    "**BootTax Timeout/Error:** Could not reach the clean-room profiler. "
                    "Please retry in a moment."
                )

    await ctx.send(
        sender,
        ChatMessage(
            timestamp=datetime.now(timezone.utc),
            msg_id=uuid4(),
            content=[
                TextContent(type="text", text=reply),
                EndSessionContent(type="end-session"),
            ],
        ),
    )


@chat_proto.on_message(ChatAcknowledgement)
async def handle_ack(ctx: Context, sender: str, msg: ChatAcknowledgement):
    pass


agent.include(chat_proto, publish_manifest=True)
