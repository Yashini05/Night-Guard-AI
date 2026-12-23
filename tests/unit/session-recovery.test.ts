import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EvidenceStore } from "../../src/store.js";
import { SessionManager, PIPELINE_STEPS } from "../../src/session.js";

test("persistent session recovery checkpoints steps and resumes after interruption", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-session-"));
  const dbPath = join(dir, "sessions.sqlite");
  try {
    const store1 = new EvidenceStore({ dbPath });
    const mgr1 = new SessionManager(store1);

    const sessionId = mgr1.startSession({
      repoPath: dir,
      repeats: 3,
      timeoutMs: 30_000,
      proposeRepairs: false,
      sonarQube: false,
    });

    mgr1.beginStep(sessionId, "scan");
    mgr1.completeStep(sessionId, "scan", { exists: true, language: "TypeScript" });
    mgr1.beginStep(sessionId, "discover");
    mgr1.completeStep(sessionId, "discover", { totalDiscovered: 2 });
    // Simulate process dying mid-step.
    mgr1.beginStep(sessionId, "execute");
    assert.throws(() => mgr1.completeSession(sessionId));
    store1.close();

    // Reopen database as a new process.
    const store2 = new EvidenceStore({ dbPath });
    const mgr2 = new SessionManager(store2);
    const incomplete = mgr2.listIncompleteSessions(dir);
    assert.equal(incomplete.length, 1);
    assert.equal(incomplete[0].id, sessionId);

    const resumed = mgr2.prepareResume(sessionId);
    assert.equal(resumed.nextStep, "execute");
    assert.deepEqual(resumed.completedSteps, ["scan", "discover"]);
    assert.deepEqual(mgr2.getStepOutput(resumed, "discover"), { totalDiscovered: 2 });
    assert.equal(
      resumed.steps.find((s) => s.stepKey === "execute")?.status,
      "interrupted",
    );

    // Finish remaining steps.
    for (const step of PIPELINE_STEPS) {
      if (!mgr2.isStepCompleted(resumed, step)) {
        mgr2.completeStep(sessionId, step, { ok: true });
      }
    }
    mgr2.completeSession(sessionId);

    const finished = mgr2.getSnapshot(sessionId)!;
    assert.equal(finished.status, "completed");
    assert.equal(finished.nextStep, null);
    assert.equal(mgr2.listIncompleteSessions(dir).length, 0);
    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
