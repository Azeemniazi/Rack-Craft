# RackCraft

RackCraft sizes and assembles infrastructure designs, then recommends locations in the Data Center Main POD Hall. Select the number of racks on the Requirements screen. Enter VM profiles or aggregate values, compare designs, and assemble each rack in Rack Studio. Review a ranked set of floor locations and confirm each rack individually. The Bill of Materials reflects the installed equipment.

## Run locally on Windows

From the repository root:

```powershell
python -m pip install -r backend/requirements.txt
npm.cmd --prefix frontend install
npm.cmd --prefix frontend run build
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8768
```

Open [RackCraft](http://127.0.0.1:8768/). The built frontend and API use the same local server. For development, run Uvicorn on port 8000 and run `npm.cmd --prefix frontend run dev` in another terminal.

## Data center integration

The imported snapshot uses the workbook-derived data center first-floor layout. To refresh it from a layout export, run `python scripts/import_datacenter.py --source <path-to-datacenter-layout.json>`. The import keeps facility geometry and position status. It does not include customer fields.

The default floor view uses the 3D hall renderer and containment components under `frontend/src/datacenter`. RackCraft supplies its own search, placement controls, draft overlays and project workspace.

An available installed cabinet can host a proposed rack design. An empty position can host a new cabinet. Select the cabinet policy in the floor planner. Confirmations apply to the RackCraft draft. Position-level power, cooling and network headroom are flagged when evidence is unavailable. The 3D rack model's attribution is under [asset notices](frontend/public/models/ASSET-LICENSES.md).

To add facility-approved capacity records, set `RACKCRAFT_SITE_EVIDENCE` to the local path of a JSON file with `source` (an approval or survey reference) and `positions` (a map keyed by data center position ID). Each record may include `power_kw`, `cooling_kw`, `network_ports`, `mounting_depth_m`, and `available_ru`. Unknown fields should be omitted. These are available limits for the position, so missing or insufficient values stay visible in the planner. For installed cabinets, confirm the usable rack-unit range and mounting depth as part of the site check.

Use **Save project** to save requirements, rack contents, build progress and floor confirmations. Reopen a saved design from **Projects**. By default, project data is stored in `data/rackcraft.sqlite3`. Set `RACKCRAFT_PROJECT_DB` to relocate it.

## Container deployment

Run `docker compose up --build -d` on a Docker host. Compose binds the app to loopback and stores the project database in the `rackcraft_projects` volume. For remote use, forward the app port with an SSH tunnel or put the service behind an authenticated gateway.

## Sizing and catalogue

The [catalogue](data/catalog.json) contains manufacturer references and two cabinet footprints. Select the 1,000 mm APC Easy Rack ER6202 to consider placing a new enclosure in the surveyed 1,050 mm position. The validator also checks the cabinet's internal mounting depth against the chassis. Configurations, installed load, and USD prices are planning estimates. Storage is raw capacity; verify usable capacity, replication, and the final power, cabling, mounting, and price assumptions before ordering. The default sizing method is deterministic. To try the validation repair loop offline, copy `backend/.env.example` to `backend/.env` and set `LLM_PROVIDER=mock`. For an OpenAI-compatible provider, set the provider, model and API key there. The provider receives normalized workload and catalogue inputs. Customer project names and VM profile labels are omitted.

## Checks

```powershell
python -m unittest discover -s backend/tests
npm.cmd --prefix frontend run build
```

## Run an evaluation

```powershell
python -m evaluation.run_benchmark --provider mock --limit 40
```

The CLI records JSON, CSV, summary tables and plots under `evaluation/results`. Use `--provider configured` after configuring a live model. The default mock deliberately introduces an unknown SKU on the first attempt. Its results demonstrate repair behavior. The single-attempt and repaired results share the same initial proposal.

## Run a local model on D:

With Ollama installed, start the isolated RackCraft model service in one terminal.

```powershell
.\scripts\serve-local-model.ps1
```

In another terminal, pull the model into the project store and configure the backend.

```powershell
$env:OLLAMA_HOST = '127.0.0.1:11534'
ollama pull qwen2.5:3b-instruct
$env:LLM_PROVIDER = 'ollama'
$env:LLM_BASE_URL = 'http://127.0.0.1:11534/v1'
$env:LLM_MODEL = 'qwen2.5:3b-instruct'
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8768
```

RackCraft offers both model-assisted and rule-based sizing when a model is configured. For Ollama, the model proposes chassis counts in structured JSON. The backend assigns rack positions, adds optional power and network hardware, and checks the resulting design. Failed checks are returned to the model for repair.

After the first model download, `powershell -ExecutionPolicy Bypass -File scripts/start-rackcraft.ps1 -LocalModel` starts both services or reuses the running local model service. The script checks the model is installed before starting RackCraft. Run the script without `-LocalModel` to use the backend's configured engine.
