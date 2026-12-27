"""Durable RackCraft project storage with revision checks."""

import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, Field, model_validator

from .design import Design, Report, Requirements


class ProjectConflict(Exception):
    pass


class SavedOption(BaseModel):
    name: str
    design: Design
    report: Report
    valid: bool
    source: str | None = None
    repair_trace: list[dict] = Field(default_factory=list)


class ProjectState(BaseModel):
    requirements: Requirements
    selected: SavedOption
    design: Design
    report: Report | None = None
    confirmed: dict[str, str] = Field(default_factory=dict)
    completed: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def verify_rack_references(self):
        rack_ids = [rack.id for rack in self.design.racks]
        if (len(rack_ids) != len(set(rack_ids)) or len(rack_ids) != self.requirements.rack_count
                or rack_ids != [rack.id for rack in self.selected.design.racks]):
            raise ValueError("The saved project must contain the selected design's racks.")
        if not set(self.confirmed) <= set(self.completed) <= set(rack_ids):
            raise ValueError("Project progress references an invalid rack.")
        if len(set(self.confirmed.values())) != len(self.confirmed):
            raise ValueError("A floor position can only be assigned to one rack.")
        return self


class ProjectUpdate(BaseModel):
    revision: int = Field(gt=0)
    state: ProjectState


class ColocationReservationState(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    mode: Literal["dedicated_racks", "colocation_ru"]
    request_text: str = ""
    site_cap_kw_per_rack: float = Field(gt=0)
    total_power_kw: float = Field(ge=0)
    rack_count: int = Field(ge=1)
    requested_u: int | None = None
    confirmed: dict[str, str] = Field(default_factory=dict)
    placements: list[dict] = Field(default_factory=list)
    reasons: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    result_snapshot: dict = Field(default_factory=dict)


def _path() -> Path:
    default = Path(__file__).resolve().parents[1] / "data" / "rackcraft.sqlite3"
    return Path(os.environ.get("RACKCRAFT_PROJECT_DB", default))


@contextmanager
def database():
    path = _path()
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=8)
    connection.row_factory = sqlite3.Row
    try:
        with connection:
            connection.execute(
                "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, "
                "updated_at TEXT NOT NULL, revision INTEGER NOT NULL, content TEXT NOT NULL)"
            )
            connection.execute(
                "CREATE TABLE IF NOT EXISTS colocation_reservations (id TEXT PRIMARY KEY, title TEXT NOT NULL, "
                "mode TEXT NOT NULL, updated_at TEXT NOT NULL, content TEXT NOT NULL)"
            )
            connection.execute(
                "CREATE TABLE IF NOT EXISTS floor_allocations (position_id TEXT PRIMARY KEY, "
                "owner_kind TEXT NOT NULL, owner_id TEXT NOT NULL, owner_title TEXT NOT NULL, "
                "rack_id TEXT NOT NULL, allocated_at TEXT NOT NULL)"
            )
            connection.execute(
                "CREATE TABLE IF NOT EXISTS site_evidence (position_id TEXT PRIMARY KEY, "
                "power_kw REAL, cooling_kw REAL, network_ports INTEGER, mounting_depth_m REAL, "
                "available_ru INTEGER, source TEXT NOT NULL, updated_at TEXT NOT NULL)"
            )
            connection.execute(
                "CREATE TABLE IF NOT EXISTS llm_cache (cache_key TEXT PRIMARY KEY, "
                "provider TEXT NOT NULL, model TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL)"
            )
            yield connection
    finally:
        connection.close()


def _value(row: sqlite3.Row) -> dict:
    result = dict(row)
    content = result.pop("content", None)
    if content is not None:
        result["state"] = ProjectState.model_validate_json(content)
    return result


def all_projects() -> list[dict]:
    with database() as connection:
        items = []
        for row in connection.execute(
            "SELECT id, title, revision, updated_at, content FROM projects ORDER BY updated_at DESC, id DESC"
        ):
            entry = {
                "id": row["id"],
                "title": row["title"],
                "revision": row["revision"],
                "updated_at": row["updated_at"],
            }
            try:
                state = ProjectState.model_validate_json(row["content"])
                entry.update({
                    "rack_count": state.requirements.rack_count,
                    "built_count": len(state.completed),
                    "placed_count": len(state.confirmed),
                    "cost_usd": (state.report.totals.cost if state.report else state.selected.report.totals.cost),
                    "source": state.selected.source,
                })
            except Exception:
                pass
            items.append(entry)
        return items


def _sync_allocations(
    connection: sqlite3.Connection,
    owner_kind: str,
    owner_id: str,
    owner_title: str,
    confirmed: dict[str, str],
) -> None:
    """Atomically reserve confirmed data center positions for this owner, preventing double-booking."""
    connection.execute(
        "DELETE FROM floor_allocations WHERE owner_kind = ? AND owner_id = ?",
        (owner_kind, owner_id),
    )
    if not confirmed:
        return
    now = datetime.now(timezone.utc).isoformat()
    for rack_id, position_id in confirmed.items():
        existing = connection.execute(
            "SELECT owner_kind, owner_id, owner_title FROM floor_allocations WHERE position_id = ?",
            (position_id,),
        ).fetchone()
        if existing and not (existing["owner_kind"] == owner_kind and existing["owner_id"] == owner_id):
            raise ProjectConflict(
                f"Data center position {position_id} is already reserved by '{existing['owner_title']}'."
            )
    for rack_id, position_id in confirmed.items():
        connection.execute(
            "INSERT INTO floor_allocations (position_id, owner_kind, owner_id, owner_title, rack_id, allocated_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (position_id, owner_kind, owner_id, owner_title, rack_id, now),
        )


def all_allocations(exclude_owner_id: str | None = None) -> dict[str, dict]:
    with database() as connection:
        if exclude_owner_id:
            rows = connection.execute(
                "SELECT * FROM floor_allocations WHERE owner_id != ?",
                (exclude_owner_id,),
            ).fetchall()
        else:
            rows = connection.execute("SELECT * FROM floor_allocations").fetchall()
        return {
            row["position_id"]: {
                "owner_kind": row["owner_kind"],
                "owner_id": row["owner_id"],
                "owner_title": row["owner_title"],
                "rack_id": row["rack_id"],
                "allocated_at": row["allocated_at"],
            }
            for row in rows
        }


def all_site_evidence() -> dict[str, dict]:
    with database() as connection:
        rows = connection.execute("SELECT * FROM site_evidence ORDER BY position_id").fetchall()
        return {
            row["position_id"]: {
                "power_kw": row["power_kw"],
                "cooling_kw": row["cooling_kw"],
                "network_ports": row["network_ports"],
                "mounting_depth_m": row["mounting_depth_m"],
                "available_ru": row["available_ru"],
                "source": row["source"],
                "updated_at": row["updated_at"],
            }
            for row in rows
        }


def upsert_site_evidence(position_id: str, record: dict) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    with database() as connection:
        connection.execute(
            "INSERT INTO site_evidence (position_id, power_kw, cooling_kw, network_ports, mounting_depth_m, available_ru, source, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(position_id) DO UPDATE SET "
            "power_kw = excluded.power_kw, cooling_kw = excluded.cooling_kw, "
            "network_ports = excluded.network_ports, mounting_depth_m = excluded.mounting_depth_m, "
            "available_ru = excluded.available_ru, source = excluded.source, updated_at = excluded.updated_at",
            (
                position_id,
                record.get("power_kw"),
                record.get("cooling_kw"),
                record.get("network_ports"),
                record.get("mounting_depth_m"),
                record.get("available_ru"),
                record.get("source") or "Data Center Site Survey",
                now,
            ),
        )
    return all_site_evidence()[position_id]


def bulk_upsert_site_evidence(records: dict[str, dict], source: str) -> int:
    now = datetime.now(timezone.utc).isoformat()
    with database() as connection:
        for position_id, record in records.items():
            connection.execute(
                "INSERT INTO site_evidence (position_id, power_kw, cooling_kw, network_ports, mounting_depth_m, available_ru, source, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(position_id) DO UPDATE SET "
                "power_kw = excluded.power_kw, cooling_kw = excluded.cooling_kw, "
                "network_ports = excluded.network_ports, mounting_depth_m = excluded.mounting_depth_m, "
                "available_ru = excluded.available_ru, source = excluded.source, updated_at = excluded.updated_at",
                (
                    position_id,
                    record.get("power_kw"),
                    record.get("cooling_kw"),
                    record.get("network_ports"),
                    record.get("mounting_depth_m"),
                    record.get("available_ru"),
                    source or "Data Center Site Survey",
                    now,
                ),
            )
    return len(records)


def delete_site_evidence(position_id: str) -> bool:
    with database() as connection:
        res = connection.execute("DELETE FROM site_evidence WHERE position_id = ?", (position_id,))
        return res.rowcount > 0


def get_llm_cache(cache_key: str) -> dict | None:
    import json
    with database() as connection:
        row = connection.execute(
            "SELECT payload FROM llm_cache WHERE cache_key = ?", (cache_key,)
        ).fetchone()
        if not row:
            return None
        try:
            return json.loads(row["payload"])
        except Exception:
            return None


def set_llm_cache(cache_key: str, provider: str, model: str, payload: dict) -> None:
    import json
    with database() as connection:
        connection.execute(
            "INSERT INTO llm_cache (cache_key, provider, model, payload, created_at) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(cache_key) DO UPDATE SET "
            "provider = excluded.provider, model = excluded.model, payload = excluded.payload, created_at = excluded.created_at",
            (cache_key, provider, model, json.dumps(payload, default=str), datetime.now(timezone.utc).isoformat()),
        )


def delete(project_id: UUID) -> bool:
    with database() as connection:
        connection.execute(
            "DELETE FROM floor_allocations WHERE owner_kind = 'project' AND owner_id = ?",
            (str(project_id),),
        )
        result = connection.execute("DELETE FROM projects WHERE id = ?", (str(project_id),))
        return result.rowcount > 0


def all_colocations() -> list[dict]:
    with database() as connection:
        items = []
        for row in connection.execute(
            "SELECT id, title, mode, updated_at, content FROM colocation_reservations ORDER BY updated_at DESC, id DESC"
        ):
            entry = {
                "id": row["id"],
                "title": row["title"],
                "mode": row["mode"],
                "updated_at": row["updated_at"],
                "type": "colocation",
            }
            try:
                state = ColocationReservationState.model_validate_json(row["content"])
                entry.update({
                    "rack_count": state.rack_count,
                    "confirmed_count": len(state.confirmed),
                    "total_power_kw": state.total_power_kw,
                    "requested_u": state.requested_u,
                    "site_cap_kw_per_rack": state.site_cap_kw_per_rack,
                })
            except Exception:
                pass
            items.append(entry)
        return items


def get_colocation(reservation_id: UUID) -> dict | None:
    with database() as connection:
        row = connection.execute(
            "SELECT id, title, mode, updated_at, content FROM colocation_reservations WHERE id = ?",
            (str(reservation_id),),
        ).fetchone()
        if not row:
            return None
        return {
            "id": row["id"],
            "title": row["title"],
            "mode": row["mode"],
            "updated_at": row["updated_at"],
            "state": ColocationReservationState.model_validate_json(row["content"]).model_dump(),
        }


def create_colocation(state: ColocationReservationState) -> dict:
    reservation_id = uuid4()
    with database() as connection:
        _sync_allocations(connection, "colocation", str(reservation_id), state.title, state.confirmed)
        connection.execute(
            "INSERT INTO colocation_reservations VALUES (?, ?, ?, ?, ?)",
            (
                str(reservation_id),
                state.title,
                state.mode,
                datetime.now(timezone.utc).isoformat(),
                state.model_dump_json(),
            ),
        )
    return get_colocation(reservation_id)


def delete_colocation(reservation_id: UUID) -> bool:
    with database() as connection:
        connection.execute(
            "DELETE FROM floor_allocations WHERE owner_kind = 'colocation' AND owner_id = ?",
            (str(reservation_id),),
        )
        result = connection.execute(
            "DELETE FROM colocation_reservations WHERE id = ?", (str(reservation_id),)
        )
        return result.rowcount > 0


def project(project_id: UUID) -> dict | None:
    with database() as connection:
        row = connection.execute("SELECT * FROM projects WHERE id = ?", (str(project_id),)).fetchone()
        return _value(row) if row else None


def create(state: ProjectState) -> dict:
    project_id = uuid4()
    with database() as connection:
        _sync_allocations(connection, "project", str(project_id), state.requirements.project, state.confirmed)
        connection.execute(
            "INSERT INTO projects VALUES (?, ?, ?, 1, ?)",
            (str(project_id), state.requirements.project, datetime.now(timezone.utc).isoformat(),
             state.model_dump_json()),
        )
    return project(project_id)


def update(project_id: UUID, payload: ProjectUpdate) -> dict | None:
    with database() as connection:
        row = connection.execute("SELECT * FROM projects WHERE id = ?", (str(project_id),)).fetchone()
        if not row:
            return None
        if row["revision"] != payload.revision:
            raise ProjectConflict("This project changed in another session. Reopen it before saving.")
        _sync_allocations(
            connection, "project", str(project_id), payload.state.requirements.project, payload.state.confirmed
        )
        connection.execute(
            "UPDATE projects SET title = ?, updated_at = ?, revision = revision + 1, content = ? "
            "WHERE id = ? AND revision = ?",
            (payload.state.requirements.project, datetime.now(timezone.utc).isoformat(),
             payload.state.model_dump_json(), str(project_id), payload.revision),
        )
        updated = connection.execute("SELECT * FROM projects WHERE id = ?", (str(project_id),)).fetchone()
        return _value(updated) if updated else None
