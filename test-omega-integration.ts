import {
  OmegaRuntime,
  ProviderRegistry,
  SkillRegistry,
  ToolRegistry,
  createProviderFromModel,
  type AgentSpec,
} from "@future-agi/omega-core";

import agentJson from "./omega.agent.json" with { type: "json" };
import { scaffoldTools } from "./tools.js";
import { scaffoldSkills } from "./skills.js";
import { withJsonToolCallRecovery } from "./src/omega-provider.js";

const MODEL = process.env.NIGHTGUARD_MODEL
  ? `ollama:${process.env.NIGHTGUARD_MODEL}`
  : process.env.OLLAMA_MODEL
    ? `ollama:${process.env.OLLAMA_MODEL}`
    : "ollama:qwen2.5-coder:3b";

const agent: AgentSpec = {
  ...(agentJson as AgentSpec),
  model: MODEL,
};

const tools = new ToolRegistry();
const allowedToolNames = new Set<string>();
for (const item of scaffoldTools) {
  tools.register(item);
  allowedToolNames.add(item.name);
}

const provider = withJsonToolCallRecovery(
  createProviderFromModel(MODEL),
  allowedToolNames,
);
const providers = new ProviderRegistry().register(provider);

const skills = new SkillRegistry();
for (const item of scaffoldSkills) {
  skills.register(item);
}

const runtime = new OmegaRuntime({
  providers,
  tools,
  skills,
  maxTurns: 4,
  maxModelCalls: 6,
});

let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
const timeout = new Promise<never>((_, reject) => {
  timeoutHandle = setTimeout(() => {
    reject(new Error("Omega integration test timed out after 120 seconds."));
  }, 120_000);
});

try {
  const output = await Promise.race([
    runtime.run(agent, {
      input:
        `Investigate the intentionally intermittent demo test in ${process.cwd()}. ` +
        "Use terminal_exec with command 'npm run test:demo', cwd set to this exact workspace path, and repeats set to 4. " +
        "Do not modify any files. Capture every run's exit code and outcome. " +
        "Explain whether the test is potentially flaky based on actual mixed pass/fail results. " +
        "Do not call a single failure proof of flakiness.",
      sessionId: `nightguard-integration-${Date.now()}`,
      userId: "local-user",
      workspaceId: process.cwd(),
    }),
    timeout,
  ]);
  if (timeoutHandle) clearTimeout(timeoutHandle);

  console.log("\n========== OMEGA INTEGRATION RESULT ==========");
  console.log("[Model]", MODEL);
  console.log("[Response]");
  console.log(output.content ?? "(No response content returned)");
  console.log("[Tool Results]");
  console.log(JSON.stringify(output.toolResults ?? [], null, 2));

  if (!output.toolResults?.some((result) => result.name === "terminal_exec" && result.ok)) {
    console.error("[NightGuard] Warning: terminal_exec did not produce a verified tool result.");
    process.exitCode = 1;
  }
} finally {
  if (timeoutHandle) clearTimeout(timeoutHandle);
}
