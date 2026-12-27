import asyncio
import json
from pathlib import Path
from typing import Literal
from uuid import UUID

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles

from .design import (
    BuildRequest, DesignRequest, Requirements, budget_guidance,
    catalogue, pending_installations, validate,
)
from .evaluation import available_runs, evaluate, latest, load_run, select_scenarios
from .intake import CustomerRequestInput, analyze_customer_request
from .llm import Provider, copilot_design, fix_draft_design, generate_designs, parse_requirements_prompt
from .placement import (
    ConfirmationRequest, PlacementOption, PlacementRequest, RackPlacement, SiteEvidence, UtilityEvidence,
    apply_allocations, confirm_position, diagnose_placement, rank_placements, read_floor, read_site_evidence,
)
from . import projects
from .scenarios import scenarios
from pydantic import BaseModel, Field

app = FastAPI(title="RackCraft")


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@app.get("/api/floor")
def floor(exclude_project_id: str | None = None) -> dict:
    raw = read_floor()
    allocations = projects.all_allocations(exclude_owner_id=exclude_project_id)
    site = apply_allocations(raw, allocations)
    site["allocations"] = allocations
    try:
        evidence = read_site_evidence(raw)
        site["evidence_source"] = evidence.source if evidence else None
        site["evidence_count"] = len(evidence.positions) if evidence else 0
    except (OSError, ValueError):
        site["evidence_source"] = None
        site["evidence_count"] = 0
        site["evidence_error"] = "The configured site evidence could not be loaded."
    return site


@app.get("/api/floor/allocations")
def floor_allocations() -> dict:
    return {"allocations": projects.all_allocations()}


class EvidenceUpsertRequest(UtilityEvidence):
    source: str = Field(default="Data Center Site Survey", min_length=1, max_length=160)


@app.get("/api/floor/evidence")
def list_floor_evidence() -> dict:
    raw = read_floor()
    db_records = projects.all_site_evidence()
    try:
        effective = read_site_evidence(raw)
        source = effective.source if effective else None
    except (OSError, ValueError):
        source = None
    return {"source": source, "positions": db_records}


@app.put("/api/floor/evidence/{position_id}")
def save_floor_evidence(position_id: str, payload: EvidenceUpsertRequest) -> dict:
    known = {item["externalCode"] for item in read_floor()["objects"] if item["kind"] in {"rack", "rack_space"}}
    if position_id not in known:
        raise HTTPException(404, f"Unknown data center position: {position_id}.")
    record = projects.upsert_site_evidence(position_id, payload.model_dump())
    return {"position_id": position_id, "evidence": record}


@app.post("/api/floor/evidence/bulk")
def bulk_save_floor_evidence(payload: SiteEvidence) -> dict:
    known = {item["externalCode"] for item in read_floor()["objects"] if item["kind"] in {"rack", "rack_space"}}
    if not payload.positions.keys() <= known:
        raise HTTPException(422, "Site evidence references positions outside the data center layout.")
    count = projects.bulk_upsert_site_evidence(
        {pos: ev.model_dump() for pos, ev in payload.positions.items()},
        payload.source,
    )
    return {"updated": count, "source": payload.source}


@app.delete("/api/floor/evidence/{position_id}")
def remove_floor_evidence(position_id: str) -> dict:
    if not projects.delete_site_evidence(position_id):
        raise HTTPException(404, "No site evidence record found for this position.")
    return {"deleted": True}


@app.post("/api/floor/positions", response_model=list[PlacementOption])
def positions(request: PlacementRequest) -> list[PlacementOption]:
    raw = read_floor()
    site = apply_allocations(raw, projects.all_allocations(exclude_owner_id=request.exclude_project_id))
    try:
        evidence = read_site_evidence(raw)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The configured site evidence could not be loaded.") from exc
    try:
        return rank_placements(request, site, evidence.positions if evidence else None)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/floor/diagnose")
def diagnose(request: PlacementRequest) -> dict:
    raw = read_floor()
    site = apply_allocations(raw, projects.all_allocations(exclude_owner_id=request.exclude_project_id))
    try:
        evidence = read_site_evidence(raw)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The configured site evidence could not be loaded.") from exc
    try:
        return diagnose_placement(request, site, evidence.positions if evidence else None)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/floor/confirm", response_model=RackPlacement)
def confirm(request: ConfirmationRequest) -> RackPlacement:
    raw = read_floor()
    site = apply_allocations(raw, projects.all_allocations(exclude_owner_id=request.exclude_project_id))
    try:
        evidence = read_site_evidence(raw)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The configured site evidence could not be loaded.") from exc
    try:
        placement = confirm_position(request, site, evidence.positions if evidence else None)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if placement is None:
        raise HTTPException(409, "This location is unavailable, reserved by another project, or leaves no suitable set of positions.")
    return placement


@app.get("/api/catalog")
def catalog() -> dict:
    return {
        "provenance": "Manufacturer references for equipment platforms and ratings. Configurations, load and USD prices are planning estimates. Storage capacity is raw.",
        "items": list(catalogue().values()),
    }


@app.get("/api/projects")
def list_projects() -> list[dict]:
    return projects.all_projects()


@app.post("/api/projects", status_code=201)
def create_project(state: projects.ProjectState) -> dict:
    try:
        return projects.create(state)
    except projects.ProjectConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@app.get("/api/projects/{project_id}")
def open_project(project_id: UUID) -> dict:
    result = projects.project(project_id)
    if result is None:
        raise HTTPException(404, "RackCraft project not found.")
    return result


@app.put("/api/projects/{project_id}")
def update_project(project_id: UUID, payload: projects.ProjectUpdate) -> dict:
    try:
        result = projects.update(project_id, payload)
    except projects.ProjectConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    if result is None:
        raise HTTPException(404, "RackCraft project not found.")
    return result


@app.delete("/api/projects/{project_id}")
def delete_project(project_id: UUID) -> dict:
    if not projects.delete(project_id):
        raise HTTPException(404, "RackCraft project not found.")
    return {"deleted": True}


@app.get("/api/colocation/reservations")
def list_colocations() -> list[dict]:
    return projects.all_colocations()


@app.post("/api/colocation/reservations", status_code=201)
def create_colocation(state: projects.ColocationReservationState) -> dict:
    try:
        return projects.create_colocation(state)
    except projects.ProjectConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@app.get("/api/colocation/reservations/{reservation_id}")
def open_colocation(reservation_id: UUID) -> dict:
    result = projects.get_colocation(reservation_id)
    if result is None:
        raise HTTPException(404, "Colocation reservation not found.")
    return result


@app.delete("/api/colocation/reservations/{reservation_id}")
def delete_colocation(reservation_id: UUID) -> dict:
    if not projects.delete_colocation(reservation_id):
        raise HTTPException(404, "Colocation reservation not found.")
    return {"deleted": True}


@app.get("/api/scenarios")
def presets() -> list[dict]:
    return scenarios()


class EvaluationRequest(BaseModel):
    limit: int = Field(default=5, ge=1, le=10)
    mode: str = "mock"


@app.get("/api/evaluation/latest")
def latest_evaluation() -> dict | None:
    return latest()


@app.get("/api/evaluation/runs")
def evaluation_runs() -> list[dict]:
    return available_runs()


@app.get("/api/evaluation/runs/{slug}")
def evaluation_run(slug: str) -> dict:
    result = load_run(slug)
    if result is None:
        raise HTTPException(404, "Evaluation run not found.")
    return result


@app.post("/api/evaluation/run")
async def run_evaluation(request: EvaluationRequest) -> dict:
    if request.mode not in {"mock", "configured"}:
        raise HTTPException(422, "Choose mock or configured model evaluation.")
    try:
        provider = Provider("mock", "mock") if request.mode == "mock" else Provider.configured()
        return await evaluate(provider, select_scenarios(request.limit))
    except ValueError as exc:
        raise HTTPException(503, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "The configured model provider could not complete the evaluation.") from exc


@app.post("/api/designs/generate")
async def generate(requirements: Requirements, engine: Literal["configured", "rule-based"] = "configured") -> dict:
    try:
        selected = Provider("rule-based", "rule-based") if engine == "rule-based" else Provider.configured()
        return await generate_designs(requirements, retries=2, provider=selected, deadline_s=28.0)
    except ValueError as exc:
        raise HTTPException(503, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "The configured model provider could not complete the design.") from exc


@app.get("/api/designs/engines")
def engines() -> dict:
    try:
        provider = Provider.configured()
    except ValueError:
        return {"provider": "unconfigured", "model": None, "model_available": False}
    return {"provider": provider.name, "model": provider.model,
            "model_available": provider.name != "rule-based"}


@app.post("/api/designs/validate")
def check_design(request: DesignRequest) -> dict:
    report = validate(request.requirements, request.design)
    return {"report": report, "valid": report.valid}


class PromptBriefRequest(BaseModel):
    prompt: str = Field(min_length=3, max_length=1000)


@app.post("/api/requirements/parse")
async def parse_brief(request: PromptBriefRequest) -> dict:
    try:
        return await parse_requirements_prompt(request.prompt)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "The configured AI provider could not parse this workload brief.") from exc


@app.post("/api/requirements/estimate")
async def estimate_budget(requirements: Requirements) -> dict:
    return await asyncio.to_thread(budget_guidance, requirements)


@app.post("/api/intake/analyze")
async def intake_analyze(request: CustomerRequestInput) -> dict:
    try:
        return await analyze_customer_request(request)
    except (OSError, ValueError) as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/designs/fix")
async def fix_draft(request: DesignRequest) -> dict:
    try:
        return await fix_draft_design(request.requirements, request.design)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "The configured AI provider could not repair this draft.") from exc


class CopilotRequest(DesignRequest):
    instruction: str = Field(min_length=2, max_length=600)
    history: list[dict] = Field(default_factory=list)


@app.post("/api/designs/copilot")
async def rack_copilot(request: CopilotRequest) -> dict:
    try:
        return await copilot_design(
            request.requirements, request.design, request.instruction, request.history
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/designs/build")
def assemble(request: BuildRequest) -> StreamingResponse:
    """Apply one rack's planned hardware to the editable design in order."""
    pending = next((r for r in request.design.racks if r.id == request.rack_id), None)
    current = request.current.model_copy(deep=True)
    destination = next((r for r in current.racks if r.id == request.rack_id), None)
    planned_ids = [rack.id for rack in request.design.racks]
    current_ids = [rack.id for rack in current.racks]
    if pending is None or destination is None or planned_ids != current_ids:
        raise HTTPException(422, "The design and build must refer to the same racks.")
    if len(current_ids) != len(set(current_ids)):
        raise HTTPException(422, "Rack IDs must be distinct.")
    planned_report = validate(request.requirements, request.design)
    if any(issue.physical for issue in planned_report.issues):
        raise HTTPException(422, "The plan contains equipment that cannot be placed physically.")
    current_report = validate(request.requirements, current)
    if any(issue.physical for issue in current_report.issues):
        raise HTTPException(422, "Resolve the existing physical placement conflicts before assembly.")
    try:
        queue = pending_installations(request.requirements, pending, destination)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    installed_count = len(destination.items)

    async def events():
        for index, item in enumerate(queue, start=installed_count + 1):
            destination.items.append(item)
            report = validate(request.requirements, current)
            event = {
                "type": "placement",
                "rack_id": request.rack_id,
                "item": item.model_dump(),
                "progress": index,
                "total": installed_count + len(queue),
                "report": report.model_dump(),
            }
            yield json.dumps(event, allow_nan=False) + "\n"
            await asyncio.sleep(0.24)
        yield json.dumps({"type": "complete", "rack_id": request.rack_id}) + "\n"

    return StreamingResponse(events(), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


web_dist = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if (web_dist / "index.html").is_file():
    app.mount("/", StaticFiles(directory=web_dist, html=True), name="studio")
