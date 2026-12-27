import asyncio
import json
from pathlib import Path
from typing import Literal
from uuid import UUID

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles

from .design import BuildRequest, DesignRequest, Requirements, catalogue, pending_installations, validate
from .evaluation import available_runs, evaluate, latest, load_run, select_scenarios
from .intake import CustomerRequestInput, analyze_customer_request
from .llm import Provider, fix_draft_design, generate_designs, parse_requirements_prompt
from .placement import (
    ConfirmationRequest, PlacementOption, PlacementRequest, RackPlacement,
    confirm_position, diagnose_placement, rank_placements, read_floor, read_site_evidence,
)
from . import projects
from .scenarios import scenarios
from pydantic import BaseModel, Field

app = FastAPI(title="RackCraft")


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@app.get("/api/floor")
def floor() -> dict:
    site = read_floor()
    try:
        evidence = read_site_evidence(site)
        site["evidence_source"] = evidence.source if evidence else None
    except (OSError, ValueError):
        site["evidence_source"] = None
        site["evidence_error"] = "The configured site evidence could not be loaded."
    return site


@app.post("/api/floor/positions", response_model=list[PlacementOption])
def positions(request: PlacementRequest) -> list[PlacementOption]:
    site = read_floor()
    try:
        evidence = read_site_evidence(site)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The configured site evidence could not be loaded.") from exc
    try:
        return rank_placements(request, site, evidence.positions if evidence else None)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/floor/diagnose")
def diagnose(request: PlacementRequest) -> dict:
    site = read_floor()
    try:
        evidence = read_site_evidence(site)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The configured site evidence could not be loaded.") from exc
    try:
        return diagnose_placement(request, site, evidence.positions if evidence else None)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/floor/confirm", response_model=RackPlacement)
def confirm(request: ConfirmationRequest) -> RackPlacement:
    site = read_floor()
    try:
        evidence = read_site_evidence(site)
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "The configured site evidence could not be loaded.") from exc
    try:
        placement = confirm_position(request, site, evidence.positions if evidence else None)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if placement is None:
        raise HTTPException(409, "This location is unavailable or leaves no suitable set of positions for the design.")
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
    return projects.create(state)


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
    return projects.create_colocation(state)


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
