import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  AgentWorkflowRunner,
  EvalRunner,
  FileAgentReleaseRegistry,
  OmegaRuntime,
  ProviderRegistry,
  SimulationRunner,
  SkillRegistry,
  ToolRegistry,
  createAgentContract,
  createAgentReleaseRecord,
  createProviderFromModel,
  parseEvalSuite,
  parseSimulationScenario,
  type AgentSpec,
  type AgentWorkflow,
} from "@future-agi/omega-core";

import agentJson from "../omega.agent.json" with { type: "json" };
import workflowJson from "../omega.workflow.json" with { type: "json" };
import evalJson from "../omega.eval.json" with { type: "json" };
import simulationJson from "../omega.simulation.json" with { type: "json" };
import { scaffoldTools } from "../tools.js";
import { scaffoldSkills } from "../skills.js";
import { withJsonToolCallRecovery } from "./omega-provider.js";

/**
 * Runs genuine NightGuard AI Omega proofs (contract, workflow, eval, simulation)
 * using the local Ollama provider (`ollama:qwen2.5-coder:3b`) and the real
 * TypeScript tool implementations from `tools.ts`.
 *
 * Writes real result artifacts under `.omega/evidence/` without fabricating any
 * pass/fail fields or storing secret values.
 */

const MODEL = process.env.NIGHTGUARD_MODEL
  ? `ollama:${process.env.NIGHTGUARD_MODEL}`
  : process.env.OLLAMA_MODEL
    ? `ollama:${process.env.OLLAMA_MODEL}`
    : "ollama:qwen2.5-coder:3b";

const REPO_ROOT = resolve(process.cwd());
const EVIDENCE_DIR = join(REPO_ROOT, ".omega", "evidence");

function buildWorkflowSpec(model: string): AgentWorkflow {
  const cloned = JSON.parse(JSON.stringify(workflowJson)) as {
    nodes: Array<{
      kind: string;
      config?: { agent?: { model?: string } };
    }>;
  };
  for (const node of cloned.nodes) {
    if (node.kind === "agent" && node.config?.agent) {
      node.config.agent.model = model;
    }
  }
  return cloned as unknown as AgentWorkflow;
}

async function main(): Promise<void> {
  mkdirSync(EVIDENCE_DIR, { recursive: true });

  const agent: AgentSpec = {
    ...(agentJson as AgentSpec),
    model: MODEL,
  };

  const tools = new ToolRegistry();
  const allowedTools = new Set<string>();
  for (const item of scaffoldTools) {
    tools.register(item);
    allowedTools.add(item.name);
  }

  const skills = new SkillRegistry();
  for (const skill of scaffoldSkills) {
    skills.register(skill);
  }

  const provider = withJsonToolCallRecovery(
    createProviderFromModel(MODEL),
    allowedTools,
  );
  const providers = new ProviderRegistry().register(provider);

  const runtime = new OmegaRuntime({
    providers,
    tools,
    skills,
    maxTurns: 4,
    maxModelCalls: 6,
  });

  // 1. Contract proof (verifies model + all 4 real tools + both skills resolve).
  console.log("\n[1/4] Checking Omega AgentContract...");
  const contract = createAgentContract(agent, {
    providers,
    tools,
    skills,
  });
  const contractPath = join(EVIDENCE_DIR, "contract-proof.json");
  writeFileSync(contractPath, JSON.stringify(contract, null, 2), "utf8");
  console.log(
    `[Contract] status=${contract.status} | model=${contract.model.id}:${contract.model.status} | tools=${contract.tools.map((t) => `${t.id}:${t.status}`).join(", ")}`,
  );
  if (contract.status === "blocked") {
    throw new Error(`AgentContract is blocked: ${JSON.stringify(contract.issues)}`);
  }

  // 2. Workflow proof (executes omega.workflow.json with real tool calls).
  console.log("\n[2/4] Running Omega workflow proof (omega.workflow.json)...");
  const workflowRunner = new AgentWorkflowRunner({
    runtime,
    agents: [agent],
  });
  const workflowSpec = buildWorkflowSpec(MODEL);
  const workflowResult = await workflowRunner.run(workflowSpec, {
    input:
      `Inspect the repository root at ${REPO_ROOT}. ` +
      `Call terminal_list with cwd "${REPO_ROOT}" and path "." to list the root entries. ` +
      `Then summarize the actual entry count and name at least five entries.`,
    sessionId: `nightguard-workflow-proof-${Date.now()}`,
    userId: "local-user",
    workspaceId: REPO_ROOT,
  });
  const workflowPath = join(EVIDENCE_DIR, "workflow-proof.json");
  writeFileSync(workflowPath, JSON.stringify(workflowResult, null, 2), "utf8");
  console.log(
    `[Workflow] status=${workflowResult.status} | saved=${workflowPath}`,
  );

  // 3. Eval suite proof (runs omega.eval.json against real OmegaRuntime + local Ollama).
  console.log("\n[3/4] Running Omega eval suite proof (omega.eval.json)...");
  const evalSuite = parseEvalSuite(evalJson);
  const evalRunner = new EvalRunner({ runtime, agent });
  const evalResult = await evalRunner.runSuite(evalSuite);
  const evalPath = join(EVIDENCE_DIR, "eval-proof.json");
  writeFileSync(evalPath, JSON.stringify(evalResult, null, 2), "utf8");
  console.log(
    `[Eval] passed=${evalResult.passed} | score=${evalResult.score} | passedCases=${evalResult.passedCases} | failedCases=${evalResult.failedCases} | saved=${evalPath}`,
  );

  // 4. Simulation proof (runs omega.simulation.json against real OmegaRuntime + local Ollama).
  console.log("\n[4/4] Running Omega simulation proof (omega.simulation.json)...");
  const scenario = parseSimulationScenario(simulationJson);
  const simRunner = new SimulationRunner({ runtime, agent });
  const simResult = await simRunner.runScenario(scenario);
  const simPath = join(EVIDENCE_DIR, "simulation-proof.json");
  writeFileSync(simPath, JSON.stringify(simResult, null, 2), "utf8");
  console.log(
    `[Simulation] passed=${simResult.passed} | score=${simResult.score} | passedTurns=${simResult.passedTurns} | failedTurns=${simResult.failedTurns} | saved=${simPath}`,
  );

  if (
    workflowResult.status !== "succeeded" ||
    !evalResult.passed ||
    !simResult.passed
  ) {
    process.exitCode = 1;
    return;
  }

  // 5. Development release packet (persisted in .omega/releases.json via Omega SDK).
  console.log("\n[5/5] Creating Omega development release record...");
  const releaseStore = new FileAgentReleaseRegistry(
    join(REPO_ROOT, ".omega", "releases.json"),
  );
  const releaseRecord = createAgentReleaseRecord({
    agent,
    environment: "development",
    policy: "development",
    label: `nightguard-dev-${MODEL.replace(/[^a-z0-9._-]+/gi, "-")}`,
    contract,
    evalResults: [evalResult],
    simulationResults: [simResult],
    metadata: {
      model: MODEL,
      workflowRunId: workflowResult.id,
      workflowTraceId: workflowResult.traceId,
      contractStatus: contract.status,
      evidenceRefs: [
        ".omega/evidence/contract-proof.json",
        ".omega/evidence/workflow-proof.json",
        ".omega/evidence/eval-proof.json",
        ".omega/evidence/simulation-proof.json",
      ],
    },
  });
  await releaseStore.saveRelease(releaseRecord);
  const releasePath = join(EVIDENCE_DIR, "release-proof.json");
  writeFileSync(releasePath, JSON.stringify(releaseRecord, null, 2), "utf8");
  console.log(
    `[Release] id=${releaseRecord.id} | status=${releaseRecord.status} | saved=${releasePath}`,
  );
}

await main();
