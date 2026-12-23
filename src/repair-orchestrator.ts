
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import type { FailureFingerprint } from "./fingerprint.js";
import type { AgentInvestigation } from "./agent.js";
import type { NightGuardAgent } from "./agent.js";

export interface RepairAttempt {
  fingerprint: string;
  category: string;
  targetFile: string;
  status:
    | "proposal_created"
    | "model_rejected_repair"
    | "unsafe_target"
    | "model_unavailable"
    | "proposal_failed"
    | "insufficient_evidence";
  explanation: string;
  proposalId?: number;
  confidence?: "low" | "medium" | "high";
}

export interface RepairOrchestrationResult {
  attemptedAt: string;
  model: string;
  modelAvailable: boolean;
  attempts: RepairAttempt[];
  proposalsCreated: number;
  skipped: number;
}

export interface RepairOrchestratorOptions {
  maxProposals?: number;
}

function resolveSafeTarget(
  repoPath: string,
  sourceFile: string,
): string | null {
  if (!sourceFile) return null;

  const root = resolve(repoPath);

  const candidates = [
    resolve(root, sourceFile),
    resolve(sourceFile),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;

    const rel = relative(root, candidate);

    if (
      !rel ||
      rel.startsWith("..") ||
      isAbsolute(rel)
    ) {
      continue;
    }

    return rel;
  }

  return null;
}

export async function orchestrateRepairs(
  repoPath: string,
  agent: NightGuardAgent,
  fingerprints: FailureFingerprint[],
  investigation: AgentInvestigation,
  testCommand: string | null,
  options: RepairOrchestratorOptions = {},
): Promise<RepairOrchestrationResult> {
  const maxProposals = Math.max(
    1,
    Math.min(options.maxProposals ?? 5, 20),
  );

  const result: RepairOrchestrationResult = {
    attemptedAt: new Date().toISOString(),
    model: agent.getModelName(),
    modelAvailable: false,
    attempts: [],
    proposalsCreated: 0,
    skipped: 0,
  };

  if (!fingerprints.length) {
    return result;
  }

  if (!testCommand?.trim()) {
    result.skipped = fingerprints.length;

    for (const fingerprint of fingerprints) {
      result.attempts.push({
        fingerprint: fingerprint.fingerprint,
        category: fingerprint.category,
        targetFile: "",
        status: "insufficient_evidence",
        explanation:
          "No known test command is available for safe verification.",
      });
    }

    return result;
  }

  result.modelAvailable = await agent.isLocalModelAvailable();

  if (!result.modelAvailable) {
    result.skipped = fingerprints.length;

    for (const fingerprint of fingerprints) {
      result.attempts.push({
        fingerprint: fingerprint.fingerprint,
        category: fingerprint.category,
        targetFile: "",
        status: "model_unavailable",
        explanation:
          "The configured local model service is unavailable. " +
          "The investigation was retained, but no repair was generated.",
      });
    }

    return result;
  }

  const findings = investigation.findings.findings;

  for (const fingerprint of fingerprints.slice(0, maxProposals)) {
    const finding = findings.find(
      (item) => item.fingerprint === fingerprint.fingerprint,
    );

    if (!finding) {
      result.skipped++;

      result.attempts.push({
        fingerprint: fingerprint.fingerprint,
        category: fingerprint.category,
        targetFile: "",
        status: "insufficient_evidence",
        explanation: "No matching investigation finding was available.",
      });

      continue;
    }

    const sourceFile = finding.sourceContext?.[0]?.file;
    const hypothesis = finding.hypotheses?.[0];

    if (!sourceFile || !hypothesis) {
      result.skipped++;

      result.attempts.push({
        fingerprint: fingerprint.fingerprint,
        category: fingerprint.category,
        targetFile: sourceFile ?? "",
        status: "insufficient_evidence",
        explanation:
          "A source file or root-cause hypothesis could not be identified.",
      });

      continue;
    }

    const targetFile = resolveSafeTarget(repoPath, sourceFile);

    if (!targetFile) {
      result.skipped++;

      result.attempts.push({
        fingerprint: fingerprint.fingerprint,
        category: fingerprint.category,
        targetFile: sourceFile,
        status: "unsafe_target",
        explanation:
          "The identified source file could not be safely resolved inside the repository.",
      });

      continue;
    }

    const attempt = await agent.proposeAiRepair({
      runId: investigation.runId,
      fingerprint,
      targetFile,
      hypothesis:
        `${hypothesis.title}: ${hypothesis.explanation}`,
      testCommand,
    });

    result.attempts.push({
      fingerprint: fingerprint.fingerprint,
      category: fingerprint.category,
      targetFile,
      status: attempt.status,
      explanation: attempt.explanation,
      proposalId: attempt.proposalId,
      confidence: attempt.confidence,
    });

    if (attempt.status === "proposal_created") {
      result.proposalsCreated++;
    }
  }

  result.skipped += Math.max(
    0,
    fingerprints.length - maxProposals,
  );

  return result;
}

export function formatRepairReport(
  result: RepairOrchestrationResult,
): string {
  let report = "\n\n# AI-Assisted Repair Assessment\n\n";

  report += `- **Model:** ${result.model}\n`;
  report += `- **Model available:** ${result.modelAvailable ? "Yes" : "No"}\n`;
  report += `- **Repair proposals created:** ${result.proposalsCreated}\n`;
  report += `- **Failures skipped:** ${result.skipped}\n\n`;

  if (!result.attempts.length) {
    return report + "No repair attempts were necessary.\n";
  }

  for (const attempt of result.attempts) {
    report += `## ${attempt.category}\n\n`;
    report += `- **Status:** ${attempt.status}\n`;
    report += `- **Target:** ${attempt.targetFile || "Not identified"}\n`;

    if (attempt.proposalId !== undefined) {
      report += `- **Proposal ID:** ${attempt.proposalId}\n`;
    }

    if (attempt.confidence) {
      report += `- **Model confidence:** ${attempt.confidence}\n`;
    }

    report += `\n${attempt.explanation}\n\n`;
  }

  report +=
    "> A generated proposal is not an applied repair. " +
    "Review and approve every proposal before changing source files.\n";

  return report;
}
