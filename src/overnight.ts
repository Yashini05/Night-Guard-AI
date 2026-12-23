import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { freemem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

import { redactErrorMessage, redactSecrets, stripSecretEnv } from "./redact.js";
import type { EvidenceStore } from "./store.js";

/**
 * Unattended overnight reliability runner and console-free detached launcher
 * for NightGuard AI.
 *
 * Key design points:
 * - Atomic state persistence (`tmp + renameSync`) including in-progress cycles.
 * - Single-instance PID lockfile with stale-PID recovery.
 * - Console-free detached launcher (`spawn` with `detached: true`, `windowsHide: true`,
 *   direct log file descriptors — zero `cmd.exe` wrapper so no stray `CTRL_C_EVENT`
 *   kills the runner when shells/terminals close).
 * - Honest orphan reconciliation: dead-PID `"running"` states/sessions are marked
 *   `"interrupted"`, never fabricated as completed.
 * - Bounded retries with exponential backoff and RSS/free-memory safeguards.
 * - Strict prohibition of unattended repair auto-application.
 */

export interface OvernightOptions {
  repoPath: string;
  intervalMs?: number;
  durationMs?: number;
  maxCycles?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  maxRssBytes?: number;
  minFreeMemBytes?: number;
  lockPath?: string;
  statePath?: string;
  signal?: AbortSignal;
  /** Must stay false for unattended execution; repairs require explicit human approval. */
  autoApplyRepairs?: false;
  onCycle: (context: {
    cycleNumber: number;
    signal: AbortSignal;
  }) => Promise<{
    runId?: number | null;
    sessionId?: number | null;
    failures?: number;
    proposalsQueued?: number;
    sonarStatus?: string;
  }>;
  onLog?: (message: string) => void;
  /** Injectable sleep for fast deterministic testing. */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable memory reader for deterministic resource-safeguard testing. */
  memoryReader?: () => { rssBytes: number; freeMemBytes: number };
}

export interface OvernightCycleRecord {
  cycleNumber: number;
  status: "running" | "completed" | "failed" | "skipped_resource" | "interrupted";
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  attempts: number;
  runId?: number | null;
  sessionId?: number | null;
  failures?: number;
  proposalsQueued?: number;
  sonarStatus?: string;
  error?: string;
}

export interface OvernightState {
  version: 1;
  repoPath: string;
  status: "running" | "completed" | "interrupted" | "stopped";
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  elapsedMs: number;
  totalCyclesCompleted: number;
  totalCyclesFailed: number;
  totalCyclesSkipped: number;
  totalProposalsQueued: number;
  autoApplyRepairs: false;
  cycles: OvernightCycleRecord[];
}

export interface LockPayload {
  pid: number;
  startedAt: string;
  repoPath: string;
}

export interface OvernightStatusSnapshot {
  running: boolean;
  pid: number | null;
  lock: LockPayload | null;
  staleLock: boolean;
  state: OvernightState | null;
  elapsedMs: number;
  logTail: string[];
  errTail: string[];
}

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_DURATION_MS = 6 * 60 * 60 * 1000; // 6 hours
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_MS = 2_000;
const DEFAULT_RETRY_MAX_MS = 60_000;
const DEFAULT_MAX_RSS_BYTES = 1024 * 1024 * 1024; // 1 GiB
const DEFAULT_MIN_FREE_MEM_BYTES = 128 * 1024 * 1024; // 128 MiB

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolvePromise) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolvePromise();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function isTransientFailure(error: unknown): boolean {
  const message = redactErrorMessage(error);
  return /fetch failed|econnrefused|econnreset|etimedout|timed? ?out|http 5\d\d|http 429|ollama|socket hang up/i.test(
    message,
  );
}

/**
 * Execute an async operation with bounded retries and exponential backoff.
 */
export async function retryWithBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    signal?: AbortSignal;
    shouldRetry?: (error: unknown, attempt: number) => boolean;
    sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
    onRetry?: (attempt: number, delayMs: number, errorMessage: string) => void;
  } = {},
): Promise<{ result: T; attempts: number }> {
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_RETRY_BASE_MS);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? DEFAULT_RETRY_MAX_MS);
  const sleep = options.sleepFn ?? defaultSleep;
  const shouldRetry = options.shouldRetry ?? ((error) => isTransientFailure(error));

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (options.signal?.aborted) {
      throw new Error("Operation interrupted by abort signal.");
    }
    try {
      const result = await operation(attempt);
      return { result, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt > maxRetries || options.signal?.aborted || !shouldRetry(error, attempt)) {
        throw error;
      }
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      options.onRetry?.(attempt, delayMs, redactErrorMessage(error));
      await sleep(delayMs, options.signal);
    }
  }
  throw lastError;
}

function readLock(lockPath: string): LockPayload | null {
  if (!existsSync(lockPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<LockPayload>;
    if (typeof raw.pid === "number" && typeof raw.startedAt === "string") {
      return {
        pid: raw.pid,
        startedAt: raw.startedAt,
        repoPath: typeof raw.repoPath === "string" ? raw.repoPath : "",
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function acquireLock(lockPath: string, repoPath: string): () => void {
  mkdirSync(dirname(lockPath), { recursive: true });

  const existing = readLock(lockPath);
  if (existing && isProcessAlive(existing.pid)) {
    throw new Error(
      `Overlapping unattended run refused: lock held by live PID ${existing.pid} (${lockPath}).`,
    );
  }

  const payload: LockPayload = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    repoPath: resolve(repoPath),
  };
  atomicWriteJson(lockPath, payload);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      const current = readLock(lockPath);
      if (current && current.pid === process.pid) {
        unlinkSync(lockPath);
      }
    } catch {
      // Best-effort lock release.
    }
  };
}

function atomicWriteJson(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
    renameSync(tmp, filePath);
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      // Preserve original error.
    }
    throw error;
  }
}

export function loadOvernightState(statePath: string): OvernightState | null {
  if (!existsSync(statePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(statePath, "utf8")) as OvernightState;
    if (parsed && parsed.version === 1 && Array.isArray(parsed.cycles)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function saveState(statePath: string, state: OvernightState): void {
  atomicWriteJson(statePath, state);
}

function readLogTail(filePath: string, maxLines = 120): string[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, "utf8");
    const lines = raw.split(/\r?\n/);
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines.slice(-maxLines).map((line) => redactSecrets(line));
  } catch {
    return [];
  }
}

/**
 * Inspect live overnight status without mutating any evidence.
 */
export function getOvernightStatus(repoPath: string, maxLogLines = 120): OvernightStatusSnapshot {
  const root = resolve(repoPath);
  const ngDir = join(root, ".nightguard");
  const lockPath = join(ngDir, "overnight.lock");
  const statePath = join(ngDir, "overnight-state.json");
  const logPath = join(ngDir, "overnight.log");
  const errPath = join(ngDir, "overnight.err.log");

  const lock = readLock(lockPath);
  const running = Boolean(lock && isProcessAlive(lock.pid));
  const staleLock = Boolean(lock && !running);
  const state = loadOvernightState(statePath);

  let elapsedMs = state?.elapsedMs ?? 0;
  if (running && state?.startedAt) {
    const startMs = Date.parse(state.startedAt);
    if (Number.isFinite(startMs)) {
      elapsedMs = Math.max(elapsedMs, Date.now() - startMs);
    }
  }

  return {
    running,
    pid: running ? lock!.pid : null,
    lock,
    staleLock,
    state,
    elapsedMs,
    logTail: readLogTail(logPath, maxLogLines),
    errTail: readLogTail(errPath, maxLogLines),
  };
}

/**
 * Truthfully reconcile an orphaned `"running"` state and stale lockfile left
 * behind by a terminated process. Marks orphaned cycles/sessions as
 * `"interrupted"` and preserves all historical evidence.
 */
export function reconcileOrphanedOvernightState(
  repoPath: string,
  store?: EvidenceStore,
): { reconciled: boolean; reason: string; interruptedSessions: number } {
  const root = resolve(repoPath);
  const ngDir = join(root, ".nightguard");
  const lockPath = join(ngDir, "overnight.lock");
  const statePath = join(ngDir, "overnight-state.json");

  const lock = readLock(lockPath);
  if (lock && isProcessAlive(lock.pid)) {
    return {
      reconciled: false,
      reason: `Process PID ${lock.pid} is still running; refusing to reconcile active run.`,
      interruptedSessions: 0,
    };
  }

  let changed = false;
  let interruptedSessions = 0;

  if (lock && existsSync(lockPath)) {
    try {
      unlinkSync(lockPath);
      changed = true;
    } catch {
      // Best-effort cleanup.
    }
  }

  const state = loadOvernightState(statePath);
  if (state) {
    const nowIso = new Date().toISOString();
    let stateMutated = false;

    if (state.status === "running") {
      state.status = "interrupted";
      state.finishedAt = state.finishedAt ?? nowIso;
      state.updatedAt = nowIso;
      stateMutated = true;
    }

    for (const cycle of state.cycles) {
      if (cycle.status === "running") {
        cycle.status = "interrupted";
        cycle.finishedAt = nowIso;
        cycle.error = cycle.error ?? "Process terminated unexpectedly before cycle completed.";
        stateMutated = true;
      }
    }

    if (stateMutated) {
      saveState(statePath, state);
      changed = true;
    }
  }

  if (store) {
    const incomplete = store.listIncompleteSessions(root);
    for (const row of incomplete) {
      if (row.status === "running") {
        const steps = store.getSessionSteps(row.id);
        for (const step of steps) {
          if (step.status === "running") {
            store.setSessionStep(row.id, step.step_key, "interrupted", {
              reason: "Orphaned running step reconciled after process termination.",
            });
          }
        }
        store.updateWorkflowSessionStatus(row.id, "interrupted");
        interruptedSessions++;
        changed = true;
      }
    }
  }

  return {
    reconciled: changed,
    reason: changed
      ? `Reconciled stale lock and marked orphaned state/sessions (${interruptedSessions}) as interrupted.`
      : "No orphaned overnight state or stale lock found.",
    interruptedSessions,
  };
}

/**
 * Spawn a genuinely detached NightGuard overnight process directly via
 * `node.exe` with `detached: true`, `windowsHide: true`, and direct log file
 * descriptors (no `cmd.exe` wrapper, so console Ctrl+C events do not terminate it).
 */
export function spawnDetachedOvernight(options: {
  repoPath: string;
  repeats?: number;
  intervalMs?: number;
  durationMs?: number;
  maxCycles?: number;
  proposeRepairs?: boolean;
  tirionProposeRepairs?: boolean;
  sonarQube?: boolean;
  reportOut?: string;
  dbPath?: string;
  cliEntryPath?: string;
}): { pid: number; logPath: string; errPath: string; lockPath: string } {
  const root = resolve(options.repoPath);
  const ngDir = join(root, ".nightguard");
  mkdirSync(ngDir, { recursive: true });

  const lockPath = join(ngDir, "overnight.lock");
  const existing = readLock(lockPath);
  if (existing && isProcessAlive(existing.pid)) {
    throw new Error(`An overnight run is already active (PID ${existing.pid}).`);
  }

  const logPath = join(ngDir, "overnight.log");
  const errPath = join(ngDir, "overnight.err.log");
  const cliEntry = options.cliEntryPath ?? join(process.cwd(), "src", "cli.ts");

  const args = [
    "--import",
    "tsx",
    cliEntry,
    root,
    "--overnight",
    "--repeats",
    String(options.repeats ?? 2),
    "--overnight-interval-ms",
    String(options.intervalMs ?? DEFAULT_INTERVAL_MS),
    "--overnight-duration-ms",
    String(options.durationMs ?? DEFAULT_DURATION_MS),
    "--report-out",
    options.reportOut ?? "nightguard-overnight-report.md",
    "--db-path",
    options.dbPath ?? join(ngDir, "evidence.sqlite"),
  ];
  if (options.maxCycles !== undefined) {
    args.push("--overnight-max-cycles", String(options.maxCycles));
  }
  if (options.proposeRepairs) args.push("--propose-repairs");
  if (options.tirionProposeRepairs) args.push("--tirion-propose-repairs");
  if (options.sonarQube) args.push("--sonarqube");

  const outFd = openSync(logPath, "a");
  const errFd = openSync(errPath, "a");
  try {
    const child = spawn(process.execPath, args, {
      cwd: dirname(dirname(cliEntry)),
      detached: true,
      windowsHide: true,
      shell: false,
      stdio: ["ignore", outFd, errFd],
      env: stripSecretEnv(process.env, [
        "OLLAMA_HOST",
        "OLLAMA_MODEL",
        "NIGHTGUARD_MODEL",
        "OLLAMA_MODELS",
        "SONAR_HOST_URL",
        "SONAR_PROJECT_KEY",
        "SONAR_TOKEN",
        "TIRION_BIN",
        "TIRION_PROVIDER",
      ]),
    });
    if (!child.pid) {
      throw new Error("Failed to obtain PID for detached overnight process.");
    }
    child.unref();
    return { pid: child.pid, logPath, errPath, lockPath };
  } finally {
    closeSync(outFd);
    closeSync(errFd);
  }
}

/**
 * Stop an active overnight process cleanly and reconcile its state truthfully.
 */
export async function stopOvernightProcess(
  repoPath: string,
  store?: EvidenceStore,
): Promise<{ stopped: boolean; pid: number | null; message: string }> {
  const status = getOvernightStatus(repoPath);
  if (!status.running || !status.pid) {
    const rec = reconcileOrphanedOvernightState(repoPath, store);
    return {
      stopped: false,
      pid: null,
      message: rec.reconciled
        ? `No active process found. ${rec.reason}`
        : "No active overnight process is running.",
    };
  }

  const pid = status.pid;
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    return {
      stopped: false,
      pid,
      message: `Failed to stop PID ${pid}: ${redactErrorMessage(error)}`,
    };
  }

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline && isProcessAlive(pid)) {
    await defaultSleep(150);
  }

  const stillAlive = isProcessAlive(pid);
  if (!stillAlive) {
    reconcileOrphanedOvernightState(repoPath, store);
  }

  return {
    stopped: !stillAlive,
    pid,
    message: stillAlive
      ? `Sent SIGTERM to PID ${pid}, but process is still shutting down.`
      : `Stopped overnight PID ${pid} and reconciled state as interrupted.`,
  };
}

/**
 * Run NightGuard unattended over repeated scheduled cycles with overlap
 * protection, bounded retries, memory safeguards, and crash-safe state.
 */
export async function runOvernightLoop(options: OvernightOptions): Promise<OvernightState> {
  if ((options as { autoApplyRepairs?: boolean }).autoApplyRepairs === true) {
    throw new Error(
      "Unattended auto-apply of repairs is disabled by safety policy. Explicit human approval is required.",
    );
  }

  const repoPath = resolve(options.repoPath);
  const intervalMs = Math.max(0, options.intervalMs ?? DEFAULT_INTERVAL_MS);
  const durationMs = Math.max(0, options.durationMs ?? DEFAULT_DURATION_MS);
  const maxCycles = options.maxCycles ?? Number.POSITIVE_INFINITY;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS;
  const retryMaxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_MS;
  const maxRssBytes = options.maxRssBytes ?? DEFAULT_MAX_RSS_BYTES;
  const minFreeMemBytes = options.minFreeMemBytes ?? DEFAULT_MIN_FREE_MEM_BYTES;
  const lockPath = options.lockPath ?? join(repoPath, ".nightguard", "overnight.lock");
  const statePath = options.statePath ?? join(repoPath, ".nightguard", "overnight-state.json");
  const sleep = options.sleepFn ?? defaultSleep;
  const log = options.onLog ?? ((msg: string) => console.log(`[NightGuard Overnight] ${msg}`));
  const readMemory =
    options.memoryReader ??
    (() => ({ rssBytes: process.memoryUsage().rss, freeMemBytes: freemem() }));

  const releaseLock = acquireLock(lockPath, repoPath);

  const runStartMs = Date.now();
  const previous = loadOvernightState(statePath);
  const priorCycles: OvernightCycleRecord[] =
    previous && previous.repoPath === repoPath
      ? previous.cycles.map((c) =>
          c.status === "running"
            ? {
                ...c,
                status: "interrupted" as const,
                finishedAt: c.finishedAt ?? new Date(runStartMs).toISOString(),
                error: c.error ?? "Orphaned running cycle interrupted before completion.",
              }
            : c,
        )
      : [];

  const state: OvernightState = {
    version: 1,
    repoPath,
    status: "running",
    startedAt: new Date(runStartMs).toISOString(),
    updatedAt: new Date(runStartMs).toISOString(),
    finishedAt: null,
    elapsedMs: 0,
    totalCyclesCompleted: priorCycles.filter((c) => c.status === "completed").length,
    totalCyclesFailed: priorCycles.filter((c) => c.status === "failed").length,
    totalCyclesSkipped: priorCycles.filter((c) => c.status === "skipped_resource").length,
    totalProposalsQueued: priorCycles.reduce((sum, c) => sum + (c.proposalsQueued ?? 0), 0),
    autoApplyRepairs: false,
    cycles: [...priorCycles].slice(-100),
  };

  saveState(statePath, state);

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });
  if (options.signal?.aborted) {
    controller.abort();
  }

  let executedThisSession = 0;

  try {
    while (executedThisSession < maxCycles) {
      if (controller.signal.aborted) {
        state.status = "interrupted";
        break;
      }

      const elapsed = Date.now() - runStartMs;
      if (executedThisSession > 0 && elapsed >= durationMs) {
        state.status = "completed";
        break;
      }

      const cycleNumber = state.cycles.length + 1;
      const cycleStartMs = Date.now();
      const mem = readMemory();

      if (mem.rssBytes > maxRssBytes || mem.freeMemBytes < minFreeMemBytes) {
        const record: OvernightCycleRecord = {
          cycleNumber,
          status: "skipped_resource",
          startedAt: new Date(cycleStartMs).toISOString(),
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - cycleStartMs,
          attempts: 0,
          error: `Resource safeguard triggered (rss=${Math.round(mem.rssBytes / (1024 * 1024))}MiB, free=${Math.round(mem.freeMemBytes / (1024 * 1024))}MiB).`,
        };
        state.cycles.push(record);
        state.totalCyclesSkipped++;
        log(record.error!);
      } else {
        // Persist in-progress cycle immediately so crashes/kills are truthfully visible.
        const runningRecord: OvernightCycleRecord = {
          cycleNumber,
          status: "running",
          startedAt: new Date(cycleStartMs).toISOString(),
          finishedAt: null,
          durationMs: 0,
          attempts: 1,
        };
        state.cycles.push(runningRecord);
        state.updatedAt = new Date().toISOString();
        saveState(statePath, state);

        log(`Starting cycle #${cycleNumber}`);
        try {
          const { result, attempts } = await retryWithBackoff(
            () => options.onCycle({ cycleNumber, signal: controller.signal }),
            {
              maxRetries,
              baseDelayMs: retryBaseDelayMs,
              maxDelayMs: retryMaxDelayMs,
              signal: controller.signal,
              sleepFn: sleep,
              onRetry: (attempt, delayMs, msg) => {
                runningRecord.attempts = attempt + 1;
                state.updatedAt = new Date().toISOString();
                saveState(statePath, state);
                log(`Cycle #${cycleNumber} transient failure (attempt ${attempt}): ${msg}; retrying in ${delayMs}ms`);
              },
            },
          );

          runningRecord.status = "completed";
          runningRecord.finishedAt = new Date().toISOString();
          runningRecord.durationMs = Date.now() - cycleStartMs;
          runningRecord.attempts = attempts;
          runningRecord.runId = result.runId ?? null;
          runningRecord.sessionId = result.sessionId ?? null;
          runningRecord.failures = result.failures ?? 0;
          runningRecord.proposalsQueued = result.proposalsQueued ?? 0;
          runningRecord.sonarStatus = result.sonarStatus;

          state.totalCyclesCompleted++;
          state.totalProposalsQueued += runningRecord.proposalsQueued ?? 0;
          log(`Cycle #${cycleNumber} completed (attempts=${attempts}, failures=${runningRecord.failures}, proposals=${runningRecord.proposalsQueued}).`);
        } catch (error) {
          const interrupted = controller.signal.aborted;
          runningRecord.status = interrupted ? "interrupted" : "failed";
          runningRecord.finishedAt = new Date().toISOString();
          runningRecord.durationMs = Date.now() - cycleStartMs;
          runningRecord.error = redactErrorMessage(error);
          if (!interrupted) state.totalCyclesFailed++;
          log(`Cycle #${cycleNumber} ${runningRecord.status}: ${runningRecord.error}`);
          if (interrupted) {
            state.status = "interrupted";
            break;
          }
        }
      }

      executedThisSession++;
      state.cycles = state.cycles.slice(-100);
      state.elapsedMs = Date.now() - runStartMs;
      state.updatedAt = new Date().toISOString();
      saveState(statePath, state);

      if (executedThisSession >= maxCycles) {
        state.status = "completed";
        break;
      }

      const remainingMs = durationMs - (Date.now() - runStartMs);
      if (remainingMs <= 0) {
        state.status = "completed";
        break;
      }

      const waitMs = Math.min(intervalMs, remainingMs);
      if (waitMs > 0) {
        log(`Waiting ${waitMs}ms until next cycle.`);
        await sleep(waitMs, controller.signal);
      }
    }

    if (state.status === "running") {
      state.status = controller.signal.aborted ? "interrupted" : "completed";
    }
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
    state.elapsedMs = Date.now() - runStartMs;
    state.updatedAt = new Date().toISOString();
    state.finishedAt = new Date().toISOString();
    saveState(statePath, state);
    releaseLock();
  }

  return state;
}
