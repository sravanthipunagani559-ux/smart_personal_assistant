import json
import re
from datetime import datetime, time, timedelta

import httpx

from .config import settings

SYSTEM = """You are a personal task assistant. Return JSON only with keys reply and proposal. proposal is null for read-only, ambiguous, or incomplete requests; otherwise use {action:create|update|delete, entity:task|event|reminder, entity_id:<integer or null>, data:{...}}. Use existing record IDs from context for updates/deletes. Never invent a date, time, duration, or priority. Ask when essential information is missing. Events require both start and end time; if duration is missing, ask for it and return no proposal. Use ISO-8601 datetimes. Task fields: title,description,priority,due_at,status,category. Event fields: title,description,starts_at,ends_at,category. Reminder fields: title,remind_at,task_id,event_id. A request to modify saved records must return a proposal and explain what will change. Read-only requests return null proposal."""

pending_event: dict | None = None


def _date_from_text(text: str, now: datetime):
    low = text.lower()
    if "tomorrow" in low:
        return now.date() + timedelta(days=1)
    if "today" in low:
        return now.date()
    for index, day in enumerate(("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")):
        if re.search(rf"\b{day}\b", low):
            return now.date() + timedelta(days=(index - now.weekday()) % 7 or 7)
    match = re.search(r"\b(20\d{2}-\d{2}-\d{2})\b", low)
    return datetime.fromisoformat(match.group(1)).date() if match else None


def _time_from_text(text: str):
    match = re.search(r"\b(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b", text.lower())
    if not match:
        return None
    hour, minute, meridiem = int(match.group(1)), int(match.group(2) or 0), match.group(3)
    if hour < 1 or hour > 12 or minute > 59:
        return None
    hour = hour % 12 + (12 if meridiem == "pm" else 0)
    return time(hour, minute)


def _find_task(message: str, tasks: list[dict]):
    words = set(re.findall(r"[a-z0-9]+", message.lower()))
    ranked = []
    for task in tasks:
        title_words = set(re.findall(r"[a-z0-9]+", task["title"].lower()))
        score = len(words & title_words) / max(1, len(title_words))
        if score >= 0.5:
            ranked.append((score, task))
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    if not ranked or (len(ranked) > 1 and ranked[0][0] == ranked[1][0]):
        return None
    return ranked[0][1]


async def understand(message: str, now: datetime, tasks=None, events=None, history=None, reminders=None):
    global pending_event
    tasks, events = tasks or [], events or []
    context = json.dumps({"tasks": tasks, "events": events, "reminders": reminders or []}, default=str)
    if settings.openai_api_key:
        try:
            async with httpx.AsyncClient(timeout=20) as client:
                conversation = [{"role": "system", "content": f"{SYSTEM} Current local date/time: {now.isoformat()}. Saved records: {context}"}]
                for turn in (history or [])[-12:]:
                    if turn.get("role") in ("user", "assistant") and isinstance(turn.get("text"), str):
                        conversation.append({"role": turn["role"], "content": turn["text"][:2000]})
                conversation.append({"role": "user", "content": message})
                response = await client.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {settings.openai_api_key}"},
                    json={"model": settings.openai_model, "response_format": {"type": "json_object"}, "messages": conversation},
                )
                response.raise_for_status()
                return json.loads(response.json()["choices"][0]["message"]["content"]), "ai"
        except (httpx.HTTPError, KeyError, ValueError):
            pass
    return fallback(message, now, tasks), "fallback"


def fallback(message: str, now: datetime, tasks=None):
    global pending_event
    text, low, tasks = message.strip(), message.strip().lower(), tasks or []

    if pending_event:
        duration = re.search(r"\b(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?)\b", low)
        if duration:
            amount = float(duration.group(1))
            minutes = amount * (60 if duration.group(2).startswith(("hour", "hr")) else 1)
            start = datetime.fromisoformat(pending_event["starts_at"])
            event = {**pending_event, "ends_at": (start + timedelta(minutes=minutes)).isoformat()}
            pending_event = None
            return {"reply": f"I prepared {event['title']} for {start:%b %d at %I:%M %p}, lasting {duration.group(0)}. Review it before saving.", "proposal": {"action": "create", "entity": "event", "entity_id": None, "data": event}}
        if low in ("cancel", "never mind", "nevermind"):
            pending_event = None
            return {"reply": "I discarded the event details. Nothing was saved.", "proposal": None}
        return {"reply": "How long should the event last? For example, 30 minutes or 1 hour. Nothing has been saved.", "proposal": None}

    if "priority" in low and not low.startswith(("add ", "create ")):
        task = _find_task(text, tasks)
        if not task:
            return {"reply": "Which saved task should I reprioritize? Include its title.", "proposal": None}
        priority = next((value for value in ("high", "medium", "low") if re.search(rf"\b{value}\b", low)), None)
        if not priority:
            return {"reply": "Should this task be high, medium, or low priority?", "proposal": None}
        return {"reply": f"I prepared changing {task['title']} to {priority} priority. Review it before saving.", "proposal": {"action": "update", "entity": "task", "entity_id": task["id"], "data": {**task, "priority": priority}}}

    is_complete = "mark" in low or "finish" in low or "done" in low or ("complete " in low and not low.startswith(("show ", "list ", "what should")))
    if is_complete:
        task = _find_task(text, tasks)
        if not task:
            return {"reply": "Which saved task should I mark complete? Include its title so I can prepare the right change.", "proposal": None}
        return {"reply": f"I prepared marking {task['title']} complete. Review the change before I save it.", "proposal": {"action": "update", "entity": "task", "entity_id": task["id"], "data": {**task, "status": "completed"}}}

    if "delete" in low or "remove" in low:
        task = _find_task(text, tasks)
        if not task:
            return {"reply": "Which saved task should I remove? Include its title so I can prepare the right change.", "proposal": None}
        return {"reply": f"I prepared deleting {task['title']}. Review the target before I remove it.", "proposal": {"action": "delete", "entity": "task", "entity_id": task["id"], "data": {}}}

    if any(word in low for word in ("move", "reschedule", "postpone")):
        task = _find_task(text, tasks)
        if not task:
            return {"reply": "Which saved task should I reschedule? Include its title.", "proposal": None}
        target = _date_from_text(text, now)
        if not target:
            return {"reply": "What date should I move this task to?", "proposal": None}
        due = datetime.combine(target, task["due_at"].time()) if task.get("due_at") else datetime.combine(target, time.min)
        return {"reply": f"I prepared moving {task['title']} to {target.isoformat()}. Review the date before saving.", "proposal": {"action": "update", "entity": "task", "entity_id": task["id"], "data": {**task, "due_at": due.isoformat()}}}

    if "schedule" in low or "meeting" in low or "event" in low:
        day, start_time = _date_from_text(text, now), _time_from_text(text)
        if not day or not start_time:
            return {"reply": "What date and start time should I use for the event? I won’t guess them.", "proposal": None}
        title = re.sub(r"^\s*(schedule|create|add)\s+(an?\s+)?", "", text, flags=re.I)
        title = re.sub(r"\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b.*$", "", title, flags=re.I).strip(" ,.-") or "Event"
        title = re.sub(r"^(the\s+)?(event|meeting)\s+", "", title, flags=re.I).strip() or "Event"
        start = datetime.combine(day, start_time)
        duration = re.search(r"\b(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?)\b", low)
        if duration:
            amount = float(duration.group(1))
            minutes = amount * (60 if duration.group(2).startswith(("hour", "hr")) else 1)
            event = {"title": title.title(), "description": None, "starts_at": start.isoformat(), "ends_at": (start + timedelta(minutes=minutes)).isoformat(), "category": "General"}
            return {"reply": f"I prepared {event['title']} at {start:%b %d, %I:%M %p} for {duration.group(0)}. Review it before saving.", "proposal": {"action": "create", "entity": "event", "entity_id": None, "data": event}}
        pending_event = {"title": title.title(), "description": None, "starts_at": start.isoformat(), "category": "General"}
        return {"reply": f"I have {title.title()} at {start:%b %d, %I:%M %p}. How long should it last?", "proposal": None}

    if any(x in low for x in ("show", "list", "what should", "upcoming", "pending", "overdue", "calendar")):
        return {"reply": "I found your saved items below. This request is read-only.", "proposal": None}

    if "remind me" in low or low.startswith("add reminder"):
        day, reminder_time = _date_from_text(text, now), _time_from_text(text)
        if not day or not reminder_time:
            return {"reply": "When should I remind you? Please include the date and time.", "proposal": None}
        title = re.sub(r"^\s*(remind me to|add reminder to|add a reminder to|add reminder)\s*", "", text, flags=re.I)
        title = re.sub(r"\b(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b.*$", "", title, flags=re.I).strip(" ,.-") or "Reminder"
        remind_at = datetime.combine(day, reminder_time)
        return {"reply": f"I prepared a reminder for {title} at {remind_at:%b %d, %I:%M %p}. Review it before saving.", "proposal": {"action": "create", "entity": "reminder", "entity_id": None, "data": {"title": title, "remind_at": remind_at.isoformat()}}}

    title = text
    if low in ("add a task to my task list", "create a task to my task list"):
        return {"reply": "What task should I add to your list?", "proposal": None}
    for prefix in ("add a task to ", "add ", "create a task to ", "create ", "remind me to "):
        if low.startswith(prefix):
            title = text[len(prefix):].strip().rstrip(".")
            break
    title = re.sub(r"\s+to my task list$", "", title, flags=re.I)
    title = re.sub(r"^(?:a|an|the)\s+", "", title, flags=re.I)
    if not title or title.lower() in ("task", "a task"):
        return {"reply": "What task would you like me to prepare?", "proposal": None}
    target = _date_from_text(title, now)
    task_title = re.sub(r"\b(due(?:\s+(?:on|by))?|by)\s+.*$", "", title, flags=re.I)
    task_title = re.sub(r"\b(?:high|medium|low)\s+priority\b", "", task_title, flags=re.I).strip(" ,.-")
    priority_match = re.search(r"\b(high|medium|low)\s+priority\b|\bpriority\s*(?:is|:)?\s*(high|medium|low)\b", low)
    priority = next((value for value in priority_match.groups() if value), "medium") if priority_match else "medium"
    data = {"title": task_title or title, "priority": priority, "status": "pending"}
    if target:
        data["due_at"] = datetime.combine(target, _time_from_text(text) or time.min).isoformat()
    return {"reply": f"I prepared the task {data['title']}. Review its details before saving.", "proposal": {"action": "create", "entity": "task", "entity_id": None, "data": data}}
