import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { freemem, totalmem } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { scanRepository } from "./scanner.js";
import { discoverTestsFromMetadata } from "./discovery.js";
import { executeTestFiles } from "./executor.js";
import { classifyAll, summarizeFlaky } from "./flaky.js";
import { groupFailuresFromResults } from "./fingerprint.js";
import { EvidenceStore, saveExecutionToStore } from "./store.js";
import { generateReport } from "./report.js";
import { NightGuardAgent } from "./agent.js";
import { SessionManager } from "./session.js";
import { buildTargetedVerificationCommand } from "./repair.js";
import {
  analyzeWithSonarQube,
  isSonarQubeAvailable,
  checkSonarScannerAvailable,
  getSonarConfigSummary,
} from "./sonarqube.js";
import {
  getOvernightStatus,
  reconcileOrphanedOvernightState,
  spawnDetachedOvernight,
  stopOvernightProcess,
} from "./overnight.js";
import {
  generateRepairProposalWithTirionCli,
  isTirionCliAvailable,
} from "./tirion-integration.js";
import { LocalModelAdvisor } from "./model-advisor.js";
import { redactErrorMessage, redactSecrets, redactValue } from "./redact.js";

/**
 * NightGuard AI Backend API Server.
 *
 * Exposes real SQLite evidence, repository scanning, failure investigations,
 * human-in-the-loop AI repair proposal review/apply, overnight process control,
 * reports, Omega proof evidence, and SonarQube quality-gate status.
 *
 * Serves zero mock data; all metrics derive directly from SQLite and live checks.
 * Also serves the built React/Vite dashboard (`dashboard/dist/`) when present.
 */

export interface NightGuardServerOptions {
  repoPath?: string;
  dbPath?: string;
  port?: number;
  host?: string;
  staticDir?: string;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".md": "text/markdown; charset=utf-8",
  ".woff2": "font/woff2",
};

function isInsideDir(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target));
  return Boolean(rel && !rel.startsWith("..") && !isAbsolute(rel));
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(redactValue(body));
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function sendPreRedactedJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function sendError(res: ServerResponse, statusCode: number, error: unknown): void {
  sendJson(res, statusCode, { error: redactErrorMessage(error) });
}

function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (
    origin &&
    /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(origin)
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

async function readJsonBody(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error("Request body exceeds maximum size.");
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Request body must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

const jsonFileCache = new Map<string, { mtimeMs: number; size: number; value: unknown }>();

function readJsonFileSafe(filePath: string): unknown {
  if (!existsSync(filePath)) {
    jsonFileCache.delete(filePath);
    return null;
  }
  try {
    const st = statSync(filePath);
    const cached = jsonFileCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.value;
    }
    const value = redactValue(JSON.parse(readFileSync(filePath, "utf8")));
    jsonFileCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, value });
    return value;
  } catch {
    return null;
  }
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

async function probeOllama(): Promise<{
  available: boolean;
  host: string;
  models: string[];
}> {
  const host = stripTrailingSlashes(process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434");
  try {
    const response = await fetch(`${host}/api/tags`, {
      signal: AbortSignal.timeout(2_500),
    });
    if (!response.ok) return { available: false, host, models: [] };
    const data = (await response.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models ?? [])
      .map((m) => m.name)
      .filter((n): n is string => typeof n === "string");
    return { available: true, host, models };
  } catch {
    return { available: false, host, models: [] };
  }
}

function parsePositiveId(raw: string): number | null {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function normalizeRunRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    repoPath: String(row.repo_path ?? row.repoPath ?? ""),
    repoName: String(row.repo_name ?? row.repoName ?? ""),
    testCommand: (row.test_command ?? row.testCommand ?? null) as string | null,
    totalTests: Number(row.total_tests ?? row.totalTests ?? 0),
    totalRuns: Number(row.total_runs ?? row.totalRuns ?? 0),
    totalPassing: Number(row.total_passing ?? row.totalPassing ?? 0),
    totalFailing: Number(row.total_failing ?? row.totalFailing ?? 0),
    totalTimedOut: Number(row.total_timed_out ?? row.totalTimedOut ?? 0),
    totalInterrupted: Number(row.total_interrupted ?? row.totalInterrupted ?? 0),
    potentiallyFlakyCount: Number(row.potentially_flaky_count ?? row.potentiallyFlakyCount ?? 0),
    totalDurationMs: Number(row.total_duration_ms ?? row.totalDurationMs ?? 0),
    startedAt: String(row.started_at ?? row.startedAt ?? ""),
    finishedAt: (row.finished_at ?? row.finishedAt ?? null) as string | null,
    createdAt: String(row.created_at ?? row.createdAt ?? ""),
  };
}

function normalizeTestRow(row: Record<string, unknown>) {
  const rawRuns = Array.isArray(row.individualRuns) ? row.individualRuns : [];
  return {
    id: Number(row.id),
    runId: Number(row.run_id ?? row.runId ?? 0),
    testFile: (row.test_file ?? row.testFile ?? null) as string | null,
    command: String(row.command ?? ""),
    classification: String(row.classification ?? "unknown"),
    passingRuns: Number(row.passing_runs ?? row.passingRuns ?? 0),
    failingRuns: Number(row.failing_runs ?? row.failingRuns ?? 0),
    timedOutRuns: Number(row.timed_out_runs ?? row.timedOutRuns ?? 0),
    interruptedRuns: Number(row.interrupted_runs ?? row.interruptedRuns ?? 0),
    potentiallyFlaky: Boolean(row.potentially_flaky ?? row.potentiallyFlaky),
    consistentlyPassing: Boolean(row.consistently_passing ?? row.consistentlyPassing),
    consistentlyFailing: Boolean(row.consistently_failing ?? row.consistentlyFailing),
    individualRuns: rawRuns.map((r) => {
      const ir = r as Record<string, unknown>;
      return {
        id: Number(ir.id),
        runIndex: Number(ir.run_index ?? 0),
        exitCode: ir.exit_code === null || ir.exit_code === undefined ? null : Number(ir.exit_code),
        signal: (ir.signal ?? null) as string | null,
        timedOut: Boolean(ir.timed_out),
        interrupted: Boolean(ir.interrupted),
        passed: Boolean(ir.passed),
        stdout: redactSecrets(String(ir.stdout ?? "")),
        stderr: redactSecrets(String(ir.stderr ?? "")),
        durationMs: Number(ir.duration_ms ?? 0),
        startedAt: String(ir.started_at ?? ""),
        finishedAt: (ir.finished_at ?? null) as string | null,
      };
    }),
  };
}

function normalizeFingerprintRow(row: Record<string, unknown>) {
  let testFiles: string[] = [];
  const rawFiles = row.test_files ?? row.testFiles;
  if (Array.isArray(rawFiles)) {
    testFiles = rawFiles.map(String);
  } else if (typeof rawFiles === "string") {
    try {
      const parsed = JSON.parse(rawFiles);
      if (Array.isArray(parsed)) testFiles = parsed.map(String);
    } catch {
      testFiles = [];
    }
  }
  return {
    id: Number(row.id),
    runId: Number(row.run_id ?? row.runId ?? 0),
    fingerprint: String(row.fingerprint ?? ""),
    category: String(row.category ?? "Unknown"),
    representativeMessage: redactSecrets(String(row.representative_message ?? row.representativeMessage ?? "")),
    failureCount: Number(row.failure_count ?? row.failureCount ?? 0),
    testFiles,
    firstSeenAt: String(row.first_seen_at ?? row.firstSeenAt ?? ""),
    lastSeenAt: (row.last_seen_at ?? row.lastSeenAt ?? null) as string | null,
  };
}

function isTestSourceFile(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").toLowerCase();
  const fileName = normalized.split("/").pop() ?? normalized;
  return (
    /(?:^|\/)__tests__(?:\/|$)/.test(normalized) ||
    /(?:^|\/)tests?(?:\/|$)/.test(normalized) ||
    /\.(?:test|spec)\.[^.]+$/.test(fileName)
  );
}

const SAFE_REPORT_NAME_PATTERN = /^nightguard-[A-Za-z0-9._-]*\.md$/i;

function listReportFiles(repoPath: string): Array<{
  name: string;
  sizeBytes: number;
  modifiedAt: string;
}> {
  let realRepo: string;
  try {
    realRepo = realpathSync(repoPath);
  } catch {
    return [];
  }

  const results: Array<{
    name: string;
    sizeBytes: number;
    modifiedAt: string;
  }> = [];

  for (const entry of readdirSync(realRepo, { withFileTypes: true })) {
    if (!entry.isFile() || entry.isSymbolicLink() || !SAFE_REPORT_NAME_PATTERN.test(entry.name)) {
      continue;
    }
    const candidate = join(realRepo, entry.name);
    try {
      const lst = lstatSync(candidate);
      if (!lst.isFile() || lst.isSymbolicLink()) continue;
      const realCandidate = realpathSync(candidate);
      if (!isInsideDir(realRepo, realCandidate) || dirname(realCandidate) !== realRepo) {
        continue;
      }
      results.push({
        name: entry.name,
        sizeBytes: lst.size,
        modifiedAt: lst.mtime.toISOString(),
      });
    } catch {
      // Skip unreadable or vanished entries safely.
    }
  }

  return results.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

function readReportSafely(
  repoPath: string,
  allowedName: string,
): string | null {
  if (!SAFE_REPORT_NAME_PATTERN.test(allowedName) || basename(allowedName) !== allowedName) {
    return null;
  }

  let fd: number | null = null;
  try {
    const realRepo = realpathSync(repoPath);
    const candidate = join(realRepo, allowedName);
    const lst = lstatSync(candidate);
    if (!lst.isFile() || lst.isSymbolicLink()) {
      return null;
    }

    const realCandidate = realpathSync(candidate);
    if (!isInsideDir(realRepo, realCandidate) || dirname(realCandidate) !== realRepo) {
      return null;
    }

    const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
    fd = openSync(realCandidate, fsConstants.O_RDONLY | noFollow);
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.dev !== lst.dev || fst.ino !== lst.ino) {
      return null;
    }

    return redactSecrets(readFileSync(fd, "utf8"));
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      closeSync(fd);
    }
  }
}

export function createNightGuardServer(options: NightGuardServerOptions = {}): {
  server: Server;
  repoPath: string;
  dbPath: string;
  store: EvidenceStore;
} {
  const repoPath = resolve(options.repoPath ?? process.cwd());
  const dbPath = resolve(options.dbPath ?? join(repoPath, ".nightguard", "evidence.sqlite"));
  const staticDir = resolve(options.staticDir ?? join(repoPath, "dashboard", "dist"));
  const store = new EvidenceStore({ dbPath });
  const sessions = new SessionManager(store);

  let activeScan = false;

  const server = createServer(async (req, res) => {
    applyCors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    const pathname = url.pathname;

    try {
      if (pathname === "/api/health" && req.method === "GET") {
        const [ollama, tirion, sonar, scannerAvailable] = await Promise.all([
          probeOllama(),
          isTirionCliAvailable(),
          isSonarQubeAvailable(undefined, 2_000),
          checkSonarScannerAvailable(),
        ]);
        const overnight = getOvernightStatus(repoPath, 10);
        const omegaEvidence = readJsonFileSafe(join(repoPath, ".omega", "first-run-evidence.json"));
        const freeBytes = freemem();
        const totalBytes = totalmem();

        sendJson(res, 200, {
          status: "ok",
          timestamp: new Date().toISOString(),
          nodeVersion: process.version,
          repoPath,
          dbPath,
          dbSizeBytes: existsSync(dbPath) ? statSync(dbPath).size : 0,
          memory: {
            totalMiB: Math.round(totalBytes / (1024 * 1024)),
            freeMiB: Math.round(freeBytes / (1024 * 1024)),
            usedPercent: Math.round(((totalBytes - freeBytes) / totalBytes) * 1000) / 10,
            processRssMiB: Math.round(process.memoryUsage().rss / (1024 * 1024)),
            safeForSonarQube: freeBytes >= 3 * 1024 * 1024 * 1024,
          },
          activeScan,
          ollama,
          tirion,
          sonarQube: {
            available: sonar.available,
            hostUrl: sonar.hostUrl,
            reason: sonar.reason ?? null,
            scannerAvailable,
          },
          omega: {
            hasEvidence: Boolean(omegaEvidence),
            evidence: omegaEvidence,
          },
          overnight: {
            running: overnight.running,
            pid: overnight.pid,
            staleLock: overnight.staleLock,
            status: overnight.state?.status ?? "idle",
            elapsedMs: overnight.elapsedMs,
          },
        });
        return;
      }

      if (pathname === "/api/overview" && req.method === "GET") {
        const runs = store.listRuns(undefined, 200).map((r) => normalizeRunRow(r as unknown as Record<string, unknown>));
        const proposals = store.listRepairProposals();
        const outcomes = store.listRepairOutcomes();
        const allSessions = store.listWorkflowSessions(undefined, 200);
        const overnight = getOvernightStatus(repoPath, 20);
        const latestRun = runs[0] ?? null;
        const latestRunDetail = latestRun ? store.getRun(latestRun.id) : null;
        const latestTestResults = latestRunDetail
          ? latestRunDetail.testResults.map((t) => normalizeTestRow(t as unknown as Record<string, unknown>))
          : [];

        const totalTestRuns = runs.reduce((s, r) => s + r.totalRuns, 0);
        const totalPassing = runs.reduce((s, r) => s + r.totalPassing, 0);
        const totalFailing = runs.reduce((s, r) => s + r.totalFailing, 0);
        const totalTimedOut = runs.reduce((s, r) => s + r.totalTimedOut, 0);
        const totalInterrupted = runs.reduce((s, r) => s + r.totalInterrupted, 0);

        sendJson(res, 200, {
          metrics: {
            totalRuns: runs.length,
            totalTestRuns,
            totalPassing,
            totalFailing,
            totalTimedOut,
            totalInterrupted,
            passRate: totalTestRuns > 0 ? Math.round((totalPassing / totalTestRuns) * 1000) / 10 : 0,
            latestFlakyCount: latestRun?.potentiallyFlakyCount ?? 0,
            pendingProposals: proposals.filter((p) => p.status === "pending_review").length,
            approvedProposals: proposals.filter((p) => p.status === "approved").length,
            verifiedRepairs: proposals.filter((p) => p.status === "applied_verified").length,
            rolledBackRepairs: proposals.filter((p) => p.status === "rolled_back").length,
            rejectedRepairs: proposals.filter((p) => p.status === "rejected").length,
            totalProposals: proposals.length,
            totalOutcomes: outcomes.length,
            totalSessions: allSessions.length,
            completedSessions: allSessions.filter((s) => s.status === "completed").length,
            interruptedSessions: allSessions.filter((s) => s.status === "interrupted" || s.status === "running").length,
          },
          latestRun,
          latestTestResults,
          recentRuns: runs.slice(0, 10),
          overnight: {
            running: overnight.running,
            pid: overnight.pid,
            staleLock: overnight.staleLock,
            state: overnight.state,
            elapsedMs: overnight.elapsedMs,
          },
        });
        return;
      }

      if (pathname === "/api/runs" && req.method === "GET") {
        const limit = Math.min(Math.max(1, Number(url.searchParams.get("limit") ?? 50)), 200);
        const runs = store.listRuns(undefined, limit).map((r) => normalizeRunRow(r as unknown as Record<string, unknown>));
        sendJson(res, 200, { runs });
        return;
      }

      const runMatch = pathname.match(/^\/api\/runs\/(\d+)$/);
      if (runMatch && req.method === "GET") {
        const runId = parsePositiveId(runMatch[1]);
        if (!runId) {
          sendError(res, 400, "Invalid run ID.");
          return;
        }
        const detail = store.getRun(runId);
        if (!detail) {
          sendError(res, 404, `Run ${runId} not found.`);
          return;
        }
        sendJson(res, 200, {
          run: normalizeRunRow(detail as unknown as Record<string, unknown>),
          testResults: detail.testResults.map((t) => normalizeTestRow(t as unknown as Record<string, unknown>)),
          fingerprints: detail.fingerprints.map((f) => normalizeFingerprintRow(f as unknown as Record<string, unknown>)),
        });
        return;
      }

      if (pathname === "/api/scan" && req.method === "POST") {
        if (activeScan) {
          sendError(res, 409, "A repository scan is already running.");
          return;
        }
        const body = await readJsonBody(req);
        const targetRepo = resolve(typeof body.repoPath === "string" && body.repoPath.trim() ? body.repoPath.trim() : repoPath);
        const repeats = Math.min(Math.max(1, Math.floor(Number(body.repeats) || 2)), 20);
        const timeoutMs = Math.min(Math.max(1_000, Number(body.timeoutMs) || 120_000), 300_000);
        const wantSonar = Boolean(body.sonarQube);
        const wantOllamaProposals = Boolean(body.proposeRepairs);
        const wantTirionProposals = Boolean(body.tirionProposeRepairs);

        activeScan = true;
        try {
          const sessionId = sessions.startSession({
            repoPath: targetRepo,
            repeats,
            timeoutMs,
            proposeRepairs: wantOllamaProposals,
            sonarQube: wantSonar,
            reportOut: "nightguard-report.md",
          });

          sessions.beginStep(sessionId, "scan");
          const metadata = scanRepository(targetRepo);
          if (!metadata.exists) {
            sessions.failStep(sessionId, "scan", `Repository does not exist: ${targetRepo}`);
            sendError(res, 400, `Repository does not exist: ${targetRepo}`);
            return;
          }
          sessions.completeStep(sessionId, "scan", metadata);

          sessions.beginStep(sessionId, "discover");
          const discovery = discoverTestsFromMetadata(targetRepo, metadata);
          sessions.completeStep(sessionId, "discover", discovery);

          sessions.beginStep(sessionId, "execute");
          const execution = await executeTestFiles(
            discovery.testFiles.map((tf) => ({ path: tf.path, framework: tf.framework })),
            {
              cwd: targetRepo,
              repeats,
              timeoutMs,
              frameworkCommand: discovery.framework?.testCommand ?? null,
            },
          );
          sessions.completeStep(sessionId, "execute", execution);

          sessions.beginStep(sessionId, "classify");
          const flakySummary = summarizeFlaky(classifyAll(execution.results));
          const fingerprints = groupFailuresFromResults(execution.results);
          sessions.completeStep(sessionId, "classify", { flakySummary, fingerprints });

          sessions.beginStep(sessionId, "persist");
          const runId = saveExecutionToStore(
            store,
            targetRepo,
            basename(targetRepo) || targetRepo,
            discovery,
            execution,
            fingerprints,
          );
          sessions.completeStep(sessionId, "persist", { runId });

          const agent = new NightGuardAgent(targetRepo, store, {
            repair: { timeoutMs, repeats: 3 },
          });
          sessions.beginStep(sessionId, "investigate");
          let investigation = null;
          if (fingerprints.length > 0) {
            investigation = await agent.investigate(runId, fingerprints);
            sessions.completeStep(sessionId, "investigate", investigation);
          } else {
            sessions.skipStep(sessionId, "investigate", "No failures detected");
          }

          let sonarResult = null;
          if (wantSonar) {
            sessions.beginStep(sessionId, "sonarqube");
            sonarResult = await analyzeWithSonarQube(targetRepo, {
              timeoutMs,
              store,
              runId,
            });
            sessions.completeStep(sessionId, "sonarqube", sonarResult);
          } else {
            sessions.skipStep(sessionId, "sonarqube", "SonarQube not requested");
          }

          let proposalsCreated = 0;
          if ((wantOllamaProposals || wantTirionProposals) && investigation) {
            sessions.beginStep(sessionId, "propose_repairs");
            const eligible = investigation.findings.findings
              .map((finding) => ({
                finding,
                source: (finding.sourceContext ?? []).find(
                  (src) => !isTestSourceFile(src.file),
                ),
                fp: fingerprints.find((f) => f.fingerprint === finding.fingerprint),
              }))
              .filter((x) => x.source && x.fp)
              .slice(0, 3);

            const advisorAvailable = wantOllamaProposals
              ? await agent.isLocalModelAvailable()
              : false;
            const tirionAvailable = wantTirionProposals
              ? (await isTirionCliAvailable()).available
              : false;

            for (const { finding, source, fp } of eligible) {
              if (!source || !fp) continue;
              const targetedCommand = buildTargetedVerificationCommand(
                targetRepo,
                fp.testFiles,
                discovery.framework?.testCommand ?? null,
              );
              if (!targetedCommand) continue;

              if (wantOllamaProposals && advisorAvailable && finding.hypotheses?.[0]) {
                const propRes = await agent.proposeAiRepair({
                  runId,
                  fingerprint: fp,
                  targetFile: source.file,
                  hypothesis: `${finding.hypotheses[0].title}: ${finding.hypotheses[0].explanation}`,
                  testCommand: targetedCommand,
                });
                if (propRes.status === "proposal_created") proposalsCreated++;
              }
              if (wantTirionProposals && tirionAvailable) {
                const tirionRes = await generateRepairProposalWithTirionCli(fp, metadata, {
                  cwd: targetRepo,
                  timeoutMs,
                  targetFile: source.file,
                  verificationCommand: targetedCommand,
                  store,
                  runId,
                });
                if (tirionRes.status === "proposal") proposalsCreated++;
              }
            }
            sessions.completeStep(sessionId, "propose_repairs", { proposalsCreated });
          } else {
            sessions.skipStep(sessionId, "propose_repairs", "Repair proposals not requested");
          }

          sessions.beginStep(sessionId, "report");
          const reportOut = join(repoPath, "nightguard-report.md");
          const report = generateReport({
            repoPath: targetRepo,
            repoName: basename(targetRepo) || targetRepo,
            metadata,
            discovery,
            execution: { ...execution, errors: [...discovery.errors] },
            flakySummary,
            fingerprints,
            storedRunId: runId,
            sessionId,
            sonarQube: sonarResult,
          });
          writeFileSync(reportOut, report, "utf8");
          sessions.completeStep(sessionId, "report", { reportOut });
          sessions.completeSession(sessionId);

          sendJson(res, 200, {
            runId,
            sessionId,
            language: metadata.language?.name ?? "unknown",
            framework: metadata.testFramework?.name ?? "none",
            testsDiscovered: discovery.totalDiscovered,
            totalRuns: execution.totalRuns,
            passing: execution.totalPassing,
            failing: execution.totalFailing,
            potentiallyFlaky: execution.potentiallyFlakyCount,
            fingerprints: fingerprints.length,
            proposalsCreated,
            sonarStatus: sonarResult?.status ?? "skipped",
          });
        } finally {
          activeScan = false;
        }
        return;
      }

      if (pathname === "/api/investigations" && req.method === "GET") {
        const runIdParam = url.searchParams.get("runId");
        const runId = runIdParam ? parsePositiveId(runIdParam) ?? undefined : undefined;
        const investigations = store.listInvestigations(runId, 100);
        const fingerprints = store.listFingerprints(undefined, 200).map((f) =>
          normalizeFingerprintRow(f as unknown as Record<string, unknown>),
        );
        sendJson(res, 200, { investigations, fingerprints });
        return;
      }

      if (pathname === "/api/proposals" && req.method === "GET") {
        const proposals = store.listRepairProposals();
        const outcomes = store.listRepairOutcomes();
        const verifications = store.listVerifications();
        const enriched = proposals.map((p) => {
          const obj = (p.proposal && typeof p.proposal === "object"
            ? p.proposal
            : {}) as Record<string, unknown>;
          const isLegacy = Array.isArray(obj.targetFiles);
          return {
            id: p.id,
            runId: p.runId,
            fingerprint: p.fingerprint,
            status: p.status,
            kind: isLegacy ? "tirion" : "standard",
            targetFile:
              typeof obj.targetFile === "string"
                ? obj.targetFile
                : isLegacy
                  ? String((obj.targetFiles as unknown[])[0] ?? "")
                  : "unknown",
            title: String(obj.title ?? obj.fixDescription ?? `Proposal #${p.id}`),
            description: String(obj.description ?? obj.fixDescription ?? ""),
            verificationCommand: String(obj.verificationCommand ?? ""),
            reviewedAt: p.reviewedAt,
            createdAt: p.createdAt,
            proposal: obj,
            outcomes: outcomes.filter((o) => o.proposalId === p.id),
            verifications: verifications.filter((v) => v.proposalId === p.id),
          };
        });
        sendJson(res, 200, { proposals: enriched, outcomes });
        return;
      }

      const propMatch = pathname.match(/^\/api\/proposals\/(\d+)(?:\/(approve|reject|apply))?$/);
      if (propMatch) {
        const proposalId = parsePositiveId(propMatch[1]);
        const action = propMatch[2];
        if (!proposalId) {
          sendError(res, 400, "Invalid proposal ID.");
          return;
        }
        const agent = new NightGuardAgent(repoPath, store, {
          repair: { repeats: 3, timeoutMs: 120_000 },
        });
        const inspected = agent.inspectProposal(proposalId);
        if (!inspected) {
          sendError(res, 404, `Proposal ${proposalId} not found.`);
          return;
        }

        if (!action && req.method === "GET") {
          sendJson(res, 200, {
            ...inspected,
            verifications: store.listVerifications(undefined, proposalId),
          });
          return;
        }

        if (action === "approve" && req.method === "POST") {
          if (inspected.kind === "legacy_local") {
            agent.approveTirionRepair(proposalId);
          } else {
            agent.approveRepair(proposalId);
          }
          sendJson(res, 200, { ok: true, proposalId, status: "approved" });
          return;
        }

        if (action === "reject" && req.method === "POST") {
          if (inspected.kind === "legacy_local") {
            agent.rejectTirionRepair(proposalId);
          } else {
            agent.rejectRepair(proposalId);
          }
          sendJson(res, 200, { ok: true, proposalId, status: "rejected" });
          return;
        }

        if (action === "apply" && req.method === "POST") {
          const body = await readJsonBody(req);
          const verifyRepeats = Math.min(Math.max(1, Math.floor(Number(body.verifyRepeats) || 3)), 20);
          const verifySonarQube = Boolean(body.verifySonarQube);
          const outcome =
            inspected.kind === "legacy_local"
              ? await agent.applyTirionRepair(proposalId, inspected.runId, {
                  repeats: verifyRepeats,
                  timeoutMs: 120_000,
                })
              : await agent.applyRepair(proposalId, inspected.runId, {
                  repeats: verifyRepeats,
                  timeoutMs: 120_000,
                });

          let sonarVerification = null;
          if (verifySonarQube) {
            sonarVerification = await analyzeWithSonarQube(repoPath, {
              store,
              runId: inspected.runId,
              proposalId,
            });
          }

          sendJson(res, 200, {
            outcome,
            proposalStatus: store.getRepairProposal(proposalId)?.status ?? "unknown",
            sonarVerification,
          });
          return;
        }
      }

      if (pathname === "/api/sessions" && req.method === "GET") {
        const includeFull = url.searchParams.get("full") === "1";
        const list = store.listWorkflowSessions(undefined, 100).map((row) => {
          const snap = sessions.getSnapshot(row.id);
          return {
            id: row.id,
            repoPath: row.repo_path,
            status: row.status,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            completedSteps: snap?.completedSteps ?? [],
            nextStep: snap?.nextStep ?? null,
            steps: includeFull
              ? (snap?.steps ?? [])
              : (snap?.steps ?? []).map((step) => ({
                  stepKey: step.stepKey,
                  status: step.status,
                  output: null,
                })),
          };
        });
        sendJson(res, 200, { sessions: list });
        return;
      }

      const sessMatch = pathname.match(/^\/api\/sessions\/(\d+)$/);
      if (sessMatch && req.method === "GET") {
        const id = parsePositiveId(sessMatch[1]);
        if (!id) {
          sendError(res, 400, "Invalid session ID.");
          return;
        }
        const snap = sessions.getSnapshot(id);
        if (!snap) {
          sendError(res, 404, `Session ${id} not found.`);
          return;
        }
        sendJson(res, 200, { session: snap });
        return;
      }

      if (pathname === "/api/overnight" && req.method === "GET") {
        const maxLines = Math.min(Math.max(20, Number(url.searchParams.get("lines") ?? 150)), 500);
        const snapshot = getOvernightStatus(repoPath, maxLines);
        sendJson(res, 200, {
          ...snapshot,
          autoApplyRepairs: false,
          recentSessions: store.listWorkflowSessions(repoPath, 20),
        });
        return;
      }

      if (pathname === "/api/overnight/start" && req.method === "POST") {
        const body = await readJsonBody(req);
        const repeats = Math.min(Math.max(1, Math.floor(Number(body.repeats) || 2)), 20);
        const intervalMs = Math.max(5_000, Number(body.intervalMs) || 15 * 60 * 1000);
        const durationMs = Math.max(10_000, Number(body.durationMs) || 6 * 60 * 60 * 1000);
        const maxCycles = body.maxCycles ? Math.max(1, Math.floor(Number(body.maxCycles))) : undefined;
        const launched = spawnDetachedOvernight({
          repoPath,
          repeats,
          intervalMs,
          durationMs,
          maxCycles,
          proposeRepairs: Boolean(body.proposeRepairs),
          tirionProposeRepairs: Boolean(body.tirionProposeRepairs),
          sonarQube: Boolean(body.sonarQube),
          reportOut: "nightguard-overnight-report.md",
          dbPath,
        });
        sendJson(res, 200, { ok: true, ...launched, autoApplyRepairs: false });
        return;
      }

      if (pathname === "/api/overnight/stop" && req.method === "POST") {
        const result = await stopOvernightProcess(repoPath, store);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/overnight/reconcile" && req.method === "POST") {
        const result = reconcileOrphanedOvernightState(repoPath, store);
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/reports" && req.method === "GET") {
        const files = listReportFiles(repoPath);
        const requestedName = url.searchParams.get("name");
        const matchedEntry = requestedName
          ? files.find((file) => file.name === requestedName) ?? null
          : null;
        const selectedName = matchedEntry?.name ?? null;
        const content = selectedName ? readReportSafely(repoPath, selectedName) : null;

        sendJson(res, 200, { files, selectedName, content });
        return;
      }

      if (pathname === "/api/sonarqube" && req.method === "GET") {
        const config = getSonarConfigSummary(repoPath);
        const [health, scannerAvailable] = await Promise.all([
          isSonarQubeAvailable(config.hostUrl, 2_500),
          checkSonarScannerAvailable(),
        ]);
        const history = store
          .listVerifications()
          .filter((v) => {
            const payload = v.verification as Record<string, unknown> | null;
            return payload?.provider === "sonarqube" || v.status.startsWith("sonarqube_");
          })
          .slice(0, 20);
        const latestPayload = (history[0]?.verification ?? null) as Record<string, unknown> | null;
        const latestStatus =
          typeof latestPayload?.status === "string"
            ? latestPayload.status
            : health.available
              ? "warning"
              : "unavailable";
        const freeBytes = freemem();
        sendJson(res, 200, {
          status: health.available ? "up" : "unavailable",
          mode: config.mode,
          hostUrl: config.hostUrl,
          projectKey: config.projectKey,
          organization: config.organization,
          projectUrl: config.projectUrl,
          tokenConfigured: config.tokenConfigured,
          qualityGateStatus: latestStatus,
          latestResult: latestPayload,
          reason: health.reason ?? null,
          scannerAvailable,
          freeMemoryMiB: Math.round(freeBytes / (1024 * 1024)),
          safeMemoryForSonarQube: freeBytes >= 3 * 1024 * 1024 * 1024,
          history,
        });
        return;
      }

      if (pathname === "/api/sonarqube/check" && req.method === "POST") {
        const body = await readJsonBody(req);
        const latestRun = store.listRuns(repoPath, 1)[0] ?? null;
        const result = await analyzeWithSonarQube(repoPath, {
          hostUrl: typeof body.hostUrl === "string" && body.hostUrl.trim() ? body.hostUrl.trim() : undefined,
          projectKey: typeof body.projectKey === "string" && body.projectKey.trim() ? body.projectKey.trim() : undefined,
          organization:
            typeof body.organization === "string" && body.organization.trim()
              ? body.organization.trim()
              : undefined,
          runScanner: Boolean(body.runScanner),
          store: latestRun ? store : undefined,
          runId: latestRun?.id,
        });
        sendJson(res, 200, { result });
        return;
      }

      if (pathname === "/api/omega" && req.method === "GET") {
        sendPreRedactedJson(res, 200, {
          firstRunEvidence: readJsonFileSafe(join(repoPath, ".omega", "first-run-evidence.json")),
          contractProof: readJsonFileSafe(join(repoPath, ".omega", "evidence", "contract-proof.json")),
          workflowProof: readJsonFileSafe(join(repoPath, ".omega", "evidence", "workflow-proof.json")),
          evalProof: readJsonFileSafe(join(repoPath, ".omega", "evidence", "eval-proof.json")),
          simulationProof: readJsonFileSafe(join(repoPath, ".omega", "evidence", "simulation-proof.json")),
          releaseProof: readJsonFileSafe(join(repoPath, ".omega", "evidence", "release-proof.json")),
          releases: readJsonFileSafe(join(repoPath, ".omega", "releases.json")),
        });
        return;
      }

      if (pathname.startsWith("/api/")) {
        sendError(res, 404, `API endpoint not found: ${pathname}`);
        return;
      }

      // Serve built dashboard static assets when available.
      if (existsSync(staticDir)) {
        const cleanPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        let candidate = resolve(staticDir, cleanPath);
        if (!isInsideDir(staticDir, candidate) || !existsSync(candidate) || statSync(candidate).isDirectory()) {
          candidate = join(staticDir, "index.html");
        }
        if (existsSync(candidate)) {
          const ext = extname(candidate).toLowerCase();
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(readFileSync(candidate));
          return;
        }
      }

      sendJson(res, 200, {
        service: "NightGuard AI API",
        status: "running",
        hint: "Run `npm run dashboard:build` to serve the built UI from this port, or open the Vite dev server.",
      });
    } catch (error) {
      sendError(res, 500, error);
    }
  });

  return { server, repoPath, dbPath, store };
}

// Start directly when executed as main module (`tsx src/server.ts`).
const isMain =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isMain) {
  const port = Number(process.env.NIGHTGUARD_API_PORT ?? 4173);
  const host = process.env.NIGHTGUARD_API_HOST ?? "127.0.0.1";
  const { server, repoPath, dbPath, store } = createNightGuardServer({ port, host });

  server.listen(port, host, () => {
    console.log(`[NightGuard API] Listening on http://${host}:${port}`);
    console.log(`[NightGuard API] Repo: ${repoPath}`);
    console.log(`[NightGuard API] SQLite: ${dbPath}`);
  });

  const shutdown = () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
