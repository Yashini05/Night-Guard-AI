import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generateAiRepairProposal } from "../../src/ai-repair.js";
import { EvidenceStore } from "../../src/store.js";
import type { LocalModelAdvisor } from "../../src/model-advisor.js";
import type { FailureFingerprint } from "../../src/fingerprint.js";

function makeFingerprint(): FailureFingerprint {
  return {
    fingerprint: "fp-ai-1",
    category: "AssertionError",
    representativeMessage: "expected 90 got 10",
    representativeStack: "at discount.test.ts:5",
    testFiles: ["tests/discount.test.ts"],
    failureCount: 2,
    exampleEvidence: {
      testFile: "tests/discount.test.ts",
      runIndex: 0,
      exitCode: 1,
      signal: null,
      message: "expected 90 got 10",
      stack: "at discount.test.ts:5",
      category: "AssertionError",
      fingerprint: "fp-ai-1",
      stdout: "",
      stderr: "",
      durationMs: 10,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:00.010Z",
    },
    evidence: [],
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.010Z",
  };
}

test("generateAiRepairProposal enforces repo confinement, stale-file checks, and never auto-modifies source", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-airepair-"));
  const dbPath = join(dir, ".nightguard", "ai.sqlite");
  const store = new EvidenceStore({ dbPath });

  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    const filePath = join(dir, "src", "discount.ts");
    const original = "export const calc = (p: number) => p * 0.1;\n";
    writeFileSync(filePath, original, "utf8");

    const runId = store.saveRun(dir, "ai-repo", {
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

    const fp = makeFingerprint();

    // Unsafe traversal target rejected.
    const unsafe = await generateAiRepairProposal(
      dir,
      {
        runId,
        fingerprint: fp,
        targetFile: "../escape.ts",
        hypothesis: "bad",
        testCommand: "node --test",
      },
      store,
    );
    assert.equal(unsafe.status, "unsafe_target");

    // Stale source modification during analysis discarded.
    const staleAdvisor = {
      async generateRepairDraft() {
        writeFileSync(filePath, "export const calc = (p: number) => p * 0.2;\n", "utf8");
        return {
          shouldRepair: true,
          explanation: "fix",
          targetFile: "src/discount.ts",
          originalContent: original,
          replacementContent: "export const calc = (p: number) => p - p * 0.1;\n",
          verificationCommand: 'node --test "tests/discount.test.ts"',
          confidence: "high" as const,
        };
      },
    } as unknown as LocalModelAdvisor;

    const stale = await generateAiRepairProposal(
      dir,
      {
        runId,
        fingerprint: fp,
        targetFile: "src/discount.ts",
        hypothesis: "wrong formula",
        testCommand: 'node --test "tests/discount.test.ts"',
      },
      store,
      staleAdvisor,
    );
    assert.equal(stale.status, "proposal_failed");
    assert.match(stale.explanation, /stale/i);

    // Valid proposal saved without modifying file.
    writeFileSync(filePath, original, "utf8");
    const okAdvisor = {
      async generateRepairDraft() {
        return {
          shouldRepair: true,
          explanation: "Return final discounted price",
          targetFile: "src/discount.ts",
          originalContent: original,
          replacementContent: "export const calc = (p: number) => p - p * 0.1;\n",
          verificationCommand: "ignored-model-cmd",
          confidence: "high" as const,
        };
      },
    } as unknown as LocalModelAdvisor;

    const created = await generateAiRepairProposal(
      dir,
      {
        runId,
        fingerprint: fp,
        targetFile: "src/discount.ts",
        hypothesis: "wrong formula",
        testCommand: 'node --test "tests/discount.test.ts"',
      },
      store,
      okAdvisor,
    );
    assert.equal(created.status, "proposal_created");
    assert.ok(created.proposalId !== undefined);
    // Uses trusted host verificationCommand, not model's.
    assert.equal(created.proposal?.verificationCommand, 'node --test "tests/discount.test.ts"');
    // Source remains unmodified until human approval + apply.
    assert.equal(readFileSync(filePath, "utf8"), original);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
