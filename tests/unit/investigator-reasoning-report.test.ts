import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { investigateFailures } from "../../src/investigator.js";
import { reasonAboutFailures } from "../../src/reasoning-engine.js";
import { generateReport } from "../../src/report.js";
import { EvidenceStore } from "../../src/store.js";
import type { FailureFingerprint } from "../../src/fingerprint.js";

function makeFp(id: string, category: string, message: string, testFiles: string[]): FailureFingerprint {
  return {
    fingerprint: id,
    category,
    representativeMessage: message,
    representativeStack: "",
    testFiles,
    failureCount: 2,
    exampleEvidence: {
      testFile: testFiles[0] ?? null,
      runIndex: 0,
      exitCode: 1,
      signal: null,
      message,
      stack: "",
      category,
      fingerprint: id,
      stdout: "",
      stderr: message,
      durationMs: 10,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:00.010Z",
    },
    evidence: [
      {
        testFile: testFiles[0] ?? null,
        runIndex: 0,
        exitCode: 1,
        signal: null,
        message,
        stack: "",
        category,
        fingerprint: id,
        stdout: "",
        stderr: message,
        durationMs: 10,
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:00:00.010Z",
      },
    ],
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.010Z",
  };
}

test("investigator extracts repo-relative imported source context safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-inv-"));
  const dbPath = join(dir, "inv.sqlite");
  const store = new EvidenceStore({ dbPath });
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, "src", "sum.ts"), "export const sum = (a: number, b: number) => a - b;\n", "utf8");
    writeFileSync(
      join(dir, "tests", "sum.test.ts"),
      "import test from 'node:test';\nimport { sum } from '../src/sum.ts';\ntest('sum', () => { sum(1, 2); });\n",
      "utf8",
    );

    const runId = store.saveRun(dir, "inv-repo", {
      testCommand: "node --test",
      totalTests: 1,
      totalRuns: 1,
      totalPassing: 0,
      totalFailing: 1,
      totalTimedOut: 0,
      totalInterrupted: 0,
      potentiallyFlakyCount: 0,
      totalDurationMs: 5,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      testResults: [],
      fingerprints: [],
    });

    const result = investigateFailures(
      dir,
      runId,
      [makeFp("fp-sum", "AssertionError", "AssertionError: expected 3 got -1", ["tests/sum.test.ts"])],
      store,
    );
    assert.equal(result.investigated, 1);
    const files = result.findings[0].sourceContext.map((c) => c.file);
    assert.ok(files.includes("src/sum.ts"), `Expected repo-relative src/sum.ts, got ${files.join(", ")}`);
    assert.ok(files.includes("tests/sum.test.ts"));
    assert.equal(result.findings[0].hypotheses.length > 0, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reasonAboutFailures classifies known failure patterns and counts unresolved", () => {
  const reasoning = reasonAboutFailures([
    makeFp("1", "Timeout", "Execution timed out after 5000ms", []),
    makeFp("2", "AssertionError", "AssertionError: expected 1 to equal 2", []),
    makeFp("3", "ModuleNotFound", "Cannot find module './missing'", []),
    makeFp("4", "Unknown", "completely opaque failure", []),
  ]);

  assert.equal(reasoning.totalAnalyzed, 4);
  assert.equal(reasoning.diagnoses[0].category, "timeout");
  assert.equal(reasoning.diagnoses[1].category, "assertion");
  assert.equal(reasoning.diagnoses[2].category, "module-resolution");
  assert.equal(reasoning.diagnoses[3].category, "unknown");
  assert.equal(reasoning.unresolved, 1);
  assert.ok(reasoning.diagnoses.every((d) => d.needsHumanReview === true));
});

test("generateReport renders session ID, flaky history, fingerprints, and SonarQube section", () => {
  const report = generateReport({
    repoPath: "D:\\demo",
    repoName: "demo",
    metadata: {
      path: "D:\\demo",
      name: "demo",
      exists: true,
      isDirectory: true,
      readable: true,
      language: { name: "TypeScript", confidence: "high", evidence: ["tsconfig.json"] },
      testFramework: {
        name: "node:test",
        confidence: "high",
        evidence: ["script:test"],
        testFileGlobs: ["**/*.test.ts"],
        testCommand: "node --import tsx --test",
      },
      packageManager: "npm",
      hasPackageJson: true,
      hasLockfile: true,
      testConfigFiles: [],
      sourceFileCounts: {},
      testFileCounts: {},
      scannedAt: "2026-01-01T00:00:00.000Z",
    },
    discovery: {
      repoPath: "D:\\demo",
      framework: null,
      testFiles: [],
      totalDiscovered: 1,
      scannedAt: "2026-01-01T00:00:00.000Z",
      errors: [],
    },
    execution: {
      results: [],
      totalRuns: 2,
      totalPassing: 1,
      totalFailing: 1,
      totalTimedOut: 0,
      totalInterrupted: 0,
      potentiallyFlakyCount: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      totalDurationMs: 42.5,
      errors: [],
    },
    flakySummary: {
      totalTests: 1,
      consistentlyPassing: 0,
      consistentlyFailing: 0,
      potentiallyFlaky: 1,
      insufficientData: 0,
      findings: [],
    },
    fingerprints: [makeFp("abc", "AssertionError", "expected 90 got 10", ["tests/a.test.ts"])],
    storedRunId: 7,
    sessionId: 3,
    sonarQube: {
      status: "unavailable",
      hostUrl: "http://127.0.0.1:9000",
      projectKey: "demo",
      qualityGate: null,
      conditions: [],
      issues: [],
      totalIssues: 0,
      scannerExecuted: false,
      scannerAvailable: false,
      reason: "Server unreachable",
      checkedAt: "2026-01-01T00:00:00.000Z",
    },
  });

  assert.match(report, /Workflow session id:\*\* 3/);
  assert.match(report, /Persistent run id:\*\* 7/);
  assert.match(report, /SonarQube Code Quality/);
  assert.match(report, /unavailable/);
  assert.match(report, /42\.5 ms/);
  assert.match(report, /abc/);
});
