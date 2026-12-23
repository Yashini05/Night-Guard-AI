import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createNightGuardServer } from "../../src/server.js";
import { EvidenceStore } from "../../src/store.js";
import { NightGuardAgent } from "../../src/agent.js";

test("dashboard API serves real SQLite metrics, proposal workflow, reports, and redacts secrets", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-api-"));
  const dbPath = join(dir, ".nightguard", "evidence.sqlite");
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "nightguard-report.md"), "# Report\nDummy token=sqp_DUMMY000011112222333344445555\n", "utf8");
  const targetFile = join(dir, "src", "calc.ts");
  const original = "export const calc = () => 1;\n";
  writeFileSync(targetFile, original, "utf8");
  writeFileSync(
    join(dir, "tests", "calc.test.ts"),
    "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { calc } from '../src/calc.ts';\ntest('calc', () => assert.equal(calc(), 2));\n",
    "utf8",
  );

  // Seed real SQLite evidence.
  const seed = new EvidenceStore({ dbPath });
  const runId = seed.saveRun(dir, "api-fixture", {
    testCommand: "node --test",
    totalTests: 1,
    totalRuns: 2,
    totalPassing: 1,
    totalFailing: 1,
    totalTimedOut: 0,
    totalInterrupted: 0,
    potentiallyFlakyCount: 1,
    totalDurationMs: 25,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    testResults: [
      {
        testFile: "tests/calc.test.ts",
        command: "node --test tests/calc.test.ts",
        classification: "potentially_flaky",
        passingRuns: 1,
        failingRuns: 1,
        timedOutRuns: 0,
        interruptedRuns: 0,
        potentiallyFlaky: true,
        consistentlyPassing: false,
        consistentlyFailing: false,
        runs: [],
      },
    ],
    fingerprints: [],
  });
  const agent = new NightGuardAgent(dir, seed);
  const proposalId = agent.createRepair({
    runId,
    proposal: {
      title: "Fix calc return value",
      description: "Return 2 instead of 1",
      targetFile: "src/calc.ts",
      originalContent: original,
      replacementContent: "export const calc = () => 2;\n",
      reason: "Test expects 2",
      fingerprint: "fp-calc",
      verificationCommand: 'node --test "tests/calc.test.ts"',
    },
  });
  seed.close();

  const { server, store } = createNightGuardServer({ repoPath: dir, dbPath });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health = await (await fetch(`${baseUrl}/api/health`)).json() as { status: string; memory: { freeMiB: number } };
    assert.equal(health.status, "ok");
    assert.ok(health.memory.freeMiB >= 0);

    const overview = await (await fetch(`${baseUrl}/api/overview`)).json() as {
      metrics: { totalRuns: number; pendingProposals: number; passRate: number };
    };
    assert.equal(overview.metrics.totalRuns, 1);
    assert.equal(overview.metrics.pendingProposals, 1);
    assert.equal(overview.metrics.passRate, 50);

    const runDetail = await (await fetch(`${baseUrl}/api/runs/${runId}`)).json() as {
      testResults: Array<{ classification: string }>;
    };
    assert.equal(runDetail.testResults[0].classification, "potentially_flaky");

    // Report redacts secrets and blocks path traversal.
    const reportRes = await (await fetch(`${baseUrl}/api/reports?name=nightguard-report.md`)).json() as { content: string };
    assert.equal(reportRes.content.includes("sqp_DUMMY000011112222333344445555"), false);
    assert.match(reportRes.content, /\[REDACTED\]/);

    const traversalRes = await (await fetch(`${baseUrl}/api/reports?name=../package.json`)).json() as { content: string | null };
    assert.equal(traversalRes.content, null);

    const encodedTraversal = await (await fetch(`${baseUrl}/api/reports?name=..%2Fpackage.json`)).json() as { content: string | null; selectedName: string | null };
    assert.equal(encodedTraversal.content, null);
    assert.equal(encodedTraversal.selectedName, null);

    const backslashTraversal = await (await fetch(`${baseUrl}/api/reports?name=..%5Cpackage.json`)).json() as { content: string | null };
    assert.equal(backslashTraversal.content, null);

    writeFileSync(join(dir, "other.md"), "# Secret other file\n", "utf8");
    const nonReportMd = await (await fetch(`${baseUrl}/api/reports?name=other.md`)).json() as { content: string | null };
    assert.equal(nonReportMd.content, null);

    // Real approve -> apply -> verify lifecycle over HTTP API.
    const approveRes = await fetch(`${baseUrl}/api/proposals/${proposalId}/approve`, { method: "POST" });
    assert.equal(approveRes.status, 200);

    const applyRes = await (
      await fetch(`${baseUrl}/api/proposals/${proposalId}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verifyRepeats: 2 }),
      })
    ).json() as { proposalStatus: string };
    assert.equal(applyRes.proposalStatus, "applied_verified");
    assert.match(readFileSync(targetFile, "utf8"), /=> 2/);

    // SonarQube and overnight return honest status.
    const sq = await (await fetch(`${baseUrl}/api/sonarqube`)).json() as { status: string };
    assert.equal(sq.status === "unavailable" || sq.status === "up", true);

    const ov = await (await fetch(`${baseUrl}/api/overnight`)).json() as { autoApplyRepairs: boolean; running: boolean };
    assert.equal(ov.autoApplyRepairs, false);
    assert.equal(ov.running, false);

    // Missing endpoint returns 404.
    const missing = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
