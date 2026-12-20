"""Offline parser and response fixtures for the hosted BootTax agent.

Standard-library unittest only. Hosted-only dependencies (requests, uagents,
uagents_core) are stubbed before loading the single-file hosted script so these
tests can run without network access or Agentverse packages installed.
"""

from __future__ import annotations

import asyncio
import importlib.util
import os
import sys
import types
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

AGENT_DIR = Path(__file__).resolve().parent
AGENT_FILE = AGENT_DIR / "boottax_agent.py"


def _install_stubs() -> None:
    requests_module = types.ModuleType("requests")

    class FakeResponse:
        def __init__(self, status_code=200, payload=None, invalid_json=False):
            self.status_code = status_code
            self._payload = payload
            self._invalid_json = invalid_json

        def json(self):
            if self._invalid_json:
                raise ValueError("not json")
            return self._payload

    requests_module.FakeResponse = FakeResponse  # type: ignore[attr-defined]
    requests_module.get = lambda *args, **kwargs: FakeResponse()  # type: ignore[attr-defined]
    requests_module.post = lambda *args, **kwargs: FakeResponse()  # type: ignore[attr-defined]
    sys.modules.setdefault("requests", requests_module)

    uagents_module = types.ModuleType("uagents")

    class Agent:
        def include(self, proto, publish_manifest=False):
            self.proto = proto
            self.published = publish_manifest

    class Context:
        pass

    class Protocol:
        def __init__(self, spec=None):
            self.spec = spec

        def on_message(self, msg_type):
            def decorator(fn):
                return fn

            return decorator

    uagents_module.Agent = Agent  # type: ignore[attr-defined]
    uagents_module.Context = Context  # type: ignore[attr-defined]
    uagents_module.Protocol = Protocol  # type: ignore[attr-defined]
    sys.modules.setdefault("uagents", uagents_module)

    uagents_core = types.ModuleType("uagents_core")
    contrib = types.ModuleType("uagents_core.contrib")
    protocols = types.ModuleType("uagents_core.contrib.protocols")
    chat = types.ModuleType("uagents_core.contrib.protocols.chat")

    class ChatAcknowledgement:
        def __init__(self, timestamp=None, acknowledged_msg_id=None):
            self.timestamp = timestamp
            self.acknowledged_msg_id = acknowledged_msg_id

    class ChatMessage:
        def __init__(self, timestamp=None, msg_id=None, content=None):
            self.timestamp = timestamp
            self.msg_id = msg_id
            self.content = content or []

    class EndSessionContent:
        def __init__(self, type="end-session"):
            self.type = type

    class StartSessionContent:
        def __init__(self, type="start-session"):
            self.type = type

    class TextContent:
        def __init__(self, type="text", text=""):
            self.type = type
            self.text = text

    chat.ChatAcknowledgement = ChatAcknowledgement  # type: ignore[attr-defined]
    chat.ChatMessage = ChatMessage  # type: ignore[attr-defined]
    chat.EndSessionContent = EndSessionContent  # type: ignore[attr-defined]
    chat.StartSessionContent = StartSessionContent  # type: ignore[attr-defined]
    chat.TextContent = TextContent  # type: ignore[attr-defined]
    chat.chat_protocol_spec = object()  # type: ignore[attr-defined]

    sys.modules.setdefault("uagents_core", uagents_core)
    sys.modules.setdefault("uagents_core.contrib", contrib)
    sys.modules.setdefault("uagents_core.contrib.protocols", protocols)
    sys.modules.setdefault("uagents_core.contrib.protocols.chat", chat)


def _load_agent():
    _install_stubs()
    os.environ.pop("BOOTTAX_AGENT_SECRET", None)
    os.environ["BOOTTAX_API_URL"] = "https://boottax.example/api/profile"
    os.environ["BOOTTAX_SITE_URL"] = "https://boottax.example"
    spec = importlib.util.spec_from_file_location("boottax_agent_offline", AGENT_FILE)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


agent = _load_agent()
MB = 1024 * 1024


class ReceiptCommandTests(unittest.TestCase):
    def test_scoped_npx_review_precedes_pinned_action(self):
        receipt = dict(ecosystem="npm", pkg="@scope/tool", resolvedVersion="1.2.3",
                       verdict="MODERATE", status="MEASURED")
        text = agent.format_receipt({"ok": True, "receipt": receipt}, npx_requested=True)
        self.assertLess(text.index("MODERATE"), text.index("npm install -- @scope/tool@1.2.3"))
        self.assertNotIn("npx ", text)

    def test_server_tool_review_install_command_is_authoritative(self):
        receipt = dict(ecosystem="npm", pkg="@scope/tool", resolvedVersion="1.2.3",
                       verdict="MODERATE", status="MEASURED")
        text = agent.format_receipt(
            {
                "ok": True,
                "receipt": receipt,
                "toolReview": {"installCommand": "npm install -- @scope/tool@1.2.3"},
            },
            npx_requested=True,
        )
        self.assertIn("`npm install -- @scope/tool@1.2.3`", text)
        self.assertNotIn("npx ", text)

        custom_text = agent.format_receipt(
            {
                "ok": True,
                "receipt": receipt,
                "toolReview": {"installCommand": "pnpm add @scope/tool@1.2.3"},
            },
            npx_requested=True,
        )
        self.assertIn("`pnpm add @scope/tool@1.2.3`", custom_text)
        self.assertNotIn("npx ", custom_text)

    def test_missing_partial_or_unsafe_receipts_never_offer_commands(self):
        receipt = dict(ecosystem="pypi", pkg="requests", resolvedVersion="2.32.3",
                       verdict="MODERATE", status="MEASURED")
        self.assertIn("pip install requests==2.32.3", agent.format_receipt({"ok": True, "receipt": receipt}))
        for change in [dict(status=None), dict(status="TIMED_OUT_HEAVY"), dict(pkg="--help"),
                       dict(resolvedVersion="latest"), dict(pkg="demo; echo"), dict(verdict=None)]:
            self.assertNotIn("Pinned command", agent.format_receipt({"ok": True, "receipt": {**receipt, **change}}))


class AdviceParserTests(unittest.TestCase):
    def test_registry_qualified_advice(self):
        query = agent.parse_advice_query("Compare PyPI:requests vs httpx under 3 MB")
        self.assertEqual(query, agent.AdviceQuery("compare", "pypi", "requests", "httpx", "3"))
        query = agent.parse_advice_query("Find a lighter alternative to pypi:mcp-server-git")
        self.assertEqual(query, agent.AdviceQuery("alternative", "pypi", "mcp-server-git", None, None))

    def test_explicit_compare_forms(self):
        query = agent.parse_advice_query("Compare zod vs valibot under 3 MB")
        self.assertEqual(query, ("compare", "npm", "zod", "valibot", "3"))

        no_budget = agent.parse_advice_query("compare valibot versus zod")
        self.assertEqual(no_budget, ("compare", "npm", "valibot", "zod", None))

        scoped = agent.parse_advice_query(
            "Compare @modelcontextprotocol/server-filesystem vs @playwright/mcp"
        )
        self.assertEqual(scoped.pkg, "@modelcontextprotocol/server-filesystem")
        self.assertEqual(scoped.against, "@playwright/mcp")

        trailing_period = agent.parse_advice_query("Compare zod vs valibot.")
        self.assertEqual(trailing_period.against, "valibot")
        preserved = agent.parse_advice_query("Compare zod- vs valibot_")
        self.assertEqual(preserved.pkg, "zod-")
        self.assertEqual(preserved.against, "valibot_")

    def test_explicit_alternative_forms(self):
        query = agent.parse_advice_query("Find a lighter alternative to zod")
        self.assertEqual(query, ("alternative", "npm", "zod", None, None))

        with_budget = agent.parse_advice_query(
            "Find a smaller option for zod under 2.5 MB"
        )
        self.assertEqual(
            with_budget, ("alternative", "npm", "zod", None, "2.5")
        )

    def test_existing_profile_paths_are_preserved(self):
        for prompt in [
            "Profile @modelcontextprotocol/server-filesystem",
            "npx -y @playwright/mcp",
            "uvx ruff",
            "Check zod disk size and postinstall hooks",
            "How heavy is @playwright/mcp?",
        ]:
            self.assertIsNone(agent.parse_advice_query(prompt), prompt)
            self.assertFalse(agent.looks_like_advice_intent(prompt), prompt)
            parsed = agent.parse_query(prompt)
            self.assertTrue(parsed.spec, prompt)

        scoped = agent.parse_query(
            "Profile @modelcontextprotocol/server-filesystem"
        )
        self.assertEqual(scoped.ecosystem, "npm")
        self.assertEqual(scoped.spec, "@modelcontextprotocol/server-filesystem")

        uvx = agent.parse_query("uvx ruff")
        self.assertEqual(uvx.ecosystem, "pypi")
        self.assertEqual(uvx.spec, "ruff")

    def test_ambiguous_and_malformed_comparisons_do_not_profile_first_package(self):
        ambiguous = agent.parse_query("Compare zod and valibot")
        self.assertFalse(ambiguous.spec)
        self.assertTrue(ambiguous.candidates)

        for prompt in [
            "Compare zod@3.25.76 vs valibot",
            "Compare zod vs valibot under lots",
            "Compare @playwright/mcp and zod",
            "Find a lighter package for zod@3.25.76",
        ]:
            self.assertIsNone(agent.parse_advice_query(prompt), prompt)
            self.assertTrue(agent.looks_like_advice_intent(prompt), prompt)
        self.assertTrue(
            agent.looks_like_advice_intent("Find a lighter alternative to")
        )

    def test_advice_url_is_derived_from_configured_origin(self):
        self.assertEqual(agent.ADVICE_URL, "https://boottax.example/api/advice")


class AdviceCallTests(unittest.TestCase):
    def setUp(self):
        self.original_get = agent.requests.get
        self.original_secret = agent.AGENT_SECRET
        self.original_advice_url = agent.ADVICE_URL
        self.calls = []

    def tearDown(self):
        agent.requests.get = self.original_get
        agent.AGENT_SECRET = self.original_secret
        agent.ADVICE_URL = self.original_advice_url

    def test_call_advice_encodes_params_and_never_sends_secret(self):
        response = sys.modules["requests"].FakeResponse(  # type: ignore[attr-defined]
            status_code=200, payload={"state": "ready"}
        )

        def fake_get(url, **kwargs):
            self.calls.append((url, kwargs))
            return response

        agent.requests.get = fake_get
        agent.AGENT_SECRET = "top-secret-agent-key"
        status, data = agent.call_advice(
            "npm", "@scope/pkg", "valibot", "2.5"
        )
        self.assertEqual(status, 200)
        self.assertEqual(data, {"state": "ready"})
        url, kwargs = self.calls[0]
        split = urlsplit(url)
        self.assertEqual(split.scheme, "https")
        self.assertEqual(split.netloc, "boottax.example")
        self.assertEqual(split.path, "/api/advice")
        self.assertIn("%40scope%2Fpkg", split.query)
        params = parse_qs(split.query)
        self.assertEqual(params["ecosystem"], ["npm"])
        self.assertEqual(params["pkg"], ["@scope/pkg"])
        self.assertEqual(params["against"], ["valibot"])
        self.assertEqual(params["underMB"], ["2.5"])
        self.assertNotIn("x-boottax-agent-secret", kwargs["headers"])
        self.assertEqual(kwargs["headers"], {"Accept": "application/json"})
        self.assertEqual(kwargs["timeout"], (3, 7))
        self.assertFalse(kwargs["allow_redirects"])

    def test_call_advice_non_json_returns_none_payload(self):
        response = sys.modules["requests"].FakeResponse(  # type: ignore[attr-defined]
            status_code=502, invalid_json=True
        )
        agent.requests.get = lambda *args, **kwargs: response
        status, data = agent.call_advice("npm", "zod", "valibot", "3")
        self.assertEqual(status, 502)
        self.assertIsNone(data)

    def test_format_advice_ready_with_budget(self):
        data = {
            "state": "ready",
            "base": {
                "id": "base12345",
                "ecosystem": "npm",
                "pkg": "zod",
                "resolvedVersion": "3.25.76",
                "createdAt": "2026-12-18T10:00:00.000Z",
                "diskBytes": 4 * MB,
                "depCount": 5,
                "installMs": 2000,
                "hasInstallScripts": False,
                "status": "MEASURED",
            },
            "candidate": {
                "id": "cand12345",
                "ecosystem": "npm",
                "pkg": "valibot",
                "resolvedVersion": "1.0.0",
                "createdAt": "2026-12-18T10:00:00.000Z",
                "diskBytes": 1 * MB,
                "depCount": 0,
                "installMs": 700,
                "hasInstallScripts": False,
                "status": "MEASURED",
            },
            "delta": {
                "savedBytes": 3 * MB,
                "savedPct": 75.0,
                "depDelta": -5,
                "installDeltaMs": -1300,
                "smaller": "candidate",
                "winner": "candidate",
                "baseFits": False,
                "candidateFits": True,
            },
            "budget": {
                "underBytes": 2 * MB,
                "baseFits": False,
                "candidateFits": True,
                "winner": "candidate",
            },
            "caveat": "Different APIs. Review schema behavior and migration effort.",
        }
        reply = agent.format_advice(
            200,
            data,
            agent.AdviceQuery("compare", "npm", "zod", "valibot", "2"),
        )
        self.assertIn("### BootTax Advice: `zod@3.25.76` vs `valibot@1.0.0`", reply)
        self.assertIn("Only Valibot meets your disk limit (2.0 MB).", reply)
        self.assertIn("`valibot` is 3.0 MB smaller on disk (75.0%).", reply)
        self.assertIn("`valibot` has 5 fewer deps than `zod`.", reply)
        self.assertIn("faster than `zod`", reply)
        self.assertIn("Compatibility caveat", reply)
        self.assertIn("https://boottax.example/r/base12345", reply)
        self.assertIn("https://boottax.example/r/cand12345", reply)

    def test_only_wording_requires_evidence(self):
        base = {
            "state": "ready",
            "base": {
                "id": "base12345",
                "ecosystem": "npm",
                "pkg": "zod",
                "resolvedVersion": "3.25.76",
                "diskBytes": 1 * MB,
                "depCount": 0,
            },
            "candidate": {
                "id": "cand12345",
                "ecosystem": "npm",
                "pkg": "valibot",
                "resolvedVersion": "1.0.0",
                "diskBytes": 4 * MB,
                "depCount": 2,
            },
            "delta": {
                "savedBytes": -3 * MB,
                "savedPct": -300.0,
                "depDelta": 2,
                "installDeltaMs": 500,
                "smaller": "base",
                "winner": "base",
            },
            "budget": {
                "underBytes": 3 * MB,
                "baseFits": True,
                "candidateFits": True,
                "winner": "base",
            },
            "caveat": "Different APIs.",
        }
        reply = agent.format_advice(200, base)
        self.assertNotIn("Only Valibot meets your disk limit", reply)
        self.assertIn("no savings to claim", reply)
        self.assertIn("larger on disk than `zod`", reply)
        self.assertIn("300.0% larger than baseline", reply)
        self.assertNotIn("300.0% smaller", reply)
        self.assertIn("slower than `zod`", reply)
        self.assertIn("more deps than `zod`", reply)

        neither = dict(base)
        neither["budget"] = {
            "underBytes": 1,
            "baseFits": False,
            "candidateFits": False,
            "winner": "none",
        }
        reply_neither = agent.format_advice(200, neither)
        self.assertIn("Neither package meets the", reply_neither)
        self.assertNotIn("Only ", reply_neither)

    def test_format_advice_multi_alternatives_native_and_attribution(self):
        active = {
            "project": "e18e/module-replacements",
            "license": "MIT",
            "repositoryUrl": "https://github.com/e18e/module-replacements",
            "upstreamRevision": "1793bb9423b600c6dfed41a1dbed35eac41e9544",
            "sourceUrl": "https://github.com/e18e/module-replacements/blob/1793bb9423b600c6dfed41a1dbed35eac41e9544/manifests/preferred.json",
            "sourceUrls": {
                "preferred": "https://github.com/e18e/module-replacements/blob/1793bb9423b600c6dfed41a1dbed35eac41e9544/manifests/preferred.json"
            },
        }
        base = {
            "id": "express1234",
            "ecosystem": "npm",
            "pkg": "express",
            "resolvedVersion": "5.1.0",
            "diskBytes": 4 * MB,
            "depCount": 5,
            "installMs": 2000,
            "importMs": 40,
            "hasInstallScripts": False,
        }
        h3 = {
            "id": "h3receipt1",
            "ecosystem": "npm",
            "pkg": "h3",
            "resolvedVersion": "1.15.0",
            "diskBytes": 1 * MB,
            "depCount": 1,
            "installMs": 800,
            "importMs": 8,
            "hasInstallScripts": False,
        }
        hono = {
            "id": "honoreceipt",
            "ecosystem": "npm",
            "pkg": "hono",
            "resolvedVersion": "4.6.9",
            "diskBytes": 2 * MB,
            "depCount": 0,
            "installMs": 700,
            "importMs": 4,
            "hasInstallScripts": False,
        }
        data = {
            "state": "ready",
            "base": base,
            "candidate": h3,
            "delta": {
                "savedBytes": 3 * MB,
                "savedPct": 75.0,
                "depDelta": -4,
                "installDeltaMs": -1200,
                "winner": "candidate",
            },
            "budget": {
                "underBytes": 2 * MB,
                "baseFits": False,
                "candidateFits": True,
                "winner": "candidate",
            },
            "caveat": "APIs and feature parity may differ.",
            "attribution": active,
            "alternatives": [
                {
                    "pkg": "h3",
                    "ecosystem": "npm",
                    "status": "measured",
                    "candidate": h3,
                    "delta": {
                        "savedBytes": 3 * MB,
                        "savedPct": 75.0,
                        "depDelta": -4,
                        "installDeltaMs": -1200,
                        "winner": "candidate",
                        "budgetBytes": 2 * MB,
                        "baseFits": False,
                        "candidateFits": True,
                    },
                    "caveat": "APIs and feature parity may differ.",
                    "attribution": active,
                },
                {
                    "pkg": "@tinyhttp/app",
                    "ecosystem": "npm",
                    "status": "missing",
                    "caveat": "Review middleware compatibility.",
                    "attribution": active,
                },
                {
                    "pkg": "hono",
                    "ecosystem": "npm",
                    "status": "measured",
                    "candidate": hono,
                    "delta": {
                        "savedBytes": 2 * MB,
                        "savedPct": 50.0,
                        "depDelta": -5,
                        "installDeltaMs": -1300,
                        "winner": "candidate",
                        "budgetBytes": 2 * MB,
                        "candidateFits": True,
                    },
                    "caveat": "Review runtime compatibility.",
                    "attribution": active,
                },
            ],
            "nativeApis": [
                {
                    "name": "Util",
                    "kind": "native",
                    "caveat": "No npm package installed.",
                    "attribution": active,
                }
            ],
        }
        reply = agent.format_advice(
            200, data, agent.AdviceQuery("alternative", "npm", "express", None, "2")
        )
        self.assertIn("### BootTax Advice: `express@5.1.0` vs `h3@1.15.0`", reply)
        self.assertNotIn("Only H3 meets your disk limit", reply)
        self.assertIn("2 measured alternatives fit", reply)
        self.assertIn("Alternative `@tinyhttp/app`", reply)
        self.assertIn("no cached measurement yet", reply)
        self.assertIn("nothing is run automatically", reply)
        self.assertIn("Alternative `hono@4.6.9`", reply)
        self.assertIn("2.0 MB smaller than baseline", reply)
        self.assertIn("fits the 2.0 MB limit", reply)
        self.assertIn("Migration caveat: Review middleware compatibility.", reply)
        self.assertIn("Native API:** `Util`", reply)
        self.assertIn("e18e/module-replacements", reply)
        self.assertIn("MIT", reply)
        self.assertIn("rev 1793bb9", reply)

        missing = agent.format_advice(
            200,
            {
                "state": "missing",
                "missingPkg": "h3",
                "base": base,
                "alternatives": [
                    {
                        "pkg": "h3",
                        "ecosystem": "npm",
                        "status": "missing",
                        "caveat": "Review API compatibility.",
                        "attribution": active,
                    },
                    {
                        "pkg": "@tinyhttp/app",
                        "ecosystem": "npm",
                        "status": "partial",
                        "caveat": "Review middleware compatibility.",
                        "attribution": active,
                    },
                ],
                "attribution": active,
            },
            agent.AdviceQuery("alternative", "npm", "express", None, None),
        )
        self.assertIn("No cached measurement for `h3` yet", missing)
        self.assertIn("Alternative `h3`", missing)
        self.assertIn("Alternative `@tinyhttp/app`", missing)
        self.assertIn("partial estimate", missing)
        self.assertIn("#profiler", missing)
        self.assertIn("e18e/module-replacements", missing)
        self.assertNotIn("smaller than baseline", missing)

        native = agent.format_advice(
            200,
            {
                "state": "native",
                "base": {
                    "id": "dotenv1234",
                    "ecosystem": "npm",
                    "pkg": "dotenv",
                    "resolvedVersion": "16.4.7",
                },
                "nativeApis": [
                    {
                        "name": "process.loadEnvFile",
                        "kind": "native",
                        "description": "Built-in env file loading.",
                        "caveat": "No npm package is installed and no disk savings are calculated.",
                        "attribution": active,
                    },
                    {
                        "name": "--env-file",
                        "kind": "native",
                        "caveat": "CLI flag.",
                        "attribution": active,
                    },
                ],
                "attribution": active,
            },
            agent.AdviceQuery("alternative", "npm", "dotenv", None, None),
        )
        self.assertIn("Native Alternative Suggestions", native)
        self.assertIn("process.loadEnvFile", native)
        self.assertIn("--env-file", native)
        self.assertIn("No verified npm package alternative", native)
        self.assertIn("no disk savings are calculated", native)
        self.assertIn("e18e/module-replacements", native)

    def test_format_advice_missing_partial_unsupported_and_errors(self):
        missing = agent.format_advice(
            200,
            {
                "state": "missing",
                "missingPkg": "valibot",
                "base": {"id": "base12345"},
            },
        )
        self.assertIn("No cached measurement for `valibot` yet", missing)
        self.assertIn("https://boottax.example/r/base12345", missing)
        self.assertIn("#profiler", missing)

        partial = agent.format_advice(200, {"state": "partial"})
        self.assertIn("partial estimate", partial)
        self.assertNotIn("smaller", partial.lower())

        unsupported = agent.format_advice(
            200,
            {"state": "unsupported"},
            agent.AdviceQuery(
                "alternative", "npm", "@playwright/mcp", None, None
            ),
        )
        self.assertIn("No reviewed lighter alternative", unsupported)

        invalid = agent.format_advice(400, {"state": "invalid"})
        self.assertIn("not supported", invalid)
        unavailable = agent.format_advice(503, {"state": "unavailable"})
        self.assertIn("temporarily unavailable", unavailable)
        no_json = agent.format_advice(502, None)
        self.assertIn("did not return JSON", no_json)

        unverified_time = {
            "state": "ready",
            "base": {
                "id": "base12345",
                "ecosystem": "npm",
                "pkg": "zod",
                "resolvedVersion": "3.25.76",
                "diskBytes": 2 * MB,
                "depCount": 1,
            },
            "candidate": {
                "id": "cand12345",
                "ecosystem": "npm",
                "pkg": "valibot",
                "resolvedVersion": "1.0.0",
                "diskBytes": 1 * MB,
                "depCount": 0,
            },
            "delta": {
                "savedBytes": 1 * MB,
                "savedPct": 50.0,
                "depDelta": -1,
                "installDeltaMs": None,
                "winner": "candidate",
            },
            "caveat": "Different APIs.",
        }
        time_reply = agent.format_advice(200, unverified_time)
        self.assertIn("no time improvement claimed", time_reply)


class FakeLogger:
    def info(self, message):
        self.messages = getattr(self, "messages", [])
        self.messages.append(("info", message))

    def warning(self, message):
        self.messages = getattr(self, "messages", [])
        self.messages.append(("warning", message))


class FakeContext:
    def __init__(self):
        self.sent = []
        self.logger = FakeLogger()

    async def send(self, sender, message):
        self.sent.append((sender, message))


class ChatRoutingTests(unittest.TestCase):
    def _user_message(self, text: str):
        chat = sys.modules["uagents_core.contrib.protocols.chat"]
        return chat.ChatMessage(
            timestamp=None,
            msg_id="msg-1",
            content=[chat.TextContent(type="text", text=text)],
        )

    def _reply_text(self, ctx) -> str:
        self.assertEqual(len(ctx.sent), 2)
        message = ctx.sent[1][1]
        texts = [
            item.text
            for item in message.content
            if isinstance(item, sys.modules["uagents_core.contrib.protocols.chat"].TextContent)
        ]
        return "\n".join(texts)

    def test_advice_timeout_fails_gracefully_without_profiling(self):
        original_advice = agent.call_advice
        original_profile = agent.call_boottax

        def slow_advice(*args, **kwargs):
            raise asyncio.TimeoutError()

        def forbidden_profile(*args, **kwargs):
            raise AssertionError("normal profile must not run for advice timeout")

        agent.call_advice = slow_advice
        agent.call_boottax = forbidden_profile
        try:
            ctx = FakeContext()
            asyncio.run(
                agent.handle_chat(
                    ctx, "sender", self._user_message("Compare zod vs valibot under 3 MB")
                )
            )
            reply = self._reply_text(ctx)
            self.assertIn("BootTax Advice Timeout", reply)
            self.assertIn("nothing was profiled", reply)
            self.assertTrue(any(kind == "warning" for kind, _ in ctx.logger.messages))
        finally:
            agent.call_advice = original_advice
            agent.call_boottax = original_profile

    def test_malformed_compare_does_not_call_profile(self):
        original_profile = agent.call_boottax

        def forbidden_profile(*args, **kwargs):
            raise AssertionError("normal profile must not run for invalid comparison")

        agent.call_boottax = forbidden_profile
        try:
            for prompt in [
                "Compare zod vs valibot under 3 MB extra",
                "Compare @playwright/mcp and zod",
                "Find a lighter package for zod@3.25.76",
            ]:
                ctx = FakeContext()
                asyncio.run(
                    agent.handle_chat(
                        ctx, "sender", self._user_message(prompt)
                    )
                )
                reply = self._reply_text(ctx)
                self.assertIn("Nothing was profiled", reply, prompt)
        finally:
            agent.call_boottax = original_profile

    def test_normal_profile_path_still_called(self):
        original_advice = agent.call_advice
        original_profile = agent.call_boottax
        calls = []

        def forbidden_advice(*args, **kwargs):
            raise AssertionError("advice must not run for profile prompt")

        def fake_profile(ecosystem, pkg):
            calls.append((ecosystem, pkg))
            return 200, {"ok": False, "error": {"message": "fixture"}}

        agent.call_advice = forbidden_advice
        agent.call_boottax = fake_profile
        try:
            ctx = FakeContext()
            asyncio.run(
                agent.handle_chat(
                    ctx,
                    "sender",
                    self._user_message("Profile @modelcontextprotocol/server-filesystem"),
                )
            )
            self.assertEqual(
                calls, [("npm", "@modelcontextprotocol/server-filesystem")]
            )
            reply = self._reply_text(ctx)
            self.assertIn("BootTax Error", reply)
        finally:
            agent.call_advice = original_advice
            agent.call_boottax = original_profile


class RuntimeAgentTests(unittest.TestCase):
    def setUp(self):
        self.original_get = agent.requests.get
        self.original_post = agent.requests.post
        self.original_secret = agent.AGENT_SECRET
        self.original_runtime_url = agent.RUNTIME_URL
        self.original_call_runtime = agent.call_runtime
        self.original_call_boottax = agent.call_boottax
        self.original_call_advice = agent.call_advice

    def tearDown(self):
        agent.requests.get = self.original_get
        agent.requests.post = self.original_post
        agent.AGENT_SECRET = self.original_secret
        agent.RUNTIME_URL = self.original_runtime_url
        agent.call_runtime = self.original_call_runtime
        agent.call_boottax = self.original_call_boottax
        agent.call_advice = self.original_call_advice

    def test_parse_runtime_query_is_explicit_and_bounded(self):
        self.assertEqual(
            agent.parse_runtime_query("Runtime report for receipt rtExport01"),
            "rtExport01",
        )
        self.assertEqual(
            agent.parse_runtime_query("Show runtime tax summary for abcdefgh12"),
            "abcdefgh12",
        )
        for prompt in [
            "Profile @modelcontextprotocol/server-filesystem",
            "Runtime report for receipt bad id",
            "Runtime report",
            "Measure runtime tax for rtExport01",
        ]:
            self.assertIsNone(agent.parse_runtime_query(prompt), prompt)

    def test_call_runtime_is_read_only_get_without_secret(self):
        calls = []
        response = sys.modules["requests"].FakeResponse(
            status_code=200, payload={"state": "eligible"}
        )
        agent.AGENT_SECRET = "top-secret-agent-key"

        def fake_get(url, **kwargs):
            calls.append((url, kwargs))
            return response

        def forbidden_post(*args, **kwargs):
            raise AssertionError("runtime read must never POST")

        agent.requests.get = fake_get
        agent.requests.post = forbidden_post
        status, data = agent.call_runtime("rtExport01")
        self.assertEqual(status, 200)
        self.assertEqual(data, {"state": "eligible"})
        url, kwargs = calls[0]
        split = urlsplit(url)
        self.assertEqual(split.path, "/api/runtime")
        self.assertEqual(parse_qs(split.query)["receiptId"], ["rtExport01"])
        self.assertNotIn("x-boottax-agent-secret", kwargs["headers"])
        self.assertEqual(kwargs["headers"], {"Accept": "application/json"})
        self.assertFalse(kwargs["allow_redirects"])

    def test_format_runtime_states_and_measured_summary(self):
        eligible = agent.format_runtime(
            200, {"state": "eligible"}, "rtExport01"
        )
        self.assertIn("never starts runtime experiments", eligible)
        disabled = agent.format_runtime(404, {"state": "disabled"}, "rtExport01")
        self.assertIn("disabled", disabled)
        report = {
            "status": "complete",
            "package": {"name": "@modelcontextprotocol/server-filesystem", "resolvedVersion": "2.5.0"},
            "filesystem": {"additionalRetainedApparentBytes": 2048},
            "mcp": {"startupMs": 150},
            "context": {"toolCount": 2, "totalSchemaBytes": 1100, "estimatedTokens": 275, "complete": True},
        }
        summary = agent.format_runtime(
            200, {"state": "complete", "cached": True, "report": report}, "rtExport01"
        )
        self.assertIn("filesystem@2.5.0", summary)
        self.assertIn("cached findings", summary)
        self.assertIn("+2.0 KB", summary)
        self.assertIn("~275 tokens (ESTIMATED)", summary)
        self.assertIn("tools/call was never invoked", summary)
        partial = agent.format_runtime(
            200,
            {
                "state": "partial",
                "report": {
                    "status": "partial",
                    "package": {"name": "pkg", "resolvedVersion": "1.0.0"},
                    "filesystem": {"additionalRetainedApparentBytes": -1024},
                    "mcp": {"startupMs": None},
                    "context": None,
                },
            },
            "rtExport01",
        )
        self.assertIn("-1.0 KB", partial)
        self.assertIn("tool discovery did not complete", partial)
        self.assertIn("Partial result", partial)

    def test_chat_runtime_read_never_profiles_or_advises(self):
        calls = []

        def fake_runtime(receipt_id):
            calls.append(receipt_id)
            return 200, {"state": "eligible"}

        def forbidden(*args, **kwargs):
            raise AssertionError("runtime read must not profile or advise")

        agent.call_runtime = fake_runtime
        agent.call_boottax = forbidden
        agent.call_advice = forbidden
        ctx = FakeContext()
        chat = sys.modules["uagents_core.contrib.protocols.chat"]
        message = chat.ChatMessage(
            timestamp=None,
            msg_id="msg-1",
            content=[chat.TextContent(type="text", text="Runtime report for receipt rtExport01")],
        )
        asyncio.run(agent.handle_chat(ctx, "sender", message))
        self.assertEqual(calls, ["rtExport01"])
        reply = "\n".join(
            item.text for item in ctx.sent[1][1].content if isinstance(item, chat.TextContent)
        )
        self.assertIn("never starts runtime experiments", reply)


if __name__ == "__main__":
    unittest.main()
