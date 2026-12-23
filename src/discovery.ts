import {
  readdirSync,
  type Dirent,
} from "node:fs";
import { join, extname, basename, relative } from "node:path";
import type { DetectedTestFramework, RepoMetadata } from "./scanner.js";
import { safeReaddir } from "./scanner.js";

/**
 * Test discovery for NightGuard AI.
 *
 * Discovers test files in a repository based on the detected test framework
 * conventions and common glob patterns. Returns a list of TestFile entries
 * with resolved absolute paths and relative paths (for reporting).
 */

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface TestFile {
  /** Absolute path to the test file. */
  path: string;
  /** Path relative to the repository root. */
  relativePath: string;
  /** The test framework that matched this file. */
  framework: string;
  /** The glob pattern that matched. */
  matchedGlob: string;
  /** Estimated test count (unknown until execution). */
  estimatedTests: number | null;
}

export interface DiscoveryResult {
  repoPath: string;
  framework: DetectedTestFramework | null;
  testFiles: TestFile[];
  totalDiscovered: number;
  scannedAt: string;
  errors: string[];
}

/* ------------------------------------------------------------------ */
/* Glob matching                                                      */
/* ------------------------------------------------------------------ */

/**
 * Convert a simple glob (with ** and * wildcards) into a RegExp that
 * matches a forward-slash-separated relative path.
 */
function globToRegex(pattern: string): RegExp {
  let regex = "^";
  let i = 0;
  while (i < pattern.length) {
    if (pattern.startsWith("**/", i)) {
      regex += "(?:.*/)?";
      i += 3;
    } else if (pattern === "**") {
      regex += ".*";
      i += 2;
    } else if (pattern.startsWith("*", i)) {
      regex += "[^/]*";
      i += 1;
    } else if (pattern.startsWith("?", i)) {
      regex += "[^/]";
      i += 1;
    } else if (".+*?()|[]{}\\^$".includes(pattern[i])) {
      regex += "\\" + pattern[i];
      i += 1;
    } else {
      regex += pattern[i];
      i += 1;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

/* ------------------------------------------------------------------ */
/* Framework default globs                                            */
/* ------------------------------------------------------------------ */

const FRAMEWORK_DEFAULT_GLOBS: Record<string, string[]> = {
  vitest: [
    "**/*.test.ts",
    "**/*.test.js",
    "**/*.test.mjs",
    "**/*.spec.ts",
    "**/*.spec.js",
    "**/*.spec.mjs",
  ],
  jest: [
    "**/*.test.ts",
    "**/*.test.js",
    "**/__tests__/**/*.ts",
    "**/__tests__/**/*.js",
    "**/__tests__/**/*.tsx",
    "**/__tests__/**/*.jsx",
  ],
  mocha: [
    "**/*.test.ts",
    "**/*.test.js",
    "**/*.spec.ts",
    "**/*.spec.js",
    "**/test/**/*.js",
    "**/test/**/*.ts",
  ],
  "node:test": [
    "**/*.test.ts",
    "**/*.test.js",
    "**/test/**/*.js",
    "**/test/**/*.ts",
  ],
  ava: ["**/test.js", "**/test.ts", "**/*.test.js", "**/*.test.ts"],
  pytest: ["**/test_*.py", "**/*_test.py", "**/tests/**/*.py"],
};

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

export function discoverTests(
  repoPath: string,
  framework: DetectedTestFramework | null,
  metadata: RepoMetadata,
): DiscoveryResult {
  const errors: string[] = [];
  const testFiles: TestFile[] = [];
  const seen = new Set<string>();

  const globs: string[] = framework ? framework.testFileGlobs : [];

  // Also add generic fallback globs if no framework detected.
  if (globs.length === 0) {
    globs.push(
      "**/*.test.ts",
      "**/*.test.js",
      "**/*.spec.ts",
      "**/*.spec.js",
      "**/test/**/*.js",
      "**/test/**/*.ts",
      "**/__tests__/**/*.js",
      "**/__tests__/**/*.ts",
    );
  }

  const compiled = globs.map((g) => ({ pattern: g, regex: globToRegex(g) }));

  try {
    walkForTests(repoPath, repoPath, compiled, testFiles, seen, framework ? framework.name : "unknown");
  } catch (err) {
    errors.push(
      err instanceof Error ? err.message : String(err),
    );
  }

  // Sort by relative path for stable output.
  testFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  return {
    repoPath,
    framework,
    testFiles,
    totalDiscovered: testFiles.length,
    scannedAt: new Date().toISOString(),
    errors,
  };
}

function walkForTests(
  repoRoot: string,
  dir: string,
  compiled: Array<{ pattern: string; regex: RegExp }>,
  testFiles: TestFile[],
  seen: Set<string>,
  frameworkName: string,
): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const full = join(dir, entry.name);

    if (entry.isDirectory()) {
      const lower = entry.name.toLowerCase();
      // Skip non-source directories.
      if (
        lower === "node_modules" ||
        lower === ".git" ||
        lower === "dist" ||
        lower === "build" ||
        lower === ".omega" ||
        lower === ".vscode" ||
        lower === ".idea" ||
        lower === "coverage" ||
        lower === ".next" ||
        lower === "out"
      ) {
        continue;
      }
      walkForTests(repoRoot, full, compiled, testFiles, seen, frameworkName);
      continue;
    }

    if (!entry.isFile()) continue;
    if (seen.has(full)) continue;

    const rel = relative(repoRoot, full).split("\\").join("/");
    for (const { regex, pattern } of compiled) {
      if (regex.test(rel)) {
        seen.add(full);
        testFiles.push({
          path: full,
          relativePath: rel,
          framework: frameworkName,
          matchedGlob: pattern,
          estimatedTests: null,
        });
        break;
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Convenience: discover using metadata only                          */
/* ------------------------------------------------------------------ */

export function discoverTestsFromMetadata(
  repoPath: string,
  metadata: RepoMetadata,
): DiscoveryResult {
  return discoverTests(repoPath, metadata.testFramework, metadata);
}
