import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  acquireLock,
  retryWithBackoff,
  runOvernightLoop,
} from "../../src/overnight.js";

test("retryWithBackoff retries transient errors with exponential backoff and stops on non-transient", async () => {
  const delays: number[] = [];
  let calls = 0;

  const { result, attempts } = await retryWithBackoff(
    async () => {
      calls++;
      if (calls < 3) throw new Error("fetch failed: ECONNREFUSED");
      return "recovered";
    },
    {
      maxRetries: 3,
      baseDelayMs: 10,
      maxDelayMs: 100,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
    },
  );

  assert.equal(result, "recovered");
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [10, 20]);

  await assert.rejects(
    () =>
      retryWithBackoff(async () => {
        throw new Error("Syntax error in configuration");
      }, { maxRetries: 3, baseDelayMs: 10 }),
    /Syntax error/,
  );
});

test("acquireLock blocks overlapping live PID and recovers stale dead-PID lock", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-lock-"));
  const lockPath = join(dir, "overnight.lock");
  try {
    const release = acquireLock(lockPath, dir);
    assert.throws(() => acquireLock(lockPath, dir), /Overlapping unattended run refused/);
    release();
    assert.equal(existsSync(lockPath), false);

    // Simulate stale lock from a dead PID.
    writeFileSync(lockPath, JSON.stringify({ pid: 99999999, startedAt: "2026-01-01T00:00:00Z", repoPath: dir }));
    const release2 = acquireLock(lockPath, dir);
    release2();
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runOvernightLoop schedules cycles, enforces resource limits, supports abort/restart, and forbids auto-apply", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-overnight-"));
  const statePath = join(dir, ".nightguard", "overnight-state.json");
  const lockPath = join(dir, ".nightguard", "overnight.lock");
  try {
    await assert.rejects(
      () =>
        runOvernightLoop({
          repoPath: dir,
          autoApplyRepairs: true as unknown as false,
          onCycle: async () => ({}),
        }),
      /auto-apply/i,
    );

    // First session runs 2 cycles, then aborts cleanly on cycle 3.
    const abortCtrl = new AbortController();
    let seen = 0;
    const state1 = await runOvernightLoop({
      repoPath: dir,
      intervalMs: 1,
      durationMs: 60_000,
      maxCycles: 5,
      statePath,
      lockPath,
      signal: abortCtrl.signal,
      sleepFn: async () => undefined,
      memoryReader: () => ({ rssBytes: 100, freeMemBytes: 1_000_000_000 }),
      onCycle: async ({ cycleNumber }) => {
        seen++;
        if (cycleNumber === 2) abortCtrl.abort();
        return { runId: cycleNumber, sessionId: cycleNumber, failures: 1, proposalsQueued: 1 };
      },
      onLog: () => undefined,
    });
    assert.equal(state1.status, "interrupted");
    assert.equal(seen, 2);
    assert.equal(state1.totalCyclesCompleted, 2);
    assert.equal(state1.autoApplyRepairs, false);
    assert.equal(existsSync(lockPath), false);

    // Second session restarts from persisted state and verifies resource safeguard skips high-RSS cycle.
    const state2 = await runOvernightLoop({
      repoPath: dir,
      intervalMs: 1,
      durationMs: 60_000,
      maxCycles: 2,
      statePath,
      lockPath,
      maxRssBytes: 500,
      sleepFn: async () => undefined,
      memoryReader: () => ({ rssBytes: 1000, freeMemBytes: 1_000_000_000 }),
      onCycle: async () => {
        throw new Error("Should not run when RSS exceeds limit");
      },
      onLog: () => undefined,
    });
    assert.equal(state2.status, "completed");
    assert.equal(state2.totalCyclesCompleted, 2);
    assert.equal(state2.totalCyclesSkipped, 2);
    assert.equal(state2.cycles.length, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
