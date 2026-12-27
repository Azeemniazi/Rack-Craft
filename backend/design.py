"""Workload normalization, hardware validation and deterministic design sizing."""

import json
from collections import Counter
from functools import lru_cache
from math import ceil
from uuid import uuid4
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class Capacity(BaseModel):
    cpu: int = Field(ge=0)
    ram_gb: int = Field(ge=0)
    storage_tb: float = Field(ge=0)


class Profile(Capacity):
    name: str = Field(min_length=1, max_length=100)
    count: int = Field(gt=0)


class Requirements(BaseModel):
    project: str = Field(default="Branch virtualization", min_length=1, max_length=100)
    mode: Literal["totals", "profiles"] = "totals"
    totals: Capacity | None = None
    profiles: list[Profile] = Field(default_factory=list)
    rack_count: int = Field(default=1, gt=0)
    rack_units: int = Field(default=42, ge=6, le=48)
    cabinet_sku: str = Field(default="rc-cab", min_length=1)
    budget_usd: float = Field(default=115000, gt=0)
    rack_power_kw: float = Field(default=9, gt=0)
    n_plus_one: bool = True
    dual_network: bool = False
    ups: bool = False

    @model_validator(mode="after")
    def check_workload(self):
        if self.mode == "profiles" and not self.profiles:
            raise ValueError("Add at least one VM profile")
        if self.mode == "totals" and self.totals is None:
            raise ValueError("Enter aggregate workload totals")
        if not any(self.demand().model_dump().values()):
            raise ValueError("Enter a positive compute, memory, or storage requirement")
        cabinet = catalogue().get(self.cabinet_sku)
        if not cabinet or cabinet["category"] != "enclosure":
            raise ValueError("Select a rack enclosure from the equipment catalogue")
        if self.rack_units > cabinet["usable_u"]:
            raise ValueError("The requested usable rack units exceed the selected enclosure")
        return self

    def demand(self) -> Capacity:
        if self.mode == "profiles":
            return Capacity(
                cpu=sum(row.cpu * row.count for row in self.profiles),
                ram_gb=sum(row.ram_gb * row.count for row in self.profiles),
                storage_tb=round(sum(row.storage_tb * row.count for row in self.profiles), 4),
            )
        return self.totals


class Item(BaseModel):
    id: str = Field(min_length=1)
    sku: str = Field(min_length=1)
    start_u: int | None


class Rack(BaseModel):
    id: str = Field(min_length=1)
    items: list[Item] = Field(default_factory=list)


class Design(BaseModel):
    racks: list[Rack] = Field(min_length=1)


class DesignRequest(BaseModel):
    requirements: Requirements
    design: Design


class BuildRequest(DesignRequest):
    current: Design
    rack_id: str


class Issue(BaseModel):
    code: str
    message: str
    rack_id: str | None = None
    item_id: str | None = None
    physical: bool = False


class Metrics(Capacity):
    watts: int = 0
    cost: int = 0
    occupied_u: int = 0
    network_ports: int = 0
    weight_kg: float = 0


class Report(BaseModel):
    totals: Metrics
    surviving: Capacity
    racks: dict[str, Metrics]
    issues: list[Issue]
    bom: list[dict]
    fit: dict[str, dict] = Field(default_factory=dict)

    @property
    def valid(self) -> bool:
        return not self.issues


@lru_cache(maxsize=1)
def catalogue() -> dict[str, dict]:
    path = Path(__file__).resolve().parents[1] / "data" / "catalog.json"
    return {entry["id"]: entry for entry in json.loads(path.read_text(encoding="utf-8"))}


def validate(requirements: Requirements, design: Design) -> Report:
    items = catalogue()
    issues = []
    racks = {}
    item_ids = set()
    counts = Counter()
    node_specs = []
    fit = {}
    fields = {"cpu": "cpu", "ram_gb": "ram_gb", "storage_tb": "storage_tb",
              "watts": "watts", "cost": "price", "weight_kg": "weight_kg"}

    def add(code, message, rack_id=None, item_id=None, physical=False):
        issues.append(Issue(code=code, message=message, rack_id=rack_id,
                            item_id=item_id, physical=physical))

    if len(design.racks) != requirements.rack_count:
        add("rack_count", f"Expected {requirements.rack_count} racks.")

    for rack in design.racks:
        if rack.id in racks:
            add("duplicate_rack", f"Rack ID {rack.id} is repeated.", rack.id, physical=True)
            continue
        metrics = Metrics(cpu=0, ram_gb=0, storage_tb=0)
        racks[rack.id] = metrics
        occupied = {}
        parts = []
        for item in rack.items:
            if item.id in item_ids:
                add("duplicate_item", f"Equipment ID {item.id} is repeated.",
                    rack.id, item.id, True)
                continue
            item_ids.add(item.id)
            spec = items.get(item.sku)
            if spec is None:
                add("unknown_sku", f"Unknown catalogue item {item.sku}.", rack.id, item.id, True)
                continue
            u = spec["u"]
            start = item.start_u
            if ((u == 0 and start is not None) or
                    (u > 0 and (start is None or start < 1 or start + u - 1 > requirements.rack_units))):
                add("rack_bounds", f"{spec['name']} does not fit the rack unit range.",
                    rack.id, item.id, True)
            elif u > 0:
                blocked = [slot for slot in range(start, start + u) if slot in occupied]
                if blocked:
                    add("slot_overlap", f"{spec['name']} overlaps U{blocked[0]}.",
                        rack.id, item.id, True)
                for slot in range(start, start + u):
                    occupied[slot] = item.id
            counts[item.sku] += 1
            parts.append(spec)
            if spec["category"] in {"compute", "storage", "accelerator"}:
                node_specs.append(spec)
                metrics.network_ports += spec["ports"]
            for field, key in fields.items():
                setattr(metrics, field, getattr(metrics, field) + spec.get(key, 0))
        metrics.occupied_u = len(occupied)
        categories = Counter(spec["category"] for spec in parts)
        enclosure = next((part for part in parts if part["category"] == "enclosure"), {})
        equipment_depth = max((part["depth_m"] for part in parts if part["u"] > 0), default=0)
        fit[rack.id] = {
            "width_m": enclosure.get("width_m", 0.6), "depth_m": enclosure.get("depth_m", 1.07),
            "height_m": enclosure.get("height_m", 1.991), "equipment_depth_m": equipment_depth,
            "required_u": max(occupied, default=0),
        }
        if enclosure.get("usable_u", requirements.rack_units) < requirements.rack_units:
            add("cabinet_height", f"{rack.id} requests {requirements.rack_units} usable units but "
                f"the enclosure has {enclosure['usable_u']}U.", rack.id, physical=True)
        if equipment_depth > enclosure.get("rail_depth_m", float("inf")):
            add("rail_depth", f"{rack.id} contains equipment deeper than the enclosure's maximum mounting depth.",
                rack.id, physical=True)
        if metrics.weight_kg - enclosure.get("weight_kg", 0) > enclosure.get("static_payload_kg", float("inf")):
            add("cabinet_weight", f"{rack.id} exceeds the enclosure's static payload rating.",
                rack.id, physical=True)
        if metrics.watts > requirements.rack_power_kw * 1000:
            add("rack_power", f"{rack.id} draws {metrics.watts / 1000:g} kW against a "
                f"{requirements.rack_power_kw:g} kW limit.", rack.id)
        required = {"enclosure": 1, "network": 2 if requirements.dual_network else 1,
                    "power": 2 if requirements.dual_network else 1, "ups": int(requirements.ups)}
        for category, qty in required.items():
            if categories[category] < qty:
                add("infrastructure", f"{rack.id} needs {qty} {category} item(s).", rack.id)
        if categories["enclosure"] > 1:
            add("enclosure_duplicate", f"{rack.id} has more than one cabinet.", rack.id, physical=True)
        for category in ("power", "ups"):
            if not categories[category]:
                continue
            capacities = [spec["power_capacity_w"] for spec in parts if spec["category"] == category]
            feed = min(capacities) if category == "power" and requirements.dual_network else sum(capacities)
            downstream = metrics.watts if category == "power" else metrics.watts - sum(
                spec["watts"] for spec in parts if spec["category"] == "ups"
            )
            if downstream > feed:
                add("feed_capacity", f"{rack.id} exceeds available {category} capacity.", rack.id)
        for spec in parts:
            if spec["category"] == "network":
                switch_demand = ceil(metrics.network_ports / 2) if requirements.dual_network else metrics.network_ports
                if spec["ports"] < switch_demand:
                    add("network_ports", f"{rack.id} exceeds {spec['name']} port capacity.", rack.id)

    total = Metrics(**{
        key: sum(getattr(m, key) for m in racks.values()) for key in Metrics.model_fields
    })
    total.storage_tb = round(total.storage_tb, 4)
    if total.cost > requirements.budget_usd:
        add("budget", f"Estimated cost is ${total.cost - requirements.budget_usd:,.0f} over budget.")
    target = requirements.demand()
    surviving = Capacity(**{
        key: round(max(0, getattr(total, key) - max((s.get(key, 0) for s in node_specs), default=0)), 4)
        if key == "storage_tb" else max(0, getattr(total, key) - max((s.get(key, 0) for s in node_specs), default=0))
        for key in Capacity.model_fields
    })
    for key, label in (("cpu", "vCPU"), ("ram_gb", "GB RAM"), ("storage_tb", "TB storage")):
        if getattr(total, key) + 1e-8 < getattr(target, key):
            add("capacity", f"Workload needs {getattr(target, key):g} {label}. "
                f"Design provides {getattr(total, key):g}.")
        if requirements.n_plus_one and getattr(surviving, key) + 1e-8 < getattr(target, key):
            add("n_plus_one", f"After a host loss, {getattr(surviving, key):g} {label} "
                f"remains against {getattr(target, key):g} required.")
    bom = [
        {"sku": sku, "name": items[sku]["name"], "source_url": items[sku]["source_url"], "quantity": quantity,
         "unit_cost": items[sku]["price"], "total_cost": items[sku]["price"] * quantity}
        for sku, quantity in sorted(counts.items())
    ]
    return Report(totals=total, surviving=surviving, racks=racks, issues=issues, bom=bom, fit=fit)


def pending_installations(requirements: Requirements, planned: Rack, current: Rack) -> list[Item]:
    """Fit remaining planned hardware around the equipment already in the rack."""
    specs = catalogue()
    present = Counter(item.sku for item in current.items)
    used = {
        slot for item in current.items if item.start_u is not None
        for slot in range(item.start_u, item.start_u + specs[item.sku]["u"])
    }
    installed_ids = {item.id for item in current.items}
    pending = []
    for item in planned.items:
        if present[item.sku]:
            present[item.sku] -= 1
            continue
        spec = specs[item.sku]
        if spec["category"] == "enclosure" and any(
            specs[entry.sku]["category"] == "enclosure" for entry in current.items
        ):
            continue
        start = item.start_u
        if spec["u"]:
            possible = [
                slot for slot in range(1, requirements.rack_units - spec["u"] + 2)
                if used.isdisjoint(range(slot, slot + spec["u"]))
            ]
            if not possible:
                raise ValueError(f"No contiguous {spec['u']}U space remains for {spec['name']}.")
            start = min(possible, key=lambda slot: (abs(slot - item.start_u), slot))
            used.update(range(start, start + spec["u"]))
        item_id = item.id if item.id not in installed_ids else uuid4().hex
        installed_ids.add(item_id)
        pending.append(Item(id=item_id, sku=item.sku, start_u=start))
    return pending


def pack_counts(requirements: Requirements, counts: dict[str, int]) -> Design:
    """Pack chassis counts across racks using power-balanced greedy assignment."""
    catalog = catalogue()
    expanded = [sku for sku, qty in counts.items() if qty > 0 for _ in range(qty)]
    expanded.sort(key=lambda sku: (-catalog[sku]["watts"], -catalog[sku]["u"], sku))
    contents = [[] for _ in range(requirements.rack_count)]
    loads = [[0, 0, i] for i in range(requirements.rack_count)]
    for chassis in expanded:
        spec = catalog[chassis]
        target = min(range(len(loads)), key=lambda i: tuple(loads[i]))
        contents[target].append(chassis)
        loads[target][0] += spec["watts"]
        loads[target][1] += spec["u"]
    return pack_devices(requirements, contents)


def pack(requirements: Requirements, sku: str, count: int,
         second_sku: str | None = None, second_count: int = 0) -> Design:
    counts: dict[str, int] = {}
    if count > 0:
        counts[sku] = counts.get(sku, 0) + count
    if second_sku and second_count > 0:
        counts[second_sku] = counts.get(second_sku, 0) + second_count
    return pack_counts(requirements, counts)


def pack_devices(requirements: Requirements, contents: list[list[str]]) -> Design:
    """Turn chassis selections into rack layouts with standard infrastructure."""
    catalog = catalogue()
    racks = [Rack(id=f"Rack {i + 1}") for i in range(requirements.rack_count)]
    for rack, devices in zip(racks, contents, strict=True):
        def place(part, start_u=None):
            item_id = f"{rack.id}/{len(rack.items) + 1}"
            rack.items.append(Item(id=item_id, sku=part, start_u=start_u))

        ports_per_switch = ceil(len(devices) * 2 / (2 if requirements.dual_network else 1))
        switch_options = [item for item in catalog.values()
                          if item["category"] == "network" and item["ports"] >= ports_per_switch]
        switch = min(switch_options, key=lambda item: (item["price"], item["watts"]))["id"] if switch_options else "rc-n48"

        place(requirements.cabinet_sku)
        place("rc-p12")
        if requirements.dual_network:
            place("rc-p12")
        u = 1
        if requirements.ups:
            estimated_load = sum(catalog[part]["watts"] for part in devices)
            estimated_load += catalog[switch]["watts"] * (2 if requirements.dual_network else 1)
            ups = "rc-u6" if estimated_load <= catalog["rc-u6"]["power_capacity_w"] else "eaton-9px-11"
            place(ups, u)
            u += catalog[ups]["u"]
        for part in devices:
            place(part, u)
            u += catalog[part]["u"]
        place(switch, requirements.rack_units)
        if requirements.dual_network:
            place(switch, requirements.rack_units - 1)
    return Design(racks=racks)


def estimate_infra_envelope(requirements: Requirements) -> dict:
    """Compute baseline fixed infrastructure cost and wattage for the requested racks."""
    catalog = catalogue()
    enclosure = catalog[requirements.cabinet_sku]
    pdu = catalog["rc-p12"]
    pdu_count = 2 if requirements.dual_network else 1
    min_switch = min(
        (s for s in catalog.values() if s["category"] == "network"),
        key=lambda s: (s["price"], s["watts"]),
    )
    switch_count = 2 if requirements.dual_network else 1
    min_ups = catalog["rc-u6"] if requirements.ups else None

    infra_cost_per_rack = (
        enclosure["price"]
        + pdu["price"] * pdu_count
        + min_switch["price"] * switch_count
        + (min_ups["price"] if min_ups else 0)
    )
    infra_watts_per_rack = (
        min_switch["watts"] * switch_count
        + (min_ups["watts"] if min_ups else 0)
    )
    infra_cost_total = infra_cost_per_rack * requirements.rack_count
    remaining_server_budget = max(0, int(round(requirements.budget_usd - infra_cost_total)))
    max_server_watts_per_rack = max(0, int(round(requirements.rack_power_kw * 1000 - infra_watts_per_rack)))
    return {
        "rack_count": requirements.rack_count,
        "infra_cost_per_rack_usd": int(infra_cost_per_rack),
        "infra_cost_total_usd": int(infra_cost_total),
        "infra_watts_per_rack": int(infra_watts_per_rack),
        "remaining_server_budget_usd": remaining_server_budget,
        "max_server_watts_per_rack": max_server_watts_per_rack,
    }


def _meets_demand(counts: dict[str, int], catalog: dict[str, dict], demand: Capacity, n_plus_one: bool) -> bool:
    total_cpu = total_ram = 0
    total_storage = 0.0
    max_cpu = max_ram = 0
    max_storage = 0.0
    for sku, qty in counts.items():
        if qty <= 0:
            continue
        spec = catalog[sku]
        total_cpu += spec["cpu"] * qty
        total_ram += spec["ram_gb"] * qty
        total_storage += spec["storage_tb"] * qty
        if spec["cpu"] > max_cpu:
            max_cpu = spec["cpu"]
        if spec["ram_gb"] > max_ram:
            max_ram = spec["ram_gb"]
        if spec["storage_tb"] > max_storage:
            max_storage = spec["storage_tb"]
    if total_cpu < demand.cpu or total_ram < demand.ram_gb or total_storage + 1e-8 < demand.storage_tb:
        return False
    if n_plus_one:
        if (total_cpu - max_cpu < demand.cpu
                or total_ram - max_ram < demand.ram_gb
                or total_storage - max_storage + 1e-8 < demand.storage_tb):
            return False
    return True


STRATEGIES = ("Lowest cost", "Balanced", "Most headroom")


def size(requirements: Requirements) -> list[tuple[str, Design, Report]]:
    catalog = catalogue()
    demand = requirements.demand()
    enclosure = catalog.get(requirements.cabinet_sku, {})
    max_rail = enclosure.get("rail_depth_m", float("inf"))
    all_compute = [s for s in catalog.values() if s["category"] == "compute"]
    all_storage = [s for s in catalog.values() if s["category"] == "storage"]
    compute_skus = [s for s in all_compute if s.get("depth_m", 0) <= max_rail] or all_compute
    storage_skus = [s for s in all_storage if s.get("depth_m", 0) <= max_rail] or all_storage

    max_devices = requirements.rack_count * requirements.rack_units
    seen_multisets: set[tuple[tuple[str, int], ...]] = set()
    variants: list[tuple[Design, Report]] = []

    def consider(raw_counts: dict[str, int]) -> None:
        cleaned = {k: v for k, v in raw_counts.items() if v > 0}
        if not cleaned or sum(cleaned.values()) > max_devices:
            return
        key = tuple(sorted(cleaned.items()))
        if key in seen_multisets:
            return
        seen_multisets.add(key)
        design = pack_counts(requirements, cleaned)
        report = validate(requirements, design)
        variants.append((design, report))

    def min_units_for(spec: dict, fields=("cpu", "ram_gb", "storage_tb")) -> int:
        reqs = []
        for f in fields:
            val = getattr(demand, f)
            if val > 0 and spec[f] > 0:
                reqs.append(ceil(val / spec[f]))
            elif val > 0:
                return max_devices
        return max(reqs, default=1)

    # Family A: Homogeneous compute pools
    for spec in compute_skus:
        hosts = max(requirements.rack_count, min_units_for(spec) + int(requirements.n_plus_one))
        hosts = min(hosts, max_devices)
        for extra in range(3):
            consider({spec["id"]: min(max_devices, hosts + extra)})

    # Family B: Storage-only pools (ideal for low-CPU / high-storage workloads)
    for storage in storage_skus:
        units = max(requirements.rack_count, min_units_for(storage) + int(requirements.n_plus_one))
        units = min(units, max_devices)
        for extra in range(2):
            consider({storage["id"]: min(max_devices, units + extra)})

    # Family C: Coupled compute + storage with full CPU/RAM credit & true single-host N+1
    for spec in compute_skus:
        for storage in storage_skus:
            max_disks = (
                min(max_devices, ceil(demand.storage_tb / storage["storage_tb"]) + int(requirements.n_plus_one))
                if demand.storage_tb > 0 and storage["storage_tb"] > 0
                else 0
            )
            disk_candidates = sorted({d for d in (1, max_disks - 1, max_disks) if 1 <= d <= max_devices})
            for disks in disk_candidates:
                hosts = max(0, requirements.rack_count - disks)
                while hosts + disks <= max_devices and not _meets_demand(
                    {spec["id"]: hosts, storage["id"]: disks}, catalog, demand, requirements.n_plus_one
                ):
                    hosts += 1
                if hosts + disks <= max_devices:
                    for extra in range(3):
                        if hosts + extra + disks <= max_devices:
                            consider({spec["id"]: hosts + extra, storage["id"]: disks})

            # Deficit-based check starting from compute-sized hosts
            base_hosts = max(requirements.rack_count, min_units_for(spec, ("cpu", "ram_gb")) + int(requirements.n_plus_one))
            base_hosts = min(base_hosts, max_devices)
            disks = 0
            while base_hosts + disks <= max_devices and not _meets_demand(
                {spec["id"]: base_hosts, storage["id"]: disks}, catalog, demand, requirements.n_plus_one
            ):
                disks += 1
            if disks > 0 and base_hosts + disks <= max_devices:
                consider({spec["id"]: base_hosts, storage["id"]: disks})
                if base_hosts + 1 + disks <= max_devices:
                    consider({spec["id"]: base_hosts + 1, storage["id"]: disks})

    # Family D: Heterogeneous 2-SKU compute mixes for tight budgets
    for big in compute_skus:
        base = min_units_for(big) + int(requirements.n_plus_one)
        if base <= 1 or base > max_devices:
            continue
        cheaper = [s for s in compute_skus if s["price"] < big["price"]]
        if not cheaper:
            continue
        for k in sorted({max(1, base - 2), max(1, base - 1)}):
            if k >= base:
                continue
            for small in cheaper:
                m = max(1, requirements.rack_count - k)
                limit_m = min(16, max_devices - k)
                while m <= limit_m and not _meets_demand(
                    {big["id"]: k, small["id"]: m}, catalog, demand, requirements.n_plus_one
                ):
                    m += 1
                if m <= limit_m:
                    consider({big["id"]: k, small["id"]: m})

    if not variants:
        fallback = compute_skus[0] if compute_skus else next(iter(catalog.values()))
        consider({fallback["id"]: requirements.rack_count})

    def score(pair, strategy):
        _, report = pair
        totals = report.totals
        if report.valid:
            if strategy == "Lowest cost":
                return (0, 0, 0, 0.0, 0.0, totals.cost, totals.watts)
            if strategy == "Most headroom":
                return (0, 0, 0, 0.0, 0.0, -report.surviving.cpu, -report.surviving.ram_gb, -report.surviving.storage_tb, totals.cost)
            return (
                0, 0, 0, 0.0, 0.0,
                totals.watts / (requirements.rack_power_kw * 1000 * requirements.rack_count)
                + totals.cost / requirements.budget_usd,
                -report.surviving.cpu,
            )
        physical_issues = len([i for i in report.issues if i.physical])
        non_budget_issues = len([i for i in report.issues if i.code != "budget"])
        budget_over = max(0.0, totals.cost - requirements.budget_usd)
        power_over = sum(max(0.0, m.watts - requirements.rack_power_kw * 1000) for m in report.racks.values())
        cap_shortfall = (
            max(0.0, demand.cpu - totals.cpu)
            + max(0.0, demand.ram_gb - totals.ram_gb) / 8.0
            + max(0.0, demand.storage_tb - totals.storage_tb) * 4.0
        )
        if requirements.n_plus_one:
            cap_shortfall += (
                max(0.0, demand.cpu - report.surviving.cpu)
                + max(0.0, demand.ram_gb - report.surviving.ram_gb) / 8.0
                + max(0.0, demand.storage_tb - report.surviving.storage_tb) * 4.0
            )
        return (
            1, physical_issues, non_budget_issues, round(cap_shortfall, 2),
            round(power_over, 1), budget_over, totals.cost, totals.watts,
        )

    options = []
    chosen = set()
    for strategy in STRATEGIES:
        ranked = sorted(variants, key=lambda option: score(option, strategy))
        best = next((pair for pair in ranked if pair[0].model_dump_json() not in chosen
                     and pair[1].valid == ranked[0][1].valid), ranked[0])
        chosen.add(best[0].model_dump_json())
        options.append((strategy, *best))
    return options


def budget_guidance(
    requirements: Requirements,
    options: list[tuple[str, Design, Report]] | None = None,
) -> dict:
    """Compute exact minimum feasible hardware cost and actionable budget guidance."""
    infra = estimate_infra_envelope(requirements)
    evaluated = options if options is not None else size(requirements)
    eligible = [pair for pair in evaluated if all(i.code == "budget" for i in pair[2].issues)]
    if eligible:
        min_cost = min(r.totals.cost for _, _, r in eligible)
        feasible = min_cost <= requirements.budget_usd
        shortfall = max(0, int(round(min_cost - requirements.budget_usd)))
        recommended = max(25000, int(ceil(min_cost * 1.15 / 1000) * 1000))
        if feasible:
            message = (
                f"In budget: minimum feasible cost is ${min_cost:,.0f} "
                f"(includes ${infra['infra_cost_total_usd']:,.0f} baseline cabinets/net/power)."
            )
        else:
            message = (
                f"Minimum feasible hardware cost for this demand is ${min_cost:,.0f} "
                f"(includes ${infra['infra_cost_total_usd']:,.0f} baseline cabinets/net/power) — "
                f"increase budget by ${shortfall:,.0f} (recommended ${recommended:,.0f}) or reduce demand/racks."
            )
        return {
            "feasible": feasible,
            "min_feasible_cost": int(min_cost),
            "budget_usd": int(round(requirements.budget_usd)),
            "shortfall_usd": shortfall,
            "recommended_budget_usd": recommended,
            "infra_cost_total_usd": infra["infra_cost_total_usd"],
            "infra_cost_per_rack_usd": infra["infra_cost_per_rack_usd"],
            "remaining_server_budget_usd": infra["remaining_server_budget_usd"],
            "max_server_watts_per_rack": infra["max_server_watts_per_rack"],
            "message": message,
        }

    # No candidate satisfied non-budget constraints (physical, power, U-space, or capacity)
    best_issues = evaluated[0][2].issues if evaluated else []
    non_budget = [i.message for i in best_issues if i.code != "budget"]
    detail = non_budget[0] if non_budget else "No valid chassis combination fits the current constraints."
    return {
        "feasible": False,
        "min_feasible_cost": None,
        "budget_usd": int(round(requirements.budget_usd)),
        "shortfall_usd": None,
        "recommended_budget_usd": None,
        "infra_cost_total_usd": infra["infra_cost_total_usd"],
        "infra_cost_per_rack_usd": infra["infra_cost_per_rack_usd"],
        "remaining_server_budget_usd": infra["remaining_server_budget_usd"],
        "max_server_watts_per_rack": infra["max_server_watts_per_rack"],
        "message": f"Non-budget constraint blocks sizing: {detail}",
    }


def auto_estimate_budget(requirements: Requirements) -> tuple[int, int]:
    """Estimate a realistic budget from true minimum feasible hardware cost."""
    probe = requirements.model_copy(update={"budget_usd": 10_000_000})
    options = size(probe)
    min_cost = min(r.totals.cost for _, _, r in options)
    recommended = max(25000, int(ceil(min_cost * 1.25 / 5000) * 5000))
    return recommended, int(min_cost)
