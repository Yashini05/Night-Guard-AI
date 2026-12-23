
import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { redactErrorMessage, redactSecrets, stripSecretEnv } from "./redact.js";

import type { FailureFingerprint } from "./fingerprint.js";
import type { RepeatedRunResult } from "./executor.js";
import { runTestsRepeatedly } from "./executor.js";
import type { FlakyFinding } from "./flaky.js";
import type { RepoMetadata } from "./scanner.js";
import type { EvidenceStore } from "./store.js";

export interface TirionRepairSuggestion {
  fingerprint: string;
  category: string;
  representativeMessage: string;
  fixDescription: string;
  targetFiles: string[];
  patch: string;
  verificationCommand: string;
  confidence: number;
}

export interface RepairOutcome {
  succeeded: boolean;
  fingerprint: string;
  runsUntilPass: number;
  newError: string | null;
  issueResolved: boolean;
  applied: boolean;
  rolledBack: boolean;
  verification: RepeatedRunResult[];
}

export interface InvestigationOptions {
  cwd: string;
  model?: string;
  ollamaUrl?: string;
  timeoutMs?: number;
  store?: EvidenceStore;
  runId?: number;
  targetFile?: string;
  verificationCommand?: string;
  tirionBin?: string;
  tirionProvider?: string;
  preferTirionCli?: boolean;
}

interface TirionCliResult {
  schema_version?: number;
  session_id?: string;
  outcome?: { status?: string };
  exit_code?: number;
  exit_classification?: string;
  final_text?: string;
  provider?: string;
  effective_model?: string;
  sandbox_degraded?: boolean;
}

interface OllamaResponse {
  response?: string;
}

interface ModelProposal {
  fixDescription?: unknown;
  replacement?: unknown;
}

interface ExactFilePatch {
  file: string;
  expected: string;
  replacement: string;
}

function isInsideRepository(base: string, target: string): boolean {
  const rel = relative(base, target);

  return (
    rel !== "" &&
    !rel.startsWith(`..${sep}`) &&
    rel !== ".." &&
    !isAbsolute(rel)
  );
}

function isTestFile(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").toLowerCase();

  return (
    normalized.includes("/__tests__/") ||
    normalized.includes("/test/") ||
    normalized.includes("/tests/") ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(normalized)
  );
}

function pendingResult(reason: string) {
  return {
    status: "pending" as const,
    suggestion: null,
    reason,
  };
}

/**
 * Builds a verification command using only test files recorded
 * in the failure fingerprint.
 *
 * Never silently falls back to running the entire repository suite.
 */
function buildTargetedVerificationCommand(
  cwd: string,
  testFiles: string[],
  frameworkCommand?: string | null,
): string | null {
  const validFiles = [...new Set(testFiles)]
    .filter((file) => typeof file === "string" && file.trim().length > 0)
    .map((file) => resolve(cwd, file))
    .filter((file) => isInsideRepository(cwd, file))
    .filter((file) => existsSync(file) && isTestFile(file));

  if (validFiles.length === 0) {
    return null;
  }

  const command = frameworkCommand?.trim() || "node --test";

  const fileArguments = validFiles.map((file) => {
    const relativePath = relative(cwd, file).replace(/\\/g, "/");
    return `"${relativePath.replace(/"/g, '\\"')}"`;
  });

  const separator = /^npm(?:\.cmd)?\s+test\b/i.test(command)
    ? " -- "
    : " ";

  return `${command}${separator}${fileArguments.join(" ")}`;
}

function stripJsonFence(value: string): string {
  let trimmed = value.trim();
  if (trimmed.startsWith("```")) {
    trimmed = trimmed.slice(3);
    if (trimmed.toLowerCase().startsWith("json")) {
      trimmed = trimmed.slice(4);
    }
    trimmed = trimmed.trimStart();
  }
  if (trimmed.endsWith("```")) {
    trimmed = trimmed.slice(0, -3).trimEnd();
  }
  return trimmed.trim();
}

function extractModelJson(text: string): ModelProposal {
  const withoutThink = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fenced = stripJsonFence(withoutThink);
  try {
    return JSON.parse(fenced) as ModelProposal;
  } catch {
    const start = fenced.indexOf("{");
    const end = fenced.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(fenced.slice(start, end + 1)) as ModelProposal;
    }
    throw new Error("Tirion/model reply did not contain valid JSON.");
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeEol(value: string): string {
  return value.replace(/\r\n/g, "\n");
}

function restoreEol(value: string, template: string): string {
  return template.includes("\r\n")
    ? normalizeEol(value).replace(/\n/g, "\r\n")
    : value;
}

/**
 * Checks whether the local Tirion CLI binary is available on this machine.
 */
export async function isTirionCliAvailable(
  tirionBin = process.env.TIRION_BIN || "tirion",
): Promise<{ available: boolean; version?: string; bin: string }> {
  return new Promise((resolveResult) => {
    try {
      const child = spawn(tirionBin, ["--version"], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      let stdout = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.once("error", () => resolveResult({ available: false, bin: tirionBin }));
      child.once("close", (code) => {
        resolveResult({
          available: code === 0,
          version: code === 0 ? stdout.trim() : undefined,
          bin: tirionBin,
        });
      });
    } catch {
      resolveResult({ available: false, bin: tirionBin });
    }
  });
}

function runTirionCliPrompt(
  cwd: string,
  prompt: string,
  options: {
    tirionBin: string;
    provider: string;
    model: string;
    timeoutSec: number;
  },
): Promise<TirionCliResult> {
  return new Promise((resolveResult, reject) => {
    // Non-mutating proposal generation: ask mode + fail-on-ask + ephemeral session
    // ensures Tirion never silently edits the repo before human approval.
    const args = [
      "--cd",
      cwd,
      "--build-provider-profile",
      options.provider,
      "--build-base-model",
      options.model,
      "--mode",
      "ask",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--no-subagents",
      "--no-memory-auto-save",
      "--ephemeral",
      "--format",
      "result-json",
      "--timeout",
      String(options.timeoutSec),
      "--prompt",
      prompt,
    ];

    const child = spawn(options.tirionBin, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: stripSecretEnv(process.env),
    });

    let stdout = "";
    let stderr = "";
    const killTimer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already exited.
      }
    }, (options.timeoutSec + 15) * 1000);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString("utf8");
    });

    child.once("error", (error) => {
      clearTimeout(killTimer);
      reject(error);
    });

    child.once("close", (code) => {
      clearTimeout(killTimer);
      const lines = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"));
      const jsonLine = lines[lines.length - 1];
      if (!jsonLine) {
        reject(
          new Error(
            redactSecrets(
              `Tirion CLI exited with code ${code ?? "null"} without result-json output${stderr.trim() ? `: ${stderr.trim().slice(0, 300)}` : "."}`,
            ),
          ),
        );
        return;
      }
      try {
        const parsed = JSON.parse(jsonLine) as TirionCliResult;
        if (parsed.exit_code !== 0 && code !== 0) {
          reject(
            new Error(
              redactSecrets(
                `Tirion CLI failed (exit=${parsed.exit_code ?? code}, status=${parsed.outcome?.status ?? "unknown"}): ${parsed.final_text ?? stderr.trim().slice(0, 300)}`,
              ),
            ),
          );
          return;
        }
        resolveResult(parsed);
      } catch (parseErr) {
        reject(parseErr);
      }
    });
  });
}

/**
 * Generates a repair proposal via the real Tirion CLI (backed by local Ollama)
 * in non-mutating ask mode, persisting the Tirion session ID and proposal in
 * SQLite for human inspection, approval, targeted verification, and rollback.
 */
export async function generateRepairProposalWithTirionCli(
  fingerprint: FailureFingerprint,
  metadata: RepoMetadata,
  options: InvestigationOptions,
): Promise<{
  status: "proposal" | "pending";
  suggestion: TirionRepairSuggestion | null;
  investigationId?: number;
  proposalId?: number;
  tirionSessionId?: string;
  reason?: string;
}> {
  const cwd = resolve(options.cwd);
  if (!options.targetFile) {
    return pendingResult("No application source file was selected.");
  }

  const target = resolve(cwd, options.targetFile);
  if (!isInsideRepository(cwd, target)) {
    return pendingResult("The selected repair target is outside the repository.");
  }
  if (isTestFile(target)) {
    return pendingResult("Repair proposals cannot directly replace test files.");
  }
  if (!existsSync(target)) {
    return pendingResult("The selected application source file does not exist.");
  }

  const source = readFileSync(target, "utf8");
  const verificationCommand =
    options.verificationCommand ??
    buildTargetedVerificationCommand(
      cwd,
      fingerprint.testFiles,
      metadata.testFramework?.testCommand,
    );

  if (!verificationCommand) {
    return pendingResult(
      "No valid failing test file was found inside the repository. A repair proposal cannot be safely verified.",
    );
  }

  const tirionBin = options.tirionBin ?? process.env.TIRION_BIN ?? "tirion";
  const tirionCheck = await isTirionCliAvailable(tirionBin);
  if (!tirionCheck.available) {
    return pendingResult(`Tirion CLI not available (${tirionBin}).`);
  }

  const rel = relative(cwd, target).replace(/\\/g, "/");
  const model =
    options.model ??
    process.env.NIGHTGUARD_MODEL ??
    process.env.OLLAMA_MODEL ??
    "qwen2.5-coder:3b";
  const provider = options.tirionProvider ?? process.env.TIRION_PROVIDER ?? "ollama";
  const timeoutSec = Math.max(30, Math.min(Math.ceil((options.timeoutMs ?? 120_000) / 1000), 300));

  const evidence = {
    fingerprint: fingerprint.fingerprint,
    category: fingerprint.category,
    message: fingerprint.representativeMessage,
    stack: fingerprint.representativeStack,
    failingTestFiles: fingerprint.testFiles,
    applicationSourceFile: rel,
    source,
  };

  const prompt = [
    "Do NOT call any tools and do NOT edit any files.",
    "You are NightGuard AI's Tirion repair planner investigating a real software test failure.",
    "Return valid JSON only with no markdown fences and no extra prose.",
    'Required keys: "fixDescription" (string) and "replacement" (string).',
    "replacement must contain the COMPLETE corrected contents of the supplied application source file.",
    "Make the smallest justified correction. Do not claim tests passed.",
    "If evidence is insufficient, return the original source unchanged as replacement.",
    "",
    "Failure evidence and source:",
    JSON.stringify(evidence),
  ].join("\n");

  try {
    const cliResult = await runTirionCliPrompt(cwd, prompt, {
      tirionBin: tirionCheck.bin,
      provider,
      model,
      timeoutSec,
    });

    if (!cliResult.final_text) {
      throw new Error("Tirion CLI returned empty final_text.");
    }

    const parsed = extractModelJson(cliResult.final_text);
    if (
      typeof parsed.fixDescription !== "string" ||
      typeof parsed.replacement !== "string"
    ) {
      throw new Error(
        "Tirion response must contain string fixDescription and replacement fields.",
      );
    }

    const replacement = restoreEol(parsed.replacement, source);
    if (!replacement.trim() || normalizeEol(replacement).trim() === normalizeEol(source).trim()) {
      throw new Error("Tirion did not return a concrete, non-empty replacement proposal.");
    }

    const patch: ExactFilePatch = {
      file: target,
      expected: source,
      replacement,
    };

    const suggestion: TirionRepairSuggestion = {
      fingerprint: fingerprint.fingerprint,
      category: fingerprint.category,
      representativeMessage: fingerprint.representativeMessage,
      fixDescription: parsed.fixDescription,
      targetFiles: [target],
      patch: JSON.stringify(patch),
      verificationCommand,
      confidence: 0.6,
    };

    const investigationId =
      options.store && options.runId !== undefined
        ? options.store.saveInvestigation(
            options.runId,
            fingerprint.fingerprint,
            "completed_tirion_cli",
            {
              engine: "tirion-cli",
              tirionVersion: tirionCheck.version,
              tirionSessionId: cliResult.session_id,
              provider: cliResult.provider ?? provider,
              effectiveModel: cliResult.effective_model ?? model,
              sandboxDegraded: cliResult.sandbox_degraded,
              evidence,
              result: parsed.fixDescription,
              verificationCommand,
            },
          )
        : undefined;

    const proposalId =
      options.store && options.runId !== undefined
        ? options.store.saveRepairProposal(
            options.runId,
            fingerprint.fingerprint,
            suggestion,
          )
        : undefined;

    return {
      status: "proposal",
      suggestion,
      investigationId,
      proposalId,
      tirionSessionId: cliResult.session_id,
    };
  } catch (error) {
    const reason = redactSecrets(
      `Tirion CLI proposal pending: ${redactErrorMessage(error)}`,
    );
    if (options.store && options.runId !== undefined) {
      options.store.saveInvestigation(
        options.runId,
        fingerprint.fingerprint,
        "pending_tirion_error",
        {
          engine: "tirion-cli",
          evidence,
          reason,
          provider,
          model,
        },
      );
    }
    return pendingResult(reason);
  }
}

/**
 * Generates a repair proposal using the configured local Ollama model.
 */
export async function generateRepairProposal(
  fingerprint: FailureFingerprint,
  metadata: RepoMetadata,
  options: InvestigationOptions,
): Promise<{
  status: "proposal" | "pending";
  suggestion: TirionRepairSuggestion | null;
  investigationId?: number;
  proposalId?: number;
  reason?: string;
}> {
  const cwd = resolve(options.cwd);

  if (!options.targetFile) {
    return pendingResult(
      "No application source file was selected. Select a source file before generating a repair proposal.",
    );
  }

  const target = resolve(cwd, options.targetFile);

  if (!isInsideRepository(cwd, target)) {
    return pendingResult(
      "The selected repair target is outside the repository.",
    );
  }

  if (isTestFile(target)) {
    return pendingResult(
      "Repair proposals cannot directly replace test files. Select the application source file responsible for the failure.",
    );
  }

  if (!existsSync(target)) {
    return pendingResult(
      "The selected application source file does not exist.",
    );
  }

  let source: string;

  try {
    source = readFileSync(target, "utf8");
  } catch (error) {
    return pendingResult(
      `Could not read the selected source file: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const verificationCommand =
    options.verificationCommand ??
    buildTargetedVerificationCommand(
      cwd,
      fingerprint.testFiles,
      metadata.testFramework?.testCommand,
    );

  if (!verificationCommand) {
    return pendingResult(
      "No valid failing test file was found inside the repository. A repair proposal cannot be safely verified.",
    );
  }

  const rel = relative(cwd, target).replace(/\\/g, "/");

  const model =
    options.model ??
    process.env.NIGHTGUARD_MODEL ??
    "qwen2.5-coder:3b";

  const root =
    options.ollamaUrl ??
    process.env.OLLAMA_HOST ??
    "http://127.0.0.1:11434";

  const evidence = {
    fingerprint: fingerprint.fingerprint,
    category: fingerprint.category,
    message: fingerprint.representativeMessage,
    stack: fingerprint.representativeStack,
    failingTestFiles: fingerprint.testFiles,
    applicationSourceFile: rel,
    source,
  };

  try {
    const response = await fetch(
      `${root.replace(/\/$/, "")}/api/generate`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        signal: AbortSignal.timeout(options.timeoutMs ?? 45_000),
        body: JSON.stringify({
          model,
          stream: false,
          format: "json",
          prompt: [
            "You are investigating a real software test failure.",
            "Return valid JSON only.",
            'Required keys: "fixDescription" and "replacement".',
            "replacement must contain the COMPLETE corrected contents of the supplied application source file.",
            "Do not modify test files.",
            "Do not invent missing evidence.",
            "Do not claim that tests passed.",
            "Make the smallest justified correction.",
            "If the evidence is insufficient, return the original source unchanged as replacement.",
            "",
            "Failure evidence and application source:",
            JSON.stringify(evidence),
          ].join("\n"),
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Ollama returned HTTP ${response.status}.`);
    }

    const payload = (await response.json()) as OllamaResponse;

    if (typeof payload.response !== "string") {
      throw new Error("Ollama returned an invalid response.");
    }

    const result = JSON.parse(payload.response) as ModelProposal;

    if (
      typeof result.replacement !== "string" ||
      typeof result.fixDescription !== "string"
    ) {
      throw new Error(
        "Model response must contain string fixDescription and replacement fields.",
      );
    }

    if (
      !result.replacement.trim() ||
      result.replacement === source
    ) {
      throw new Error(
        "Model did not return a concrete, non-empty replacement proposal.",
      );
    }

    const patch: ExactFilePatch = {
      file: target,
      expected: source,
      replacement: result.replacement,
    };

    const suggestion: TirionRepairSuggestion = {
      fingerprint: fingerprint.fingerprint,
      category: fingerprint.category,
      representativeMessage: fingerprint.representativeMessage,
      fixDescription: result.fixDescription,
      targetFiles: [target],
      patch: JSON.stringify(patch),
      verificationCommand,
      confidence: 0.5,
    };

    const investigationId =
      options.store && options.runId !== undefined
        ? options.store.saveInvestigation(
            options.runId,
            fingerprint.fingerprint,
            "completed",
            {
              evidence,
              result: result.fixDescription,
              model,
              verificationCommand,
            },
          )
        : undefined;

    const proposalId =
      options.store && options.runId !== undefined
        ? options.store.saveRepairProposal(
            options.runId,
            fingerprint.fingerprint,
            suggestion,
          )
        : undefined;

    return {
      status: "proposal",
      suggestion,
      investigationId,
      proposalId,
    };
  } catch (error) {
    const reason = redactSecrets(
      `Repair proposal pending: ${redactErrorMessage(error)}`,
    );

    if (options.store && options.runId !== undefined) {
      options.store.saveInvestigation(
        options.runId,
        fingerprint.fingerprint,
        "pending_model_unavailable",
        {
          evidence,
          reason,
          model,
        },
      );
    }

    return pendingResult(reason);
  }
}

export function analyzeFailureRootCause(
  fingerprint: FailureFingerprint,
  allFingerprints: FailureFingerprint[],
  metadata: RepoMetadata,
): TirionRepairSuggestion {
  const similar = allFingerprints.filter(
    (fp) => fp.category === fingerprint.category,
  ).length;

  const files = [...new Set(fingerprint.testFiles)];

  const command =
    metadata.testFramework?.testCommand ?? "node --test";

  return {
    fingerprint: fingerprint.fingerprint,
    category: fingerprint.category,
    representativeMessage: fingerprint.representativeMessage,
    fixDescription:
      "Inspect the recorded failure evidence and prepare an exact, reviewable replacement. No source change is inferred from an error category alone.",
    targetFiles: files,
    patch: "",
    verificationCommand: command,
    confidence: Math.min(0.9, 0.5 + similar * 0.05),
  };
}

/**
 * Applies an exact whole-file replacement only after human approval.
 * The repair is retained only if all requested verification runs pass.
 * Otherwise, the original file is restored.
 */
export async function executeRepair(
  suggestion: TirionRepairSuggestion,
  rawOptions?: {
    cwd: string;
    repeats?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    reviewed?: boolean;
    store?: EvidenceStore;
    proposalId?: number;
    runId?: number;
  },
): Promise<RepairOutcome> {
  const options = rawOptions ?? { cwd: process.cwd() };
  const base = resolve(options.cwd);
  const repeats = options.repeats ?? 3;
  const timeoutMs = options.timeoutMs ?? 120_000;

  const reject = (message: string): RepairOutcome => ({
    succeeded: false,
    fingerprint: suggestion.fingerprint,
    runsUntilPass: 0,
    newError: message,
    issueResolved: false,
    applied: false,
    rolledBack: false,
    verification: [],
  });

  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
    return reject("Verification repeat count must be an integer between 1 and 20.");
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
    return reject("Verification timeout must be a positive number.");
  }

  if (options.signal?.aborted) {
    return reject("Repair aborted before applying: interruption signal already received.");
  }

  const approved =
    options.reviewed === true ||
    (
      options.store !== undefined &&
      options.proposalId !== undefined &&
      options.store.isRepairProposalApproved(options.proposalId)
    );

  if (!approved) {
    return reject("Repair proposal has not been reviewed and approved.");
  }

  if (!suggestion.patch || suggestion.targetFiles.length !== 1) {
    return reject(
      "Repair requires one explicit target and a non-empty exact replacement patch.",
    );
  }

  let patch: ExactFilePatch;

  try {
    patch = JSON.parse(suggestion.patch) as ExactFilePatch;
  } catch {
    return reject(
      "Patch must be JSON with file, expected, and replacement strings.",
    );
  }

  if (
    !patch ||
    typeof patch.file !== "string" ||
    typeof patch.expected !== "string" ||
    typeof patch.replacement !== "string" ||
    patch.expected === patch.replacement
  ) {
    return reject("Invalid or no-op replacement patch.");
  }

  const target = resolve(base, patch.file);

  if (!isInsideRepository(base, target)) {
    return reject("Patch target is outside the declared repository.");
  }

  const declaredTarget = resolve(base, suggestion.targetFiles[0]);

  if (declaredTarget !== target) {
    return reject(
      "Patch target does not match the declared repair target.",
    );
  }

  if (isTestFile(target)) {
    return reject(
      "Refusing to replace a test file as an application repair.",
    );
  }

  if (!existsSync(target)) {
    return reject("Patch target does not exist.");
  }

  let original: string;

  try {
    original = readFileSync(target, "utf8");
  } catch (error) {
    return reject(
      `Could not read the original file: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (original !== patch.expected) {
    return reject(
      "Patch precondition does not match current file; refusing stale repair.",
    );
  }

  if (!suggestion.verificationCommand.trim()) {
    return reject("No verification command was saved with this proposal.");
  }

  const originalHash = sha256(original);
  const tmp = `${target}.nightguard-${randomUUID()}.tmp`;
  let applied = false;

  try {
    writeFileSync(tmp, patch.replacement, {
      encoding: "utf8",
      flag: "wx",
    });

    renameSync(tmp, target);
    applied = true;

    const result = await runTestsRepeatedly(
      suggestion.verificationCommand,
      {
        cwd: base,
        repeats,
        timeoutMs,
        signal: options.signal,
      },
    );

    const succeeded =
      result.totalRuns === repeats &&
      result.consistentlyPassing &&
      result.timedOutRuns === 0 &&
      result.interruptedRuns === 0;

    if (succeeded) {
      const outcome: RepairOutcome = {
        succeeded: true,
        fingerprint: suggestion.fingerprint,
        runsUntilPass: result.totalRuns,
        newError: null,
        issueResolved: true,
        applied: true,
        rolledBack: false,
        verification: [result],
      };

      if (options.store && options.proposalId !== undefined) {
        options.store.updateRepairProposalStatus(options.proposalId, "applied_verified");
        options.store.saveRepairOutcome(
          options.proposalId,
          "verified",
          outcome,
        );
      }

      if (options.store && options.runId !== undefined) {
        options.store.saveVerification(
          options.runId,
          result,
          options.proposalId,
          "passed",
        );
      }

      return outcome;
    }

    // Refuse to overwrite any unexpected concurrent modification during verification.
    const current = readFileSync(target, "utf8");
    if (sha256(current) !== sha256(patch.replacement)) {
      throw new Error("Target changed during verification; refusing to overwrite it.");
    }

    writeFileSync(tmp, original, {
      encoding: "utf8",
      flag: "wx",
    });

    renameSync(tmp, target);
    applied = false;

    const restoredHash = sha256(readFileSync(target, "utf8"));
    if (restoredHash !== originalHash) {
      throw new Error("Rollback integrity check failed.");
    }

    const failedRun = result.runs.find((run) => !run.passed);
    const failureReason =
      result.interruptedRuns > 0 || options.signal?.aborted
        ? "Verification interrupted; original file restored."
        : result.timedOutRuns > 0
          ? `Verification timed out after ${timeoutMs}ms; original file restored.`
          : failedRun?.error ??
            failedRun?.stderr ??
            `Repeated verification did not pass consistently (${result.passingRuns}/${repeats} passed).`;

    const outcome: RepairOutcome = {
      succeeded: false,
      fingerprint: suggestion.fingerprint,
      runsUntilPass: result.totalRuns,
      newError: redactSecrets(failureReason),
      issueResolved: false,
      applied: false,
      rolledBack: true,
      verification: [result],
    };

    if (options.store && options.proposalId !== undefined) {
      options.store.updateRepairProposalStatus(options.proposalId, "rolled_back");
      options.store.saveRepairOutcome(
        options.proposalId,
        "rolled_back",
        outcome,
      );
    }

    if (options.store && options.runId !== undefined) {
      options.store.saveVerification(
        options.runId,
        result,
        options.proposalId,
        "failed_rolled_back",
      );
    }

    return outcome;
  } catch (error) {
    let rolledBack = false;
    let rollbackError: string | null = null;

    if (existsSync(tmp)) {
      try {
        unlinkSync(tmp);
      } catch {
        // Temporary-file cleanup must not hide the original error.
      }
    }

    if (applied) {
      const rollbackTmp =
        `${target}.nightguard-rollback-${randomUUID()}.tmp`;

      try {
        writeFileSync(rollbackTmp, original, {
          encoding: "utf8",
          flag: "wx",
        });

        renameSync(rollbackTmp, target);
        rolledBack = true;
      } catch (rollbackFailure) {
        rollbackError =
          rollbackFailure instanceof Error
            ? rollbackFailure.message
            : String(rollbackFailure);

        if (existsSync(rollbackTmp)) {
          try {
            unlinkSync(rollbackTmp);
          } catch {
            // Preserve rollback failure details.
          }
        }
      }
    }

    const message =
      error instanceof Error ? error.message : String(error);

    return {
      ...reject(
        rollbackError
          ? `${message}. CRITICAL: automatic rollback failed: ${rollbackError}`
          : message,
      ),
      applied: applied && !rolledBack,
      rolledBack,
    };
  }
}

export function getRepairSuggestionsFromFlaky(
  findings: FlakyFinding[],
  metadata: RepoMetadata,
  allFingerprints: FailureFingerprint[],
): TirionRepairSuggestion[] {
  return findings
    .filter(
      (finding) =>
        finding.classification === "potentially_flaky",
    )
    .flatMap((finding) => {
      const fingerprint = allFingerprints.find(
        (fp) => fp.testFiles.includes(finding.testFile ?? ""),
      );

      return fingerprint
        ? [
            analyzeFailureRootCause(
              fingerprint,
              allFingerprints,
              metadata,
            ),
          ]
        : [];
    });
}
