
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import type { EvidenceStore } from "./store.js";
import type { FailureFingerprint } from "./fingerprint.js";
import {
  LocalModelAdvisor,
  type ModelRepairInput,
} from "./model-advisor.js";
import {
  createRepairProposal,
  type RepairProposal,
} from "./repair.js";

export interface AiRepairRequest {
  runId: number;
  fingerprint: FailureFingerprint;
  targetFile: string;
  hypothesis: string;
  testCommand: string;
}

export interface AiRepairResult {
  status:
    | "proposal_created"
    | "model_rejected_repair"
    | "unsafe_target"
    | "model_unavailable"
    | "proposal_failed";
  explanation: string;
  proposalId?: number;
  proposal?: RepairProposal;
  confidence?: "low" | "medium" | "high";
}

export async function generateAiRepairProposal(
  repoPath: string,
  request: AiRepairRequest,
  store: EvidenceStore,
  advisor = new LocalModelAdvisor(),
): Promise<AiRepairResult> {
  const root = resolve(repoPath);
  const target = resolve(root, request.targetFile);
  const rel = relative(root, target);

  if (
    !request.targetFile ||
    isAbsolute(request.targetFile) ||
    !rel ||
    rel.startsWith("..") ||
    isAbsolute(rel) ||
    !existsSync(target)
  ) {
    return {
      status: "unsafe_target",
      explanation: "The repair target is missing or outside the repository.",
    };
  }

  if (!request.testCommand.trim()) {
    return {
      status: "proposal_failed",
      explanation: "A known test verification command is required.",
    };
  }

  const originalContent = readFileSync(target, "utf8");

  const input: ModelRepairInput = {
    failureMessage: request.fingerprint.representativeMessage,
    failureStack: request.fingerprint.representativeStack,
    hypothesis: request.hypothesis,
    sourceFile: request.targetFile,
    sourceContent: originalContent,
    testCommand: request.testCommand,
  };

  let draft;

  try {
    draft = await advisor.generateRepairDraft(root, input);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isUnavailable = /fetch failed|econnrefused|timed? ?out|http 5\d\d/i.test(message);
    return {
      status: isUnavailable ? "model_unavailable" : "proposal_failed",
      explanation: message,
    };
  }

  if (!draft.shouldRepair) {
    return {
      status: "model_rejected_repair",
      explanation: draft.explanation,
      confidence: draft.confidence,
    };
  }

  // Recheck the source immediately before saving the proposal.
  const currentContent = readFileSync(target, "utf8");

  if (currentContent !== originalContent) {
    return {
      status: "proposal_failed",
      explanation:
        "The source changed while the model was analyzing it. " +
        "The stale proposal was discarded.",
    };
  }

  const proposal: RepairProposal = {
    title: `AI repair: ${request.targetFile}`,
    description: draft.explanation,
    targetFile: request.targetFile,
    originalContent,
    replacementContent: draft.replacementContent,
    reason: request.hypothesis,
    fingerprint: request.fingerprint.fingerprint,

    // Use the repository's existing test command, not a command
    // invented by the model.
    verificationCommand: request.testCommand,
  };

  try {
    const proposalId = createRepairProposal(
      root,
      request.runId,
      proposal,
      store,
    );

    return {
      status: "proposal_created",
      explanation:
        "A repair proposal was generated and saved. " +
        "The repository has not been modified.",
      proposalId,
      proposal,
      confidence: draft.confidence,
    };
  } catch (error) {
    return {
      status: "proposal_failed",
      explanation:
        error instanceof Error
          ? error.message
          : String(error),
    };
  }
}
