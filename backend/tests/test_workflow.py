import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.design import Requirements
from backend.llm import Provider, generate_designs
from backend.main import app
from backend.placement import read_floor


class RackCraftWorkflowTest(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.requirements = {
            "totals": {"cpu": 192, "ram_gb": 768, "storage_tb": 24},
            "rack_count": 2,
        }

    def test_profiles_and_totals_produce_equal_demand(self):
        profiles = [dict(name="Application", count=12, cpu=16, ram_gb=64, storage_tb=2)]
        model = Requirements(**self.requirements)
        alternate = Requirements(**self.requirements, mode="profiles", profiles=profiles)
        self.assertEqual(model.demand(), alternate.demand())

    def test_placement_scales_and_respects_confirmations(self):
        for count in (1, 2, 10):
            with self.subTest(count=count):
                racks = [
                    dict(rack_id=f"Rack {index + 1}", power_kw=3, cooling_kw=3, network_ports=4)
                    for index in range(count)
                ]
                response = self.client.post("/api/floor/positions", json={"racks": racks})
                self.assertEqual(response.status_code, 200)
                options = response.json()
                self.assertTrue(options)
                chosen = options[0]["placements"]
                self.assertEqual(len({placement["position_id"] for placement in chosen}), count)
                self.assertEqual(options[0]["status"], "needs_verification")
                first = chosen[0]["position_id"]
                pinned = self.client.post("/api/floor/positions", json={
                    "racks": racks, "confirmed_positions": {"Rack 1": first},
                }).json()
                self.assertTrue(pinned)
                self.assertTrue(all(o["placements"][0]["position_id"] == first for o in pinned))
        self.assertEqual(self.client.post("/api/floor/positions", json={
            "racks": racks[:2], "allow_existing_cabinets": False,
        }).json(), [])

    def test_assembly_progress_can_resume_from_installed_prefix(self):
        response = asyncio.run(generate_designs(
            Requirements(**self.requirements), provider=Provider("rule-based", "rule-based")
        ))
        planned = response["options"][0]["design"].model_dump()
        first_rack = planned["racks"][0]
        current = {"racks": [
            {"id": rack["id"], "items": rack["items"][:1] if rack is first_rack else []}
            for rack in planned["racks"]
        ]}
        result = self.client.post("/api/designs/build", json={
            "requirements": self.requirements,
            "design": planned, "current": current, "rack_id": first_rack["id"],
        })
        self.assertEqual(result.status_code, 200)
        events = [json.loads(line) for line in result.iter_lines()]
        self.assertEqual(events[0]["progress"], 2)
        self.assertEqual(events[-1]["type"], "complete")
        self.assertEqual(
            [event["item"] for event in events[:-1]], first_rack["items"][1:]
        )
        self.assertGreater(events[-2]["report"]["totals"]["cost"], events[0]["report"]["totals"]["cost"])

    def test_mock_design_repairs_unknown_hardware(self):
        result = asyncio.run(generate_designs(
            Requirements(**self.requirements), provider=Provider("mock", "mock")
        ))
        self.assertEqual(result["provider"], "mock")
        for design in result["options"]:
            first, repaired = design["repair_trace"]
            self.assertFalse(first["valid"])
            self.assertTrue(any(issue["code"] == "unknown_sku" for issue in first["issues"]))
            self.assertTrue(repaired["valid"])

    def test_ten_rack_install_confirm_and_reopen(self):
        requirements = {**self.requirements, "rack_count": 10, "budget_usd": 180000}
        design_result = asyncio.run(generate_designs(
            Requirements(**requirements), provider=Provider("rule-based", "rule-based")
        ))
        selected = next(option for option in design_result["options"] if option["valid"])
        planned = selected["design"].model_dump()
        chosen = {**selected, "design": planned, "report": selected["report"].model_dump()}
        draft = {"racks": [{"id": rack["id"], "items": []} for rack in planned["racks"]]}
        assigned = {}
        completed = []
        last_report = None

        async def immediate(_):
            return None

        for rack in draft["racks"]:
            with patch("backend.main.asyncio.sleep", new=immediate):
                response = self.client.post("/api/designs/build", json={
                    "requirements": requirements, "design": planned, "current": draft, "rack_id": rack["id"],
                })
            self.assertEqual(response.status_code, 200, response.text)
            events = [json.loads(line) for line in response.iter_lines()]
            self.assertEqual(events[-1]["type"], "complete")
            rack["items"].extend(event["item"] for event in events[:-1])
            last_report = events[-2]["report"]
            completed.append(rack["id"])
            request = {"racks": [{
                "rack_id": plan_rack["id"], **chosen["report"]["fit"][plan_rack["id"]],
                "power_kw": chosen["report"]["racks"][plan_rack["id"]]["watts"] / 1000,
                "cooling_kw": chosen["report"]["racks"][plan_rack["id"]]["watts"] / 1000,
                "network_ports": chosen["report"]["racks"][plan_rack["id"]]["network_ports"],
            } for plan_rack in planned["racks"]], "confirmed_positions": assigned}
            options = self.client.post("/api/floor/positions", json=request).json()
            self.assertTrue(options, rack["id"])
            candidate = {p["rack_id"]: p["position_id"] for p in options[0]["placements"]}
            self.assertEqual({key: candidate[key] for key in assigned}, assigned)
            checked = self.client.post("/api/floor/confirm", json={
                **request, "rack_id": rack["id"], "position_id": candidate[rack["id"]],
            })
            self.assertEqual(checked.status_code, 200, checked.text)
            assigned[rack["id"]] = checked.json()["position_id"]

        self.assertEqual(len(set(assigned.values())), 10)
        self.assertEqual(last_report["totals"], chosen["report"]["totals"])
        self.assertFalse(last_report["issues"])
        with tempfile.TemporaryDirectory() as directory:
            db = str(Path(directory) / "workflow.sqlite3")
            with patch.dict(os.environ, {"RACKCRAFT_PROJECT_DB": db}):
                state = {"requirements": requirements, "selected": chosen, "design": draft,
                         "report": last_report, "confirmed": assigned, "completed": completed}
                created = self.client.post("/api/projects", json=state)
                self.assertEqual(created.status_code, 201, created.text)
                path = "/api/projects/" + created.json()["id"]
                reopened = self.client.get(path).json()
                self.assertEqual(reopened["state"]["confirmed"], assigned)
                self.assertEqual(reopened["state"]["design"], draft)
                self.assertEqual(self.client.put(path, json={"revision": 1, "state": state}).status_code, 200)
                self.assertEqual(self.client.put(path, json={"revision": 1, "state": state}).status_code, 409)
                listing = self.client.get("/api/projects").json()
                self.assertEqual(len(listing), 1)
                self.assertEqual(listing[0]["rack_count"], 10)
                self.assertEqual(listing[0]["built_count"], 10)
                self.assertEqual(listing[0]["placed_count"], 10)
                self.assertEqual(self.client.delete(path).status_code, 200)
                self.assertEqual(self.client.get(path).status_code, 404)
                self.assertEqual(self.client.delete(path).status_code, 404)

    def test_cabinet_depth_and_facilities_evidence(self):
        racks = [dict(rack_id="Rack 1", width_m=.6, depth_m=1.07, height_m=1.991,
                      equipment_depth_m=.84, required_u=42, power_kw=3, cooling_kw=3, network_ports=6)]
        self.assertEqual(self.client.post("/api/floor/positions", json={
            "racks": racks, "allow_existing_cabinets": False,
        }).json(), [])
        position = next(item["externalCode"] for item in read_floor()["objects"]
                        if item["kind"] == "rack" and item["status"] == "available")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "facilities.json"
            with patch.dict(os.environ, {"RACKCRAFT_SITE_EVIDENCE": str(path)}):
                fit = dict(mounting_depth_m=.9, available_ru=42, power_kw=4, cooling_kw=5, network_ports=8)
                path.write_text(json.dumps({"source": "Facilities test fixture", "positions": {position: fit}}))
                options = self.client.post("/api/floor/positions", json={"racks": racks}).json()
                self.assertEqual(options[0]["status"], "verified")
                self.assertEqual(options[0]["placements"][0]["position_id"], position)
                fit["mounting_depth_m"] = .8
                path.write_text(json.dumps({"source": "Facilities test fixture", "positions": {position: fit}}))
                options = self.client.post("/api/floor/positions", json={"racks": racks}).json()
                self.assertNotIn(position, [option["placements"][0]["position_id"] for option in options])

    def test_floor_diagnose_explains_depth_and_capacity_limits(self):
        # 1.07 m AR3100 exceeds surveyed 1.05 m empty floor position depth
        deep = [dict(rack_id="Rack 1", width_m=.6, depth_m=1.07, height_m=1.991,
                     equipment_depth_m=.8, required_u=42, power_kw=3, cooling_kw=3, network_ports=4)]
        diag_depth = self.client.post("/api/floor/diagnose", json={
            "racks": deep, "allow_existing_cabinets": False,
        })
        self.assertEqual(diag_depth.status_code, 200)
        body = diag_depth.json()
        self.assertFalse(body["feasible"])
        self.assertIn("1,070 mm", body["reason"])
        self.assertIn("1,050 mm", body["reason"])
        self.assertTrue(body["suggestions"])

        # 10 new compact cabinets exceed available empty floor spaces
        many = [dict(rack_id=f"Rack {i + 1}", width_m=.6, depth_m=1.0, height_m=1.991,
                     equipment_depth_m=.8, required_u=42, power_kw=3, cooling_kw=3, network_ports=4)
                for i in range(10)]
        diag_count = self.client.post("/api/floor/diagnose", json={
            "racks": many, "allow_existing_cabinets": False,
        })
        self.assertEqual(diag_count.status_code, 200)
        body2 = diag_count.json()
        self.assertFalse(body2["feasible"])
        self.assertIn("10 new cabinet", body2["reason"])
        self.assertTrue(body2["suggestions"])

    def test_honest_repair_feedback_has_no_baseline_leakage(self):
        captured_payloads = []

        async def fake_propose_chassis(self_provider, client, payload):
            captured_payloads.append(json.loads(json.dumps(payload)))
            if len(captured_payloads) == 1:
                # Deliberately under-provision: 1 host fails N+1 and capacity
                return {"racks": [[{"sku": "rc-c32", "quantity": 1}], [{"sku": "rc-c32", "quantity": 1}]]}, 120
            return {"racks": [[{"sku": "rc-c48", "quantity": 3}], [{"sku": "rc-c48", "quantity": 3}]]}, 150

        with tempfile.TemporaryDirectory() as directory:
            db = str(Path(directory) / "repair.sqlite3")
            with patch.dict(os.environ, {"RACKCRAFT_PROJECT_DB": db}), \
                 patch.object(Provider, "propose_chassis", new=fake_propose_chassis):
                req = Requirements(**self.requirements)
                result = asyncio.run(generate_designs(req, retries=2, provider=Provider("ollama", "test-model", "http://127.0.0.1:11534/v1")))
        self.assertGreaterEqual(len(captured_payloads), 2)
        retry_payload = captured_payloads[1]
        self.assertNotIn("starter_configuration", retry_payload)
        self.assertIn("feedback", retry_payload)
        self.assertTrue(retry_payload["feedback"]["actionable_hints"])
        self.assertTrue(any("N+1" in hint or "Capacity" in hint for hint in retry_payload["feedback"]["actionable_hints"]))
        self.assertTrue(result["options"][0]["valid"])

    def test_over_budget_draft_and_physical_overlap_detection(self):
        req = {**self.requirements, "budget_usd": 12000}
        result = asyncio.run(generate_designs(
            Requirements(**req), provider=Provider("rule-based", "rule-based")
        ))
        option = result["options"][0]
        # Physically valid draft stays inspectable despite budget overrun
        self.assertFalse(option["valid"])
        self.assertFalse(any(issue.physical for issue in option["report"].issues))
        self.assertTrue(any(issue.code == "budget" for issue in option["report"].issues))

        # Overlapping 2U server is flagged as a physical conflict
        bad_design = option["design"].model_dump()
        bad_design["racks"][0]["items"].append({"id": "overlap-test", "sku": "rc-c64", "start_u": 1})
        checked = self.client.post("/api/designs/validate", json={"requirements": req, "design": bad_design})
        self.assertEqual(checked.status_code, 200)
        issues = checked.json()["report"]["issues"]
        self.assertTrue(any(issue["code"] == "slot_overlap" and issue["physical"] for issue in issues))

    def test_evaluation_runs_endpoint(self):
        response = self.client.get("/api/evaluation/runs")
        self.assertEqual(response.status_code, 200)
        runs = response.json()
        self.assertIsInstance(runs, list)
        self.assertTrue(any(run["slug"] == "mock" for run in runs))
        detail = self.client.get("/api/evaluation/runs/mock")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["provider"], "mock")
        self.assertEqual(self.client.get("/api/evaluation/runs/nonexistent-run").status_code, 404)

    def test_groq_openai_compact_chassis_repair(self):
        captured = []

        async def fake_propose_openai(self_provider, client, payload):
            captured.append(json.loads(json.dumps(payload)))
            if len(captured) == 1:
                return {"racks": [[{"sku": "rc-c32", "quantity": 1}], [{"sku": "rc-c32", "quantity": 1}]]}, 220
            return {"racks": [[{"sku": "rc-c48", "quantity": 3}], [{"sku": "rc-c48", "quantity": 3}]]}, 260

        with patch.object(Provider, "propose_chassis_openai", new=fake_propose_openai):
            req = Requirements(**self.requirements)
            result = asyncio.run(generate_designs(
                req, retries=2, provider=Provider("groq", "llama-3.3-70b-versatile", "https://api.groq.com/openai/v1", "test-key")
            ))
        self.assertEqual(result["provider"], "groq")
        self.assertGreaterEqual(len(captured), 2)
        self.assertNotIn("starter_configuration", captured[1])
        self.assertIn("feedback", captured[1])
        self.assertTrue(result["options"][0]["valid"])

    def test_parse_requirements_prompt_fallback(self):
        from backend.llm import parse_requirements_prompt
        parsed = asyncio.run(parse_requirements_prompt(
            "2-rack virtualization cluster for 60 app VMs and 10 database VMs under $120k, N+1 and dual switches",
            provider=Provider("rule-based", "rule-based"),
        ))
        req = parsed["requirements"]
        self.assertEqual(req["rack_count"], 2)
        self.assertEqual(req["budget_usd"], 120000)
        self.assertTrue(req["n_plus_one"])
        self.assertTrue(req["dual_network"])
        self.assertEqual(req["mode"], "profiles")
        self.assertEqual(len(req["profiles"]), 2)

        parsed_totals = asyncio.run(parse_requirements_prompt(
            "2-rack cluster with 512 vCPU, 2 TB RAM, 80 TB storage under $100k, 7 kW per rack, N+1 and dual switches",
            provider=Provider("rule-based", "rule-based"),
        ))
        req2 = parsed_totals["requirements"]
        self.assertEqual(req2["mode"], "totals")
        self.assertEqual(req2["totals"]["cpu"], 512)
        self.assertEqual(req2["totals"]["ram_gb"], 2048)
        self.assertEqual(req2["totals"]["storage_tb"], 80.0)
        self.assertEqual(req2["budget_usd"], 100000)
        self.assertEqual(req2["rack_power_kw"], 7)

    def test_fix_draft_design_repairs_and_returns_diff(self):
        from backend.llm import fix_draft_design
        req = Requirements(**self.requirements)
        empty_draft = {"racks": [{"id": "Rack 1", "items": []}, {"id": "Rack 2", "items": []}]}
        from backend.design import Design
        result = asyncio.run(fix_draft_design(
            req, Design.model_validate(empty_draft), provider=Provider("rule-based", "rule-based")
        ))
        self.assertTrue(result["valid"])
        self.assertTrue(result["changes"])
        self.assertTrue(any(c.startswith("+") for c in result["changes"]))

    def test_customer_intake_power_split_20kw_at_7kw_cap(self):
        with patch("backend.intake.Provider.configured", return_value=Provider("rule-based", "rule-based")):
            res = self.client.post("/api/intake/analyze", json={
                "request_text": "Customer needs 20 kW total power in only 2 racks under our 7 kW per rack limit",
                "site_max_kw_per_rack": 7.0,
            })
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["extracted"]["request_type"], "dedicated_racks")
        self.assertEqual(data["summary"]["min_racks"], 3)
        self.assertTrue(any("at least 3 racks" in w for w in data["warnings"]))
        min_plan = data["dedicated_plans"][0]
        self.assertEqual(min_plan["rack_count"], 3)
        self.assertLessEqual(min_plan["max_rack_power_kw"], 7.0)
        self.assertTrue(min_plan["placeable"])
        self.assertEqual(len({p["position_id"] for p in min_plan["placements"]}), 3)
        self.assertTrue(min_plan["placement_reasons"])
        self.assertTrue(all(p["why"] for p in min_plan["placements"]))

    def test_customer_intake_partial_ru_colocation(self):
        with patch("backend.intake.Provider.configured", return_value=Provider("rule-based", "rule-based")):
            res = self.client.post("/api/intake/analyze", json={
                "request_text": "Customer only needs 12U of colocation rack units with 2.5 kW power, not a complete rack",
                "site_max_kw_per_rack": 7.0,
            })
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["extracted"]["request_type"], "colocation_ru")
        recs = data["ru_recommendations"]
        self.assertTrue(recs)
        top = recs[0]
        self.assertGreaterEqual(top["available_u"], 12)
        self.assertGreaterEqual(top["available_power_kw"], 2.5)
        self.assertEqual(top["allocated_end_u"] - top["allocated_start_u"] + 1, 12)
        for blk in top["occupied_blocks"]:
            self.assertTrue(top["allocated_end_u"] < blk["start_u"] or top["allocated_start_u"] > blk["end_u"])

    def test_customer_intake_turnkey_handoff(self):
        with patch("backend.intake.Provider.configured", return_value=Provider("rule-based", "rule-based")):
            res = self.client.post("/api/intake/analyze", json={
                "request_text": "Need 256 vCPU, 1 TB RAM, 40 TB storage turnkey servers under $150k with N+1",
                "site_max_kw_per_rack": 7.0,
            })
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["extracted"]["request_type"], "turnkey_hardware")
        self.assertIsNotNone(data["turnkey_requirements"])
        self.assertLessEqual(data["turnkey_requirements"]["rack_power_kw"], 7.0)

    def test_colocation_reservation_crud(self):
        with tempfile.TemporaryDirectory() as directory:
            db = str(Path(directory) / "colo.sqlite3")
            with patch.dict(os.environ, {"RACKCRAFT_PROJECT_DB": db}):
                payload = {
                    "title": "20 kW Power Allocation",
                    "mode": "dedicated_racks",
                    "request_text": "20 kW under 7 kW/rack cap",
                    "site_cap_kw_per_rack": 7.0,
                    "total_power_kw": 20.0,
                    "rack_count": 3,
                    "confirmed": {"Rack 1": "POD-04-R28", "Rack 2": "POD-04-R29", "Rack 3": "POD-04-R30"},
                    "placements": [{"rack_id": "Rack 1", "position_id": "POD-04-R28", "power_kw": 6.67}],
                    "reasons": ["Grouped in POD-04"],
                }
                created = self.client.post("/api/colocation/reservations", json=payload)
                self.assertEqual(created.status_code, 201, created.text)
                rid = created.json()["id"]
                listing = self.client.get("/api/colocation/reservations").json()
                self.assertEqual(len(listing), 1)
                self.assertEqual(listing[0]["confirmed_count"], 3)
                fetched = self.client.get(f"/api/colocation/reservations/{rid}")
                self.assertEqual(fetched.status_code, 200)
                self.assertEqual(fetched.json()["state"]["total_power_kw"], 20.0)
                self.assertEqual(self.client.delete(f"/api/colocation/reservations/{rid}").status_code, 200)
                self.assertEqual(self.client.get(f"/api/colocation/reservations/{rid}").status_code, 404)

    def test_groq_rate_limit_falls_back_gracefully_without_502(self):
        import httpx

        req_obj = httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")
        resp_obj = httpx.Response(429, request=req_obj, headers={"retry-after": "30"}, text="Rate limit exceeded")

        async def fake_rate_limited(self_provider, client, payload):
            raise httpx.HTTPStatusError("429 Too Many Requests", request=req_obj, response=resp_obj)

        mock_provider = Provider("groq", "openai/gpt-oss-120b", "https://api.groq.com/openai/v1", "test-key")
        with patch.object(Provider, "configured", return_value=mock_provider), \
             patch.object(Provider, "propose_chassis_openai", new=fake_rate_limited):
            res = self.client.post("/api/designs/generate?engine=configured", json=self.requirements)
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(len(data["options"]), 3)
        self.assertTrue(all(opt["valid"] for opt in data["options"]))
        self.assertTrue(data["warning"])

    def test_rack_copilot_explain_and_validated_edit(self):
        from backend.llm import copilot_design
        from backend.design import size

        req = Requirements(**self.requirements)
        _, base_design, _ = size(req)[1]

        with patch("backend.llm.Provider.configured", return_value=Provider("rule-based", "rule-based")):
            explain_res = self.client.post("/api/designs/copilot", json={
                "requirements": self.requirements,
                "design": base_design.model_dump(),
                "instruction": "Explain this build and N+1 survival",
            })
            self.assertEqual(explain_res.status_code, 200, explain_res.text)
            explain = explain_res.json()
            self.assertEqual(explain["mode"], "answer")
            self.assertIn("vCPU", explain["reply"])
            self.assertIn("N+1", explain["reply"])

            gpu_res = self.client.post("/api/designs/copilot", json={
                "requirements": self.requirements,
                "design": base_design.model_dump(),
                "instruction": "Add a GPU node",
            })
            self.assertEqual(gpu_res.status_code, 200, gpu_res.text)
            gpu = gpu_res.json()
            self.assertEqual(gpu["mode"], "edit")
            self.assertTrue(gpu["diff"]["changes"])
            self.assertGreater(gpu["diff"]["cost_delta"], 0)
            self.assertEqual(gpu["proposed_requirements"]["cabinet_sku"], "rc-cab")

            cheap_res = self.client.post("/api/designs/copilot", json={
                "requirements": self.requirements,
                "design": gpu["proposed_design"],
                "instruction": "Make it $15k cheaper",
            })
            self.assertEqual(cheap_res.status_code, 200, cheap_res.text)
            cheap = cheap_res.json()
            self.assertEqual(cheap["mode"], "edit")
            self.assertLess(cheap["diff"]["cost_delta"], 0)
            self.assertTrue(cheap["diff"]["valid_after"])

    def test_cross_project_floor_allocation_locking(self):
        from backend.design import size

        req = Requirements(**self.requirements)
        _, base_design, base_report = size(req)[1]
        planned = base_design.model_dump()
        report = base_report.model_dump()
        pos = next(item["externalCode"] for item in read_floor()["objects"]
                   if item["kind"] == "rack" and item["status"] == "available")

        with tempfile.TemporaryDirectory() as directory:
            db = str(Path(directory) / "alloc.sqlite3")
            with patch.dict(os.environ, {"RACKCRAFT_PROJECT_DB": db}):
                state_a = {
                    "requirements": {**self.requirements, "project": "Customer A"},
                    "selected": {"name": "Balanced", "design": planned, "report": report, "valid": True},
                    "design": planned,
                    "report": report,
                    "confirmed": {"Rack 1": pos},
                    "completed": ["Rack 1", "Rack 2"],
                }
                created_a = self.client.post("/api/projects", json=state_a)
                self.assertEqual(created_a.status_code, 201, created_a.text)
                pid_a = created_a.json()["id"]

                # Project B cannot reserve the same slot
                state_b = {**state_a, "requirements": {**self.requirements, "project": "Customer B"}}
                conflict = self.client.post("/api/projects", json=state_b)
                self.assertEqual(conflict.status_code, 409)
                self.assertIn("Customer A", conflict.json()["detail"])

                # Floor API marks it reserved for everyone except Project A
                floor_all = self.client.get("/api/floor").json()
                slot_obj = next(o for o in floor_all["objects"] if o["externalCode"] == pos)
                self.assertEqual(slot_obj["status"], "reserved")

                floor_self = self.client.get(f"/api/floor?exclude_project_id={pid_a}").json()
                slot_self = next(o for o in floor_self["objects"] if o["externalCode"] == pos)
                self.assertEqual(slot_self["status"], "available")

                # Deleting Project A releases the slot
                self.assertEqual(self.client.delete(f"/api/projects/{pid_a}").status_code, 200)
                floor_after = self.client.get("/api/floor").json()
                slot_after = next(o for o in floor_after["objects"] if o["externalCode"] == pos)
                self.assertEqual(slot_after["status"], "available")

    def test_in_app_site_evidence_crud_verifies_placement(self):
        pos = next(item["externalCode"] for item in read_floor()["objects"]
                   if item["kind"] == "rack" and item["status"] == "available")
        with tempfile.TemporaryDirectory() as directory:
            db = str(Path(directory) / "ev.sqlite3")
            with patch.dict(os.environ, {"RACKCRAFT_PROJECT_DB": db}):
                save = self.client.put(f"/api/floor/evidence/{pos}", json={
                    "power_kw": 8.0, "cooling_kw": 8.0, "network_ports": 24,
                    "mounting_depth_m": 0.9, "available_ru": 42, "source": "DC Ops Q4 Survey",
                })
                self.assertEqual(save.status_code, 200, save.text)
                options = self.client.post("/api/floor/positions", json={
                    "racks": [dict(rack_id="Rack 1", width_m=0.6, depth_m=1.0, height_m=1.991,
                                   equipment_depth_m=0.75, required_u=42, power_kw=3, cooling_kw=3, network_ports=4)],
                    "confirmed_positions": {"Rack 1": pos},
                }).json()
                self.assertTrue(options)
                self.assertEqual(options[0]["status"], "verified")
                self.assertEqual(self.client.delete(f"/api/floor/evidence/{pos}").status_code, 200)

    def test_llm_response_cache_hit(self):
        calls = 0

        async def fake_propose(self_provider, client, payload):
            nonlocal calls
            calls += 1
            return {"racks": [[{"sku": "rc-c48", "quantity": 3}], [{"sku": "rc-c48", "quantity": 3}]]}, 180

        with tempfile.TemporaryDirectory() as directory:
            db = str(Path(directory) / "cache.sqlite3")
            provider = Provider("groq", "cache-test-model", "https://api.groq.com/openai/v1", "real-like-key")
            with patch.dict(os.environ, {"RACKCRAFT_PROJECT_DB": db}), \
                 patch.object(Provider, "propose_chassis_openai", new=fake_propose):
                req = Requirements(**self.requirements)
                first = asyncio.run(generate_designs(req, retries=1, provider=provider))
                self.assertFalse(first["cached"])
                first_calls = calls
                self.assertGreater(first_calls, 0)
                second = asyncio.run(generate_designs(req, retries=1, provider=provider))
                self.assertTrue(second["cached"])
                self.assertEqual(calls, first_calls)

    def test_storage_only_and_coupled_compute_storage_optimal_sizing(self):
        from backend.design import size

        cases = [
            ("1R storage-only 200TB", dict(rack_count=1, budget_usd=60000, rack_power_kw=7, n_plus_one=True,
                                           totals=dict(cpu=32, ram_gb=128, storage_tb=200)), 55000),
            ("1R coupled 100TB", dict(rack_count=1, budget_usd=45000, rack_power_kw=7, n_plus_one=True,
                                      totals=dict(cpu=48, ram_gb=256, storage_tb=100)), 40000),
            ("2R coupled 250TB", dict(rack_count=2, budget_usd=80000, rack_power_kw=7, n_plus_one=True,
                                      totals=dict(cpu=96, ram_gb=512, storage_tb=250)), 76000),
            ("1R no-N+1 48TB", dict(rack_count=1, budget_usd=25000, rack_power_kw=7, n_plus_one=False,
                                    totals=dict(cpu=64, ram_gb=256, storage_tb=48)), 24000),
        ]
        for label, kw, max_expected in cases:
            with self.subTest(label=label):
                req = Requirements(project=label, cabinet_sku="apc-er6202", **kw)
                name, _, report = size(req)[0]
                self.assertTrue(report.valid, f"{label} ({name}) failed: {[i.message for i in report.issues]}")
                self.assertLessEqual(report.totals.cost, max_expected)

    def test_ups_uses_selected_switch_watts_not_hardcoded_n48(self):
        from backend.design import pack_devices

        # 6x hpe-dl360-48 = 6 * 700 = 4200 W + 1x rc-n24 (170 W) = 4370 W <= 4500 W (rc-u6)
        # Old buggy code used rc-n48 (400 W) => 4600 W > 4500 W => unnecessarily chose eaton-9px-11!
        req = Requirements(
            project="UPS switch watt check",
            rack_count=1,
            cabinet_sku="apc-er6202",
            budget_usd=100000,
            rack_power_kw=7,
            ups=True,
            dual_network=False,
            totals=dict(cpu=192, ram_gb=1024, storage_tb=24),
        )
        design = pack_devices(req, [["hpe-dl360-48"] * 6])
        skus = {item.sku for item in design.racks[0].items}
        self.assertIn("rc-n24", skus)
        self.assertIn("rc-u6", skus)
        self.assertNotIn("eaton-9px-11", skus)

    def test_infeasible_budget_does_not_explode_and_reports_guidance(self):
        from backend.design import budget_guidance, size

        req = Requirements(
            project="Tight 2R storage",
            rack_count=2,
            cabinet_sku="apc-er6202",
            budget_usd=40000,
            rack_power_kw=7,
            n_plus_one=True,
            totals=dict(cpu=96, ram_gb=512, storage_tb=250),
        )
        options = size(req)
        min_cost = min(r.totals.cost for _, _, r in options)
        for name, _, report in options:
            # Must stay close to minimum feasible cost, never jumping to 2x+ budget
            self.assertLessEqual(report.totals.cost, min_cost * 1.35, f"{name} exploded to ${report.totals.cost:,}")

        guidance = budget_guidance(req, options)
        self.assertFalse(guidance["feasible"])
        self.assertEqual(guidance["min_feasible_cost"], min_cost)
        self.assertEqual(guidance["shortfall_usd"], min_cost - 40000)
        self.assertGreaterEqual(guidance["recommended_budget_usd"], min_cost)

        resp = self.client.post("/api/requirements/estimate", json=req.model_dump())
        self.assertEqual(resp.status_code, 200, resp.text)
        body = resp.json()
        self.assertFalse(body["feasible"])
        self.assertEqual(body["min_feasible_cost"], min_cost)

    def test_brief_parser_auto_estimates_missing_budget_and_keeps_explicit(self):
        from backend.design import size
        from backend.llm import parse_requirements_prompt

        no_budget = asyncio.run(parse_requirements_prompt(
            "4-rack database cluster with 512 vCPU, 2 TB RAM, 200 TB storage, dual switches",
            provider=Provider("rule-based", "rule-based"),
        ))
        req = Requirements.model_validate(no_budget["requirements"])
        self.assertGreater(req.budget_usd, 115000)
        self.assertTrue(size(req)[0][2].valid, f"Auto-budget ${req.budget_usd:,.0f} was still insufficient!")

        explicit = asyncio.run(parse_requirements_prompt(
            "2-rack cluster with 192 vCPU, 768 GB RAM, 24 TB storage under $100k",
            provider=Provider("rule-based", "rule-based"),
        ))
        self.assertEqual(explicit["requirements"]["budget_usd"], 100000)

    def test_llm_over_budget_proposal_falls_back_to_valid_deterministic(self):
        async def fake_over_budget(self_provider, client, payload):
            # Propose way too many expensive nodes so every attempt exceeds budget
            return {"racks": [[{"sku": "rc-c96", "quantity": 6}], [{"sku": "rc-c96", "quantity": 6}]]}, 210

        provider = Provider("groq", "test-model", "https://api.groq.com/openai/v1", "test-key")
        with patch.object(Provider, "propose_chassis_openai", new=fake_over_budget):
            req = Requirements(**self.requirements, budget_usd=115000)
            result = asyncio.run(generate_designs(req, retries=1, provider=provider))
        self.assertTrue(result["warning"])
        self.assertIn("budget or constraint", result["warning"].lower())
        for opt in result["options"]:
            self.assertEqual(opt["source"], "rule-based fallback")
            self.assertTrue(opt["valid"])
            self.assertTrue(opt["repair_trace"])

    def test_ai_options_reconciled_so_lowest_cost_is_actually_cheapest(self):
        # Reproduce the exact screenshot bug: LLM returns expensive strictly-dominated mix for "Lowest cost"
        # (2x rc-c48 costs $1,000 & 140W more than 1x rc-c96 for identical vCPU/RAM/storage & same N+1 max host!).
        async def fake_misordered(self_provider, client, payload):
            strat = payload.get("strategy")
            if strat == "Lowest cost":
                return {"racks": [[{"sku": "rc-c48", "quantity": 2}, {"sku": "rc-c96", "quantity": 1}, {"sku": "rc-c32", "quantity": 1}],
                                  [{"sku": "rc-c48", "quantity": 2}, {"sku": "rc-c96", "quantity": 1}, {"sku": "rc-c32", "quantity": 1}]]}, 180
            if strat == "Balanced":
                return {"racks": [[{"sku": "rc-c64", "quantity": 2}],
                                  [{"sku": "rc-c64", "quantity": 2}]]}, 180
            return {"racks": [[{"sku": "rc-c96", "quantity": 2}, {"sku": "rc-c32", "quantity": 1}],
                              [{"sku": "rc-c96", "quantity": 2}, {"sku": "rc-c32", "quantity": 1}]]}, 180

        provider = Provider("groq", "test-order-model", "https://api.groq.com/openai/v1", "test-key")
        with patch.object(Provider, "propose_chassis_openai", new=fake_misordered):
            req = Requirements(**self.requirements, budget_usd=115000)
            result = asyncio.run(generate_designs(req, retries=1, provider=provider))

        low, bal, head = result["options"]
        self.assertEqual([o["name"] for o in result["options"]], ["Lowest cost", "Balanced", "Most headroom"])
        self.assertLessEqual(low["report"].totals.cost, bal["report"].totals.cost)
        self.assertLessEqual(low["report"].totals.cost, head["report"].totals.cost)
        self.assertLessEqual(bal["report"].totals.cost, head["report"].totals.cost)
        self.assertGreaterEqual(head["report"].surviving.cpu, low["report"].surviving.cpu)
        # Strictly dominated 2x rc-c48 mix ($96,300 / 6.34 kW) must be pruned!
        for opt in result["options"]:
            skus = [item.sku for r in opt["design"].racks for item in r.items]
            self.assertNotIn("rc-c48", skus)

    def test_requirement_advisories_flag_lopsided_and_unrealistic_inputs(self):
        from backend.design import analyze_advisories, size

        # 1. Low RAM/vCPU + tight storage
        low_ram = Requirements(
            project="Lopsided RAM",
            rack_count=2,
            budget_usd=75000,
            rack_power_kw=9,
            totals={"cpu": 120, "ram_gb": 128, "storage_tb": 2},
        )
        ids = {a["id"] for a in analyze_advisories(low_ram)}
        self.assertIn("low_ram_ratio", ids)
        self.assertIn("low_storage", ids)

        # 2. Extreme high RAM/vCPU
        high_ram = Requirements(
            project="Extreme RAM",
            rack_count=2,
            budget_usd=120000,
            rack_power_kw=9,
            totals={"cpu": 16, "ram_gb": 2048, "storage_tb": 24},
        )
        self.assertIn("high_ram_ratio", {a["id"] for a in analyze_advisories(high_ram)})

        # 3. Hardware-bundled RAM headroom note (user's exact 120c / 768 GB / 24 TB case)
        user_case = Requirements(
            project="Branch virtualization",
            rack_count=2,
            budget_usd=75000,
            rack_power_kw=9,
            totals={"cpu": 120, "ram_gb": 768, "storage_tb": 24},
        )
        opts = size(user_case)
        user_ids = {a["id"] for a in analyze_advisories(user_case, opts)}
        self.assertIn("bundled_ram_headroom", user_ids)

        # 4. Oversized rack count
        too_many_racks = Requirements(
            project="Small load many racks",
            rack_count=4,
            budget_usd=120000,
            rack_power_kw=9,
            totals={"cpu": 64, "ram_gb": 256, "storage_tb": 16},
        )
        self.assertIn("over_allocated_racks", {a["id"] for a in analyze_advisories(too_many_racks)})

        # 5. /api/requirements/estimate includes advisories
        resp = self.client.post("/api/requirements/estimate", json=user_case.model_dump())
        self.assertEqual(resp.status_code, 200, resp.text)
        self.assertIn("bundled_ram_headroom", {a["id"] for a in resp.json().get("advisories", [])})

    def test_balanced_and_headroom_avoid_extreme_overprovisioning(self):
        from backend.design import size

        req = Requirements(
            project="Branch virtualization",
            rack_count=2,
            cabinet_sku="apc-er6202",
            budget_usd=75000,
            rack_power_kw=9,
            n_plus_one=True,
            totals={"cpu": 120, "ram_gb": 768, "storage_tb": 24},
        )
        low, bal, head = size(req)
        self.assertTrue(low[2].valid and bal[2].valid and head[2].valid)
        # Balanced must not jump to 2.5x+ RAM (old buggy code jumped to 2,048 GB / 2.67x!)
        self.assertLess(bal[2].totals.ram_gb, 768 * 2.2)
        self.assertLessEqual(low[2].totals.cost, bal[2].totals.cost)
        self.assertLessEqual(bal[2].totals.cost, head[2].totals.cost)

    def test_qa_edge_fixes_6u_overflow_monotonic_and_infeasible_reconcile(self):
        from backend.design import analyze_advisories, size

        # 1. Impossible 6U rack emits power_or_space_overflow suggesting 42U
        tiny_u = Requirements(
            project="6U impossible",
            rack_count=1,
            rack_units=6,
            budget_usd=200000,
            rack_power_kw=12,
            totals={"cpu": 600, "ram_gb": 4096, "storage_tb": 200},
        )
        advs = analyze_advisories(tiny_u, size(tiny_u))
        self.assertIn("power_or_space_overflow", {a["id"] for a in advs})
        overflow = next(a for a in advs if a["id"] == "power_or_space_overflow")
        self.assertEqual(overflow["patch"], {"rack_units": 42})

        # 2. Rule-based size() guarantees Lowest <= Balanced <= Most headroom on Cases 23 & 28
        for kw in (
            dict(project="Over-racked 5R", rack_count=5, budget_usd=120000, rack_power_kw=9,
                 totals={"cpu": 48, "ram_gb": 256, "storage_tb": 16}),
            dict(project="Archive 1000TB", rack_count=2, budget_usd=180000, rack_power_kw=9,
                 totals={"cpu": 16, "ram_gb": 128, "storage_tb": 1000}),
        ):
            costs = [r.totals.cost for _, _, r in size(Requirements(**kw))]
            self.assertTrue(costs[0] <= costs[1] <= costs[2], f"Non-monotonic costs for {kw['project']}: {costs}")

        # 3. Infeasible budget reconciliation never picks an under-capacity AI draft ahead of a budget-only plan
        async def fake_under_capacity(self_provider, client, payload):
            return {"racks": [[{"sku": "rc-c32", "quantity": 1}]]}, 120

        provider = Provider("groq", "test-infeasible-model", "https://api.groq.com/openai/v1", "test-key")
        with patch.object(Provider, "propose_chassis_openai", new=fake_under_capacity):
            req = Requirements(
                project="Infeasible 1R",
                rack_count=1,
                cabinet_sku="apc-er6202",
                budget_usd=28000,
                rack_power_kw=7,
                n_plus_one=True,
                totals={"cpu": 64, "ram_gb": 256, "storage_tb": 40},
            )
            res = asyncio.run(generate_designs(req, retries=0, provider=provider))
        lowest_issues = {i.code for i in res["options"][0]["report"].issues}
        self.assertEqual(lowest_issues, {"budget"})
