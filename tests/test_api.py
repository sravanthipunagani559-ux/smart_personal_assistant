"""API workflow checks use SQLite in a temporary file; production is configured for MySQL."""
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
tmp.close()
os.environ["DATABASE_URL"] = f"sqlite:///{tmp.name}"
os.environ["OPENAI_API_KEY"] = ""
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from fastapi.testclient import TestClient
from app.main import app, proposals
from app import assistant
from app.database import Base, engine


class ApprovalWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def setUp(self):
        Base.metadata.drop_all(engine)
        Base.metadata.create_all(engine)
        proposals.clear()
        assistant.pending_event = None

    def test_health_and_read_routes(self):
        self.assertEqual(self.client.get("/api/health").status_code, 200)
        for endpoint in ("/api/dashboard", "/api/tasks", "/api/events", "/api/reminders", "/api/productivity"):
            self.assertEqual(self.client.get(endpoint).status_code, 200)

    def test_unapproved_and_rejected_task_do_not_persist(self):
        response = self.client.post("/api/proposals", json={"action":"create","entity":"task","data":{"title":"Unapproved","priority":"high"}})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get("/api/tasks").json(), [])
        self.assertEqual(self.client.delete(f"/api/proposals/{response.json()['id']}").json()["status"], "rejected")
        self.assertEqual(self.client.get("/api/tasks").json(), [])

    def test_approved_task_update_delete(self):
        p = self.client.post("/api/proposals", json={"action":"create","entity":"task","data":{"title":"Approved task","priority":"high"}}).json()
        task = self.client.post(f"/api/proposals/{p['id']}/approve").json()["result"]
        self.assertEqual(task["title"], "Approved task")
        update = self.client.post("/api/proposals", json={"action":"update","entity":"task","entity_id":task["id"],"data":{"status":"completed"}}).json()
        self.assertEqual(self.client.get("/api/tasks").json()[0]["status"], "pending")
        self.client.post(f"/api/proposals/{update['id']}/approve")
        self.assertEqual(self.client.get("/api/tasks").json()[0]["status"], "completed")
        delete = self.client.post("/api/proposals", json={"action":"delete","entity":"task","entity_id":task["id"]}).json()
        self.assertEqual(len(self.client.get("/api/tasks").json()), 1)
        self.client.post(f"/api/proposals/{delete['id']}/approve")
        self.assertEqual(self.client.get("/api/tasks").json(), [])

    def test_calendar_task_due_date_and_approved_status_are_available_from_tasks_api(self):
        due = datetime.now() + timedelta(days=2)
        payload = {"title": "Calendar sync test", "description": "Due date and status feed", "due_at": due.isoformat(), "status": "pending"}
        proposal = self.client.post("/api/proposals", json={"action": "create", "entity": "task", "data": payload}).json()
        self.assertEqual(self.client.get(f"/api/tasks?date={due.date().isoformat()}").json(), [])
        task = self.client.post(f"/api/proposals/{proposal['id']}/approve").json()["result"]
        rows = self.client.get(f"/api/tasks?date={due.date().isoformat()}").json()
        self.assertEqual([row["id"] for row in rows], [task["id"]])
        self.assertEqual(rows[0]["status"], "pending")
        self.assertEqual(rows[0]["description"], payload["description"])
        self.assertIsNotNone(datetime.fromisoformat(rows[0]["due_at"]).tzinfo)

        update = self.client.post("/api/proposals", json={"action": "update", "entity": "task", "entity_id": task["id"], "data": {"status": "completed"}}).json()
        self.assertEqual(self.client.get(f"/api/tasks?date={due.date().isoformat()}").json()[0]["status"], "pending")
        self.client.post(f"/api/proposals/{update['id']}/approve")
        completed = self.client.get(f"/api/tasks?date={due.date().isoformat()}").json()[0]
        self.assertEqual(completed["status"], "completed")
        self.assertIsNotNone(completed["completed_at"])

    def test_assistant_prepares_existing_task_change_for_review(self):
        proposal = self.client.post("/api/proposals", json={"action":"create","entity":"task","data":{"title":"Project work","priority":"medium"}}).json()
        task = self.client.post(f"/api/proposals/{proposal['id']}/approve").json()["result"]
        response = self.client.post("/api/assistant", json={"message":"Mark my project work as completed"}).json()
        self.assertEqual(response["proposal"]["action"], "update")
        self.assertEqual(response["proposal"]["entity_id"], task["id"])
        self.assertEqual(self.client.get("/api/tasks").json()[0]["status"], "pending")
        self.client.post(f"/api/proposals/{response['proposal']['id']}/approve")
        self.assertEqual(self.client.get("/api/tasks").json()[0]["status"], "completed")

    def test_assistant_focus_request_is_read_only(self):
        due = datetime.now().replace(hour=23, minute=0, second=0, microsecond=0)
        create = self.client.post("/api/proposals", json={"action":"create","entity":"task","data":{"title":"Finish report","due_at":due.isoformat()}}).json()
        self.client.post(f"/api/proposals/{create['id']}/approve")
        response = self.client.post("/api/assistant", json={"message":"What should I focus on today?"}).json()
        self.assertIsNone(response["proposal"])
        self.assertEqual([item["title"] for item in response["items"]], ["Finish report"])

    def test_event_reminder_edits_and_task_date_filters(self):
        due = datetime.now() - timedelta(days=2)
        task_proposal = self.client.post("/api/proposals", json={"action":"create","entity":"task","data":{"title":"Past deadline","due_at":due.isoformat()}}).json()
        self.client.post(f"/api/proposals/{task_proposal['id']}/approve")
        self.assertEqual(len(self.client.get(f"/api/tasks?date={due.date().isoformat()}&status=pending").json()), 1)
        self.assertEqual(self.client.get("/api/dashboard").json()["overdue_tasks"], 1)

        starts = datetime.now() + timedelta(days=3)
        event_proposal = self.client.post("/api/proposals", json={"action":"create","entity":"event","data":{"title":"Planning","starts_at":starts.isoformat(),"ends_at":(starts+timedelta(hours=1)).isoformat()}}).json()
        event = self.client.post(f"/api/proposals/{event_proposal['id']}/approve").json()["result"]
        move_to = starts + timedelta(days=1)
        edit = self.client.post("/api/proposals", json={"action":"update","entity":"event","entity_id":event["id"],"data":{"starts_at":move_to.isoformat(),"ends_at":(move_to+timedelta(hours=1)).isoformat()}}).json()
        self.assertEqual(self.client.get("/api/events").json()[0]["starts_at"].split("T")[0], starts.date().isoformat())
        self.client.post(f"/api/proposals/{edit['id']}/approve")
        self.assertEqual(self.client.get("/api/events").json()[0]["starts_at"].split("T")[0], move_to.date().isoformat())

        reminder_proposal = self.client.post("/api/proposals", json={"action":"create","entity":"reminder","data":{"title":"Old reminder","remind_at":starts.isoformat()}}).json()
        reminder = self.client.post(f"/api/proposals/{reminder_proposal['id']}/approve").json()["result"]
        edit = self.client.post("/api/proposals", json={"action":"update","entity":"reminder","entity_id":reminder["id"],"data":{"title":"Updated reminder"}}).json()
        self.client.post(f"/api/proposals/{edit['id']}/approve")
        self.assertEqual(self.client.get("/api/reminders").json()[0]["title"], "Updated reminder")

    def test_event_overlap_is_reported_before_approval(self):
        start = datetime.now() + timedelta(days=2)
        first = self.client.post("/api/proposals", json={"action":"create","entity":"event","data":{"title":"Existing event","starts_at":start.isoformat(),"ends_at":(start+timedelta(hours=1)).isoformat()}}).json()
        self.client.post(f"/api/proposals/{first['id']}/approve")
        overlap = self.client.post("/api/proposals", json={"action":"create","entity":"event","data":{"title":"Proposed event","starts_at":(start+timedelta(minutes=20)).isoformat(),"ends_at":(start+timedelta(hours=2)).isoformat()}}).json()
        self.assertEqual(overlap["conflicts"][0]["title"], "Existing event")
        self.assertEqual(len(self.client.get("/api/events").json()), 1)

    def test_approved_calendar_event_is_listed_with_details_and_timezone(self):
        starts = datetime.now() + timedelta(days=4)
        body = {"title": "Calendar marker check", "description": "Visible on its date", "starts_at": starts.isoformat(), "ends_at": (starts + timedelta(minutes=45)).isoformat()}
        proposal = self.client.post("/api/proposals", json={"action": "create", "entity": "event", "data": body}).json()
        self.assertEqual(self.client.get("/api/events").json(), [])
        approved = self.client.post(f"/api/proposals/{proposal['id']}/approve").json()["result"]
        rows = self.client.get("/api/events").json()
        event = next(row for row in rows if row["id"] == approved["id"])
        self.assertEqual(event["title"], body["title"])
        self.assertEqual(event["description"], body["description"])
        self.assertIsNotNone(datetime.fromisoformat(event["starts_at"]).tzinfo)

    def test_assistant_prepares_reminder_without_writing_early(self):
        response = self.client.post("/api/assistant", json={"message":"Remind me to call Mom tomorrow at 9 AM"}).json()
        self.assertEqual(response["proposal"]["entity"], "reminder")
        self.assertEqual(self.client.get("/api/reminders").json(), [])
        self.client.post(f"/api/proposals/{response['proposal']['id']}/approve")
        self.assertEqual(self.client.get("/api/reminders").json()[0]["title"], "call Mom")

    def test_event_reminder_and_missing_duration(self):
        assistant.pending_event = None
        start = datetime.now() + timedelta(days=1)
        event = {"title":"Review","starts_at":start.isoformat(),"ends_at":(start+timedelta(hours=1)).isoformat()}
        p = self.client.post("/api/proposals", json={"action":"create","entity":"event","data":event}).json()
        self.assertEqual(self.client.get("/api/events").json(), [])
        self.client.post(f"/api/proposals/{p['id']}/approve")
        self.assertEqual(len(self.client.get("/api/events").json()), 1)
        reminder = {"title":"Review reminder","remind_at":start.isoformat()}
        p = self.client.post("/api/proposals", json={"action":"create","entity":"reminder","data":reminder}).json()
        self.client.post(f"/api/proposals/{p['id']}/approve")
        self.assertEqual(len(self.client.get("/api/reminders").json()), 1)
        response = self.client.post("/api/assistant", json={"message":"Schedule a project meeting tomorrow at 10 AM"})
        self.assertIsNone(response.json()["proposal"])
        self.assertIn("How long", response.json()["reply"])
        followup = self.client.post("/api/assistant", json={"message":"1 hour"}).json()
        self.assertEqual(followup["proposal"]["data"]["title"], "Project Meeting")
        self.assertIsNotNone(followup["proposal"]["data"]["ends_at"])
        # Preparing the event does not persist it until its proposal is approved.
        self.assertEqual(len(self.client.get("/api/events").json()), 1)
        self.client.delete(f"/api/proposals/{followup['proposal']['id']}")
        self.assertEqual(len(self.client.get("/api/events").json()), 1)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        try:
            os.unlink(tmp.name)
        except OSError:
            pass


if __name__ == "__main__":
    unittest.main()
