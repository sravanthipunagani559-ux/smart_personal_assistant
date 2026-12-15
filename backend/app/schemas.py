from datetime import datetime
from typing import Any, Literal
from pydantic import BaseModel, Field, field_validator, model_validator


def local_naive(value):
    if value is not None and value.tzinfo is not None:
        return value.astimezone().replace(tzinfo=None)
    return value


class TaskInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str | None = None
    priority: Literal["high", "medium", "low"] = "medium"
    due_at: datetime | None = None
    status: Literal["pending", "completed"] = "pending"
    category: str | None = None

    @field_validator("due_at", mode="after")
    @classmethod
    def normalize_due_at(cls, value):
        return local_naive(value)


class EventInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str | None = None
    starts_at: datetime
    ends_at: datetime
    category: str = "General"

    @field_validator("starts_at", "ends_at", mode="after")
    @classmethod
    def normalize_event_time(cls, value):
        return local_naive(value)

    @model_validator(mode="after")
    def valid_range(self):
        if self.ends_at <= self.starts_at:
            raise ValueError("Event end must be after its start")
        return self


class ReminderInput(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    remind_at: datetime
    task_id: int | None = None
    event_id: int | None = None

    @field_validator("remind_at", mode="after")
    @classmethod
    def normalize_remind_at(cls, value):
        return local_naive(value)


class ProposalInput(BaseModel):
    action: Literal["create", "update", "delete"]
    entity: Literal["task", "event", "reminder"]
    entity_id: int | None = None
    data: dict[str, Any] = Field(default_factory=dict)


class ProposalEdit(BaseModel):
    data: dict[str, Any]


class AssistantRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    history: list[dict[str, str]] = Field(default_factory=list, max_length=12)
