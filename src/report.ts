import type { RepoMetadata } from "./scanner.js";
import type { DiscoveryResult } from "./discovery.js";
import type { FlakyFinding, FlakySummary } from "./flaky.js";
import type { FailureFingerprint } from "./fingerprint.js";
import type { RepeatedRunResult } from "./executor.js";
import type { SonarQubeResult } from "./sonarqube.js";
import { redactSecrets } from "./redact.js";

/**
 * Markdown report generator for NightGuard AI.
 *
 * Produces a human-readable report containing repository info, tests
 * discovered and executed, run totals, passing/failing results, potential
 * flaky tests, failure groups and evidence, execution duration, and errors
 * / limitations.
 */

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface ReportOptions {
  repoPath: string;
  repoName: string;
  metadata: RepoMetadata;
  discovery: DiscoveryResult;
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
    errors: string[];
  };
  flakySummary: FlakySummary;
  fingerprints: FailureFingerprint[];
  storedRunId: number | null;
  sessionId?: number | null;
  sonarQube?: SonarQubeResult | null;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function durationMsToString(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(1)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(2)} s`;
  const m = s / 60;
  return `${m.toFixed(2)} min`;
}

function escapeTableCell(text: string): string {
  return redactSecrets(String(text)).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function boolIcon(value: boolean): string {
  return value ? "Yes" : "No";
}

function classificationLabel(r: { potentiallyFlaky: boolean; consistentlyPassing: boolean; consistentlyFailing: boolean }): string {
  if (r.potentiallyFlaky) return "potentially_flaky";
  if (r.consistentlyPassing) return "consistently_passing";
  if (r.consistentlyFailing) return "consistently_failing";
  return "insufficient_data";
}

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

export function generateReport(options: ReportOptions): string {
  const {
    repoPath,
    repoName,
    metadata,
    discovery,
    execution,
    flakySummary,
    fingerprints,
    storedRunId,
    sessionId,
    sonarQube,
  } = options;

  const lines: string[] = [];

  lines.push("# NightGuard AI Reliability Report");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push("");

  /* ---------------- Repository information ---------------- */
  lines.push("## Repository Information");
  lines.push("");
  lines.push(`- **Repository:** ${escapeTableCell(repoName)}`);
  lines.push(`- **Path:** ${escapeTableCell(repoPath)}`);
  lines.push(`- **Language:** ${metadata.language ? `${metadata.language.name} (${metadata.language.confidence})` : "Unknown"}`);
  lines.push(`- **Package manager:** ${metadata.packageManager ?? "None detected"}`);
  lines.push(`- **Has package.json:** ${boolIcon(metadata.hasPackageJson)}`);
  lines.push(`- **Has lockfile:** ${boolIcon(metadata.hasLockfile)}`);
  lines.push(`- **Test framework:** ${discovery.framework ? `${discovery.framework.name} (${discovery.framework.confidence})` : "None detected"}`);
  lines.push(`- **Test command:** ${execution.errors.length > 0 ? "Not executed" : (discovery.framework?.testCommand ?? "node --test")}`);
  lines.push(`- **Test config files:** ${metadata.testConfigFiles.length > 0 ? metadata.testConfigFiles.join(", ") : "None"}`);
  lines.push("");

  /* ---------------- Tests discovered ---------------- */
  lines.push("## Tests Discovered and Executed");
  lines.push("");
  lines.push(`- **Tests discovered:** ${discovery.totalDiscovered}`);
  lines.push(`- **Test files executed:** ${execution.results.length}`);
  lines.push("");
  if (discovery.testFiles.length > 0) {
    lines.push("| Test file | Framework | Matched glob |");
    lines.push("|---|---|---|");
    for (const tf of discovery.testFiles) {
      lines.push(`| ${escapeTableCell(tf.relativePath)} | ${escapeTableCell(tf.framework)} | ${escapeTableCell(tf.matchedGlob)} |`);
    }
    lines.push("");
  } else {
    lines.push("_No test files discovered._");
    lines.push("");
  }

  if (discovery.errors.length > 0) {
    lines.push("### Discovery errors");
    lines.push("");
    for (const err of discovery.errors) {
      lines.push(`- ${escapeTableCell(err)}`);
    }
    lines.push("");
  }

  /* ---------------- Execution summary ---------------- */
  lines.push("## Execution Summary");
  lines.push("");
  lines.push(`- **Total test runs:** ${execution.totalRuns}`);
  lines.push(`- **Passing runs:** ${execution.totalPassing}`);
  lines.push(`- **Failing runs:** ${execution.totalFailing}`);
  lines.push(`- **Timed out runs:** ${execution.totalTimedOut}`);
  lines.push(`- **Interrupted runs:** ${execution.totalInterrupted}`);
  lines.push(`- **Potentially flaky tests:** ${execution.potentiallyFlakyCount}`);
  lines.push(`- **Execution duration:** ${durationMsToString(execution.totalDurationMs)}`);
  lines.push(`- **Started:** ${execution.startedAt}`);
  lines.push(`- **Finished:** ${execution.finishedAt ?? "N/A"}`);
  lines.push(`- **Persistent run id:** ${storedRunId ?? "not stored"}`);
  if (sessionId !== undefined && sessionId !== null) {
    lines.push(`- **Workflow session id:** ${sessionId}`);
  }
  lines.push("");

  /* ---------------- Per-test results ---------------- */
  lines.push("## Per-Test Results");
  lines.push("");
  if (execution.results.length === 0) {
    lines.push("_No tests were executed._");
    lines.push("");
  } else {
    lines.push("| Test file | Classification | Runs | Passing | Failing | Timed out | Interrupted |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const r of execution.results) {
      lines.push(
        `| ${escapeTableCell(r.testFile ? r.testFile.split(/[\\/]/).pop() ?? r.testFile : "<suite>")} | ${classificationLabel(r)} | ${r.totalRuns} | ${r.passingRuns} | ${r.failingRuns} | ${r.timedOutRuns} | ${r.interruptedRuns} |`,
      );
    }
    lines.push("");
  }

  /* ---------------- Flaky tests ---------------- */
  lines.push("## Potential Flaky Tests");
  lines.push("");
  const flaky = flakySummary.findings.filter((f) => f.classification === "potentially_flaky");
  if (flaky.length === 0) {
    lines.push("_No potentially flaky tests detected._");
    lines.push("");
  } else {
    lines.push(`| Test file | Classification | Runs | Passing | Failing | Timed out | Interrupted |`);
    lines.push("|---|---|---|---|---|---|---|");
    for (const f of flaky) {
      lines.push(
        `| ${escapeTableCell(f.testFile ? f.testFile.split(/[\\/]/).pop() ?? f.testFile : "<suite>")} | ${f.classification} | ${f.totalRuns} | ${f.passingRuns} | ${f.failingRuns} | ${f.timedOutRuns} | ${f.interruptedRuns} |`,
      );
    }
    lines.push("");
    lines.push("### Flaky test run history");
    lines.push("");
    for (const f of flaky) {
      lines.push(`#### ${escapeTableCell(f.testFile ?? "<suite>")}`);
      lines.push("");
      lines.push(`- Command: \`${escapeTableCell(f.command)}\``);
      lines.push(`- Runs: ${f.totalRuns} (passing: ${f.passingRuns}, failing: ${f.failingRuns}, timed out: ${f.timedOutRuns}, interrupted: ${f.interruptedRuns})`);
      lines.push("| Run # | Passed | Timed out | Interrupted | Exit code | Duration |");
      lines.push("|---|---|---|---|---|---|");
      for (const h of f.runHistory) {
        lines.push(
          `| ${h.runIndex + 1} | ${boolIcon(h.passed)} | ${boolIcon(h.timedOut)} | ${boolIcon(h.interrupted)} | ${h.exitCode ?? "N/A"} | ${h.durationMs.toFixed(1)} ms |`,
        );
      }
      lines.push("");
    }
  }

  /* ---------------- Failure fingerprints ---------------- */
  lines.push("## Failure Fingerprints");
  lines.push("");
  if (fingerprints.length === 0) {
    lines.push("_No failures recorded._");
    lines.push("");
  } else {
    lines.push(`| Fingerprint | Category | Failures | Test files | First seen |`);
    lines.push("|---|---|---|---|---|");
    for (const fp of fingerprints) {
      lines.push(
        `| \`${fp.fingerprint}\` | ${escapeTableCell(fp.category)} | ${fp.failureCount} | ${escapeTableCell(fp.testFiles.join(", "))} | ${fp.firstSeenAt} |`,
      );
    }
    lines.push("");

    lines.push("### Failure evidence details");
    lines.push("");
    for (const fp of fingerprints) {
      lines.push(`#### ${fp.category} (\`${fp.fingerprint}\`) - ${fp.failureCount} failure(s)`);
      lines.push("");
      lines.push(`- **Representative message:** ${escapeTableCell(fp.representativeMessage) || "_(none)_"}`);
      lines.push(`- **Representative stack:**`);
      lines.push("```");
      lines.push(redactSecrets(fp.representativeStack) || "_(none)_");
      lines.push("```");
      lines.push(`- **Test files:** ${fp.testFiles.join(", ")}`);
      lines.push(`- **First seen:** ${fp.firstSeenAt}`);
      lines.push(`- **Last seen:** ${fp.lastSeenAt ?? "N/A"}`);
      lines.push("");
    }
  }

  /* ---------------- SonarQube analysis ---------------- */
  if (sonarQube) {
    lines.push("## SonarQube Code Quality");
    lines.push("");
    lines.push(`- **Status:** ${sonarQube.status}`);
    lines.push(`- **Quality Gate:** ${sonarQube.qualityGate ?? "unavailable"}`);
    if (sonarQube.projectKey) {
      lines.push(`- **Project Key:** \`${escapeTableCell(sonarQube.projectKey)}\``);
    }
    if (sonarQube.hostUrl) {
      lines.push(`- **Server:** ${escapeTableCell(sonarQube.hostUrl)}`);
    }
    if (sonarQube.reason) {
      lines.push(`- **Details:** ${escapeTableCell(sonarQube.reason)}`);
    }
    if (sonarQube.issues.length > 0) {
      lines.push("");
      lines.push(`**Issues found:** ${sonarQube.totalIssues}`);
      lines.push("");
      lines.push("| Severity | Type | File | Line | Message |");
      lines.push("|---|---|---|---|---|");
      for (const issue of sonarQube.issues.slice(0, 25)) {
        lines.push(
          `| ${escapeTableCell(issue.severity)} | ${escapeTableCell(issue.type)} | ${escapeTableCell(issue.file)} | ${issue.line ?? "-"} | ${escapeTableCell(issue.message)} |`,
        );
      }
    }
    lines.push("");
  }

  /* ---------------- Errors and limitations ---------------- */
  lines.push("## Errors and Limitations");
  lines.push("");
  const allErrors: string[] = [];
  allErrors.push(...discovery.errors);
  allErrors.push(...execution.errors);
  if (allErrors.length > 0) {
    for (const err of allErrors) {
      lines.push(`- ${escapeTableCell(err)}`);
    }
  } else {
    lines.push("_No errors encountered._");
  }
  lines.push("");
  lines.push("- **Non-destructive execution:** Commands are checked against a safety allowlist; destructive commands are rejected.");
  lines.push("- **File-level granularity:** Tests are executed per test file via the framework command; individual test-case parsing is not performed in this version.");
  lines.push("- **Flaky detection requires at least 2 runs:** A single execution is never classified as flaky.");
  lines.push("- **Storage:** Evidence is persisted to SQLite under `.nightguard/evidence.sqlite` (no secrets stored).");
  lines.push("");

  return lines.join("\n");
}
