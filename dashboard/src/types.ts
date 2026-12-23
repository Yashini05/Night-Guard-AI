export interface HealthResponse {
  status: string;
  timestamp: string;
  nodeVersion: string;
  repoPath: string;
  dbPath: string;
  dbSizeBytes: number;
  memory: {
    totalMiB: number;
    freeMiB: number;
    usedPercent: number;
    processRssMiB: number;
    safeForSonarQube: boolean;
  };
  activeScan: boolean;
  ollama: { available: boolean; host: string; models: string[] };
  tirion: { available: boolean; version?: string; bin: string };
  sonarQube: {
    available: boolean;
    hostUrl: string;
    reason: string | null;
    scannerAvailable: boolean;
  };
  omega: { hasEvidence: boolean; evidence: Record<string, unknown> | null };
  overnight: {
    running: boolean;
    pid: number | null;
    staleLock: boolean;
    status: string;
    elapsedMs: number;
  };
}

export interface RunSummary {
  id: number;
  repoPath: string;
  repoName: string;
  testCommand: string | null;
  totalTests: number;
  totalRuns: number;
  totalPassing: number;
  totalFailing: number;
  totalTimedOut: number;
  totalInterrupted: number;
  potentiallyFlakyCount: number;
  totalDurationMs: number;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
}

export interface IndividualRun {
  id: number;
  runIndex: number;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  interrupted: boolean;
  passed: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface TestResultRecord {
  id: number;
  runId: number;
  testFile: string | null;
  command: string;
  classification: string;
  passingRuns: number;
  failingRuns: number;
  timedOutRuns: number;
  interruptedRuns: number;
  potentiallyFlaky: boolean;
  consistentlyPassing: boolean;
  consistentlyFailing: boolean;
  individualRuns: IndividualRun[];
}

export interface FingerprintRecord {
  id: number;
  runId: number;
  fingerprint: string;
  category: string;
  representativeMessage: string;
  failureCount: number;
  testFiles: string[];
  firstSeenAt: string;
  lastSeenAt: string | null;
}

export interface OvernightCycle {
  cycleNumber: number;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number;
  attempts: number;
  runId?: number | null;
  sessionId?: number | null;
  failures?: number;
  proposalsQueued?: number;
  sonarStatus?: string;
  error?: string;
}

export interface OvernightState {
  version: number;
  repoPath: string;
  status: string;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  elapsedMs: number;
  totalCyclesCompleted: number;
  totalCyclesFailed: number;
  totalCyclesSkipped: number;
  totalProposalsQueued: number;
  autoApplyRepairs: boolean;
  cycles: OvernightCycle[];
}

export interface OverviewResponse {
  metrics: {
    totalRuns: number;
    totalTestRuns: number;
    totalPassing: number;
    totalFailing: number;
    totalTimedOut: number;
    totalInterrupted: number;
    passRate: number;
    latestFlakyCount: number;
    pendingProposals: number;
    approvedProposals: number;
    verifiedRepairs: number;
    rolledBackRepairs: number;
    rejectedRepairs: number;
    totalProposals: number;
    totalOutcomes: number;
    totalSessions: number;
    completedSessions: number;
    interruptedSessions: number;
  };
  latestRun: RunSummary | null;
  latestTestResults: TestResultRecord[];
  recentRuns: RunSummary[];
  overnight: {
    running: boolean;
    pid: number | null;
    staleLock: boolean;
    state: OvernightState | null;
    elapsedMs: number;
  };
}

export interface ProposalRecord {
  id: number;
  runId: number;
  fingerprint: string;
  status: string;
  kind: string;
  targetFile: string;
  title: string;
  description: string;
  verificationCommand: string;
  reviewedAt: string | null;
  createdAt: string;
  proposal: Record<string, unknown>;
  outcomes: Array<{
    id: number;
    proposalId: number;
    status: string;
    outcome: Record<string, unknown>;
    createdAt: string;
  }>;
  verifications: Array<{
    id: number;
    runId: number;
    proposalId: number | null;
    status: string;
    verification: Record<string, unknown>;
    createdAt: string;
  }>;
}

export interface InvestigationRecord {
  id: number;
  runId: number;
  fingerprint: string;
  status: string;
  evidence: Record<string, unknown>;
  createdAt: string;
}

export interface SessionRecord {
  id: number;
  repoPath: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  completedSteps: string[];
  nextStep: string | null;
  steps: Array<{ stepKey: string; status: string; output: unknown }>;
}

export interface OvernightResponse {
  running: boolean;
  pid: number | null;
  lock: { pid: number; startedAt: string; repoPath: string } | null;
  staleLock: boolean;
  state: OvernightState | null;
  elapsedMs: number;
  logTail: string[];
  errTail: string[];
  autoApplyRepairs: boolean;
  recentSessions: Array<{
    id: number;
    status: string;
    created_at: string;
    updated_at: string;
  }>;
}

export interface ReportsResponse {
  files: Array<{ name: string; sizeBytes: number; modifiedAt: string }>;
  selectedName: string | null;
  content: string | null;
}

export interface SonarQubeLatestResult {
  status: "passed" | "failed" | "warning" | "unavailable" | "error";
  mode?: "cloud" | "server";
  hostUrl?: string;
  projectKey?: string;
  organization?: string | null;
  projectUrl?: string | null;
  analysisId?: string | null;
  qualityGate?: "OK" | "WARN" | "ERROR" | "NONE" | null;
  conditions?: Array<{
    metricKey: string;
    status: string;
    actualValue: string;
    errorThreshold?: string;
  }>;
  issues?: Array<{
    key: string;
    rule: string;
    severity: string;
    type: string;
    file: string;
    line: number | null;
    message: string;
    status: string;
  }>;
  totalIssues?: number;
  scannerExecuted?: boolean;
  scannerAvailable?: boolean;
  tokenConfigured?: boolean;
  httpStatus?: number | null;
  errorKind?: string | null;
  reason?: string;
  checkedAt?: string;
}

export interface SonarQubeResponse {
  status: string;
  mode?: "cloud" | "server";
  hostUrl: string;
  projectKey?: string;
  organization?: string | null;
  projectUrl?: string | null;
  tokenConfigured?: boolean;
  qualityGateStatus?: string;
  latestResult?: SonarQubeLatestResult | null;
  reason: string | null;
  scannerAvailable: boolean;
  freeMemoryMiB: number;
  safeMemoryForSonarQube: boolean;
  history: Array<{
    id: number;
    runId: number;
    proposalId: number | null;
    status: string;
    verification: Record<string, unknown>;
    createdAt: string;
  }>;
}

export interface OmegaResponse {
  firstRunEvidence: Record<string, unknown> | null;
  contractProof: Record<string, unknown> | null;
  workflowProof: Record<string, unknown> | null;
  evalProof: Record<string, unknown> | null;
  simulationProof: Record<string, unknown> | null;
  releaseProof: Record<string, unknown> | null;
  releases: Record<string, unknown> | null;
}
