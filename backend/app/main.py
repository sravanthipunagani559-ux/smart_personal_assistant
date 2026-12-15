from datetime import datetime, timedelta
from typing import Any
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import inspect, select, text
from sqlalchemy.orm import Session
from . import models
from .assistant import understand
from .config import settings
from .database import Base, engine, get_db
from .schemas import AssistantRequest, EventInput, ProposalEdit, ProposalInput, ReminderInput, TaskInput

Base.metadata.create_all(bind=engine)
# Add the completion timestamp to databases created by an earlier app version without touching task rows.
if "completed_at" not in {column["name"] for column in inspect(engine).get_columns("tasks")}:
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE tasks ADD COLUMN completed_at DATETIME NULL"))
app = FastAPI(title="Smart Personal Assistant API", version="1.0.0")
app.add_middleware(CORSMiddleware, allow_origins=[settings.frontend_origin], allow_methods=["*"], allow_headers=["*"])

# Proposals are deliberately held outside the database. Unapproved intent is never persisted.
proposals: dict[str, dict[str, Any]] = {}


def task_dict(t):
    return {"id": t.id, "title": t.title, "description": t.description, "priority": t.priority, "due_at": api_datetime(t.due_at), "status": t.status, "completed_at": api_datetime(t.completed_at), "category": t.category.name if t.category else None, "created_at": api_datetime(t.created_at)}


def api_datetime(value):
    """Serialize MySQL's local-wall-time DATETIMEs with their server-local offset.

    The database schema intentionally uses naive DATETIME columns. Inputs are
    normalized to server-local time, so adding the local offset here lets a
    browser in another timezone display the same instant correctly.
    """
    if value is None:
        return None
    return (value.astimezone() if value.tzinfo is None else value).isoformat()


def event_dict(e):
    return {"id": e.id, "title": e.title, "description": e.description, "starts_at": api_datetime(e.starts_at), "ends_at": api_datetime(e.ends_at), "category": e.category}


def reminder_dict(r):
    return {"id": r.id, "title": r.title, "remind_at": api_datetime(r.remind_at), "task_id": r.task_id, "event_id": r.event_id}


def validate_data(entity, data):
    try:
        cls = {"task": TaskInput, "event": EventInput, "reminder": ReminderInput}[entity]
        return cls.model_validate(data).model_dump()
    except Exception as exc:
        raise HTTPException(422, detail=str(exc)) from exc


@app.get("/api/health")
def health(db: Session = Depends(get_db)):
    db.execute(select(1))
    return {"status": "ok", "database": "connected"}


@app.get("/api/dashboard")
def dashboard(db: Session = Depends(get_db)):
    now = datetime.now()
    tasks = db.scalars(select(models.Task).order_by(models.Task.due_at.asc())).all()
    events = db.scalars(select(models.CalendarEvent).where(models.CalendarEvent.ends_at >= now).order_by(models.CalendarEvent.starts_at).limit(8)).all()
    today = now.date()
    todays = [t for t in tasks if t.due_at and t.due_at.date() == today and t.status == "pending"]
    completed = sum(t.status == "completed" for t in tasks)
    return {"total_tasks": len(tasks), "completed_tasks": completed, "pending_tasks": len(tasks)-completed, "overdue_tasks": sum(t.status == "pending" and t.due_at and t.due_at < now for t in tasks), "weekly_progress": round(completed / len(tasks) * 100) if tasks else 0, "focus": [task_dict(t) for t in todays[:5]], "priority_tasks": [task_dict(t) for t in tasks if t.priority == "high" and t.status == "pending"][:5], "upcoming_events": [event_dict(e) for e in events]}


@app.get("/api/tasks")
def list_tasks(status: str | None = None, priority: str | None = None, date: str | None = None, db: Session = Depends(get_db)):
    query = select(models.Task).order_by(models.Task.due_at.asc())
    if status in ("pending", "completed"): query = query.where(models.Task.status == status)
    if priority in ("high", "medium", "low"): query = query.where(models.Task.priority == priority)
    result = db.scalars(query).all()
    if date:
        try: day = datetime.fromisoformat(date).date()
        except ValueError: raise HTTPException(422, "date must be YYYY-MM-DD")
        result = [t for t in result if t.due_at and t.due_at.date() == day]
    return [task_dict(t) for t in result]


@app.get("/api/events")
def list_events(start: datetime | None = None, end: datetime | None = None, db: Session = Depends(get_db)):
    query = select(models.CalendarEvent).order_by(models.CalendarEvent.starts_at)
    if start: query = query.where(models.CalendarEvent.ends_at >= start)
    if end: query = query.where(models.CalendarEvent.starts_at <= end)
    return [event_dict(e) for e in db.scalars(query).all()]


@app.get("/api/reminders")
def list_reminders(db: Session = Depends(get_db)):
    return [reminder_dict(r) for r in db.scalars(select(models.Reminder).order_by(models.Reminder.remind_at)).all()]


@app.get("/api/productivity")
def productivity(db: Session = Depends(get_db)):
    now = datetime.now(); start = now - timedelta(days=6)
    tasks = db.scalars(select(models.Task).where(models.Task.created_at >= start)).all()
    completed = db.scalars(select(models.Task).where(models.Task.completed_at >= start)).all()
    return {"days": [{"date": (start + timedelta(days=i)).date().isoformat(), "completed": sum(t.completed_at and t.completed_at.date() == (start + timedelta(days=i)).date() for t in completed)} for i in range(7)], "completed": len(completed), "total": len(tasks)}


def new_proposal(action, entity, entity_id, data):
    import uuid
    key = str(uuid.uuid4())
    proposals[key] = {"id": key, "action": action, "entity": entity, "entity_id": entity_id, "data": data}
    return proposals[key]


def include_event_conflicts(proposal, db):
    if proposal["entity"] != "event" or proposal["action"] == "delete":
        return proposal
    data = proposal["data"]
    start, end = data["starts_at"], data["ends_at"]
    query = select(models.CalendarEvent).where(models.CalendarEvent.starts_at < end, models.CalendarEvent.ends_at > start)
    if proposal["action"] == "update":
        query = query.where(models.CalendarEvent.id != proposal["entity_id"])
    proposal["conflicts"] = [{"id": e.id, "title": e.title, "starts_at": e.starts_at, "ends_at": e.ends_at} for e in db.scalars(query.order_by(models.CalendarEvent.starts_at)).all()]
    return proposal


@app.post("/api/proposals")
def create_proposal(body: ProposalInput, db: Session = Depends(get_db)):
    if body.action == "create":
        data = validate_data(body.entity, body.data)
    else:
        if body.entity_id is None: raise HTTPException(422, "entity_id is required")
        cls = {"task": models.Task, "event": models.CalendarEvent, "reminder": models.Reminder}[body.entity]
        existing = db.get(cls, body.entity_id)
        if existing is None: raise HTTPException(404, "Record not found")
        if body.action == "update":
            old = task_dict(existing) if body.entity == "task" else event_dict(existing) if body.entity == "event" else reminder_dict(existing)
            data = validate_data(body.entity, {**{k:v for k,v in old.items() if k not in ("id", "created_at", "category")}, **body.data, **({"category": body.data.get("category", old.get("category"))} if body.entity == "task" else {})})
        else:
            data = task_dict(existing) if body.entity == "task" else event_dict(existing) if body.entity == "event" else reminder_dict(existing)
    return include_event_conflicts(new_proposal(body.action, body.entity, body.entity_id, data), db)


@app.patch("/api/proposals/{proposal_id}")
def edit_proposal(proposal_id: str, body: ProposalEdit, db: Session = Depends(get_db)):
    p = proposals.get(proposal_id)
    if not p: raise HTTPException(404, "Proposal expired or not found")
    if p["action"] == "delete": raise HTTPException(422, "Delete proposals cannot be edited")
    p["data"] = validate_data(p["entity"], body.data)
    p.pop("conflicts", None)
    return include_event_conflicts(p, db)


@app.delete("/api/proposals/{proposal_id}")
def reject_proposal(proposal_id: str):
    if proposals.pop(proposal_id, None) is None: raise HTTPException(404, "Proposal expired or not found")
    return {"status": "rejected"}


@app.post("/api/proposals/{proposal_id}/approve")
def approve_proposal(proposal_id: str, db: Session = Depends(get_db)):
    p = proposals.get(proposal_id)
    if not p: raise HTTPException(404, "Proposal expired or already handled")
    cls = {"task": models.Task, "event": models.CalendarEvent, "reminder": models.Reminder}[p["entity"]]
    try:
        if p["action"] == "delete":
            record = db.get(cls, p["entity_id"])
            if record is None: raise HTTPException(404, "Record not found")
            db.delete(record); result = {"deleted": True}
        else:
            data = validate_data(p["entity"], p["data"])
            if p["entity"] == "task":
                category_name = data.pop("category", None)
                category_id = None
                if category_name:
                    cat = db.scalar(select(models.Category).where(models.Category.name == category_name))
                    if cat is None: cat = models.Category(name=category_name); db.add(cat); db.flush()
                    category_id = cat.id
                data["category_id"] = category_id
            if p["action"] == "create":
                if p["entity"] == "task" and data.get("status") == "completed": data["completed_at"] = datetime.now()
                record = cls(**data); db.add(record)
            else:
                record = db.get(cls, p["entity_id"])
                if record is None: raise HTTPException(404, "Record not found")
                was_completed = record.status == "completed" if p["entity"] == "task" else False
                for key, value in data.items(): setattr(record, key, value)
                if p["entity"] == "task":
                    if data.get("status") == "completed" and not was_completed: record.completed_at = datetime.now()
                    elif data.get("status") == "pending": record.completed_at = None
            db.flush()
            result = task_dict(record) if p["entity"] == "task" else event_dict(record) if p["entity"] == "event" else reminder_dict(record)
        db.commit(); proposals.pop(proposal_id, None)
        return {"status": "approved", "result": result}
    except Exception:
        db.rollback(); raise


@app.post("/api/assistant")
async def assistant(body: AssistantRequest, db: Session = Depends(get_db)):
    tasks_context = [task_dict(t) for t in db.scalars(select(models.Task).order_by(models.Task.due_at).limit(100)).all()]
    events_context = [event_dict(e) for e in db.scalars(select(models.CalendarEvent).order_by(models.CalendarEvent.starts_at).limit(100)).all()]
    reminders_context = [reminder_dict(r) for r in db.scalars(select(models.Reminder).order_by(models.Reminder.remind_at).limit(100)).all()]
    parsed, mode = await understand(body.message, datetime.now(), tasks_context, events_context, body.history, reminders_context)
    p = parsed.get("proposal")
    if p:
        try: proposal = create_proposal(ProposalInput(**p), db)
        except HTTPException as exc: return {"reply": f"I need a little more detail: {exc.detail}", "proposal": None, "mode": mode}
    else: proposal = None
    low = body.message.lower()
    if not proposal and any(w in low for w in ("show", "list", "pending", "upcoming", "overdue", "focus", "today", "what should")):
        if "event" in low or "meeting" in low:
            reply_data = [event_dict(e) for e in db.scalars(select(models.CalendarEvent).where(models.CalendarEvent.ends_at >= datetime.now()).order_by(models.CalendarEvent.starts_at).limit(10)).all()]
        else:
            q = select(models.Task).order_by(models.Task.due_at)
            if any(word in low for word in ("pending", "overdue", "focus", "today")):
                q = q.where(models.Task.status == "pending")
            elif "completed" in low:
                q = q.where(models.Task.status == "completed")
            if "overdue" in low:
                q = q.where(models.Task.due_at < datetime.now())
            reply_data = [task_dict(t) for t in db.scalars(q.limit(20)).all()]
            if "focus" in low or "today" in low:
                today = datetime.now().date()
                reply_data = [t for t in reply_data if (t["due_at"] and t["due_at"][:10] == today.isoformat()) or t["priority"] == "high"]
        parsed["items"] = reply_data
    return {"reply": parsed.get("reply", "Here is what I understood."), "proposal": proposal, "items": parsed.get("items"), "mode": mode}
