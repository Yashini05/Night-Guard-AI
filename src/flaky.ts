import type { TestRunResult, RepeatedRunResult } from "./executor.js";

/**
 * Flaky-test detection for NightGuard AI.
 *
 * Classifies tests based on repeated execution history:
 *  - consistently passing: every run passed
 *  - consistently failing: every run failed (no passes)
 *  - potentially flaky: passed in some runs and failed in others
 *
 * A test is never classified as flaky based on a single execution.
 */

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export type TestClassification =
  | "consistently_passing"
  | "consistently_failing"
  | "potentially_flaky"
  | "insufficient_data";

export interface FlakyFinding {
  testFile: string | null;
  command: string;
  classification: TestClassification;
  totalRuns: number;
  passingRuns: number;
  failingRuns: number;
  timedOutRuns: number;
  interruptedRuns: number;
  runHistory: Array<{ runIndex: number; passed: boolean; timedOut: boolean; interrupted: boolean; exitCode: number | null; durationMs: number }>;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  evidence: RepeatedRunResult;
}

/* ------------------------------------------------------------------ */
/* Classification                                                     */
/* ------------------------------------------------------------------ */

/**
 * Classify a single test's repeated-run result.
 */
export function classifyTest(result: RepeatedRunResult): FlakyFinding {
  const { totalRuns, passingRuns, failingRuns, timedOutRuns, interruptedRuns } = result;

  let classification: TestClassification;
  if (totalRuns === 0) {
    classification = "insufficient_data";
  } else if (totalRuns === 1) {
    // A single execution is never enough to call something flaky.
    classification = result.passingRuns === 1 ? "consistently_passing" : "consistently_failing";
  } else if (passingRuns === totalRuns) {
    classification = "consistently_passing";
  } else if (passingRuns === 0) {
    classification = "consistently_failing";
  } else {
    // Passed in some runs, failed/timed out/interrupted in others -> potentially flaky.
    classification = "potentially_flaky";
  }

  const runHistory = result.runs.map((r, i) => ({
    runIndex: i,
    passed: r.passed,
    timedOut: r.timedOut,
    interrupted: r.interrupted,
    exitCode: r.exitCode,
    durationMs: r.durationMs,
  }));

  const started = result.runs.reduce((earliest, r) => {
    if (!earliest) return r.startedAt;
    return r.startedAt < earliest ? r.startedAt : earliest;
  }, "" as string | null);

  const finished = result.runs.reduce((latest, r) => {
    if (!r.finishedAt) return latest;
    if (!latest) return r.finishedAt;
    return r.finishedAt > latest ? r.finishedAt : latest;
  }, "" as string | null);

  return {
    testFile: result.testFile,
    command: result.command,
    classification,
    totalRuns,
    passingRuns,
    failingRuns,
    timedOutRuns,
    interruptedRuns,
    runHistory,
    firstSeenAt: started,
    lastSeenAt: finished,
    evidence: result,
  };
}

/**
 * Classify all repeated-run results from an ExecuteResult.
 */
export function classifyAll(results: RepeatedRunResult[]): FlakyFinding[] {
  return results.map(classifyTest);
}

/**
 * Filter findings to only potentially flaky tests.
 */
export function getPotentiallyFlaky(findings: FlakyFinding[]): FlakyFinding[] {
  return findings.filter((f) => f.classification === "potentially_flaky");
}

/**
 * Filter findings to only consistently failing tests.
 */
export function getConsistentlyFailing(findings: FlakyFinding[]): FlakyFinding[] {
  return findings.filter((f) => f.classification === "consistently_failing");
}

/**
 * Filter findings to only consistently passing tests.
 */
export function getConsistentlyPassing(findings: FlakyFinding[]): FlakyFinding[] {
  return findings.filter((f) => f.classification === "consistently_passing");
}

/**
 * Summarize flaky detection across all findings.
 */
export interface FlakySummary {
  totalTests: number;
  consistentlyPassing: number;
  consistentlyFailing: number;
  potentiallyFlaky: number;
  insufficientData: number;
  findings: FlakyFinding[];
}

export function summarizeFlaky(findings: FlakyFinding[]): FlakySummary {
  return {
    totalTests: findings.length,
    consistentlyPassing: getConsistentlyPassing(findings).length,
    consistentlyFailing: getConsistentlyFailing(findings).length,
    potentiallyFlaky: getPotentiallyFlaky(findings).length,
    insufficientData: findings.filter((f) => f.classification === "insufficient_data").length,
    findings,
  };
}
