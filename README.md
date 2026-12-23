# NightGuard AI

NightGuard AI is an autonomous software reliability engineering agent built for the **WeMakeDevs Night Shift** hackathon. It scans repositories, executes test suites repeatedly to detect flaky failures, investigates root causes with grouped fingerprints, and proposes targeted code repairs using local AI with **zero paid model API dependencies**. Every repair requires explicit human approval and targeted verification (with SHA-256 preconditions and automatic rollback), while SQLite preserves execution and recovery evidence and a React operations dashboard surfaces live status.

---

## Quick Start

```powershell
# 1. Install backend and dashboard dependencies
npm install
npm --prefix dashboard install

# 2. Build and start the operations dashboard (API + UI)
npm run dashboard:build
npm run dashboard:server
# Open http://127.0.0.1:4173

# 3. Run verification checks
npm run typecheck
npm run dashboard:typecheck
npm test
```

For hot-reload development, run `npm run dashboard:server` in one terminal and `npm run dashboard:dev` in a second terminal (open `http://127.0.0.1:5173`; Vite proxies `/api` to `http://127.0.0.1:4173`).

---

## Technology Roles

Each component serves a distinct role; not every component executed in the same run (see the Evidence Index below for exact provenance):

| Component | Role in NightGuard AI |
|---|---|
| **Omega (`@future-agi/omega-core` 1.5.0)** | Agent runtime, SDK `ToolRegistry` bindings, workflow runner, evaluations, simulations, and development release records |
| **Tirion CLI (`0.5.0.983+a793bae22837`)** | Non-mutating CLI-based repair proposal generation (`--mode ask --format result-json`) |
| **Ollama (`qwen2.5-coder:3b`)** | Local model provider used by Omega proofs, the Tirion smoke test, and the six-hour overnight proposal path (no paid APIs) |
| **SQLite (`node:sqlite`)** | Persistent evidence store (runs, flaky history, investigations, repair proposals/outcomes, verifications, 9-step resumable sessions) |
| **SonarQube Cloud** | Code-quality and Quality Gate integration (`https://sonarcloud.io`), alongside optional local SonarQube Server support |
| **React + Vite + TypeScript** | Dark-theme engineering operations dashboard (`dashboard/`) backed directly by `src/server.ts` and SQLite |

---

## Architecture

```text
React + Vite + TypeScript Dashboard (dashboard/)
        │  HTTP / JSON (real SQLite & live checks; zero mock data)
        ▼
NightGuard Backend API (src/server.ts, http://127.0.0.1:4173)
        ├── Scanner & Discovery (src/scanner.ts, src/discovery.ts)
        ├── Repeated Executor (src/executor.ts) ──► Allowlist + stripSecretEnv + AbortSignal
        ├── Flaky Classifier & Fingerprinting (src/flaky.ts, src/fingerprint.ts)
        ├── Investigator & Reasoning (src/investigator.ts, src/reasoning-engine.ts)
        │     └── Resolves NodeNext .js/.mjs/.cjs imports → .ts/.tsx/.mts/.cts sources
        ├── Proposal Engines (explicit human approval required before applying)
        │     ├── Tirion CLI Planner (src/tirion-integration.ts) ──► tirion (ollama/qwen2.5-coder:3b)
        │     └── Local Ollama Advisor (src/model-advisor.ts, src/ai-repair.ts)
        ├── Targeted Verification & Rollback (src/repair.ts) ──► SHA-256 check + rollback
        ├── SonarQube Integration (src/sonarqube.ts) ──► Cloud or Server Quality Gate & issues
        ├── Persistent Evidence & Recovery (src/store.ts, src/session.ts) ──► SQLite WAL + 9-step resume
        ├── Secret Redaction (src/redact.ts) ──► Scrubs stdout/stderr/errors/DB/reports/API
        ├── Overnight Runner & Detached Launcher (src/overnight.ts) ──► Atomic state + PID lock
        └── Omega Runtime & Proofs (quickstart.ts, test-omega-integration.ts, src/omega-proof.ts, tools.ts)
```

---

## Prerequisites & Installation

- **Node.js 22+** (built-in `node:sqlite`; verified on Node v25.2.1)
- **Ollama** running locally on `http://127.0.0.1:11434` with `qwen2.5-coder:3b`
- **Tirion CLI** (optional for general scanning; required for `--tirion-propose-repairs`)
- Optional: **SonarQube Cloud** account (`https://sonarcloud.io`) or local **SonarQube Server** (`http://127.0.0.1:9000`, requires ~3 GiB free host RAM)

```powershell
npm install
npm --prefix dashboard install
npm run dashboard:build
```

---

## Six-Hour Overnight Execution

The completed unattended six-hour run used the detached launcher in [src/overnight.ts](src/overnight.ts) (`detached: true`, `windowsHide: true`, direct log file descriptors, atomic state writes, PID lockfile, and `autoApplyRepairs: false`).

- **Started:** `2026-12-22T18:47:07.300Z`
- **Finished:** `2026-12-23T00:47:07.301Z`
- **Duration:** `6 hours` (`21,600,001 ms` elapsed)
- **Completed cycles:** `24` (note: Cycle #1 in the state file carried over from an earlier run at `2026-12-22T17:36:45.809Z`, and Cycles #2–#24 executed during the six-hour window)
- **Failed cycles:** `0`
- **Skipped cycles:** `0`
- **Proposals queued:** `23` (awaiting human review)
- **Automatic repair application:** disabled (`autoApplyRepairs: false`)
- **Proposal path used:** local Ollama (`--propose-repairs`), **not** Tirion

Preserved evidence files:
- [submission/evidence/overnight-state.json](submission/evidence/overnight-state.json)
- [submission/evidence/overnight.log](submission/evidence/overnight.log)
- [submission/evidence/overnight.err.log](submission/evidence/overnight.err.log)
- [submission/evidence/nightguard-overnight-report.md](submission/evidence/nightguard-overnight-report.md)

---

## Tirion Evidence

[src/tirion-integration.ts](src/tirion-integration.ts) integrates the local Tirion CLI in non-mutating ask mode (`--mode ask --prompt-permission-mode fail-on-ask --ephemeral --format result-json`) so Tirion produces reviewable repair proposals without modifying repository files directly.

Separately from the six-hour overnight run (**Tirion did not power the six-hour unattended execution**), an isolated smoke test verified genuine Tirion CLI execution against a temporary copy of `src/repair-fixture.ts` and `tests/repair-fixture.test.ts` outside the repository:

- **Tirion CLI version:** `0.5.0.983+a793bae22837`
- **Session ID:** `sess_10ac33e63e0f4191`
- **Actual provider / model:** `ollama` / `qwen2.5-coder:3b` (`wire_protocol: "ollama_chat"`, `$0.00` local estimate)
- **Ollama fallback occurred:** `false` (genuine Tirion CLI invocation, exit code `0`, `18,034 ms`)
- **Proposal generated:** fix for `calculateDiscount` returning `price * (1 - discountPercent / 100)`
- **Baseline targeted test (temp copy):** failed as expected (`exitCode: 1`, `10 !== 90`)
- **Post-patch targeted test (temp copy only):** `1 passed, 0 failed` (`exitCode: 0`)
- **Repository impact:** the real NightGuard repository was not modified (`originalModifiedByTirion: false`)

Full redacted record: [submission/evidence/tirion-smoke-result.json](submission/evidence/tirion-smoke-result.json)

---

## Omega Runtime Evidence

[src/omega-proof.ts](src/omega-proof.ts), [quickstart.ts](quickstart.ts), and [test-omega-integration.ts](test-omega-integration.ts) bind the real implementations of `terminal_exec`, `terminal_read`, `terminal_write`, and `terminal_list` from [tools.ts](tools.ts) through `@future-agi/omega-core` `ToolRegistry` using local Ollama (`ollama:qwen2.5-coder:3b`).

Verified artifacts under `.omega/`:

- **Contract proof:** [contract-proof.json](.omega/evidence/contract-proof.json) — `contract_c5d5de29521d`, status `ready` (all 4 tools and 2 skills resolved)
- **Workflow proof:** [workflow-proof.json](.omega/evidence/workflow-proof.json) — `workflow_run_35f588dd-61b4-40a2-9278-3089b2575069`, status `succeeded` (3 supersteps, real `terminal_list` call returning 30 root entries)
- **Evaluation:** [eval-proof.json](.omega/evidence/eval-proof.json) — `nightguard-ai-smoke-eval`, **6/6 passed** (`score: 1`)
- **Simulation:** [simulation-proof.json](.omega/evidence/simulation-proof.json) — `nightguard-ai-operator-rehearsal`, **3/3 passed** (`score: 1`)
- **Development release:** [releases.json](.omega/releases.json) & [release-proof.json](.omega/evidence/release-proof.json) — `rel_b8268ab5597e5c4f`, environment `development`, status `ready`
- **Receipt index:** [first-run-evidence.json](.omega/first-run-evidence.json)

Caveats:
- `rel_b8268ab5597e5c4f` is a **development** release record (not production-ready; optional gates such as `framework_check`, `manual_approval`, `optimization`, `rollback`, and `deployment` carry `warning` status under the development policy).
- [omega.capabilities.json](omega.capabilities.json) intentionally leaves `tools: []` because `omega-core` 1.5.0 JSON capability declarations only support preview stubs; real tool execution uses the SDK `ToolRegistry`.
- [.omega/first-run.json](.omega/first-run.json) retains its static pre-proof `score: 73` / `needs_review` snapshot and should not be read as current 5/5 readiness proof.

---

## SonarQube Cloud Integration

[src/sonarqube.ts](src/sonarqube.ts) supports both **SonarQube Cloud** (`https://sonarcloud.io`) and local **SonarQube Server** (`http://127.0.0.1:9000`) via environment variables (never committing or exposing `SONAR_TOKEN`). When unconfigured or unreachable, NightGuard reports `unavailable` honestly and never weakens Quality Gate thresholds.

### Configured Project & Latest Recorded Check

- **Host / Project:** `https://sonarcloud.io` — `Yashini05_Night-Guard-AI` (org: `yashini05`)
- **Dashboard URL:** `https://sonarcloud.io/project/overview?id=Yashini05_Night-Guard-AI`
- **Latest persisted Quality Gate (SQLite `verification_records` #5, `2026-12-23T06:39:44.163Z`):** **`OK`** (`analysisId: e326b8d0-0cba-4b65-b806-80e4357ef61c`, `totalIssues: 0`)
  - `new_reliability_rating`: `1` (threshold `1`) — `OK`
  - `new_security_rating`: `1` (threshold `1`) — `OK`
  - `new_maintainability_rating`: `1` (threshold `1`) — `OK`
  - `new_duplicated_lines_density`: `0.0%` (threshold `3%`) — `OK`
  - `new_security_hotspots_reviewed`: `100.0%` (threshold `100%`) — `OK`
- **Important distinction:** In that recorded check, `scannerExecuted` was `false` and `scannerAvailable` was `false`. NightGuard **retrieved** the latest server-reported Quality Gate from SonarQube Cloud rather than executing `sonar-scanner` locally.

### Setup & Reproduction (PowerShell)

1. Configure environment variables (or a local gitignored `.env` loaded with `node --env-file=.env`; see [.env.example](.env.example)):

```powershell
$env:SONAR_HOST_URL     = "https://sonarcloud.io"
$env:SONAR_ORGANIZATION = "<your-org-key>"
$env:SONAR_PROJECT_KEY  = "<your-project-key>"
$env:SONAR_TOKEN        = "<your-sonarcloud-token>"
```

2. Optionally run a local scan using [sonar-project.properties](sonar-project.properties):

```powershell
npx @sonar/scan `
  -Dsonar.host.url="$env:SONAR_HOST_URL" `
  -Dsonar.organization="$env:SONAR_ORGANIZATION" `
  -Dsonar.projectKey="$env:SONAR_PROJECT_KEY"
```

3. Retrieve and persist the real server-reported Quality Gate via NightGuard:

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4173/api/sonarqube/check `
  -ContentType application/json `
  -Body '{"runScanner":false}'
```

---

## Operations Dashboard & API

Open `http://127.0.0.1:4173` after running `npm run dashboard:build` and `npm run dashboard:server`. All 10 dashboard views read directly from SQLite and live system checks:

1. **Overview & System Health** — SQLite KPIs plus Ollama, Tirion, Omega, SonarQube, and host RAM cards.
2. **Repository Scanning** — trigger real scans with configurable repeats and optional proposal/SonarQube checks.
3. **Tests & Flaky Detection** — per-run classification (`potentially_flaky`, `consistently_failing`, `consistently_passing`) and redacted outputs.
4. **Failure Investigations** — grouped SHA-256 fingerprints, repo-relative source context, and hypotheses.
5. **AI Repair Proposals & Human Approval** — inspect patches and run **Approve**, **Reject**, or **Apply & Verify (3×)**.
6. **Verified Repair Results** — applied/verified and rolled-back outcomes with targeted verification records.
7. **Six-Hour Overnight Execution Monitor** — live PID status, elapsed time, `autoApplyRepairs: DISABLED`, Start / Stop / Reconcile controls.
8. **Cycle History & Execution Logs** — per-cycle status, SQLite session checkpoints, and redacted log tails.
9. **Reports & Evidence** — workspace Markdown reports and Omega proof/release records.
10. **SonarQube Quality Gate** — server mode, config summary (never token), latest Quality Gate, conditions, open issues, and history.

### Key API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Node, SQLite size, RAM, Ollama, Tirion, SonarQube, Omega, and overnight status |
| `GET` | `/api/overview` | Aggregated SQLite KPIs, latest run, recent runs, and overnight summary |
| `GET` | `/api/runs` / `/api/runs/:id` | List runs / full test and individual-run detail (redacted) |
| `POST` | `/api/scan` | Execute a real scan, test run, persistence, investigation, and optional proposals |
| `GET` | `/api/investigations` | Persisted investigations and grouped fingerprints |
| `GET` | `/api/proposals` / `/api/proposals/:id` | Persisted repair proposals, outcomes, and verification records |
| `POST` | `/api/proposals/:id/approve` | Approve a pending proposal in SQLite |
| `POST` | `/api/proposals/:id/reject` | Reject a pending proposal in SQLite |
| `POST` | `/api/proposals/:id/apply` | Apply approved proposal with targeted verification, rollback, and optional SonarQube check |
| `GET` | `/api/sessions` / `/api/sessions/:id` | SQLite workflow sessions (`?full=1` or `:id` for full step outputs) |
| `GET` | `/api/overnight` | Live PID status, lockfile, state, elapsed time, and redacted log tails |
| `POST` | `/api/overnight/start` | Launch detached overnight run (`autoApplyRepairs: false`) |
| `POST` | `/api/overnight/stop` | Stop live overnight process gracefully and reconcile state |
| `POST` | `/api/overnight/reconcile` | Mark dead-PID stale lock, orphaned cycles, and orphaned sessions as `interrupted` |
| `GET` | `/api/reports` / `?name=<file>` | List and read allowlisted `nightguard-*.md` reports (symlink-safe & redacted) |
| `GET` | `/api/sonarqube` | Reachability, mode/config summary (never token), latest Quality Gate, and history |
| `POST` | `/api/sonarqube/check` | Fetch latest Quality Gate or run scanner and persist real result |
| `GET` | `/api/omega` | `.omega/first-run-evidence.json`, proof artifacts, and `.omega/releases.json` |

---

## Judge Demo Flow

```powershell
# 1. Run static checks, build, and automated test suite
npm run typecheck
npm run dashboard:typecheck
npm run dashboard:build
npm run check:scaffold
npm test

# 2. Launch the dashboard and inspect real evidence across all 10 tabs
npm run dashboard:server   # open http://127.0.0.1:4173

# 3. Inspect CLI-driven scan, proposal review, and session recovery
npm run nightguard -- . --repeats 2 --report-out nightguard-report.md
npm run nightguard -- --list-proposals
npm run nightguard -- --list-sessions

# 4. Run Tirion proposal generation against a failing repo (requires tirion + Ollama)
npm run nightguard -- . --repeats 2 --tirion-propose-repairs

# 5. Run the Omega SDK agent with local Ollama
npm run agent
```

---

## Evidence Index

| Evidence Area | Path |
|---|---|
| Six-hour overnight state | [submission/evidence/overnight-state.json](submission/evidence/overnight-state.json) |
| Six-hour overnight stdout / stderr | [submission/evidence/overnight.log](submission/evidence/overnight.log), [submission/evidence/overnight.err.log](submission/evidence/overnight.err.log) |
| Six-hour overnight report | [submission/evidence/nightguard-overnight-report.md](submission/evidence/nightguard-overnight-report.md) |
| Isolated Tirion CLI smoke test | [submission/evidence/tirion-smoke-result.json](submission/evidence/tirion-smoke-result.json) |
| Omega contract proof | [.omega/evidence/contract-proof.json](.omega/evidence/contract-proof.json) |
| Omega workflow trace (`terminal_list`) | [.omega/evidence/workflow-proof.json](.omega/evidence/workflow-proof.json) |
| Omega eval proof (6/6 passed) | [.omega/evidence/eval-proof.json](.omega/evidence/eval-proof.json) |
| Omega simulation proof (3/3 passed) | [.omega/evidence/simulation-proof.json](.omega/evidence/simulation-proof.json) |
| Omega development release record | [.omega/releases.json](.omega/releases.json), [.omega/evidence/release-proof.json](.omega/evidence/release-proof.json) |
| Omega receipt index | [.omega/first-run-evidence.json](.omega/first-run-evidence.json) |
| SonarQube Cloud config template | [sonar-project.properties](sonar-project.properties) |

---

## Security & Recovery

- **Centralized secret redaction** ([src/redact.ts](src/redact.ts)) scrubs API keys, bearer/basic tokens, JWTs, PEM private keys, connection strings, JSON/env-var secrets, and active sensitive env-var values before writing to SQLite, Markdown reports, API responses, or logs.
- **Path confinement & safe file reads:** `/api/reports` enforces an explicit basename allowlist (`/^nightguard-[A-Za-z0-9._-]*\.md$/i`), `realpathSync` confinement, symlink rejection, `O_NOFOLLOW`, and `fstatSync` identity checks.
- **Human-in-the-loop safety:** unattended runs hard-reject `autoApplyRepairs: true`; repairs require explicit approval, targeted repeat verification, and SHA-256 rollback protection.
- **Crash recovery:** workflow sessions checkpoint 9 steps in SQLite WAL; `reconcileOrphanedOvernightState()` truthfully marks dead-PID orphaned runs as `interrupted` without deleting evidence.

---

## License

MIT License — see [LICENSE](LICENSE).
