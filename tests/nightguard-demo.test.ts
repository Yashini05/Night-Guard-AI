
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const counterFile = join(directory, ".nightguard-demo-counter");

test("NightGuard demo: stable test passes", () => {
  assert.equal(2 + 2, 4);
});

test("NightGuard demo: intentionally intermittent test", () => {
  const previousCount = existsSync(counterFile)
    ? Number(readFileSync(counterFile, "utf8"))
    : 0;

  const currentCount = previousCount + 1;

  writeFileSync(counterFile, String(currentCount), "utf8");

  console.log("Demo invocation: " + currentCount);

  assert.equal(
    currentCount % 2,
    1,
    "Intentional intermittent failure for NightGuard detection."
  );
});
