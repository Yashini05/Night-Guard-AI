import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runTest, type RepeatedRunResult } from "../../src/executor.js";
import { classifyTest, summarizeFlaky } from "../../src/flaky.js";
import { groupFailuresFromResults } from "../../src/fingerprint.js";

test("executor rejects destructive and non-allowlisted commands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-exec-"));
  try {
    const destructive = await runTest("rm -rf /", { cwd: dir });
    assert.equal(destructive.passed, false);
    assert.match(destructive.error ?? "", /destructive/i);

    const disallowed = await runTest("powershell -c whoami", { cwd: dir });
    assert.equal(disallowed.passed, false);
    assert.match(disallowed.error ?? "", /allowlist/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("executor supports cancellation via AbortSignal", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-abort-"));
  try {
    const controller = new AbortController();
    controller.abort();
    const res = await runTest("node -e \"console.log('hi')\"", {
      cwd: dir,
      signal: controller.signal,
    });
    assert.equal(res.interrupted, true);
    assert.equal(res.passed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("flaky classifier never marks a single run as flaky", () => {
  const singleFail: RepeatedRunResult = {
    testFile: "tests/a.test.ts",
    command: "node --test tests/a.test.ts",
    cwd: ".",
    runs: [
      {
        testFile: "tests/a.test.ts",
        command: "node --test tests/a.test.ts",
        cwd: ".",
        stdout: "",
        stderr: "AssertionError: expected 1 to equal 2",
        exitCode: 1,
        timedOut: false,
        interrupted: false,
        signal: null,
        durationMs: 12,
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:00:00.012Z",
        passed: false,
        error: null,
      },
    ],
    totalRuns: 1,
    passingRuns: 0,
    failingRuns: 1,
    timedOutRuns: 0,
    interruptedRuns: 0,
    potentiallyFlaky: false,
    consistentlyPassing: false,
    consistentlyFailing: true,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:00.012Z",
    totalDurationMs: 12,
  };

  assert.equal(classifyTest(singleFail).classification, "consistently_failing");

  const mixed: RepeatedRunResult = {
    ...singleFail,
    totalRuns: 2,
    passingRuns: 1,
    failingRuns: 1,
    potentiallyFlaky: true,
    consistentlyFailing: false,
    runs: [
      { ...singleFail.runs[0], passed: true, exitCode: 0, stderr: "" },
      singleFail.runs[0],
    ],
  };

  const summary = summarizeFlaky([classifyTest(singleFail), classifyTest(mixed)]);
  assert.equal(summary.consistentlyFailing, 1);
  assert.equal(summary.potentiallyFlaky, 1);

  const fps = groupFailuresFromResults([singleFail, mixed]);
  assert.equal(fps.length, 1);
  assert.equal(fps[0].category, "AssertionError");
  assert.equal(fps[0].failureCount, 2);
});
