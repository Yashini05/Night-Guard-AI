/**
 * NightGuard AI CLI
 * Repository scanning, repeated test execution, flaky detection,
 * failure investigation, SonarQube integration, AI repair proposals,
 * human approval, targeted verified repair application with rollback,
 * and persistent SQLite session recovery.
 */

import { basename, resolve } from "node:path";
import { writeFileSync } from "node:fs";

import { scanRepository, type RepoMetadata } from "./scanner.js";
import { discoverTestsFromMetadata, type DiscoveryResult } from "./discovery.js";
import { executeTestFiles, type ExecuteResult } from "./executor.js";
import { classifyAll, summarizeFlaky, type FlakySummary } from "./flaky.js";
import { groupFailuresFromResults, type FailureFingerprint } from "./fingerprint.js";
import { EvidenceStore, saveExecutionToStore } from "./store.js";
import { generateReport } from "./report.js";
import { NightGuardAgent, type AgentInvestigation } from "./agent.js";
import { buildTargetedVerificationCommand } from "./repair.js";
import { SessionManager, type PipelineStepKey } from "./session.js";
import { analyzeWithSonarQube, type SonarQubeResult } from "./sonarqube.js";
import { runOvernightLoop } from "./overnight.js";
import {
  generateRepairProposal as ollamaLegacyGenerateRepairProposal,
  generateRepairProposalWithTirionCli,
  isTirionCliAvailable,
} from "./tirion-integration.js";
import { redactErrorMessage, redactValue } from "./redact.js";

interface CliArgs {
  repoPath: string;
  repeats: number;
  verifyRepeats: number;
  timeoutMs: number;
  reportOut?: string;
  dbPath?: string;
  proposeRepairs: boolean;
  tirionProposeRepairs: boolean;
  listProposals: boolean;
  inspect?: number;
  approve?: number;
  reject?: number;
  apply?: number;
  runId?: number;
  verifySonarQube: boolean;
  listSessions: boolean;
  sessionStatus?: number;
  resume?: number;
  overnight: boolean;
  overnightIntervalMs: number;
  overnightDurationMs: number;
  overnightMaxCycles?: number;
  sonarQube: boolean;
  sonarProjectKey?: string;
  sonarScan: boolean;
  sonarUrl?: string;
}

function printUsage(): void {
  console.log("NightGuard AI - Autonomous Reliability Engineering");
  console.log("");
  console.log("Usage: npx tsx src/cli.ts [repository-path] [options]");
  console.log("");
  console.log("Analysis:");
  console.log("  --repeats N              Repeated test runs per file (default: 3)");
  console.log("  --timeout-ms N           Timeout per test run in ms (default: 120000)");
  console.log("  --report-out PATH        Markdown report output path");
  console.log("  --db-path PATH           SQLite database path");
  console.log("");
  console.log("AI repair workflow (Tirion CLI & local Ollama, human approval required):");
  console.log("  --propose-repairs        Generate repair proposals via local Ollama");
  console.log("  --tirion-propose-repairs Generate repair proposals via Tirion CLI (fallback: Ollama)");
  console.log("  --list-proposals         List persisted repair proposals");
  console.log("  --inspect ID             Inspect a saved proposal (read-only)");
  console.log("  --approve ID             Approve a pending proposal");
  console.log("  --reject ID              Reject a pending proposal");
  console.log("  --apply ID --run-id RUN  Apply an approved proposal with targeted verification");
  console.log("  --verify-repeats N       Targeted verification repeats on apply (default: 3)");
  console.log("  (Aliases: --tirion-inspect, --tirion-approve, --tirion-reject, --tirion-apply)");
  console.log("");
  console.log("Persistent session recovery:");
  console.log("  --list-sessions          List saved workflow sessions");
  console.log("  --session-status ID      Show step-by-step status for a session");
  console.log("  --resume ID              Resume an incomplete/interrupted session");
  console.log("");
  console.log("SonarQube integration:");
  console.log("  --sonarqube              Query SonarQube quality gate and issues");
  console.log("  --sonarqube-project KEY  SonarQube project key");
  console.log("  --sonarqube-scan         Run sonar-scanner CLI if installed");
  console.log("  --sonarqube-url URL      SonarQube server URL (default: SONAR_HOST_URL or http://127.0.0.1:9000)");
  console.log("  --verify-sonarqube       Re-check SonarQube quality gate after --apply passes tests");
  console.log("");
  console.log("Unattended overnight runner (never auto-applies repairs):");
  console.log("  --overnight              Run repeated scheduled scans in a crash-safe loop");
  console.log("  --overnight-interval-ms N  Delay between cycles in ms (default: 900000 / 15m)");
  console.log("  --overnight-duration-ms N  Total window in ms (default: 21600000 / 6h)");
  console.log("  --overnight-max-cycles N   Optional cycle cap");
  console.log("");
  console.log("  --help                   Show this help");
}

function positiveInteger(value: string | undefined, option: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${option} requires a positive integer.`);
  }
  return parsed;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    repoPath: "",
    repeats: 3,
    verifyRepeats: 3,
    timeoutMs: 120_000,
    proposeRepairs: false,
    tirionProposeRepairs: false,
    listProposals: false,
    verifySonarQube: false,
    listSessions: false,
    overnight: false,
    overnightIntervalMs: 15 * 60 * 1000,
    overnightDurationMs: 6 * 60 * 60 * 1000,
    sonarQube: false,
    sonarScan: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }

    if (arg === "--repeats") {
      args.repeats = positiveInteger(argv[++i], arg);
      if (args.repeats > 100) throw new Error("--repeats cannot exceed 100.");
      continue;
    }

    if (arg === "--verify-repeats") {
      args.verifyRepeats = positiveInteger(argv[++i], arg);
      if (args.verifyRepeats > 20) throw new Error("--verify-repeats cannot exceed 20.");
      continue;
    }

    if (arg === "--timeout-ms") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error("--timeout-ms must be positive.");
      }
      args.timeoutMs = value;
      continue;
    }

    if (arg === "--report-out") {
      const value = argv[++i];
      if (!value) throw new Error("--report-out requires a path.");
      args.reportOut = value;
      continue;
    }

    if (arg === "--db-path") {
      const value = argv[++i];
      if (!value) throw new Error("--db-path requires a path.");
      args.dbPath = value;
      continue;
    }

    if (arg === "--propose-repairs") {
      args.proposeRepairs = true;
      continue;
    }

    if (arg === "--tirion-propose-repairs") {
      args.tirionProposeRepairs = true;
      continue;
    }

    if (arg === "--list-proposals") {
      args.listProposals = true;
      continue;
    }

    if (arg === "--inspect" || arg === "--tirion-inspect") {
      args.inspect = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg === "--approve" || arg === "--tirion-approve") {
      args.approve = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg === "--reject" || arg === "--tirion-reject") {
      args.reject = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg === "--apply" || arg === "--tirion-apply") {
      args.apply = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg === "--run-id") {
      args.runId = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg === "--list-sessions") {
      args.listSessions = true;
      continue;
    }

    if (arg === "--session-status") {
      args.sessionStatus = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg === "--resume") {
      args.resume = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg === "--sonarqube") {
      args.sonarQube = true;
      continue;
    }

    if (arg === "--sonarqube-project") {
      const value = argv[++i];
      if (!value) throw new Error("--sonarqube-project requires a project key.");
      args.sonarProjectKey = value;
      args.sonarQube = true;
      continue;
    }

    if (arg === "--sonarqube-scan") {
      args.sonarScan = true;
      args.sonarQube = true;
      continue;
    }

    if (arg === "--sonarqube-url") {
      const value = argv[++i];
      if (!value) throw new Error("--sonarqube-url requires a URL.");
      args.sonarUrl = value;
      args.sonarQube = true;
      continue;
    }

    if (arg === "--verify-sonarqube") {
      args.verifySonarQube = true;
      continue;
    }

    if (arg === "--overnight") {
      args.overnight = true;
      continue;
    }

    if (arg === "--overnight-interval-ms") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("--overnight-interval-ms must be >= 0.");
      }
      args.overnightIntervalMs = value;
      continue;
    }

    if (arg === "--overnight-duration-ms") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("--overnight-duration-ms must be >= 0.");
      }
      args.overnightDurationMs = value;
      continue;
    }

    if (arg === "--overnight-max-cycles") {
      args.overnightMaxCycles = positiveInteger(argv[++i], arg);
      continue;
    }

    if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    }

    if (args.repoPath) {
      throw new Error("Only one repository path can be supplied.");
    }

    args.repoPath = arg;
  }

  const standaloneActions = [
    args.listProposals,
    args.inspect !== undefined,
    args.approve !== undefined,
    args.reject !== undefined,
    args.apply !== undefined,
    args.listSessions,
    args.sessionStatus !== undefined,
  ].filter(Boolean).length;

  if (standaloneActions > 1) {
    throw new Error("Choose only one proposal or session management action.");
  }

  if (standaloneActions > 0 && args.resume !== undefined) {
    throw new Error("--resume cannot be combined with proposal or session query actions.");
  }

  if (standaloneActions > 0 && (args.proposeRepairs || args.tirionProposeRepairs)) {
    throw new Error("Management actions cannot be combined with proposal generation.");
  }

  if (args.apply !== undefined && args.runId === undefined) {
    throw new Error("--apply requires --run-id.");
  }

  if (args.runId !== undefined && args.apply === undefined) {
    throw new Error("--run-id is only valid with --apply.");
  }

  if (!args.repoPath && (standaloneActions > 0 || args.resume !== undefined)) {
    args.repoPath = ".";
  }

  if (!args.repoPath) {
    printUsage();
    throw new Error("Repository path is required.");
  }

  return args;
}

function isTestSourceFile(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").toLowerCase();
  const fileName = normalized.split("/").pop() ?? normalized;

  return (
    /(?:^|\/)__tests__(?:\/|$)/.test(normalized) ||
    /(?:^|\/)tests?(?:\/|$)/.test(normalized) ||
    /\.(?:test|spec)\.[^.]+$/.test(fileName)
  );
}

function selectApplicationSource(
  finding: AgentInvestigation["findings"]["findings"][number],
) {
  const candidates = finding.sourceContext ?? [];

  const importedSource = candidates.find(
    (source) =>
      !isTestSourceFile(source.file) &&
      source.relevance.some((reason) =>
        reason.startsWith("Imported by test file"),
      ),
  );

  if (importedSource) return importedSource;

  return candidates.find(
    (source) =>
      !isTestSourceFile(source.file) &&
      source.relevance.some((reason) =>
        reason.startsWith("Referenced by failure output or stack trace"),
      ),
  );
}

function appendInvestigationReport(
  report: string,
  investigation: AgentInvestigation,
): string {
  let output = report;

  output += "\n\n# NightGuard AI - Failure Investigation\n\n";
  output += `**Run ID:** ${investigation.runId}\n\n`;
  output += `**Analyzed:** ${investigation.reasoning.totalAnalyzed} failure fingerprints\n\n`;
  output += `**Unresolved:** ${investigation.reasoning.unresolved}\n\n`;
  output += "## Root-cause assessments\n\n";

  if (investigation.reasoning.diagnoses.length === 0) {
    output += "No failure diagnoses were produced.\n";
  }

  for (const diagnosis of investigation.reasoning.diagnoses) {
    output += `### ${diagnosis.likelyCause}\n\n`;
    output += `- **Category:** ${diagnosis.category}\n`;
    output += `- **Confidence:** ${diagnosis.confidence}\n`;
    output += `- **Human review required:** Yes\n`;
    output += `- **Fingerprint:** \`${diagnosis.fingerprint}\`\n\n`;
    output += `${diagnosis.explanation}\n\n`;
    output += "**Supporting evidence:**\n\n";

    for (const evidence of diagnosis.evidence) {
      output += `- ${evidence.replace(/\n/g, " ").slice(0, 500)}\n`;
    }

    output += "\n**Recommended actions:**\n\n";

    for (const action of diagnosis.recommendedActions) {
      output += `- ${action}\n`;
    }

    output += "\n---\n\n";
  }

  output += "## Source investigation\n\n";
  output += "These findings contain source context and heuristic hypotheses.\n\n";
  output += "```json\n";
  output += JSON.stringify(redactValue(investigation.findings), null, 2);
  output += "\n```\n";

  return output;
}

async function handleManagementAction(
  args: CliArgs,
  agent: NightGuardAgent,
  sessions: SessionManager,
  signal: AbortSignal,
): Promise<boolean> {
  if (args.listSessions) {
    const all = sessions.listSessions();
    console.log("\n========================================");
    console.log("      NIGHTGUARD WORKFLOW SESSIONS");
    console.log("========================================");
    if (all.length === 0) {
      console.log("No workflow sessions recorded.");
      return true;
    }
    for (const row of all) {
      const snap = sessions.getSnapshot(row.id);
      console.log(
        `#${row.id} | status=${row.status} | completed=${snap?.completedSteps.length ?? 0} | next=${snap?.nextStep ?? "done"} | repo=${row.repo_path}`,
      );
    }
    return true;
  }

  if (args.sessionStatus !== undefined) {
    const snap = sessions.getSnapshot(args.sessionStatus);
    if (!snap) {
      throw new Error(`Session ${args.sessionStatus} not found.`);
    }
    console.log(JSON.stringify(snap, null, 2));
    return true;
  }

  if (args.listProposals) {
    const proposals = agent.listProposals();
    console.log("\n========================================");
    console.log("      NIGHTGUARD REPAIR PROPOSALS");
    console.log("========================================");
    if (proposals.length === 0) {
      console.log("No repair proposals recorded.");
      return true;
    }
    for (const item of proposals) {
      const obj = item.proposal as Record<string, unknown>;
      const target =
        typeof obj?.targetFile === "string"
          ? obj.targetFile
          : Array.isArray(obj?.targetFiles)
            ? String(obj.targetFiles[0] ?? "")
            : "unknown";
      console.log(
        `#${item.id} | run=${item.runId} | status=${item.status} | target=${target} | fp=${item.fingerprint}`,
      );
    }
    return true;
  }

  if (args.inspect !== undefined) {
    const inspected = agent.inspectProposal(args.inspect);
    if (!inspected) {
      throw new Error(`Repair proposal ${args.inspect} not found.`);
    }
    console.log("\n========================================");
    console.log("      NIGHTGUARD PROPOSAL INSPECTION");
    console.log("========================================");
    console.log(`Proposal ID: ${inspected.id}`);
    console.log(`Run ID: ${inspected.runId}`);
    console.log(`Kind: ${inspected.kind}`);
    console.log(`Status: ${inspected.status}`);
    console.log(`Fingerprint: ${inspected.fingerprint}`);
    console.log(`Created: ${inspected.createdAt}`);
    console.log(`Reviewed: ${inspected.reviewedAt ?? "Not reviewed"}`);
    console.log("\nSaved proposal:");
    console.log(JSON.stringify(inspected.proposal, null, 2));
    if (inspected.outcomes.length > 0) {
      console.log("\nRecorded outcomes:");
      console.log(JSON.stringify(inspected.outcomes, null, 2));
    }
    console.log("\nInspection only. No files or approvals were changed.");
    return true;
  }

  if (args.approve !== undefined) {
    const inspected = agent.inspectProposal(args.approve);
    if (!inspected) {
      throw new Error(`Repair proposal ${args.approve} not found.`);
    }
    if (inspected.kind === "legacy_local") {
      agent.approveTirionRepair(args.approve);
    } else {
      agent.approveRepair(args.approve);
    }
    console.log(`[NightGuard] Proposal ${args.approve} approved.`);
    return true;
  }

  if (args.reject !== undefined) {
    const inspected = agent.inspectProposal(args.reject);
    if (!inspected) {
      throw new Error(`Repair proposal ${args.reject} not found.`);
    }
    if (inspected.kind === "legacy_local") {
      agent.rejectTirionRepair(args.reject);
    } else {
      agent.rejectRepair(args.reject);
    }
    console.log(`[NightGuard] Proposal ${args.reject} rejected.`);
    return true;
  }

  if (args.apply !== undefined && args.runId !== undefined) {
    const inspected = agent.inspectProposal(args.apply);
    if (!inspected) {
      throw new Error(`Repair proposal ${args.apply} not found.`);
    }
    console.log(
      `[NightGuard] Applying approved proposal ${args.apply} (targeted verification repeats: ${args.verifyRepeats})...`,
    );
    const verifyOptions = {
      repeats: args.verifyRepeats,
      timeoutMs: args.timeoutMs,
      signal,
    };
    const outcome =
      inspected.kind === "legacy_local"
        ? await agent.applyTirionRepair(args.apply, args.runId, verifyOptions)
        : await agent.applyRepair(args.apply, args.runId, verifyOptions);
    console.log(JSON.stringify(outcome, null, 2));

    if (args.verifySonarQube) {
      const testsPassed =
        ("status" in outcome && outcome.status === "applied_and_verified") ||
        ("succeeded" in outcome && outcome.succeeded === true);
      if (testsPassed) {
        console.log("\n[SonarQube] Running post-repair quality gate check...");
        const postSonar = await analyzeWithSonarQube(resolve(args.repoPath), {
          hostUrl: args.sonarUrl,
          projectKey: args.sonarProjectKey,
          runScanner: args.sonarScan,
          timeoutMs: args.timeoutMs,
          proposalId: args.apply,
          runId: args.runId,
        });
        console.log(JSON.stringify(postSonar, null, 2));
        if (postSonar.status === "failed" || postSonar.status === "error") {
          process.exitCode = 1;
        }
      } else {
        console.log("[SonarQube] Skipping post-repair check because targeted test verification did not pass.");
      }
    }
    return true;
  }

  return false;
}

async function generateRepairProposals(
  repoPath: string,
  agent: NightGuardAgent,
  investigation: AgentInvestigation,
  fingerprints: FailureFingerprint[],
  frameworkCommand: string | null,
): Promise<number> {
  console.log("\n[NightGuard] AI repair proposal generation (local Ollama)");

  const findings = investigation.findings.findings;

  const eligibleFindings = findings
    .map((finding) => ({
      finding,
      source: selectApplicationSource(finding),
      fingerprint: fingerprints.find((item) => item.fingerprint === finding.fingerprint),
    }))
    .filter(
      (item) =>
        item.finding.fingerprint &&
        item.source?.file &&
        item.finding.hypotheses?.[0] &&
        item.fingerprint,
    );

  if (eligibleFindings.length === 0) {
    console.log("[NightGuard] No application source target identified.");
    console.log("[NightGuard] Test-only failures are not eligible for automated repair.");
    return 0;
  }

  console.log(`[NightGuard] Local model: ${agent.getModelName()}`);

  if (!(await agent.isLocalModelAvailable())) {
    console.log("[NightGuard] Local Ollama model is unavailable. Skipping proposals.");
    return 0;
  }

  let created = 0;

  for (const { finding, source, fingerprint } of eligibleFindings) {
    if (created >= 5) break;
    if (!source || !fingerprint) continue;

    // Build a targeted verification command covering only the failing test file(s).
    const targetedCommand = buildTargetedVerificationCommand(
      repoPath,
      fingerprint.testFiles,
      frameworkCommand,
    );

    if (!targetedCommand) {
      console.log(
        `[NightGuard] Skipping ${source.file}: no valid failing test file for targeted verification.`,
      );
      continue;
    }

    const hypothesis = finding.hypotheses[0];

    const result = await agent.proposeAiRepair({
      runId: investigation.runId,
      fingerprint,
      targetFile: source.file,
      hypothesis: `${hypothesis.title}: ${hypothesis.explanation}`,
      testCommand: targetedCommand,
    });

    console.log(`\n[NightGuard] Proposal result (${source.file}): ${result.status}`);
    console.log(`[NightGuard] Verification command: ${targetedCommand}`);
    console.log(result.explanation);

    if (result.status === "proposal_created" && result.proposalId !== undefined) {
      created++;
      console.log(`[NightGuard] Proposal ID: ${result.proposalId}`);
      console.log(
        `[NightGuard] Inspect: npx tsx src/cli.ts --inspect ${result.proposalId}`,
      );
      console.log(
        `[NightGuard] Approve: npx tsx src/cli.ts --approve ${result.proposalId}`,
      );
      console.log(
        `[NightGuard] Apply:   npx tsx src/cli.ts --apply ${result.proposalId} --run-id ${investigation.runId}`,
      );
    }
  }

  console.log(`\n[NightGuard] Repair proposals created: ${created}`);
  return created;
}

async function generateTirionRepairProposals(
  repoPath: string,
  store: EvidenceStore,
  investigation: AgentInvestigation,
  fingerprints: FailureFingerprint[],
  metadata: RepoMetadata,
  frameworkCommand: string | null,
  timeoutMs: number,
): Promise<number> {
  console.log("\n[NightGuard] Tirion build repair proposal generation");

  const eligibleFindings = investigation.findings.findings
    .map((finding) => ({
      finding,
      source: selectApplicationSource(finding),
      fingerprint: fingerprints.find((item) => item.fingerprint === finding.fingerprint),
    }))
    .filter(
      (item) =>
        item.finding.fingerprint &&
        item.source?.file &&
        item.fingerprint,
    );

  if (eligibleFindings.length === 0) {
    console.log("[NightGuard] No application source target identified for Tirion.");
    return 0;
  }

  const tirionStatus = await isTirionCliAvailable();
  console.log(
    tirionStatus.available
      ? `[NightGuard] Tirion CLI detected: ${tirionStatus.version ?? tirionStatus.bin}`
      : "[NightGuard] Tirion CLI unavailable; falling back to local Ollama proposal generator.",
  );

  let created = 0;

  for (const { source, fingerprint } of eligibleFindings) {
    if (created >= 5) break;
    if (!source || !fingerprint) continue;

    const targetedCommand = buildTargetedVerificationCommand(
      repoPath,
      fingerprint.testFiles,
      frameworkCommand,
    );

    if (!targetedCommand) {
      console.log(
        `[NightGuard] Skipping ${source.file}: no valid failing test file for targeted verification.`,
      );
      continue;
    }

    const commonOptions = {
      cwd: repoPath,
      model: process.env.NIGHTGUARD_MODEL ?? process.env.OLLAMA_MODEL,
      timeoutMs,
      targetFile: source.file,
      verificationCommand: targetedCommand,
      store,
      runId: investigation.runId,
    };

    const result = tirionStatus.available
      ? await generateRepairProposalWithTirionCli(fingerprint, metadata, commonOptions)
      : await ollamaLegacyGenerateRepairProposal(fingerprint, metadata, commonOptions);

    console.log(`\n[NightGuard] Tirion proposal result (${source.file}): ${result.status}`);
    console.log(`[NightGuard] Verification command: ${targetedCommand}`);

    if (result.status === "proposal" && result.suggestion) {
      created++;
      console.log(`[NightGuard] Proposal ID: ${result.proposalId ?? "not persisted"}`);
      console.log(`[NightGuard] Proposed change: ${result.suggestion.fixDescription}`);
      if ("tirionSessionId" in result && result.tirionSessionId) {
        console.log(`[NightGuard] Tirion Session ID: ${result.tirionSessionId}`);
      }
      console.log(`[NightGuard] Inspect: npx tsx src/cli.ts --inspect ${result.proposalId}`);
      console.log(`[NightGuard] Approve: npx tsx src/cli.ts --approve ${result.proposalId}`);
      console.log(
        `[NightGuard] Apply:   npx tsx src/cli.ts --apply ${result.proposalId} --run-id ${investigation.runId}`,
      );
    } else {
      console.log(result.reason ?? "No Tirion proposal was generated.");
    }
  }

  console.log(`\n[NightGuard] Tirion repair proposals created: ${created}`);
  return created;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  console.log("");
  console.log("========================================");
  console.log("             NIGHTGUARD AI");
  console.log("   Autonomous Reliability Engineering");
  console.log("========================================");

  const store = new EvidenceStore({
    dbPath: args.dbPath,
  });
  const sessions = new SessionManager(store);

  const abortController = new AbortController();
  let activeSessionId: number | null = null;
  let activeStep: PipelineStepKey | null = null;

  const onSignal = () => {
    abortController.abort();
    if (activeSessionId !== null && activeStep !== null) {
      try {
        sessions.interruptStep(activeSessionId, activeStep, "Received termination signal");
      } catch {
        // Best-effort checkpoint during shutdown.
      }
    }
  };

  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.once("SIGHUP", onSignal);

  try {
    const initialAgent = new NightGuardAgent(args.repoPath, store, {
      repair: {
        timeoutMs: args.timeoutMs,
        repeats: args.verifyRepeats,
        signal: abortController.signal,
      },
    });

    if (await handleManagementAction(args, initialAgent, sessions, abortController.signal)) {
      return;
    }

    if (args.overnight) {
      const targetRepo = resolve(args.repoPath);
      console.log(
        `[NightGuard] Starting unattended overnight loop (interval=${args.overnightIntervalMs}ms, duration=${args.overnightDurationMs}ms, autoApply=false)`,
      );
      const loopState = await runOvernightLoop({
        repoPath: targetRepo,
        intervalMs: args.overnightIntervalMs,
        durationMs: args.overnightDurationMs,
        maxCycles: args.overnightMaxCycles,
        signal: abortController.signal,
        autoApplyRepairs: false,
        onCycle: async ({ cycleNumber, signal }) => {
          const sessionId = sessions.startSession({
            repoPath: targetRepo,
            repeats: args.repeats,
            timeoutMs: args.timeoutMs,
            proposeRepairs: args.proposeRepairs,
            sonarQube: args.sonarQube,
            sonarProjectKey: args.sonarProjectKey,
            reportOut: args.reportOut,
          });
          activeSessionId = sessionId;
          activeStep = "scan";
          sessions.beginStep(sessionId, "scan");
          const metadata = scanRepository(targetRepo);
          if (!metadata.exists) {
            throw new Error(`Repository does not exist: ${targetRepo}`);
          }
          sessions.completeStep(sessionId, "scan", metadata);

          activeStep = "discover";
          sessions.beginStep(sessionId, "discover");
          const discovery = discoverTestsFromMetadata(targetRepo, metadata);
          sessions.completeStep(sessionId, "discover", discovery);

          activeStep = "execute";
          sessions.beginStep(sessionId, "execute");
          const execution = await executeTestFiles(
            discovery.testFiles.map((tf) => ({ path: tf.path, framework: tf.framework })),
            {
              cwd: targetRepo,
              repeats: args.repeats,
              timeoutMs: args.timeoutMs,
              signal,
              frameworkCommand: discovery.framework?.testCommand ?? null,
            },
          );
          if (signal.aborted) {
            sessions.interruptStep(sessionId, "execute", "Overnight cycle interrupted");
            throw new Error("Overnight cycle interrupted.");
          }
          sessions.completeStep(sessionId, "execute", execution);

          activeStep = "classify";
          sessions.beginStep(sessionId, "classify");
          const flakySummary = summarizeFlaky(classifyAll(execution.results));
          const fingerprints = groupFailuresFromResults(execution.results);
          sessions.completeStep(sessionId, "classify", { flakySummary, fingerprints });

          activeStep = "persist";
          sessions.beginStep(sessionId, "persist");
          const runId = saveExecutionToStore(
            store,
            targetRepo,
            basename(targetRepo) || targetRepo,
            discovery,
            execution,
            fingerprints,
          );
          sessions.completeStep(sessionId, "persist", { runId });

          activeStep = "investigate";
          sessions.beginStep(sessionId, "investigate");
          const cycleAgent = new NightGuardAgent(targetRepo, store, {
            repair: { timeoutMs: args.timeoutMs, repeats: args.verifyRepeats, signal },
          });
          let investigation: AgentInvestigation | null = null;
          if (fingerprints.length > 0) {
            investigation = await cycleAgent.investigate(runId, fingerprints);
            sessions.completeStep(sessionId, "investigate", investigation);
          } else {
            sessions.skipStep(sessionId, "investigate", "No failures detected");
          }

          let sonarStatus: string | undefined;
          let sonarResult: SonarQubeResult | null = null;
          if (args.sonarQube) {
            activeStep = "sonarqube";
            sessions.beginStep(sessionId, "sonarqube");
            sonarResult = await analyzeWithSonarQube(targetRepo, {
              hostUrl: args.sonarUrl,
              projectKey: args.sonarProjectKey,
              runScanner: args.sonarScan,
              timeoutMs: args.timeoutMs,
              store,
              runId,
            });
            sonarStatus = sonarResult.status;
            sessions.completeStep(sessionId, "sonarqube", sonarResult);
          } else {
            sessions.skipStep(sessionId, "sonarqube", "SonarQube not requested");
          }

          let proposalsQueued = 0;
          if ((args.proposeRepairs || args.tirionProposeRepairs) && investigation) {
            activeStep = "propose_repairs";
            sessions.beginStep(sessionId, "propose_repairs");
            if (args.proposeRepairs) {
              proposalsQueued += await generateRepairProposals(
                targetRepo,
                cycleAgent,
                investigation,
                fingerprints,
                discovery.framework?.testCommand ?? null,
              );
            }
            if (args.tirionProposeRepairs) {
              proposalsQueued += await generateTirionRepairProposals(
                targetRepo,
                store,
                investigation,
                fingerprints,
                metadata,
                discovery.framework?.testCommand ?? null,
                args.timeoutMs,
              );
            }
            sessions.completeStep(sessionId, "propose_repairs", { proposalsQueued });
          } else {
            sessions.skipStep(sessionId, "propose_repairs", "Repair proposals not requested");
          }

          activeStep = "report";
          sessions.beginStep(sessionId, "report");
          if (args.reportOut) {
            const reportText = generateReport({
              repoPath: targetRepo,
              repoName: basename(targetRepo) || targetRepo,
              metadata,
              discovery,
              execution: { ...execution, errors: [...discovery.errors] },
              flakySummary,
              fingerprints,
              storedRunId: runId,
              sessionId,
              sonarQube: sonarResult,
            });
            writeFileSync(args.reportOut, reportText, "utf8");
          }
          sessions.completeStep(sessionId, "report", { cycleNumber, reportOut: args.reportOut ?? null });
          sessions.completeSession(sessionId);
          activeSessionId = null;
          activeStep = null;
          store.checkpointWal();

          return {
            runId,
            sessionId,
            failures: fingerprints.length,
            proposalsQueued,
            sonarStatus,
          };
        },
      });
      console.log(JSON.stringify(loopState, null, 2));
      return;
    }

    let snapshot;
    let effectiveRepoPath = resolve(args.repoPath);
    let effectiveRepeats = args.repeats;
    let effectiveTimeoutMs = args.timeoutMs;
    let effectiveProposeRepairs = args.proposeRepairs;
    let effectiveSonarQube = args.sonarQube;
    let effectiveSonarProjectKey = args.sonarProjectKey;
    let effectiveReportOut = args.reportOut;

    if (args.resume !== undefined) {
      snapshot = sessions.prepareResume(args.resume);
      activeSessionId = snapshot.sessionId;
      effectiveRepoPath = snapshot.repoPath;
      effectiveRepeats = snapshot.config.repeats;
      effectiveTimeoutMs = snapshot.config.timeoutMs;
      effectiveProposeRepairs = snapshot.config.proposeRepairs || args.proposeRepairs;
      effectiveSonarQube = Boolean(snapshot.config.sonarQube || args.sonarQube);
      effectiveSonarProjectKey = snapshot.config.sonarProjectKey ?? args.sonarProjectKey;
      effectiveReportOut = args.reportOut ?? snapshot.config.reportOut;
      console.log(
        `[NightGuard] Resuming session #${snapshot.sessionId} from step "${snapshot.nextStep ?? "report"}" (completed: ${snapshot.completedSteps.join(", ") || "none"})`,
      );
    } else {
      activeSessionId = sessions.startSession({
        repoPath: effectiveRepoPath,
        repeats: effectiveRepeats,
        timeoutMs: effectiveTimeoutMs,
        proposeRepairs: effectiveProposeRepairs,
        sonarQube: effectiveSonarQube,
        sonarProjectKey: effectiveSonarProjectKey,
        reportOut: effectiveReportOut,
      });
      snapshot = sessions.getSnapshot(activeSessionId)!;
      console.log(`[NightGuard] Started persistent session #${activeSessionId}`);
    }

    const repoName = basename(effectiveRepoPath) || effectiveRepoPath;
    const agent = new NightGuardAgent(effectiveRepoPath, store, {
      repair: {
        timeoutMs: effectiveTimeoutMs,
        repeats: args.verifyRepeats,
        signal: abortController.signal,
      },
    });

    // Step 1: Scan
    let metadata = sessions.getStepOutput<RepoMetadata>(snapshot, "scan");
    if (!metadata) {
      activeStep = "scan";
      sessions.beginStep(activeSessionId, "scan");
      console.log("\n[1/7] Scanning repository...");
      metadata = scanRepository(effectiveRepoPath);
      if (!metadata.exists) {
        throw new Error(`Repository does not exist: ${effectiveRepoPath}`);
      }
      sessions.completeStep(activeSessionId, "scan", metadata);
    } else {
      console.log("\n[1/7] Scanning repository... (reused from session)");
    }
    console.log("[NightGuard] Language:", metadata.language?.name ?? "unknown");
    console.log("[NightGuard] Framework:", metadata.testFramework?.name ?? "none detected");

    // Step 2: Discover
    let discovery = sessions.getStepOutput<DiscoveryResult>(snapshot, "discover");
    if (!discovery) {
      activeStep = "discover";
      sessions.beginStep(activeSessionId, "discover");
      console.log("\n[2/7] Discovering tests...");
      discovery = discoverTestsFromMetadata(effectiveRepoPath, metadata);
      sessions.completeStep(activeSessionId, "discover", discovery);
    } else {
      console.log("\n[2/7] Discovering tests... (reused from session)");
    }
    console.log("[NightGuard] Tests discovered:", discovery.totalDiscovered);

    // Step 3: Execute
    let execution = sessions.getStepOutput<ExecuteResult>(snapshot, "execute");
    if (!execution) {
      activeStep = "execute";
      sessions.beginStep(activeSessionId, "execute");
      console.log("\n[3/7] Executing repeated tests...");
      execution = await executeTestFiles(
        discovery.testFiles.map((testFile) => ({
          path: testFile.path,
          framework: testFile.framework,
        })),
        {
          cwd: effectiveRepoPath,
          repeats: effectiveRepeats,
          timeoutMs: effectiveTimeoutMs,
          signal: abortController.signal,
          frameworkCommand: discovery.framework?.testCommand ?? null,
        },
      );
      if (abortController.signal.aborted) {
        sessions.interruptStep(activeSessionId, "execute", "Test execution interrupted");
        throw new Error("Execution interrupted.");
      }
      sessions.completeStep(activeSessionId, "execute", execution);
    } else {
      console.log("\n[3/7] Executing repeated tests... (reused from session)");
    }
    console.log(
      `[NightGuard] ${execution.totalPassing} passing, ` +
        `${execution.totalFailing} failing, ` +
        `${execution.totalTimedOut} timed out, ` +
        `${execution.totalInterrupted} interrupted, ` +
        `${execution.potentiallyFlakyCount} potentially flaky.`,
    );

    // Step 4: Classify
    let classifyData = sessions.getStepOutput<{
      flakySummary: FlakySummary;
      fingerprints: FailureFingerprint[];
    }>(snapshot, "classify");
    if (!classifyData) {
      activeStep = "classify";
      sessions.beginStep(activeSessionId, "classify");
      console.log("\n[4/7] Classifying failures...");
      const flakyFindings = classifyAll(execution.results);
      const flakySummary = summarizeFlaky(flakyFindings);
      const fingerprints = groupFailuresFromResults(execution.results);
      classifyData = { flakySummary, fingerprints };
      sessions.completeStep(activeSessionId, "classify", classifyData);
    } else {
      console.log("\n[4/7] Classifying failures... (reused from session)");
    }
    const { flakySummary, fingerprints } = classifyData;
    console.log("[NightGuard] Failure fingerprints:", fingerprints.length);

    // Step 5: Persist
    let storedRunId = sessions.getStepOutput<{ runId: number }>(snapshot, "persist")?.runId ?? null;
    if (storedRunId === null) {
      activeStep = "persist";
      sessions.beginStep(activeSessionId, "persist");
      console.log("\n[5/7] Persisting run evidence...");
      storedRunId = saveExecutionToStore(
        store,
        effectiveRepoPath,
        repoName,
        discovery,
        execution,
        fingerprints,
      );
      sessions.completeStep(activeSessionId, "persist", { runId: storedRunId });
    } else {
      console.log("\n[5/7] Persisting run evidence... (reused from session)");
    }
    console.log("[NightGuard] Evidence saved. Run ID:", storedRunId);

    // Step 6: Investigate
    let investigation: AgentInvestigation | null = null;
    if (sessions.isStepCompleted(snapshot, "investigate")) {
      investigation = sessions.getStepOutput<AgentInvestigation>(snapshot, "investigate");
      console.log("\n[6/7] Investigating failures... (reused from session)");
    } else {
      activeStep = "investigate";
      sessions.beginStep(activeSessionId, "investigate");
      if (fingerprints.length > 0) {
        investigation = await agent.investigate(storedRunId, fingerprints);
        console.log("[NightGuard] Diagnoses generated:", investigation.reasoning.totalAnalyzed);
        console.log("[NightGuard] Unresolved failures:", investigation.reasoning.unresolved);
        sessions.completeStep(activeSessionId, "investigate", investigation);
      } else {
        console.log("[NightGuard] No failures require investigation.");
        sessions.skipStep(activeSessionId, "investigate", "No failures detected");
      }
    }

    // Step 6b: SonarQube (optional)
    let sonarResult: SonarQubeResult | null = null;
    if (sessions.isStepCompleted(snapshot, "sonarqube")) {
      sonarResult = sessions.getStepOutput<SonarQubeResult>(snapshot, "sonarqube");
    } else if (effectiveSonarQube) {
      activeStep = "sonarqube";
      sessions.beginStep(activeSessionId, "sonarqube");
      console.log("\n[SonarQube] Checking code quality gate and issues...");
      sonarResult = await analyzeWithSonarQube(effectiveRepoPath, {
        hostUrl: args.sonarUrl,
        projectKey: effectiveSonarProjectKey,
        runScanner: args.sonarScan,
        timeoutMs: effectiveTimeoutMs,
        store,
        runId: storedRunId,
      });
      console.log(
        `[SonarQube] Status: ${sonarResult.status} | Quality Gate: ${sonarResult.qualityGate ?? "unavailable"}${sonarResult.reason ? ` | ${sonarResult.reason}` : ""}`,
      );
      sessions.completeStep(activeSessionId, "sonarqube", sonarResult);
    } else {
      sessions.skipStep(activeSessionId, "sonarqube", "SonarQube not requested");
    }

    // Step 6c: Propose repairs (optional, Tirion CLI and/or local Ollama)
    let proposalsCreated = 0;
    let tirionProposalsCreated = 0;
    if (sessions.isStepCompleted(snapshot, "propose_repairs")) {
      const saved = sessions.getStepOutput<{
        proposalsCreated: number;
        tirionProposalsCreated?: number;
      }>(snapshot, "propose_repairs");
      proposalsCreated = saved?.proposalsCreated ?? 0;
      tirionProposalsCreated = saved?.tirionProposalsCreated ?? 0;
    } else if ((effectiveProposeRepairs || args.tirionProposeRepairs) && investigation) {
      activeStep = "propose_repairs";
      sessions.beginStep(activeSessionId, "propose_repairs");
      if (effectiveProposeRepairs) {
        proposalsCreated = await generateRepairProposals(
          effectiveRepoPath,
          agent,
          investigation,
          fingerprints,
          discovery.framework?.testCommand ?? null,
        );
      }
      if (args.tirionProposeRepairs) {
        tirionProposalsCreated = await generateTirionRepairProposals(
          effectiveRepoPath,
          store,
          investigation,
          fingerprints,
          metadata,
          discovery.framework?.testCommand ?? null,
          effectiveTimeoutMs,
        );
      }
      sessions.completeStep(activeSessionId, "propose_repairs", {
        proposalsCreated,
        tirionProposalsCreated,
      });
    } else {
      sessions.skipStep(
        activeSessionId,
        "propose_repairs",
        effectiveProposeRepairs || args.tirionProposeRepairs
          ? "No investigation findings"
          : "Repair proposals not requested",
      );
    }

    // Step 7: Report
    activeStep = "report";
    sessions.beginStep(activeSessionId, "report");
    console.log("\n[7/7] Generating reliability report...");

    let report = generateReport({
      repoPath: effectiveRepoPath,
      repoName,
      metadata,
      discovery,
      execution: {
        ...execution,
        errors: [...discovery.errors],
      },
      flakySummary,
      fingerprints,
      storedRunId,
      sessionId: activeSessionId,
      sonarQube: sonarResult,
    });

    if (investigation) {
      report = appendInvestigationReport(report, investigation);
    }

    report += "\n\n# Repair Proposal Summary\n\n";
    report += `- **Proposals created (local Ollama):** ${proposalsCreated}\n`;
    report += `- **Proposals created (Tirion CLI):** ${tirionProposalsCreated}\n`;
    report += "- **Automatic code modification:** Disabled unless an approved proposal is explicitly applied.\n";

    if (effectiveReportOut) {
      writeFileSync(effectiveReportOut, report, "utf8");
      console.log("[NightGuard] Report saved:", effectiveReportOut);
    } else {
      console.log("\n" + report);
    }

    sessions.completeStep(activeSessionId, "report", {
      reportOut: effectiveReportOut ?? null,
      completedAt: new Date().toISOString(),
    });
    activeStep = null;
    sessions.completeSession(activeSessionId);

    console.log("\n========================================");
    console.log("         NIGHTGUARD RUN COMPLETE");
    console.log("========================================");
    console.log("Session ID:", activeSessionId);
    console.log("Run ID:", storedRunId);
    console.log("Failure fingerprints:", fingerprints.length);
    console.log("Repair proposals created:", proposalsCreated);
    console.log("SonarQube status:", sonarResult?.status ?? "skipped");
    console.log("Automatic repairs: disabled");
  } catch (error) {
    if (activeSessionId !== null && activeStep !== null && !abortController.signal.aborted) {
      try {
        sessions.failStep(activeSessionId, activeStep, error);
      } catch {
        // Preserve original error.
      }
    }
    throw error;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGHUP", onSignal);
    store.close();
  }
}

main().catch((error) => {
  console.error(
    "\n[NightGuard] Fatal error:",
    redactErrorMessage(error),
  );
  process.exitCode = 1;
});
