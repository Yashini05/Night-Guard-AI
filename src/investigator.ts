
import {
  existsSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import {
  extname,
  isAbsolute,
  relative,
  resolve,
  dirname,
  basename,
  join,
} from "node:path";

import type {
  FailureFingerprint,
  FailureEvidence,
} from "./fingerprint.js";
import { EvidenceStore } from "./store.js";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface SourceContext {
  file: string;
  language: string;
  lineStart: number;
  lineEnd: number;
  content: string;
  relevance: string[];
}

export interface RootCauseHypothesis {
  title: string;
  explanation: string;
  confidence: "low" | "medium";
  supportingEvidence: string[];
  recommendedInvestigation: string;
}

export interface InvestigationFinding {
  fingerprint: string;
  category: string;
  status: "investigated" | "insufficient_evidence";
  summary: string;
  failureCount: number;
  affectedTests: string[];
  evidence: {
    messages: string[];
    stackTraces: string[];
    exitCodes: Array<number | null>;
    durationsMs: number[];
  };
  sourceContext: SourceContext[];
  hypotheses: RootCauseHypothesis[];
  recommendedActions: string[];
  limitations: string[];
  investigatedAt: string;
}

export interface InvestigationResult {
  repository: string;
  totalFailures: number;
  investigated: number;
  insufficientEvidence: number;
  findings: InvestigationFinding[];
  createdAt: string;
}

export interface InvestigatorOptions {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxLinesPerFile?: number;
}

interface FileCandidate {
  path: string;
  line?: number;
  relevance: string[];
}

/* ------------------------------------------------------------------ */
/* Configuration                                                      */
/* ------------------------------------------------------------------ */

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".java",
  ".go",
  ".rs",
  ".cs",
  ".php",
  ".rb",
]);

const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  ".turbo",
  ".nightguard",
]);

const DEFAULT_OPTIONS: Required<InvestigatorOptions> = {
  maxFiles: 12,
  maxFileBytes: 24_000,
  maxTotalBytes: 120_000,
  maxLinesPerFile: 160,
};

/* ------------------------------------------------------------------ */
/* Safe repository paths                                              */
/* ------------------------------------------------------------------ */

function isInsideRepository(repoPath: string, filePath: string): boolean {
  const rel = relative(repoPath, filePath);

  return (
    rel !== "" &&
    !rel.startsWith("..") &&
    !isAbsolute(rel)
  );
}

function resolveRepositoryFile(
  repoPath: string,
  candidate: string,
): string | null {
  const cleaned = candidate
    .replace(/^file:\/\//, "")
    .replace(/^["']|["']$/g, "")
    .trim();

  if (!cleaned || cleaned.includes("<path>")) {
    return null;
  }

  const absolute = isAbsolute(cleaned)
    ? resolve(cleaned)
    : resolve(repoPath, cleaned);

  try {
    if (!existsSync(absolute)) return null;

    const real = realpathSync(absolute);
    const realRepo = realpathSync(repoPath);

    if (!isInsideRepository(realRepo, real)) {
      return null;
    }

    if (!SOURCE_EXTENSIONS.has(extname(real).toLowerCase())) {
      return null;
    }

    return real;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Extract file references from actual failure output                 */
/* ------------------------------------------------------------------ */

const STACK_EXTENSIONS = [
  ".tsx",
  ".jsx",
  ".mjs",
  ".cjs",
  ".java",
  ".php",
  ".ts",
  ".js",
  ".py",
  ".go",
  ".rs",
  ".cs",
  ".rb",
];

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function parseLineNumberAfter(segment: string, offset: number): number | undefined {
  if (offset >= segment.length || segment.charCodeAt(offset) !== 58) return undefined;
  let end = offset + 1;
  while (end < segment.length && isDigit(segment.charCodeAt(end))) end += 1;
  if (end === offset + 1) return undefined;
  return Number(segment.slice(offset + 1, end));
}

function extractStackLocations(
  raw: string,
  repoPath: string,
): FileCandidate[] {
  const candidates: FileCandidate[] = [];
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    let idx = 0;
    while (idx < line.length) {
      const ch = line.charCodeAt(idx);
      const isWinStart =
        isAsciiLetter(ch) &&
        idx + 2 < line.length &&
        line.charCodeAt(idx + 1) === 58 &&
        line.charCodeAt(idx + 2) === 92;
      const isPosixStart = ch === 47;

      if (!isWinStart && !isPosixStart) {
        idx += 1;
        continue;
      }

      // Stop at quote / angle-bracket delimiters (matching original [^\r\n"'<>]).
      let end = idx;
      while (end < line.length) {
        const c = line.charCodeAt(end);
        if (c === 34 || c === 39 || c === 60 || c === 62) break;
        end += 1;
      }

      const segment = line.slice(idx, end);
      const lower = segment.toLowerCase();
      let searchFrom = 0;
      let matched = false;

      while (searchFrom < lower.length) {
        const dotIdx = lower.indexOf(".", searchFrom);
        if (dotIdx === -1) break;

        for (const ext of STACK_EXTENSIONS) {
          if (!lower.startsWith(ext, dotIdx)) continue;
          const afterExt = dotIdx + ext.length;
          const rawPath = segment.slice(0, afterExt);
          const file = resolveRepositoryFile(repoPath, rawPath);
          if (file) {
            const lineNum = parseLineNumberAfter(segment, afterExt);
            candidates.push({
              path: file,
              line: lineNum,
              relevance: ["Referenced by failure output or stack trace"],
            });
            matched = true;
            break;
          }
        }
        if (matched) break;
        searchFrom = dotIdx + 1;
      }

      idx = matched ? end : idx + 1;
    }
  }

  return candidates;
}

/* ------------------------------------------------------------------ */
/* Test import discovery                                               */
/* ------------------------------------------------------------------ */

function resolveImport(
  repoPath: string,
  importer: string,
  specifier: string,
): string | null {
  if (!specifier.startsWith(".")) return null;

  const base = resolve(dirname(importer), specifier);
  const candidates: string[] = [base];

  // Support TypeScript NodeNext imports where .js/.mjs/.cjs points to .ts/.tsx/.mts/.cts.
  if (/\.(?:js|jsx)$/i.test(base)) {
    const stem = base.replace(/\.(?:js|jsx)$/i, "");
    candidates.push(`${stem}.ts`, `${stem}.tsx`);
  } else if (/\.mjs$/i.test(base)) {
    candidates.push(`${base.replace(/\.mjs$/i, "")}.mts`);
  } else if (/\.cjs$/i.test(base)) {
    candidates.push(`${base.replace(/\.cjs$/i, "")}.cts`);
  }

  candidates.push(
    ...Array.from(SOURCE_EXTENSIONS).map((ext) => base + ext),
    ...Array.from(SOURCE_EXTENSIONS).map((ext) => join(base, "index" + ext)),
  );

  for (const candidate of candidates) {
    const resolved = resolveRepositoryFile(repoPath, candidate);
    if (resolved) return resolved;
  }

  return null;
}

function extractImportedFiles(
  repoPath: string,
  testFile: string,
): FileCandidate[] {
  let content: string;

  try {
    content = readFileSync(testFile, "utf8");
  } catch {
    return [];
  }

  const candidates: FileCandidate[] = [];

  const importPatterns = [
    /\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s+["']([^"']+)["']/g,
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
  ];

  for (const pattern of importPatterns) {
    for (const match of content.matchAll(pattern)) {
      const resolved = resolveImport(repoPath, testFile, match[1]);

      if (!resolved || resolved === testFile) continue;

      candidates.push({
        path: resolved,
        relevance: [`Imported by test file ${basename(testFile)}`],
      });
    }
  }

  return candidates;
}

/* ------------------------------------------------------------------ */
/* Candidate collection                                               */
/* ------------------------------------------------------------------ */

function collectCandidates(
  repoPath: string,
  fingerprint: FailureFingerprint,
): FileCandidate[] {
  const candidates = new Map<string, FileCandidate>();

  const add = (candidate: FileCandidate) => {
    const existing = candidates.get(candidate.path);

    if (existing) {
      existing.relevance.push(...candidate.relevance);
      existing.line ??= candidate.line;
    } else {
      candidates.set(candidate.path, candidate);
    }
  };

  for (const testFile of fingerprint.testFiles) {
    const resolved = resolveRepositoryFile(repoPath, testFile);

    if (!resolved) continue;

    add({
      path: resolved,
      relevance: ["Associated with failing test"],
    });

    for (const imported of extractImportedFiles(repoPath, resolved)) {
      add(imported);
    }
  }

  for (const item of fingerprint.evidence) {
    const raw = [
      item.stderr,
      item.stdout,
      item.stack,
    ].join("\n");

    for (const candidate of extractStackLocations(raw, repoPath)) {
      add(candidate);
    }
  }

  return [...candidates.values()];
}

/* ------------------------------------------------------------------ */
/* Source inspection                                                  */
/* ------------------------------------------------------------------ */

function inspectSource(
  repoPath: string,
  candidate: FileCandidate,
  options: Required<InvestigatorOptions>,
  remainingBytes: number,
): SourceContext | null {
  try {
    const size = readFileSync(candidate.path);

    if (
      size.byteLength === 0 ||
      size.byteLength > options.maxFileBytes ||
      size.byteLength > remainingBytes
    ) {
      return null;
    }

    const content = size.toString("utf8");
    const lines = content.split(/\r?\n/);

    let start = 0;
    let end = Math.min(lines.length, options.maxLinesPerFile);

    if (candidate.line && candidate.line > 0) {
      const index = candidate.line - 1;
      const half = Math.floor(options.maxLinesPerFile / 2);

      start = Math.max(0, index - half);
      end = Math.min(lines.length, start + options.maxLinesPerFile);
      start = Math.max(0, end - options.maxLinesPerFile);
    }

    return {
      file: relative(repoPath, candidate.path).replace(/\\/g, "/"),
      language: extname(candidate.path).slice(1),
      lineStart: start + 1,
      lineEnd: end,
      content: lines.slice(start, end)
        .map((line, index) => `${start + index + 1}: ${line}`)
        .join("\n"),
      relevance: [...new Set(candidate.relevance)],
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Evidence-based hypotheses                                           */
/* ------------------------------------------------------------------ */

function buildHypotheses(
  fingerprint: FailureFingerprint,
): RootCauseHypothesis[] {
  const message = fingerprint.representativeMessage.toLowerCase();
  const category = fingerprint.category.toLowerCase();
  const hypotheses: RootCauseHypothesis[] = [];

  const add = (
    title: string,
    explanation: string,
    supportingEvidence: string[],
    recommendedInvestigation: string,
  ) => {
    hypotheses.push({
      title,
      explanation,
      confidence: "low",
      supportingEvidence,
      recommendedInvestigation,
    });
  };

  if (
    category.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("timeout")
  ) {
    add(
      "Execution exceeded its time limit",
      "The failure contains timeout-related evidence. Possible causes include slow execution, blocked asynchronous work, resource contention, or an insufficient timeout.",
      [
        fingerprint.representativeMessage,
        `Failure count: ${fingerprint.failureCount}`,
      ],
      "Inspect asynchronous operations, external dependencies, and execution duration across repeated runs.",
    );
  }

  if (
    category.includes("assertion") ||
    message.includes("expected") ||
    message.includes("assert")
  ) {
    add(
      "An expected value did not match the observed result",
      "The failure appears assertion-related. The underlying cause may be incorrect application behavior, stale test expectations, or nondeterministic test data.",
      [fingerprint.representativeMessage],
      "Compare the assertion, actual value, test setup, and application code before proposing a change.",
    );
  }

  if (
    category.includes("type") ||
    message.includes("undefined") ||
    message.includes("null") ||
    message.includes("not a function")
  ) {
    add(
      "Unexpected value or type encountered",
      "The failure suggests an unexpected value, missing property, or incompatible operation.",
      [fingerprint.representativeMessage],
      "Inspect the failing expression, its input values, and the code paths that construct those values.",
    );
  }

  if (
    category.includes("permission") ||
    message.includes("permission denied") ||
    message.includes("eacces")
  ) {
    add(
      "A filesystem or process permission may be blocking execution",
      "The failure contains permission-related evidence.",
      [fingerprint.representativeMessage],
      "Inspect the affected path, process permissions, and file ownership. Avoid changing permissions automatically.",
    );
  }

  if (
    category.includes("modulenotfound") ||
    message.includes("cannot find module") ||
    message.includes("module not found")
  ) {
    add(
      "A module could not be resolved",
      "The failure indicates a module-resolution problem. Possible causes include missing dependencies, incorrect import paths, or build configuration.",
      [fingerprint.representativeMessage],
      "Inspect the import statement, package manifest, dependency installation, and module resolution configuration.",
    );
  }

  if (
    category.includes("addressinuse") ||
    message.includes("address already in use")
  ) {
    add(
      "A network port may already be occupied",
      "The failure indicates that a requested network address may be unavailable.",
      [fingerprint.representativeMessage],
      "Inspect test server startup and teardown, port allocation, and parallel test execution.",
    );
  }

  if (hypotheses.length === 0) {
    add(
      "Unclassified failure requires manual investigation",
      "The available failure evidence does not match a known diagnostic pattern. No specific root cause can safely be inferred.",
      [
        fingerprint.representativeMessage || "No failure message available",
        `Error category: ${fingerprint.category}`,
      ],
      "Inspect the source context and complete execution output before assigning a root cause.",
    );
  }

  return hypotheses;
}

/* ------------------------------------------------------------------ */
/* Investigation                                                       */
/* ------------------------------------------------------------------ */

function investigateOne(
  repoPath: string,
  fingerprint: FailureFingerprint,
  options: Required<InvestigatorOptions>,
): InvestigationFinding {
  const candidates = collectCandidates(repoPath, fingerprint)
    .slice(0, options.maxFiles);

  const sourceContext: SourceContext[] = [];
  let remainingBytes = options.maxTotalBytes;

  for (const candidate of candidates) {
    const context = inspectSource(
      repoPath,
      candidate,
      options,
      remainingBytes,
    );

    if (!context) continue;

    remainingBytes -= Buffer.byteLength(context.content, "utf8");
    sourceContext.push(context);
  }

  const hypotheses = buildHypotheses(fingerprint);

  const limitations: string[] = [
    "Root-cause hypotheses are heuristic, not confirmed diagnoses.",
    "No source files were modified during investigation.",
    "No repair has been applied or verified.",
  ];

  if (sourceContext.length === 0) {
    limitations.push(
      "No associated source files could be safely inspected. Check repository-relative test paths and stack-trace locations.",
    );
  }

  if (fingerprint.failureCount === 1) {
    limitations.push(
      "Only one matching failure was recorded. More executions may be needed to establish a reproducible pattern.",
    );
  }

  return {
    fingerprint: fingerprint.fingerprint,
    category: fingerprint.category,
    status: sourceContext.length > 0
      ? "investigated"
      : "insufficient_evidence",
    summary:
      sourceContext.length > 0
        ? `Inspected ${sourceContext.length} source file(s) associated with ${fingerprint.failureCount} matching failure(s).`
        : "Failure evidence was collected, but relevant source files could not be inspected.",
    failureCount: fingerprint.failureCount,
    affectedTests: fingerprint.testFiles,
    evidence: {
      messages: [
        ...new Set(
          fingerprint.evidence
            .map((entry) => entry.message)
            .filter(Boolean),
        ),
      ].slice(0, 10),
      stackTraces: [
        ...new Set(
          fingerprint.evidence
            .map((entry) => entry.stack)
            .filter(Boolean),
        ),
      ].slice(0, 10),
      exitCodes: fingerprint.evidence.map(
        (entry) => entry.exitCode,
      ),
      durationsMs: fingerprint.evidence.map(
        (entry) => entry.durationMs,
      ),
    },
    sourceContext,
    hypotheses,
    recommendedActions: hypotheses.map(
      (hypothesis) => hypothesis.recommendedInvestigation,
    ),
    limitations,
    investigatedAt: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

/**
 * Investigate recorded failures without modifying repository files.
 *
 * Findings are persisted in the existing investigations table.
 */
export function investigateFailures(
  repoPath: string,
  runId: number,
  fingerprints: FailureFingerprint[],
  store: EvidenceStore,
  options: InvestigatorOptions = {},
): InvestigationResult {
  const absoluteRepo = realpathSync(resolve(repoPath));

  const config = {
    ...DEFAULT_OPTIONS,
    ...options,
  };

  if (
    config.maxFiles < 1 ||
    config.maxFileBytes < 1 ||
    config.maxTotalBytes < 1 ||
    config.maxLinesPerFile < 1
  ) {
    throw new Error("Investigator limits must be positive numbers.");
  }

  const findings: InvestigationFinding[] = [];

  for (const fingerprint of fingerprints) {
    const finding = investigateOne(
      absoluteRepo,
      fingerprint,
      config,
    );

    store.saveInvestigation(
      runId,
      fingerprint.fingerprint,
      finding.status,
      finding,
    );

    findings.push(finding);
  }

  const investigated = findings.filter(
    (finding) => finding.status === "investigated",
  ).length;

  return {
    repository: absoluteRepo,
    totalFailures: fingerprints.length,
    investigated,
    insufficientEvidence: findings.length - investigated,
    findings,
    createdAt: new Date().toISOString(),
  };
}
