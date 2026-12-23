# NightGuard AI

Autonomous software reliability engineering agent and operations dashboard built for the **WeMakeDevs Night Shift** hackathon. Powered by **Omega** (`@future-agi/omega-core`), **Tirion CLI** (`tirion 0.5.0+`), local **Ollama** (`qwen2.5-coder:3b`), built-in **SQLite** (`node:sqlite`), centralized **secret redaction**, **crash-safe session recovery**, a **console-free detached overnight runner**, optional **SonarQube** quality-gate verification, and a **React + Vite + TypeScript operations dashboard** — with **zero paid API dependencies**.

---

## Architecture

```text
React + Vite + TypeScript Dashboard (dashboard/)
        │  HTTP / JSON (real SQLite & live process checks; zero mock data)
        ▼
NightGuard Backend API (src/server.ts, http://127.0.0.1:4173)
        ├── Scanner & Discovery (src/scanner.ts, src/discovery.ts)
        ├── Repeated Executor (src/executor.ts) ──► Allowlist + stripSecretEnv + AbortSignal
        ├── Flaky Classifier & Fingerprinting (src/flaky.ts, src/fingerprint.ts)
        ├── Investigator & Reasoning (src/investigator.ts, src/reasoning-engine.ts)
        │     └── Resolves NodeNext .js/.mjs/.cjs imports → .ts/.tsx/.mts/.cts sources
        ├── Proposal Engines (explicit human approval required before applying)
        │     ├── Tirion CLI Build Planner (src/tirion-integration.ts) ──► tirion.exe (ollama/qwen2.5-coder:3b)
        │     └── Local Ollama Advisor (src/model-advisor.ts, src/ai-repair.ts)
        ├── Targeted Verification & Rollback (src/repair.ts) ──► SHA-256 precondition + atomic write + rollback
        ├── SonarQube Integration (src/sonarqube.ts) ──► Quality gate & issues + --verify-sonarqube
        ├── Persistent Evidence & Recovery (src/store.ts, src/session.ts) ──► SQLite WAL + 9-step resume
        ├── Secret Redaction (src/redact.ts) ──► Scrubs stdout/stderr/errors/DB/reports/API
        ├── Overnight Runner & Detached Launcher (src/overnight.ts) ──► No cmd.exe wrapper + atomic state + PID lock
        └── Omega Runtime & Proofs (quickstart.ts, test-omega-integration.ts, src/omega-proof.ts, tools.ts)
```

---

## Prerequisites

- **Node.js 22+** (built-in `node:sqlite`; verified on Node v25.2.1)
- **Ollama** running locally on `http://127.0.0.1:11434` with `qwen2.5-coder:3b` (and optional `qwen3:4b`)
- **Tirion CLI** (`tirion.exe`, verified on `tirion 0.5.0.983+a793bae22837`) configured with local `ollama`
- Optional: **Docker Desktop** + **SonarQube Community Edition** (`http://127.0.0.1:9000`) + `sonar-scanner` CLI (requires ~3 GiB free host RAM)

## Installation

```powershell
# Backend & CLI dependencies
npm install

# Frontend dashboard dependencies & production build
npm --prefix dashboard install
npm run dashboard:build
```

---

## Operations Dashboard

### Single-server production mode (API + built UI)

```powershell
npm run dashboard:build
npm run dashboard:server
```

Open **`http://127.0.0.1:4173`**.

### Development mode (hot reload)

```powershell
# Terminal 1: real Node.js API backed by SQLite
npm run dashboard:server

# Terminal 2: Vite dev server (proxies /api → http://127.0.0.1:4173)
npm run dashboard:dev
```

Open **`http://127.0.0.1:5173`**.

### Dashboard Sections

1. **Overview & System Health** — live KPIs from SQLite plus Ollama, Tirion, Omega, SonarQube, and host RAM health cards.
2. **Repository Scanning** — trigger real scans with configurable repeats, Ollama/Tirion proposal generation, and SonarQube check.
3. **Tests & Flaky Detection** — per-run selector, classification pills (`potentially_flaky`, `consistently_failing`, `consistently_passing`), expandable per-run outputs (redacted).
4. **Failure Investigations** — grouped SHA-256 fingerprints, repo-relative source context, and heuristic hypotheses.
5. **AI Repair Proposals & Human Approval** — inspect exact patch JSON and trigger real **Approve**, **Reject**, and **Apply & Verify (3×)** actions.
6. **Verified Repair Results** — applied/verified and rolled-back outcomes with targeted verification records.
7. **Six-Hour Overnight Execution Monitor** — live PID status, truthful elapsed runtime, `autoApplyRepairs: DISABLED`, Start Detached / Stop / Reconcile Stale Lock controls.
8. **Cycle History & Execution Logs** — per-cycle status, SQLite session checkpoints, and redacted tails of `overnight.log` / `overnight.err.log`.
9. **Reports & Evidence** — workspace Markdown report viewer and Omega v1.5.0 proof/release receipts (`rel_b8268ab5597e5c4f`).
10. **SonarQube Quality Gate** — honest live reachability, memory-safety indicator, and persisted verification history.

---

## Backend API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Node, SQLite size, RAM, Ollama, Tirion, SonarQube, Omega, overnight status |
| `GET` | `/api/overview` | Aggregated SQLite KPIs, latest run, recent runs, overnight summary |
| `GET` | `/api/runs` / `/api/runs/:id` | List runs / full test & individual-run detail (redacted) |
| `POST` | `/api/scan` | Execute a real scan, test run, persistence, investigation, and optional proposals |
| `GET` | `/api/investigations` | Persisted investigations and grouped fingerprints |
| `GET` | `/api/proposals` / `/api/proposals/:id` | Persisted repair proposals, outcomes, and verification records |
| `POST` | `/api/proposals/:id/approve` | Approve a pending proposal in SQLite |
| `POST` | `/api/proposals/:id/reject` | Reject a pending proposal in SQLite |
| `POST` | `/api/proposals/:id/apply` | Apply approved proposal with targeted verification, rollback, optional SonarQube check |
| `GET` | `/api/sessions` / `/api/sessions/:id` | SQLite workflow sessions and 9-step checkpoints |
| `GET` | `/api/overnight` | Live PID status, lockfile, `overnight-state.json`, elapsed time, redacted log tails |
| `POST` | `/api/overnight/start` | Launch console-free detached overnight run (`autoApplyRepairs: false`) |
| `POST` | `/api/overnight/stop` | Send `SIGTERM` to live overnight process and reconcile state truthfully |
| `POST` | `/api/overnight/reconcile` | Mark dead-PID stale lock, orphaned running cycle, and orphaned session as `interrupted` |
| `GET` | `/api/reports` / `?name=<file>` | List and read workspace `nightguard-*.md` reports (path-confined & redacted) |
| `GET` | `/api/sonarqube` | Live SonarQube Cloud/Server reachability, config summary (never token), latest Quality Gate, and persisted history |
| `POST` | `/api/sonarqube/check` | Fetch latest Quality Gate or run scanner analysis and persist real result in SQLite |
| `GET` | `/api/omega` | `.omega/first-run-evidence.json`, proof artifacts, and `.omega/releases.json` |

---

## SonarQube Cloud Setup & Judge Reproduction

The **WeMakeDevs Night Shift** hackathon explicitly uses and expects **SonarQube Cloud** (`https://sonarcloud.io`) — which also avoids local Docker/JVM memory usage (~3 GiB). NightGuard supports both SonarQube Cloud and local SonarQube Server via environment variables (never committing or exposing `SONAR_TOKEN`).

### 1. Create a SonarQube Cloud project
1. Sign in at `https://sonarcloud.io`, import/create your project (e.g. `nightguard-ai`), and note:
   - Organization key (`SONAR_ORGANIZATION`)
   - Project key (`SONAR_PROJECT_KEY`)
2. Generate a user token under **My Account → Security**.

### 2. Configure environment variables (PowerShell)
```powershell
$env:SONAR_HOST_URL     = "https://sonarcloud.io"
$env:SONAR_ORGANIZATION = "<your-org-key>"
$env:SONAR_PROJECT_KEY  = "<your-project-key>"
$env:SONAR_TOKEN        = "<your-sonarcloud-token>"
```

### 3. Run a genuine TypeScript analysis (no local Java install needed)
Using [sonar-project.properties](file:///D:/NightGuard%20AI/sonar-project.properties):
```powershell
npx @sonar/scan `
  -Dsonar.host.url="$env:SONAR_HOST_URL" `
  -Dsonar.organization="$env:SONAR_ORGANIZATION" `
  -Dsonar.projectKey="$env:SONAR_PROJECT_KEY"
```
*(Or install `sonar-scanner` CLI and pass `--sonarqube` to `npm run nightguard` or click **Run Analysis** in the dashboard's **SonarQube Gate** tab.)*

### 4. Retrieve & persist the real Quality Gate in NightGuard
```powershell
# Verify via CLI / API (after restarting dashboard server so it inherits SONAR_* env vars)
npm run nightguard -- . --repeats 1 --sonarqube
# or:
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4173/api/sonarqube/check -ContentType application/json -Body '{"runScanner":false}'
```

NightGuard records the real server-reported `qualityGate` (`OK` / `WARN` / `ERROR`), `analysisId`, `conditions`, `issues`, and `projectUrl` in SQLite `verification_records` (never storing `SONAR_TOKEN`, never weakening Quality Gates, and reporting `UNAVAILABLE` honestly when unconfigured or unreachable).

---

## Overnight Execution & PID 3028 Diagnosis

The previous 6-hour run (**PID `3028`**, launched via a `cmd.exe /c` wrapper) completed **Cycle #1** cleanly (`runId=18`, `sessionId=3`, 29/32 runs passing, 1 flaky test detected) and started **Cycle #2** (`sessionId=4`) at `23:22:22` IST. At `23:22:35` IST, `.nightguard/overnight.err.log` recorded `^C` — a Windows console `CTRL_C_EVENT` that killed the `cmd.exe`-wrapped process before shutdown handlers finished, leaving a stale lockfile and orphaned `"running"` session.

**Fixes implemented:**
- `spawnDetachedOvernight()` in [src/overnight.ts](file:///D:/NightGuard%20AI/src/overnight.ts) now spawns `node.exe` directly with `detached: true`, `windowsHide: true`, and direct log file descriptors — **zero `cmd.exe` wrapper**.
- Atomic JSON state writes (`tmp + renameSync`) now record **in-progress `"running"` cycles** immediately when started.
- `reconcileOrphanedOvernightState()` truthfully marks dead-PID stale locks, orphaned cycles, and orphaned SQLite sessions as `"interrupted"` without deleting or fabricating evidence.
- `src/investigator.ts` now resolves NodeNext `.js`/`.mjs`/`.cjs` relative imports to `.ts`/`.tsx`/`.mts`/`.cts`, fixing proposal targeting for `tests/repair-fixture.test.ts` → `src/repair-fixture.ts`.

---

## Tirion & Omega Integration

- **Omega SDK Runtime** (`quickstart.ts`, `test-omega-integration.ts`, `src/omega-proof.ts`, `tools.ts`): Registers real `terminal_exec`, `terminal_read`, `terminal_write`, and `terminal_list` implementations via `ToolRegistry`. Verified `contract` (`status: ready`), `workflow` (`succeeded`), `eval` (`6/6`), `simulation` (`3/3`), and development release **`rel_b8268ab5597e5c4f`** (`first-run status`: `5 of 5 ready`).
- **Tirion CLI** (`src/tirion-integration.ts`): Invokes `tirion.exe` headlessly in non-mutating `--mode ask --prompt-permission-mode fail-on-ask --ephemeral --format result-json` mode using local Ollama (`$0.00` cost, Windows restricted-token sandbox).

---

## CLI Usage & Hackathon Demo

```powershell
# Verification checks
npm run typecheck
npm run dashboard:typecheck
npm run dashboard:build
npm run check:scaffold
npm test

# Omega validation & live proofs
omega validate --spec omega.agent.json --json
omega workflow validate omega.workflow.json --json
omega framework check .omega/framework/nightguard-ai/omega.framework.json --json
omega first-run status --json
npm run agent

# NightGuard CLI scan, Tirion proposals & session recovery
npm run nightguard -- . --repeats 2 --report-out nightguard-report.md
npm run nightguard -- . --repeats 2 --tirion-propose-repairs
npm run nightguard -- --list-proposals
npm run nightguard -- --list-sessions

# Dashboard (API + UI)
npm run dashboard:build
npm run dashboard:server   # open http://127.0.0.1:4173
```

---

## Security & Recovery

- **Centralized secret redaction** ([src/redact.ts](file:///D:/NightGuard%20AI/src/redact.ts)) scrubs API keys, bearer/basic tokens, JWTs, PEM private keys, connection strings, JSON/env-var secrets, and active sensitive env-var values before persisting to SQLite, Markdown reports, API responses, or logs.
- **Zero `DEP0190` warnings** across `tools.ts`, `src/repair.ts`, and `src/sonarqube.ts`.
- **SonarQube** is never weakened or faked; when stopped or when host RAM is below 3 GiB, the dashboard and CLI report `unavailable` honestly.
