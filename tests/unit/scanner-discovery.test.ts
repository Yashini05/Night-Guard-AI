import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scanRepository } from "../../src/scanner.js";
import { discoverTestsFromMetadata } from "../../src/discovery.js";

test("scanner detects TypeScript and node:test/vitest metadata safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "ng-scan-"));
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "tests"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "sample", devDependencies: { vitest: "^2.0.0" } }),
      "utf8",
    );
    writeFileSync(join(dir, "tsconfig.json"), "{}", "utf8");
    writeFileSync(join(dir, "src", "math.ts"), "export const add = (a: number, b: number) => a + b;\n", "utf8");
    writeFileSync(join(dir, "tests", "math.test.ts"), "import test from 'node:test';\n", "utf8");

    const metadata = scanRepository(dir);
    assert.equal(metadata.exists, true);
    assert.equal(metadata.isDirectory, true);
    assert.equal(metadata.language?.name, "TypeScript");
    assert.equal(metadata.testFramework?.name, "vitest");
    assert.equal(metadata.hasPackageJson, true);

    const discovery = discoverTestsFromMetadata(dir, metadata);
    assert.equal(discovery.totalDiscovered, 1);
    assert.equal(discovery.testFiles[0].relativePath, "tests/math.test.ts");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scanner reports missing repository cleanly", () => {
  const missing = join(tmpdir(), "nightguard-does-not-exist-xyz");
  const metadata = scanRepository(missing);
  assert.equal(metadata.exists, false);
  assert.equal(metadata.isDirectory, false);
});
