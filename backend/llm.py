"""Optional OpenAI-compatible design generation with deterministic repair checks."""

import asyncio
import json
import os
import re
from collections import Counter
from dataclasses import dataclass
from json import JSONDecodeError
from pathlib import Path
from time import perf_counter

import httpx
from dotenv import dotenv_values
from pydantic import BaseModel, Field, ValidationError

from .design import Design, Report, Requirements, catalogue, pack_devices, size, validate


class ChassisCount(BaseModel):
    sku: str
    quantity: int = Field(ge=1, le=42)


class ChassisProposal(BaseModel):
    racks: list[list[ChassisCount]]


def _strip_fences(content: str) -> str:
    text = (content or "").strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1] if "\n" in text else text[3:]
        if text.endswith("```"):
            text = text[:-3]
    text = text.strip()
    if not text.startswith("{"):
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end > start:
            text = text[start:end + 1]
    return text


def _chassis_system_prompt() -> str:
    return (
        "Choose server chassis and quantities for the requested rack design. "
        "Output ONLY a JSON object with key 'racks', an array of one list per requested rack. "
        "Each list contains objects with 'sku' and 'quantity', e.g. "
        "{\"racks\":[[{\"sku\":\"rc-c48\",\"quantity\":2}],[{\"sku\":\"rc-c48\",\"quantity\":2}]]}. "
        "The length of racks MUST equal the length of rack_ids; distribute chassis evenly across all racks. "
        "Pick exact SKU IDs from the supplied chassis table. "
        "Meet the total vCPU, RAM and raw storage targets. If n_plus_one is enabled, the totals "
        "must still meet the targets after removing any one single server (the largest host). "
        "The application adds cabinet, PDU, switch and optional UPS hardware automatically, so choose "
        "server chassis only—AND leave roughly $3,000-$12,000 and 300-1,000 W of headroom per rack "
        "for that supporting infrastructure (more if dual_network or ups is true). "
        "Follow the requested strategy ('Lowest cost' = minimum cost meeting limits, "
        "'Balanced' = good headroom vs cost/power, 'Most headroom' = maximum N-1 capacity within budget & power). "
        "On repair attempts, read feedback.actionable_hints carefully and fix every listed issue without breaking limits that already pass."
    )


@dataclass(frozen=True)
class Provider:
    name: str
    model: str
    base_url: str = ""
    key: str = ""

    @classmethod
    def configured(cls) -> "Provider":
        env_path = Path(__file__).with_name(".env")
        file_env = dotenv_values(env_path) if env_path.is_file() else {}

        def get_setting(key: str, default: str = "") -> str:
            val = os.environ.get(key)
            if val is not None and val.strip() != "":
                return val.strip()
            file_val = file_env.get(key)
            return file_val.strip() if isinstance(file_val, str) else default

        name = get_setting("LLM_PROVIDER", "rule-based").lower()
        if name in {"rule-based", "mock"}:
            return cls(name, name)
        presets = {
            "xai": "https://api.x.ai/v1",
            "openai": "https://api.openai.com/v1",
            "groq": "https://api.groq.com/openai/v1",
            "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
            "ollama": "http://127.0.0.1:11434/v1",
        }
        base = (get_setting("LLM_BASE_URL") or presets.get(name, "")).rstrip("/")
        model = get_setting("LLM_MODEL")
        key = get_setting("LLM_API_KEY")
        if not base or not model or (not key and name != "ollama"):
            raise ValueError("Set LLM_BASE_URL, LLM_MODEL and any required LLM_API_KEY in backend/.env.")
        return cls(name, model, base, key)

    async def propose(self, client: httpx.AsyncClient, payload: dict) -> tuple[dict, int | None]:
        response = await client.post(
            self.base_url + "/chat/completions",
            headers={"Authorization": f"Bearer {self.key}"} if self.key else {},
            json={
                "model": self.model,
                "temperature": 0.1,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": (
                        "Design data-center rack equipment from the supplied catalogue. Return only "
                        "JSON as {\"racks\":[{\"id\":\"Rack 1\",\"items\":[{\"id\":\"unique\","
                        "\"sku\":\"catalogue-id\",\"start_u\":1}]}]}. Use the given rack IDs. "
                        "Use null start_u for zero-U equipment. Respect infrastructure, capacity, "
                        "single-host failure, rack space, power and budget rules. Correct supplied "
                        "validation issues on repair attempts. Derive placements from the data."
                    )},
                    {"role": "user", "content": json.dumps(payload)},
                ],
            },
        )
        response.raise_for_status()
        result = response.json()
        return json.loads(_strip_fences(result["choices"][0]["message"]["content"])), result.get("usage", {}).get("total_tokens")

    async def propose_chassis_openai(self, client: httpx.AsyncClient, payload: dict) -> tuple[dict, int | None]:
        """Compact OpenAI-compatible chassis proposal with bounded HTTP 429 backoff."""
        url = self.base_url + "/chat/completions"
        headers = {"Authorization": f"Bearer {self.key}"} if self.key else {}
        body = {
            "model": self.model,
            "temperature": 0.1,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": _chassis_system_prompt()},
                {"role": "user", "content": json.dumps(payload, separators=(",", ":"))},
            ],
        }
        response = None
        backoffs = (1.5, 3.0)
        for attempt in range(3):
            response = await client.post(url, headers=headers, json=body)
            if response.status_code == 400 and "response_format" in body and "json" in response.text.lower():
                # Some reasoning models on Groq occasionally fail strict json_object validation;
                # retry once without strict mode and extract JSON defensively via _strip_fences.
                body = {k: v for k, v in body.items() if k != "response_format"}
                continue
            if response.status_code == 429:
                body_lower = (response.text or "").lower()
                if "per day" in body_lower or "tpd" in body_lower or "rpd" in body_lower:
                    break
                retry_after = response.headers.get("retry-after")
                try:
                    delay = float(retry_after) if retry_after else backoffs[min(attempt, len(backoffs) - 1)]
                except ValueError:
                    delay = backoffs[min(attempt, len(backoffs) - 1)]
                if delay > 6.0 or attempt == 2:
                    break
                await asyncio.sleep(delay)
                continue
            if response.status_code not in {500, 502, 503, 504} or attempt == 2:
                break
            await asyncio.sleep(backoffs[min(attempt, len(backoffs) - 1)])
        response.raise_for_status()
        result = response.json()
        tokens = result.get("usage", {}).get("total_tokens")
        return json.loads(_strip_fences(result["choices"][0]["message"]["content"])), tokens

    async def propose_chassis(self, client: httpx.AsyncClient, payload: dict) -> tuple[dict, int | None]:
        """Use Ollama JSON mode with a compact chassis proposal contract."""
        url = self.base_url.removesuffix("/v1") + "/api/chat"
        response = await client.post(url, json={
            "model": self.model,
            "stream": False,
            "format": "json",
            "options": {"temperature": 0, "num_predict": min(4096, 140 + 95 * len(payload["rack_ids"]))},
            "messages": [
                {"role": "system", "content": _chassis_system_prompt()},
                {"role": "user", "content": json.dumps(payload, separators=(",", ":"))},
            ],
        })
        response.raise_for_status()
        data = response.json()
        tokens = sum(data.get(key, 0) for key in ("prompt_eval_count", "eval_count")) or None
        return json.loads(_strip_fences(data["message"]["content"])), tokens


def _compatible_chassis_catalog(requirements: Requirements, allowed_categories: set[str]) -> list[dict]:
    """Return compact server chassis entries that fit the selected cabinet's mounting depth."""
    specs = catalogue()
    enclosure = specs.get(requirements.cabinet_sku, {})
    max_rail = enclosure.get("rail_depth_m", float("inf"))
    keys = ("id", "category", "u", "cpu", "ram_gb", "storage_tb", "watts", "price")
    compatible = [
        {key: spec[key] for key in keys}
        for spec in specs.values()
        if spec["category"] in allowed_categories and spec.get("depth_m", 0) <= max_rail
    ]
    if compatible:
        return compatible
    return [
        {key: spec[key] for key in keys}
        for spec in specs.values()
        if spec["category"] in allowed_categories
    ]


def _chassis_layout(requirements: Requirements, proposal: dict) -> Design:
    parsed = ChassisProposal.model_validate(proposal)
    if len(parsed.racks) != requirements.rack_count:
        raise ValueError("Return a chassis list for every requested rack.")
    specs = catalogue()
    contents = []
    for rack in parsed.racks:
        if sum(row.quantity for row in rack) > requirements.rack_units:
            raise ValueError("Too many chassis for one rack.")
        for row in rack:
            if row.sku not in specs or specs[row.sku]["category"] not in {"compute", "storage", "accelerator"}:
                raise ValueError(f"Unknown server chassis: {row.sku}.")
        contents.append([row.sku for row in rack for _ in range(row.quantity)])
    return pack_devices(requirements, contents)


def _chassis_counts(design: Design) -> dict:
    specs = catalogue()
    return {"racks": [
        [{"sku": sku, "quantity": qty} for sku, qty in Counter(
            item.sku for item in rack.items
            if specs[item.sku]["category"] in {"compute", "storage", "accelerator"}
        ).items()]
        for rack in design.racks
    ]}


def _repair_feedback(requirements: Requirements, candidate: Design, report: Report) -> dict:
    """Compute deterministic, delta-level repair hints solely from the candidate's own report."""
    target = requirements.demand()
    total = report.totals
    surviving = report.surviving
    limit_watts = int(requirements.rack_power_kw * 1000)
    rack_loads = {
        rid: {
            "watts": m.watts,
            "limit_watts": limit_watts,
            "occupied_u": m.occupied_u,
            "limit_u": requirements.rack_units,
        }
        for rid, m in report.racks.items()
    }
    hints: list[str] = []
    seen_codes: set[str] = set()
    for issue in report.issues:
        code = issue.code
        if code == "budget" and code not in seen_codes:
            over = int(round(total.cost - requirements.budget_usd))
            hints.append(
                f"Over budget by ${over:,} (total ${total.cost:,} > limit ${requirements.budget_usd:,.0f}). "
                "Switch to lower-price SKUs or remove excess chassis while keeping capacity and N+1."
            )
            seen_codes.add(code)
        elif code == "capacity" and code not in seen_codes:
            gaps = []
            if total.cpu < target.cpu:
                gaps.append(f"+{target.cpu - total.cpu} vCPU")
            if total.ram_gb < target.ram_gb:
                gaps.append(f"+{target.ram_gb - total.ram_gb} GB RAM")
            if total.storage_tb + 1e-8 < target.storage_tb:
                gaps.append(f"+{round(target.storage_tb - total.storage_tb, 2):g} TB storage")
            hints.append(
                f"Total capacity shortfall ({', '.join(gaps)}). Add or upgrade server chassis across racks."
            )
            seen_codes.add(code)
        elif code == "n_plus_one" and code not in seen_codes:
            gaps = []
            if surviving.cpu < target.cpu:
                gaps.append(f"+{target.cpu - surviving.cpu} vCPU")
            if surviving.ram_gb < target.ram_gb:
                gaps.append(f"+{target.ram_gb - surviving.ram_gb} GB RAM")
            if surviving.storage_tb + 1e-8 < target.storage_tb:
                gaps.append(f"+{round(target.storage_tb - surviving.storage_tb, 2):g} TB storage")
            hints.append(
                f"N+1 failure check failed ({', '.join(gaps)} needed after removing the single largest host). "
                "Add at least 1 more host (or use more smaller homogeneous hosts so losing one host loses less capacity)."
            )
            seen_codes.add(code)
        elif code in {"rack_power", "feed_capacity"}:
            over_w = (report.racks[issue.rack_id].watts - limit_watts) if issue.rack_id in report.racks else None
            detail = f" ({over_w} W over {limit_watts} W)" if over_w and over_w > 0 else ""
            hints.append(
                f"{issue.rack_id or 'Rack'} power/feed exceeded{detail}. Move chassis to less-loaded racks or pick lower-wattage SKUs."
            )
        elif code in {"rack_bounds", "slot_overlap"}:
            hints.append(
                f"{issue.rack_id or 'Rack'} ran out of valid rack units (limit {requirements.rack_units}U). "
                "Reduce chassis count in that rack, redistribute across racks, or switch to higher-density 1U/2U SKUs."
            )
        else:
            hints.append(issue.message)

    return {
        "target_demand": target.model_dump(),
        "current_totals": {
            "cpu": total.cpu,
            "ram_gb": total.ram_gb,
            "storage_tb": total.storage_tb,
            "cost_usd": total.cost,
            "budget_usd": requirements.budget_usd,
        },
        "surviving_after_host_loss": surviving.model_dump(),
        "rack_loads": rack_loads,
        "actionable_hints": hints,
    }


def serialize_option(name: str, design: Design, report: Report, trace: list[dict]) -> dict:
    return {"name": name, "design": design, "report": report, "valid": report.valid,
            "repair_trace": trace}


async def generate_designs(requirements: Requirements, retries: int = 2,
                           provider: Provider | None = None,
                           deadline_s: float = 28.0) -> dict:
    provider = provider or Provider.configured()
    baseline = await asyncio.to_thread(size, requirements)
    warning: str | None = None
    if provider.name == "rule-based":
        options = [serialize_option(*entry, []) for entry in baseline]
    else:
        deadline = perf_counter() + deadline_s if provider.name != "mock" else None
        provider_failed = False
        fallback_count = 0
        async with httpx.AsyncClient(timeout=22.0) as client:
            if provider.name in {"ollama", "groq"}:
                options = []
                for entry in baseline:
                    if provider_failed or (deadline is not None and perf_counter() > deadline):
                        fallback_count += 1
                        options.append(serialize_option(entry[0], entry[1], entry[2], []) | {
                            "source": "rule-based fallback",
                            "initial_attempt": {"valid": False, "metrics": None},
                            "provider_error": "skipped after rate limit or deadline",
                        })
                        continue
                    opt = await _generate_option(client, provider, requirements, entry, retries, deadline=deadline)
                    if opt.get("provider_error") or opt.get("source") == "rule-based fallback":
                        fallback_count += 1
                        if opt.get("provider_error"):
                            provider_failed = True
                    options.append(opt)
            else:
                options = await asyncio.gather(*[
                    _generate_option(client, provider, requirements, entry, retries, deadline=deadline)
                    for entry in baseline
                ])
                fallback_count = sum(
                    1 for opt in options
                    if opt.get("provider_error") or opt.get("source") == "rule-based fallback"
                )
        if fallback_count and provider.name != "mock":
            label = provider.name.title()
            warning = (
                f"{label} API rate limit or timeout reached — showing verified deterministic designs "
                "for affected options. Retry AI in ~30s or continue with these verified plans."
            )
    return {"demand": requirements.demand(), "provider": provider.name,
            "model": provider.model, "options": options, "warning": warning,
            "baseline": serialize_option("Rule-based reference", *baseline[1][1:], [])
            if provider.name != "rule-based" else None}


def _describe_http_error(exc: httpx.HTTPError) -> str:
    if isinstance(exc, httpx.HTTPStatusError):
        if exc.response.status_code == 429:
            return "429 rate limit"
        return f"HTTP {exc.response.status_code}"
    if isinstance(exc, httpx.TimeoutException):
        return "timeout"
    return "provider unreachable"


async def _generate_option(client, provider, requirements, baseline, retries, deadline: float | None = None):
    name, baseline_design, baseline_report = baseline
    effective_retries = min(retries, 1) if not baseline_report.valid else retries
    payload = {
        "strategy": name,
        "requirements": requirements.model_dump(exclude={"project", "profiles", "totals"}),
        "demand": requirements.demand().model_dump(),
        "rack_ids": [r.id for r in baseline_design.racks],
        "catalogue": list(catalogue().values()),
    }
    use_chassis_contract = provider.name in {"ollama", "groq", "xai", "openai", "gemini"}
    if use_chassis_contract:
        allowed_categories = {"compute", "storage"} if provider.name == "ollama" else {"compute", "storage", "accelerator"}
        payload["catalogue"] = _compatible_chassis_catalog(requirements, allowed_categories)
    trace = []
    best = None
    first = None
    provider_error = None
    for attempt in range(effective_retries + 1):
        if deadline is not None and perf_counter() > deadline:
            provider_error = provider_error or "timeout"
            break
        started = perf_counter()
        tokens = None
        try:
            if provider.name == "mock":
                candidate = baseline_design.model_copy(deep=True)
                if attempt == 0:
                    candidate.racks[0].items[0].sku = "unlisted-enclosure"
            elif provider.name == "ollama":
                proposal, tokens = await provider.propose_chassis(client, payload)
                candidate = _chassis_layout(requirements, proposal)
            elif use_chassis_contract:
                proposal, tokens = await provider.propose_chassis_openai(client, payload)
                candidate = _chassis_layout(requirements, proposal)
            else:
                proposal, tokens = await provider.propose(client, payload)
                candidate = Design.model_validate(proposal)
            if [r.id for r in candidate.racks] != payload["rack_ids"]:
                raise ValueError("The design returned unexpected rack IDs.")
            report = validate(requirements, candidate)
            diagnostics = [issue.model_dump() for issue in report.issues]
            score = (sum(issue.physical for issue in report.issues), len(diagnostics))
            if best is None or score < best[0]:
                best = (score, candidate, report)
            trace.append({"attempt": attempt + 1, "valid": report.valid, "issues": diagnostics})
            if attempt == 0:
                first = {"valid": report.valid, "metrics": report.totals.model_dump()}
            if report.valid:
                break
            previous = _chassis_counts(candidate) if use_chassis_contract else candidate.model_dump()
            feedback = _repair_feedback(requirements, candidate, report)
            payload.update(previous_design=previous, issues=diagnostics, feedback=feedback)
        except httpx.HTTPError as exc:
            provider_error = _describe_http_error(exc)
            diagnostics = [{"code": "provider_error", "message": f"AI provider error: {provider_error}."}]
            trace.append({"attempt": attempt + 1, "valid": False, "issues": diagnostics})
            break
        except (JSONDecodeError, ValidationError, KeyError, TypeError, ValueError):
            diagnostics = [{"code": "response_format", "message": "Return the specified design JSON and rack IDs."}]
            trace.append({"attempt": attempt + 1, "valid": False, "issues": diagnostics})
            payload["issues"] = diagnostics
            payload["feedback"] = {
                "actionable_hints": [
                    f"Output valid JSON with key 'racks' containing exactly {requirements.rack_count} list(s), "
                    "using only exact SKU IDs from the supplied catalogue."
                ]
            }
        finally:
            if len(trace) > attempt:
                trace[-1]["latency_ms"] = round((perf_counter() - started) * 1000, 3)
                trace[-1]["tokens"] = tokens
    if first is None:
        first = {"valid": False, "metrics": None}
    if best is None:
        return serialize_option(name, baseline_design, baseline_report, trace) | {
            "source": "rule-based fallback", "initial_attempt": first,
            "provider_error": provider_error,
        }
    return serialize_option(name, best[1], best[2], trace) | {
        "source": provider.name, "initial_attempt": first,
        "provider_error": provider_error,
    }


def _regex_parse_requirements(prompt: str) -> dict:
    """Deterministic fallback parser for natural-language workload briefs."""
    text = prompt.lower()
    racks_m = re.search(r"(\d+)\s*[- ]?racks?", text)
    rack_count = max(1, min(40, int(racks_m.group(1)))) if racks_m else 2

    budget_m = re.search(r"\$?\s*(\d+(?:\.\d+)?)\s*(k|thousand|m|million)?\s*(?:usd|budget|cap|max)?", text)
    budget_usd = 115000
    for m in re.finditer(r"(?:under|budget|max|<=?|\$)\s*\$?\s*(\d+(?:\.\d+)?)\s*(k|thousand|m|million)?", text):
        val = float(m.group(1))
        unit = (m.group(2) or "").lower()
        if unit in {"k", "thousand"}:
            val *= 1000
        elif unit in {"m", "million"}:
            val *= 1_000_000
        elif val < 1000:
            continue
        budget_usd = max(5000, int(round(val)))
        break

    power_m = re.search(r"(\d+(?:\.\d+)?)\s*kw", text)
    rack_power_kw = max(1.0, float(power_m.group(1))) if power_m else 9.0

    n_plus_one = not bool(re.search(r"\bno\s*n\+1|without\s*n\+1|single[- ]node\s*ok\b", text))
    dual_network = bool(re.search(r"dual\s*(?:tor|switch|network|pdu|feed)|a/b\s*(?:power|feed)|redundant\s*(?:net|switch)", text))
    ups = bool(re.search(r"\bups\b|battery\s*backup", text))

    # Extract VM counts if mentioned
    profiles = []
    app_m = re.search(r"(\d+)\s*(?:app|application|web|general)\s*vms?", text)
    db_m = re.search(r"(\d+)\s*(?:db|database|sql)\s*vms?", text)
    generic_vm = re.search(r"(\d+)\s*vms?", text)
    if app_m:
        profiles.append({"name": "Application VMs", "count": max(1, int(app_m.group(1))), "cpu": 4, "ram_gb": 16, "storage_tb": 0.5})
    if db_m:
        profiles.append({"name": "Database VMs", "count": max(1, int(db_m.group(1))), "cpu": 8, "ram_gb": 32, "storage_tb": 1.0})
    if not profiles and generic_vm:
        profiles.append({"name": "General VMs", "count": max(1, int(generic_vm.group(1))), "cpu": 4, "ram_gb": 16, "storage_tb": 0.5})

    if profiles:
        req = Requirements(
            project="Custom virtualization brief",
            mode="profiles",
            profiles=profiles,
            rack_count=rack_count,
            cabinet_sku="apc-er6202",
            budget_usd=budget_usd,
            rack_power_kw=rack_power_kw,
            n_plus_one=n_plus_one,
            dual_network=dual_network,
            ups=ups,
        )
    else:
        cpu_m = re.search(r"(\d+)\s*(?:vcpu|cores?)", text)
        ram_tb_m = re.search(r"(\d+(?:\.\d+)?)\s*tb\s*(?:ram|memory)", text)
        ram_gb_m = re.search(r"(\d+)\s*gb\s*(?:ram|memory)", text)
        stor_explicit = re.search(r"(\d+(?:\.\d+)?)\s*tb\s*(?:storage|disk|nvme|raw|ssd|hdd)", text)
        stor_fallback = next(
            (m for m in re.finditer(r"(\d+(?:\.\d+)?)\s*tb(?!\s*(?:ram|memory))", text)),
            None,
        )
        stor_m = stor_explicit or stor_fallback
        cpu = max(16, int(cpu_m.group(1))) if cpu_m else (256 if "db" in text or "database" in text else 192)
        ram_gb = (
            int(round(float(ram_tb_m.group(1)) * 1024)) if ram_tb_m
            else int(ram_gb_m.group(1)) if ram_gb_m
            else (1536 if "memory" in text or "db" in text or "database" in text else 768)
        )
        storage_tb = float(stor_m.group(1)) if stor_m else (120.0 if "storage" in text else 24.0)
        req = Requirements(
            project="Custom compute brief",
            mode="totals",
            totals={"cpu": cpu, "ram_gb": ram_gb, "storage_tb": storage_tb},
            rack_count=rack_count,
            cabinet_sku="apc-er6202",
            budget_usd=budget_usd,
            rack_power_kw=rack_power_kw,
            n_plus_one=n_plus_one,
            dual_network=dual_network,
            ups=ups,
        )
    return {
        "requirements": req.model_dump(),
        "summary": f"Parsed {req.rack_count} rack(s), ${req.budget_usd:,.0f} budget, {req.rack_power_kw:g} kW/rack"
                   + (", N+1 HA" if req.n_plus_one else "")
                   + (", dual switches/PDUs" if req.dual_network else "")
                   + (", UPS" if req.ups else "") + ".",
        "provider": "rule-based",
        "model": "regex-parser",
    }


async def parse_requirements_prompt(prompt: str, provider: Provider | None = None) -> dict:
    """Parse a plain-English infrastructure brief into validated Requirements JSON."""
    text = (prompt or "").strip()
    if not text:
        raise ValueError("Enter a short description of your workload first.")
    if provider is None:
        try:
            provider = Provider.configured()
        except ValueError:
            provider = Provider("rule-based", "rule-based")
    if provider.name in {"rule-based", "mock"}:
        return _regex_parse_requirements(text)

    system_prompt = (
        "Extract data-center rack sizing requirements from the user's plain-English brief. "
        "Output ONLY a JSON object with keys: "
        "project (short title <= 60 chars), "
        "mode ('profiles' if VM groups are given, else 'totals'), "
        "totals ({cpu: int, ram_gb: int, storage_tb: float}), "
        "profiles (list of {name: str, count: int, cpu: int, ram_gb: int, storage_tb: float}; "
        "use sensible VM sizes like app=4vCPU/16GB/0.5TB, db=8vCPU/32GB/1TB, web=2vCPU/8GB/0.2TB when unspecified), "
        "rack_count (int >= 1, default 2), rack_units (int 6..42, default 42), "
        "cabinet_sku ('apc-er6202' for 1000mm STDC-compatible default or 'rc-cab' if 1070mm requested), "
        "budget_usd (number > 0, default 115000), rack_power_kw (number > 0, default 9), "
        "n_plus_one (bool, default true), dual_network (bool), ups (bool), "
        "summary (1 crisp sentence explaining what you extracted)."
    )
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            if provider.name == "ollama":
                url = provider.base_url.removesuffix("/v1") + "/api/chat"
                resp = await client.post(url, json={
                    "model": provider.model,
                    "stream": False,
                    "format": "json",
                    "options": {"temperature": 0.1},
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": text},
                    ],
                })
                resp.raise_for_status()
                parsed = json.loads(_strip_fences(resp.json()["message"]["content"]))
            else:
                url = provider.base_url + "/chat/completions"
                headers = {"Authorization": f"Bearer {provider.key}"} if provider.key else {}
                resp = None
                for attempt in range(2):
                    resp = await client.post(url, headers=headers, json={
                        "model": provider.model,
                        "temperature": 0.1,
                        "response_format": {"type": "json_object"},
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": text},
                        ],
                    })
                    if resp.status_code == 400 and "json" in (resp.text or "").lower():
                        break
                    if resp.status_code not in {429, 500, 502, 503, 504} or attempt == 1:
                        break
                    await asyncio.sleep(1.5)
                resp.raise_for_status()
                parsed = json.loads(_strip_fences(resp.json()["choices"][0]["message"]["content"]))
    except (httpx.HTTPError, JSONDecodeError, KeyError, TypeError, ValueError):
        fallback = _regex_parse_requirements(text)
        fallback["summary"] = fallback["summary"].rstrip(".") + " (AI busy — parsed locally)."
        return fallback

    summary = str(parsed.pop("summary", "") or "").strip() or "Workload brief parsed."
    # Normalize fallback totals/profiles cleanly so Pydantic validation succeeds
    if parsed.get("mode") == "profiles" and not parsed.get("profiles"):
        parsed["mode"] = "totals"
    if parsed.get("mode") == "totals" and not parsed.get("totals"):
        parsed["totals"] = {"cpu": 192, "ram_gb": 768, "storage_tb": 24}
    if parsed.get("cabinet_sku") not in {"apc-er6202", "rc-cab"}:
        parsed["cabinet_sku"] = "apc-er6202"
    req = Requirements.model_validate(parsed)
    return {
        "requirements": req.model_dump(),
        "summary": summary,
        "provider": provider.name,
        "model": provider.model,
    }


def _diff_design_changes(before: Design, after: Design) -> list[str]:
    specs = catalogue()
    def server_counts(design: Design) -> Counter:
        return Counter(
            item.sku for rack in design.racks for item in rack.items
            if item.sku in specs and specs[item.sku]["category"] in {"compute", "storage", "accelerator"}
        )
    old_c = server_counts(before)
    new_c = server_counts(after)
    diffs = []
    for sku in sorted(set(old_c) | set(new_c)):
        delta = new_c[sku] - old_c[sku]
        if delta > 0:
            diffs.append(f"+{delta} × {specs[sku]['name']}")
        elif delta < 0:
            diffs.append(f"{delta} × {specs[sku]['name']}")
    return diffs


async def fix_draft_design(
    requirements: Requirements, current: Design, provider: Provider | None = None, retries: int = 2
) -> dict:
    """Ask the configured LLM (or deterministic fallback) to repair a flagged draft design."""
    started = perf_counter()
    current_report = validate(requirements, current)
    if current_report.valid:
        return {
            "design": current,
            "report": current_report,
            "valid": True,
            "changes": [],
            "provider": "validator",
            "model": "already-valid",
            "latency_ms": round((perf_counter() - started) * 1000, 1),
            "repair_trace": [],
        }

    if provider is None:
        try:
            provider = Provider.configured()
        except ValueError:
            provider = Provider("rule-based", "rule-based")

    if provider.name in {"rule-based", "mock"}:
        fixed_option = (await asyncio.to_thread(size, requirements))[1]
        _, fixed_design, fixed_report = fixed_option
        return {
            "design": fixed_design,
            "report": fixed_report,
            "valid": fixed_report.valid,
            "changes": _diff_design_changes(current, fixed_design),
            "provider": "rule-based",
            "model": "deterministic-repair",
            "latency_ms": round((perf_counter() - started) * 1000, 1),
            "repair_trace": [{"attempt": 1, "valid": fixed_report.valid, "issues": [i.model_dump() for i in fixed_report.issues]}],
        }

    payload = {
        "strategy": "Minimal repair of existing draft",
        "requirements": requirements.model_dump(exclude={"project", "profiles", "totals"}),
        "demand": requirements.demand().model_dump(),
        "rack_ids": [r.id for r in current.racks],
        "previous_design": _chassis_counts(current),
        "issues": [issue.model_dump() for issue in current_report.issues],
        "feedback": _repair_feedback(requirements, current, current_report),
        "catalogue": _compatible_chassis_catalog(
            requirements,
            {"compute", "storage"} if provider.name == "ollama" else {"compute", "storage", "accelerator"},
        ),
    }

    trace = []
    best = None
    async with httpx.AsyncClient(timeout=22.0) as client:
        for attempt in range(retries + 1):
            t0 = perf_counter()
            tokens = None
            try:
                if provider.name == "ollama":
                    proposal, tokens = await provider.propose_chassis(client, payload)
                else:
                    proposal, tokens = await provider.propose_chassis_openai(client, payload)
                candidate = _chassis_layout(requirements, proposal)
                report = validate(requirements, candidate)
                diagnostics = [i.model_dump() for i in report.issues]
                score = (sum(i.physical for i in report.issues), len(diagnostics))
                if best is None or score < best[0]:
                    best = (score, candidate, report)
                trace.append({"attempt": attempt + 1, "valid": report.valid, "issues": diagnostics,
                              "latency_ms": round((perf_counter() - t0) * 1000, 1), "tokens": tokens})
                if report.valid:
                    break
                payload.update(
                    previous_design=_chassis_counts(candidate),
                    issues=diagnostics,
                    feedback=_repair_feedback(requirements, candidate, report),
                )
            except httpx.HTTPError as exc:
                reason = _describe_http_error(exc)
                diagnostics = [{"code": "provider_error", "message": f"AI provider error: {reason}."}]
                trace.append({"attempt": attempt + 1, "valid": False, "issues": diagnostics,
                              "latency_ms": round((perf_counter() - t0) * 1000, 1), "tokens": tokens})
                break
            except (JSONDecodeError, ValidationError, KeyError, TypeError, ValueError):
                diagnostics = [{"code": "response_format", "message": "Return valid chassis JSON for every rack."}]
                trace.append({"attempt": attempt + 1, "valid": False, "issues": diagnostics,
                              "latency_ms": round((perf_counter() - t0) * 1000, 1), "tokens": tokens})
                payload["issues"] = diagnostics

    if best is None:
        _, fallback_design, fallback_report = (await asyncio.to_thread(size, requirements))[1]
        return {
            "design": fallback_design,
            "report": fallback_report,
            "valid": fallback_report.valid,
            "changes": _diff_design_changes(current, fallback_design),
            "provider": "rule-based fallback",
            "model": provider.model,
            "latency_ms": round((perf_counter() - started) * 1000, 1),
            "repair_trace": trace,
        }

    return {
        "design": best[1],
        "report": best[2],
        "valid": best[2].valid,
        "changes": _diff_design_changes(current, best[1]),
        "provider": provider.name,
        "model": provider.model,
        "latency_ms": round((perf_counter() - started) * 1000, 1),
        "repair_trace": trace,
    }
