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
from urllib.parse import urlencode, urlsplit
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
DEFAULT_ADVICE_URL = "https://boottax.vercel.app/api/advice"
DEFAULT_RUNTIME_URL = "https://boottax.vercel.app/api/runtime"

# Connect and read ceilings: the profiler itself may run for up to 60s, so a
# single short socket timeout would abort legitimate heavy installs.
CONNECT_TIMEOUT_S = 5
READ_TIMEOUT_S = 45

# Advice reads are read-only cached lookups: keep them short and under a 20s
# overall chat reply budget.
ADVICE_CONNECT_TIMEOUT_S = 3
ADVICE_READ_TIMEOUT_S = 7
ADVICE_REPLY_BUDGET_S = 12.0

# Runtime reads are read-only GET lookups of already stored findings; the
# agent never triggers a runtime VM experiment or sends a POST request.
RUNTIME_CONNECT_TIMEOUT_S = 3
RUNTIME_READ_TIMEOUT_S = 7
RUNTIME_REPLY_BUDGET_S = 12.0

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

# Explicit advice forms only: no implicit parsing of arbitrary comparisons.
ADVICE_PKG_PATTERN = r"(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,99}/)?[A-Za-z0-9][A-Za-z0-9._-]{0,213}"
ADVICE_BUDGET_PATTERN = r"(?:\s+under\s+(?P<mb>\d+(?:\.\d+)?)\s*(?:mb|megabytes?))?"
COMPARE_ADVICE_RE = re.compile(
    rf"^\s*compare\s+(?:(?P<registry>pypi|npm):)?(?P<a>{ADVICE_PKG_PATTERN})"
    rf"\s+(?:vs\.?|versus)\s+(?P<b>{ADVICE_PKG_PATTERN})"
    rf"{ADVICE_BUDGET_PATTERN}\s*[?.!]*\s*$",
    re.IGNORECASE,
)
ALTERNATIVE_ADVICE_RE = re.compile(
    rf"^\s*(?:find|show|get|suggest)\s+(?:me\s+)?(?:a\s+)?(?:lighter|smaller)\s+"
    rf"(?:measured\s+)?(?:alternative|option|package)\s+(?:to|for)\s+"
    rf"(?:(?P<registry>pypi|npm):)?(?P<a>{ADVICE_PKG_PATTERN})"
    rf"{ADVICE_BUDGET_PATTERN}\s*[?.!]*\s*$",
    re.IGNORECASE,
)

RUNTIME_QUERY_RE = re.compile(
    r"^\s*(?:(?:show|get|summari[sz]e|read)\s+)?(?:the\s+)?runtime\s+"
    r"(?:tax\s+)?(?:report|summary|results?)\s+(?:for\s+)?"
    r"(?:receipt\s+)?(?P<id>[A-Za-z0-9_-]{8,24})\s*[?.!]*\s*$",
    re.IGNORECASE,
)

# Prose and BootTax vocabulary. Real package names used in the documented
# examples (`express`, `zod`, `typescript`, `requests`, `ruff`, ...) are
# deliberately absent so every README example resolves to its package.
STOP_WORDS = frozenset(
    """
    a about actual add after all also an and any are as ask at audit average
    alternatives alternative bloat boot boottax both by can check clean
    cleanroom cli cold compare cost could count counts deep dependency
    dependencies deps depth did disk do does each ecosystem every exact fast
    file files find footprint for from full get give got has have heavy
    heaviest hello help hey hi hook hooks how i if in inspect install
    installed installs is it its just kb latency latest lifecycle light
    lighter lightweight list local mb mcp me measure measured megabyte
    megabytes memory module modules most much my name need node_modules npm
    npx of on once only option options or package packages please
    postinstall preinstall profile profiling pypi python pip quick receipt
    receipts registry replacement report run runs sandbox script scripts
    second seconds see send server servers show size sizes slow smaller so
    some speed start startup suggest take tax tell than thank thanks that
    the their them then there this time times to tool tools total tree try
    under unpacked use using uv uvx verdict version versus vs want was
    weight weights what when where which while who why will with would you
    your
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


def _resolve_advice_url() -> str:
    # Always derive the fixed advice URL from trusted configured origin, never
    # from chat text.
    if API_URL.endswith("/api/profile"):
        return API_URL[: -len("/api/profile")] + "/api/advice"
    configured = os.environ.get("BOOTTAX_SITE_URL", "").strip()
    if configured and re.match(r"^https?://", configured, re.IGNORECASE):
        return configured.rstrip("/") + "/api/advice"
    return DEFAULT_ADVICE_URL


API_URL = _resolve_api_url()
SITE_URL = _clean_site_url()
ADVICE_URL = _resolve_advice_url()


def _resolve_runtime_url() -> str:
    if API_URL.endswith("/api/profile"):
        return API_URL[: -len("/api/profile")] + "/api/runtime"
    configured = os.environ.get("BOOTTAX_SITE_URL", "").strip()
    if configured and re.match(r"^https?://", configured, re.IGNORECASE):
        return configured.rstrip("/") + "/api/runtime"
    return DEFAULT_RUNTIME_URL


RUNTIME_URL = _resolve_runtime_url()


class ParseResult(NamedTuple):
    ecosystem: str
    spec: str
    candidates: tuple[str, ...]


class AdviceQuery(NamedTuple):
    kind: str
    ecosystem: str
    pkg: str
    against: str | None
    under_mb: str | None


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


AGENT_MENTION_RE = re.compile(
    r"(?:^|(?<=\s))<@?agent1q[a-z0-9]{20,}>[,:]?"
    r"|(?:^|(?<=\s))@?(?:agent1q[a-z0-9]{20,}|boottax-npm-receipt)\b[,:]?"
    r"|(?:^|(?<=\s))@boottax\b[,:]?",
    re.IGNORECASE,
)


def _strip_agent_mentions(prompt: str) -> str:
    """Remove ASI:One / Agentverse agent address or handle mentions from chat text."""
    return AGENT_MENTION_RE.sub(" ", prompt or "").strip()


def _trim_advice_token(token: str) -> str:
    """Strip only sentence punctuation; package names may validly end in - or _."""
    return (token or "").rstrip(".?!,;:").strip()


def parse_advice_query(prompt: str) -> AdviceQuery | None:
    """Match only explicit comparison/alternative advice forms.

    Returns None for normal profile prompts and malformed/ambiguous prose so
    existing parse_query paths stay intact.
    """
    text = URL_RE.sub(" ", _strip_agent_mentions(prompt)).strip()
    compare = COMPARE_ADVICE_RE.match(text)
    if compare:
        left = _trim_advice_token(compare.group("a"))
        right = _trim_advice_token(compare.group("b"))
        if left and right:
            return AdviceQuery("compare", (compare.group("registry") or "npm").lower(), left, right, compare.group("mb"))
    alternative = ALTERNATIVE_ADVICE_RE.match(text)
    if alternative:
        pkg = _trim_advice_token(alternative.group("a"))
        if pkg:
            return AdviceQuery(
                "alternative", (alternative.group("registry") or "npm").lower(), pkg, None, alternative.group("mb")
            )
    return None


def looks_like_advice_intent(prompt: str) -> bool:
    """Detect malformed explicit advice requests so we never profile package #1."""
    text = _strip_agent_mentions(prompt)
    if re.match(r"^\s*compare\b", text, re.IGNORECASE) and re.search(
        r"\b(?:vs\.?|versus|and|with)\b|&", text, re.IGNORECASE
    ):
        return True
    return bool(
        re.match(r"^\s*(?:find|show|get|suggest)\b", text, re.IGNORECASE)
        and re.search(
            r"\b(?:lighter|smaller)\b.*\b(?:alternative|option|package|library|equivalent|module|replacement)\b",
            text,
            re.IGNORECASE,
        )
    )


def parse_runtime_query(prompt: str) -> str | None:
    """Parse an explicit read-only runtime report query for one receipt ID."""
    match = RUNTIME_QUERY_RE.match(_strip_agent_mentions(prompt))
    if not match:
        return None
    return match.group("id")


def parse_query(prompt: str) -> ParseResult:
    """Extract (ecosystem, package spec) from free-form chat text.

    Resolution order: explicit install command, scoped npm name, version-pinned
    name, then a single unambiguous bare package token.
    """
    text = URL_RE.sub(" ", _strip_agent_mentions(prompt))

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


def call_advice(
    ecosystem: str,
    pkg: str,
    against: str | None = None,
    under_mb: str | None = None,
) -> tuple[int, dict | None]:
    """GET /api/advice with encoded query params. Never sends agent secrets."""
    if not ADVICE_URL:
        return 0, None
    params: list[tuple[str, str]] = [("ecosystem", ecosystem), ("pkg", pkg)]
    if against:
        params.append(("against", against))
    if under_mb:
        params.append(("underMB", under_mb))
    url = f"{ADVICE_URL}?{urlencode(params)}"
    resp = requests.get(
        url,
        headers={"Accept": "application/json"},
        timeout=(ADVICE_CONNECT_TIMEOUT_S, ADVICE_READ_TIMEOUT_S),
        allow_redirects=False,
    )
    try:
        payload = resp.json()
    except ValueError:
        return resp.status_code, None
    return resp.status_code, payload if isinstance(payload, dict) else None


def call_runtime(receipt_id: str) -> tuple[int, dict | None]:
    """GET /api/runtime for already measured findings. Never sends secrets or POSTs."""
    if not RUNTIME_URL:
        return 0, None
    url = f"{RUNTIME_URL}?{urlencode({'receiptId': receipt_id})}"
    resp = requests.get(
        url,
        headers={"Accept": "application/json"},
        timeout=(RUNTIME_CONNECT_TIMEOUT_S, RUNTIME_READ_TIMEOUT_S),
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


def format_receipt(data: dict, *, npx_requested: bool = False) -> str:
    receipt = data.get("receipt")
    if not data.get("ok") or not isinstance(receipt, dict):
        return _error_reply(200, data)

    pkg = str(receipt.get("pkg") or "unknown")
    version = str(receipt.get("resolvedVersion") or "unknown")
    ecosystem = str(receipt.get("ecosystem") or "unknown")
    status = str(receipt.get("status") or "UNKNOWN")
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
        f"### BootTax Receipt: `{_pkg_version(ecosystem, pkg, version)}` ({ecosystem}){stamp}",
        f"- **Verdict:** {verdict} | **Disk:** {_human_bytes(receipt.get('diskBytes'))}"
        f" | **Deps:** {deps_label} | **Cold Install:** {_human_ms(receipt.get('installMs'))}",
        f"- **Lifecycle Install Hooks:** {hooks_label}",
    ]
    tool_review = data.get("toolReview")
    command: str | None = None
    if isinstance(tool_review, dict):
        raw_cmd = tool_review.get("installCommand")
        if isinstance(raw_cmd, str) and raw_cmd.strip():
            command = raw_cmd

    exact_spec = _pkg_version(ecosystem, pkg, version)
    npm_pin = (
        ecosystem == "npm"
        and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?", version)
        and (NPM_SCOPED_RE.fullmatch(exact_spec) or NPM_PINNED_RE.fullmatch(exact_spec))
    )
    python_pin = ecosystem == "pypi" and PYPI_PINNED_RE.fullmatch(exact_spec)
    tiers = {"FEATHERWEIGHT", "MODERATE", "HEAVYWEIGHT", "CHONKY", "EXTREME"}
    if command is None and status == "MEASURED" and pkg != "unknown" and (npm_pin or python_pin) and verdict in tiers:
        command = f"npm install -- {exact_spec}" if npm_pin else f"python -m pip install {exact_spec}"

    if command is not None:
        lines.append(f"- **Review before running** · {verdict} footprint · hooks {hooks_label}")
        lines.append(f"- **Pinned command** `{command}`")
        lines.append("Footprint only. Review the hook declarations and dependencies before use. Transitive versions may change.")
    else:
        lines.append("Exact command withheld because a verified release measurement is unavailable.")
    if dep_lines:
        lines.append("- **Heaviest Dependencies:**")
        lines.extend(dep_lines)
    if fallback:
        reason = receipt.get("fallbackReason")
        if isinstance(reason, str) and reason.strip():
            lines.append(f"- **Baseline Note:** {reason.strip()[:MAX_ERROR_CHARS]}")
    trace = receipt.get("hookNetwork")
    if isinstance(trace, dict) and isinstance(trace.get("hooks"), list):
        for item in trace["hooks"][:25]:
            if not isinstance(item, dict) or not isinstance(item.get("endpoints"), list):
                continue
            if item["endpoints"]:
                endpoints = ", ".join(str(value) for value in item["endpoints"][:5])
                lines.append(f"- **Node TCP** `{item.get('pkg')}` {item.get('hook')} → {endpoints}")
    egress = receipt.get("egressHosts")
    if isinstance(egress, list):
        hosts = [
            host.strip()
            for host in egress[:5]
            if isinstance(host, str) and host.strip()
        ]
        if hosts:
            lines.append(f"- **Install DNS queries or connection attempts:** {', '.join(hosts)}")
    if receipt_id:
        lines.append(f"- **Full Thermal Receipt:** {SITE_URL}/r/{receipt_id}")
    return "\n".join(lines)


def _display_name(pkg: str) -> str:
    if not pkg or pkg.startswith("@"):
        return pkg
    return pkg[:1].upper() + pkg[1:]


def _pkg_version(ecosystem: str, pkg: object, version: object) -> str:
    join = "==" if ecosystem == "pypi" else "@"
    return f"{str(pkg or 'unknown')}{join}{str(version or 'unknown')}"


def _format_pct(value: float) -> str:
    if value > 0 and value < 0.05:
        return "<0.1%"
    return f"{value:.1f}%"


def _format_attribution(attribution: object) -> str | None:
    if not isinstance(attribution, dict):
        return None
    project = attribution.get("project")
    if not isinstance(project, str) or not project.strip():
        return None
    extras = []
    license_name = attribution.get("license")
    if isinstance(license_name, str) and license_name.strip():
        extras.append(license_name.strip())
    revision = attribution.get("upstreamRevision")
    if isinstance(revision, str) and revision.strip():
        extras.append(f"rev {revision.strip()[:7]}")
    links = []
    for key in ("repositoryUrl", "sourceUrl", "licenseUrl"):
        value = attribution.get(key)
        if isinstance(value, str) and value.startswith(("https://", "http://")):
            links.append(value)
    source_urls = attribution.get("sourceUrls")
    if isinstance(source_urls, dict):
        for value in source_urls.values():
            if isinstance(value, str) and value.startswith(("https://", "http://")):
                links.append(value)
    text = f"Source: {project.strip()}"
    if extras:
        text += f" ({' · '.join(extras)})"
    unique_links = list(dict.fromkeys(links))
    if unique_links:
        text += " — " + " · ".join(unique_links[:4])
    return text


NATIVE_KIND_LABELS = {
    "native": "Native API",
    "removal": "Remove dependency",
    "documented-non-package": "Non-package suggestion",
    "unverified-registry": "Not verified in npm",
    "feature-of-package": "Package feature",
}


def _format_native_lines(native_apis: object) -> list[str]:
    if not isinstance(native_apis, list):
        return []
    lines: list[str] = []
    for item in native_apis[:3]:
        if not isinstance(item, dict):
            continue
        name = item.get("name")
        if not isinstance(name, str) or not name.strip():
            continue
        kind = str(item.get("kind") or "native")
        kind_label = NATIVE_KIND_LABELS.get(kind, "Suggestion")
        detail = ""
        description = item.get("description")
        if isinstance(description, str) and description.strip():
            detail = f" — {description.strip()[:MAX_ERROR_CHARS]}"
        lines.append(f"- **{kind_label}:** `{name.strip()}`{detail}")
        caveat = item.get("caveat")
        if isinstance(caveat, str) and caveat.strip():
            lines.append(f"  - {caveat.strip()[:MAX_ERROR_CHARS]}")
    return lines


def _format_alternative_lines(
    alternatives: object,
    base: dict,
    primary_pkg: str | None,
) -> list[str]:
    if not isinstance(alternatives, list):
        return []
    ecosystem = str(base.get("ecosystem") or "npm")
    lines: list[str] = []
    for alt in alternatives[:3]:
        if not isinstance(alt, dict):
            continue
        pkg = alt.get("pkg")
        if not isinstance(pkg, str) or not pkg.strip():
            continue
        status = str(alt.get("status") or "missing")
        if status == "measured":
            candidate = alt.get("candidate")
            alt_delta = alt.get("delta")
            if not isinstance(candidate, dict) or not isinstance(alt_delta, dict):
                continue
            if primary_pkg and pkg == primary_pkg:
                continue
            cand_label = _pkg_version(
                str(candidate.get("ecosystem") or ecosystem), pkg, candidate.get("resolvedVersion")
            )
            saved = alt_delta.get("savedBytes")
            if isinstance(saved, (int, float)) and not isinstance(saved, bool):
                if saved > 0:
                    disk_phrase = (
                        f"{_human_bytes(saved)} smaller than baseline "
                        f"({_human_bytes(candidate.get('diskBytes'))})"
                    )
                elif saved < 0:
                    disk_phrase = (
                        f"{_human_bytes(abs(saved))} larger than baseline "
                        f"({_human_bytes(candidate.get('diskBytes'))}); no savings claim"
                    )
                else:
                    disk_phrase = "tied with baseline on disk size"
            else:
                disk_phrase = "disk delta unavailable"
            budget_note = ""
            budget_bytes = alt_delta.get("budgetBytes")
            candidate_fits = alt_delta.get("candidateFits")
            if isinstance(budget_bytes, (int, float)) and isinstance(
                candidate_fits, bool
            ):
                budget_note = (
                    f"; fits the {_human_bytes(budget_bytes)} limit"
                    if candidate_fits
                    else f"; exceeds the {_human_bytes(budget_bytes)} limit"
                )
            cand_id = candidate.get("id")
            evidence = (
                f" — {SITE_URL}/r/{cand_id}"
                if isinstance(cand_id, str) and cand_id
                else ""
            )
            lines.append(
                f"- **Alternative `{cand_label}`:** {disk_phrase}{budget_note}{evidence}"
            )
        elif status == "partial":
            lines.append(
                f"- **Alternative `{pkg}`:** cached receipt is a partial estimate "
                f"(timeout); no savings claim. Re-profile at {SITE_URL}/#profiler"
            )
        else:
            lines.append(
                f"- **Alternative `{pkg}`:** no cached measurement yet — profile at "
                f"{SITE_URL}/#profiler (nothing is run automatically)"
            )
        caveat = alt.get("caveat")
        if isinstance(caveat, str) and caveat.strip():
            lines.append(f"  - Migration caveat: {caveat.strip()[:MAX_ERROR_CHARS]}")
        attribution_line = _format_attribution(alt.get("attribution"))
        if attribution_line:
            lines.append(f"  - {attribution_line}")
    return lines


def format_advice(
    status: int, data: dict | None, query: AdviceQuery | None = None
) -> str:
    if status == 0:
        return (
            "**BootTax Advice Error:** The advice endpoint is not configured. "
            "Use `Profile <package>` instead; nothing was profiled."
        )
    if data is None:
        return (
            "**BootTax Advice Error:** The comparison service did not return JSON. "
            "Nothing was profiled; please retry in a moment."
        )
    state = str(data.get("state") or "invalid")
    if state == "invalid":
        return (
            "**BootTax Advice:** That comparison is not supported. Only reviewed "
            "pairs are compared (for example `Compare zod vs valibot under 3 MB` "
            "or `Find a lighter alternative to zod`). Nothing was profiled."
        )
    if state == "unavailable":
        return (
            "**BootTax Advice:** The comparison service is temporarily unavailable. "
            "Please retry in a moment; nothing was profiled."
        )
    if state == "unsupported":
        pkg = query.pkg if query else "that package"
        return (
            f"**BootTax Advice:** No reviewed lighter alternative or verified manifest "
            f"alternative is available for `{pkg}`. You can profile it with `Profile {pkg}`."
        )
    if state == "native":
        base = data.get("base") if isinstance(data.get("base"), dict) else None
        base_label = (
            _pkg_version(
                str(base.get("ecosystem") or "npm"),
                base.get("pkg"),
                base.get("resolvedVersion"),
            )
            if base
            else "this package"
        )
        lines = [
            f"### BootTax Native Alternative Suggestions: `{base_label}`",
            "No verified npm package alternative was found in the offline manifest; these are native or non-package suggestions only. No npm package is installed and no disk savings are calculated.",
        ]
        native_lines = _format_native_lines(data.get("nativeApis"))
        if native_lines:
            lines.extend(native_lines)
        attribution_line = _format_attribution(data.get("attribution"))
        if attribution_line:
            lines.append(f"- **Attribution:** {attribution_line}")
        return "\n".join(lines)
    if state == "partial":
        base = data.get("base") if isinstance(data.get("base"), dict) else None
        lines = [
            "**BootTax Advice:** A complete measured comparison is not available yet "
            "because one side is a partial estimate (timeout). No winner is claimed. "
            "Retry later."
        ]
        if base:
            alt_lines = _format_alternative_lines(
                data.get("alternatives"), base, None
            )
            if alt_lines:
                lines.append("")
                lines.extend(alt_lines)
        native_lines = _format_native_lines(data.get("nativeApis"))
        if native_lines:
            lines.append("")
            lines.extend(native_lines)
        attribution_line = _format_attribution(data.get("attribution"))
        if attribution_line:
            lines.append(f"- **Attribution:** {attribution_line}")
        return "\n".join(lines)
    if state == "missing":
        missing = data.get("missingPkg")
        missing_text = (
            str(missing)
            if isinstance(missing, str) and missing.strip()
            else "the partner package"
        )
        base = data.get("base") if isinstance(data.get("base"), dict) else None
        lines = [
            f"**BootTax Advice:** No cached measurement for `{missing_text}` yet. "
            f"Profile it at {SITE_URL}/#profiler and ask again — nothing was profiled automatically."
        ]
        if base and isinstance(base.get("id"), str) and base.get("id"):
            lines.append(f"Baseline receipt: {SITE_URL}/r/{base['id']}")
        if base:
            alt_lines = _format_alternative_lines(
                data.get("alternatives"), base, None
            )
            if alt_lines:
                lines.append("")
                lines.append("**Alternatives:**")
                lines.extend(alt_lines)
        native_lines = _format_native_lines(data.get("nativeApis"))
        if native_lines:
            lines.append("")
            lines.extend(native_lines)
        attribution_line = _format_attribution(data.get("attribution"))
        if attribution_line:
            lines.append(f"- **Attribution:** {attribution_line}")
        return "\n".join(lines)
    if state != "ready":
        return (
            "**BootTax Advice Error:** Unexpected comparison response. Nothing was "
            "profiled; retry in a moment."
        )

    base = data.get("base") if isinstance(data.get("base"), dict) else None
    candidate = (
        data.get("candidate") if isinstance(data.get("candidate"), dict) else None
    )
    delta = data.get("delta") if isinstance(data.get("delta"), dict) else None
    if not base or not candidate or not delta:
        return (
            "**BootTax Advice Error:** Comparison data was incomplete. Nothing was "
            "profiled; retry in a moment."
        )

    ecosystem = str(base.get("ecosystem") or "npm")
    base_pkg = str(base.get("pkg") or "unknown")
    cand_pkg = str(candidate.get("pkg") or "unknown")
    base_label = _pkg_version(ecosystem, base_pkg, base.get("resolvedVersion"))
    cand_label = _pkg_version(str(candidate.get("ecosystem") or ecosystem), cand_pkg, candidate.get("resolvedVersion"))
    base_disp = _display_name(base_pkg)
    cand_disp = _display_name(cand_pkg)

    lines = [f"### BootTax Advice: `{base_label}` vs `{cand_label}`"]
    lines.append(
        f"- **Installed disk:** `{base_pkg}` {_human_bytes(base.get('diskBytes'))} · "
        f"`{cand_pkg}` {_human_bytes(candidate.get('diskBytes'))}"
    )

    saved = delta.get("savedBytes")
    saved_pct = delta.get("savedPct")
    if isinstance(saved, (int, float)) and not isinstance(saved, bool):
        if saved > 0:
            pct = (
                _format_pct(float(saved_pct))
                if isinstance(saved_pct, (int, float))
                else "unknown"
            )
            disk_line = f"`{cand_pkg}` is {_human_bytes(saved)} smaller on disk ({pct})."
        elif saved < 0:
            pct = (
                _format_pct(abs(float(saved_pct)))
                if isinstance(saved_pct, (int, float))
                else "unknown"
            )
            disk_line = (
                f"`{cand_pkg}` is {_human_bytes(abs(saved))} larger on disk than "
                f"`{base_pkg}` ({pct} larger than baseline); "
                f"`{base_pkg}` is already smaller with no savings to claim."
            )
        else:
            disk_line = "Installed disk size is tied."
        lines.append(f"- **Disk delta:** {disk_line}")

    budget = data.get("budget") if isinstance(data.get("budget"), dict) else None
    if budget:
        under = budget.get("underBytes")
        limit_text = (
            _human_bytes(under)
            if isinstance(under, (int, float)) and not isinstance(under, bool)
            else "the requested limit"
        )
        base_fits = budget.get("baseFits") is True
        cand_fits = budget.get("candidateFits") is True
        winner = str(budget.get("winner") or delta.get("winner") or "none")
        # Count all measured alternatives that fit so "Only X" is only claimed
        # when the evidence truly supports a single fitting option.
        measured_alt_fits: list[str] = []
        alternatives_obj = data.get("alternatives")
        if isinstance(alternatives_obj, list):
            for alt in alternatives_obj:
                if (
                    isinstance(alt, dict)
                    and alt.get("status") == "measured"
                    and isinstance(alt.get("pkg"), str)
                    and isinstance(alt.get("delta"), dict)
                    and alt["delta"].get("candidateFits") is True
                ):
                    measured_alt_fits.append(alt["pkg"])
        fit_displays: list[str] = []
        if base_fits:
            fit_displays.append(base_disp)
        if cand_fits and cand_disp not in fit_displays:
            fit_displays.append(cand_disp)
        for alt_pkg in measured_alt_fits:
            alt_disp = _display_name(alt_pkg)
            if alt_disp not in fit_displays:
                fit_displays.append(alt_disp)
        if not base_fits and not cand_fits:
            budget_line = f"Neither package meets the {limit_text} disk limit."
        elif len(fit_displays) == 1 and base_fits and not cand_fits:
            budget_line = f"Only {base_disp} meets your disk limit ({limit_text})."
        elif len(fit_displays) == 1 and not base_fits and cand_fits:
            budget_line = f"Only {cand_disp} meets your disk limit ({limit_text})."
        elif len(fit_displays) > 1 and not base_fits and cand_fits:
            budget_line = (
                f"{cand_disp} meets your disk limit ({limit_text}); "
                f"{len(fit_displays)} measured alternatives fit."
            )
        elif base_fits and not cand_fits:
            budget_line = (
                f"{base_disp} meets your disk limit ({limit_text}); "
                f"{cand_disp} does not."
            )
        elif not base_fits and cand_fits:
            budget_line = f"{cand_disp} meets your disk limit ({limit_text})."
        elif winner == "candidate":
            budget_line = (
                f"Both meet your disk limit ({limit_text}); {cand_disp} is smaller."
            )
        elif winner == "base":
            budget_line = (
                f"Both meet your disk limit ({limit_text}); {base_disp} is already smaller."
            )
        else:
            budget_line = (
                f"Both meet your disk limit ({limit_text}); tied on disk size."
            )
        lines.append(f"- **Disk limit result:** {budget_line}")
    else:
        winner = str(delta.get("winner") or "none")
        if winner == "candidate":
            lines.append(
                f"- **Disk recommendation:** {cand_disp} is the smaller measured option on disk."
            )
        elif winner == "base":
            lines.append(
                f"- **Disk recommendation:** {base_disp} is already the lighter measured option; no savings to claim."
            )
        elif winner == "tie":
            lines.append("- **Disk recommendation:** Tied on installed disk size.")
        else:
            lines.append(
                "- **Disk recommendation:** No lighter option identified under the measurement rules."
            )

    dep_delta = delta.get("depDelta")
    if isinstance(dep_delta, (int, float)) and not isinstance(dep_delta, bool):
        if dep_delta < 0:
            lines.append(
                f"- **Dependencies:** `{cand_pkg}` has {int(abs(dep_delta))} fewer deps than `{base_pkg}`."
            )
        elif dep_delta > 0:
            lines.append(
                f"- **Dependencies:** `{cand_pkg}` has {int(dep_delta)} more deps than `{base_pkg}`."
            )
        else:
            lines.append("- **Dependencies:** Same dependency count.")

    install_delta = delta.get("installDeltaMs")
    if isinstance(install_delta, (int, float)) and not isinstance(install_delta, bool):
        if install_delta < 0:
            lines.append(
                f"- **Cold install:** `{cand_pkg}` installed {_human_ms(abs(install_delta))} "
                f"faster than `{base_pkg}` in these separate runs."
            )
        elif install_delta > 0:
            lines.append(
                f"- **Cold install:** `{cand_pkg}` installed {_human_ms(install_delta)} "
                f"slower than `{base_pkg}` in these separate runs."
            )
        else:
            lines.append(
                "- **Cold install:** Same observed cold install time in these separate runs."
            )
    else:
        lines.append(
            "- **Cold install:** Time unavailable on one side; no time improvement claimed."
        )

    caveat = data.get("caveat")
    if isinstance(caveat, str) and caveat.strip():
        lines.append(f"- **Compatibility caveat:** {caveat.strip()[:MAX_ERROR_CHARS]}")

    evidence = []
    base_id = base.get("id")
    cand_id = candidate.get("id")
    if isinstance(base_id, str) and base_id:
        evidence.append(f"{SITE_URL}/r/{base_id}")
    if isinstance(cand_id, str) and cand_id:
        evidence.append(f"{SITE_URL}/r/{cand_id}")
    if evidence:
        lines.append(f"- **Evidence:** {' · '.join(evidence)}")

    alt_lines = _format_alternative_lines(
        data.get("alternatives"), base, cand_pkg
    )
    if alt_lines:
        lines.append("")
        lines.append("**Other alternatives (up to three shown):**")
        lines.extend(alt_lines)

    native_lines = _format_native_lines(data.get("nativeApis"))
    if native_lines:
        lines.append("")
        lines.append("**Native / non-package suggestions:**")
        lines.extend(native_lines)

    attribution_line = _format_attribution(data.get("attribution"))
    if attribution_line:
        lines.append(f"- **Attribution:** {attribution_line}")

    return "\n".join(lines)


def _signed_bytes(value: object) -> str:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return "unavailable"
    if value == 0:
        return "0 B (unchanged)"
    sign = "+" if value > 0 else "-"
    return f"{sign}{_human_bytes(abs(value))}"


def format_runtime(status: int, data: dict | None, receipt_id: str) -> str:
    """Summarize only already stored runtime findings; never starts a VM."""
    if status == 0:
        return (
            "**BootTax Runtime Tax:** The runtime endpoint is not configured for "
            "this agent. No experiment was started."
        )
    if data is None:
        return (
            f"**BootTax Runtime Tax:** BootTax returned HTTP {status} without a JSON body. "
            "No experiment was started."
        )
    state = str(data.get("state") or "unavailable")
    if state == "disabled":
        return (
            "**BootTax Runtime Tax:** Experimental runtime measurement is disabled "
            "on this deployment. No experiment was started."
        )
    if state == "eligible":
        return (
            f"**BootTax Runtime Tax:** No completed runtime measurement is stored for "
            f"receipt `{receipt_id}`. Measuring startup behavior requires the explicit "
            "button on the receipt page; this agent only reads measured results and "
            "never starts runtime experiments."
        )
    if state in ("invalid", "unsupported", "unavailable", "error", "timeout", "measuring"):
        message = str(data.get("message") or "Runtime measurement is not available.")
        return f"**BootTax Runtime Tax:** {message[:MAX_ERROR_CHARS]}"
    report = data.get("report") if isinstance(data.get("report"), dict) else None
    if not report:
        message = str(data.get("message") or "No measured runtime findings are available.")
        return f"**BootTax Runtime Tax:** {message[:MAX_ERROR_CHARS]}"
    pkg = report.get("package") if isinstance(report.get("package"), dict) else {}
    name = str(pkg.get("name") or "unknown")
    version = str(pkg.get("resolvedVersion") or "unknown")
    filesystem = report.get("filesystem") if isinstance(report.get("filesystem"), dict) else {}
    mcp = report.get("mcp") if isinstance(report.get("mcp"), dict) else {}
    context = report.get("context") if isinstance(report.get("context"), dict) else None
    report_status = str(report.get("status") or state)
    lines = [f"**BootTax Runtime Tax — `{name}@{version}` ({report_status})**"]
    if data.get("cached"):
        lines[0] += " · cached findings"
    lines.append(
        f"- **Additional retained disk:** {_signed_bytes(filesystem.get('additionalRetainedApparentBytes'))}"
    )
    startup_ms = mcp.get("startupMs")
    lines.append(
        f"- **MCP startup:** {_human_ms(startup_ms) if isinstance(startup_ms, (int, float)) else 'unavailable'}"
    )
    if context:
        lines.append(
            f"- **Context tax:** {context.get('toolCount', 0)} tools · "
            f"{_human_bytes(context.get('totalSchemaBytes'))} schema bytes · "
            f"~{context.get('estimatedTokens', 0)} tokens (ESTIMATED)"
        )
        if not context.get("complete", False):
            lines.append(
                "- **Inventory:** partial/truncated; not presented as the complete tool list."
            )
    else:
        lines.append("- **Context tax:** tool discovery did not complete; no inventory claimed.")
    if report_status != "complete":
        lines.append(
            "- **Partial result:** startup or discovery did not complete; no complete claim is made."
        )
    lines.append(
        "- **Limitations:** tools/call was never invoked, no browser or first-use tool assets were exercised, "
        "and startup measurements do not prove package safety."
    )
    lines.append(f"- **Receipt:** {SITE_URL}/r/{receipt_id}")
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
        advice_query = parse_advice_query(user_text)
        runtime_receipt_id = parse_runtime_query(user_text)
        if runtime_receipt_id is not None:
            ctx.logger.info("BootTax runtime read request")
            try:
                status, data = await asyncio.wait_for(
                    asyncio.to_thread(call_runtime, runtime_receipt_id),
                    timeout=RUNTIME_REPLY_BUDGET_S,
                )
                reply = format_runtime(status, data, runtime_receipt_id)
            except asyncio.TimeoutError:
                ctx.logger.warning("BootTax runtime read timed out")
                reply = (
                    "**BootTax Runtime Tax Timeout:** The read-only lookup did not finish "
                    "within the reply budget. Nothing was measured or started."
                )
            except Exception as exc:  # noqa: BLE001 - chat must always get a reply
                ctx.logger.warning(
                    f"BootTax runtime read failed ({type(exc).__name__})"
                )
                reply = (
                    "**BootTax Runtime Tax Error:** Could not reach the runtime report "
                    "endpoint. Nothing was measured or started."
                )
        elif advice_query is not None:
            # Log only the request shape — never the prompt, headers, or secret.
            ctx.logger.info(
                f"BootTax advice request: kind={advice_query.kind} budget={advice_query.under_mb is not None}"
            )
            try:
                status, data = await asyncio.wait_for(
                    asyncio.to_thread(
                        call_advice,
                        advice_query.ecosystem,
                        advice_query.pkg,
                        advice_query.against,
                        advice_query.under_mb,
                    ),
                    timeout=ADVICE_REPLY_BUDGET_S,
                )
                reply = format_advice(status, data, advice_query)
            except asyncio.TimeoutError:
                ctx.logger.warning("BootTax advice call timed out")
                reply = (
                    "**BootTax Advice Timeout:** The comparison did not finish within "
                    "the reply budget. Please retry in a moment; nothing was profiled."
                )
            except Exception as exc:  # noqa: BLE001 - chat must always get a reply
                ctx.logger.warning(
                    f"BootTax advice call failed ({type(exc).__name__})"
                )
                reply = (
                    "**BootTax Advice Error:** Could not reach the comparison service. "
                    "Please retry in a moment; nothing was profiled."
                )
        elif looks_like_advice_intent(user_text):
            reply = (
                "**BootTax Advice:** Use an explicit reviewed comparison such as "
                "`Compare zod vs valibot under 3 MB` or "
                "`Find a lighter alternative to zod`. Nothing was profiled."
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
