"""Stratified workload fixtures shared by the preset picker and evaluation."""

from itertools import product

from .design import Requirements


def scenarios() -> list[dict]:
    tiers = {
        "edge_small": (1, 32, 128, 8, 48000, 6, False, False),
        "enterprise_general": (2, 192, 768, 24, 115000, 9, False, False),
        "high_memory_db": (2, 128, 2048, 40, 170000, 9, True, False),
        "storage_dense": (3, 160, 768, 180, 195000, 10, False, False),
        "constrained_stress": (3, 224, 1280, 48, 230000, 6, True, True),
    }
    fixtures = []
    for tier, (racks, cpu, ram, storage, budget, power, dual, ups) in tiers.items():
        for index, (compute, memory, growth) in enumerate(product((0, 1), repeat=3), start=1):
            profile = Requirements(
                project=tier.replace("_", " ").title() + f" {index:02}",
                totals={
                    "cpu": cpu + 32 * compute,
                    "ram_gb": ram + 128 * memory,
                    "storage_tb": storage + 12 * growth,
                },
                rack_count=racks,
                rack_units=24 if tier == "constrained_stress" else 42,
                budget_usd=budget,
                rack_power_kw=power,
                dual_network=dual,
                ups=ups,
            )
            fixtures.append({
                "id": f"{tier}_{index:02}", "tier": tier,
                "requirements": profile.model_dump(),
            })
    return fixtures
