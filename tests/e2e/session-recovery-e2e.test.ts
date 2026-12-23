import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EvidenceStore } from "../../src/store.js";
import { SessionManager } from "../../src/session.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("E2E: interrupting process 1 mid-execute and resuming in process 2 skips completed steps", async () => {
  const repoDir = mkdtempSync(join(tmpdir(), "ng-recover-e2e-"));
  const dbPath = join(repoDir, ".nightguard", "evidence.sqlite");
  const reportPath = join(repoDir, "recovered-report.md");
  let proc1: ReturnType<typeof spawn> | null = null;

  try {
    mkdirSync(join(repoDir, "tests"), { recursive: true });
    writeFileSync(
      join(repoDir, "package.json"),
      JSON.stringify({ name: "recover-fixture", type: "module" }),
      "utf8",
    );
    writeFileSync(
      join(repoDir, "tests", "slow.test.ts"),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "test('slow test for interruption proof', async () => {",
        "  await new Promise((r) => setTimeout(r, 8000));",
        "  assert.equal(1, 1);",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    const cliPath = join(process.cwd(), "src", "cli.ts");
    proc1 = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        cliPath,
        repoDir,
        "--repeats",
        "1",
        "--timeout-ms",
        "30000",
        "--db-path",
        dbPath,
        "--report-out",
        reportPath,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    let proc1Exited = false;
    proc1.once("exit", () => {
      proc1Exited = true;
    });

    // Wait until process 1 has completed `scan` and `discover` and is inside `execute`.
    // Poll read-only so we never contend with process 1's SQLite WAL writer.
    let sessionId: number | null = null;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !proc1Exited) {
      if (existsSync(dbPath)) {
        let probe: DatabaseSync | null = null;
        try {
          probe = new DatabaseSync(dbPath, { readOnly: true });
          const sessions = probe
            .prepare("SELECT id FROM workflow_sessions ORDER BY id DESC LIMIT 1")
            .all() as Array<{ id: number }>;
          if (sessions.length > 0) {
            const candidateId = Number(sessions[0].id);
            const steps = probe
              .prepare("SELECT step_key, status FROM session_steps WHERE session_id = ?")
              .all(candidateId) as Array<{ step_key: string; status: string }>;
            const statusOf = (key: string) =>
              steps.find((s) => s.step_key === key)?.status;
            if (
              statusOf("scan") === "completed" &&
              statusOf("discover") === "completed" &&
              statusOf("execute") === "running"
            ) {
              sessionId = candidateId;
              break;
            }
          }
        } catch {
          // Schema may still be initializing in process 1; retry briefly.
        } finally {
          try {
            probe?.close();
          } catch {
            // Ignore close errors during concurrent init.
          }
        }
      }
      await sleep(100);
    }

    assert.ok(sessionId !== null, "Expected process 1 to reach running `execute` step");

    // Interrupt OS process 1 while `execute` is running.
    proc1.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (proc1Exited) {
        resolve();
        return;
      }
      proc1!.once("exit", () => resolve());
    });
    // Give Windows a brief moment to release the SQLite file handles after exit.
    await sleep(250);

    // Swap slow test to a fast test AFTER interruption so process 2 completes quickly
    // while proving scan & discover outputs were genuinely reused from SQLite.
    writeFileSync(
      join(repoDir, "tests", "slow.test.ts"),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "test('resumed execution completes', () => {",
        "  assert.equal(2, 2);",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    const beforeResume = new EvidenceStore({ dbPath });
    try {
      const snap = new SessionManager(beforeResume).getSnapshot(sessionId)!;
      assert.notEqual(snap.status, "completed");
      assert.equal(snap.nextStep, "execute");
    } finally {
      beforeResume.close();
    }

    // Launch a brand-new OS process to resume the exact interrupted session.
    const proc2 = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        cliPath,
        "--resume",
        String(sessionId),
        "--db-path",
        dbPath,
        "--report-out",
        reportPath,
      ],
      { encoding: "utf8", timeout: 45_000 },
    );

    assert.equal(proc2.status, 0, `Resume stderr: ${proc2.stderr}\nstdout: ${proc2.stdout}`);
    assert.match(proc2.stdout, /Resuming session #\d+ from step "execute"/);
    assert.match(proc2.stdout, /\[1\/7\] Scanning repository\.\.\. \(reused from session\)/);
    assert.match(proc2.stdout, /\[2\/7\] Discovering tests\.\.\. \(reused from session\)/);
    assert.equal(existsSync(reportPath), true);

    const afterResume = new EvidenceStore({ dbPath });
    try {
      const snap = new SessionManager(afterResume).getSnapshot(sessionId)!;
      assert.equal(snap.status, "completed");
      assert.equal(snap.nextStep, null);
      assert.equal(afterResume.listRuns(repoDir).length, 1);
      assert.match(readFileSync(reportPath, "utf8"), new RegExp(`Workflow session id:\\*\\* ${sessionId}`));
    } finally {
      afterResume.close();
    }
  } finally {
    if (proc1 && proc1.exitCode === null && proc1.signalCode === null) {
      try {
        proc1.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }
    try {
      rmSync(repoDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      // Ignore transient Windows handle release delays on temp dir cleanup.
    }
  }
});

test("E2E: resuming after `execute` completes does not re-execute the test file", () => {
  const repoDir = mkdtempSync(join(tmpdir(), "ng-skip-exec-e2e-"));
  const dbPath = join(repoDir, ".nightguard", "evidence.sqlite");
  const reportPath = join(repoDir, "report.md");
  const markerFile = join(repoDir, "exec-count.log");

  try {
    mkdirSync(join(repoDir, "tests"), { recursive: true });
    writeFileSync(
      join(repoDir, "package.json"),
      JSON.stringify({ name: "skip-exec-fixture", type: "module" }),
      "utf8",
    );
    writeFileSync(
      join(repoDir, "tests", "marker.test.ts"),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { appendFileSync } from 'node:fs';",
        `test('records execution count', () => { appendFileSync(${JSON.stringify(markerFile)}, 'ran\\n'); assert.equal(1, 1); });`,
        "",
      ].join("\n"),
      "utf8",
    );

    const cliPath = join(process.cwd(), "src", "cli.ts");

    // Process 1 runs the full pipeline once and records exactly 1 execution in markerFile.
    const proc1 = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        cliPath,
        repoDir,
        "--repeats",
        "1",
        "--db-path",
        dbPath,
        "--report-out",
        reportPath,
      ],
      { encoding: "utf8", timeout: 45_000 },
    );
    assert.equal(proc1.status, 0, proc1.stderr);
    const runsAfterProc1 = readFileSync(markerFile, "utf8").trim().split(/\r?\n/).length;
    assert.equal(runsAfterProc1, 1);

    // Simulate interruption right before the `report` step (scan..propose_repairs already done).
    const store = new EvidenceStore({ dbPath });
    let sessionId: number;
    try {
      const sessions = store.listWorkflowSessions(repoDir);
      assert.equal(sessions.length, 1);
      sessionId = sessions[0].id;
      const mgr = new SessionManager(store);
      mgr.interruptStep(sessionId, "report", "Simulated crash before report write");
    } finally {
      store.close();
    }

    // Remove report to confirm process 2 regenerates it purely from checkpointed state.
    rmSync(reportPath, { force: true });

    const proc2 = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        cliPath,
        "--resume",
        String(sessionId),
        "--db-path",
        dbPath,
        "--report-out",
        reportPath,
      ],
      { encoding: "utf8", timeout: 45_000 },
    );

    assert.equal(proc2.status, 0, `Resume stderr: ${proc2.stderr}\nstdout: ${proc2.stdout}`);
    assert.match(proc2.stdout, /\[3\/7\] Executing repeated tests\.\.\. \(reused from session\)/);
    assert.match(proc2.stdout, /\[4\/7\] Classifying failures\.\.\. \(reused from session\)/);
    assert.match(proc2.stdout, /\[5\/7\] Persisting run evidence\.\.\. \(reused from session\)/);
    assert.equal(existsSync(reportPath), true);

    // Crucial proof: marker.test.ts was NOT executed a second time!
    const runsAfterProc2 = readFileSync(markerFile, "utf8").trim().split(/\r?\n/).length;
    assert.equal(runsAfterProc2, 1);

    const verifyStore = new EvidenceStore({ dbPath });
    try {
      assert.equal(new SessionManager(verifyStore).getSnapshot(sessionId)?.status, "completed");
      assert.equal(verifyStore.listRuns(repoDir).length, 1);
    } finally {
      verifyStore.close();
    }
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});
