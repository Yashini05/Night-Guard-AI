
import { spawn, type ChildProcess } from "node:child_process";
import { performance } from "node:perf_hooks";
import { redactSecrets, redactErrorMessage, stripSecretEnv } from "./redact.js";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface TestRunResult {
  testFile: string | null;
  command: string;
  cwd: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  interrupted: boolean;
  signal: string | null;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
  passed: boolean;
  error: string | null;
}

export interface RepeatedRunResult {
  testFile: string | null;
  command: string;
  cwd: string;
  runs: TestRunResult[];
  totalRuns: number;
  passingRuns: number;
  failingRuns: number;
  timedOutRuns: number;
  interruptedRuns: number;
  potentiallyFlaky: boolean;
  consistentlyPassing: boolean;
  consistentlyFailing: boolean;
  startedAt: string;
  finishedAt: string | null;
  totalDurationMs: number;
}

export interface ExecuteOptions {
  cwd: string;
  timeoutMs?: number;
  repeats?: number;
  signal?: AbortSignal;
  allowlist?: string[];
  shell?: boolean;
}

export interface ExecuteResult {
  results: RepeatedRunResult[];
  totalRuns: number;
  totalPassing: number;
  totalFailing: number;
  totalTimedOut: number;
  totalInterrupted: number;
  potentiallyFlakyCount: number;
  startedAt: string;
  finishedAt: string | null;
  totalDurationMs: number;
}

/* ------------------------------------------------------------------ */
/* Command safety                                                     */
/* ------------------------------------------------------------------ */

const DESTRUCTIVE_KEYWORDS = [
  "rm ",
  "rmdir",
  "del ",
  "erase",
  "format",
  "fdisk",
  "mkfs",
  "shutdown",
  "reboot",
  "halt",
  "init 0",
  "init 6",
  "> /dev/",
  "dd if=",
  ":(){",
  "chmod -R",
  "chown -R",
];

const DEFAULT_ALLOWLIST = [
  "node",
  "npx",
  "npm",
  "python",
  "python3",
  "pytest",
  "jest",
  "vitest",
  "mocha",
  "ava",
  "tsx",
  "tcm",
];

function splitCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];

    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        // Preserve Windows path separators.
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += ch;
  }

  if (quote) {
    throw new Error("Invalid command: unmatched quote.");
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

function extractCommandBinary(command: string): string {
  try {
    const parts = splitCommand(command);
    const binary = parts[0] ?? "";

    const lastSlash = Math.max(
      binary.lastIndexOf("/"),
      binary.lastIndexOf("\\"),
    );

    return lastSlash === -1
      ? binary
      : binary.slice(lastSlash + 1);
  } catch {
    return "";
  }
}

function isDestructive(command: string): boolean {
  const lower = command.toLowerCase();

  return DESTRUCTIVE_KEYWORDS.some((keyword) =>
    lower.includes(keyword.toLowerCase()),
  );
}

function isAllowed(command: string, allowlist: string[]): boolean {
  const binary = extractCommandBinary(command).toLowerCase();

  return allowlist.some(
    (allowed) => allowed.toLowerCase() === binary,
  );
}

/* ------------------------------------------------------------------ */
/* Single test run                                                    */
/* ------------------------------------------------------------------ */

export async function runTest(
  command: string,
  options: ExecuteOptions,
): Promise<TestRunResult> {
  const {
    cwd,
    timeoutMs = 120_000,
    signal,
    allowlist = DEFAULT_ALLOWLIST,
  } = options;

  const startedAt = new Date().toISOString();
  const startTime = performance.now();

  const result: TestRunResult = {
    testFile: null,
    command,
    cwd,
    stdout: "",
    stderr: "",
    exitCode: null,
    timedOut: false,
    interrupted: false,
    signal: null,
    durationMs: 0,
    startedAt,
    finishedAt: null,
    passed: false,
    error: null,
  };

  const finish = (): TestRunResult => {
    result.finishedAt = new Date().toISOString();
    result.durationMs = performance.now() - startTime;

    result.passed =
      result.exitCode === 0 &&
      !result.timedOut &&
      !result.interrupted &&
      result.error === null;

    return result;
  };

  if (!command.trim()) {
    result.error = "Rejected: empty command.";
    return finish();
  }

  if (isDestructive(command)) {
    result.error = "Rejected: command matches a destructive pattern.";
    return finish();
  }

  if (!isAllowed(command, allowlist)) {
    result.error =
      `Rejected: command binary not in allowlist: ${extractCommandBinary(command)}`;
    return finish();
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    result.error = "Invalid timeout. timeoutMs must be greater than zero.";
    return finish();
  }

  if (signal?.aborted) {
    result.interrupted = true;
    result.error = "Execution cancelled before process started.";
    return finish();
  }

  let child: ChildProcess | null = null;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let forceKillHandle: ReturnType<typeof setTimeout> | undefined;

  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  return await new Promise<TestRunResult>((resolve) => {
    let settled = false;

    const cleanup = () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (forceKillHandle) clearTimeout(forceKillHandle);

      signal?.removeEventListener("abort", onAbort);
    };

    const settle = () => {
      if (settled) return;

      settled = true;
      cleanup();

      result.stdout = redactSecrets(Buffer.concat(stdoutChunks).toString("utf8"));
      result.stderr = redactSecrets(Buffer.concat(stderrChunks).toString("utf8"));
      if (result.error !== null) {
        result.error = redactSecrets(result.error);
      }

      resolve(finish());
    };

    const terminate = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        return;
      }

      try {
        child.kill();

        forceKillHandle = setTimeout(() => {
          if (
            child &&
            child.exitCode === null &&
            child.signalCode === null
          ) {
            try {
              child.kill("SIGKILL");
            } catch {
              // Process may already have exited.
            }
          }
        }, 2_000);
      } catch {
        // Process may already have exited.
      }
    };

    const onAbort = () => {
      result.interrupted = true;
      terminate();
    };

    try {
      const parts = splitCommand(command);

      if (parts.length === 0) {
        result.error = "Invalid empty command.";
        settle();
        return;
      }

      const [binary, ...args] = parts;

      const childEnv = stripSecretEnv(process.env);

      child = spawn(binary, args, {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutChunks.push(Buffer.from(chunk));
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        stderrChunks.push(Buffer.from(chunk));
      });

      child.on("error", (error) => {
        result.error = redactErrorMessage(error);
      });

      child.on("close", (code, processSignal) => {
        result.exitCode = code;
        result.signal = processSignal ?? null;
        settle();
      });

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });

        if (signal.aborted) {
          onAbort();
        }
      }

      timeoutHandle = setTimeout(() => {
        result.timedOut = true;
        terminate();
      }, timeoutMs);
    } catch (error) {
      result.error =
        error instanceof Error ? error.message : String(error);

      settle();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Repeated test execution                                            */
/* ------------------------------------------------------------------ */

export async function runTestsRepeatedly(
  command: string,
  options: ExecuteOptions,
): Promise<RepeatedRunResult> {
  const {
    repeats = 1,
    cwd,
    timeoutMs,
    signal,
    allowlist,
  } = options;

  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 100) {
    throw new Error("repeats must be an integer between 1 and 100.");
  }

  const startedAt = new Date().toISOString();
  const startTime = performance.now();

  const runs: TestRunResult[] = [];

  for (let i = 0; i < repeats; i++) {
    if (signal?.aborted) break;

    const run = await runTest(command, {
      cwd,
      timeoutMs,
      signal,
      allowlist,
    });

    runs.push(run);

    // Do not repeat a command that could not start.
    if (
      run.error !== null &&
      run.exitCode === null &&
      run.stdout === "" &&
      run.stderr === ""
    ) {
      break;
    }
  }

  const passingRuns = runs.filter((run) => run.passed).length;
  const timedOutRuns = runs.filter((run) => run.timedOut).length;
  const interruptedRuns = runs.filter((run) => run.interrupted).length;

  const failingRuns = runs.filter(
    (run) =>
      !run.passed &&
      !run.timedOut &&
      !run.interrupted,
  ).length;

  const consistentlyPassing =
    runs.length > 0 && passingRuns === runs.length;

  const consistentlyFailing =
    runs.length > 0 && passingRuns === 0;

  const potentiallyFlaky =
    runs.length >= 2 &&
    passingRuns > 0 &&
    passingRuns < runs.length;

  return {
    testFile: null,
    command,
    cwd,
    runs,
    totalRuns: runs.length,
    passingRuns,
    failingRuns,
    timedOutRuns,
    interruptedRuns,
    potentiallyFlaky,
    consistentlyPassing,
    consistentlyFailing,
    startedAt,
    finishedAt: new Date().toISOString(),
    totalDurationMs: performance.now() - startTime,
  };
}

/* ------------------------------------------------------------------ */
/* Execute multiple test files                                        */
/* ------------------------------------------------------------------ */

function buildFileCommand(
  frameworkCommand: string | null,
  testFile: string,
): string {
  const escapedPath = `"${testFile.replace(/"/g, '\\"')}"`;

  if (!frameworkCommand) {
    return `node --test ${escapedPath}`;
  }

  return `${frameworkCommand} ${escapedPath}`;
}

export async function executeTestFiles(
  testFiles: Array<{ path: string; framework: string }>,
  options: ExecuteOptions & {
    frameworkCommand?: string | null;
  },
): Promise<ExecuteResult> {
  const startedAt = new Date().toISOString();
  const startTime = performance.now();

  const repeatedResults: RepeatedRunResult[] = [];

  for (const testFile of testFiles) {
    if (options.signal?.aborted) break;

    const command = buildFileCommand(
      options.frameworkCommand ?? null,
      testFile.path,
    );

    const repeated = await runTestsRepeatedly(command, {
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
      repeats: options.repeats,
      signal: options.signal,
      allowlist: options.allowlist,
    });

    repeatedResults.push({
      ...repeated,
      testFile: testFile.path,
    });
  }

  return {
    results: repeatedResults,

    totalRuns: repeatedResults.reduce(
      (sum, result) => sum + result.totalRuns,
      0,
    ),

    totalPassing: repeatedResults.reduce(
      (sum, result) => sum + result.passingRuns,
      0,
    ),

    totalFailing: repeatedResults.reduce(
      (sum, result) => sum + result.failingRuns,
      0,
    ),

    totalTimedOut: repeatedResults.reduce(
      (sum, result) => sum + result.timedOutRuns,
      0,
    ),

    totalInterrupted: repeatedResults.reduce(
      (sum, result) => sum + result.interruptedRuns,
      0,
    ),

    potentiallyFlakyCount: repeatedResults.filter(
      (result) => result.potentiallyFlaky,
    ).length,

    startedAt,
    finishedAt: new Date().toISOString(),
    totalDurationMs: performance.now() - startTime,
  };
}
