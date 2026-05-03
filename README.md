# Local Claude/Codex conductor
- A self-hosted code development tool that mirrors Linear's interface and OpenAI Symphony
- Experimental project, scoped smaller to code development, No CI/CD.

## Disclamier
- Inspired by [Open AI Symphony](https://github.com/openai/symphony)
- Linear-mirrored UI was originated from [linear-gratis](https://github.com/curiousgeorgios/linear-gratis)

## Limitation
- Unlike Symphony, this project doesn't poll issues from Linear.
- Project reacts to the entry of issue on the column "Todo", and run state machine('Conductor') without priority/dependency analysis
- Project is using claude code / codex's cli commands in headless mode


## Features

### Issues
- Create, edit, and track issues with status, priority, labels, estimates, and due dates
- Assign issues to team members
- Inline title and description editing
- Label assign/unassign directly from the issue detail page, including creating new labels inline
- Comments and field-level activity history
- List view (grouped by status) and Kanban board with drag-and-drop

### Users & Teams
- Register multiple users; switch active user from the sidebar
- Create teams with a name, identifier, and color
- Users can join or leave any team (M:N relationship)
- Members page shows who belongs to the active team

### Labels
- Per-team labels with name and color
- Full CRUD from the Labels page
- Assign/unassign multiple labels per issue; create new labels directly from the issue detail sidebar

### Projects & Roadmap
- Group issues into projects with status and target dates
- Roadmap — horizontal timeline view of projects across time

### Schedules
- Define recurring agent tasks (prompt, optional working directory, cron expression, model)
- Track execution history per schedule

### Other
- Views — saved safe query presets for issue lists
- Linear-accurate UI — status icons, priority icons, and color system

## Stack

| Layer | Choice |
|-------|--------|
| Framework | Next.js 15 (App Router) |
| Database | PostgreSQL 16 |
| ORM | Drizzle ORM |
| Styling | Tailwind CSS v4 |
| UI | Radix UI + custom components |

## Getting Started

### Prerequisites

- Node.js 18+
- Docker (for local Postgres). `npm run dev:all` expects `docker` to run without `sudo`.
- Claude code CLI or Codex CLI installed locally

If Docker requires `sudo`, add your user to the Docker group, then log out and back in:

```bash
sudo groupadd docker
sudo usermod -aG docker "$USER"
```

Verify with:

```bash
docker ps
```

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment

```bash
cp .env.example .env.local
```

`.env.local` only needs one variable for the default local setup:

```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/linearclone
```

### 3. Start everything

```bash
npm run dev:all
```

This command:
- starts the Postgres Docker container
- waits for Postgres to accept connections
- runs migrations
- runs `db:seed` only when the database has no users yet
- starts the Next.js web server
- starts the conductor after the web server is ready

The app opens at [http://localhost:3000](http://localhost:3000).

### Manual startup

If you prefer to run each process yourself:

```bash
docker-compose up -d
npm run db:migrate
npm run db:seed # initial database only
npm run dev
```

Then start the conductor in another terminal after the web server is ready:

```bash
npm run conductor
```

### Running the conductor

The conductor does two jobs:
- Listens for pending `cron_tasks` via Postgres `LISTEN/NOTIFY`
- Listens for schedule changes via Postgres `LISTEN/NOTIFY` and registers enabled cron schedules as in-memory `node-cron` jobs

When a registered cron job fires, the conductor inserts a pending `cron_task`; the existing `cron_task_pending` trigger then wakes the task runner.

Scheduled tasks and cron-expression conversion use the AI agent selected on the schedule. The app currently supports Claude CLI and Codex CLI agent users.

`npm run dev:all` starts the conductor automatically after the web server is ready. If you run it manually, the conductor reads `DATABASE_URL` from the environment. Optionally set `WEB_SERVER_URL` if the web server is not on `http://localhost:3000`.

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start development server |
| `npm run dev:all` | Start Docker Postgres, migrate/seed when needed, web server, and conductor |
| `npm run build` | Build for production |
| `npm run start` | Start production server |
| `npm run db:migrate` | Apply pending migrations to the database |
| `npm run db:studio` | Open Drizzle Studio (visual DB browser) |
| `npm run db:seed` | Restore `src/db/snapshot.sql` into the database |
| `npm run conductor` | Start the conductor |

## Database Schema

| Table | Purpose |
|-------|---------|
| `users` | App users — name, email, avatar |
| `teams` | Workspace groups with name and identifier (e.g. `ENG`) |
| `team_members` | M:N join between users and teams, with role (owner/member) |
| `issue_statuses` | Per-team issue workflow statuses (Backlog, Todo, Plan review, Coding in Process, Code review, Done, Cancelled) |
| `labels` | Per-team labels with color |
| `projects` | Collections of issues with status and dates |
| `issues` | Core entity — title, description, status, priority, assignee, estimate, due date |
| `issue_labels` | M:N join between issues and labels |
| `comments` | Comments on issues |
| `issue_history` | Field-level audit log for issue changes |
| `roadmaps` | Named collections of projects |
| `roadmap_projects` | M:N join between roadmaps and projects |
| `schedules` | Claude Code agent task definitions (prompt, cron, model) |
| `cron_tasks` | Execution history for schedules |
| `views` | Saved filter presets |

## View Query Syntax

Saved views store a safe query expression and open the Issues page with `?query=...`.

Supported fields and operators:
- Fields: `title`, `priority`, `status`, `project`, `assignee`
- Labels: `labels.includes("label name")`
- Operators: `==`, `!=`, `&&`, `||`, `!`, parentheses

Examples:

```txt
priority == "urgent"
(priority == "urgent" || priority == "high") && labels.includes("bug")
labels.includes("frontend") && !labels.includes("blocked")
assignee == "sijoon" && status != "Done"
```

## API Routes

All routes return `{ data: ... }` on success or `{ error: "..." }` on failure.

| Route | Methods | Description |
|-------|---------|-------------|
| `/api/users` | GET, POST | List / create users |
| `/api/users/[id]` | GET, PATCH, DELETE | User detail |
| `/api/users/[id]/teams` | GET | Teams the user has joined |
| `/api/teams` | GET, POST | List / create teams |
| `/api/teams/[id]` | GET, PATCH, DELETE | Team detail |
| `/api/teams/[id]/members` | GET, POST | List / add members |
| `/api/teams/[id]/members/[userId]` | DELETE | Remove a member |
| `/api/projects` | GET, POST | List (filter by `teamId`) / create |
| `/api/projects/[id]` | GET, PATCH, DELETE | Project detail |
| `/api/projects/[id]/roadmaps` | GET | Roadmaps assigned to a project |
| `/api/statuses` | GET, POST | List (filter by `teamId`) / create |
| `/api/statuses/[id]` | PATCH, DELETE | Update / delete status |
| `/api/labels` | GET, POST | List (filter by `teamId`) / create |
| `/api/labels/[id]` | PATCH, DELETE | Update / delete label |
| `/api/issues` | GET, POST | List (filter by team/project/status/priority) / create |
| `/api/issues/[id]` | GET, PATCH, DELETE | Issue detail with labels, comments, history |
| `/api/issues/[id]/comments` | GET, POST | Issue comments |
| `/api/issues/stream` | GET | SSE stream for issue create/update/delete events |
| `/api/comments/[id]` | PATCH, DELETE | Edit / delete comment |
| `/api/roadmaps` | GET, POST | List / create roadmaps |
| `/api/roadmaps/[id]` | GET, PATCH, DELETE | Roadmap detail with projects |
| `/api/roadmaps/[id]/projects` | POST | Add a project to a roadmap |
| `/api/roadmaps/[id]/projects/[projectId]` | DELETE | Remove a project from a roadmap |
| `/api/schedules` | GET, POST | List / create schedules |
| `/api/schedules/[id]` | GET, PATCH, DELETE | Schedule detail |
| `/api/schedules/[id]/run` | POST | Trigger a schedule run |
| `/api/cron-expression` | POST | Ask the conductor to convert natural language into a cron expression |
| `/api/cron-tasks` | GET, POST | List cron task execution history / create a cron task |
| `/api/cron-tasks/[id]` | GET, PATCH | Single cron task / update status and output |
| `/api/views` | GET, POST | List (filter by `teamId`) / create saved views |
| `/api/views/[id]` | GET, PATCH, DELETE | Saved view detail |
| `/api/settings` | GET, PATCH | Read / upsert app settings |
| `/api/notifications` | GET, POST, DELETE | List, create, or clear notifications |
| `/api/notifications/read` | POST | Mark all notifications as read |
| `/api/notifications/stream` | GET | SSE stream for notification events |
| `/api/hello` | GET | Health-check/demo response |

## CDC Architecture (Schedule Execution)

Schedules are executed by a separate conductor process that watches Postgres for new tasks using Change Data Capture (CDC) via `LISTEN/NOTIFY` — a built-in Postgres pub/sub mechanism.

```
Browser
  │  (1) create cron_task (status: pending)
  ▼
Next.js web server ──────────────────── Postgres
  │                                        │
  │                          (2) trigger fires pg_notify
  │                                        │
  │                                        ▼
  │                                     Conductor
  │                          (3) LISTEN receives payload
  │                          (4) runs claude --print
  │                          (5) updates cron_task row
  │                                        │
  │◀────── (6) POST /api/notifications ────┘
  │
  ▼
Browser receives notification via SSE (bell icon updates instantly)
```

### How it works

1. User triggers a schedule manually, or the conductor detects a due enabled schedule → a `cron_task` row is inserted with `status: pending`
2. A Postgres trigger fires `pg_notify('cron_task_pending', payload)` on every insert
3. The conductor (a separate Node.js process) is connected to Postgres via `LISTEN` and receives the payload immediately
4. The conductor runs the selected agent CLI with the schedule's prompt and working directory, defaulting to the conductor directory when blank
5. The conductor writes the output, exit code, and final status back to the `cron_tasks` row
6. The conductor POSTs to `/api/notifications` on the web server
7. The web server pushes the notification to the browser via SSE — the bell icon updates without polling


## Deployment

Swap `DATABASE_URL` to a hosted Postgres instance (Railway, Supabase, Neon, etc.) and deploy the Next.js app anywhere that supports Node.js (Vercel, Railway, Fly.io, etc.).

```bash
npm run build
npm run start
```

No other changes needed — the app has no external service dependencies.

## License

MIT
