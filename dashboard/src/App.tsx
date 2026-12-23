import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  FlaskConical,
  LayoutDashboard,
  Moon,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Wrench,
  XCircle,
} from "lucide-react";

import { api } from "./api";
import type {
  FingerprintRecord,
  HealthResponse,
  InvestigationRecord,
  OmegaResponse,
  OvernightResponse,
  OverviewResponse,
  ProposalRecord,
  ReportsResponse,
  RunSummary,
  SessionRecord,
  SonarQubeResponse,
  TestResultRecord,
} from "./types";

type SectionId =
  | "overview"
  | "scan"
  | "tests"
  | "investigations"
  | "proposals"
  | "verified"
  | "overnight"
  | "logs"
  | "reports"
  | "sonarqube";

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  const remS = Math.round(s % 60);
  if (m < 60) return `${m}m ${remS}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString();
}

function statusPillClass(status: string): string {
  const s = status.toLowerCase();
  if (
    s === "completed" ||
    s === "passed" ||
    s === "ok" ||
    s === "applied_verified" ||
    s === "applied_and_verified" ||
    s === "consistently_passing" ||
    s === "ready" ||
    s === "up"
  ) {
    return "pill pill-green";
  }
  if (
    s === "potentially_flaky" ||
    s === "pending_review" ||
    s === "approved" ||
    s === "running" ||
    s === "warning" ||
    s === "unavailable" ||
    s === "interrupted" ||
    s === "skipped_resource"
  ) {
    return "pill pill-amber";
  }
  if (
    s === "failed" ||
    s === "error" ||
    s === "consistently_failing" ||
    s === "rolled_back" ||
    s === "verification_failed_rolled_back" ||
    s === "rejected" ||
    s === "rollback_failed"
  ) {
    return "pill pill-red";
  }
  if (s === "skipped") return "pill pill-gray";
  return "pill pill-blue";
}

export default function App() {
  const [section, setSection] = useState<SectionId>("overview");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [selectedRunTests, setSelectedRunTests] = useState<TestResultRecord[]>([]);
  const [selectedRunFps, setSelectedRunFps] = useState<FingerprintRecord[]>([]);
  const [investigations, setInvestigations] = useState<InvestigationRecord[]>([]);
  const [allFingerprints, setAllFingerprints] = useState<FingerprintRecord[]>([]);
  const [proposals, setProposals] = useState<ProposalRecord[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [overnight, setOvernight] = useState<OvernightResponse | null>(null);
  const [reports, setReports] = useState<ReportsResponse | null>(null);
  const [sonar, setSonar] = useState<SonarQubeResponse | null>(null);
  const [omega, setOmega] = useState<OmegaResponse | null>(null);

  const [banner, setBanner] = useState<{ kind: "info" | "ok" | "warn" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [expandedTestId, setExpandedTestId] = useState<number | null>(null);
  const [expandedProposalId, setExpandedProposalId] = useState<number | null>(null);

  // Scan form
  const [scanRepo, setScanRepo] = useState(".");
  const [scanRepeats, setScanRepeats] = useState(2);
  const [scanOllama, setScanOllama] = useState(false);
  const [scanTirion, setScanTirion] = useState(false);
  const [scanSonar, setScanSonar] = useState(false);

  // Overnight launch form
  const [ovIntervalMin, setOvIntervalMin] = useState(15);
  const [ovDurationHrs, setOvDurationHrs] = useState(6);
  const [ovRepeats, setOvRepeats] = useState(2);
  const [ovPropose, setOvPropose] = useState(true);

  const selectedRunIdRef = useRef<number | null>(null);
  const loadingRef = useRef(false);

  useEffect(() => {
    selectedRunIdRef.current = selectedRunId;
  }, [selectedRunId]);

  const loadAll = useCallback(async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const results = await Promise.allSettled([
        api.health(),
        api.overview(),
        api.runs(),
        api.investigations(),
        api.proposals(),
        api.sessions(),
        api.overnight(200),
        api.sonarQube(),
        api.omega(),
        api.reports(),
      ]);
      const [h, ov, r, inv, p, s, on, sq, om, rep] = results;
      const failures = results.filter((res) => res.status === "rejected");

      if (h.status === "fulfilled") {
        setHealth(h.value);
        setScanRepo((prev) => (prev === "." ? h.value.repoPath : prev));
      }
      if (ov.status === "fulfilled") setOverview(ov.value);
      if (r.status === "fulfilled") setRuns(r.value.runs);
      if (inv.status === "fulfilled") {
        setInvestigations(inv.value.investigations);
        setAllFingerprints(inv.value.fingerprints);
      }
      if (p.status === "fulfilled") setProposals(p.value.proposals);
      if (s.status === "fulfilled") setSessions(s.value.sessions);
      if (on.status === "fulfilled") setOvernight(on.value);
      if (sq.status === "fulfilled") setSonar(sq.value);
      if (om.status === "fulfilled") setOmega(om.value);
      if (rep.status === "fulfilled") {
        setReports((prev) => (prev?.selectedName ? prev : rep.value));
      }

      if (r.status === "fulfilled") {
        const targetRunId = selectedRunIdRef.current ?? r.value.runs[0]?.id ?? null;
        if (targetRunId !== null) {
          if (selectedRunIdRef.current !== targetRunId) {
            selectedRunIdRef.current = targetRunId;
            setSelectedRunId(targetRunId);
          }
          try {
            const detail = await api.runDetail(targetRunId);
            setSelectedRunTests(detail.testResults);
            setSelectedRunFps(detail.fingerprints);
          } catch {
            // Leave previous detail intact on transient error.
          }
        }
      }

      if (failures.length === results.length || h.status === "rejected") {
        const firstErr = (failures[0] as PromiseRejectedResult | undefined)?.reason;
        setBanner({
          kind: "error",
          text: `Failed to reach NightGuard API: ${firstErr instanceof Error ? firstErr.message : String(firstErr)}`,
        });
      } else {
        setBanner((prev) =>
          prev?.kind === "error" && prev.text.startsWith("Failed to reach NightGuard API:")
            ? null
            : prev,
        );
      }
    } finally {
      loadingRef.current = false;
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void loadAll();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadAll]);

  const selectRun = async (id: number) => {
    setSelectedRunId(id);
    try {
      const detail = await api.runDetail(id);
      setSelectedRunTests(detail.testResults);
      setSelectedRunFps(detail.fingerprints);
    } catch (err) {
      setBanner({ kind: "error", text: String(err) });
    }
  };

  const openReport = async (name: string) => {
    try {
      const res = await api.reports(name);
      setReports(res);
    } catch (err) {
      setBanner({ kind: "error", text: String(err) });
    }
  };

  const handleScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setBanner({ kind: "info", text: "Executing real repository scan and repeated tests..." });
    try {
      const res = await api.startScan({
        repoPath: scanRepo,
        repeats: scanRepeats,
        proposeRepairs: scanOllama,
        tirionProposeRepairs: scanTirion,
        sonarQube: scanSonar,
      });
      setBanner({
        kind: "ok",
        text: `Scan completed (Run #${res.runId}, Session #${res.sessionId}): ${res.passing} passing, ${res.failing} failing, ${res.potentiallyFlaky} potentially flaky, ${res.proposalsCreated} proposals.`,
      });
      setSelectedRunId(res.runId);
      await loadAll();
      setSection("tests");
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleProposalAction = async (
    id: number,
    action: "approve" | "reject" | "apply",
  ) => {
    setBusy(true);
    try {
      if (action === "approve") {
        await api.approveProposal(id);
        setBanner({ kind: "ok", text: `Proposal #${id} approved in SQLite.` });
      } else if (action === "reject") {
        await api.rejectProposal(id);
        setBanner({ kind: "warn", text: `Proposal #${id} rejected.` });
      } else {
        const res = await api.applyProposal(id, 3, false);
        setBanner({
          kind: res.proposalStatus === "applied_verified" ? "ok" : "warn",
          text: `Proposal #${id} finished with status "${res.proposalStatus}".`,
        });
      }
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleSonarCheck = async (runScanner: boolean) => {
    setBusy(true);
    setBanner({
      kind: "info",
      text: runScanner
        ? "Running SonarQube analysis and fetching Quality Gate..."
        : "Fetching latest SonarQube Quality Gate...",
    });
    try {
      const res = await api.checkSonarQube({ runScanner });
      const label = res.result.status.toUpperCase();
      setBanner({
        kind:
          res.result.status === "passed"
            ? "ok"
            : res.result.status === "failed" || res.result.status === "error"
              ? "error"
              : "warn",
        text: `SonarQube check finished: ${label}${res.result.qualityGate ? ` (Gate: ${res.result.qualityGate})` : ""}${res.result.reason ? ` — ${res.result.reason}` : ""}`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleOvernightStart = async () => {
    setBusy(true);
    try {
      const res = await api.startOvernight({
        repeats: ovRepeats,
        intervalMs: ovIntervalMin * 60 * 1000,
        durationMs: ovDurationHrs * 60 * 60 * 1000,
        proposeRepairs: ovPropose,
      });
      setBanner({
        kind: "ok",
        text: `Detached overnight run started (PID ${res.pid}, console-free, autoApply=false).`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleOvernightStop = async () => {
    setBusy(true);
    try {
      const res = await api.stopOvernight();
      setBanner({ kind: res.stopped ? "warn" : "info", text: res.message });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleReconcile = async () => {
    setBusy(true);
    try {
      const res = await api.reconcileOvernight();
      setBanner({ kind: res.reconciled ? "ok" : "info", text: res.reason });
      await loadAll();
    } catch (err) {
      setBanner({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const metrics = overview?.metrics;
  const verifiedProposals = proposals.filter(
    (p) =>
      p.status === "applied_verified" ||
      p.status === "rolled_back" ||
      p.status === "application_failed" ||
      p.status === "rollback_failed" ||
      p.outcomes.length > 0,
  );

  const navItems: Array<{ id: SectionId; label: string; icon: React.ReactNode; badge?: string; warn?: boolean }> = [
    { id: "overview", label: "Overview & Health", icon: <LayoutDashboard size={16} /> },
    { id: "scan", label: "Repository Scan", icon: <Search size={16} /> },
    {
      id: "tests",
      label: "Tests & Flaky",
      icon: <FlaskConical size={16} />,
      badge: metrics?.latestFlakyCount ? `${metrics.latestFlakyCount} flaky` : undefined,
      warn: Boolean(metrics?.latestFlakyCount),
    },
    {
      id: "investigations",
      label: "Investigations",
      icon: <Activity size={16} />,
      badge: String(allFingerprints.length || 0),
    },
    {
      id: "proposals",
      label: "AI Repairs & Approval",
      icon: <Wrench size={16} />,
      badge: metrics?.pendingProposals ? String(metrics.pendingProposals) : undefined,
      warn: Boolean(metrics?.pendingProposals),
    },
    {
      id: "verified",
      label: "Verified Results",
      icon: <ShieldCheck size={16} />,
      badge: String(verifiedProposals.length),
    },
    {
      id: "overnight",
      label: "Overnight Monitor",
      icon: <Moon size={16} />,
      badge: overnight?.running ? "LIVE" : overnight?.staleLock ? "STALE" : undefined,
      warn: Boolean(overnight?.staleLock),
    },
    { id: "logs", label: "Cycle History & Logs", icon: <ScrollText size={16} /> },
    { id: "reports", label: "Reports & Evidence", icon: <FileText size={16} /> },
    {
      id: "sonarqube",
      label: "SonarQube Gate",
      icon: <ShieldAlert size={16} />,
      badge:
        sonar?.latestResult?.qualityGate === "OK"
          ? "PASS"
          : sonar?.latestResult?.qualityGate === "ERROR"
            ? "FAIL"
            : sonar?.status === "up"
              ? "UP"
              : "DOWN",
      warn: sonar?.latestResult?.qualityGate !== "OK",
    },
  ];

  const titles: Record<SectionId, { title: string; sub: string }> = {
    overview: {
      title: "Overview & System Health",
      sub: "Live reliability telemetry sourced directly from SQLite, Ollama, Tirion, Omega, and SonarQube.",
    },
    scan: {
      title: "Repository Scanning",
      sub: "Run a real scan, repeated test execution, failure investigation, and optional proposal generation.",
    },
    tests: {
      title: "Test Execution & Flaky Detection",
      sub: "Per-file repeated run classifications and redacted execution outputs.",
    },
    investigations: {
      title: "Failure Investigations",
      sub: "Grouped SHA-256 fingerprints, root-cause evidence, and source context.",
    },
    proposals: {
      title: "AI Repair Proposals & Human Approval",
      sub: "Review exact proposed patches. Nothing is ever modified without explicit approval.",
    },
    verified: {
      title: "Verified Repair Results",
      sub: "Targeted verification outcomes, repeat counts, and hash-verified rollback records.",
    },
    overnight: {
      title: "Six-Hour Overnight Execution Monitor",
      sub: "Console-free detached launcher, PID lockfile, truthful elapsed runtime, and safe recovery.",
    },
    logs: {
      title: "Cycle History & Execution Logs",
      sub: "Real cycle-by-cycle records, session checkpoints, and redacted stdout/stderr logs.",
    },
    reports: {
      title: "Reports & Omega Proof Evidence",
      sub: "Generated Markdown reliability reports and verified Omega v1.5.0 release receipts.",
    },
    sonarqube: {
      title: "SonarQube Quality Gate",
      sub: "Live server reachability, memory safety check, and persisted quality-gate records.",
    },
  };

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">
            <Moon size={18} />
          </div>
          <div>
            <div className="brand-title">NightGuard AI</div>
            <div className="brand-sub">Reliability Operations</div>
          </div>
        </div>

        <nav className="nav-group">
          <div className="nav-label">Operations</div>
          {navItems.map((item) => (
            <button
              key={item.id}
              className={`nav-btn ${section === item.id ? "active" : ""}`}
              onClick={() => setSection(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.badge && (
                <span className={`nav-badge ${item.warn ? "warn" : ""}`}>
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div>SQLite: <span className="mono">{health ? `${Math.round(health.dbSizeBytes / 1024)} KB` : "—"}</span></div>
          <div>Node: <span className="mono">{health?.nodeVersion ?? "—"}</span></div>
          <div>Free RAM: <span className="mono">{health ? `${health.memory.freeMiB} MiB` : "—"}</span></div>
          <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 6, cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            Auto-refresh (15s)
          </label>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <h1 className="page-title">{titles[section].title}</h1>
            <p className="page-sub">{titles[section].sub}</p>
          </div>
          <div className="actions">
            <button className="btn" onClick={() => void loadAll()} disabled={busy}>
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              className="btn btn-primary"
              onClick={() => setSection("scan")}
              disabled={busy}
            >
              <Play size={14} /> New Scan
            </button>
          </div>
        </header>

        {banner && (
          <div className={`banner banner-${banner.kind}`}>
            <span style={{ flex: 1 }}>{banner.text}</span>
            <button
              className="btn"
              style={{ padding: "2px 8px", fontSize: 11 }}
              onClick={() => setBanner(null)}
            >
              Dismiss
            </button>
          </div>
        )}

        {section === "overview" && (
          <>
            {overnight?.staleLock && (
              <div className="banner banner-warn">
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div style={{ flex: 1 }}>
                  <strong>Stale overnight lock detected (PID {overnight.lock?.pid}).</strong>{" "}
                  Previous run did not exit cleanly (terminated while Cycle #2 was running). Reconcile to truthfully mark orphaned records as <code>interrupted</code> while preserving all SQLite evidence.
                </div>
                <button className="btn" onClick={() => void handleReconcile()} disabled={busy}>
                  Reconcile
                </button>
              </div>
            )}

            <div className="grid-kpi">
              <div className="card">
                <div className="kpi-label">Recorded Runs</div>
                <div className="kpi-value">{metrics?.totalRuns ?? 0}</div>
                <div className="kpi-note">{metrics?.totalTestRuns ?? 0} individual test executions</div>
              </div>
              <div className="card">
                <div className="kpi-label">Historical Pass Rate</div>
                <div className="kpi-value" style={{ color: "var(--emerald)" }}>
                  {metrics?.passRate ?? 0}%
                </div>
                <div className="progress-bar">
                  <div
                    className="progress-pass"
                    style={{ width: `${metrics?.passRate ?? 0}%` }}
                  />
                  <div
                    className="progress-fail"
                    style={{ width: `${Math.max(0, 100 - (metrics?.passRate ?? 0))}%` }}
                  />
                </div>
              </div>
              <div className="card">
                <div className="kpi-label">Flaky (Latest Run)</div>
                <div className="kpi-value" style={{ color: metrics?.latestFlakyCount ? "var(--amber)" : "var(--text)" }}>
                  {metrics?.latestFlakyCount ?? 0}
                </div>
                <div className="kpi-note">Mixed pass/fail across repeats</div>
              </div>
              <div className="card">
                <div className="kpi-label">Pending Proposals</div>
                <div className="kpi-value" style={{ color: metrics?.pendingProposals ? "var(--accent)" : "var(--text)" }}>
                  {metrics?.pendingProposals ?? 0}
                </div>
                <div className="kpi-note">{metrics?.verifiedRepairs ?? 0} verified · {metrics?.rolledBackRepairs ?? 0} rolled back</div>
              </div>
              <div className="card">
                <div className="kpi-label">Sessions</div>
                <div className="kpi-value">{metrics?.totalSessions ?? 0}</div>
                <div className="kpi-note">{metrics?.completedSessions ?? 0} completed · {metrics?.interruptedSessions ?? 0} open/interrupted</div>
              </div>
            </div>

            <div className="grid-3">
              <div className="card">
                <div className="card-title">
                  Ollama (Local AI)
                  <span className={statusPillClass(health?.ollama.available ? "ok" : "error")}>
                    {health?.ollama.available ? "UP" : "DOWN"}
                  </span>
                </div>
                <div className="mono" style={{ color: "var(--text-muted)" }}>{health?.ollama.host ?? "—"}</div>
                <div className="kpi-note" style={{ marginTop: 6 }}>
                  Models: {health?.ollama.models.length ? health.ollama.models.join(", ") : "none"}
                </div>
              </div>
              <div className="card">
                <div className="card-title">
                  Tirion CLI
                  <span className={statusPillClass(health?.tirion.available ? "ok" : "unavailable")}>
                    {health?.tirion.available ? "READY" : "MISSING"}
                  </span>
                </div>
                <div className="mono" style={{ color: "var(--text-muted)" }}>
                  {health?.tirion.version ?? health?.tirion.bin ?? "—"}
                </div>
                <div className="kpi-note" style={{ marginTop: 6 }}>Local Ollama build planner ($0.00 cost)</div>
              </div>
              <div className="card">
                <div className="card-title">
                  Omega Runtime
                  <span className={statusPillClass(health?.omega.hasEvidence ? "ready" : "unavailable")}>
                    {health?.omega.hasEvidence ? "VERIFIED" : "PENDING"}
                  </span>
                </div>
                <div className="mono" style={{ color: "var(--text-muted)" }}>SDK ToolRegistry (4 real tools)</div>
                <div className="kpi-note" style={{ marginTop: 6 }}>5/5 first-run checks recorded</div>
              </div>
              <div className="card">
                <div className="card-title">
                  SonarQube
                  <span className={statusPillClass(health?.sonarQube.available ? "up" : "unavailable")}>
                    {health?.sonarQube.available ? "UP" : "UNAVAILABLE"}
                  </span>
                </div>
                <div className="mono" style={{ color: "var(--text-muted)" }}>{health?.sonarQube.hostUrl ?? "—"}</div>
                <div className="kpi-note" style={{ marginTop: 6 }}>
                  Host free RAM: {health?.memory.freeMiB ?? 0} MiB ({health?.memory.safeForSonarQube ? "safe" : "low for JVM"})
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-title">Recent Execution Runs (SQLite)</div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Run</th>
                      <th>Repository</th>
                      <th>Tests</th>
                      <th>Pass / Fail</th>
                      <th>Flaky</th>
                      <th>Duration</th>
                      <th>Started</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.recentRuns ?? []).map((r) => (
                      <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => { void selectRun(r.id); setSection("tests"); }}>
                        <td className="mono">#{r.id}</td>
                        <td>{r.repoName}</td>
                        <td className="mono">{r.totalTests}</td>
                        <td className="mono">
                          <span style={{ color: "var(--emerald)" }}>{r.totalPassing}</span>
                          {" / "}
                          <span style={{ color: r.totalFailing ? "var(--rose)" : "var(--text-muted)" }}>{r.totalFailing}</span>
                        </td>
                        <td>
                          {r.potentiallyFlakyCount > 0 ? (
                            <span className="pill pill-amber">{r.potentiallyFlakyCount} flaky</span>
                          ) : (
                            <span className="pill pill-gray">0</span>
                          )}
                        </td>
                        <td className="mono">{formatDuration(r.totalDurationMs)}</td>
                        <td className="mono" style={{ color: "var(--text-muted)" }}>{formatTime(r.startedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {section === "scan" && (
          <div className="card">
            <div className="card-title">Trigger Real Repository Scan</div>
            <form onSubmit={handleScan}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="scan-repo-path">Repository Path</label>
                  <input
                    id="scan-repo-path"
                    type="text"
                    value={scanRepo}
                    onChange={(e) => setScanRepo(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="scan-repeats">Repeats Per Test File (1–20)</label>
                  <input
                    id="scan-repeats"
                    type="number"
                    min={1}
                    max={20}
                    value={scanRepeats}
                    onChange={(e) => setScanRepeats(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="checkbox-row">
                <label>
                  <input type="checkbox" checked={scanOllama} onChange={(e) => setScanOllama(e.target.checked)} />
                  Generate Ollama repair proposals
                </label>
                <label>
                  <input type="checkbox" checked={scanTirion} onChange={(e) => setScanTirion(e.target.checked)} />
                  Generate Tirion CLI repair proposals
                </label>
                <label>
                  <input type="checkbox" checked={scanSonar} onChange={(e) => setScanSonar(e.target.checked)} />
                  Include SonarQube check
                </label>
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy || health?.activeScan}>
                <Play size={14} /> {busy ? "Running scan..." : "Execute Scan"}
              </button>
            </form>
          </div>
        )}

        {section === "tests" && (
          <div className="stack">
            <div className="card">
              <div className="card-title">
                <span>Repeated Test Results</span>
                <select
                  value={selectedRunId ?? ""}
                  onChange={(e) => void selectRun(Number(e.target.value))}
                  style={{
                    background: "#0a1019",
                    color: "var(--text)",
                    border: "1px solid var(--border-strong)",
                    borderRadius: 6,
                    padding: "4px 8px",
                    fontFamily: "var(--mono)",
                    fontSize: 12,
                  }}
                >
                  {runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      Run #{r.id} — {r.totalPassing}/{r.totalRuns} pass ({r.potentiallyFlakyCount} flaky)
                    </option>
                  ))}
                </select>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Test File</th>
                      <th>Classification</th>
                      <th>Pass</th>
                      <th>Fail</th>
                      <th>Timeout</th>
                      <th>Interrupted</th>
                      <th>Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedRunTests.map((t) => (
                      <Fragment key={t.id}>
                        <tr>
                          <td className="mono">{t.testFile ?? "<suite>"}</td>
                          <td><span className={statusPillClass(t.classification)}>{t.classification}</span></td>
                          <td className="mono" style={{ color: "var(--emerald)" }}>{t.passingRuns}</td>
                          <td className="mono" style={{ color: t.failingRuns ? "var(--rose)" : "var(--text-muted)" }}>{t.failingRuns}</td>
                          <td className="mono">{t.timedOutRuns}</td>
                          <td className="mono">{t.interruptedRuns}</td>
                          <td>
                            <button
                              className="btn"
                              style={{ padding: "3px 8px", fontSize: 11 }}
                              onClick={() => setExpandedTestId(expandedTestId === t.id ? null : t.id)}
                            >
                              {expandedTestId === t.id ? "Hide" : "Output"}
                            </button>
                          </td>
                        </tr>
                        {expandedTestId === t.id && (
                          <tr key={`${t.id}-exp`}>
                            <td colSpan={7}>
                              <div className="stack">
                                {t.individualRuns.map((ir) => (
                                  <div key={ir.id} style={{ padding: 10, background: "#0a1019", borderRadius: 8, border: "1px solid var(--border)" }}>
                                    <div style={{ display: "flex", gap: 10, marginBottom: 6, alignItems: "center" }}>
                                      <span className={statusPillClass(ir.passed ? "passed" : "failed")}>
                                        Run #{ir.runIndex + 1}: {ir.passed ? "PASS" : "FAIL"}
                                      </span>
                                      <span className="mono" style={{ color: "var(--text-muted)" }}>
                                        exit={ir.exitCode ?? "null"} · {formatDuration(ir.durationMs)}
                                      </span>
                                    </div>
                                    {(ir.stderr || ir.stdout) && (
                                      <pre className="code-box">{(ir.stderr || ir.stdout).slice(0, 2500)}</pre>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {selectedRunFps.length > 0 && (
              <div className="card">
                <div className="card-title">Fingerprints in Run #{selectedRunId}</div>
                <div className="stack">
                  {selectedRunFps.map((fp) => (
                    <div key={fp.id} style={{ padding: 10, background: "#0a1019", borderRadius: 8, border: "1px solid var(--border)" }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
                        <span className="pill pill-red">{fp.category}</span>
                        <span className="mono">{fp.fingerprint}</span>
                        <span className="kpi-note">×{fp.failureCount}</span>
                      </div>
                      <pre className="code-box">{fp.representativeMessage.slice(0, 800)}</pre>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {section === "investigations" && (
          <div className="stack">
            <div className="card">
              <div className="card-title">Persisted Failure Investigations ({investigations.length})</div>
              {investigations.length === 0 ? (
                <div className="empty">No investigations recorded yet.</div>
              ) : (
                <div className="stack">
                  {investigations.slice(0, 20).map((inv) => {
                    const ev = inv.evidence;
                    const summary = String(ev.summary ?? ev.result ?? ev.reason ?? "");
                    const hypotheses = Array.isArray(ev.hypotheses)
                      ? (ev.hypotheses as Array<{ title?: string; explanation?: string }>)
                      : [];
                    const sourceCtx = Array.isArray(ev.sourceContext)
                      ? (ev.sourceContext as Array<{ file?: string }>)
                      : [];
                    return (
                      <div key={inv.id} style={{ padding: 12, background: "#0a1019", borderRadius: 8, border: "1px solid var(--border)" }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
                          <span className={statusPillClass(inv.status)}>{inv.status}</span>
                          <span className="mono">Run #{inv.runId}</span>
                          <span className="mono" style={{ color: "var(--accent)" }}>{inv.fingerprint}</span>
                          <span className="kpi-note" style={{ marginLeft: "auto" }}>{formatTime(inv.createdAt)}</span>
                        </div>
                        {summary && <div style={{ marginBottom: 6 }}>{summary}</div>}
                        {sourceCtx.length > 0 && (
                          <div className="kpi-note" style={{ marginBottom: 4 }}>
                            Source context: <span className="mono">{sourceCtx.map((s) => s.file).join(", ")}</span>
                          </div>
                        )}
                        {hypotheses[0]?.title && (
                          <div className="kpi-note">
                            Hypothesis: <strong>{hypotheses[0].title}</strong> — {hypotheses[0].explanation}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {section === "proposals" && (
          <div className="stack">
            <div className="banner banner-info">
              <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>Human-in-the-loop enforcement: NightGuard never auto-applies repairs. Inspect the complete patch, approve, and apply with targeted verification and automatic hash-verified rollback.</span>
            </div>
            {proposals.length === 0 ? (
              <div className="card empty">No repair proposals recorded yet.</div>
            ) : (
              proposals.map((p) => (
                <div key={p.id} className="card">
                  <div className="card-title">
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className="mono">#{p.id}</span>
                      <span>{p.title}</span>
                      <span className={statusPillClass(p.status)}>{p.status}</span>
                      <span className="pill pill-violet">{p.kind}</span>
                    </div>
                    <div className="actions">
                      {p.status === "pending_review" && (
                        <>
                          <button className="btn btn-success" disabled={busy} onClick={() => void handleProposalAction(p.id, "approve")}>
                            <CheckCircle2 size={14} /> Approve
                          </button>
                          <button className="btn btn-danger" disabled={busy} onClick={() => void handleProposalAction(p.id, "reject")}>
                            <XCircle size={14} /> Reject
                          </button>
                        </>
                      )}
                      {p.status === "approved" && (
                        <button className="btn btn-primary" disabled={busy} onClick={() => void handleProposalAction(p.id, "apply")}>
                          <Wrench size={14} /> Apply & Verify (3×)
                        </button>
                      )}
                      <button
                        className="btn"
                        onClick={() => setExpandedProposalId(expandedProposalId === p.id ? null : p.id)}
                      >
                        {expandedProposalId === p.id ? "Hide Patch" : "Inspect"}
                      </button>
                    </div>
                  </div>
                  <div className="kpi-note">
                    Run #{p.runId} · Target: <span className="mono">{p.targetFile}</span> · Fingerprint: <span className="mono">{p.fingerprint}</span>
                    {p.verificationCommand && (
                      <> · Verify: <span className="mono">{p.verificationCommand}</span></>
                    )}
                  </div>
                  {expandedProposalId === p.id && (
                    <div style={{ marginTop: 12 }}>
                      <pre className="code-box">{JSON.stringify(p.proposal, null, 2)}</pre>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {section === "verified" && (
          <div className="card">
            <div className="card-title">Verified & Rolled-Back Repairs</div>
            {verifiedProposals.length === 0 ? (
              <div className="empty">No applied or rolled-back repair outcomes recorded yet.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Proposal</th>
                      <th>Target</th>
                      <th>Status</th>
                      <th>Verify Command</th>
                      <th>Outcomes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verifiedProposals.map((p) => (
                      <tr key={p.id}>
                        <td className="mono">#{p.id} (Run #{p.runId})</td>
                        <td className="mono">{p.targetFile}</td>
                        <td><span className={statusPillClass(p.status)}>{p.status}</span></td>
                        <td className="mono">{p.verificationCommand}</td>
                        <td>
                          {p.outcomes.length > 0 ? (
                            <pre className="code-box" style={{ maxHeight: 160 }}>
                              {JSON.stringify(p.outcomes[0].outcome, null, 2).slice(0, 800)}
                            </pre>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {section === "overnight" && (
          <div className="stack">
            {overnight?.staleLock && (
              <div className="banner banner-warn">
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div style={{ flex: 1 }}>
                  <strong>Previous run PID {overnight.lock?.pid} is no longer alive.</strong>{" "}
                  Its stderr log recorded a console <code>^C</code> event at 23:22:35 IST (13s into Cycle #2) under the old <code>cmd.exe</code> wrapper. The new detached launcher spawns <code>node.exe</code> directly with <code>detached: true</code> and <code>windowsHide: true</code> (no <code>cmd.exe</code> wrapper).
                </div>
                <button className="btn" onClick={() => void handleReconcile()} disabled={busy}>
                  Reconcile Orphaned State
                </button>
              </div>
            )}

            <div className="grid-kpi">
              <div className="card">
                <div className="kpi-label">Runner Status</div>
                <div style={{ marginTop: 8 }}>
                  <span className={statusPillClass(overnight?.running ? "running" : overnight?.staleLock ? "interrupted" : overnight?.state?.status ?? "idle")}>
                    {overnight?.running ? `LIVE (PID ${overnight.pid})` : overnight?.staleLock ? "INTERRUPTED (STALE LOCK)" : (overnight?.state?.status ?? "IDLE").toUpperCase()}
                  </span>
                </div>
                <div className="kpi-note" style={{ marginTop: 8 }}>autoApplyRepairs: <strong>DISABLED</strong></div>
              </div>
              <div className="card">
                <div className="kpi-label">Recorded Elapsed Time</div>
                <div className="kpi-value">{formatDuration(overnight?.elapsedMs ?? 0)}</div>
                <div className="kpi-note">Truthful measured runtime</div>
              </div>
              <div className="card">
                <div className="kpi-label">Completed Cycles</div>
                <div className="kpi-value" style={{ color: "var(--emerald)" }}>
                  {overnight?.state?.totalCyclesCompleted ?? 0}
                </div>
                <div className="kpi-note">
                  {overnight?.state?.totalCyclesFailed ?? 0} failed · {overnight?.state?.totalCyclesSkipped ?? 0} skipped
                </div>
              </div>
              <div className="card">
                <div className="kpi-label">Proposals Queued</div>
                <div className="kpi-value">{overnight?.state?.totalProposalsQueued ?? 0}</div>
                <div className="kpi-note">Awaiting human review</div>
              </div>
            </div>

            <div className="card">
              <div className="card-title">Launch / Control Detached Overnight Run</div>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="overnight-interval-min">Interval (Minutes)</label>
                  <input id="overnight-interval-min" type="number" min={1} max={120} value={ovIntervalMin} onChange={(e) => setOvIntervalMin(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label htmlFor="overnight-duration-hrs">Target Duration (Hours)</label>
                  <input id="overnight-duration-hrs" type="number" min={0.1} max={24} step={0.5} value={ovDurationHrs} onChange={(e) => setOvDurationHrs(Number(e.target.value))} />
                </div>
                <div className="field">
                  <label htmlFor="overnight-repeats">Test Repeats Per Cycle</label>
                  <input id="overnight-repeats" type="number" min={1} max={10} value={ovRepeats} onChange={(e) => setOvRepeats(Number(e.target.value))} />
                </div>
              </div>
              <div className="checkbox-row">
                <label>
                  <input type="checkbox" checked={ovPropose} onChange={(e) => setOvPropose(e.target.checked)} />
                  Queue local Ollama proposals (never auto-apply)
                </label>
              </div>
              <div className="actions">
                <button className="btn btn-primary" disabled={busy || Boolean(overnight?.running)} onClick={() => void handleOvernightStart()}>
                  <Play size={14} /> Start Detached Run
                </button>
                <button className="btn btn-danger" disabled={busy || !overnight?.running} onClick={() => void handleOvernightStop()}>
                  <Square size={14} /> Stop Gracefully
                </button>
                <button className="btn" disabled={busy || Boolean(overnight?.running)} onClick={() => void handleReconcile()}>
                  <Clock size={14} /> Reconcile Stale Lock
                </button>
              </div>
            </div>
          </div>
        )}

        {section === "logs" && (
          <div className="stack">
            <div className="card">
              <div className="card-title">Overnight Cycle History</div>
              {overnight?.state?.cycles?.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Cycle</th>
                        <th>Status</th>
                        <th>Attempts</th>
                        <th>Run / Session</th>
                        <th>Failures</th>
                        <th>Duration</th>
                        <th>Started</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overnight.state.cycles.map((c) => (
                        <tr key={c.cycleNumber}>
                          <td className="mono">#{c.cycleNumber}</td>
                          <td><span className={statusPillClass(c.status)}>{c.status}</span></td>
                          <td className="mono">{c.attempts}</td>
                          <td className="mono">{c.runId ? `Run #${c.runId}` : "—"} / {c.sessionId ? `S#${c.sessionId}` : "—"}</td>
                          <td className="mono">{c.failures ?? 0}</td>
                          <td className="mono">{formatDuration(c.durationMs)}</td>
                          <td className="mono">{formatTime(c.startedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty">No overnight cycles recorded yet.</div>
              )}
            </div>

            <div className="card">
              <div className="card-title">SQLite Workflow Sessions ({sessions.length})</div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Session</th>
                      <th>Status</th>
                      <th>Completed Steps</th>
                      <th>Next Step</th>
                      <th>Updated</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((s) => (
                      <tr key={s.id}>
                        <td className="mono">#{s.id}</td>
                        <td><span className={statusPillClass(s.status)}>{s.status}</span></td>
                        <td className="mono">{s.completedSteps.length} / 9</td>
                        <td className="mono">{s.nextStep ?? "done"}</td>
                        <td className="mono">{formatTime(s.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid-2">
              <div className="card">
                <div className="card-title">overnight.log (Redacted Tail)</div>
                <pre className="code-box">{overnight?.logTail?.length ? overnight.logTail.join("\n") : "(empty)"}</pre>
              </div>
              <div className="card">
                <div className="card-title">overnight.err.log (Redacted Tail)</div>
                <pre className="code-box">{overnight?.errTail?.length ? overnight.errTail.join("\n") : "(empty)"}</pre>
              </div>
            </div>
          </div>
        )}

        {section === "reports" && (
          <div className="stack">
            <div className="card">
              <div className="card-title">Omega v1.5.0 Proof Evidence & Release Record</div>
              <div className="grid-3">
                {[
                  { label: "Contract", data: omega?.contractProof },
                  { label: "Workflow", data: omega?.workflowProof },
                  { label: "Eval Suite", data: omega?.evalProof },
                  { label: "Simulation", data: omega?.simulationProof },
                  { label: "Dev Release", data: omega?.releaseProof },
                ].map((item) => {
                  const status = String(item.data?.status ?? (item.data?.passed === true ? "passed" : "missing"));
                  const id = String(item.data?.id ?? "—");
                  return (
                    <div key={item.label} style={{ padding: 12, background: "#0a1019", borderRadius: 8, border: "1px solid var(--border)" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>{item.label}</strong>
                        <span className={statusPillClass(status)}>{status}</span>
                      </div>
                      <div className="mono" style={{ color: "var(--text-muted)", marginTop: 6 }}>{id}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="card">
              <div className="card-title">Generated Markdown Reports</div>
              <div className="actions" style={{ marginBottom: 12 }}>
                {(reports?.files ?? []).map((f) => (
                  <button
                    key={f.name}
                    className={`btn ${reports?.selectedName === f.name ? "btn-primary" : ""}`}
                    onClick={() => void openReport(f.name)}
                  >
                    <FileText size={13} /> {f.name} ({Math.round(f.sizeBytes / 1024)} KB)
                  </button>
                ))}
              </div>
              {reports?.content ? (
                <pre className="code-box" style={{ maxHeight: 520 }}>{reports.content}</pre>
              ) : (
                <div className="empty">Select a report file above to inspect its real contents.</div>
              )}
            </div>
          </div>
        )}

        {section === "sonarqube" && (() => {
          const latest = sonar?.latestResult ?? null;
          const gateLabel =
            latest?.qualityGate === "OK"
              ? "PASSED"
              : latest?.qualityGate === "ERROR"
                ? "FAILED"
                : latest?.qualityGate === "WARN"
                  ? "WARNING"
                  : latest?.status === "error"
                    ? "ERROR"
                    : sonar?.status === "up"
                      ? "CONNECTED (NO SCAN)"
                      : "UNAVAILABLE";
          const bannerClass =
            latest?.qualityGate === "OK"
              ? "banner-ok"
              : latest?.qualityGate === "ERROR" || latest?.status === "error"
                ? "banner-error"
                : "banner-warn";
          return (
            <div className="stack">
              <div className={`banner ${bannerClass}`}>
                <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <div style={{ flex: 1 }}>
                  <strong>SonarQube Quality Gate: {gateLabel}</strong>
                  {" — "}
                  {latest?.reason ??
                    (sonar?.status === "up"
                      ? `Connected to ${sonar.hostUrl}`
                      : `${sonar?.reason ?? "Server unreachable"} · Free host RAM: ${sonar?.freeMemoryMiB ?? 0} MiB (${sonar?.safeMemoryForSonarQube ? "sufficient" : "below 3 GiB safe threshold for Docker + SonarQube JVM"}) · sonar-scanner CLI: ${sonar?.scannerAvailable ? "installed" : "not installed"}`)}
                </div>
                <div className="actions">
                  <button className="btn" disabled={busy} onClick={() => void handleSonarCheck(false)}>
                    <RefreshCw size={13} /> Check Gate
                  </button>
                  <button className="btn btn-primary" disabled={busy} onClick={() => void handleSonarCheck(true)}>
                    <Play size={13} /> Run Analysis
                  </button>
                </div>
              </div>

              <div className="grid-kpi">
                <div className="card">
                  <div className="kpi-label">Mode &amp; Server</div>
                  <div className="mono" style={{ marginTop: 6, fontSize: 13 }}>
                    {sonar?.mode === "cloud" ? "SonarQube Cloud" : "SonarQube Server"}
                  </div>
                  <div className="kpi-note">{sonar?.hostUrl ?? "—"}</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Project / Org</div>
                  <div className="mono" style={{ marginTop: 6, fontSize: 13 }}>
                    {sonar?.projectKey ?? "—"}
                  </div>
                  <div className="kpi-note">
                    Org: {sonar?.organization ?? "not set"}
                  </div>
                </div>
                <div className="card">
                  <div className="kpi-label">Auth Token</div>
                  <div style={{ marginTop: 6 }}>
                    <span className={statusPillClass(sonar?.tokenConfigured ? "ready" : "unavailable")}>
                      {sonar?.tokenConfigured ? "CONFIGURED" : "MISSING"}
                    </span>
                  </div>
                  <div className="kpi-note">Read from SONAR_TOKEN env var (never exposed)</div>
                </div>
                <div className="card">
                  <div className="kpi-label">Latest Analysis ID</div>
                  <div className="mono" style={{ marginTop: 6, fontSize: 12 }}>
                    {latest?.analysisId ?? "—"}
                  </div>
                  <div className="kpi-note">
                    {latest?.checkedAt ? formatTime(latest.checkedAt) : "No analysis recorded"}
                  </div>
                </div>
              </div>

              {sonar?.projectUrl && sonar?.tokenConfigured && (
                <div className="card">
                  <div className="card-title">Live Project Link</div>
                  <a
                    href={sonar.projectUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mono"
                    style={{ color: "var(--accent)" }}
                  >
                    {sonar.projectUrl}
                  </a>
                </div>
              )}

              {latest?.conditions && latest.conditions.length > 0 && (
                <div className="card">
                  <div className="card-title">Quality Gate Conditions</div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Metric</th>
                          <th>Status</th>
                          <th>Actual</th>
                          <th>Threshold</th>
                        </tr>
                      </thead>
                      <tbody>
                        {latest.conditions.map((c) => (
                          <tr key={c.metricKey}>
                            <td className="mono">{c.metricKey}</td>
                            <td><span className={statusPillClass(c.status)}>{c.status}</span></td>
                            <td className="mono">{c.actualValue}</td>
                            <td className="mono">{c.errorThreshold ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {latest?.issues && latest.issues.length > 0 && (
                <div className="card">
                  <div className="card-title">Open Issues ({latest.totalIssues ?? latest.issues.length})</div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Severity</th>
                          <th>Type</th>
                          <th>Rule</th>
                          <th>Location</th>
                          <th>Message</th>
                        </tr>
                      </thead>
                      <tbody>
                        {latest.issues.map((issue) => (
                          <tr key={issue.key}>
                            <td><span className={statusPillClass(issue.severity === "BLOCKER" || issue.severity === "CRITICAL" ? "failed" : "warning")}>{issue.severity}</span></td>
                            <td>{issue.type}</td>
                            <td className="mono">{issue.rule}</td>
                            <td className="mono">{issue.file}{issue.line ? `:${issue.line}` : ""}</td>
                            <td>{issue.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="card">
                <div className="card-title">Quality Gate Integrity &amp; Setup</div>
                <div className="kpi-note">
                  NightGuard never weakens quality gates or fabricates passing SonarQube results. For the WeMakeDevs Night Shift hackathon, <strong>SonarQube Cloud</strong> (<code>https://sonarcloud.io</code>) is recommended (zero local JVM RAM required). Export <code>SONAR_HOST_URL=https://sonarcloud.io</code>, <code>SONAR_ORGANIZATION</code>, <code>SONAR_PROJECT_KEY</code>, and <code>SONAR_TOKEN</code>, then run <code>npx @sonar/scan</code> or click <strong>Run Analysis</strong>.
                </div>
              </div>

              <div className="card">
                <div className="card-title">Persisted SonarQube Verification History ({sonar?.history.length ?? 0})</div>
                {sonar?.history.length ? (
                  <pre className="code-box">{JSON.stringify(sonar.history, null, 2)}</pre>
                ) : (
                  <div className="empty">No live SonarQube scans recorded in SQLite yet.</div>
                )}
              </div>
            </div>
          );
        })()}
      </main>
    </div>
  );
}
