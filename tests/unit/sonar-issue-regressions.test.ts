import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { extractEvidence } from "../../src/fingerprint.js";
import { withJsonToolCallRecovery } from "../../src/omega-provider.js";
import { executeRepair } from "../../src/tirion-integration.js";
import { buildSonarPropertiesContent } from "../../src/sonarqube.js";
import { stripJsonFence, stripTrailingSlashes } from "../../src/text-utils.js";

test("fingerprint normalization handles long digit/dot strings in linear time", () => {
  const repeated = `Error version ${"1.".repeat(500)}9 failed`;
  const start = Date.now();
  const ev = extractEvidence(
    {
      testFile: "tests/sample.test.ts",
      command: "node --test",
      cwd: ".",
      exitCode: 1,
      signal: null,
      timedOut: false,
      interrupted: false,
      passed: false,
      stdout: "",
      stderr: repeated,
      error: null,
      durationMs: 12,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:00.012Z",
    },
    "tests/sample.test.ts",
    0,
  );
  const elapsed = Date.now() - start;
  assert.ok(ev.fingerprint.length === 16);
  assert.match(ev.message, /<version>/);
  assert.ok(elapsed < 1000, `Expected linear normalization, took ${elapsed}ms`);

  const normal = extractEvidence(
    {
      testFile: "tests/sample.test.ts",
      command: "node --test",
      cwd: ".",
      exitCode: 1,
      signal: null,
      timedOut: false,
      interrupted: false,
      passed: false,
      stdout: "",
      stderr: "Release 2.4.18 failed",
      error: null,
      durationMs: 12,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:00.012Z",
    },
    "tests/sample.test.ts",
    0,
  );
  assert.equal(normal.message, "Release <version> failed");
});

test("omega-provider extracts fenced JSON tool calls safely without regex backtracking", async () => {
  const longText = "```json\n" + '{"name":"terminal_list","input":{"path":"."}}' + "\n```";
  const provider = withJsonToolCallRecovery(
    {
      name: "mock",
      generate: async () => ({
        text: longText,
        content: longText,
      }),
    } as never,
    new Set(["terminal_list"]),
  );

  const response = await provider.generate({
    messages: [],
    tools: [{ name: "terminal_list" }],
  } as never);
  assert.equal(response.toolCalls?.length, 1);
  assert.equal(response.toolCalls?.[0].name, "terminal_list");
  assert.deepEqual(response.toolCalls?.[0].arguments, { path: "." });
});

test("executeRepair safely handles omitted options without object-literal default param", async () => {
  const res = await executeRepair({
    fingerprint: "fp-1",
    category: "AssertionError",
    representativeMessage: "boom",
    fixDescription: "none",
    targetFiles: [],
    patch: "",
    verificationCommand: "node --test",
    confidence: 0.5,
  });
  assert.equal(res.succeeded, false);
  assert.equal(res.applied, false);
  assert.match(res.newError ?? "", /approved/i);
});

test("buildSonarPropertiesContent trims trailing slashes and edge dashes cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "---ng-sonar-edge---"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.ts"), "export const x = 1;\n", "utf8");
    const props = buildSonarPropertiesContent(dir, undefined, "https://sonarcloud.io///", "demo-org");
    assert.match(props, /sonar\.host\.url=https:\/\/sonarcloud\.io\n/);
    assert.match(props, /sonar\.organization=demo-org\n/);
    assert.doesNotMatch(props, /sonar\.projectKey=-/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("shared text utils strip trailing slashes and markdown JSON fences safely", () => {
  assert.equal(stripTrailingSlashes("https://sonarcloud.io///"), "https://sonarcloud.io");
  assert.equal(stripTrailingSlashes("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  assert.equal(stripJsonFence("```json\n{\"ok\":true}\n```"), '{"ok":true}');
  assert.equal(stripJsonFence("```JSON\n  {\"ok\":1}  \n```"), '{"ok":1}');
  assert.equal(stripJsonFence("{\"plain\":true}"), '{"plain":true}');
});
