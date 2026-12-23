
import crypto from "node:crypto";
import type { TestRunResult } from "./executor.js";
import type { RepeatedRunResult } from "./executor.js";

/**
 * Failure fingerprinting for NightGuard AI.
 *
 * Normalizes error messages and stack traces, groups similar failures using
 * stable hashes, and records test name, error category, fingerprint and
 * evidence. Unrelated failures are not merged.
 */

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface FailureFingerprint {
  fingerprint: string;
  category: string;
  representativeMessage: string;
  representativeStack: string;
  testFiles: string[];
  failureCount: number;
  exampleEvidence: FailureEvidence;
  evidence: FailureEvidence[];
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface FailureEvidence {
  testFile: string | null;
  runIndex: number;
  exitCode: number | null;
  signal: string | null;
  message: string;
  stack: string;
  category: string;
  fingerprint: string;
  stdout: string;
  stderr: string;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
}

/* ------------------------------------------------------------------ */
/* Normalization                                                      */
/* ------------------------------------------------------------------ */

const KNOWN_ERROR_TYPES = [
  "AssertionError",
  "TypeError",
  "ReferenceError",
  "SyntaxError",
  "RangeError",
  "Error",
  "TimeoutError",
  "ExpectationError",
  "ComparisonFailure",
];

function normalizeStack(stack: string): string {
  if (!stack) return "";

  const lines = stack.split("\n").map((originalLine) => {
    let line = originalLine.trim();

    // Keep the function name but remove the location in parentheses.
    const parenIdx = line.lastIndexOf("(");
    if (parenIdx !== -1) {
      line = line.slice(0, parenIdx).trimEnd();
    }

    // Remove Windows and Unix file paths.
    line = line.replace(/[A-Za-z]:\\[^\s)]+/g, "<path>");
    line = line.replace(/\/[^\s)]+/g, "<path>");

    // Remove trailing line and column numbers.
    line = line.replace(/:\d+:\d+$/g, "");

    return line.trim();
  });

  const deduped: string[] = [];

  for (const line of lines) {
    if (line === "") continue;

    if (deduped.length === 0 || deduped[deduped.length - 1] !== line) {
      deduped.push(line);
    }
  }

  return deduped.slice(0, 8).join(" | ");
}

function replaceVersionStrings(input: string): string {
  const isDigit = (code: number) => code >= 48 && code <= 57;
  let result = "";
  let i = 0;

  while (i < input.length) {
    if (!isDigit(input.charCodeAt(i))) {
      result += input[i];
      i += 1;
      continue;
    }

    let j = i;
    while (j < input.length && isDigit(input.charCodeAt(j))) j += 1;
    if (j < input.length && input.charCodeAt(j) === 46 && j + 1 < input.length && isDigit(input.charCodeAt(j + 1))) {
      let k = j + 1;
      while (k < input.length && isDigit(input.charCodeAt(k))) k += 1;
      if (k < input.length && input.charCodeAt(k) === 46 && k + 1 < input.length && isDigit(input.charCodeAt(k + 1))) {
        let m = k + 1;
        while (m < input.length && isDigit(input.charCodeAt(m))) m += 1;
        result += "<version>";
        i = m;
        continue;
      }
    }

    result += input.slice(i, j);
    i = j;
  }

  return result;
}

function normalizeMessage(message: string): string {
  if (!message) return "";

  const normalized = message
    .replace(/(?:[A-Za-z]:\\|\/)[^\s)]+/g, "<path>")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/g, "<timestamp>")
    .replace(/duration_ms\s+\d+(?:\.\d+)?/gi, "duration_ms <duration>")
    .replace(/\b\d+(?:\.\d+)?\s*ms\b/gi, "<duration>");

  return replaceVersionStrings(normalized)
    .replace(/0x[0-9a-fA-F]+/g, "<address>")
    .replace(/\b\d+\b/g, "<number>")
    .replace(/\s+/g, " ")
    .trim();
}

function categorizeError(message: string, stack: string): string {
  const text = (message + "\n" + stack).toLowerCase();

  for (const errType of KNOWN_ERROR_TYPES) {
    if (text.includes(errType.toLowerCase())) {
      return errType;
    }
  }

  if (text.includes("timeout") || text.includes("etimedout")) {
    return "Timeout";
  }

  if (text.includes("enotfound") || text.includes("not found")) {
    return "NotFound";
  }

  if (text.includes("eacces") || text.includes("permission")) {
    return "Permission";
  }

  if (text.includes("eaddrinuse") || text.includes("address in use")) {
    return "AddressInUse";
  }

  if (
    text.includes("cannot find module") ||
    text.includes("module not found")
  ) {
    return "ModuleNotFound";
  }

  if (text.includes("syntax") || text.includes("unexpected")) {
    return "SyntaxError";
  }

  if (
    text.includes("assertion") ||
    text.includes("expected") ||
    text.includes("to equal")
  ) {
    return "AssertionError";
  }

  if (text.includes("reference") || text.includes("is not defined")) {
    return "ReferenceError";
  }

  if (
    text.includes("type") ||
    text.includes("is not a function") ||
    text.includes("cannot read")
  ) {
    return "TypeError";
  }

  return "Unknown";
}

/* ------------------------------------------------------------------ */
/* Fingerprint computation                                            */
/* ------------------------------------------------------------------ */

function computeFingerprint(
  category: string,
  normalizedMessage: string,
  normalizedStack: string,
): string {
  const input = `${category}::${normalizedMessage}::${normalizedStack}`;

  return crypto
    .createHash("sha256")
    .update(input)
    .digest("hex")
    .slice(0, 16);
}

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

export function extractEvidence(
  run: TestRunResult,
  testFile: string | null,
  runIndex: number,
): FailureEvidence {
  const rawMessage = run.stderr || run.stdout || run.error || "";

  const message = normalizeMessage(rawMessage);
  const stack = normalizeStack(rawMessage);
  const category = categorizeError(rawMessage, stack);
  const fingerprint = computeFingerprint(category, message, stack);

  return {
    testFile,
    runIndex,
    exitCode: run.exitCode,
    signal: run.signal,
    message,
    stack,
    category,
    fingerprint,
    stdout: run.stdout,
    stderr: run.stderr,
    durationMs: run.durationMs,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
  };
}

export function groupFailures(
  runs: Array<{
    run: TestRunResult;
    testFile: string | null;
    runIndex: number;
  }>,
): FailureFingerprint[] {
  const groups = new Map<string, FailureEvidence[]>();

  for (const { run, testFile, runIndex } of runs) {
    if (
      run.passed &&
      !run.timedOut &&
      !run.interrupted &&
      !run.error &&
      run.exitCode === 0
    ) {
      continue;
    }

    const evidence = extractEvidence(run, testFile, runIndex);
    const existing = groups.get(evidence.fingerprint);

    if (existing) {
      existing.push(evidence);
    } else {
      groups.set(evidence.fingerprint, [evidence]);
    }
  }

  const fingerprints: FailureFingerprint[] = [];

  for (const [fingerprint, evidence] of groups) {
    const rep = evidence[0];

    fingerprints.push({
      fingerprint,
      category: rep.category,
      representativeMessage: rep.message,
      representativeStack: rep.stack,
      testFiles: [
        ...new Set(
          evidence
            .map((entry) => entry.testFile)
            .filter((file): file is string => file !== null),
        ),
      ],
      failureCount: evidence.length,
      exampleEvidence: rep,
      evidence,
      firstSeenAt: rep.startedAt,
      lastSeenAt:
        evidence[evidence.length - 1].finishedAt ?? rep.startedAt,
    });
  }

  fingerprints.sort(
    (a, b) =>
      b.failureCount - a.failureCount ||
      a.firstSeenAt.localeCompare(b.firstSeenAt),
  );

  return fingerprints;
}

export function groupFailuresFromResults(
  results: RepeatedRunResult[],
): FailureFingerprint[] {
  const runs: Array<{
    run: TestRunResult;
    testFile: string | null;
    runIndex: number;
  }> = [];

  for (const result of results) {
    for (let i = 0; i < result.runs.length; i++) {
      runs.push({
        run: result.runs[i],
        testFile: result.testFile,
        runIndex: i,
      });
    }
  }

  return groupFailures(runs);
}
