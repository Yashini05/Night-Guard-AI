
import {
  DatabaseSync,
  type DatabaseSync as DatabaseSyncType,
} from "node:sqlite";
import { join, dirname } from "node:path";
import { mkdirSync } from "node:fs";

import type { FailureFingerprint } from "./fingerprint.js";
import type {
  TestRunResult,
  RepeatedRunResult,
} from "./executor.js";
import type { DiscoveryResult } from "./discovery.js";
import { redactSecrets, redactValue } from "./redact.js";

const EXACT_PATCH_KEYS = new Set([
  "originalContent",
  "replacementContent",
  "patch",
  "expected",
  "replacement",
  "originalHash",
  "replacementHash",
]);

export interface StoredRunRecord {
  id: number;
  repoPath: string;
  repoName: string;
  testCommand: string | null;
  totalTests: number;
  totalRuns: number;
  totalPassing: number;
  totalFailing: number;
  totalTimedOut: number;
  totalInterrupted: number;
  potentiallyFlakyCount: number;
  totalDurationMs: number;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
}

export interface StoredTestResult {
  id: number;
  runId: number;
  testFile: string | null;
  command: string;
  classification: string;
  passingRuns: number;
  failingRuns: number;
  timedOutRuns: number;
  interruptedRuns: number;
  potentiallyFlaky: boolean;
  consistentlyPassing: boolean;
  consistentlyFailing: boolean;
}

export interface StoredFingerprint {
  id: number;
  runId: number;
  fingerprint: string;
  category: string;
  representativeMessage: string;
  failureCount: number;
  testFiles: string;
  firstSeenAt: string;
  lastSeenAt: string | null;
}

export interface StoredIndividualRun {
  id: number;
  test_result_id: number;
  run_index: number;
  exit_code: number | null;
  signal: string | null;
  timed_out: number;
  interrupted: number;
  passed: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
  started_at: string;
  finished_at: string | null;
}

export interface StoredRepairProposal {
  id: number;
  runId: number;
  fingerprint: string;
  status: string;
  proposal: unknown;
  reviewedAt: string | null;
  createdAt: string;
}

export interface StoreOptions {
  dbPath?: string;
}

export class EvidenceStore {
  private db: DatabaseSyncType;
  private readonly dbPath: string;

  constructor(options: StoreOptions = {}) {
    const dbPath =
      options.dbPath ||
      join(process.cwd(), ".nightguard", "evidence.sqlite");

    this.dbPath = dbPath;

    mkdirSync(dirname(dbPath), { recursive: true });

    this.db = new DatabaseSync(dbPath);

    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");

    this.initializeSchema();
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS run_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_path TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        test_command TEXT,
        total_tests INTEGER NOT NULL DEFAULT 0,
        total_runs INTEGER NOT NULL DEFAULT 0,
        total_passing INTEGER NOT NULL DEFAULT 0,
        total_failing INTEGER NOT NULL DEFAULT 0,
        total_timed_out INTEGER NOT NULL DEFAULT 0,
        total_interrupted INTEGER NOT NULL DEFAULT 0,
        potentially_flaky_count INTEGER NOT NULL DEFAULT 0,
        total_duration_ms INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS test_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES run_records(id) ON DELETE CASCADE,
        test_file TEXT,
        command TEXT NOT NULL,
        classification TEXT NOT NULL,
        passing_runs INTEGER NOT NULL DEFAULT 0,
        failing_runs INTEGER NOT NULL DEFAULT 0,
        timed_out_runs INTEGER NOT NULL DEFAULT 0,
        interrupted_runs INTEGER NOT NULL DEFAULT 0,
        potentially_flaky INTEGER NOT NULL DEFAULT 0,
        consistently_passing INTEGER NOT NULL DEFAULT 0,
        consistently_failing INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS individual_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        test_result_id INTEGER NOT NULL REFERENCES test_results(id) ON DELETE CASCADE,
        run_index INTEGER NOT NULL,
        exit_code INTEGER,
        signal TEXT,
        timed_out INTEGER NOT NULL DEFAULT 0,
        interrupted INTEGER NOT NULL DEFAULT 0,
        passed INTEGER NOT NULL DEFAULT 0,
        stdout TEXT,
        stderr TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS fingerprints (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES run_records(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL,
        category TEXT NOT NULL,
        representative_message TEXT NOT NULL,
        failure_count INTEGER NOT NULL DEFAULT 0,
        test_files TEXT NOT NULL DEFAULT '[]',
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT
      );

      CREATE TABLE IF NOT EXISTS investigations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES run_records(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS repair_proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES run_records(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL,
        status TEXT NOT NULL,
        proposal_json TEXT NOT NULL,
        reviewed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS repair_outcomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        proposal_id INTEGER NOT NULL REFERENCES repair_proposals(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        outcome_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS verification_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES run_records(id) ON DELETE CASCADE,
        proposal_id INTEGER REFERENCES repair_proposals(id) ON DELETE SET NULL,
        status TEXT NOT NULL,
        verification_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS workflow_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id INTEGER NOT NULL REFERENCES run_records(id) ON DELETE CASCADE,
        step_key TEXT NOT NULL,
        status TEXT NOT NULL,
        input_json TEXT NOT NULL,
        output_json TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(run_id, step_key)
      );

      CREATE TABLE IF NOT EXISTS workflow_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repo_path TEXT NOT NULL,
        config_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS session_steps (
        session_id INTEGER NOT NULL REFERENCES workflow_sessions(id) ON DELETE CASCADE,
        step_key TEXT NOT NULL,
        status TEXT NOT NULL,
        output_json TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY(session_id, step_key)
      );

      CREATE INDEX IF NOT EXISTS idx_run_records_repo
        ON run_records(repo_path);

      CREATE INDEX IF NOT EXISTS idx_run_records_created
        ON run_records(created_at);

      CREATE INDEX IF NOT EXISTS idx_test_results_run
        ON test_results(run_id);

      CREATE INDEX IF NOT EXISTS idx_fingerprints_run
        ON fingerprints(run_id);

      CREATE INDEX IF NOT EXISTS idx_fingerprints_fp
        ON fingerprints(fingerprint);

      CREATE INDEX IF NOT EXISTS idx_repair_proposals_run
        ON repair_proposals(run_id);

      CREATE INDEX IF NOT EXISTS idx_repair_proposals_status
        ON repair_proposals(status);
    `);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Already closed.
    }
  }

  checkpointWal(): void {
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Best-effort WAL compaction between unattended cycles.
    }
  }

  saveInvestigation(
    runId: number,
    fingerprint: string,
    status: string,
    evidence: unknown,
  ): number {
    const result = this.db.prepare(`
      INSERT INTO investigations(
        run_id, fingerprint, status, evidence_json
      ) VALUES (?, ?, ?, ?)
    `).run(runId, fingerprint, status, JSON.stringify(redactValue(evidence)));

    return Number(result.lastInsertRowid);
  }

  listInvestigations(runId?: number, limit = 100): Array<{
    id: number;
    runId: number;
    fingerprint: string;
    status: string;
    evidence: unknown;
    createdAt: string;
  }> {
    const rows = runId === undefined
      ? this.db.prepare(`
          SELECT id, run_id, fingerprint, status, evidence_json, created_at
          FROM investigations
          ORDER BY id DESC
          LIMIT ?
        `).all(limit)
      : this.db.prepare(`
          SELECT id, run_id, fingerprint, status, evidence_json, created_at
          FROM investigations
          WHERE run_id = ?
          ORDER BY id DESC
          LIMIT ?
        `).all(runId, limit);

    return (rows as Array<{
      id: number;
      run_id: number;
      fingerprint: string;
      status: string;
      evidence_json: string;
      created_at: string;
    }>).map((row) => ({
      id: Number(row.id),
      runId: Number(row.run_id),
      fingerprint: row.fingerprint,
      status: row.status,
      evidence: redactValue(JSON.parse(row.evidence_json)),
      createdAt: row.created_at,
    }));
  }

  saveRepairProposal(
    runId: number,
    fingerprint: string,
    proposal: unknown,
    status = "pending_review",
  ): number {
    const result = this.db.prepare(`
      INSERT INTO repair_proposals(
        run_id, fingerprint, status, proposal_json
      ) VALUES (?, ?, ?, ?)
    `).run(
      runId,
      fingerprint,
      status,
      JSON.stringify(redactValue(proposal, { skipKeys: EXACT_PATCH_KEYS })),
    );

    return Number(result.lastInsertRowid);
  }

  getRepairProposal(proposalId: number): StoredRepairProposal | null {
    const row = this.db.prepare(`
      SELECT
        id,
        run_id,
        fingerprint,
        status,
        proposal_json,
        reviewed_at,
        created_at
      FROM repair_proposals
      WHERE id = ?
    `).get(proposalId) as {
      id: number;
      run_id: number;
      fingerprint: string;
      status: string;
      proposal_json: string;
      reviewed_at: string | null;
      created_at: string;
    } | undefined;

    if (!row) return null;

    return {
      id: Number(row.id),
      runId: Number(row.run_id),
      fingerprint: row.fingerprint,
      status: row.status,
      proposal: JSON.parse(row.proposal_json),
      reviewedAt: row.reviewed_at,
      createdAt: row.created_at,
    };
  }

  listRepairProposals(runId?: number): StoredRepairProposal[] {
    const rows = runId === undefined
      ? this.db.prepare(`
          SELECT
            id,
            run_id,
            fingerprint,
            status,
            proposal_json,
            reviewed_at,
            created_at
          FROM repair_proposals
          ORDER BY id DESC
        `).all()
      : this.db.prepare(`
          SELECT
            id,
            run_id,
            fingerprint,
            status,
            proposal_json,
            reviewed_at,
            created_at
          FROM repair_proposals
          WHERE run_id = ?
          ORDER BY id DESC
        `).all(runId);

    return (rows as Array<{
      id: number;
      run_id: number;
      fingerprint: string;
      status: string;
      proposal_json: string;
      reviewed_at: string | null;
      created_at: string;
    }>).map((row) => ({
      id: Number(row.id),
      runId: Number(row.run_id),
      fingerprint: row.fingerprint,
      status: row.status,
      proposal: JSON.parse(row.proposal_json),
      reviewedAt: row.reviewed_at,
      createdAt: row.created_at,
    }));
  }

  reviewRepairProposal(proposalId: number, approved: boolean): void {
    const result = this.db.prepare(`
      UPDATE repair_proposals
      SET status = ?, reviewed_at = datetime('now')
      WHERE id = ? AND status = 'pending_review'
    `).run(approved ? "approved" : "rejected", proposalId);

    if (Number(result.changes) !== 1) {
      throw new Error(
        "Proposal does not exist or has already been reviewed.",
      );
    }
  }

  isRepairProposalApproved(proposalId: number): boolean {
    const row = this.db.prepare(`
      SELECT status FROM repair_proposals WHERE id = ?
    `).get(proposalId) as { status: string } | undefined;

    return row?.status === "approved";
  }

  updateRepairProposalStatus(proposalId: number, status: string): void {
    const result = this.db.prepare(`
      UPDATE repair_proposals
      SET status = ?
      WHERE id = ?
    `).run(status, proposalId);

    if (Number(result.changes) !== 1) {
      throw new Error(`Repair proposal ${proposalId} does not exist.`);
    }
  }

  saveRepairOutcome(
    proposalId: number,
    status: string,
    outcome: unknown,
  ): number {
    const result = this.db.prepare(`
      INSERT INTO repair_outcomes(proposal_id, status, outcome_json)
      VALUES (?, ?, ?)
    `).run(proposalId, status, JSON.stringify(redactValue(outcome)));

    return Number(result.lastInsertRowid);
  }

  listRepairOutcomes(proposalId?: number): Array<{
    id: number;
    proposalId: number;
    status: string;
    outcome: unknown;
    createdAt: string;
  }> {
    const rows = proposalId === undefined
      ? this.db.prepare(`
          SELECT id, proposal_id, status, outcome_json, created_at
          FROM repair_outcomes
          ORDER BY id DESC
        `).all()
      : this.db.prepare(`
          SELECT id, proposal_id, status, outcome_json, created_at
          FROM repair_outcomes
          WHERE proposal_id = ?
          ORDER BY id DESC
        `).all(proposalId);

    return (rows as Array<{
      id: number;
      proposal_id: number;
      status: string;
      outcome_json: string;
      created_at: string;
    }>).map((row) => ({
      id: Number(row.id),
      proposalId: Number(row.proposal_id),
      status: row.status,
      outcome: JSON.parse(row.outcome_json),
      createdAt: row.created_at,
    }));
  }

  listVerifications(runId?: number, proposalId?: number): Array<{
    id: number;
    runId: number;
    proposalId: number | null;
    status: string;
    verification: unknown;
    createdAt: string;
  }> {
    let rows: unknown[];
    if (runId !== undefined && proposalId !== undefined) {
      rows = this.db.prepare(`
        SELECT id, run_id, proposal_id, status, verification_json, created_at
        FROM verification_records
        WHERE run_id = ? AND proposal_id = ?
        ORDER BY id DESC
      `).all(runId, proposalId);
    } else if (runId !== undefined) {
      rows = this.db.prepare(`
        SELECT id, run_id, proposal_id, status, verification_json, created_at
        FROM verification_records
        WHERE run_id = ?
        ORDER BY id DESC
      `).all(runId);
    } else if (proposalId !== undefined) {
      rows = this.db.prepare(`
        SELECT id, run_id, proposal_id, status, verification_json, created_at
        FROM verification_records
        WHERE proposal_id = ?
        ORDER BY id DESC
      `).all(proposalId);
    } else {
      rows = this.db.prepare(`
        SELECT id, run_id, proposal_id, status, verification_json, created_at
        FROM verification_records
        ORDER BY id DESC
      `).all();
    }

    return (rows as Array<{
      id: number;
      run_id: number;
      proposal_id: number | null;
      status: string;
      verification_json: string;
      created_at: string;
    }>).map((row) => ({
      id: Number(row.id),
      runId: Number(row.run_id),
      proposalId: row.proposal_id === null ? null : Number(row.proposal_id),
      status: row.status,
      verification: JSON.parse(row.verification_json),
      createdAt: row.created_at,
    }));
  }

  saveVerification(
    runId: number,
    verification: unknown,
    proposalId: number | null = null,
    status = "completed",
  ): number {
    const result = this.db.prepare(`
      INSERT INTO verification_records(
        run_id, proposal_id, status, verification_json
      ) VALUES (?, ?, ?, ?)
    `).run(
      runId,
      proposalId,
      status,
      JSON.stringify(redactValue(verification)),
    );

    return Number(result.lastInsertRowid);
  }

  beginWorkflowStep(
    runId: number,
    stepKey: string,
    input: unknown,
  ): void {
    this.db.prepare(`
      INSERT INTO workflow_steps(
        run_id, step_key, status, input_json, output_json
      ) VALUES (?, ?, 'running', ?, NULL)
      ON CONFLICT(run_id, step_key)
      DO UPDATE SET
        status = 'running',
        input_json = excluded.input_json,
        output_json = NULL,
        updated_at = datetime('now')
    `).run(runId, stepKey, JSON.stringify(redactValue(input)));
  }

  finishWorkflowStep(
    runId: number,
    stepKey: string,
    output: unknown,
    status = "completed",
  ): void {
    this.db.prepare(`
      UPDATE workflow_steps
      SET status = ?, output_json = ?, updated_at = datetime('now')
      WHERE run_id = ? AND step_key = ?
    `).run(status, JSON.stringify(redactValue(output)), runId, stepKey);
  }

  getRecoverableSteps(runId?: number): Array<{
    run_id: number;
    step_key: string;
    status: string;
    input_json: string;
    output_json: string | null;
  }> {
    const query = `
      SELECT run_id, step_key, status, input_json, output_json
      FROM workflow_steps
      WHERE status IN ('running', 'pending')
    `;

    return (
      runId === undefined
        ? this.db.prepare(query).all()
        : this.db.prepare(`${query} AND run_id = ?`).all(runId)
    ) as Array<{
      run_id: number;
      step_key: string;
      status: string;
      input_json: string;
      output_json: string | null;
    }>;
  }

  createWorkflowSession(repoPath: string, config: unknown): number {
    const result = this.db.prepare(`
      INSERT INTO workflow_sessions(repo_path, config_json)
      VALUES (?, ?)
    `).run(repoPath, JSON.stringify(config));

    return Number(result.lastInsertRowid);
  }

  getWorkflowSession(id: number): {
    id: number;
    repo_path: string;
    config_json: string;
    status: string;
  } | null {
    return (
      this.db.prepare(`
        SELECT id, repo_path, config_json, status
        FROM workflow_sessions
        WHERE id = ?
      `).get(id) as {
        id: number;
        repo_path: string;
        config_json: string;
        status: string;
      } | undefined
    ) ?? null;
  }

  setSessionStep(
    sessionId: number,
    stepKey: string,
    status: string,
    output?: unknown,
  ): void {
    this.db.prepare(`
      INSERT INTO session_steps(
        session_id, step_key, status, output_json
      ) VALUES (?, ?, ?, ?)
      ON CONFLICT(session_id, step_key)
      DO UPDATE SET
        status = excluded.status,
        output_json = excluded.output_json,
        updated_at = datetime('now')
    `).run(
      sessionId,
      stepKey,
      status,
      output === undefined ? null : JSON.stringify(redactValue(output)),
    );

    this.db.prepare(`
      UPDATE workflow_sessions
      SET updated_at = datetime('now')
      WHERE id = ?
    `).run(sessionId);
  }

  getSessionSteps(sessionId: number): Array<{
    step_key: string;
    status: string;
    output_json: string | null;
  }> {
    return this.db.prepare(`
      SELECT step_key, status, output_json
      FROM session_steps
      WHERE session_id = ?
      ORDER BY step_key
    `).all(sessionId) as Array<{
      step_key: string;
      status: string;
      output_json: string | null;
    }>;
  }

  finishWorkflowSession(sessionId: number, status = "completed"): void {
    this.db.prepare(`
      UPDATE workflow_sessions
      SET status = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(status, sessionId);
  }

  updateWorkflowSessionStatus(sessionId: number, status: string): void {
    this.db.prepare(`
      UPDATE workflow_sessions
      SET status = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(status, sessionId);
  }

  listWorkflowSessions(repoPath?: string, limit = 50): Array<{
    id: number;
    repo_path: string;
    config_json: string;
    status: string;
    created_at: string;
    updated_at: string;
  }> {
    const rows = repoPath
      ? this.db.prepare(`
          SELECT id, repo_path, config_json, status, created_at, updated_at
          FROM workflow_sessions
          WHERE repo_path = ?
          ORDER BY id DESC
          LIMIT ?
        `).all(repoPath, limit)
      : this.db.prepare(`
          SELECT id, repo_path, config_json, status, created_at, updated_at
          FROM workflow_sessions
          ORDER BY id DESC
          LIMIT ?
        `).all(limit);

    return rows as Array<{
      id: number;
      repo_path: string;
      config_json: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>;
  }

  listIncompleteSessions(repoPath?: string): Array<{
    id: number;
    repo_path: string;
    config_json: string;
    status: string;
    created_at: string;
    updated_at: string;
  }> {
    const rows = repoPath
      ? this.db.prepare(`
          SELECT id, repo_path, config_json, status, created_at, updated_at
          FROM workflow_sessions
          WHERE repo_path = ? AND status IN ('running', 'interrupted', 'failed', 'paused')
          ORDER BY id DESC
        `).all(repoPath)
      : this.db.prepare(`
          SELECT id, repo_path, config_json, status, created_at, updated_at
          FROM workflow_sessions
          WHERE status IN ('running', 'interrupted', 'failed', 'paused')
          ORDER BY id DESC
        `).all();

    return rows as Array<{
      id: number;
      repo_path: string;
      config_json: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>;
  }

  saveRun(
    repoPath: string,
    repoName: string,
    execution: {
      testCommand: string | null;
      totalTests: number;
      totalRuns: number;
      totalPassing: number;
      totalFailing: number;
      totalTimedOut: number;
      totalInterrupted: number;
      potentiallyFlakyCount: number;
      totalDurationMs: number;
      startedAt: string;
      finishedAt: string | null;
      testResults: Array<{
        testFile: string | null;
        command: string;
        classification: string;
        passingRuns: number;
        failingRuns: number;
        timedOutRuns: number;
        interruptedRuns: number;
        potentiallyFlaky: boolean;
        consistentlyPassing: boolean;
        consistentlyFailing: boolean;
        runs: TestRunResult[];
      }>;
      fingerprints: FailureFingerprint[];
    },
  ): number {
    const insertRun = this.db.prepare(`
      INSERT INTO run_records (
        repo_path, repo_name, test_command, total_tests, total_runs,
        total_passing, total_failing, total_timed_out, total_interrupted,
        potentially_flaky_count, total_duration_ms, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertTest = this.db.prepare(`
      INSERT INTO test_results (
        run_id, test_file, command, classification, passing_runs,
        failing_runs, timed_out_runs, interrupted_runs, potentially_flaky,
        consistently_passing, consistently_failing
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertIndividual = this.db.prepare(`
      INSERT INTO individual_runs (
        test_result_id, run_index, exit_code, signal, timed_out, interrupted,
        passed, stdout, stderr, duration_ms, started_at, finished_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertFp = this.db.prepare(`
      INSERT INTO fingerprints (
        run_id, fingerprint, category, representative_message, failure_count,
        test_files, first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.db.exec("BEGIN IMMEDIATE");

    try {
      const result = insertRun.run(
        repoPath,
        repoName,
        execution.testCommand,
        execution.totalTests,
        execution.totalRuns,
        execution.totalPassing,
        execution.totalFailing,
        execution.totalTimedOut,
        execution.totalInterrupted,
        execution.potentiallyFlakyCount,
        execution.totalDurationMs,
        execution.startedAt,
        execution.finishedAt,
      );

      const runId = Number(result.lastInsertRowid);

      for (const test of execution.testResults) {
        const testResult = insertTest.run(
          runId,
          test.testFile,
          test.command,
          test.classification,
          test.passingRuns,
          test.failingRuns,
          test.timedOutRuns,
          test.interruptedRuns,
          test.potentiallyFlaky ? 1 : 0,
          test.consistentlyPassing ? 1 : 0,
          test.consistentlyFailing ? 1 : 0,
        );

        const testResultId = Number(testResult.lastInsertRowid);

        for (let i = 0; i < test.runs.length; i++) {
          const run = test.runs[i];

          insertIndividual.run(
            testResultId,
            i,
            run.exitCode,
            run.signal,
            run.timedOut ? 1 : 0,
            run.interrupted ? 1 : 0,
            run.passed ? 1 : 0,
            redactSecrets(run.stdout ?? ""),
            redactSecrets(run.stderr ?? ""),
            run.durationMs,
            run.startedAt,
            run.finishedAt,
          );
        }
      }

      for (const fingerprint of execution.fingerprints) {
        insertFp.run(
          runId,
          fingerprint.fingerprint,
          fingerprint.category,
          redactSecrets(fingerprint.representativeMessage),
          fingerprint.failureCount,
          JSON.stringify(fingerprint.testFiles),
          fingerprint.firstSeenAt,
          fingerprint.lastSeenAt,
        );
      }

      this.db.exec("COMMIT");

      return runId;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Preserve original error.
      }

      throw error;
    }
  }

  listRuns(repoPath?: string, limit = 50): StoredRunRecord[] {
    if (repoPath) {
      return this.db.prepare(`
        SELECT * FROM run_records
        WHERE repo_path = ?
        ORDER BY created_at DESC
        LIMIT ?
      `).all(repoPath, limit) as unknown as StoredRunRecord[];
    }

    return this.db.prepare(`
      SELECT * FROM run_records
      ORDER BY created_at DESC
      LIMIT ?
    `).all(limit) as unknown as StoredRunRecord[];
  }

  getRun(runId: number): (
    StoredRunRecord & {
      testResults: Array<
        StoredTestResult & {
          individualRuns: StoredIndividualRun[];
        }
      >;
      fingerprints: StoredFingerprint[];
    }
  ) | null {
    const row = this.db.prepare(`
      SELECT * FROM run_records WHERE id = ?
    `).get(runId) as unknown as StoredRunRecord | undefined;

    if (!row) return null;

    const testResults = this.db.prepare(`
      SELECT * FROM test_results WHERE run_id = ? ORDER BY id
    `).all(runId) as unknown as StoredTestResult[];

    const resultsWithRuns = testResults.map((test) => ({
      ...test,
      individualRuns: this.db.prepare(`
        SELECT * FROM individual_runs
        WHERE test_result_id = ?
        ORDER BY run_index
      `).all(test.id) as unknown as StoredIndividualRun[],
    }));

    const fingerprints = this.db.prepare(`
      SELECT * FROM fingerprints
      WHERE run_id = ?
      ORDER BY failure_count DESC, first_seen_at
    `).all(runId) as unknown as StoredFingerprint[];

    return {
      ...row,
      testResults: resultsWithRuns,
      fingerprints,
    };
  }

  listFingerprints(
    repoPath?: string,
    limit = 100,
  ): Array<StoredFingerprint & { runId: number; repoPath: string }> {
    const query = `
      SELECT f.*, r.id as runId, r.repo_path as repoPath
      FROM fingerprints f
      JOIN run_records r ON f.run_id = r.id
    `;

    if (repoPath) {
      return this.db.prepare(`
        ${query}
        WHERE r.repo_path = ?
        ORDER BY f.failure_count DESC, f.first_seen_at
        LIMIT ?
      `).all(repoPath, limit) as unknown as Array<
        StoredFingerprint & { runId: number; repoPath: string }
      >;
    }

    return this.db.prepare(`
      ${query}
      ORDER BY f.failure_count DESC, f.first_seen_at
      LIMIT ?
    `).all(limit) as unknown as Array<
      StoredFingerprint & { runId: number; repoPath: string }
    >;
  }

  countRuns(repoPath?: string): number {
    const row = repoPath
      ? this.db.prepare(`
          SELECT COUNT(*) as n FROM run_records WHERE repo_path = ?
        `).get(repoPath) as { n: number }
      : this.db.prepare(`
          SELECT COUNT(*) as n FROM run_records
        `).get() as { n: number };

    return Number(row.n);
  }

  deleteRunsForRepo(repoPath: string): number {
    const result = this.db.prepare(`
      DELETE FROM run_records WHERE repo_path = ?
    `).run(repoPath);

    return Number(result.changes);
  }

  clearAll(): number {
    const result = this.db.prepare(`
      DELETE FROM run_records
    `).run();

    return Number(result.changes);
  }
}

export function saveExecutionToStore(
  store: EvidenceStore,
  repoPath: string,
  repoName: string,
  discovery: DiscoveryResult,
  execution: {
    results: Array<RepeatedRunResult & { testFile: string | null }>;
    totalRuns: number;
    totalPassing: number;
    totalFailing: number;
    totalTimedOut: number;
    totalInterrupted: number;
    potentiallyFlakyCount: number;
    startedAt: string;
    finishedAt: string | null;
    totalDurationMs: number;
  },
  fingerprints: FailureFingerprint[],
): number {
  const testResults = execution.results.map((result) => {
    let classification = "insufficient_data";

    if (result.potentiallyFlaky) {
      classification = "potentially_flaky";
    } else if (result.consistentlyPassing) {
      classification = "consistently_passing";
    } else if (result.consistentlyFailing) {
      classification = "consistently_failing";
    }

    return {
      testFile: result.testFile,
      command: result.command,
      classification,
      passingRuns: result.passingRuns,
      failingRuns: result.failingRuns,
      timedOutRuns: result.timedOutRuns,
      interruptedRuns: result.interruptedRuns,
      potentiallyFlaky: result.potentiallyFlaky,
      consistentlyPassing: result.consistentlyPassing,
      consistentlyFailing: result.consistentlyFailing,
      runs: result.runs,
    };
  });

  return store.saveRun(repoPath, repoName, {
    testCommand: discovery.framework?.testCommand ?? null,
    totalTests: discovery.totalDiscovered,
    totalRuns: execution.totalRuns,
    totalPassing: execution.totalPassing,
    totalFailing: execution.totalFailing,
    totalTimedOut: execution.totalTimedOut,
    totalInterrupted: execution.totalInterrupted,
    potentiallyFlakyCount: execution.potentiallyFlakyCount,
    totalDurationMs: execution.totalDurationMs,
    startedAt: execution.startedAt,
    finishedAt: execution.finishedAt,
    testResults,
    fingerprints,
  });
}
