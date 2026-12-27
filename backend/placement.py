"""Rank linked cabinet positions on the data center floor without altering inventory."""

import json
import os
from math import hypot
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field


class RackDemand(BaseModel):
    rack_id: str = Field(min_length=1)
    width_m: float = Field(default=0.6, gt=0)
    depth_m: float = Field(default=1.0, gt=0)
    height_m: float = Field(default=2.0, gt=0)
    equipment_depth_m: float | None = Field(default=None, ge=0)
    required_u: int | None = Field(default=None, ge=0)
    power_kw: float = Field(ge=0)
    cooling_kw: float = Field(ge=0)
    network_ports: int = Field(ge=0)


class UtilityEvidence(BaseModel):
    """Evidence supplied by a verified facilities source for a single location."""

    power_kw: float | None = Field(default=None, ge=0)
    cooling_kw: float | None = Field(default=None, ge=0)
    network_ports: int | None = Field(default=None, ge=0)
    mounting_depth_m: float | None = Field(default=None, gt=0)
    available_ru: int | None = Field(default=None, ge=0)


class SiteEvidence(BaseModel):
    source: str = Field(min_length=1)
    positions: dict[str, UtilityEvidence]


class PositionFit(BaseModel):
    position_id: str
    action: Literal["place_cabinet", "use_existing_cabinet"]
    missing_checks: list[str]


class RackPlacement(PositionFit):
    rack_id: str
    why: str = ""


class PlacementOption(BaseModel):
    placements: list[RackPlacement]
    spread_m: float
    status: Literal["needs_verification", "verified"]
    reasons: list[str] = Field(default_factory=list)
    stats: dict = Field(default_factory=dict)


class PlacementRequest(BaseModel):
    racks: list[RackDemand] = Field(min_length=1)
    confirmed_positions: dict[str, str] = Field(default_factory=dict)
    allow_existing_cabinets: bool = True
    exclude_project_id: str | None = None


class ConfirmationRequest(PlacementRequest):
    rack_id: str = Field(min_length=1)
    position_id: str = Field(min_length=1)


def confirm_position(request: ConfirmationRequest, floor: dict,
                     utilities: dict[str, UtilityEvidence] | None = None) -> RackPlacement | None:
    if request.rack_id not in {rack.rack_id for rack in request.racks}:
        raise ValueError("Choose a rack in this design.")
    previous = request.confirmed_positions.get(request.rack_id)
    if previous and previous != request.position_id:
        raise ValueError("Undo the current location before confirming a replacement.")
    if any(position == request.position_id and rack != request.rack_id
           for rack, position in request.confirmed_positions.items()):
        return None
    pinned = PlacementRequest(
        racks=request.racks,
        confirmed_positions={**request.confirmed_positions, request.rack_id: request.position_id},
        allow_existing_cabinets=request.allow_existing_cabinets,
    )
    candidates = rank_placements(pinned, floor, utilities)
    if candidates:
        return next(item for item in candidates[0].placements if item.rack_id == request.rack_id)
    return None


def read_floor() -> dict:
    path = Path(__file__).resolve().parents[1] / "data" / "datacenter-floor.json"
    return json.loads(path.read_text(encoding="utf-8"))


def apply_allocations(floor: dict, allocations: dict[str, dict]) -> dict:
    """Return a copy of the floor with cross-project reserved slots marked unavailable."""
    if not allocations:
        return floor
    import copy
    updated = copy.deepcopy(floor)
    for obj in updated.get("objects", []):
        alloc = allocations.get(obj["externalCode"])
        if alloc:
            obj["status"] = "reserved"
            obj["allocatedBy"] = alloc["owner_title"]
            obj["allocatedKind"] = alloc["owner_kind"]
    return updated


def read_site_evidence(floor: dict) -> SiteEvidence | None:
    from . import projects

    known = {item["externalCode"] for item in floor["objects"]
             if item["kind"] in {"rack", "rack_space"}}
    merged: dict[str, UtilityEvidence] = {}
    sources: list[str] = []

    try:
        db_records = projects.all_site_evidence()
        if db_records:
            for pos_id, rec in db_records.items():
                if pos_id in known:
                    merged[pos_id] = UtilityEvidence(
                        power_kw=rec.get("power_kw"),
                        cooling_kw=rec.get("cooling_kw"),
                        network_ports=rec.get("network_ports"),
                        mounting_depth_m=rec.get("mounting_depth_m"),
                        available_ru=rec.get("available_ru"),
                    )
                    if rec.get("source") and rec["source"] not in sources:
                        sources.append(rec["source"])
    except Exception:
        pass

    configured = os.environ.get("RACKCRAFT_SITE_EVIDENCE")
    if configured:
        evidence = SiteEvidence.model_validate_json(Path(configured).read_text(encoding="utf-8-sig"))
        if not evidence.positions.keys() <= known:
            raise ValueError("The site evidence file references positions outside the data center layout.")
        merged.update(evidence.positions)
        if evidence.source not in sources:
            sources.insert(0, evidence.source)

    if not merged:
        return None
    return SiteEvidence(source=", ".join(sources) if sources else "Data Center Site Survey", positions=merged)


def eligible_positions(objects: list[dict], demand: RackDemand,
                       utilities: dict[str, UtilityEvidence],
                       allow_existing: bool) -> list[tuple[dict, PositionFit]]:
    candidates = []
    for obj in objects:
        if obj["status"] != "available":
            continue
        if obj["kind"] == "rack_space":
            action = "place_cabinet"
        elif obj["kind"] == "rack" and allow_existing:
            action = "use_existing_cabinet"
        else:
            continue
        if action == "place_cabinet":
            if (obj["widthM"] < demand.width_m or obj["depthM"] < demand.depth_m
                    or obj["heightM"] < demand.height_m):
                continue
        elif (demand.equipment_depth_m is not None and obj["depthM"] < demand.equipment_depth_m):
            continue
        position_id = obj["externalCode"]
        evidence = utilities.get(position_id, UtilityEvidence())
        missing = []
        if action == "use_existing_cabinet":
            if demand.equipment_depth_m:
                if evidence.mounting_depth_m is None:
                    missing.append("mounting_depth")
                elif demand.equipment_depth_m > evidence.mounting_depth_m:
                    continue
            if demand.required_u:
                if evidence.available_ru is None:
                    missing.append("available_ru")
                elif demand.required_u > evidence.available_ru:
                    continue
        for field in ("power_kw", "cooling_kw", "network_ports"):
            required = getattr(demand, field)
            if required <= 0:
                continue
            available = getattr(evidence, field)
            if available is None:
                missing.append(field)
            elif available < required:
                break
        else:
            candidates.append((obj, PositionFit(
                position_id=position_id, action=action, missing_checks=missing
            )))
    return candidates


def rank_placements(
    request: PlacementRequest, floor: dict, utilities: dict[str, UtilityEvidence] | None = None
) -> list[PlacementOption]:
    utilities = utilities or {}
    rack_ids = [rack.rack_id for rack in request.racks]
    confirmed = request.confirmed_positions
    if len(set(rack_ids)) != len(rack_ids):
        raise ValueError("Rack IDs must be distinct")
    if not confirmed.keys() <= set(rack_ids):
        raise ValueError("A confirmation references a rack outside the design")
    if len(set(confirmed.values())) != len(confirmed):
        raise ValueError("Confirmed racks must occupy distinct locations")

    objects = {obj["externalCode"]: obj for obj in floor["objects"]}
    fits = {
        rack.rack_id: {
            fit.position_id: fit for _, fit in eligible_positions(
                floor["objects"], rack, utilities, request.allow_existing_cabinets
            )
        }
        for rack in request.racks
    }
    if any(position_id not in fits[rack_id] for rack_id, position_id in confirmed.items()):
        return []
    if any(not candidates for candidates in fits.values()):
        return []

    def distance(a: str, b: str) -> float:
        p, q = objects[a]["position"], objects[b]["position"]
        return hypot(p["x"] - q["x"], p["z"] - q["z"])

    # Try each eligible location of the most constrained unconfirmed rack as an
    # anchor. Augmenting paths find a full distinct assignment whenever one
    # exists for that anchor, even when a first-choice location must be moved.
    unconfirmed = sorted(
        (rack_id for rack_id in rack_ids if rack_id not in confirmed),
        key=lambda rack_id: (len(fits[rack_id]), rack_id),
    )
    anchor_rack = unconfirmed[0] if unconfirmed else rack_ids[0]
    anchors = [confirmed[anchor_rack]] if not unconfirmed else fits[anchor_rack]
    options = {}
    for anchor in anchors:
        locked = {**confirmed, anchor_rack: anchor}
        if len(set(locked.values())) != len(locked):
            continue
        owners = {position_id: rack_id for rack_id, position_id in locked.items()}
        candidate_order = {
            rack_id: sorted(candidates, key=lambda position_id: (
                len(candidates[position_id].missing_checks),
                distance(position_id, anchor),
                position_id,
            ))
            for rack_id, candidates in fits.items()
        }

        def assign(rack_id: str, seen: set[str]) -> bool:
            for position_id in candidate_order[rack_id]:
                if position_id in seen:
                    continue
                seen.add(position_id)
                owner = owners.get(position_id)
                if owner is None or (owner not in locked and assign(owner, seen)):
                    owners[position_id] = rack_id
                    return True
            return False

        if not all(assign(rack_id, set()) for rack_id in unconfirmed if rack_id not in locked):
            continue
        assigned = {rack_id: position_id for position_id, rack_id in owners.items()}
        demand_by_id = {r.rack_id: r for r in request.racks}
        placements = []
        for rack_id in rack_ids:
            pid = assigned[rack_id]
            fit_item = fits[rack_id][pid]
            obj = objects[pid]
            dem = demand_by_id[rack_id]
            if fit_item.action == "use_existing_cabinet":
                why_text = (
                    f"Available installed cabinet in {obj['podCode']} "
                    f"({obj['widthM']:g}×{obj['depthM']:g} m footprint accommodates {dem.width_m:g}×{dem.depth_m:g} m demand)."
                )
            else:
                why_text = (
                    f"Empty surveyed floor space in {obj['podCode']} "
                    f"({obj['widthM']:g}×{obj['depthM']:g} m) suitable for a new cabinet."
                )
            placements.append(RackPlacement(rack_id=rack_id, why=why_text, **fit_item.model_dump()))

        missing_count = sum(len(placement.missing_checks) for placement in placements)
        spread = max(
            (distance(a.position_id, b.position_id) for a in placements for b in placements),
            default=0.0,
        )
        rounded_spread = round(spread, 2)
        pods_used = sorted({objects[p.position_id]["podCode"] for p in placements})
        avail_total = sum(1 for o in floor["objects"] if o["kind"] in {"rack", "rack_space"} and o["status"] == "available")
        excluded_op = sum(1 for o in floor["objects"] if o["kind"] in {"rack", "rack_space"} and o["status"] == "operational")
        excluded_res = sum(1 for o in floor["objects"] if o["kind"] in {"rack", "rack_space"} and o["status"] == "reserved")

        reasons = [
            f"Evaluated {avail_total} available position(s); excluded {excluded_op} operational and {excluded_res} reserved racks.",
            (
                "Every selected position passes footprint checks and verified facility utility limits."
                if not missing_count
                else "Every selected position passes physical footprint checks — utility headroom (power/cooling/ports) needs data center facilities sign-off."
            ),
        ]
        if len(placements) == 1:
            reasons.append(f"Selected an open eligible position in {pods_used[0]}.")
        elif len(pods_used) == 1:
            reasons.append(
                f"Grouped all {len(placements)} racks together in {pods_used[0]} ({rounded_spread} m max spread) "
                "to minimize cabling runs and keep cooling local."
            )
        else:
            reasons.append(
                f"Minimized inter-rack distance to {rounded_spread} m across {', '.join(pods_used)} "
                "because no single POD had enough contiguous slots."
            )
        if confirmed:
            reasons.append(
                f"Preserved your {len(confirmed)} confirmed position(s) and optimized remaining racks around them."
            )

        signature = tuple(assigned[rack_id] for rack_id in rack_ids)
        options[signature] = (
            (missing_count, spread, signature),
            PlacementOption(
                placements=placements,
                spread_m=rounded_spread,
                status="needs_verification" if missing_count else "verified",
                reasons=reasons,
                stats={
                    "available_evaluated": avail_total,
                    "excluded_operational": excluded_op,
                    "excluded_reserved": excluded_res,
                    "pods": pods_used,
                },
            ),
        )
    return [option for _, option in sorted(options.values(), key=lambda result: result[0])[:8]]


def diagnose_placement(
    request: PlacementRequest, floor: dict, utilities: dict[str, UtilityEvidence] | None = None
) -> dict:
    """Return site capacity counts and actionable reasons when no full placement exists."""
    utilities = utilities or {}
    objects = floor["objects"]
    empty_spaces = [o for o in objects if o["kind"] == "rack_space" and o["status"] == "available"]
    existing_cabinets = [o for o in objects if o["kind"] == "rack" and o["status"] == "available"]
    max_empty_depth = max((o["depthM"] for o in empty_spaces), default=None)
    max_empty_width = max((o["widthM"] for o in empty_spaces), default=None)

    def physical_ok(obj: dict, rack: RackDemand, allow_existing: bool) -> bool:
        if obj["status"] != "available":
            return False
        if obj["kind"] == "rack_space":
            return (
                obj["widthM"] >= rack.width_m
                and obj["depthM"] >= rack.depth_m
                and obj["heightM"] >= rack.height_m
            )
        if obj["kind"] == "rack" and allow_existing:
            return rack.equipment_depth_m is None or obj["depthM"] >= rack.equipment_depth_m
        return False

    empty_fit_count = sum(
        1 for o in empty_spaces if any(physical_ok(o, r, False) for r in request.racks)
    )
    existing_fit_count = sum(
        1 for o in existing_cabinets if any(physical_ok(o, r, True) for r in request.racks)
    )
    eligible_union = {
        o["externalCode"]
        for r in request.racks
        for o, _ in eligible_positions(objects, r, utilities, request.allow_existing_cabinets)
    }

    suggestions: list[str] = []
    reason = "Suitable distinct floor positions are available."
    feasible = bool(rank_placements(request, floor, utilities))

    if not feasible:
        requested = len(request.racks)
        deepest = max(request.racks, key=lambda r: r.depth_m)
        widest = max(request.racks, key=lambda r: r.width_m)
        depth_blocked_empty = (
            empty_spaces
            and max_empty_depth is not None
            and deepest.depth_m > max_empty_depth
        )
        width_blocked_empty = (
            empty_spaces
            and max_empty_width is not None
            and widest.width_m > max_empty_width
        )

        if not request.allow_existing_cabinets and empty_fit_count == 0 and depth_blocked_empty:
            reason = (
                f"Selected cabinet depth ({round(deepest.depth_m * 1000):,} mm) exceeds the surveyed "
                f"empty floor position depth ({round(max_empty_depth * 1000):,} mm)."
            )
            suggestions.append(
                "Switch to a shallower cabinet (e.g., APC Easy Rack ER6202 at 1,000 mm) on Requirements."
            )
            if existing_cabinets:
                suggestions.append(
                    f"Or enable 'Include available installed cabinets' ({len(existing_cabinets)} available on the floor)."
                )
        elif not request.allow_existing_cabinets and empty_fit_count == 0 and width_blocked_empty:
            reason = (
                f"Selected cabinet width ({round(widest.width_m * 1000):,} mm) exceeds the surveyed "
                f"empty floor position width ({round(max_empty_width * 1000):,} mm)."
            )
            if existing_cabinets:
                suggestions.append(
                    f"Enable 'Include available installed cabinets' ({len(existing_cabinets)} available on the floor)."
                )
        elif not request.allow_existing_cabinets and requested > empty_fit_count:
            reason = (
                f"Requested {requested} new cabinet(s), but only {empty_fit_count} surveyed empty floor "
                f"space(s) fit the cabinet dimensions ({widest.width_m:g} × {deepest.depth_m:g} m)."
            )
            if existing_cabinets:
                suggestions.append(
                    f"Enable 'Include available installed cabinets' ({existing_fit_count} physically suitable installed cabinet(s) available)."
                )
            if empty_fit_count > 0:
                suggestions.append(f"Or reduce the design to {empty_fit_count} rack(s).")
        elif request.confirmed_positions:
            reason = (
                f"The {len(request.confirmed_positions)} confirmed location(s) leave no valid distinct "
                f"arrangement for the remaining {requested - len(request.confirmed_positions)} rack(s)."
            )
            suggestions.append("Undo the last confirmation or include available installed cabinets.")
        elif utilities and len(eligible_union) < requested:
            reason = (
                f"Facility utility capacity limits leave only {len(eligible_union)} eligible position(s) "
                f"for {requested} requested rack(s)."
            )
            suggestions.append(
                "Reduce per-rack power/cooling/port demand, lower rack count, or review the site evidence limits."
            )
        else:
            reason = (
                f"Only {len(eligible_union)} available position(s) satisfy all physical and utility requirements "
                f"for {requested} requested rack(s)."
            )
            if not request.allow_existing_cabinets and existing_cabinets:
                suggestions.append(
                    f"Enable 'Include available installed cabinets' ({len(existing_cabinets)} available)."
                )
            suggestions.append("Reduce the rack count or switch to a more compact cabinet footprint.")

    return {
        "feasible": feasible,
        "requested_racks": len(request.racks),
        "available_empty_spaces": len(empty_spaces),
        "fitting_empty_spaces": empty_fit_count,
        "available_existing_cabinets": len(existing_cabinets),
        "fitting_existing_cabinets": existing_fit_count,
        "max_empty_depth_mm": round(max_empty_depth * 1000) if max_empty_depth is not None else None,
        "reason": reason,
        "suggestions": suggestions,
    }
