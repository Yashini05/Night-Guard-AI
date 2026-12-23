import type { EvidenceStore } from "./store.js";
import { redactErrorMessage, redactSecrets, redactValue } from "./redact.js";

/**
 * Persistent workflow session recovery for NightGuard AI.
 *
 * Checkpoints each pipeline stage in SQLite (`workflow_sessions` and
 * `session_steps`) so an interrupted or failed run can be inspected and
 * resumed safely from the last incomplete step without re-running already
 * completed stages or falsely marking an incomplete session as completed.
 */

export const PIPELINE_STEPS = [
  "scan",
  "discover",
  "execute",
  "classify",
  "persist",
  "investigate",
  "sonarqube",
  "propose_repairs",
  "report",
] as const;

export type PipelineStepKey = (typeof PIPELINE_STEPS)[number];

export type SessionStatus =
  | "running"
  | "completed"
  | "interrupted"
  | "failed"
  | "paused";

export type StepStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "skipped"
  | "interrupted";

export interface SessionConfig {
  repoPath: string;
  repeats: number;
  timeoutMs: number;
  proposeRepairs: boolean;
  sonarQube?: boolean;
  sonarProjectKey?: string;
  reportOut?: string;
  createdAt: string;
}

export interface SessionStepRecord {
  stepKey: string;
  status: StepStatus;
  output: unknown;
}

export interface SessionSnapshot {
  sessionId: number;
  repoPath: string;
  status: SessionStatus;
  config: SessionConfig;
  steps: SessionStepRecord[];
  completedSteps: string[];
  nextStep: PipelineStepKey | null;
}

function parseJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class SessionManager {
  private readonly store: EvidenceStore;

  constructor(store: EvidenceStore) {
    this.store = store;
  }

  startSession(config: Omit<SessionConfig, "createdAt">): number {
    const fullConfig: SessionConfig = {
      ...config,
      createdAt: new Date().toISOString(),
    };
    const sessionId = this.store.createWorkflowSession(
      config.repoPath,
      fullConfig,
    );

    for (const step of PIPELINE_STEPS) {
      this.store.setSessionStep(sessionId, step, "pending");
    }

    return sessionId;
  }

  getSnapshot(sessionId: number): SessionSnapshot | null {
    const session = this.store.getWorkflowSession(sessionId);
    if (!session) return null;

    const config = parseJsonSafe<SessionConfig>(session.config_json, {
      repoPath: session.repo_path,
      repeats: 3,
      timeoutMs: 120_000,
      proposeRepairs: false,
      createdAt: "",
    });

    const rawSteps = this.store.getSessionSteps(sessionId);
    const stepMap = new Map<string, SessionStepRecord>();
    for (const row of rawSteps) {
      stepMap.set(row.step_key, {
        stepKey: row.step_key,
        status: row.status as StepStatus,
        output: parseJsonSafe<unknown>(row.output_json, null),
      });
    }

    const steps: SessionStepRecord[] = PIPELINE_STEPS.map((key) => {
      return (
        stepMap.get(key) ?? {
          stepKey: key,
          status: "pending" as StepStatus,
          output: null,
        }
      );
    });

    const completedSteps = steps
      .filter((step) => step.status === "completed" || step.status === "skipped")
      .map((step) => step.stepKey);

    const nextStep =
      PIPELINE_STEPS.find((key) => {
        const record = stepMap.get(key);
        return !record || (record.status !== "completed" && record.status !== "skipped");
      }) ?? null;

    return {
      sessionId: session.id,
      repoPath: session.repo_path,
      status: session.status as SessionStatus,
      config,
      steps,
      completedSteps,
      nextStep,
    };
  }

  /**
   * Prepare an existing session for resumption.
   * Any step left in 'running' state after a crash is reset to 'interrupted'
   * so it will be re-executed safely on resume.
   */
  prepareResume(sessionId: number): SessionSnapshot {
    const snapshot = this.getSnapshot(sessionId);
    if (!snapshot) {
      throw new Error(`Session ${sessionId} was not found.`);
    }

    if (snapshot.status === "completed") {
      throw new Error(`Session ${sessionId} is already completed.`);
    }

    for (const step of snapshot.steps) {
      if (step.status === "running") {
        this.store.setSessionStep(sessionId, step.stepKey, "interrupted");
      }
    }

    this.store.updateWorkflowSessionStatus(sessionId, "running");
    return this.getSnapshot(sessionId)!;
  }

  getStepOutput<T>(snapshot: SessionSnapshot, stepKey: PipelineStepKey): T | null {
    const step = snapshot.steps.find((item) => item.stepKey === stepKey);
    if (!step || step.status !== "completed") {
      return null;
    }
    return step.output as T;
  }

  isStepCompleted(snapshot: SessionSnapshot, stepKey: PipelineStepKey): boolean {
    const step = snapshot.steps.find((item) => item.stepKey === stepKey);
    return step?.status === "completed" || step?.status === "skipped";
  }

  beginStep(sessionId: number, stepKey: PipelineStepKey): void {
    this.store.setSessionStep(sessionId, stepKey, "running");
  }

  completeStep(sessionId: number, stepKey: PipelineStepKey, output: unknown): void {
    this.store.setSessionStep(sessionId, stepKey, "completed", redactValue(output));
  }

  skipStep(sessionId: number, stepKey: PipelineStepKey, reason: string): void {
    this.store.setSessionStep(sessionId, stepKey, "skipped", { reason: redactSecrets(reason) });
  }

  failStep(sessionId: number, stepKey: PipelineStepKey, error: unknown): void {
    const message = redactErrorMessage(error);
    this.store.setSessionStep(sessionId, stepKey, "failed", { error: message });
    this.store.updateWorkflowSessionStatus(sessionId, "failed");
  }

  interruptStep(sessionId: number, stepKey: PipelineStepKey, reason = "Process interrupted"): void {
    this.store.setSessionStep(sessionId, stepKey, "interrupted", { reason: redactSecrets(reason) });
    this.store.updateWorkflowSessionStatus(sessionId, "interrupted");
  }

  completeSession(sessionId: number): void {
    const snapshot = this.getSnapshot(sessionId);
    if (!snapshot) {
      throw new Error(`Session ${sessionId} was not found.`);
    }
    if (snapshot.nextStep !== null) {
      throw new Error(
        `Cannot mark session ${sessionId} completed; step "${snapshot.nextStep}" is not finished.`,
      );
    }
    this.store.finishWorkflowSession(sessionId, "completed");
  }

  listSessions(repoPath?: string, limit = 50) {
    return this.store.listWorkflowSessions(repoPath, limit);
  }

  listIncompleteSessions(repoPath?: string) {
    return this.store.listIncompleteSessions(repoPath);
  }
}
