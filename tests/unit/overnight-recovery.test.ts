import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  loadOvernightState,
  reconcileOrphanedOvernightState,
} from "../../src/overnight.js";
import { EvidenceStore } from "../../src/store.js";
import { SessionManager } from "../../src/session.js";
import { investigateFailures } from "../../src/investigator.js";
import type { FailureFingerprint } from "../../src/fingerprint.js";

test("reconcileOrphanedOvernightState marks dead-PID state, cycle, and SQLite session as interrupted truthfully", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-reconcile-"));
  const ngDir = join(dir, ".nightguard");
  mkdirSync(ngDir, { recursive: true });
  const dbPath = join(ngDir, "evidence.sqlite");
  const lockPath = join(ngDir, "overnight.lock");
  const statePath = join(ngDir, "overnight-state.json");

  const store = new EvidenceStore({ dbPath });
  try {
    const mgr = new SessionManager(store);
    const sid = mgr.startSession({
      repoPath: dir,
      repeats: 2,
      timeoutMs: 30_000,
      proposeRepairs: true,
    });
    mgr.beginStep(sid, "execute");

    // Simulate dead PID lock and running state/cycle (like PID 3028 after ^C).
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 99999998, startedAt: "2026-12-22T17:36:45.806Z", repoPath: dir }),
      "utf8",
    );
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        repoPath: dir,
        status: "running",
        startedAt: "2026-12-22T17:36:45.808Z",
        updatedAt: "2026-12-22T17:52:22.000Z",
        finishedAt: null,
        elapsedMs: 36391,
        totalCyclesCompleted: 1,
        totalCyclesFailed: 0,
        totalCyclesSkipped: 0,
        totalProposalsQueued: 0,
        autoApplyRepairs: false,
        cycles: [
          {
            cycleNumber: 1,
            status: "completed",
            startedAt: "2026-12-22T17:36:45.809Z",
            finishedAt: "2026-12-22T17:37:22.199Z",
            durationMs: 36390,
            attempts: 1,
          },
          {
            cycleNumber: 2,
            status: "running",
            startedAt: "2026-12-22T17:52:22.000Z",
            finishedAt: null,
            durationMs: 0,
            attempts: 1,
          },
        ],
      }),
      "utf8",
    );

    const res = reconcileOrphanedOvernightState(dir, store);
    assert.equal(res.reconciled, true);
    assert.equal(res.interruptedSessions, 1);
    assert.equal(existsSync(lockPath), false);

    const state = loadOvernightState(statePath)!;
    assert.equal(state.status, "interrupted");
    assert.equal(state.cycles[0].status, "completed");
    assert.equal(state.cycles[1].status, "interrupted");

    const snap = mgr.getSnapshot(sid)!;
    assert.equal(snap.status, "interrupted");
    assert.equal(snap.steps.find((s) => s.stepKey === "execute")?.status, "interrupted");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reconcileOrphanedOvernightState refuses to touch a live PID lock", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-live-lock-"));
  const ngDir = join(dir, ".nightguard");
  mkdirSync(ngDir, { recursive: true });
  const lockPath = join(ngDir, "overnight.lock");
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), repoPath: dir }),
    "utf8",
  );
  try {
    const res = reconcileOrphanedOvernightState(dir);
    assert.equal(res.reconciled, false);
    assert.match(res.reason, /still running/i);
    assert.equal(existsSync(lockPath), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("investigator resolves NodeNext .js imports to .ts application source files", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-js-ts-"));
  const dbPath = join(dir, "inv.sqlite");
  const store = new EvidenceStore({ dbPath });
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(join(dir, "src", "repair-fixture.ts"), "export const calculateDiscount = (p: number, d: number) => p * (d / 100);\n", "utf8");
    writeFileSync(
      join(dir, "tests", "repair-fixture.test.ts"),
      "import test from 'node:test';\nimport { calculateDiscount } from '../src/repair-fixture.js';\ntest('x', () => { calculateDiscount(100, 10); });\n",
      "utf8",
    );

    const runId = store.saveRun(dir, "fixture", {
      testCommand: "node --import tsx --test",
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

    const fp: FailureFingerprint = {
      fingerprint: "fp-nodenext",
      category: "AssertionError",
      representativeMessage: "expected 90 got 10",
      representativeStack: "",
      testFiles: ["tests/repair-fixture.test.ts"],
      failureCount: 1,
      exampleEvidence: {
        testFile: "tests/repair-fixture.test.ts",
        runIndex: 0,
        exitCode: 1,
        signal: null,
        message: "expected 90 got 10",
        stack: "",
        category: "AssertionError",
        fingerprint: "fp-nodenext",
        stdout: "",
        stderr: "",
        durationMs: 1,
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:00:01.000Z",
      },
      evidence: [],
      firstSeenAt: "2026-01-01T00:00:00.000Z",
      lastSeenAt: "2026-01-01T00:00:01.000Z",
    };

    const result = investigateFailures(dir, runId, [fp], store);
    const files = result.findings[0].sourceContext.map((c) => c.file);
    assert.ok(files.includes("src/repair-fixture.ts"), `Expected src/repair-fixture.ts, got ${files.join(", ")}`);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
