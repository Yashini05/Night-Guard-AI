import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  analyzeWithSonarQube,
  buildSonarProjectUrl,
  buildSonarPropertiesContent,
  detectSonarMode,
  isSonarQubeAvailable,
} from "../../src/sonarqube.js";
import { EvidenceStore } from "../../src/store.js";

function seedRun(store: EvidenceStore, dir: string): number {
  return store.saveRun(dir, "sonar-demo", {
    testCommand: "node --test",
    totalTests: 0,
    totalRuns: 0,
    totalPassing: 0,
    totalFailing: 0,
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

test("SonarQube reports passed quality gate, analysisId, and issues without leaking token", async () => {
  const secretToken = "sqp_super_secret_passed_token";
  const dir = mkdtempSync(join(tmpdir(), "ng-sonar-pass-"));
  const dbPath = join(dir, "sonar.sqlite");
  let seenAuth = "";

  const server = createServer((req, res) => {
    seenAuth = req.headers.authorization ?? "";
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/api/system/status")) {
      res.end(JSON.stringify({ status: "UP" }));
      return;
    }
    if (req.url?.startsWith("/api/qualitygates/project_status")) {
      res.end(
        JSON.stringify({
          projectStatus: {
            status: "OK",
            conditions: [
              { metricKey: "new_bugs", status: "OK", actualValue: "0", errorThreshold: "0" },
              { metricKey: "new_vulnerabilities", status: "OK", actualValue: "0", errorThreshold: "0" },
            ],
          },
        }),
      );
      return;
    }
    if (req.url?.startsWith("/api/project_analyses/search")) {
      res.end(
        JSON.stringify({
          analyses: [{ key: "AXyzRealAnalysis123", date: "2026-12-23T05:00:00+0000" }],
        }),
      );
      return;
    }
    if (req.url?.startsWith("/api/issues/search")) {
      res.end(JSON.stringify({ total: 0, issues: [] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const hostUrl = `http://127.0.0.1:${address.port}`;

  try {
    const store = new EvidenceStore({ dbPath });
    const runId = seedRun(store, dir);

    const result = await analyzeWithSonarQube(dir, {
      hostUrl,
      projectKey: "demo-key",
      token: secretToken,
      store,
      runId,
    });

    assert.equal(result.status, "passed");
    assert.equal(result.mode, "server");
    assert.equal(result.qualityGate, "OK");
    assert.equal(result.analysisId, "AXyzRealAnalysis123");
    assert.equal(result.projectUrl, `${hostUrl}/dashboard?id=demo-key`);
    assert.equal(result.tokenConfigured, true);
    assert.equal(result.totalIssues, 0);
    assert.equal(result.conditions.length, 2);
    assert.ok(seenAuth.startsWith("Basic "));
    assert.equal(JSON.stringify(result).includes(secretToken), false);

    const verifications = store.listVerifications(runId);
    assert.equal(verifications.length, 1);
    assert.equal(verifications[0].status, "sonarqube_passed");
    assert.equal(JSON.stringify(verifications).includes(secretToken), false);

    const props = buildSonarPropertiesContent(dir, "demo-key", "https://sonarcloud.io", "my-org");
    assert.match(props, /sonar\.projectKey=demo-key/);
    assert.match(props, /sonar\.organization=my-org/);
    assert.match(props, /sonar\.tsconfigPaths=tsconfig\.json/);
    store.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SonarQube reports failed quality gate and issues without leaking token", async () => {
  const secretToken = "sqp_super_secret_token_value";
  const dir = mkdtempSync(join(tmpdir(), "ng-sonar-fail-"));
  const dbPath = join(dir, "sonar.sqlite");
  let seenAuth = "";

  const server = createServer((req, res) => {
    seenAuth = req.headers.authorization ?? "";
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/api/system/status")) {
      res.end(JSON.stringify({ status: "UP" }));
      return;
    }
    if (req.url?.startsWith("/api/qualitygates/project_status")) {
      res.end(
        JSON.stringify({
          projectStatus: {
            status: "ERROR",
            conditions: [{ metricKey: "new_bugs", status: "ERROR", actualValue: "1", errorThreshold: "0" }],
          },
        }),
      );
      return;
    }
    if (req.url?.startsWith("/api/project_analyses/search")) {
      res.end(JSON.stringify({ analyses: [] }));
      return;
    }
    if (req.url?.startsWith("/api/issues/search")) {
      res.end(
        JSON.stringify({
          total: 1,
          issues: [
            {
              key: "ISSUE-1",
              rule: "typescript:S1234",
              severity: "MAJOR",
              type: "BUG",
              component: "demo-key:src/discount.ts",
              line: 5,
              message: "Suspicious discount calculation",
              status: "OPEN",
            },
          ],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const hostUrl = `http://127.0.0.1:${address.port}`;

  try {
    const store = new EvidenceStore({ dbPath });
    const runId = seedRun(store, dir);

    const result = await analyzeWithSonarQube(dir, {
      hostUrl,
      projectKey: "demo-key",
      token: secretToken,
      store,
      runId,
    });

    assert.equal(result.status, "failed");
    assert.equal(result.qualityGate, "ERROR");
    assert.equal(result.analysisId, null);
    assert.equal(result.totalIssues, 1);
    assert.equal(result.issues[0].file, "src/discount.ts");
    assert.ok(seenAuth.startsWith("Basic "));
    assert.equal(JSON.stringify(result).includes(secretToken), false);

    const verifications = store.listVerifications(runId);
    assert.equal(verifications.length, 1);
    assert.equal(verifications[0].status, "sonarqube_failed");
    assert.equal(JSON.stringify(verifications).includes(secretToken), false);
    store.close();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SonarQube classifies 401/403 authentication errors and 404 missing projects safely", async () => {
  const secretToken = "sqp_bad_secret_token_401";
  const dir = mkdtempSync(join(tmpdir(), "ng-sonar-auth-"));
  let qgStatus = 401;

  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/api/system/status")) {
      res.end(JSON.stringify({ status: "UP" }));
      return;
    }
    if (req.url?.startsWith("/api/qualitygates/project_status")) {
      res.statusCode = qgStatus;
      res.end(JSON.stringify({ errors: [{ msg: "Unauthorized" }] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const hostUrl = `http://127.0.0.1:${address.port}`;

  try {
    const r401 = await analyzeWithSonarQube(dir, {
      hostUrl,
      projectKey: "demo-key",
      token: secretToken,
    });
    assert.equal(r401.status, "error");
    assert.equal(r401.errorKind, "auth");
    assert.equal(r401.httpStatus, 401);
    assert.equal(r401.qualityGate, null);
    assert.equal(JSON.stringify(r401).includes(secretToken), false);

    qgStatus = 403;
    const r403 = await analyzeWithSonarQube(dir, {
      hostUrl,
      projectKey: "demo-key",
      token: secretToken,
    });
    assert.equal(r403.status, "error");
    assert.equal(r403.errorKind, "auth");
    assert.equal(r403.httpStatus, 403);

    qgStatus = 404;
    const r404 = await analyzeWithSonarQube(dir, {
      hostUrl,
      projectKey: "missing-project",
      token: secretToken,
    });
    assert.equal(r404.status, "error");
    assert.equal(r404.errorKind, "not_found");
    assert.equal(r404.httpStatus, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SonarQube reports unavailable honestly on network failure and non-UP status", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-sonar-down-"));
  const startingServer = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ status: "STARTING" }));
  });
  await new Promise<void>((resolve) => startingServer.listen(0, "127.0.0.1", resolve));
  const address = startingServer.address() as { port: number };
  const startingUrl = `http://127.0.0.1:${address.port}`;

  try {
    const netFail = await analyzeWithSonarQube(dir, {
      hostUrl: "http://127.0.0.1:1",
      timeoutMs: 1000,
    });
    assert.equal(netFail.status, "unavailable");
    assert.equal(netFail.errorKind, "network");
    assert.equal(netFail.qualityGate, null);
    assert.ok(netFail.reason);

    const health = await isSonarQubeAvailable(startingUrl, 2000);
    assert.equal(health.available, false);
    assert.match(health.reason ?? "", /STARTING/);
  } finally {
    await new Promise<void>((resolve) => startingServer.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SonarQube Cloud mode detection and project URL formatting", () => {
  assert.equal(detectSonarMode("https://sonarcloud.io"), "cloud");
  assert.equal(detectSonarMode("http://127.0.0.1:9000"), "server");
  assert.equal(
    buildSonarProjectUrl("https://sonarcloud.io", "my-org_nightguard-ai"),
    "https://sonarcloud.io/project/overview?id=my-org_nightguard-ai",
  );
  assert.equal(
    buildSonarProjectUrl("http://127.0.0.1:9000", "nightguard-ai"),
    "http://127.0.0.1:9000/dashboard?id=nightguard-ai",
  );
});
