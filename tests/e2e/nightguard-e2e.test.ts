import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { EvidenceStore } from "../../src/store.js";
import { NightGuardAgent } from "../../src/agent.js";
import { buildTargetedVerificationCommand } from "../../src/repair.js";

test("end-to-end NightGuard CLI scan, persist, investigate, report, session, and repair flow", async () => {
  const repoDir = mkdtempSync(join(tmpdir(), "ng-e2e-"));
  const dbPath = join(repoDir, ".nightguard", "evidence.sqlite");
  const reportPath = join(repoDir, "report.md");

  let store: EvidenceStore | null = null;
  try {
    mkdirSync(join(repoDir, "src"), { recursive: true });
    mkdirSync(join(repoDir, "tests"), { recursive: true });
    writeFileSync(join(repoDir, "package.json"), JSON.stringify({ name: "e2e-app", type: "module" }), "utf8");
    writeFileSync(
      join(repoDir, "src", "discount.ts"),
      "export function calculateDiscount(price: number, pct: number): number {\n  return price * (pct / 100);\n}\n",
      "utf8",
    );
    writeFileSync(
      join(repoDir, "tests", "discount.test.ts"),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { calculateDiscount } from '../src/discount.ts';",
        "test('final discounted price', () => {",
        "  assert.equal(calculateDiscount(100, 10), 90);",
        "});",
        "",
      ].join("\n"),
      "utf8",
    );

    const cliRun = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        join(process.cwd(), "src", "cli.ts"),
        repoDir,
        "--repeats",
        "2",
        "--db-path",
        dbPath,
        "--report-out",
        reportPath,
        "--sonarqube",
        "--sonarqube-url",
        "http://127.0.0.1:1",
      ],
      { encoding: "utf8", timeout: 60_000 },
    );

    assert.equal(cliRun.status, 0, `CLI stderr: ${cliRun.stderr}\nstdout: ${cliRun.stdout}`);
    assert.equal(existsSync(reportPath), true);
    const report = readFileSync(reportPath, "utf8");
    assert.match(report, /NightGuard AI Reliability Report/);
    assert.match(report, /SonarQube Code Quality/);
    assert.match(report, /unavailable/);
    assert.match(report, /Workflow session id:/);

    store = new EvidenceStore({ dbPath });
    const runs = store.listRuns();
    assert.equal(runs.length, 1);
    const runId = runs[0].id;
    const fps = store.listFingerprints();
    assert.equal(fps.length, 1);

    // Session should be persisted and completed.
    const sessions = store.listWorkflowSessions(repoDir);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].status, "completed");

    // Verify investigator recorded repo-relative source file (not cwd-relative!).
    const agent = new NightGuardAgent(repoDir, store, { repair: { repeats: 2, timeoutMs: 20_000 } });
    const targetFile = join(repoDir, "src", "discount.ts");
    const original = readFileSync(targetFile, "utf8");
    const targetedCmd = buildTargetedVerificationCommand(repoDir, ["tests/discount.test.ts"], "node --test")!;

    const proposalId = agent.createRepair({
      runId,
      proposal: {
        title: "Fix calculateDiscount return value",
        description: "Return discounted price instead of discount amount",
        targetFile: "src/discount.ts",
        originalContent: original,
        replacementContent:
          "export function calculateDiscount(price: number, pct: number): number {\n  return price - price * (pct / 100);\n}\n",
        reason: "Unit test expects 90 for price=100, pct=10",
        fingerprint: fps[0].fingerprint,
        verificationCommand: targetedCmd,
      },
    });
    store.close();
    store = null;

    // Approve & apply through the real CLI in a fresh process.
    const approveRun = spawnSync(
      process.execPath,
      ["--import", "tsx", join(process.cwd(), "src", "cli.ts"), repoDir, "--db-path", dbPath, "--approve", String(proposalId)],
      { encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(approveRun.status, 0, approveRun.stderr);

    const applyRun = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        join(process.cwd(), "src", "cli.ts"),
        repoDir,
        "--db-path",
        dbPath,
        "--apply",
        String(proposalId),
        "--run-id",
        String(runId),
        "--verify-repeats",
        "2",
      ],
      { encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(applyRun.status, 0, applyRun.stderr);
    assert.match(applyRun.stdout, /applied_and_verified/);
    assert.match(readFileSync(targetFile, "utf8"), /price - price \* \(pct \/ 100\)/);
  } finally {
    store?.close();
    rmSync(repoDir, { recursive: true, force: true });
  }
});
