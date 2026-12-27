"""Customer Request AI intake: power splitting, partial-U colocation & turnkey routing."""

import asyncio
import hashlib
import json
import re
from math import ceil
from typing import Literal

import httpx
from pydantic import BaseModel, Field

from .llm import Provider, _strip_fences, parse_requirements_prompt
from .placement import (
    PlacementRequest,
    RackDemand,
    UtilityEvidence,
    diagnose_placement,
    rank_placements,
    read_floor,
    read_site_evidence,
)


class CustomerRequestInput(BaseModel):
    request_text: str = Field(min_length=3, max_length=1200)
    site_max_kw_per_rack: float = Field(default=7.0, gt=0.5, le=40.0)
    preferred_pod: str | None = None
    allow_shared_operational: bool = True


class ExtractedCustomerNeed(BaseModel):
    request_type: Literal["colocation_ru", "dedicated_racks", "turnkey_hardware"]
    title: str = "Customer colocation request"
    total_power_kw: float | None = Field(default=None, gt=0)
    power_per_rack_kw: float | None = Field(default=None, gt=0)
    requested_racks: int | None = Field(default=None, ge=1, le=60)
    requested_u: int | None = Field(default=None, ge=1, le=200)
    network_ports: int = Field(default=4, ge=0, le=128)
    dual_power: bool = True
    preferred_pod: str | None = None
    max_kw_per_rack_override: float | None = Field(default=None, gt=0.5, le=40.0)
    ai_rationale: str = ""


def _extract_regex(text: str, site_max_kw: float) -> ExtractedCustomerNeed:
    low = text.lower()

    pod_m = re.search(r"\bpod[-\s]?0?([1-4])\b", low)
    preferred_pod = f"POD-0{pod_m.group(1)}" if pod_m else None

    # Check if customer explicitly specifies a site max power/rack cap
    cap_m = re.search(
        r"(?:max|limit|support|cap)[^.\n]{0,28}?(\d+(?:\.\d+)?)\s*kw\s*(?:/|per)\s*rack", low
    )
    cap_override = float(cap_m.group(1)) if cap_m else None

    # Power per rack vs total power
    per_rack_m = re.search(r"(\d+(?:\.\d+)?)\s*kw\s*(?:/|per)\s*rack", low)
    # Exclude cap phrase if matched same position
    power_per_rack_kw = None
    if per_rack_m and (not cap_m or per_rack_m.start(1) != cap_m.start(1)):
        power_per_rack_kw = float(per_rack_m.group(1))

    total_kw = None
    total_m = re.search(r"(?:total(?:\s+power)?|need|want|wants|require|requires)\s*(?:of|is|:)?\s*(\d+(?:\.\d+)?)\s*kw", low)
    if total_m and (not cap_m or total_m.start(1) != cap_m.start(1)):
        total_kw = float(total_m.group(1))
    else:
        for m in re.finditer(r"(\d+(?:\.\d+)?)\s*kw", low):
            if cap_m and m.start(1) == cap_m.start(1):
                continue
            if per_rack_m and m.start(1) == per_rack_m.start(1):
                continue
            total_kw = float(m.group(1))
            break

    # Rack count (ignore "per rack")
    racks_m = re.search(r"\b(\d+)\s*(?:full\s+|dedicated\s+|colocation\s+|colo\s+)?(?:racks?|cabinets?)\b", low)
    requested_racks = int(racks_m.group(1)) if racks_m else None

    # Rack units (partial U colocation)
    u_m = re.search(r"\b(\d+)\s*(?:u|ru|rack\s*units?)\b", low)
    requested_u = int(u_m.group(1)) if u_m else None
    if requested_u is None and re.search(r"\bhalf\s*[- ]?rack\b", low):
        requested_u = 20
    elif requested_u is None and re.search(r"\bquarter\s*[- ]?rack\b", low):
        requested_u = 10

    ports_m = re.search(r"\b(\d+)\s*(?:network\s+|switch\s+|eth(?:ernet)?\s*)?ports?\b", low)
    network_ports = int(ports_m.group(1)) if ports_m else 4
    dual_power = not bool(re.search(r"\bsingle\s*(?:feed|power|pdu)\b", low))

    has_compute_words = bool(re.search(r"\b(?:vcpu|cores?|gb\s*ram|tb\s*ram|vms?|virtual\s+machines?|tb\s*(?:storage|raw|nvme|disk)|turnkey|servers?\s+and)\b", low))
    is_partial_u = (
        requested_u is not None
        and requested_u <= 40
        and not re.search(r"\b(?:full|complete|dedicated)\s+(?:42u\s+)?racks?\b", low)
        and (requested_racks is None or requested_racks <= 1)
    )
    if re.search(r"\bnot\s+a?\s*(?:complete|full)\s*rack|partial\s*rack|shared\s*rack|half\s*rack|quarter\s*rack|colocation\s+of\s+(?:rack\s+)?units?\b", low):
        is_partial_u = True
        requested_u = requested_u or 12

    if has_compute_words and not is_partial_u:
        return ExtractedCustomerNeed(
            request_type="turnkey_hardware",
            title="Turnkey hardware & hosting request",
            total_power_kw=total_kw,
            power_per_rack_kw=power_per_rack_kw,
            requested_racks=requested_racks,
            network_ports=network_ports,
            dual_power=dual_power,
            preferred_pod=preferred_pod,
            max_kw_per_rack_override=cap_override,
            ai_rationale="Detected compute/VM/storage hardware requirements; routing to full turnkey sizing & Bill of Materials.",
        )

    if is_partial_u:
        u_val = requested_u or 12
        return ExtractedCustomerNeed(
            request_type="colocation_ru",
            title=f"{u_val}U Shared Colocation",
            total_power_kw=total_kw or power_per_rack_kw,
            power_per_rack_kw=power_per_rack_kw,
            requested_racks=1,
            requested_u=u_val,
            network_ports=network_ports,
            dual_power=dual_power,
            preferred_pod=preferred_pod,
            max_kw_per_rack_override=cap_override,
            ai_rationale=f"Customer requested partial rack-unit colocation ({u_val}U) rather than a full cabinet; matching data center racks with contiguous free U and power headroom.",
        )

    title = (
        f"{total_kw:g} kW Power Allocation" if total_kw
        else f"{requested_racks} Dedicated Rack(s)" if requested_racks
        else "Dedicated Rack Colocation"
    )
    return ExtractedCustomerNeed(
        request_type="dedicated_racks",
        title=title,
        total_power_kw=total_kw,
        power_per_rack_kw=power_per_rack_kw,
        requested_racks=requested_racks,
        network_ports=network_ports,
        dual_power=dual_power,
        preferred_pod=preferred_pod,
        max_kw_per_rack_override=cap_override,
        ai_rationale=f"Detected dedicated rack / power-driven colocation request; applying the {cap_override or site_max_kw:g} kW/rack facility cap.",
    )


async def _extract_with_llm(text: str, site_max_kw: float, provider: Provider) -> ExtractedCustomerNeed:
    system_prompt = (
        "You are a data-center presales intake advisor. Classify the customer's plain-English request "
        "into one of three request_type values and extract structured numbers:\n"
        "- 'colocation_ru': customer wants partial rack units (e.g., 4U, 8U, 12U, half-rack, shared rack), NOT a complete rack.\n"
        "- 'dedicated_racks': customer specifies total power (e.g., 20 kW), power per rack, or number of full racks/cabinets to host (no server BOM requested).\n"
        "- 'turnkey_hardware': customer asks to buy/size servers, vCPU, RAM, storage, or VMs.\n"
        "Output ONLY JSON matching: "
        "{\"request_type\":\"colocation_ru|dedicated_racks|turnkey_hardware\","
        "\"title\":\"short label\",\"total_power_kw\":number|null,\"power_per_rack_kw\":number|null,"
        "\"requested_racks\":int|null,\"requested_u\":int|null,\"network_ports\":int,"
        "\"dual_power\":bool,\"preferred_pod\":\"POD-01|POD-02|POD-03|POD-04\"|null,"
        "\"max_kw_per_rack_override\":number|null,\"ai_rationale\":\"1 concise sentence\"}. "
        f"Note: the site default max power per rack is {site_max_kw:g} kW. Only set max_kw_per_rack_override "
        "if the customer explicitly mentions a different max kW per rack limit."
    )
    async with httpx.AsyncClient(timeout=35.0) as client:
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
            raw = json.loads(_strip_fences(resp.json()["message"]["content"]))
        else:
            url = provider.base_url + "/chat/completions"
            headers = {"Authorization": f"Bearer {provider.key}"} if provider.key else {}
            body = {
                "model": provider.model,
                "temperature": 0.1,
                "response_format": {"type": "json_object"},
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": text},
                ],
            }
            resp = None
            for attempt in range(3):
                resp = await client.post(url, headers=headers, json=body)
                if resp.status_code == 400 and "response_format" in body and "json" in resp.text.lower():
                    body = {k: v for k, v in body.items() if k != "response_format"}
                    continue
                if resp.status_code not in {429, 500, 502, 503, 504} or attempt == 2:
                    break
                await asyncio.sleep(2.0 * (attempt + 1))
            resp.raise_for_status()
            raw = json.loads(_strip_fences(resp.json()["choices"][0]["message"]["content"]))
    if raw.get("preferred_pod") not in {"POD-01", "POD-02", "POD-03", "POD-04"}:
        raw["preferred_pod"] = None
    if raw.get("network_ports") is None:
        raw["network_ports"] = 4
    if raw.get("dual_power") is None:
        raw["dual_power"] = True
    extracted = ExtractedCustomerNeed.model_validate(raw)
    if extracted.requested_racks is None and extracted.request_type == "dedicated_racks":
        regex_racks = _extract_regex(text, site_max_kw).requested_racks
        if regex_racks is not None:
            extracted = extracted.model_copy(update={"requested_racks": regex_racks})
    return extracted


def _split_power_even(total_kw: float, rack_count: int) -> list[float]:
    base = round(total_kw / rack_count, 2)
    allocs = [base] * rack_count
    diff = round(total_kw - sum(allocs), 2)
    if diff != 0:
        allocs[-1] = round(allocs[-1] + diff, 2)
    return allocs


def _build_dedicated_plans(
    extracted: ExtractedCustomerNeed,
    cap_kw: float,
    preferred_pod: str | None,
    floor: dict,
    utilities: dict[str, UtilityEvidence] | None,
) -> tuple[list[dict], list[str], float, int]:
    warnings: list[str] = []
    requested_racks = extracted.requested_racks
    total_kw = extracted.total_power_kw
    per_rack_kw = extracted.power_per_rack_kw

    if total_kw is not None:
        min_by_power = max(1, ceil(total_kw / cap_kw - 1e-9))
        if requested_racks is not None and requested_racks < min_by_power:
            warnings.append(
                f"Requested {requested_racks} rack(s) for {total_kw:g} kW would draw "
                f"{total_kw / requested_racks:.2f} kW/rack, exceeding the {cap_kw:g} kW/rack limit. "
                f"Automatically divided into at least {min_by_power} racks."
            )
            min_racks = min_by_power
        else:
            min_racks = max(min_by_power, requested_racks or 1)
    elif requested_racks is not None and per_rack_kw is not None:
        total_kw = round(requested_racks * per_rack_kw, 2)
        if per_rack_kw > cap_kw + 1e-9:
            min_racks = max(1, ceil(total_kw / cap_kw - 1e-9))
            warnings.append(
                f"{per_rack_kw:g} kW/rack exceeds the {cap_kw:g} kW/rack site limit. "
                f"Expanded {total_kw:g} kW total across at least {min_racks} racks."
            )
        else:
            min_racks = requested_racks
    elif requested_racks is not None:
        default_per_rack = round(min(5.0, cap_kw * 0.72), 2)
        total_kw = round(requested_racks * default_per_rack, 2)
        min_racks = requested_racks
        warnings.append(
            f"No explicit power requested; estimating {default_per_rack:g} kW/rack "
            f"({total_kw:g} kW total) under the {cap_kw:g} kW/rack site cap."
        )
    else:
        total_kw = round(min(14.0, cap_kw * 2), 2)
        min_racks = max(1, ceil(total_kw / cap_kw - 1e-9))
        warnings.append(f"No explicit total power detected; showing a baseline {total_kw:g} kW allocation.")

    # Filter floor to preferred pod when requested (fall back to full hall with warning if short)
    scoped_floor = floor
    if preferred_pod:
        pod_objs = [o for o in floor["objects"] if o.get("podCode") == preferred_pod]
        if pod_objs:
            scoped_floor = {**floor, "objects": pod_objs}

    plan_defs = [
        ("Minimum Racks", min_racks, "Lowest cabinet footprint meeting the kW/rack limit.", False),
        ("Balanced Headroom", min_racks + 1, "Recommended thermal & power margin for future expansion.", True),
        ("Growth / N+1 Margin", min_racks + 2, "Extra cabinet & breaker headroom for redundancy or rapid growth.", False),
    ]

    plans = []
    for label, count, description, recommended in plan_defs:
        rack_powers = _split_power_even(total_kw, count)
        avg_kw = round(total_kw / count, 2)
        max_kw = max(rack_powers)
        util_pct = round(100.0 * max_kw / cap_kw, 1)
        btu_hr = round(total_kw * 3412)
        cooling_tons = round(btu_hr / 12000, 2)
        rack_demands = [
            RackDemand(
                rack_id=f"Rack {i + 1}",
                width_m=0.6,
                depth_m=1.0,
                height_m=1.991,
                power_kw=rack_powers[i],
                cooling_kw=rack_powers[i],
                network_ports=extracted.network_ports,
            )
            for i in range(count)
        ]
        req_obj = PlacementRequest(racks=rack_demands, allow_existing_cabinets=True)
        options = rank_placements(req_obj, scoped_floor, utilities)
        used_pod_fallback = False
        if not options and preferred_pod:
            options = rank_placements(req_obj, floor, utilities)
            used_pod_fallback = bool(options)
        top = options[0] if options else None
        diagnosis = None if top else diagnose_placement(req_obj, floor, utilities)
        by_code = {o["externalCode"]: o for o in floor["objects"]}
        placements = [
            {
                "rack_id": p.rack_id,
                "position_id": p.position_id,
                "label": by_code.get(p.position_id, {}).get("label", p.position_id),
                "pod_code": by_code.get(p.position_id, {}).get("podCode", ""),
                "action": p.action,
                "power_kw": rack_powers[idx],
                "missing_checks": p.missing_checks,
                "why": p.why,
            }
            for idx, p in enumerate(top.placements)
        ] if top else []

        plans.append({
            "id": label.lower().replace(" ", "_").replace("/", ""),
            "label": label,
            "recommended": recommended and bool(top),
            "description": description + (f" (Expanded beyond {preferred_pod} for space.)" if used_pod_fallback else ""),
            "rack_count": count,
            "total_power_kw": round(total_kw, 2),
            "avg_power_per_rack_kw": avg_kw,
            "max_rack_power_kw": max_kw,
            "site_cap_kw_per_rack": cap_kw,
            "utilization_pct": util_pct,
            "cooling_btu_hr": btu_hr,
            "cooling_tons": cooling_tons,
            "rack_powers_kw": rack_powers,
            "placeable": bool(top),
            "placement_status": top.status if top else "unavailable",
            "spread_m": top.spread_m if top else None,
            "placements": placements,
            "placement_reasons": top.reasons if top else [],
            "placement_stats": top.stats if top else {},
            "diagnosis": diagnosis,
        })

    return plans, warnings, round(total_kw, 2), min_racks


def _estimated_shared_profile(external_code: str, cap_kw: float) -> tuple[list[dict], int, int, float]:
    """Deterministic illustrative occupancy for operational data center racks (clearly labeled estimate)."""
    digest = int(hashlib.sha256(external_code.encode("utf-8")).hexdigest()[:8], 16)
    bucket = digest % 5
    if bucket == 0:
        # Nearly full rack
        occupied = [
            {"start_u": 1, "end_u": 20, "label": "Existing tenant compute"},
            {"start_u": 21, "end_u": 38, "label": "Existing storage array"},
            {"start_u": 41, "end_u": 42, "label": "ToR switches A/B"},
        ]
        return occupied, 39, 40, round(min(cap_kw, 1.1), 2)
    if bucket == 1:
        # Half-empty shared rack (18U free: U23..U40)
        occupied = [
            {"start_u": 1, "end_u": 22, "label": "Existing workload"},
            {"start_u": 41, "end_u": 42, "label": "ToR switches A/B"},
        ]
        return occupied, 23, 40, round(min(cap_kw, 3.8), 2)
    if bucket == 2:
        # Spacious shared rack (26U free: U15..U40)
        occupied = [
            {"start_u": 1, "end_u": 14, "label": "Existing network/compute"},
            {"start_u": 41, "end_u": 42, "label": "ToR switches A/B"},
        ]
        return occupied, 15, 40, round(min(cap_kw, 4.9), 2)
    if bucket == 3:
        # Moderate shared rack (14U free: U27..U40)
        occupied = [
            {"start_u": 1, "end_u": 26, "label": "Existing tenant hosts"},
            {"start_u": 41, "end_u": 42, "label": "ToR switches A/B"},
        ]
        return occupied, 27, 40, round(min(cap_kw, 3.2), 2)
    # 12U free: U29..U40
    occupied = [
        {"start_u": 1, "end_u": 28, "label": "Existing production gear"},
        {"start_u": 41, "end_u": 42, "label": "ToR switches A/B"},
    ]
    return occupied, 29, 40, round(min(cap_kw, 2.7), 2)


def _build_ru_recommendations(
    extracted: ExtractedCustomerNeed,
    cap_kw: float,
    preferred_pod: str | None,
    allow_shared_operational: bool,
    floor: dict,
    utilities: dict[str, UtilityEvidence] | None,
) -> tuple[list[dict], list[str], int, float]:
    warnings: list[str] = []
    utilities = utilities or {}
    req_u = extracted.requested_u or 12
    req_kw = extracted.total_power_kw or extracted.power_per_rack_kw or round(min(cap_kw, max(1.0, req_u * 0.22)), 2)

    if req_u > 42:
        warnings.append(f"Requested {req_u}U exceeds a single 42U cabinet; consider {ceil(req_u / 42)} dedicated racks.")
    if req_kw > cap_kw:
        warnings.append(f"Requested {req_kw:g} kW exceeds the {cap_kw:g} kW/rack site limit; split load across {ceil(req_kw / cap_kw)} racks.")

    candidates = []
    for obj in floor["objects"]:
        if obj["kind"] != "rack":
            continue
        if preferred_pod and obj.get("podCode") != preferred_pod:
            continue
        code = obj["externalCode"]
        ev = utilities.get(code)
        if obj["status"] == "available":
            occupied = []
            free_start, free_end = 1, 42
            avail_u = ev.available_ru if (ev and ev.available_ru is not None) else 42
            avail_kw = ev.power_kw if (ev and ev.power_kw is not None) else cap_kw
            verified = bool(ev and ev.available_ru is not None and ev.power_kw is not None)
            rack_type = "available_cabinet"
        elif obj["status"] == "operational" and allow_shared_operational:
            occupied, free_start, free_end, est_kw = _estimated_shared_profile(code, cap_kw)
            avail_u = ev.available_ru if (ev and ev.available_ru is not None) else (free_end - free_start + 1)
            avail_kw = ev.power_kw if (ev and ev.power_kw is not None) else est_kw
            verified = bool(ev and ev.available_ru is not None and ev.power_kw is not None)
            rack_type = "shared_rack"
        else:
            continue

        contiguous_len = free_end - free_start + 1
        if avail_u < req_u or contiguous_len < req_u or avail_kw + 1e-6 < req_kw:
            continue

        alloc_start = free_start
        alloc_end = free_start + req_u - 1
        rem_u = avail_u - req_u
        rem_kw = round(avail_kw - req_kw, 2)
        fit_reason = (
            f"Best-fit shared rack: {avail_u}U free ({avail_kw:g} kW headroom) leaves {rem_u}U & {rem_kw:g} kW after placing your {req_u}U slice."
            if rack_type == "shared_rack"
            else f"Empty 42U installed cabinet: ideal if you want exclusive growth room beyond {req_u}U."
        )
        candidates.append({
            "position_id": code,
            "label": obj["label"],
            "pod_code": obj["podCode"],
            "rack_type": rack_type,
            "verified": verified,
            "evidence_status": "verified" if verified else "planning_estimate",
            "total_u": 42,
            "available_u": avail_u,
            "allocated_start_u": alloc_start,
            "allocated_end_u": alloc_end,
            "requested_u": req_u,
            "requested_power_kw": req_kw,
            "occupied_blocks": occupied,
            "available_power_kw": round(avail_kw, 2),
            "remaining_power_after_kw": rem_kw,
            "remaining_u_after": rem_u,
            "site_cap_kw_per_rack": cap_kw,
            "fit_reason": fit_reason,
            "_sort": (0 if rack_type == "shared_rack" else 1, rem_u, rem_kw, code),
        })

    # If preferred pod had no matching rack, retry full hall
    if not candidates and preferred_pod:
        warnings.append(f"No rack in {preferred_pod} had {req_u}U + {req_kw:g} kW free; showing best matches across all PODs.")
        return _build_ru_recommendations(extracted, cap_kw, None, allow_shared_operational, floor, utilities)

    candidates.sort(key=lambda c: c["_sort"])
    # Return top 4 shared best-fit + 1 empty 42U cabinet option for comparison
    shared = [c for c in candidates if c["rack_type"] == "shared_rack"][:4]
    empty = [c for c in candidates if c["rack_type"] == "available_cabinet"][:1]
    selected = (shared + empty) if shared else candidates[:5]
    for item in selected:
        item.pop("_sort", None)
    if selected and not any(s["verified"] for s in selected):
        warnings.append(
            "Shared-rack free U and kW values are planning estimates from the data center snapshot. "
            "Verify exact U-slot availability and breaker headroom with data center facilities before reserving."
        )
    return selected, warnings, req_u, round(req_kw, 2)


async def analyze_customer_request(inp: CustomerRequestInput) -> dict:
    """Classify a plain-English customer request and produce data-center-grounded placement options."""
    try:
        provider = Provider.configured()
    except ValueError:
        provider = Provider("rule-based", "rule-based")

    used_provider = provider.name
    used_model = provider.model
    if provider.name in {"rule-based", "mock"}:
        extracted = _extract_regex(inp.request_text, inp.site_max_kw_per_rack)
    else:
        try:
            extracted = await _extract_with_llm(inp.request_text, inp.site_max_kw_per_rack, provider)
        except Exception:
            secondary = Provider.fallback()
            if secondary is not None and (secondary.name, secondary.model) != (provider.name, provider.model):
                try:
                    extracted = await _extract_with_llm(inp.request_text, inp.site_max_kw_per_rack, secondary)
                    used_provider = secondary.name
                    used_model = secondary.model
                except Exception:
                    extracted = _extract_regex(inp.request_text, inp.site_max_kw_per_rack)
                    used_provider = "rule-based fallback"
                    used_model = "regex-parser"
            else:
                extracted = _extract_regex(inp.request_text, inp.site_max_kw_per_rack)
                used_provider = "rule-based fallback"
                used_model = "regex-parser"

    cap_kw = extracted.max_kw_per_rack_override or inp.site_max_kw_per_rack
    preferred_pod = inp.preferred_pod or extracted.preferred_pod
    if preferred_pod == "all":
        preferred_pod = None

    floor = read_floor()
    evidence = read_site_evidence(floor)
    utilities = evidence.positions if evidence else None

    result: dict = {
        "provider": used_provider,
        "model": used_model,
        "site_cap_kw_per_rack": cap_kw,
        "preferred_pod": preferred_pod,
        "extracted": extracted.model_dump(),
        "warnings": [],
        "dedicated_plans": [],
        "ru_recommendations": [],
        "turnkey_requirements": None,
        "evidence_source": evidence.source if evidence else None,
    }

    if extracted.request_type == "dedicated_racks":
        plans, warnings, total_kw, min_racks = _build_dedicated_plans(
            extracted, cap_kw, preferred_pod, floor, utilities
        )
        result["dedicated_plans"] = plans
        result["warnings"] = warnings
        result["summary"] = {
            "total_power_kw": total_kw,
            "min_racks": min_racks,
            "formula": f"ceil({total_kw:g} kW ÷ {cap_kw:g} kW/rack) = {min_racks} rack{'s' if min_racks != 1 else ''}",
        }
    elif extracted.request_type == "colocation_ru":
        recs, warnings, req_u, req_kw = _build_ru_recommendations(
            extracted, cap_kw, preferred_pod, inp.allow_shared_operational, floor, utilities
        )
        result["ru_recommendations"] = recs
        result["warnings"] = warnings
        result["summary"] = {
            "requested_u": req_u,
            "requested_power_kw": req_kw,
            "matching_racks": len(recs),
        }
        if req_u > 42 or req_kw > cap_kw:
            fallback_extracted = extracted.model_copy(update={"total_power_kw": req_kw, "requested_racks": max(ceil(req_u / 42), ceil(req_kw / cap_kw))})
            plans, p_warnings, total_kw, min_racks = _build_dedicated_plans(
                fallback_extracted, cap_kw, preferred_pod, floor, utilities
            )
            result["dedicated_plans"] = plans
            result["warnings"].extend(p_warnings)
    else:
        parsed = await parse_requirements_prompt(inp.request_text, provider=provider)
        req_dict = parsed["requirements"]
        if not extracted.max_kw_per_rack_override and req_dict.get("rack_power_kw", 0) > cap_kw:
            req_dict["rack_power_kw"] = cap_kw
        result["turnkey_requirements"] = req_dict
        result["summary"] = {
            "parse_summary": parsed["summary"],
        }

    return result
