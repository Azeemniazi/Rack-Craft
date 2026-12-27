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

        with patch.object(Provider, "propose_chassis", new=fake_propose_chassis):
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
