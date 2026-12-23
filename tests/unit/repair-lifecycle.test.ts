import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EvidenceStore } from "../../src/store.js";
import { NightGuardAgent } from "../../src/agent.js";
import { buildTargetedVerificationCommand } from "../../src/repair.js";
import { scanRepository } from "../../src/scanner.js";
import { discoverTestsFromMetadata } from "../../src/discovery.js";
import { executeTestFiles } from "../../src/executor.js";
import { groupFailuresFromResults } from "../../src/fingerprint.js";
import { saveExecutionToStore } from "../../src/store.js";

function setupBuggyRepo() {
  const dir = mkdtempSync(join(tmpdir(), "ng-repair-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "buggy-fixture", type: "module" }),
    "utf8",
  );
  writeFileSync(
    join(dir, "src", "discount.ts"),
    "export function calculateDiscount(price: number, pct: number): number {\n  return price * (pct / 100);\n}\n",
    "utf8",
  );
  writeFileSync(
    join(dir, "tests", "discount.test.ts"),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { calculateDiscount } from '../src/discount.ts';",
      "test('returns final price', () => {",
      "  assert.equal(calculateDiscount(100, 10), 90);",
      "});",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(dir, "tests", "unrelated.test.ts"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('always ok', () => assert.equal(1, 1));\n",
    "utf8",
  );
  return dir;
}

test("targeted verification command selects only valid failing test files", () => {
  const dir = setupBuggyRepo();
  try {
    const cmd = buildTargetedVerificationCommand(
      dir,
      ["tests/discount.test.ts", "../outside.test.ts", "src/discount.ts"],
      "node --test",
    );
    assert.equal(cmd, 'node --test "tests/discount.test.ts"');

    const npmCmd = buildTargetedVerificationCommand(
      dir,
      ["tests/discount.test.ts"],
      "npm test",
    );
    assert.equal(npmCmd, 'npm test -- "tests/discount.test.ts"');

    const none = buildTargetedVerificationCommand(dir, ["../outside.test.ts"], "node --test");
    assert.equal(none, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("repair proposal approve, targeted verify, and rollback lifecycle persists across restarts", async () => {
  const dir = setupBuggyRepo();
  const dbPath = join(dir, ".nightguard", "test.sqlite");
  let store1: EvidenceStore | null = null;
  let store2: EvidenceStore | null = null;
  try {
    store1 = new EvidenceStore({ dbPath });
    const meta = scanRepository(dir);
    const disc = discoverTestsFromMetadata(dir, meta);
    const exec = await executeTestFiles(
      disc.testFiles.map((f) => ({ path: f.path, framework: f.framework })),
      { cwd: dir, repeats: 1, timeoutMs: 20_000, frameworkCommand: "node --test" },
    );
    const fps = groupFailuresFromResults(exec.results);
    assert.equal(fps.length, 1);

    const runId = saveExecutionToStore(store1, dir, "buggy", disc, exec, fps);
    const agent1 = new NightGuardAgent(dir, store1, { repair: { repeats: 2, timeoutMs: 20_000 } });
    const targetPath = join(dir, "src", "discount.ts");
    const original = readFileSync(targetPath, "utf8");
    const targetedCmd = buildTargetedVerificationCommand(dir, fps[0].testFiles, "node --test")!;

    // Bad patch must roll back cleanly.
    const badId = agent1.createRepair({
      runId,
      proposal: {
        title: "Bad fix",
        description: "Still wrong",
        targetFile: "src/discount.ts",
        originalContent: original,
        replacementContent: "export function calculateDiscount(price: number, pct: number): number {\n  return price + pct;\n}\n",
        reason: "Testing rollback",
        fingerprint: fps[0].fingerprint,
        verificationCommand: targetedCmd,
      },
    });
    agent1.approveRepair(badId);
    const badOutcome = await agent1.applyRepair(badId, runId);
    assert.equal(badOutcome.status, "verification_failed_rolled_back");
    assert.equal(badOutcome.rolledBack, true);
    assert.equal(readFileSync(targetPath, "utf8"), original);
    assert.equal(store1.getRepairProposal(badId)?.status, "rolled_back");

    // Good patch created, store closed, reopened, approved, applied & verified.
    const goodId = agent1.createRepair({
      runId,
      proposal: {
        title: "Correct discount formula",
        description: "Subtract discount amount from price",
        targetFile: "src/discount.ts",
        originalContent: original,
        replacementContent: "export function calculateDiscount(price: number, pct: number): number {\n  return price - price * (pct / 100);\n}\n",
        reason: "Fixture test expects final price",
        fingerprint: fps[0].fingerprint,
        verificationCommand: targetedCmd,
      },
    });
    store1.close();
    store1 = null;

    store2 = new EvidenceStore({ dbPath });
    const agent2 = new NightGuardAgent(dir, store2, { repair: { repeats: 2, timeoutMs: 20_000 } });
    assert.ok(agent2.getPendingSessionProposals().includes(goodId));

    const inspected = agent2.inspectProposal(goodId);
    assert.equal(inspected?.status, "pending_review");

    agent2.approveRepair(goodId);
    const goodOutcome = await agent2.applyRepair(goodId, runId);
    assert.equal(goodOutcome.status, "applied_and_verified");
    assert.equal(goodOutcome.rolledBack, false);
    assert.equal(goodOutcome.verificationRuns.length, 2);
    assert.equal(store2.getRepairProposal(goodId)?.status, "applied_verified");
    assert.match(readFileSync(targetPath, "utf8"), /price - price \* \(pct \/ 100\)/);
  } finally {
    store1?.close();
    store2?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejectRepair blocks subsequent applyRepair", () => {
  const dir = setupBuggyRepo();
  const dbPath = join(dir, ".nightguard", "reject.sqlite");
  try {
    const store = new EvidenceStore({ dbPath });
    const runId = store.saveRun(dir, "buggy", {
      testCommand: "node --test",
      totalTests: 1,
      totalRuns: 1,
      totalPassing: 0,
      totalFailing: 1,
      totalTimedOut: 0,
      totalInterrupted: 0,
      potentiallyFlakyCount: 0,
      totalDurationMs: 5,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      testResults: [],
      fingerprints: [],
    });
    const agent = new NightGuardAgent(dir, store);
    const original = readFileSync(join(dir, "src", "discount.ts"), "utf8");
    const id = agent.createRepair({
      runId,
      proposal: {
        title: "Reject me",
        description: "Test reject",
        targetFile: "src/discount.ts",
        originalContent: original,
        replacementContent: "export function calculateDiscount() { return 0; }\n",
        reason: "test",
        fingerprint: "abc123",
        verificationCommand: 'node --test "tests/discount.test.ts"',
      },
    });
    agent.rejectRepair(id);
    assert.equal(store.getRepairProposal(id)?.status, "rejected");
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
