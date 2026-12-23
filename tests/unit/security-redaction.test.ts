import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { redactSecrets, redactValue, stripSecretEnv } from "../../src/redact.js";
import { EvidenceStore } from "../../src/store.js";
import { SessionManager } from "../../src/session.js";
import { runTest } from "../../src/executor.js";
import { generateReport } from "../../src/report.js";
import { applyApprovedRepair, createRepairProposal } from "../../src/repair.js";
import { checkSonarScannerAvailable } from "../../src/sonarqube.js";

const DUMMY_OPENAI = "sk-proj-DUMMY000011112222333344445555";
const DUMMY_GEMINI = "AIzaSyDUMMY000011112222333344445555";
const DUMMY_GITHUB = "ghp_DUMMY0000111122223333444455556666";
const DUMMY_SONAR = "sqp_DUMMY000011112222333344445555";
const DUMMY_BEARER = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkdW1teSJ9.DUMMY_SIGNATURE_1234";
const DUMMY_DB_PASS = "DummyDbPass98765!";
const DUMMY_ENV_SECRET = "SUPER_DUMMY_ENV_VALUE_XYZ123";
const DUMMY_PRIV_KEY =
  "-----BEGIN RSA PRIVATE KEY-----\nDUMMY_KEY_MATERIAL_LINE\n-----END RSA PRIVATE KEY-----";

test("redactSecrets scrubs API keys, bearer tokens, passwords, private keys, connection strings, and env secrets", () => {
  process.env.NIGHTGUARD_DUMMY_API_KEY = DUMMY_ENV_SECRET;
  try {
    const sample = [
      `openai=${DUMMY_OPENAI}`,
      `gemini=${DUMMY_GEMINI}`,
      `github=${DUMMY_GITHUB}`,
      `sonar=${DUMMY_SONAR}`,
      `Authorization: Bearer ${DUMMY_BEARER}`,
      `postgres://appuser:${DUMMY_DB_PASS}@db.local:5432/prod`,
      `{"apiKey": "dummy-json-secret-value", "password": "dummy-json-password"}`,
      `DB_PASSWORD=DummyInlinePassword123`,
      `envLeak=${DUMMY_ENV_SECRET}`,
      DUMMY_PRIV_KEY,
    ].join("\n");

    const redacted = redactSecrets(sample);

    for (const secret of [
      DUMMY_OPENAI,
      DUMMY_GEMINI,
      DUMMY_GITHUB,
      DUMMY_SONAR,
      DUMMY_BEARER,
      DUMMY_DB_PASS,
      DUMMY_ENV_SECRET,
      "dummy-json-secret-value",
      "dummy-json-password",
      "DummyInlinePassword123",
      "DUMMY_KEY_MATERIAL_LINE",
    ]) {
      assert.equal(redacted.includes(secret), false, `Expected secret to be redacted: ${secret}`);
    }
    assert.match(redacted, /\[REDACTED\]/);
  } finally {
    delete process.env.NIGHTGUARD_DUMMY_API_KEY;
  }
});

test("stripSecretEnv removes credential vars while keeping safe runtime vars", () => {
  const sanitized = stripSecretEnv({
    PATH: "/usr/bin",
    NODE_ENV: "test",
    OPENAI_API_KEY: DUMMY_OPENAI,
    SONAR_TOKEN: DUMMY_SONAR,
    DATABASE_URL: `postgres://u:${DUMMY_DB_PASS}@localhost/db`,
    NODE_TEST_CONTEXT: "child-v8",
  });
  assert.equal(sanitized.PATH, "/usr/bin");
  assert.equal(sanitized.NODE_ENV, "test");
  assert.equal(sanitized.OPENAI_API_KEY, undefined);
  assert.equal(sanitized.SONAR_TOKEN, undefined);
  assert.equal(sanitized.DATABASE_URL, undefined);
  assert.equal(sanitized.NODE_TEST_CONTEXT, undefined);
});

test("executor strips secret env vars and redacts stdout/stderr", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-sec-exec-"));
  process.env.NIGHTGUARD_TEST_API_KEY = DUMMY_ENV_SECRET;
  try {
    const res = await runTest(
      `node -e "console.log('OUT=' + (process.env.NIGHTGUARD_TEST_API_KEY || 'ABSENT') + ' ${DUMMY_OPENAI}'); console.error('Bearer ${DUMMY_BEARER}');"`,
      { cwd: dir, timeoutMs: 10_000 },
    );
    assert.equal(res.passed, true);
    assert.match(res.stdout, /OUT=ABSENT/);
    assert.equal(res.stdout.includes(DUMMY_ENV_SECRET), false);
    assert.equal(res.stdout.includes(DUMMY_OPENAI), false);
    assert.equal(res.stderr.includes(DUMMY_BEARER), false);
  } finally {
    delete process.env.NIGHTGUARD_TEST_API_KEY;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("EvidenceStore, SessionManager, and Markdown report never store dummy secrets", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-sec-store-"));
  const dbPath = join(dir, "security.sqlite");
  const store = new EvidenceStore({ dbPath });
  try {
    const runId = store.saveRun(dir, "sec-repo", {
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
      testResults: [
        {
          testFile: "tests/a.test.ts",
          command: "node --test tests/a.test.ts",
          classification: "consistently_failing",
          passingRuns: 0,
          failingRuns: 1,
          timedOutRuns: 0,
          interruptedRuns: 0,
          potentiallyFlaky: false,
          consistentlyPassing: false,
          consistentlyFailing: true,
          runs: [
            {
              testFile: "tests/a.test.ts",
              command: "node --test tests/a.test.ts",
              cwd: dir,
              stdout: `leaked ${DUMMY_GITHUB}`,
              stderr: `postgres://user:${DUMMY_DB_PASS}@localhost/db`,
              exitCode: 1,
              timedOut: false,
              interrupted: false,
              signal: null,
              durationMs: 5,
              startedAt: "2026-01-01T00:00:00.000Z",
              finishedAt: "2026-01-01T00:00:01.000Z",
              passed: false,
              error: null,
            },
          ],
        },
      ],
      fingerprints: [
        {
          fingerprint: "deadbeef",
          category: "Error",
          representativeMessage: `API failed with ${DUMMY_OPENAI}`,
          representativeStack: `at fn (Authorization: Bearer ${DUMMY_BEARER})`,
          testFiles: ["tests/a.test.ts"],
          failureCount: 1,
          exampleEvidence: {
            testFile: "tests/a.test.ts",
            runIndex: 0,
            exitCode: 1,
            signal: null,
            message: DUMMY_OPENAI,
            stack: DUMMY_BEARER,
            category: "Error",
            fingerprint: "deadbeef",
            stdout: DUMMY_GITHUB,
            stderr: DUMMY_DB_PASS,
            durationMs: 5,
            startedAt: "2026-01-01T00:00:00.000Z",
            finishedAt: "2026-01-01T00:00:01.000Z",
          },
          evidence: [],
          firstSeenAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    });

    store.saveInvestigation(runId, "deadbeef", "completed", { detail: DUMMY_SONAR });
    const mgr = new SessionManager(store);
    const sid = mgr.startSession({
      repoPath: dir,
      repeats: 1,
      timeoutMs: 1000,
      proposeRepairs: false,
    });
    mgr.failStep(sid, "execute", new Error(`failed with ${DUMMY_GEMINI}`));

    const rawDb = new DatabaseSync(dbPath, { readOnly: true });
    const dump = JSON.stringify({
      runs: rawDb.prepare("SELECT * FROM individual_runs").all(),
      fps: rawDb.prepare("SELECT * FROM fingerprints").all(),
      inv: rawDb.prepare("SELECT * FROM investigations").all(),
      steps: rawDb.prepare("SELECT * FROM session_steps").all(),
    });
    rawDb.close();

    for (const secret of [DUMMY_GITHUB, DUMMY_DB_PASS, DUMMY_OPENAI, DUMMY_SONAR, DUMMY_GEMINI]) {
      assert.equal(dump.includes(secret), false, `Secret leaked into SQLite: ${secret}`);
    }

    const report = generateReport({
      repoPath: dir,
      repoName: "sec-repo",
      metadata: {
        path: dir,
        name: "sec-repo",
        exists: true,
        isDirectory: true,
        readable: true,
        language: null,
        testFramework: null,
        packageManager: null,
        hasPackageJson: false,
        hasLockfile: false,
        testConfigFiles: [],
        sourceFileCounts: {},
        testFileCounts: {},
        scannedAt: "2026-01-01T00:00:00.000Z",
      },
      discovery: {
        repoPath: dir,
        framework: null,
        testFiles: [],
        totalDiscovered: 0,
        scannedAt: "2026-01-01T00:00:00.000Z",
        errors: [`error with ${DUMMY_SONAR}`],
      },
      execution: {
        results: [],
        totalRuns: 0,
        totalPassing: 0,
        totalFailing: 0,
        totalTimedOut: 0,
        totalInterrupted: 0,
        potentiallyFlakyCount: 0,
        startedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: "2026-01-01T00:00:01.000Z",
        totalDurationMs: 1,
        errors: [`exec error ${DUMMY_GEMINI}`],
      },
      flakySummary: {
        totalTests: 0,
        consistentlyPassing: 0,
        consistentlyFailing: 0,
        potentiallyFlaky: 0,
        insufficientData: 0,
        findings: [],
      },
      fingerprints: [
        {
          fingerprint: "deadbeef",
          category: "Error",
          representativeMessage: `msg ${DUMMY_OPENAI}`,
          representativeStack: `stack ${DUMMY_BEARER}`,
          testFiles: ["tests/a.test.ts"],
          failureCount: 1,
          exampleEvidence: {
            testFile: "tests/a.test.ts",
            runIndex: 0,
            exitCode: 1,
            signal: null,
            message: DUMMY_OPENAI,
            stack: DUMMY_BEARER,
            category: "Error",
            fingerprint: "deadbeef",
            stdout: "",
            stderr: "",
            durationMs: 1,
            startedAt: "2026-01-01T00:00:00.000Z",
            finishedAt: "2026-01-01T00:00:01.000Z",
          },
          evidence: [],
          firstSeenAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T00:00:01.000Z",
        },
      ],
      storedRunId: runId,
      sonarQube: {
        status: "failed",
        hostUrl: "http://127.0.0.1:9000",
        projectKey: "sec",
        qualityGate: "ERROR",
        conditions: [],
        issues: [
          {
            key: "1",
            rule: "ts:S1",
            severity: "MAJOR",
            type: "BUG",
            file: "src/a.ts",
            line: 1,
            message: `hardcoded ${DUMMY_GITHUB}`,
            status: "OPEN",
          },
        ],
        totalIssues: 1,
        scannerExecuted: false,
        scannerAvailable: false,
        reason: `token=${DUMMY_SONAR}`,
        checkedAt: "2026-01-01T00:00:00.000Z",
      },
    });

    for (const secret of [DUMMY_SONAR, DUMMY_GEMINI, DUMMY_OPENAI, DUMMY_BEARER, DUMMY_GITHUB]) {
      assert.equal(report.includes(secret), false, `Secret leaked into report: ${secret}`);
    }

    // Confirm exact patch skipKeys works.
    const preserved = redactValue(
      { originalContent: DUMMY_OPENAI, description: `fix ${DUMMY_OPENAI}` },
      { skipKeys: new Set(["originalContent"]) },
    );
    assert.equal(preserved.originalContent, DUMMY_OPENAI);
    assert.equal(preserved.description.includes(DUMMY_OPENAI), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("repair verification blocks disallowed binaries, redacts output, and SonarQube rejects unsafe scannerBin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-sec-repair-"));
  const dbPath = join(dir, "repair.sqlite");
  const store = new EvidenceStore({ dbPath });
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    const targetPath = join(dir, "src", "x.ts");
    const original = "export const x = 1;\n";
    writeFileSync(targetPath, original, "utf8");
    writeFileSync(
      join(dir, "tests", "x.test.ts"),
      `import test from 'node:test'; test('fail with secret', () => { console.error('${DUMMY_OPENAI}'); throw new Error('token=${DUMMY_SONAR}'); });\n`,
      "utf8",
    );

    const runId = store.saveRun(dir, "sec-repair", {
      testCommand: "node --test",
      totalTests: 1,
      totalRuns: 1,
      totalPassing: 0,
      totalFailing: 1,
      totalTimedOut: 0,
      totalInterrupted: 0,
      potentiallyFlakyCount: 0,
      totalDurationMs: 1,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
      testResults: [],
      fingerprints: [],
    });

    // Disallowed binary rejected and rolled back.
    const badBinProp = {
      title: "Bad bin",
      description: "Must block powershell",
      targetFile: "src/x.ts",
      originalContent: original,
      replacementContent: "export const x = 2;\n",
      reason: "security",
      fingerprint: "fp1",
      verificationCommand: "powershell -c whoami",
    };
    const badBinId = createRepairProposal(dir, runId, badBinProp, store);
    store.reviewRepairProposal(badBinId, true);
    const badBinOutcome = await applyApprovedRepair(dir, runId, badBinId, badBinProp, store, { repeats: 1 });
    assert.equal(badBinOutcome.status, "verification_failed_rolled_back");
    assert.match(badBinOutcome.verification?.stderr ?? "", /allowlist/i);
    assert.equal(readFileSync(targetPath, "utf8"), original);

    // Dummy secrets emitted during verification are redacted before saving.
    const leakProp = {
      title: "Leak test",
      description: "Ensure verification output redacts secrets",
      targetFile: "src/x.ts",
      originalContent: original,
      replacementContent: "export const x = 3;\n",
      reason: "security",
      fingerprint: "fp2",
      verificationCommand: 'node --test "tests/x.test.ts"',
    };
    const leakId = createRepairProposal(dir, runId, leakProp, store);
    store.reviewRepairProposal(leakId, true);
    const leakOutcome = await applyApprovedRepair(dir, runId, leakId, leakProp, store, { repeats: 1 });
    assert.equal(leakOutcome.status, "verification_failed_rolled_back");
    const serialized = JSON.stringify(leakOutcome);
    assert.equal(serialized.includes(DUMMY_OPENAI), false);
    assert.equal(serialized.includes(DUMMY_SONAR), false);

    // Unsafe scannerBin rejected immediately without spawning.
    assert.equal(await checkSonarScannerAvailable("sonar-scanner && calc"), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
