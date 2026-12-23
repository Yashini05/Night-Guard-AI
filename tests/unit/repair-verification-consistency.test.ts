import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EvidenceStore } from "../../src/store.js";
import { NightGuardAgent } from "../../src/agent.js";
import {
  executeRepair,
  type TirionRepairSuggestion,
} from "../../src/tirion-integration.js";
import { applyApprovedRepair, createRepairProposal } from "../../src/repair.js";

function makeFixtureRepo(testBody: string) {
  const dir = mkdtempSync(join(tmpdir(), "ng-verify-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "verify-fixture", type: "module" }), "utf8");
  const targetPath = join(dir, "src", "calc.ts");
  const original = "export const value = () => 1;\n";
  writeFileSync(targetPath, original, "utf8");
  writeFileSync(join(dir, "tests", "calc.test.ts"), testBody, "utf8");
  return { dir, targetPath, original };
}

function createRun(store: EvidenceStore, dir: string): number {
  return store.saveRun(dir, "verify-fixture", {
    testCommand: "node --test",
    totalTests: 1,
    totalRuns: 1,
    totalPassing: 0,
    totalFailing: 1,
    totalTimedOut: 0,
    totalInterrupted: 0,
    potentiallyFlakyCount: 0,
    totalDurationMs: 1,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    testResults: [],
    fingerprints: [],
  });
}

test("applyApprovedRepair and Tirion executeRepair both honor repeats, timeoutMs, and AbortSignal rollback", async () => {
  const slowTest = [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "test('slow verification', async () => {",
    "  await new Promise((r) => setTimeout(r, 5000));",
    "  assert.equal(1, 1);",
    "});",
    "",
  ].join("\n");

  const { dir, targetPath, original } = makeFixtureRepo(slowTest);
  const dbPath = join(dir, ".nightguard", "verify.sqlite");
  const store = new EvidenceStore({ dbPath });

  try {
    const runId = createRun(store, dir);
    const replacement = "export const value = () => 2;\n";

    // 1. Standard repair: timeout triggers rollback and records rolled_back status.
    const stdId = createRepairProposal(
      dir,
      runId,
      {
        title: "Timeout test",
        description: "Trigger timeout rollback",
        targetFile: "src/calc.ts",
        originalContent: original,
        replacementContent: replacement,
        reason: "Verify timeout handling",
        fingerprint: "fp-timeout",
        verificationCommand: 'node --test "tests/calc.test.ts"',
      },
      store,
    );
    store.reviewRepairProposal(stdId, true);
    const stdOutcome = await applyApprovedRepair(
      dir,
      runId,
      stdId,
      {
        title: "Timeout test",
        description: "Trigger timeout rollback",
        targetFile: "src/calc.ts",
        originalContent: original,
        replacementContent: replacement,
        reason: "Verify timeout handling",
        fingerprint: "fp-timeout",
        verificationCommand: 'node --test "tests/calc.test.ts"',
      },
      store,
      { repeats: 2, timeoutMs: 400 },
    );
    assert.equal(stdOutcome.status, "verification_failed_rolled_back");
    assert.equal(stdOutcome.rolledBack, true);
    assert.equal(stdOutcome.verification?.timedOut, true);
    assert.equal(readFileSync(targetPath, "utf8"), original);
    assert.equal(store.getRepairProposal(stdId)?.status, "rolled_back");

    // 2. Standard repair: pre-aborted signal triggers rollback safely.
    const abortId = createRepairProposal(
      dir,
      runId,
      {
        title: "Abort test",
        description: "Trigger abort rollback",
        targetFile: "src/calc.ts",
        originalContent: original,
        replacementContent: replacement,
        reason: "Verify signal handling",
        fingerprint: "fp-abort",
        verificationCommand: 'node --test "tests/calc.test.ts"',
      },
      store,
    );
    store.reviewRepairProposal(abortId, true);
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const abortOutcome = await applyApprovedRepair(
      dir,
      runId,
      abortId,
      {
        title: "Abort test",
        description: "Trigger abort rollback",
        targetFile: "src/calc.ts",
        originalContent: original,
        replacementContent: replacement,
        reason: "Verify signal handling",
        fingerprint: "fp-abort",
        verificationCommand: 'node --test "tests/calc.test.ts"',
      },
      store,
      { repeats: 2, timeoutMs: 10_000, signal: abortCtrl.signal },
    );
    assert.equal(abortOutcome.status, "verification_failed_rolled_back");
    assert.equal(abortOutcome.rolledBack, true);
    assert.equal(abortOutcome.verification?.interrupted, true);
    assert.equal(readFileSync(targetPath, "utf8"), original);

    // 3. Tirion executeRepair: timeout rolls back and updates SQLite status.
    const suggestion: TirionRepairSuggestion = {
      fingerprint: "fp-tirion-timeout",
      category: "AssertionError",
      representativeMessage: "mismatch",
      fixDescription: "Update value",
      targetFiles: [targetPath],
      patch: JSON.stringify({ file: targetPath, expected: original, replacement }),
      verificationCommand: 'node --test "tests/calc.test.ts"',
      confidence: 0.7,
    };
    const tirionId = store.saveRepairProposal(runId, suggestion.fingerprint, suggestion);
    store.reviewRepairProposal(tirionId, true);
    const agent = new NightGuardAgent(dir, store, {
      repair: { repeats: 2, timeoutMs: 400 },
    });
    const tirionOutcome = await agent.applyTirionRepair(tirionId, runId);
    assert.equal(tirionOutcome.succeeded, false);
    assert.equal(tirionOutcome.rolledBack, true);
    assert.match(tirionOutcome.newError ?? "", /timed out/i);
    assert.equal(readFileSync(targetPath, "utf8"), original);
    assert.equal(store.getRepairProposal(tirionId)?.status, "rolled_back");

    // 4. Tirion executeRepair: pre-aborted signal refuses to apply.
    const tirionAbortCtrl = new AbortController();
    tirionAbortCtrl.abort();
    const aborted = await executeRepair(suggestion, {
      cwd: dir,
      repeats: 2,
      timeoutMs: 5_000,
      signal: tirionAbortCtrl.signal,
      reviewed: true,
    });
    assert.equal(aborted.succeeded, false);
    assert.equal(aborted.applied, false);
    assert.match(aborted.newError ?? "", /interruption signal/i);
    assert.equal(readFileSync(targetPath, "utf8"), original);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("applyApprovedRepair rejects shell metacharacters in verificationCommand and rolls back", async () => {
  const { dir, targetPath, original } = makeFixtureRepo(
    "import test from 'node:test'; test('ok', () => {});\n",
  );
  const dbPath = join(dir, ".nightguard", "shell.sqlite");
  const store = new EvidenceStore({ dbPath });
  try {
    const runId = createRun(store, dir);
    const prop = {
      title: "Shell injection guard",
      description: "Must block shell operators",
      targetFile: "src/calc.ts",
      originalContent: original,
      replacementContent: "export const value = () => 99;\n",
      reason: "Security test",
      fingerprint: "fp-shell",
      verificationCommand: 'node --test "tests/calc.test.ts" && echo injected',
    };
    const id = createRepairProposal(dir, runId, prop, store);
    store.reviewRepairProposal(id, true);
    const outcome = await applyApprovedRepair(dir, runId, id, prop, store, { repeats: 1 });
    assert.equal(outcome.status, "verification_failed_rolled_back");
    assert.equal(outcome.rolledBack, true);
    assert.match(outcome.verification?.stderr ?? "", /metacharacters/i);
    assert.equal(readFileSync(targetPath, "utf8"), original);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
