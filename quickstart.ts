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

// Use the verified local Ollama model (override with NIGHTGUARD_MODEL or OLLAMA_MODEL).
const MODEL =
  process.env.NIGHTGUARD_MODEL
    ? `ollama:${process.env.NIGHTGUARD_MODEL}`
    : process.env.OLLAMA_MODEL
      ? `ollama:${process.env.OLLAMA_MODEL}`
      : "ollama:qwen2.5-coder:3b";

// Keep agent spec model synchronized with the selected local Ollama model.
const agent: AgentSpec = {
  ...(agentJson as AgentSpec),
  model: MODEL,
};

// Register real NightGuard tools.
const tools = new ToolRegistry();
const allowedToolNames = new Set<string>();
for (const item of scaffoldTools) {
  tools.register(item);
  allowedToolNames.add(item.name);
}

// Register provider with native + JSON tool-call recovery.
const baseProvider = createProviderFromModel(MODEL);
const provider = withJsonToolCallRecovery(baseProvider, allowedToolNames);
const providers = new ProviderRegistry().register(provider);

// Register skills.
const skills = new SkillRegistry();
for (const skill of scaffoldSkills) {
  skills.register(skill);
}

// Initialize Omega runtime.
const runtime = new OmegaRuntime({
  providers,
  tools,
  skills,
  maxTurns: 4,
  maxModelCalls: 6,
});

// Read user request.
const request =
  process.argv.slice(2).join(" ") ||
  "Call terminal_list exactly once on the repository root. After the tool returns, state the number of entries and list at least five names from its actual result.";

console.log("\n========================================");
console.log("          NIGHTGUARD AI");
console.log("       Omega Agent Runtime");
console.log("========================================");
console.log("[NightGuard] Model:", MODEL);
console.log("[NightGuard] Registered tools:", scaffoldTools.length);
console.log("[NightGuard] Registered skills:", scaffoldSkills.length);
console.log("[NightGuard] Request:", request);

let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
const timeout = new Promise<never>((_, reject) => {
  timeoutHandle = setTimeout(() => {
    reject(
      new Error(
        "Omega runtime timed out after 120 seconds. The runtime did not return a completed response.",
      ),
    );
  }, 120_000);
});

async function main(): Promise<void> {
  console.log("\n[NightGuard] Starting Omega...");
  console.log("[NightGuard] Waiting for agent execution...\n");

  try {
    const output = await Promise.race([
      runtime.run(agent, {
        input: `${request}\nRepository workspace: ${process.cwd()}\nUse terminal_list with cwd set to this exact path and path ".". Do not invent a path. After receiving the result, summarize its entries.`,
        sessionId: `nightguard-${Date.now()}`,
        userId: "local-user",
        workspaceId: process.cwd(),
      }),
      timeout,
    ]);
    if (timeoutHandle) clearTimeout(timeoutHandle);

    console.log("\n========================================");
    console.log("       OMEGA EXECUTION COMPLETED");
    console.log("========================================");

    console.log("\n[Agent Response]");
    console.log(output.content ?? "(No response content returned)");

    console.log("\n[Tool Results]");
    if (output.toolResults?.length) {
      console.log(JSON.stringify(output.toolResults, null, 2));
    } else {
      console.log("No tool results were returned.");
    }

    console.log("\n[NightGuard] Runtime completed successfully.");
  } catch (error) {
    console.error("\n========================================");
    console.error("        OMEGA EXECUTION FAILED");
    console.error("========================================");

    if (error instanceof Error) {
      console.error("Error:", error.message);
      console.error("\nStack trace:");
      console.error(error.stack ?? "No stack trace available.");
    } else {
      console.error(error);
    }

    process.exitCode = 1;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

await main();
