# Smart Personal Assistant

A responsive personal task dashboard built with React, Vite, Tailwind CSS, FastAPI, SQLAlchemy, and MySQL. It opens directly on the dashboard and does not require an account.

## Requirements

- Python 3.10+
- Node.js 18+
- MySQL 8 (or compatible MySQL server)

## Windows desktop launch

After setup, double-click **Daylight Personal Assistant** on the Windows desktop. The shortcut starts MySQL if the local service is stopped, starts FastAPI and Vite only when they are not already running, waits until the API reports a live MySQL connection and the frontend is ready, then opens Daylight in the default browser. It runs without a visible command window. The MySQL80 service on this computer is configured to start automatically with Windows.

The shortcut points to this project folder. If the project is moved, run `scripts\install-desktop-shortcut.ps1` again to update it. Startup logs are saved under `%LOCALAPPDATA%\DaylightPersonalAssistant\logs`; startup failures also show a Windows message with the log location. The launcher never drops or recreates the database.

`Start Daylight.vbs` is the hidden-window launcher. `scripts\start-daylight.ps1` performs the MySQL, backend, and frontend checks and starts only services that are not already available.

## 1. Configure MySQL

Create a database and user, then copy `backend/.env.example` to `backend/.env` and set `DATABASE_URL`:

```sql
CREATE DATABASE smart_assistant CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'assistant'@'localhost' IDENTIFIED BY 'change-me';
GRANT ALL PRIVILEGES ON smart_assistant.* TO 'assistant'@'localhost';
```

Tables (`tasks`, `calendar_events`, `categories`, and `reminders`) are created on API startup. Existing rows are preserved, and the API adds the nullable task completion timestamp column when upgrading a prior schema. Keep `.env` private; it contains database credentials. Set `OPENAI_API_KEY` and optionally `OPENAI_MODEL` to enable natural-language interpretation through the OpenAI API. The local fallback can prepare task creates, completion/deletion/rescheduling proposals, reminders, read-only queries, and event proposals when date/time/duration are provided. It asks for missing event details and does not make up dates or durations.

## 2. Start the API

From the project root in PowerShell:

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements.txt
Copy-Item backend\.env.example backend\.env
# Edit backend\.env with your MySQL URL and optional AI key
uvicorn app.main:app --app-dir backend --reload --port 8000
```

API health: <http://localhost:8000/api/health>. Interactive API docs: <http://localhost:8000/docs>.

## 3. Start the frontend

In a second terminal from the project root:

```powershell
npm install 
npm run dev
```

Open the Vite URL shown in the terminal (normally <http://localhost:5173>). Vite proxies `/api` requests to FastAPI.

## Confirmation and data safety

All writes are performed through `/api/proposals`. Creating or editing a proposal validates the requested data but stores it only in process memory. The approval endpoint revalidates it and applies the operation inside a database transaction. Rejecting removes the proposal. Proposals expire if the API process restarts. Read endpoints do not require confirmation. There are no direct CRUD write routes.

The dashboard, task filters, calendar views, reminders, and productivity summaries read live database records. Calendar events require both a start and end time; task deadlines are optional. Reminders are persisted records and appear in the Reminders view. If you enable browser notifications in Settings, due reminders notify while this application is open in a supported browser.

## API overview

- `GET /api/dashboard`, `/api/tasks`, `/api/events`, `/api/reminders`, `/api/productivity`
- `POST /api/assistant` for natural-language requests and read-only answers
- `POST /api/proposals` to prepare a task, event, or reminder create/update/delete
- `PATCH /api/proposals/{id}` to edit a pending proposal
- `DELETE /api/proposals/{id}` to reject it
- `POST /api/proposals/{id}/approve` to execute an approved proposal

## Notes

The assistant uses the configured local server timezone for dashboard date boundaries. For an internet-deployed setup, add authentication, HTTPS, persistent proposal storage with an explicit non-data staging policy, schema migrations, and a background notification delivery service before exposing it to multiple users. This starter intentionally has no login page and is designed for a single trusted local user.
