
import type { EvidenceStore } from "./store.js";

import {
  investigateFailures,
  type InvestigationResult,
  type InvestigatorOptions,
} from "./investigator.js";

import {
  createRepairProposal,
  approveRepairProposal,
  rejectRepairProposal,
  applyApprovedRepair,
  type RepairProposal,
  type RepairOutcome,
  type RepairOptions,
} from "./repair.js";

import type { FailureFingerprint } from "./fingerprint.js";

import {
  reasonAboutFailures,
  type ReasoningResult,
} from "./reasoning-engine.js";

import {
  generateAiRepairProposal,
  type AiRepairRequest,
  type AiRepairResult,
} from "./ai-repair.js";

import {
  type TirionRepairSuggestion,
  executeRepair as tirionExecuteRepair,
} from "./tirion-integration.js";

import { LocalModelAdvisor } from "./model-advisor.js";

export interface AgentOptions {
  investigation?: InvestigatorOptions;
  repair?: RepairOptions;
  model?: {
    host?: string;
    model?: string;
    timeoutMs?: number;
  };
}

export interface AgentInvestigation {
  runId: number;
  investigatedAt: string;
  totalFailures: number;
  findings: InvestigationResult;
  reasoning: ReasoningResult;
}

export interface AgentRepairRequest {
  runId: number;
  proposal: RepairProposal;
}

interface LoadedProposal<T> {
  proposal: T;
  runId: number;
  status: string;
}

function isStandardRepairProposal(
  value: unknown,
): value is RepairProposal {
  if (!value || typeof value !== "object") {
    return false;
  }

  const proposal = value as Record<string, unknown>;

  return (
    typeof proposal.targetFile === "string" &&
    typeof proposal.originalContent === "string" &&
    typeof proposal.replacementContent === "string" &&
    typeof proposal.fingerprint === "string" &&
    typeof proposal.verificationCommand === "string"
  );
}

function isTirionRepairSuggestion(
  value: unknown,
): value is TirionRepairSuggestion {
  if (!value || typeof value !== "object") {
    return false;
  }

  const proposal = value as Record<string, unknown>;

  return (
    typeof proposal.fingerprint === "string" &&
    typeof proposal.category === "string" &&
    typeof proposal.representativeMessage === "string" &&
    typeof proposal.fixDescription === "string" &&
    Array.isArray(proposal.targetFiles) &&
    proposal.targetFiles.every(
      (file) => typeof file === "string",
    ) &&
    typeof proposal.patch === "string" &&
    typeof proposal.verificationCommand === "string" &&
    typeof proposal.confidence === "number"
  );
}

export class NightGuardAgent {
  private readonly repoPath: string;
  private readonly store: EvidenceStore;
  private readonly options: AgentOptions;
  private readonly modelAdvisor: LocalModelAdvisor;

  // Cache only. SQLite remains the source of truth.
  private readonly proposals = new Map<number, RepairProposal>();

  constructor(
    repoPath: string,
    store: EvidenceStore,
    options: AgentOptions = {},
  ) {
    this.repoPath = repoPath;
    this.store = store;
    this.options = options;
    this.modelAdvisor = new LocalModelAdvisor(options.model);
  }

  async investigate(
    runId: number,
    fingerprints: FailureFingerprint[],
  ): Promise<AgentInvestigation> {
    const findings = await investigateFailures(
      this.repoPath,
      runId,
      fingerprints,
      this.store,
      this.options.investigation,
    );

    const reasoning = reasonAboutFailures(fingerprints);

    return {
      runId,
      investigatedAt: new Date().toISOString(),
      totalFailures: fingerprints.length,
      findings,
      reasoning,
    };
  }

  createRepair(request: AgentRepairRequest): number {
    const proposalId = createRepairProposal(
      this.repoPath,
      request.runId,
      request.proposal,
      this.store,
    );

    this.proposals.set(proposalId, request.proposal);

    return proposalId;
  }

  async proposeAiRepair(
    request: AiRepairRequest,
  ): Promise<AiRepairResult> {
    const result = await generateAiRepairProposal(
      this.repoPath,
      request,
      this.store,
      this.modelAdvisor,
    );

    if (
      result.status === "proposal_created" &&
      result.proposalId !== undefined &&
      result.proposal
    ) {
      this.proposals.set(
        result.proposalId,
        result.proposal,
      );
    }

    return result;
  }

  /**
   * Load a standard AI repair proposal from persistent SQLite storage.
   * Works after an agent restart.
   */
  private loadProposal(
    proposalId: number,
  ): LoadedProposal<RepairProposal> {
    const record = this.store.getRepairProposal(proposalId);

    if (!record) {
      throw new Error(
        `Repair proposal ${proposalId} was not found in SQLite.`,
      );
    }

    const proposal: unknown = record.proposal;

    if (!isStandardRepairProposal(proposal)) {
      throw new Error(
        `Repair proposal ${proposalId} is invalid or is not a standard AI repair proposal.`,
      );
    }

    this.proposals.set(proposalId, proposal);

    return {
      proposal,
      runId: record.runId,
      status: record.status,
    };
  }

  /**
   * Read-only inspection of any persisted proposal (standard or local-model).
   */
  inspectProposal(proposalId: number) {
    const record = this.store.getRepairProposal(proposalId);

    if (!record) {
      return null;
    }

    return {
      ...record,
      kind: isStandardRepairProposal(record.proposal)
        ? ("standard" as const)
        : isTirionRepairSuggestion(record.proposal)
          ? ("legacy_local" as const)
          : ("unknown" as const),
      outcomes: this.store.listRepairOutcomes(proposalId),
    };
  }

  /**
   * List persisted repair proposals, optionally scoped to a run.
   */
  listProposals(runId?: number) {
    return this.store.listRepairProposals(runId);
  }

  /**
   * Approve a standard AI repair proposal.
   */
  approveRepair(proposalId: number): void {
    const stored = this.loadProposal(proposalId);

    if (stored.status !== "pending_review") {
      throw new Error(
        `Proposal ${proposalId} cannot be approved because its status is "${stored.status}".`,
      );
    }

    approveRepairProposal(proposalId, this.store);
  }

  /**
   * Reject a standard AI repair proposal.
   */
  rejectRepair(proposalId: number): void {
    const stored = this.loadProposal(proposalId);

    if (stored.status !== "pending_review") {
      throw new Error(
        `Proposal ${proposalId} cannot be rejected because its status is "${stored.status}".`,
      );
    }

    rejectRepairProposal(proposalId, this.store);
    this.proposals.delete(proposalId);
  }

  /**
   * Apply an approved standard AI repair proposal.
   */
  async applyRepair(
    proposalId: number,
    runId: number,
    verifyOptions?: Partial<RepairOptions>,
  ): Promise<RepairOutcome> {
    const stored = this.loadProposal(proposalId);

    if (stored.runId !== runId) {
      throw new Error(
        `Proposal ${proposalId} belongs to run ${stored.runId}, not run ${runId}.`,
      );
    }

    if (stored.status !== "approved") {
      throw new Error(
        `Proposal ${proposalId} has status "${stored.status}". Only approved proposals can be applied.`,
      );
    }

    if (!this.store.isRepairProposalApproved(proposalId)) {
      throw new Error(
        `Proposal ${proposalId} is not approved in persistent storage.`,
      );
    }

    return applyApprovedRepair(
      this.repoPath,
      runId,
      proposalId,
      stored.proposal,
      this.store,
      {
        ...this.options.repair,
        ...verifyOptions,
      },
    );
  }

  /**
   * Load a Tirion/local-model repair proposal from SQLite.
   * Uses the actual camelCase fields returned by EvidenceStore.
   */
  loadTirionProposal(
    proposalId: number,
  ): {
    proposal: TirionRepairSuggestion;
    runId: number;
    status: string;
    approved: boolean;
  } | null {
    const record = this.store.getRepairProposal(proposalId);

    if (!record) {
      return null;
    }

    const proposal: unknown = record.proposal;

    if (!isTirionRepairSuggestion(proposal)) {
      return null;
    }

    return {
      proposal,
      runId: record.runId,
      status: record.status,
      approved: record.status === "approved",
    };
  }

  /**
   * Approve a Tirion/local-model repair proposal.
   * This is separate from standard AI proposal approval.
   */
  approveTirionRepair(proposalId: number): void {
    const stored = this.loadTirionProposal(proposalId);

    if (!stored) {
      throw new Error(
        `Tirion proposal ${proposalId} was not found or contains invalid proposal data.`,
      );
    }

    if (stored.status !== "pending_review") {
      throw new Error(
        `Tirion proposal ${proposalId} cannot be approved because its status is "${stored.status}".`,
      );
    }

    this.store.reviewRepairProposal(proposalId, true);
  }

  /**
   * Reject a Tirion/local-model repair proposal.
   */
  rejectTirionRepair(proposalId: number): void {
    const stored = this.loadTirionProposal(proposalId);

    if (!stored) {
      throw new Error(
        `Tirion proposal ${proposalId} was not found or contains invalid proposal data.`,
      );
    }

    if (stored.status !== "pending_review") {
      throw new Error(
        `Tirion proposal ${proposalId} cannot be rejected because its status is "${stored.status}".`,
      );
    }

    this.store.reviewRepairProposal(proposalId, false);
  }

  /**
   * Apply an approved Tirion/local-model repair proposal.
   *
   * Checks proposal identity, run ownership, and persistent approval.
   * Verification and rollback are handled by tirionExecuteRepair.
   */
  async applyTirionRepair(
    proposalId: number,
    runId: number,
    verifyOptions?: Partial<RepairOptions>,
  ): Promise<Awaited<ReturnType<typeof tirionExecuteRepair>>> {
    const stored = this.loadTirionProposal(proposalId);

    if (!stored) {
      throw new Error(
        `Tirion proposal ${proposalId} was not found in SQLite.`,
      );
    }

    if (stored.runId !== runId) {
      throw new Error(
        `Tirion proposal ${proposalId} belongs to run ${stored.runId}, not run ${runId}.`,
      );
    }

    if (!stored.approved) {
      throw new Error(
        `Tirion proposal ${proposalId} has status "${stored.status}". Only approved proposals can be applied.`,
      );
    }

    if (!this.store.isRepairProposalApproved(proposalId)) {
      throw new Error(
        `Tirion proposal ${proposalId} is not approved in persistent storage.`,
      );
    }

    const effective = {
      ...this.options.repair,
      ...verifyOptions,
    };

    return tirionExecuteRepair(stored.proposal, {
      cwd: this.repoPath,
      repeats: effective.repeats ?? 3,
      timeoutMs: effective.timeoutMs ?? 120_000,
      signal: effective.signal,
      reviewed: true,
      store: this.store,
      proposalId,
      runId,
    });
  }

  /**
   * Return pending proposal IDs from SQLite.
   * Includes proposals created before this agent session.
   */
  getPendingSessionProposals(): number[] {
    const records = this.store.listRepairProposals();

    return records
      .filter(
        (record) => record.status === "pending_review",
      )
      .map((record) => record.id);
  }

  async isLocalModelAvailable(): Promise<boolean> {
    return this.modelAdvisor.isAvailable();
  }

  getModelName(): string {
    return this.modelAdvisor.getModelName();
  }
}
