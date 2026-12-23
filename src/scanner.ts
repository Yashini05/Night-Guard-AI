import {
  readdirSync,
  statSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { join, basename, extname } from "node:path";

/**
 * Repository scanning for NightGuard AI.
 *
 * Responsibilities:
 *  - Validate a target repository path (exists, is a directory, is readable).
 *  - Detect the project's primary programming language.
 *  - Detect the test framework in use.
 *  - Collect read-only repository metadata (never modifies the target).
 */

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface RepoMetadata {
  path: string;
  name: string;
  exists: boolean;
  isDirectory: boolean;
  readable: boolean;
  language: DetectedLanguage | null;
  testFramework: DetectedTestFramework | null;
  packageManager: string | null;
  hasPackageJson: boolean;
  hasLockfile: boolean;
  testConfigFiles: string[];
  sourceFileCounts: Record<string, number>;
  testFileCounts: Record<string, number>;
  scannedAt: string;
}

export interface DetectedLanguage {
  name: string;
  confidence: "high" | "medium" | "low";
  evidence: string[]; // file paths that led to this detection
}

export interface DetectedTestFramework {
  name: string;
  confidence: "high" | "medium" | "low";
  evidence: string[]; // file paths / dependency names that led to this detection
  testFileGlobs: string[];
  testCommand: string | null;
}

export interface ScanOptions {
  /** Maximum depth to traverse when counting files (0 = no limit). */
  maxDepth?: number;
}

/* ------------------------------------------------------------------ */
/* Language detection                                                 */
/* ------------------------------------------------------------------ */

const LANGUAGE_SIGNALS: Array<{
  name: string;
  extensions: string[];
  filenames: string[];
  confidence: "high" | "medium" | "low";
}> = [
  {
    name: "TypeScript",
    extensions: [".ts", ".tsx", ".mts", ".cts"],
    filenames: ["tsconfig.json"],
    confidence: "high",
  },
  {
    name: "JavaScript",
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    filenames: ["package.json"],
    confidence: "high",
  },
  {
    name: "Python",
    extensions: [".py"],
    filenames: ["requirements.txt", "setup.py", "pyproject.toml", "Pipfile"],
    confidence: "high",
  },
  {
    name: "Go",
    extensions: [".go"],
    filenames: ["go.mod", "go.sum"],
    confidence: "high",
  },
  {
    name: "Rust",
    extensions: [".rs"],
    filenames: ["Cargo.toml", "Cargo.lock"],
    confidence: "high",
  },
  {
    name: "Java",
    extensions: [".java", ".kt", ".scala"],
    filenames: ["pom.xml", "build.gradle", "build.gradle.kts"],
    confidence: "medium",
  },
  {
    name: "C#",
    extensions: [".cs"],
    filenames: ["*.csproj", "*.sln"],
    confidence: "medium",
  },
  {
    name: "PHP",
    extensions: [".php"],
    filenames: ["composer.json"],
    confidence: "high",
  },
  {
    name: "Ruby",
    extensions: [".rb"],
    filenames: ["Gemfile", "Rakefile"],
    confidence: "high",
  },
  {
    name: "C++",
    extensions: [".cpp", ".cc", ".cxx", ".hpp", ".h"],
    filenames: ["CMakeLists.txt", "Makefile"],
    confidence: "low",
  },
  {
    name: "C",
    extensions: [".c", ".h"],
    filenames: ["Makefile", "CMakeLists.txt"],
    confidence: "low",
  },
];

function detectLanguage(repoPath: string): DetectedLanguage | null {
  const entries = safeReaddir(repoPath);
  const files = entries.filter((e) => {
    try {
      return statSync(join(repoPath, e)).isFile();
    } catch {
      return false;
    }
  });

  // Score each language by extension matches + filename matches.
  const scores = new Map<string, { score: number; evidence: string[] }>();
  for (const file of files) {
    const ext = extname(file).toLowerCase();
    const full = join(repoPath, file);
    for (const signal of LANGUAGE_SIGNALS) {
      let matched = false;
      if (signal.extensions.includes(ext)) {
        matched = true;
      }
      if (signal.filenames.some((f) => f === file || globMatches(f, file))) {
        matched = true;
      }
      if (matched) {
        const cur = scores.get(signal.name) || { score: 0, evidence: [] };
        cur.score += 1;
        cur.evidence.push(full);
        scores.set(signal.name, cur);
      }
    }
  }

  if (scores.size === 0) {
    return null;
  }

  // Pick the highest-scoring language; tie-break by declared confidence order.
  const confidenceOrder = { high: 3, medium: 2, low: 1 };
  let best: { name: string; score: number; evidence: string[]; confidence: "high" | "medium" | "low" } | null = null;
  for (const [name, { score, evidence }] of scores) {
    const signal = LANGUAGE_SIGNALS.find((s) => s.name === name);
    if (!signal) continue;
    const candidate = { name, score, evidence, confidence: signal.confidence };
    if (
      !best ||
      candidate.score > best.score ||
      (candidate.score === best.score &&
        confidenceOrder[candidate.confidence] > confidenceOrder[best.confidence])
    ) {
      best = candidate;
    }
  }
  if (
    best?.name === "JavaScript" &&
    scores.has("TypeScript") &&
    best.score === scores.get("TypeScript")!.score &&
    existsSync(join(repoPath, "tsconfig.json"))
  ) {
    const ts = scores.get("TypeScript")!;
    return { name: "TypeScript", score: ts.score, evidence: ts.evidence, confidence: "high" } as DetectedLanguage;
  }
  return best!;
}

function globMatches(pattern: string, name: string): boolean {
  if (pattern.includes("*")) {
    const regex = new RegExp("^" + pattern.replace(/\*/g, ".*") + "$");
    return regex.test(name);
  }
  return pattern === name;
}

/* ------------------------------------------------------------------ */
/* Test framework detection                                           */
/* ------------------------------------------------------------------ */

const FRAMEWORK_SIGNALS: Array<{
  name: string;
  deps: string[];
  configFiles: string[];
  testFileGlobs: string[];
  testCommand: string;
  confidence: "high" | "medium" | "low";
}> = [
  {
    name: "vitest",
    deps: ["vitest"],
    configFiles: ["vitest.config.ts", "vitest.config.js", "vitest.config.mts"],
    testFileGlobs: ["**/*.test.ts", "**/*.test.js", "**/*.spec.ts", "**/*.spec.js"],
    testCommand: "npx vitest run",
    confidence: "high",
  },
  {
    name: "jest",
    deps: ["jest"],
    configFiles: ["jest.config.ts", "jest.config.js", "jest.config.mjs"],
    testFileGlobs: ["**/*.test.ts", "**/*.test.js", "**/__tests__/**/*.ts", "**/__tests__/**/*.js"],
    testCommand: "npx jest",
    confidence: "high",
  },
  {
    name: "mocha",
    deps: ["mocha"],
    configFiles: [".mocharc.js", ".mocharc.yml", ".mocharc.json", "mocharc.js"],
    testFileGlobs: ["**/*.test.ts", "**/*.test.js", "**/*.spec.ts", "**/*.spec.js", "**/test/**/*.js"],
    testCommand: "npx mocha",
    confidence: "high",
  },
  {
    name: "node:test",
    deps: [],
    configFiles: ["package.json"], // presence of node:test usage inferred, no config
    testFileGlobs: ["**/*.test.ts", "**/*.test.js", "**/test/**/*.js"],
    testCommand: "node --test",
    confidence: "medium",
  },
  {
    name: "ava",
    deps: ["ava"],
    configFiles: ["ava.config.js", "ava.config.cjs"],
    testFileGlobs: ["**/test.js", "**/test.ts"],
    testCommand: "npx ava",
    confidence: "medium",
  },
  {
    name: "pytest",
    deps: ["pytest"],
    configFiles: ["pytest.ini", "pyproject.toml", "setup.cfg", "conftest.py"],
    testFileGlobs: ["**/test_*.py", "**/*_test.py", "**/tests/**/*.py"],
    testCommand: "python -m pytest",
    confidence: "high",
  },
];

function detectTestFramework(repoPath: string): DetectedTestFramework | null {
  const packageJsonPath = join(repoPath, "package.json");
  let devDeps: Record<string, string> = {};
  let deps: Record<string, string> = {};
  let scripts: Record<string, string> = {};
  let hasPackageJson = false;
  if (existsSync(packageJsonPath)) {
    hasPackageJson = true;
    try {
      const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
      devDeps = pkg.devDependencies || {};
      deps = pkg.dependencies || {};
      scripts = pkg.scripts || {};
    } catch {
      // ignore malformed package.json
    }
  }

  const allDeps = { ...deps, ...devDeps };
  const testScript = typeof scripts.test === "string" ? scripts.test : "";

  // Score frameworks.
  const scored: Array<{
    name: string;
    score: number;
    evidence: string[];
    confidence: "high" | "medium" | "low";
    testFileGlobs: string[];
    testCommand: string;
  }> = [];

  for (const signal of FRAMEWORK_SIGNALS) {
    let score = 0;
    const evidence: string[] = [];

    // Dependency match = strong signal.
    for (const dep of signal.deps) {
      if (dep in allDeps) {
        score += 3;
        evidence.push(`dependency:${dep}`);
      }
    }

    // Config file presence = strong signal.
    for (const cfg of signal.configFiles) {
      if (cfg === "package.json") {
        // package.json alone is weak; only count if a dep also matched
        if (score > 0) {
          score += 1;
          evidence.push(`config:${cfg}`);
        }
      } else if (existsSync(join(repoPath, cfg))) {
        score += 3;
        evidence.push(`config:${cfg}`);
      }
    }

    if (score > 0) {
      scored.push({
        name: signal.name,
        score,
        evidence,
        confidence: signal.confidence,
        testFileGlobs: signal.testFileGlobs,
        testCommand: signal.testCommand,
      });
    }
  }

  if (scored.length === 0) {
    if (hasPackageJson && /\bnode\b.*--test\b/.test(testScript)) {
      const usesTsx = /--import\s+tsx\b/.test(testScript) || "tsx" in allDeps;
      return {
        name: "node:test",
        confidence: "high",
        evidence: usesTsx
          ? ["script:test:node --import tsx --test"]
          : ["script:test:node --test"],
        testFileGlobs: [
          "**/*.test.ts",
          "**/*.test.js",
          "**/*.test.mjs",
          "**/test/**/*.js",
          "**/test/**/*.ts",
        ],
        testCommand: usesTsx ? "node --import tsx --test" : "node --test",
      };
    }
    return null;
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  return {
    name: best.name,
    confidence: best.confidence,
    evidence: best.evidence,
    testFileGlobs: best.testFileGlobs,
    testCommand: best.testCommand,
  };
}

/* ------------------------------------------------------------------ */
/* File counting                                                      */
/* ------------------------------------------------------------------ */

function countFilesByExtension(
  repoPath: string,
  maxDepth: number | undefined,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const visited = new Set<string>();

  function walk(dir: string, depth: number): void {
    if (maxDepth !== undefined && depth > maxDepth) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      if (visited.has(full)) continue;
      visited.add(full);
      let st: Stats;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        // Skip common non-source directories.
        const lower = entry.toLowerCase();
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
        walk(full, depth + 1);
      } else if (st.isFile()) {
        const ext = extname(entry).toLowerCase() || "(no extension)";
        counts[ext] = (counts[ext] || 0) + 1;
      }
    }
  }

  walk(repoPath, 0);
  return counts;
}

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

import { Stats as fsStats } from "node:fs";
type Stats = fsStats;

export function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function validateRepositoryPath(repoPath: string): {
  valid: boolean;
  reason: string | null;
  absolutePath: string;
} {
  // If the path is already absolute, use it directly.
  let absolute: string;
  if (isAbsolutePath(repoPath)) {
    absolute = repoPath;
  } else {
    absolute = join(process.cwd(), repoPath);
  }

  let exists = false;
  let isDir = false;
  let readable = false;
  try {
    const st = statSync(absolute);
    exists = true;
    isDir = st.isDirectory();
    readable = true; // if we could stat it, we can read metadata
  } catch {
    return { valid: false, reason: `Repository path does not exist: ${repoPath}`, absolutePath: absolute };
  }

  if (!isDir) {
    return {
      valid: false,
      reason: `Repository path is not a directory: ${repoPath}`,
      absolutePath: absolute,
    };
  }

  // Confirm readability by attempting to list the directory.
  try {
    readdirSync(absolute);
  } catch {
    return {
      valid: false,
      reason: `Repository path is not readable: ${repoPath}`,
      absolutePath: absolute,
    };
  }

  return { valid: true, reason: null, absolutePath: absolute };
}

function isAbsolutePath(p: string): boolean {
  return p.startsWith("/") || (p.length > 1 && /^[A-Za-z]:/.test(p));
}

export function scanRepository(repoPath: string, options: ScanOptions = {}): RepoMetadata {
  const validation = validateRepositoryPath(repoPath);
  const metadata: RepoMetadata = {
    path: validation.absolutePath,
    name: basename(validation.absolutePath) || validation.absolutePath,
    exists: validation.valid,
    isDirectory: false,
    readable: false,
    language: null,
    testFramework: null,
    packageManager: null,
    hasPackageJson: false,
    hasLockfile: false,
    testConfigFiles: [],
    sourceFileCounts: {},
    testFileCounts: {},
    scannedAt: new Date().toISOString(),
  };

  if (!validation.valid) {
    return metadata;
  }

  metadata.isDirectory = true;
  metadata.readable = true;

  const entries = safeReaddir(metadata.path);

  // package.json / lockfile
  metadata.hasPackageJson = entries.includes("package.json");
  metadata.hasLockfile =
    entries.includes("package-lock.json") ||
    entries.includes("yarn.lock") ||
    entries.includes("pnpm-lock.yaml");

  if (metadata.hasPackageJson) {
    metadata.packageManager = "npm";
  }

  // Test config files
  const testConfigNames = [
    "vitest.config.ts",
    "vitest.config.js",
    "vitest.config.mts",
    "jest.config.ts",
    "jest.config.js",
    "jest.config.mjs",
    ".mocharc.js",
    ".mocharc.yml",
    ".mocharc.json",
    "pytest.ini",
    "pyproject.toml",
    "setup.cfg",
    "conftest.py",
    "ava.config.js",
    "ava.config.cjs",
  ];
  for (const cfg of testConfigNames) {
    if (existsSync(join(metadata.path, cfg))) {
      metadata.testConfigFiles.push(cfg);
    }
  }

  // Language detection
  metadata.language = detectLanguage(metadata.path);

  // Test framework detection
  metadata.testFramework = detectTestFramework(metadata.path);

  // File counts
  metadata.sourceFileCounts = countFilesByExtension(metadata.path, options.maxDepth);
  // Test files are counted separately by globbing common test dirs/globs.
  metadata.testFileCounts = countTestFilesByExtension(metadata.path, options.maxDepth);

  return metadata;
}

function countTestFilesByExtension(
  repoPath: string,
  maxDepth: number | undefined,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const visited = new Set<string>();
  const testDirs = new Set(["test", "tests", "__tests__", "__test__", "spec", "specs"]);

  function isTestFile(name: string): boolean {
    const lower = name.toLowerCase();
    return (
      lower.endsWith(".test.ts") ||
      lower.endsWith(".test.js") ||
      lower.endsWith(".test.mjs") ||
      lower.endsWith(".spec.ts") ||
      lower.endsWith(".spec.js") ||
      lower.endsWith(".spec.mjs") ||
      lower.startsWith("test_") ||
      lower.endsWith("_test.py") ||
      lower.endsWith("_test.js")
    );
  }

  function walk(dir: string, depth: number): void {
    if (maxDepth !== undefined && depth > maxDepth) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      if (visited.has(full)) continue;
      visited.add(full);
      let st: Stats;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        const lower = entry.toLowerCase();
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
        // If we're inside a test directory, count everything as test files.
        if (testDirs.has(lower)) {
          countTestTree(full, depth + 1, counts);
          continue;
        }
        walk(full, depth + 1);
      } else if (st.isFile() && isTestFile(entry)) {
        const ext = extname(entry).toLowerCase() || "(no extension)";
        counts[ext] = (counts[ext] || 0) + 1;
      }
    }
  }

  walk(repoPath, 0);
  return counts;
}

function countTestTree(
  dir: string,
  depth: number,
  counts: Record<string, number>,
): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    let st: Stats;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      countTestTree(full, depth + 1, counts);
    } else if (st.isFile()) {
      const ext = extname(entry).toLowerCase() || "(no extension)";
      counts[ext] = (counts[ext] || 0) + 1;
    }
  }
}
