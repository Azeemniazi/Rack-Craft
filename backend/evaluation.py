"""Evaluate the same workloads and validation rules across sizing methods."""

from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from statistics import mean, median
from time import perf_counter
import asyncio
import json

import httpx

from .design import Requirements, size
from .llm import Provider, _generate_option
from .scenarios import scenarios


METHODS = ("Rule-based sizing", "Single model attempt", "Validated model + repair")
RESULTS = Path(__file__).resolve().parents[1] / "evaluation" / "results"


def _row(case, method, valid, metrics, latency, *, repairs=0, tokens=None, issues=()):
    return {
        "scenario": case["id"], "tier": case["tier"], "method": method, "valid": valid,
        "cost_usd": metrics["cost"] if metrics is not None else None,
        "power_kw": metrics["watts"] / 1000 if metrics is not None else None,
        "latency_ms": round(latency, 3), "repair_attempts": repairs, "tokens": tokens,
        "issues": [issue.get("code", "unknown") for issue in issues],
    }


def summarize(rows: list[dict]) -> list[dict]:
    return [
        _summarize_method(method, [row for row in rows if row["method"] == method])
        for method in METHODS
    ]


def _summarize_method(method: str, rows: list[dict]) -> dict:
    valid = [row for row in rows if row["valid"]]
    return {
        "method": method, "cases": len(rows), "valid": len(valid),
        "validity_pct": round(100 * len(valid) / len(rows), 2) if rows else 0,
        "mean_valid_cost_usd": round(mean(row["cost_usd"] for row in valid), 2) if valid else None,
        "mean_valid_power_kw": round(mean(row["power_kw"] for row in valid), 3) if valid else None,
        "median_latency_ms": round(median(row["latency_ms"] for row in rows), 3) if rows else None,
        "violations": dict(Counter(code for row in rows for code in row["issues"])),
    }


async def evaluate(provider: Provider, cases: list[dict], retries: int = 3) -> dict:
    if provider.name == "rule-based":
        raise ValueError("Choose mock or configure a model provider for the comparison.")
    rows = []
    convergence = [0] * (retries + 1)
    async with httpx.AsyncClient(timeout=90.0) as client:
        for case in cases:
            req = Requirements.model_validate(case["requirements"])
            start = perf_counter()
            baseline = (await asyncio.to_thread(size, req))[1]
            baseline_latency = (perf_counter() - start) * 1000
            report = baseline[2]
            rows.append(_row(
                case, METHODS[0], report.valid, report.totals.model_dump(), baseline_latency,
                issues=[issue.model_dump() for issue in report.issues],
            ))
            result = await _generate_option(client, provider, req, baseline, retries)
            first = result["initial_attempt"]
            trace = result["repair_trace"]
            rows.append(_row(
                case, METHODS[1], first["valid"], first["metrics"], trace[0]["latency_ms"],
                tokens=trace[0]["tokens"], issues=trace[0]["issues"],
            ))
            successful_attempt = next((entry["attempt"] for entry in trace if entry["valid"]), None)
            if successful_attempt is not None:
                for index in range(successful_attempt - 1, len(convergence)):
                    convergence[index] += 1
            measured = result["source"] != "rule-based fallback"
            token_counts = [entry["tokens"] for entry in trace]
            rows.append(_row(
                case, METHODS[2], result["valid"] and measured,
                result["report"].totals.model_dump() if measured else None,
                sum(entry["latency_ms"] for entry in trace), repairs=len(trace) - 1,
                tokens=sum(token_counts) if all(value is not None for value in token_counts) else None,
                issues=[issue.model_dump() for issue in result["report"].issues]
                if measured else trace[-1]["issues"],
            ))
            if provider.name == "groq":
                await asyncio.sleep(0.5)
    return {
        "created_at": datetime.now(timezone.utc).isoformat(),
        "provider": provider.name, "model": provider.model, "mock": provider.name == "mock",
        "cases": len(cases), "max_retries": retries, "convergence": convergence,
        "summary": summarize(rows),
        "tiers": {tier: summarize([row for row in rows if row["tier"] == tier])
                  for tier in dict.fromkeys(case["tier"] for case in cases)},
        "rows": rows,
    }


def select_scenarios(limit: int) -> list[dict]:
    cases = scenarios()
    # Select round-robin across tiers, so a small benchmark still covers every tier.
    return sorted(cases, key=lambda case: int(case["id"].rsplit("_", 1)[1]))[:limit]


def latest() -> dict | None:
    file = RESULTS / "latest_benchmark.json"
    return json.loads(file.read_text(encoding="utf-8")) if file.is_file() else None


def available_runs() -> list[dict]:
    if not RESULTS.is_dir():
        return []
    runs = []
    for path in sorted(RESULTS.glob("*/benchmark.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        runs.append({
            "slug": path.parent.name,
            "provider": data.get("provider"),
            "model": data.get("model"),
            "mock": bool(data.get("mock")),
            "cases": data.get("cases", 0),
            "created_at": data.get("created_at"),
            "summary": data.get("summary", []),
        })
    runs.sort(key=lambda item: (item["mock"], item["slug"]))
    return runs


def load_run(slug: str) -> dict | None:
    if not slug or "/" in slug or "\\" in slug or ".." in slug:
        return None
    path = RESULTS / slug / "benchmark.json"
    if not path.is_file():
        return None
    return json.loads(path.read_text(encoding="utf-8"))
