
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { spawn } from "node:child_process";

import { EvidenceStore } from "./store.js";
import { redactSecrets, redactErrorMessage, stripSecretEnv } from "./redact.js";

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface RepairProposal {
  title: string;
  description: string;
  targetFile: string;
  originalContent: string;
  replacementContent: string;
  reason: string;
  fingerprint: string;
  verificationCommand: string;
}

export interface StoredRepairProposal {
  id: number;
  runId: number;
  fingerprint: string;
  status: string;
  proposal: RepairProposal;
}

export interface RepairOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  repeats?: number;
  signal?: AbortSignal;
}

export interface VerificationResult {
  passed: boolean;
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  interrupted?: boolean;
  command: string;
}

export interface RepairOutcome {
  proposalId: number;
  status:
    | "applied_and_verified"
    | "verification_failed_rolled_back"
    | "application_failed"
    | "verification_failed_rollback_failed";
  file: string;
  verification: VerificationResult | null;
  verificationRuns: VerificationResult[];
  repeatsRequested: number;
  rolledBack: boolean;
  message: string;
  completedAt: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function assertInsideRepository(
  repoPath: string,
  filePath: string,
): string {
  const absolute = resolve(repoPath, filePath);
  const rel = relative(repoPath, absolute);

  if (
    !rel ||
    rel.startsWith("..") ||
    isAbsolute(rel)
  ) {
    throw new Error("Repair target must be inside the repository.");
  }

  return absolute;
}

function atomicWrite(filePath: string, content: string): void {
  const directory = dirname(filePath);

  mkdirSync(directory, { recursive: true });

  const temporary = `${filePath}.nightguard-${randomUUID()}.tmp`;

  try {
    writeFileSync(temporary, content, "utf8");
    renameSync(temporary, filePath);
  } catch (error) {
    try {
      if (existsSync(temporary)) unlinkSync(temporary);
    } catch {
      // Preserve original error.
    }

    throw error;
  }
}

function limitOutput(value: string, maxBytes: number): string {
  const buffer = Buffer.from(value, "utf8");

  if (buffer.byteLength <= maxBytes) return value;

  return buffer.subarray(0, maxBytes).toString("utf8")
    + "\n[NightGuard: output truncated]";
}

function isTestFilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  return (
    normalized.includes("/__tests__/") ||
    normalized.includes("/test/") ||
    normalized.includes("/tests/") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(normalized) ||
    /(?:^|\/)test_[^/]+\.py$/.test(normalized) ||
    /_test\.py$/.test(normalized)
  );
}

/**
 * Builds a targeted verification command covering only the recorded
 * failing test file(s). Returns null when no valid in-repository test
 * file can be verified so callers never silently widen scope.
 */
export function buildTargetedVerificationCommand(
  repoPath: string,
  testFiles: string[],
  frameworkCommand?: string | null,
): string | null {
  const absoluteRepo = resolve(repoPath);
  const validFiles = [...new Set(testFiles)]
    .filter((file) => typeof file === "string" && file.trim().length > 0)
    .map((file) => resolve(absoluteRepo, file))
    .filter((file) => {
      const rel = relative(absoluteRepo, file);
      return Boolean(rel && !rel.startsWith("..") && !isAbsolute(rel));
    })
    .filter((file) => existsSync(file) && isTestFilePath(file));

  if (validFiles.length === 0) {
    return null;
  }

  const command = frameworkCommand?.trim() || "node --test";
  const fileArguments = validFiles.map((file) => {
    const rel = relative(absoluteRepo, file).replace(/\\/g, "/");
    return `"${rel.replace(/"/g, '\\"')}"`;
  });

  const separator = /^npm(?:\.cmd)?\s+test\b/i.test(command) ? " -- " : " ";
  return `${command}${separator}${fileArguments.join(" ")}`;
}

/* ------------------------------------------------------------------ */
/* Verification                                                       */
/* ------------------------------------------------------------------ */

const VERIFICATION_ALLOWLIST = new Set([
  "node",
  "npm",
  "npx",
  "pnpm",
  "python",
  "python3",
  "pytest",
  "jest",
  "vitest",
  "mocha",
  "ava",
  "tsx",
]);

const VERIFICATION_DESTRUCTIVE_KEYWORDS = [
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
  "> /dev/",
  "dd if=",
  ":(){",
  "chmod -r",
  "chown -r",
];

function splitVerificationCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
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
    throw new Error("Invalid verification command: unmatched quote.");
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function validateVerificationCommand(command: string): { ok: true; parts: string[] } | { ok: false; reason: string } {
  const trimmed = command.trim();
  if (!trimmed) {
    return { ok: false, reason: "Verification rejected: empty command." };
  }
  if (/[;&|`$<>\r\n]/.test(command)) {
    return { ok: false, reason: "Verification rejected: command contains disallowed shell metacharacters." };
  }
  const lower = trimmed.toLowerCase();
  if (VERIFICATION_DESTRUCTIVE_KEYWORDS.some((kw) => lower.includes(kw))) {
    return { ok: false, reason: "Verification rejected: command matches a destructive pattern." };
  }
  let parts: string[];
  try {
    parts = splitVerificationCommand(trimmed);
  } catch (err) {
    return { ok: false, reason: redactErrorMessage(err) };
  }
  if (parts.length === 0) {
    return { ok: false, reason: "Verification rejected: empty command." };
  }
  const rawBinary = parts[0];
  const lastSlash = Math.max(rawBinary.lastIndexOf("/"), rawBinary.lastIndexOf("\\"));
  const binaryName = (lastSlash === -1 ? rawBinary : rawBinary.slice(lastSlash + 1)).toLowerCase();
  if (!VERIFICATION_ALLOWLIST.has(binaryName)) {
    return { ok: false, reason: `Verification rejected: binary "${binaryName}" is not in allowlist.` };
  }
  return { ok: true, parts };
}

function runVerification(
  repoPath: string,
  command: string,
  timeoutMs: number,
  maxOutputBytes: number,
  signal?: AbortSignal,
): Promise<VerificationResult> {
  return new Promise((resolveResult) => {
    const started = Date.now();
    const safeCommand = redactSecrets(command);

    if (signal?.aborted) {
      resolveResult({
        passed: false,
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "Verification interrupted before starting.",
        durationMs: 0,
        timedOut: false,
        interrupted: true,
        command: safeCommand,
      });
      return;
    }

    const check = validateVerificationCommand(command);
    if (!check.ok) {
      resolveResult({
        passed: false,
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: check.reason,
        durationMs: 0,
        timedOut: false,
        interrupted: false,
        command: safeCommand,
      });
      return;
    }

    const [cmd, ...args] = check.parts;
    const childEnv = stripSecretEnv(process.env);
    const nodeDir = dirname(process.execPath);
    const npmCliJs = join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js");
    const npxCliJs = join(nodeDir, "node_modules", "npx", "bin", "npx-cli.js");
    const lowerCmd = cmd.toLowerCase();

    let child;
    if (lowerCmd === "node") {
      child = spawn(process.execPath, args, {
        cwd: repoPath,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    } else if (process.platform === "win32" && lowerCmd === "npm" && existsSync(npmCliJs)) {
      child = spawn(process.execPath, [npmCliJs, ...args], {
        cwd: repoPath,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    } else if (process.platform === "win32" && lowerCmd === "npx" && existsSync(npxCliJs)) {
      child = spawn(process.execPath, [npxCliJs, ...args], {
        cwd: repoPath,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    } else if (process.platform === "win32" && (lowerCmd === "npm" || lowerCmd === "npx" || lowerCmd === "pnpm")) {
      // Single string command (no args array) avoids DEP0190 after strict validation.
      child = spawn(command, {
        cwd: repoPath,
        shell: true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    } else {
      child = spawn(cmd, args, {
        cwd: repoPath,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv,
      });
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let interrupted = false;
    let settled = false;

    const append = (current: string, chunk: Buffer): string => {
      return limitOutput(
        current + chunk.toString("utf8"),
        maxOutputBytes,
      );
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });

    const onAbort = () => {
      interrupted = true;
      try {
        child.kill();
      } catch {
        // Process may already have exited.
      }
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // Process may already have exited.
      }
    }, timeoutMs);

    const finish = (
      exitCode: number | null,
      processSignal: string | null,
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);

      resolveResult({
        passed: exitCode === 0 && !timedOut && !interrupted,
        exitCode,
        signal: processSignal,
        stdout: redactSecrets(stdout),
        stderr: redactSecrets(stderr),
        durationMs: Date.now() - started,
        timedOut,
        interrupted,
        command: safeCommand,
      });
    };

    child.once("error", (error) => {
      stderr += `\n${redactErrorMessage(error)}`;
      finish(null, null);
    });

    child.once("close", (code, processSignal) => {
      finish(code, processSignal);
    });
  });
}

/* ------------------------------------------------------------------ */
/* Proposal creation                                                   */
/* ------------------------------------------------------------------ */

/**
 * Save an exact replacement proposal.
 *
 * The replacement must contain the exact original content as a
 * precondition. No automatic code generation or fuzzy replacement.
 */
export function createRepairProposal(
  repoPath: string,
  runId: number,
  proposal: RepairProposal,
  store: EvidenceStore,
): number {
  const absoluteRepo = resolve(repoPath);
  const target = assertInsideRepository(
    absoluteRepo,
    proposal.targetFile,
  );

  if (!existsSync(target)) {
    throw new Error("Repair target does not exist.");
  }

  if (!proposal.fingerprint.trim()) {
    throw new Error("A failure fingerprint is required.");
  }

  if (!proposal.title.trim() || !proposal.reason.trim()) {
    throw new Error("Proposal title and reason are required.");
  }

  if (!proposal.verificationCommand.trim()) {
    throw new Error("A real verification command is required.");
  }

  const current = readFileSync(target, "utf8");

  if (current !== proposal.originalContent) {
    throw new Error(
      "Proposal rejected: original content does not match the current file.",
    );
  }

  if (
    proposal.replacementContent === proposal.originalContent
  ) {
    throw new Error("Replacement does not change the file.");
  }

  if (
    proposal.replacementContent.length === 0
  ) {
    throw new Error("Empty replacement files are not permitted.");
  }

  const proposalToSave = {
    ...proposal,
    targetFile: relative(absoluteRepo, target),
    originalHash: sha256(current),
    replacementHash: sha256(proposal.replacementContent),
    createdAt: new Date().toISOString(),
  };

  return store.saveRepairProposal(
    runId,
    proposal.fingerprint,
    proposalToSave,
    "pending_review",
  );
}

/* ------------------------------------------------------------------ */
/* Approval                                                            */
/* ------------------------------------------------------------------ */

export function approveRepairProposal(
  proposalId: number,
  store: EvidenceStore,
): void {
  store.reviewRepairProposal(proposalId, true);
}

export function rejectRepairProposal(
  proposalId: number,
  store: EvidenceStore,
): void {
  store.reviewRepairProposal(proposalId, false);
}

/* ------------------------------------------------------------------ */
/* Apply and verify                                                    */
/* ------------------------------------------------------------------ */

/**
 * Apply an explicitly approved proposal.
 *
 * The original file is preserved in memory and written back if
 * verification fails. A rollback failure is reported separately.
 */
export async function applyApprovedRepair(
  repoPath: string,
  runId: number,
  proposalId: number,
  proposal: RepairProposal,
  store: EvidenceStore,
  options: RepairOptions = {},
): Promise<RepairOutcome> {
  if (!store.isRepairProposalApproved(proposalId)) {
    throw new Error(
      "Repair cannot be applied: proposal has not been approved.",
    );
  }

  const absoluteRepo = resolve(repoPath);
  const target = assertInsideRepository(
    absoluteRepo,
    proposal.targetFile,
  );

  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxOutputBytes = options.maxOutputBytes ?? 50_000;
  const repeats = options.repeats ?? 3;

  if (timeoutMs < 1 || maxOutputBytes < 1 || !Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
    throw new Error("Repair execution limits must be positive (repeats: integer 1..20).");
  }

  if (!existsSync(target)) {
    throw new Error("Repair target no longer exists.");
  }

  const original = readFileSync(target, "utf8");

  if (original !== proposal.originalContent) {
    throw new Error(
      "Repair aborted: file changed after proposal creation.",
    );
  }

  const originalHash = sha256(original);

  let outcome: RepairOutcome;

  try {
    atomicWrite(target, proposal.replacementContent);

    // Confirm the actual saved content matches the proposal.
    const saved = readFileSync(target, "utf8");

    if (sha256(saved) !== sha256(proposal.replacementContent)) {
      throw new Error("Saved repair content does not match proposal.");
    }
  } catch (error) {
    outcome = {
      proposalId,
      status: "application_failed",
      file: relative(absoluteRepo, target),
      verification: null,
      verificationRuns: [],
      repeatsRequested: repeats,
      rolledBack: false,
      message: redactErrorMessage(error),
      completedAt: new Date().toISOString(),
    };

    store.updateRepairProposalStatus(proposalId, "application_failed");
    store.saveRepairOutcome(
      proposalId,
      outcome.status,
      outcome,
    );

    return outcome;
  }

  const verificationRuns: VerificationResult[] = [];

  for (let i = 0; i < repeats; i++) {
    const run = await runVerification(
      absoluteRepo,
      proposal.verificationCommand,
      timeoutMs,
      maxOutputBytes,
      options.signal,
    );
    verificationRuns.push(run);

    if (!run.passed || run.timedOut || run.interrupted) {
      break;
    }
  }

  const verification = verificationRuns[verificationRuns.length - 1] ?? null;
  const allPassed =
    verificationRuns.length === repeats &&
    verificationRuns.every((run) => run.passed && !run.timedOut && !run.interrupted);

  if (allPassed && verification) {
    outcome = {
      proposalId,
      status: "applied_and_verified",
      file: relative(absoluteRepo, target),
      verification,
      verificationRuns,
      repeatsRequested: repeats,
      rolledBack: false,
      message: `Repair applied and passed ${repeats}/${repeats} targeted verification runs.`,
      completedAt: new Date().toISOString(),
    };

    store.updateRepairProposalStatus(proposalId, "applied_verified");
    store.saveVerification(
      runId,
      { verificationRuns, repeatsRequested: repeats, command: proposal.verificationCommand },
      proposalId,
      "passed",
    );

    store.saveRepairOutcome(
      proposalId,
      outcome.status,
      outcome,
    );

    return outcome;
  }

  // Do not overwrite any unexpected third-party modification.
  try {
    const current = readFileSync(target, "utf8");

    if (sha256(current) !== sha256(proposal.replacementContent)) {
      throw new Error(
        "Target changed during verification; refusing to overwrite it.",
      );
    }

    if (sha256(original) !== originalHash) {
      throw new Error("Original content integrity check failed.");
    }

    atomicWrite(target, original);

    const restored = readFileSync(target, "utf8");

    if (sha256(restored) !== originalHash) {
      throw new Error("Rollback integrity check failed.");
    }

    const reason = verification?.interrupted
      ? "Verification interrupted"
      : verification?.timedOut
        ? "Verification timed out"
        : `Verification failed (${verificationRuns.filter((r) => r.passed).length}/${repeats} passed)`;

    outcome = {
      proposalId,
      status: "verification_failed_rolled_back",
      file: relative(absoluteRepo, target),
      verification,
      verificationRuns,
      repeatsRequested: repeats,
      rolledBack: true,
      message: `${reason}. Original file was restored and hash-verified.`,
      completedAt: new Date().toISOString(),
    };

    store.updateRepairProposalStatus(proposalId, "rolled_back");
    store.saveVerification(
      runId,
      { verificationRuns, repeatsRequested: repeats, command: proposal.verificationCommand },
      proposalId,
      "failed_rolled_back",
    );
  } catch (error) {
    outcome = {
      proposalId,
      status: "verification_failed_rollback_failed",
      file: relative(absoluteRepo, target),
      verification,
      verificationRuns,
      repeatsRequested: repeats,
      rolledBack: false,
      message:
        "Verification failed and automatic rollback could not safely complete: "
        + (error instanceof Error ? error.message : String(error)),
      completedAt: new Date().toISOString(),
    };

    store.updateRepairProposalStatus(proposalId, "rollback_failed");
    store.saveVerification(
      runId,
      { verificationRuns, repeatsRequested: repeats, command: proposal.verificationCommand },
      proposalId,
      "failed_rollback_failed",
    );
  }

  store.saveRepairOutcome(
    proposalId,
    outcome.status,
    outcome,
  );

  return outcome;
}
