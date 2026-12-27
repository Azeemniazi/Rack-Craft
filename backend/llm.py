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

from .design import (
    Design, Report, Requirements, analyze_advisories, auto_estimate_budget, budget_guidance,
    catalogue, estimate_infra_envelope, pack_devices, size, validate,
)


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
        "server chassis only—AND keep total server chassis cost <= budget_envelope.remaining_server_budget_usd "
        "and each rack's server watts <= budget_envelope.max_server_watts_per_rack. "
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

    @classmethod
    def fallback(cls) -> "Provider | None":
        env_path = Path(__file__).with_name(".env")
        file_env = dotenv_values(env_path) if env_path.is_file() else {}

        def get_setting(key: str, default: str = "") -> str:
            val = os.environ.get(key)
            if val is not None and val.strip() != "":
                return val.strip()
            file_val = file_env.get(key)
            return file_val.strip() if isinstance(file_val, str) else default

        name = get_setting("LLM_FALLBACK_PROVIDER").lower()
        if not name or name in {"rule-based", "mock"}:
            return None
        presets = {
            "xai": "https://api.x.ai/v1",
            "openai": "https://api.openai.com/v1",
            "groq": "https://api.groq.com/openai/v1",
            "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
            "ollama": "http://127.0.0.1:11434/v1",
        }
        base = (get_setting("LLM_FALLBACK_BASE_URL") or presets.get(name, "")).rstrip("/")
        model = get_setting("LLM_FALLBACK_MODEL")
        key = get_setting("LLM_FALLBACK_API_KEY")
        if not base or not model or (not key and name != "ollama"):
            return None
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
            "keep_alive": "15m",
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


def _design_cache_key(requirements: Requirements, provider: Provider) -> str:
    import hashlib
    raw = json.dumps(
        {
            "v": 3,
            "requirements": requirements.model_dump(exclude={"project"}),
            "provider": provider.name,
            "model": provider.model,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _serialize_generate_result(
    demand,
    provider: Provider,
    options: list[dict],
    warning: str | None,
    baseline_opt,
    cached: bool = False,
    guidance: dict | None = None,
    advisories: list[dict] | None = None,
) -> dict:
    return {
        "demand": demand,
        "provider": provider.name,
        "model": provider.model,
        "options": options,
        "warning": warning,
        "cached": cached,
        "baseline": baseline_opt,
        "budget_guidance": guidance,
        "advisories": advisories if advisories is not None else [],
    }


async def _run_options(provider: Provider, requirements: Requirements, baseline: list, retries: int, deadline_s: float):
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
                    if opt.get("provider_error") and opt.get("provider_error") != "constraints_unmet":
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
    return options, fallback_count


def _design_signature(opt: dict) -> str:
    return opt["design"].model_dump_json()


def _strictly_dominated(cand: dict, others: list[dict]) -> bool:
    """Return True if another valid option is >= on capacity and <= on cost & watts, strictly better on >=1."""
    cr = cand["report"]
    if not cr.valid:
        return False
    for o in others:
        if o is cand:
            continue
        or_ = o["report"]
        if not or_.valid:
            continue
        if (
            or_.totals.cost <= cr.totals.cost
            and or_.totals.watts <= cr.totals.watts
            and or_.surviving.cpu >= cr.surviving.cpu
            and or_.surviving.ram_gb >= cr.surviving.ram_gb
            and or_.surviving.storage_tb + 1e-8 >= cr.surviving.storage_tb
        ):
            strictly_better = (
                or_.totals.cost < cr.totals.cost
                or or_.totals.watts < cr.totals.watts
                or or_.surviving.cpu > cr.surviving.cpu
                or or_.surviving.ram_gb > cr.surviving.ram_gb
                or or_.surviving.storage_tb > cr.surviving.storage_tb + 1e-8
            )
            if strictly_better:
                return True
    return False


def _reconcile_strategy_options(
    options: list[dict],
    baseline: list[tuple[str, Design, Report]],
    requirements: Requirements,
) -> list[dict]:
    """Prune dominated AI proposals and assign labels strictly by verified Python metrics."""
    deduped: list[dict] = []
    seen: set[str] = set()
    for opt in options:
        sig = _design_signature(opt)
        if sig in seen:
            continue
        seen.add(sig)
        deduped.append(opt)

    valid_ai = [o for o in deduped if o["valid"]]
    pool = [o for o in deduped if not _strictly_dominated(o, valid_ai)] if valid_ai else list(deduped)
    pool_sigs = {_design_signature(o) for o in pool}

    cheapest_valid_ai = min((o["report"].totals.cost for o in pool if o["valid"]), default=None)
    valid_base = [entry for entry in baseline if entry[2].valid]
    base_cheapest = min((e[2].totals.cost for e in valid_base), default=None)
    need_baseline = (
        len([o for o in pool if o["valid"]]) < 3
        or (cheapest_valid_ai is not None and base_cheapest is not None and cheapest_valid_ai > base_cheapest * 1.25)
    )
    if need_baseline:
        for b_name, b_design, b_report in baseline:
            sig = b_design.model_dump_json()
            if sig in pool_sigs:
                continue
            cand = serialize_option(b_name, b_design, b_report, []) | {
                "source": "rule-based",
                "initial_attempt": {"valid": b_report.valid, "metrics": b_report.totals.model_dump()},
                "provider_error": None,
            }
            pool.append(cand)
            pool_sigs.add(sig)
        valid_all = [o for o in pool if o["valid"]]
        if valid_all:
            pool = [o for o in pool if not _strictly_dominated(o, valid_all)]

    if not pool:
        return options

    def invalid_penalty(o):
        r = o["report"]
        if o["valid"]:
            return (0, 0, 0, 0.0)
        phys = sum(1 for i in r.issues if i.physical)
        non_budget = sum(1 for i in r.issues if i.code != "budget")
        budget_over = max(0.0, r.totals.cost - float(requirements.budget_usd))
        return (1, phys, non_budget, budget_over)

    def cost_key(o):
        r = o["report"]
        return (*invalid_penalty(o), r.totals.cost, r.totals.watts)

    def headroom_key(o):
        r = o["report"]
        if o["valid"]:
            return (0, 0, 0, 0.0, -r.surviving.cpu, -r.surviving.ram_gb, -r.surviving.storage_tb, r.totals.cost, r.totals.watts)
        return (*invalid_penalty(o), -r.surviving.cpu, -r.surviving.ram_gb, r.totals.cost)

    lowest = min(pool, key=cost_key)
    rem_after_low = [o for o in pool if o is not lowest]
    headroom = min(rem_after_low, key=headroom_key) if rem_after_low else lowest
    rem_for_bal = [o for o in rem_after_low if o is not headroom]

    power_cap = max(1.0, requirements.rack_power_kw * 1000 * requirements.rack_count)
    budget_cap = max(1.0, float(requirements.budget_usd))
    demand = requirements.demand()

    def avg_surv_ratio(o):
        r = o["report"]
        ratios = []
        for f in ("cpu", "ram_gb", "storage_tb"):
            rv = getattr(demand, f)
            if rv > 0:
                surv = getattr(r.surviving, f) if requirements.n_plus_one else getattr(r.totals, f)
                ratios.append(surv / rv)
        return sum(ratios) / len(ratios) if ratios else 1.0

    def balanced_key(o):
        r = o["report"]
        in_between = lowest["report"].totals.cost <= r.totals.cost <= headroom["report"].totals.cost
        ratio = avg_surv_ratio(o)
        bloat = max(0.0, ratio - 1.6)
        dist = abs(ratio - 1.30)
        norm = r.totals.watts / power_cap + r.totals.cost / budget_cap
        return (*invalid_penalty(o), not in_between, round(bloat * 3.0 + dist * 1.4 + norm * 0.65, 4), r.totals.cost)

    if rem_for_bal:
        balanced = min(rem_for_bal, key=balanced_key)
    elif rem_after_low:
        balanced = headroom
    else:
        balanced = lowest

    # Ensure strictly monotonic labeling: lowest <= balanced <= headroom when all valid
    if (
        balanced is not headroom
        and lowest["valid"] and balanced["valid"] and headroom["valid"]
        and balanced["report"].totals.cost > headroom["report"].totals.cost
    ):
        balanced, headroom = headroom, balanced

    return [
        {**lowest, "name": "Lowest cost"},
        {**balanced, "name": "Balanced"},
        {**headroom, "name": "Most headroom"},
    ]


async def generate_designs(requirements: Requirements, retries: int = 2,
                           provider: Provider | None = None,
                           deadline_s: float = 28.0) -> dict:
    from . import projects

    provider = provider or Provider.configured()
    baseline = await asyncio.to_thread(size, requirements)
    guidance = budget_guidance(requirements, baseline)
    baseline_opt = (
        serialize_option("Rule-based reference", *baseline[1][1:], [])
        if provider.name != "rule-based" else None
    )
    warning: str | None = None
    if provider.name == "rule-based":
        options = [serialize_option(*entry, []) for entry in baseline]
        advisories = analyze_advisories(requirements, baseline)
        return _serialize_generate_result(
            requirements.demand(), provider, options, None, None,
            cached=False, guidance=guidance, advisories=advisories,
        )

    cacheable = provider.name not in {"rule-based", "mock"} and provider.key != "test-key"
    cache_key = _design_cache_key(requirements, provider) if cacheable else None
    if cache_key:
        try:
            cached = projects.get_llm_cache(cache_key)
            if cached and cached.get("options"):
                cached["cached"] = True
                cached["budget_guidance"] = cached.get("budget_guidance") or guidance
                if "advisories" not in cached:
                    cached["advisories"] = guidance.get("advisories", [])
                return cached
        except Exception:
            pass

    active_provider = provider
    options, fallback_count = await _run_options(active_provider, requirements, baseline, retries, deadline_s)

    if fallback_count and active_provider.name != "mock":
        secondary = Provider.fallback()
        if secondary is not None and (secondary.name, secondary.model) != (active_provider.name, active_provider.model):
            sec_options, sec_fallback = await _run_options(secondary, requirements, baseline, min(retries, 1), min(deadline_s, 20.0))
            if sec_fallback < fallback_count:
                active_provider = secondary
                options = sec_options
                fallback_count = sec_fallback
                warning = f"Primary provider unavailable — fulfilled via secondary failover ({secondary.name} · {secondary.model})."

    if fallback_count and active_provider.name != "mock":
        fallbacks = [
            opt for opt in options
            if opt.get("provider_error") or opt.get("source") == "rule-based fallback"
        ]
        if fallbacks and all(opt.get("provider_error") == "constraints_unmet" for opt in fallbacks):
            warning = (
                "AI proposals exceeded budget or constraint limits — showing verified in-budget "
                "deterministic designs for affected options (inspect Validation details for the AI trace)."
            )
        else:
            label = active_provider.name.title()
            warning = (
                f"{label} API rate limit or timeout reached — showing verified deterministic designs "
                "for affected options. Retry AI in ~30s or continue with these verified plans."
            )

    if active_provider.name not in {"rule-based", "mock"}:
        options = _reconcile_strategy_options(options, baseline, requirements)

    advisories = analyze_advisories(
        requirements,
        [(o["name"], o["design"], o["report"]) for o in options],
    )
    result = _serialize_generate_result(
        requirements.demand(), active_provider, options, warning, baseline_opt,
        cached=False, guidance=guidance, advisories=advisories,
    )

    if cacheable and fallback_count == 0 and all(opt.get("valid") for opt in options):
        try:
            payload = json.loads(json.dumps({
                "demand": result["demand"].model_dump(),
                "provider": result["provider"],
                "model": result["model"],
                "options": [
                    {
                        **opt,
                        "design": opt["design"].model_dump(),
                        "report": opt["report"].model_dump(),
                    }
                    for opt in result["options"]
                ],
                "warning": None,
                "cached": False,
                "budget_guidance": guidance,
                "advisories": advisories,
                "baseline": {
                    **baseline_opt,
                    "design": baseline_opt["design"].model_dump(),
                    "report": baseline_opt["report"].model_dump(),
                } if baseline_opt else None,
            }))
            projects.set_llm_cache(_design_cache_key(requirements, active_provider), active_provider.name, active_provider.model, payload)
        except Exception:
            pass

    return result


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
    strategy_guidance = {
        "Lowest cost": (
            "Minimize total USD cost: choose the fewest/cheapest servers that barely clear demand "
            "and N+1 without over-provisioning."
        ),
        "Balanced": (
            "Balance cost, power, and ~20-40% growth headroom above demand and N+1."
        ),
        "Most headroom": (
            "Maximize surviving N+1 CPU, RAM, and storage while staying within "
            "budget_envelope.remaining_server_budget_usd and max_server_watts_per_rack."
        ),
    }.get(name, "")
    payload = {
        "strategy": name,
        "strategy_guidance": strategy_guidance,
        "requirements": requirements.model_dump(exclude={"project", "profiles", "totals"}),
        "demand": requirements.demand().model_dump(),
        "budget_envelope": estimate_infra_envelope(requirements),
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
    if best is None or (not best[2].valid and baseline_report.valid):
        return serialize_option(name, baseline_design, baseline_report, trace) | {
            "source": "rule-based fallback", "initial_attempt": first,
            "provider_error": provider_error or "constraints_unmet",
        }
    return serialize_option(name, best[1], best[2], trace) | {
        "source": provider.name, "initial_attempt": first,
        "provider_error": provider_error,
    }


def _has_explicit_budget(text: str) -> bool:
    low = (text or "").lower()
    if re.search(r"\$\s*\d", low):
        return True
    if re.search(r"\b(?:budget|usd|cap|spend|cost)\b", low):
        return True
    if re.search(r"\b(?:under|max|<=?)\s*\$?\s*\d+(?:\.\d+)?\s*(?:k|thousand|m|million)\b", low):
        return True
    return False


def _regex_parse_requirements(prompt: str) -> dict:
    """Deterministic fallback parser for natural-language workload briefs."""
    text = prompt.lower()
    racks_m = re.search(r"(\d+)\s*[- ]?racks?", text)
    rack_count = max(1, min(40, int(racks_m.group(1)))) if racks_m else 2

    budget_usd = None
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
    explicit_budget = budget_usd is not None
    req_budget = budget_usd if explicit_budget else 10_000_000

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
            budget_usd=req_budget,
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
            budget_usd=req_budget,
            rack_power_kw=rack_power_kw,
            n_plus_one=n_plus_one,
            dual_network=dual_network,
            ups=ups,
        )
    auto_note = ""
    if not explicit_budget:
        recommended, _ = auto_estimate_budget(req)
        req = req.model_copy(update={"budget_usd": recommended})
        auto_note = f"auto-estimated ${req.budget_usd:,.0f} budget"
    budget_label = auto_note if not explicit_budget else f"${req.budget_usd:,.0f} budget"
    return {
        "requirements": req.model_dump(),
        "summary": f"Parsed {req.rack_count} rack(s), {budget_label}, {req.rack_power_kw:g} kW/rack"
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
        "cabinet_sku ('apc-er6202' for 1000mm data-center-compatible default or 'rc-cab' if 1070mm requested), "
        "budget_usd (number > 0, or null if the user did not mention a budget), rack_power_kw (number > 0, default 9), "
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
                    "keep_alive": "15m",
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
        secondary = Provider.fallback()
        if secondary is not None and (secondary.name, secondary.model) != (provider.name, provider.model):
            try:
                return await parse_requirements_prompt(text, provider=secondary)
            except Exception:
                pass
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
    raw_budget = parsed.get("budget_usd")
    needs_auto_budget = raw_budget is None or (
        not _has_explicit_budget(text) and float(raw_budget) == 115000
    )
    if raw_budget is None:
        parsed["budget_usd"] = 10_000_000
    req = Requirements.model_validate(parsed)
    if needs_auto_budget:
        recommended, _ = auto_estimate_budget(req)
        req = req.model_copy(update={"budget_usd": recommended})
        summary = summary.rstrip(".") + f" (auto-estimated ${recommended:,.0f} budget)."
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
        "budget_envelope": estimate_infra_envelope(requirements),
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


def _diff_report(before_design: Design, before_report: Report, after_design: Design, after_report: Report) -> dict:
    """Compute structured hardware and telemetry deltas between two designs."""
    changes = _diff_design_changes(before_design, after_design)
    # Also surface infrastructure changes (cabinet, switch, PDU, UPS)
    specs = catalogue()
    def infra_counts(design: Design) -> Counter:
        return Counter(
            item.sku for rack in design.racks for item in rack.items
            if item.sku in specs and specs[item.sku]["category"] not in {"compute", "storage", "accelerator"}
        )
    old_i, new_i = infra_counts(before_design), infra_counts(after_design)
    for sku in sorted(set(old_i) | set(new_i)):
        delta = new_i[sku] - old_i[sku]
        if delta > 0:
            changes.append(f"+{delta} × {specs[sku]['name']}")
        elif delta < 0:
            changes.append(f"{delta} × {specs[sku]['name']}")
    return {
        "changes": changes,
        "cost_delta": int(after_report.totals.cost - before_report.totals.cost),
        "watts_delta": int(after_report.totals.watts - before_report.totals.watts),
        "cpu_delta": int(after_report.totals.cpu - before_report.totals.cpu),
        "ram_delta": int(after_report.totals.ram_gb - before_report.totals.ram_gb),
        "storage_delta": round(float(after_report.totals.storage_tb - before_report.totals.storage_tb), 2),
        "valid_before": before_report.valid,
        "valid_after": after_report.valid,
        "issues_after": [i.model_dump() for i in after_report.issues],
    }


def _current_server_lists(design: Design) -> list[list[str]]:
    specs = catalogue()
    return [
        [
            item.sku for item in rack.items
            if item.sku in specs and specs[item.sku]["category"] in {"compute", "storage", "accelerator"}
        ]
        for rack in design.racks
    ]


def _explain_design_text(requirements: Requirements, current: Design, report: Report) -> str:
    specs = catalogue()
    target = requirements.demand()
    counts = Counter(
        item.sku for rack in current.racks for item in rack.items
        if item.sku in specs and specs[item.sku]["category"] in {"compute", "storage", "accelerator"}
    )
    server_summary = ", ".join(f"{qty}× {specs[sku]['name']}" for sku, qty in counts.items()) or "no servers installed yet"
    rack_loads = ", ".join(
        f"{rid}: {m.watts / 1000:.2f} kW ({m.occupied_u}U)"
        for rid, m in report.racks.items()
    )
    status = "VALID (passes all capacity, power, N+1 and budget checks)" if report.valid else f"DRAFT ({len(report.issues)} issue(s): {'; '.join(i.message for i in report.issues[:3])})"
    lines = [
        f"Status: {status}.",
        f"Hardware: {server_summary} across {len(current.racks)} rack(s) ({rack_loads}).",
        f"Totals: {report.totals.cpu} vCPU (target {target.cpu}), {report.totals.ram_gb} GB RAM (target {target.ram_gb} GB), "
        f"{report.totals.storage_tb:g} TB raw (target {target.storage_tb:g} TB), {report.totals.watts / 1000:.2f} kW peak, "
        f"${report.totals.cost:,} vs ${requirements.budget_usd:,.0f} budget.",
    ]
    if requirements.n_plus_one:
        lines.append(
            f"N+1 survival (losing the single largest host): {report.surviving.cpu} vCPU, "
            f"{report.surviving.ram_gb} GB RAM, {report.surviving.storage_tb:g} TB raw."
        )
    if requirements.ups or requirements.dual_network:
        extras = []
        if requirements.dual_network:
            extras.append("dual ToR switches & A/B PDUs")
        if requirements.ups:
            extras.append("rack-mount UPS")
        lines.append(f"Resilience gear enabled: {', '.join(extras)}.")
    return " ".join(lines)


def _deterministic_copilot(requirements: Requirements, current: Design, report: Report, instruction: str) -> dict:
    """Grounded deterministic Copilot for explanations and validated natural-language edits."""
    text = (instruction or "").strip()
    low = text.lower()
    specs = catalogue()

    edit_verbs = (
        "cheaper", "cut ", "reduce", "save ", "lower cost", "lower budget", "budget",
        "gpu", "l40s", "h100", "accelerator", "ai node",
        "hpe", "proliant", "dell", "poweredge", "lenovo", "thinksystem",
        "ups", "battery", "dual switch", "dual network", "redundant switch", "a/b",
        "balance", "redistribute", "even out", "add server", "add host", "add node",
        "add compute", "more compute", "more cpu", "more capacity", "remove server",
        "drop host", "drop server", "fix",
    )
    is_question = any(
        phrase in low for phrase in (
            "explain", "why ", "why?", "how much", "summary", "summarize",
            "what is", "what happens", "if a server fails", "fail", "survive",
            "tell me about", "overview", "status", "breakdown", "cost breakdown",
        )
    ) and not any(v in low for v in ("make it", "switch to", "swap to", "add ", "remove ", "cut ", "reduce", "upgrade", "balance"))

    if is_question or not any(v in low for v in edit_verbs):
        return {
            "mode": "answer",
            "reply": _explain_design_text(requirements, current, report),
            "proposed_design": None,
            "proposed_report": None,
            "proposed_requirements": None,
            "diff": None,
        }

    eff_reqs = requirements.model_copy(deep=True)
    server_lists = _current_server_lists(current)
    if not any(server_lists):
        base = size(eff_reqs)[1]
        server_lists = _current_server_lists(base[1])
    reply = ""

    if any(k in low for k in ("gpu", "l40s", "h100", "accelerator", "ai node")):
        gpu_sku = "lenovo-sr675-h100" if "h100" in low else "dell-r760xa-l40s"
        gpu_spec = specs[gpu_sku]
        cab_note = ""
        if specs.get(eff_reqs.cabinet_sku, {}).get("rail_depth_m", 0) < gpu_spec["depth_m"]:
            eff_reqs.cabinet_sku = "rc-cab"
            cab_note = " Switched enclosure to APC AR3100 (915 mm mounting depth) to fit the GPU chassis."
        target_idx = min(range(len(server_lists)), key=lambda i: sum(specs[s]["watts"] for s in server_lists[i]))
        server_lists[target_idx].append(gpu_sku)
        proposed_design = pack_devices(eff_reqs, server_lists)
        reply = f"Added 1× {gpu_spec['name']} to Rack {target_idx + 1}.{cab_note}"

    elif any(k in low for k in ("cheaper", "cut ", "reduce", "save ", "lower cost", "lower budget", "fix")):
        savings_m = re.search(r"\$?\s*(\d+(?:\.\d+)?)\s*(k|thousand)?", low)
        savings_note = ""
        if savings_m and any(k in low for k in ("cut", "save", "reduce", "cheaper")):
            amt = float(savings_m.group(1))
            if savings_m.group(2):
                amt *= 1000
            if amt >= 1000:
                savings_note = f" (targeting ~${amt:,.0f} savings)"
        # Compare all rule-based strategies and pick the lowest-cost valid plan (or lowest-cost overall)
        candidates = size(eff_reqs)
        valid_cands = [c for c in candidates if c[2].valid]
        pool = valid_cands or candidates
        best = min(pool, key=lambda c: (c[2].totals.cost, len(c[2].issues)))
        proposed_design = best[1]
        if best[2].totals.cost >= report.totals.cost:
            # Try removing one excess host while preserving validity if possible
            flat = [s for lst in server_lists for s in lst]
            if len(flat) > 1:
                for idx in range(len(flat) - 1, -1, -1):
                    trial_flat = flat[:idx] + flat[idx + 1:]
                    buckets = [[] for _ in range(eff_reqs.rack_count)]
                    for pos, s in enumerate(trial_flat):
                        buckets[pos % len(buckets)].append(s)
                    trial_design = pack_devices(eff_reqs, buckets)
                    trial_report = validate(eff_reqs, trial_design)
                    if trial_report.valid and trial_report.totals.cost < proposed_design_cost(best[2]):
                        proposed_design = trial_design
                        break
        reply = f"Selected the lowest-cost configuration meeting your workload{savings_note} and validated every constraint."

    elif any(k in low for k in ("hpe", "proliant", "dell", "poweredge", "lenovo", "thinksystem")):
        vendor = "HPE" if any(k in low for k in ("hpe", "proliant")) else ("Lenovo" if any(k in low for k in ("lenovo", "thinksystem")) else "Dell")
        vendor_compute = [s for s in specs.values() if s["category"] == "compute" and s["name"].startswith(vendor)]
        if vendor_compute:
            demand = eff_reqs.demand()
            best_pair = None
            for comp in vendor_compute:
                from math import ceil
                hosts = max(
                    eff_reqs.rack_count,
                    max(ceil(getattr(demand, key) / comp[key]) for key in ("cpu", "ram_gb", "storage_tb"))
                    + int(eff_reqs.n_plus_one),
                )
                buckets = [[] for _ in range(eff_reqs.rack_count)]
                for pos, s in enumerate([comp["id"]] * min(hosts, eff_reqs.rack_count * eff_reqs.rack_units)):
                    buckets[pos % len(buckets)].append(s)
                cand_d = pack_devices(eff_reqs, buckets)
                cand_r = validate(eff_reqs, cand_d)
                score = (sum(i.physical for i in cand_r.issues), len(cand_r.issues), cand_r.totals.cost)
                if best_pair is None or score < best_pair[0]:
                    best_pair = (score, cand_d, comp["name"])
            proposed_design = best_pair[1]
            reply = f"Swapped compute fleet to {vendor} using {best_pair[2]} nodes sized for your demand."
        else:
            proposed_design = current
            reply = f"No {vendor} compute servers were found in the catalogue."

    elif any(k in low for k in ("dual switch", "dual network", "redundant switch", "a/b")) or "ups" in low or "battery" in low:
        toggled = []
        if any(k in low for k in ("dual switch", "dual network", "redundant switch", "a/b")):
            eff_reqs.dual_network = True
            toggled.append("dual ToR switches & A/B PDUs")
        if "ups" in low or "battery" in low:
            eff_reqs.ups = True
            toggled.append("rack-mount UPS")
        proposed_design = pack_devices(eff_reqs, server_lists)
        reply = f"Enabled {' and '.join(toggled)} and repacked all racks with Python validation."

    elif any(k in low for k in ("balance", "redistribute", "even out")):
        flat = [s for lst in server_lists for s in lst]
        buckets = [[] for _ in range(eff_reqs.rack_count)]
        for pos, s in enumerate(flat):
            buckets[pos % len(buckets)].append(s)
        proposed_design = pack_devices(eff_reqs, buckets)
        reply = f"Redistributed {len(flat)} chassis evenly across all {eff_reqs.rack_count} rack(s)."

    elif any(k in low for k in ("remove server", "drop host", "drop server")):
        target_idx = max(range(len(server_lists)), key=lambda i: len(server_lists[i]))
        if server_lists[target_idx]:
            removed = server_lists[target_idx].pop()
            proposed_design = pack_devices(eff_reqs, server_lists)
            reply = f"Removed 1× {specs[removed]['name']} from Rack {target_idx + 1} and re-validated."
        else:
            return {
                "mode": "answer",
                "reply": "There are no server chassis left to remove.",
                "proposed_design": None, "proposed_report": None,
                "proposed_requirements": None, "diff": None,
            }
    else:
        flat_compute = [s for lst in server_lists for s in lst if specs[s]["category"] == "compute"]
        add_sku = Counter(flat_compute).most_common(1)[0][0] if flat_compute else "rc-c48"
        target_idx = min(range(len(server_lists)), key=lambda i: sum(specs[s]["watts"] for s in server_lists[i]))
        server_lists[target_idx].append(add_sku)
        proposed_design = pack_devices(eff_reqs, server_lists)
        reply = f"Added 1× {specs[add_sku]['name']} to Rack {target_idx + 1} for extra capacity and N+1 headroom."

    proposed_report = validate(eff_reqs, proposed_design)
    return {
        "mode": "edit",
        "reply": reply,
        "proposed_design": proposed_design,
        "proposed_report": proposed_report,
        "proposed_requirements": eff_reqs,
        "diff": _diff_report(current, report, proposed_design, proposed_report),
    }


def proposed_design_cost(report: Report) -> int:
    return report.totals.cost


async def copilot_design(
    requirements: Requirements,
    current: Design,
    instruction: str,
    history: list[dict] | None = None,
    provider: Provider | None = None,
) -> dict:
    """Interactive multi-turn Rack Studio AI Copilot with Python-validated edit diffs."""
    started = perf_counter()
    text = (instruction or "").strip()
    if not text:
        raise ValueError("Enter a question or edit instruction for the copilot.")
    current_report = validate(requirements, current)

    if provider is None:
        try:
            provider = Provider.configured()
        except ValueError:
            provider = Provider("rule-based", "rule-based")

    if provider.name in {"rule-based", "mock"}:
        out = _deterministic_copilot(requirements, current, current_report, text)
        return out | {
            "provider": provider.name,
            "model": "deterministic-copilot",
            "latency_ms": round((perf_counter() - started) * 1000, 1),
        }

    specs = catalogue()
    allowed_cats = {"compute", "storage", "accelerator"}
    system_prompt = (
        "You are RackCraft's Rack Studio Engineering Copilot. "
        "You either ANSWER a question about the current rack design using the exact provided telemetry, "
        "OR propose an EDIT to the server chassis counts and optional enclosure/redundancy flags. "
        "Output ONLY a JSON object with keys: "
        "mode ('answer' or 'edit'), "
        "reply (concise 1-3 sentence technical response using exact numbers from the supplied report), "
        "requirements_patch (null or subset of {ups: bool, dual_network: bool, n_plus_one: bool, cabinet_sku: 'apc-er6202'|'rc-cab'}), "
        "racks (null if mode='answer'; if mode='edit', array of exactly rack_count lists of {sku, quantity} server chassis only). "
        "Never invent SKUs or claim a design is valid unless metrics support it. "
        "Note: GPU chassis (depth_m > 0.838) require cabinet_sku='rc-cab'."
    )
    compact_history = [
        {"role": m.get("role", "user"), "content": str(m.get("content", ""))[:300]}
        for m in (history or [])[-4:]
        if m.get("role") in {"user", "assistant"}
    ]
    user_payload = {
        "instruction": text,
        "requirements": requirements.model_dump(exclude={"project", "profiles", "totals"}),
        "demand": requirements.demand().model_dump(),
        "current_racks": _chassis_counts(current)["racks"],
        "current_totals": current_report.totals.model_dump(),
        "surviving_n_plus_one": current_report.surviving.model_dump(),
        "valid": current_report.valid,
        "issues": [i.message for i in current_report.issues[:6]],
        "catalogue": [
            {k: spec[k] for k in ("id", "name", "category", "u", "cpu", "ram_gb", "storage_tb", "watts", "price", "depth_m")}
            for spec in specs.values()
            if spec["category"] in allowed_cats
        ],
    }

    try:
        async with httpx.AsyncClient(timeout=18.0) as client:
            if provider.name == "ollama":
                url = provider.base_url.removesuffix("/v1") + "/api/chat"
                resp = await client.post(url, json={
                    "model": provider.model,
                    "stream": False,
                    "keep_alive": "15m",
                    "format": "json",
                    "options": {"temperature": 0.1},
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        *compact_history,
                        {"role": "user", "content": json.dumps(user_payload, separators=(",", ":"))},
                    ],
                })
                resp.raise_for_status()
                parsed = json.loads(_strip_fences(resp.json()["message"]["content"]))
            else:
                url = provider.base_url + "/chat/completions"
                headers = {"Authorization": f"Bearer {provider.key}"} if provider.key else {}
                body = {
                    "model": provider.model,
                    "temperature": 0.15,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        *compact_history,
                        {"role": "user", "content": json.dumps(user_payload, separators=(",", ":"))},
                    ],
                }
                resp = await client.post(url, headers=headers, json=body)
                if resp.status_code == 400 and "response_format" in body and "json" in (resp.text or "").lower():
                    body.pop("response_format", None)
                    resp = await client.post(url, headers=headers, json=body)
                resp.raise_for_status()
                parsed = json.loads(_strip_fences(resp.json()["choices"][0]["message"]["content"]))

        mode = parsed.get("mode", "answer")
        reply = str(parsed.get("reply") or "").strip() or "Updated rack proposal ready for review."
        if mode != "edit" or not isinstance(parsed.get("racks"), list):
            return {
                "mode": "answer",
                "reply": reply,
                "proposed_design": None,
                "proposed_report": None,
                "proposed_requirements": None,
                "diff": None,
                "provider": provider.name,
                "model": provider.model,
                "latency_ms": round((perf_counter() - started) * 1000, 1),
            }

        eff_reqs = requirements.model_copy(deep=True)
        patch = parsed.get("requirements_patch")
        if isinstance(patch, dict):
            for key in ("ups", "dual_network", "n_plus_one"):
                if isinstance(patch.get(key), bool):
                    setattr(eff_reqs, key, patch[key])
            if patch.get("cabinet_sku") in {"apc-er6202", "rc-cab"}:
                eff_reqs.cabinet_sku = patch["cabinet_sku"]

        proposed_design = _chassis_layout(eff_reqs, {"racks": parsed["racks"]})
        proposed_report = validate(eff_reqs, proposed_design)

        # Run 1 bounded repair pass if the LLM's edit introduced validation violations
        if not proposed_report.valid:
            try:
                repair_payload = {
                    **user_payload,
                    "previous_design": _chassis_counts(proposed_design),
                    "issues": [i.model_dump() for i in proposed_report.issues],
                    "feedback": _repair_feedback(eff_reqs, proposed_design, proposed_report),
                }
                async with httpx.AsyncClient(timeout=14.0) as repair_client:
                    if provider.name == "ollama":
                        repair_raw, _ = await provider.propose_chassis(repair_client, repair_payload)
                    else:
                        repair_raw, _ = await provider.propose_chassis_openai(repair_client, repair_payload)
                repaired_design = _chassis_layout(eff_reqs, repair_raw)
                repaired_report = validate(eff_reqs, repaired_design)
                before_score = (sum(i.physical for i in proposed_report.issues), len(proposed_report.issues))
                after_score = (sum(i.physical for i in repaired_report.issues), len(repaired_report.issues))
                if after_score < before_score:
                    proposed_design, proposed_report = repaired_design, repaired_report
            except (httpx.HTTPError, JSONDecodeError, ValidationError, KeyError, TypeError, ValueError):
                pass

        diff = _diff_report(current, current_report, proposed_design, proposed_report)
        cost_sign = "+" if diff["cost_delta"] >= 0 else "-"
        verified_note = (
            f" Verified: ${proposed_report.totals.cost:,} ({cost_sign}${abs(diff['cost_delta']):,}), "
            f"{proposed_report.totals.watts / 1000:.2f} kW, {proposed_report.totals.cpu} vCPU."
        )
        return {
            "mode": "edit",
            "reply": reply + verified_note,
            "proposed_design": proposed_design,
            "proposed_report": proposed_report,
            "proposed_requirements": eff_reqs,
            "diff": diff,
            "provider": provider.name,
            "model": provider.model,
            "latency_ms": round((perf_counter() - started) * 1000, 1),
        }
    except (httpx.HTTPError, JSONDecodeError, ValidationError, KeyError, TypeError, ValueError):
        secondary = Provider.fallback()
        if secondary is not None and (secondary.name, secondary.model) != (provider.name, provider.model):
            try:
                return await copilot_design(requirements, current, text, history, provider=secondary)
            except Exception:
                pass
        out = _deterministic_copilot(requirements, current, current_report, text)
        if out["mode"] == "answer":
            out["reply"] = out["reply"] + " (Computed locally — AI provider busy.)"
        else:
            diff = out["diff"]
            cost_sign = "+" if diff["cost_delta"] >= 0 else "-"
            out["reply"] = (
                out["reply"]
                + f" Verified: ${out['proposed_report'].totals.cost:,} ({cost_sign}${abs(diff['cost_delta']):,}), "
                + f"{out['proposed_report'].totals.watts / 1000:.2f} kW, {out['proposed_report'].totals.cpu} vCPU."
                + " (Local validated solver — AI provider busy.)"
            )
        return out | {
            "provider": "rule-based fallback",
            "model": provider.model,
            "latency_ms": round((perf_counter() - started) * 1000, 1),
        }
