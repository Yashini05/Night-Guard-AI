import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scaffoldTools } from "../../tools.js";

function getTool(name: string) {
  const found = scaffoldTools.find((t) => t.name === name);
  assert.ok(found, `Missing tool ${name}`);
  return found as unknown as {
    execute: (input: Record<string, unknown>, context: { learn: () => Promise<void> }) => Promise<Record<string, unknown>>;
  };
}

const dummyCtx = { learn: async () => undefined };

test("Omega tools block path traversal outside cwd", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-tools-"));
  try {
    const readTool = getTool("terminal_read");
    const writeTool = getTool("terminal_write");
    const listTool = getTool("terminal_list");

    const r = await readTool.execute({ cwd: dir, path: "../secret.txt" }, dummyCtx);
    assert.equal(r.status, "rejected");

    const w = await writeTool.execute({ cwd: dir, path: "../escape.txt", content: "bad" }, dummyCtx);
    assert.equal(w.status, "rejected");

    const l = await listTool.execute({ cwd: dir, path: ".." }, dummyCtx);
    assert.equal(l.status, "rejected");

    writeFileSync(join(dir, "ok.txt"), "hello nightguard", "utf8");
    const okRead = await readTool.execute({ cwd: dir, path: "ok.txt" }, dummyCtx);
    assert.equal(okRead.status, "ok");
    assert.equal(okRead.content, "hello nightguard");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("terminal_exec blocks shell metacharacters and destructive commands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-tools-exec-"));
  try {
    const execTool = getTool("terminal_exec");
    const meta = await execTool.execute({ cwd: dir, command: "node -v && whoami" }, dummyCtx);
    assert.equal(meta.status, "rejected");

    const destructive = await execTool.execute({ cwd: dir, command: "rm -rf /" }, dummyCtx);
    assert.equal(destructive.status, "rejected");

    const ok = await execTool.execute({ cwd: dir, command: "node -v", repeats: 1 }, dummyCtx);
    assert.equal(ok.status, "ok");
    assert.equal((ok.summary as { passing: number }).passing, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
