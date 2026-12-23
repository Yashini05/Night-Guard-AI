import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalModelAdvisor } from "../../src/model-advisor.js";

test("LocalModelAdvisor parses think tags, fenced JSON, and preserves CRLF line endings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-advisor-"));
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/tags") {
      res.end(JSON.stringify({ models: [{ name: "qwen2.5-coder:3b" }] }));
      return;
    }
    if (req.url === "/api/chat") {
      const content = [
        "<think>Checking discount formula.</think>",
        "```json",
        JSON.stringify({
          shouldRepair: true,
          explanation: "Subtract discount from price.",
          targetFile: "src/discount.ts",
          replacementContent: "export const f = (p: number) => p - p * 0.1;\n",
          confidence: "high",
        }),
        "```",
      ].join("\n");
      res.end(JSON.stringify({ message: { content } }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const advisor = new LocalModelAdvisor({
      host: `http://127.0.0.1:${port}`,
      model: "qwen2.5-coder:3b",
      timeoutMs: 5_000,
    });
    assert.equal(await advisor.isAvailable(), true);
    assert.equal(advisor.getModelName(), "qwen2.5-coder:3b");

    const draft = await advisor.generateRepairDraft(dir, {
      failureMessage: "expected 90 got 10",
      hypothesis: "wrong formula",
      sourceFile: "src/discount.ts",
      sourceContent: "export const f = (p: number) => p * 0.1;\r\n",
      testCommand: 'node --test "tests/discount.test.ts"',
    });

    assert.equal(draft.shouldRepair, true);
    assert.equal(draft.targetFile, "src/discount.ts");
    assert.equal(draft.originalContent, "export const f = (p: number) => p * 0.1;\r\n");
    assert.equal(draft.replacementContent, "export const f = (p: number) => p - p * 0.1;\r\n");
    assert.equal(draft.verificationCommand, 'node --test "tests/discount.test.ts"');
    assert.equal(draft.confidence, "high");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("LocalModelAdvisor rejects mismatched targetFile, no-op replacements, and handles shouldRepair=false", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-advisor-err-"));
  let reply: Record<string, unknown> = {};
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ message: { content: JSON.stringify(reply) } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  try {
    const advisor = new LocalModelAdvisor({ host: `http://127.0.0.1:${port}`, timeoutMs: 5_000 });
    const baseInput = {
      failureMessage: "boom",
      hypothesis: "unknown",
      sourceFile: "src/a.ts",
      sourceContent: "export const a = 1;\n",
      testCommand: 'node --test "tests/a.test.ts"',
    };

    reply = {
      shouldRepair: true,
      explanation: "wrong file",
      targetFile: "src/other.ts",
      replacementContent: "export const a = 2;\n",
      confidence: "low",
    };
    await assert.rejects(() => advisor.generateRepairDraft(dir, baseInput), /other than the supplied target/i);

    reply = {
      shouldRepair: true,
      explanation: "unchanged",
      targetFile: "src/a.ts",
      replacementContent: "export const a = 1;\n",
      confidence: "low",
    };
    await assert.rejects(() => advisor.generateRepairDraft(dir, baseInput), /meaningful replacement/i);

    reply = {
      shouldRepair: false,
      explanation: "Insufficient evidence",
      targetFile: "src/a.ts",
      replacementContent: "",
      confidence: "low",
    };
    const rejected = await advisor.generateRepairDraft(dir, baseInput);
    assert.equal(rejected.shouldRepair, false);
    assert.equal(rejected.explanation, "Insufficient evidence");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("LocalModelAdvisor reports unavailable when Ollama server cannot be reached", async () => {
  const advisor = new LocalModelAdvisor({ host: "http://127.0.0.1:1", timeoutMs: 500 });
  assert.equal(await advisor.isAvailable(), false);
});
