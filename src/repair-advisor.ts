
import { readFileSync, existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import type { EvidenceStore } from "./store.js";
import type { FailureFingerprint } from "./fingerprint.js";
import type {
  InvestigationResult,
  InvestigationFinding,
} from "./investigator.js";
import {
  createRepairProposal,
  type RepairProposal,
} from "./repair.js";

export interface RepairSuggestion {
  fingerprint: string;
  title: string;
  explanation: string;
  targetFile: string;
  confidence: "low" | "medium";
  requiresHumanReview: true;
  proposalId?: number;
  status:
    | "proposal_created"
    | "insufficient_evidence"
    | "unsupported_repair";
}

export interface RepairAdvisorResult {
  runId: number;
  suggestions: RepairSuggestion[];
  proposalsCreated: number;
  automaticChanges: 0;
}

function safeRepositoryFile(
  repoPath: string,
  candidate: string,
): string | null {
  if (!candidate || isAbsolute(candidate)) return null;

  const root = resolve(repoPath);
  const target = resolve(root, candidate);
  const rel = relative(root, target);

  if (
    !rel ||
    rel.startsWith("..") ||
    isAbsolute(rel) ||
    rel.split(/[\\/]/).includes("node_modules") ||
    rel.split(/[\\/]/).includes(".git")
  ) {
    return null;
  }

  if (!existsSync(target)) return null;

  return target;
}

function buildSuggestion(
  repoPath: string,
  finding: InvestigationFinding,
  fingerprint: FailureFingerprint,
): {
  suggestion: RepairSuggestion;
  proposal?: RepairProposal;
} {
  const hypothesis = finding.hypotheses?.[0];

  const sourceFile = finding.sourceContext?.[0]?.file;

  if (!sourceFile) {
    return {
      suggestion: {
        fingerprint: fingerprint.fingerprint,
        title: "Insufficient source evidence",
        explanation:
          "No associated source file was identified. NightGuard will not guess a repair target.",
        targetFile: "",
        confidence: "low",
        requiresHumanReview: true,
        status: "insufficient_evidence",
      },
    };
  }

  const absoluteFile = safeRepositoryFile(repoPath, sourceFile);

  if (!absoluteFile) {
    return {
      suggestion: {
        fingerprint: fingerprint.fingerprint,
        title: "Unsafe or unavailable repair target",
        explanation:
          "The identified file could not be safely resolved inside the repository.",
        targetFile: sourceFile,
        confidence: "low",
        requiresHumanReview: true,
        status: "unsupported_repair",
      },
    };
  }

  const originalContent = readFileSync(absoluteFile, "utf8");

  if (!hypothesis) {
    return {
      suggestion: {
        fingerprint: fingerprint.fingerprint,
        title: "Root cause requires further investigation",
        explanation:
          "No usable root-cause hypothesis was produced. No patch will be fabricated.",
        targetFile: sourceFile,
        confidence: "low",
        requiresHumanReview: true,
        status: "insufficient_evidence",
      },
    };
  }

  // The advisor deliberately does not manufacture replacement code.
  // A future model-backed advisor can supply a concrete, evidence-grounded
  // replacement after checking the complete source and failure context.
  return {
    suggestion: {
      fingerprint: fingerprint.fingerprint,
      title: hypothesis.title,
      explanation:
        hypothesis.explanation +
        " A concrete replacement has not yet been established, so no repair proposal was created.",
      targetFile: sourceFile,
      confidence: hypothesis.confidence === "medium" ? "medium" : "low",
      requiresHumanReview: true,
      status: "unsupported_repair",
    },
  };
}

export function adviseRepairs(
  repoPath: string,
  runId: number,
  fingerprints: FailureFingerprint[],
  investigation: InvestigationResult,
  _store: EvidenceStore,
): RepairAdvisorResult {
  const suggestions: RepairSuggestion[] = [];

  for (const fingerprint of fingerprints) {
    const finding = investigation.findings.find(
      (item) => item.fingerprint === fingerprint.fingerprint,
    );

    if (!finding) {
      suggestions.push({
        fingerprint: fingerprint.fingerprint,
        title: "Investigation result unavailable",
        explanation:
          "No matching investigation was found. A repair would be speculative.",
        targetFile: "",
        confidence: "low",
        requiresHumanReview: true,
        status: "insufficient_evidence",
      });

      continue;
    }

    const result = buildSuggestion(
      repoPath,
      finding,
      fingerprint,
    );

    suggestions.push(result.suggestion);
  }

  return {
    runId,
    suggestions,
    proposalsCreated: suggestions.filter(
      (item) => item.status === "proposal_created",
    ).length,
    automaticChanges: 0,
  };
}
