
import { scaffoldTools } from "./tools.js";

const MODEL = "qwen2.5-coder:3b";
const OLLAMA_URL = "http://127.0.0.1:11434/api/chat";
const MAX_ROUNDS = 6;

type ToolArguments = Record<string, unknown>;

interface OllamaToolCall {
  function: {
    name: string;
    arguments: ToolArguments | string;
  };
}

interface OllamaMessage {
  role: string;
  content?: string;
  tool_calls?: OllamaToolCall[];
}

interface OllamaResponse {
  message: OllamaMessage;
  error?: string;
}

interface ExecutableTool {
  name: string;
  execute: (
    input: ToolArguments,
    context: never,
  ) => Promise<unknown>;
}

const executableTools =
  scaffoldTools as unknown as ExecutableTool[];

const terminalList = executableTools.find(
  (item) => item.name === "terminal_list",
);

if (!terminalList) {
  throw new Error(
    "Real terminal_list implementation was not found in tools.ts.",
  );
}

const tools = [
  {
    type: "function",
    function: {
      name: "terminal_list",
      description:
        "List files and folders in the repository root.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          cwd: { type: "string" },
        },
        required: ["path", "cwd"],
      },
    },
  },
];

const workspace = process.cwd();

const messages: Array<Record<string, unknown>> = [
  {
    role: "system",
    content:
      "You are NightGuard AI. You must call terminal_list exactly once. " +
      "Use path '.' and cwd '.'. Do not invent file names. " +
      "After receiving the real tool result, report the actual entry count and names. " +
      "If you cannot call the tool, output a JSON object with name and arguments.",
  },
  {
    role: "user",
    content:
      `Inspect the repository root at ${workspace}. ` +
      "Call terminal_list with path '.' and cwd '.'.",
  },
];

async function askOllama(): Promise<OllamaMessage> {
  const response = await fetch(OLLAMA_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      messages,
      tools,
      stream: false,
      options: { temperature: 0.1 },
    }),
  });

  if (!response.ok) {
    throw new Error(
      `Ollama HTTP ${response.status}: ${await response.text()}`,
    );
  }

  const data = (await response.json()) as OllamaResponse;

  if (data.error) throw new Error(data.error);
  if (!data.message) throw new Error("Ollama returned no message.");

  return data.message;
}

function parseArguments(value: unknown): ToolArguments {
  let parsed = value;

  if (typeof parsed === "string") {
    parsed = JSON.parse(parsed) as unknown;
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new Error("Tool arguments must be a JSON object.");
  }

  return parsed as ToolArguments;
}

function extractTextToolCall(
  content: string,
): OllamaToolCall | null {
  const trimmed = content.trim();

    // Accept plain JSON or JSON wrapped in a Markdown code fence.
  let cleaned = trimmed;

  if (cleaned.startsWith("```")) {
    const firstNewline = cleaned.indexOf("\n");

    if (firstNewline !== -1) {
      cleaned = cleaned.slice(firstNewline + 1);
    }

    const closingFence = cleaned.lastIndexOf("```");

    if (closingFence !== -1) {
      cleaned = cleaned.slice(0, closingFence);
    }

    cleaned = cleaned.trim();
  }

  try {
    const parsed = JSON.parse(cleaned) as {
      name?: unknown;
      arguments?: unknown;
      function?: {
        name?: unknown;
        arguments?: unknown;
      };
    };

    const name =
      typeof parsed.name === "string"
        ? parsed.name
        : parsed.function?.name;

    const args =
      parsed.arguments ?? parsed.function?.arguments;

    if (name === "terminal_list" && args !== undefined) {
      return {
        function: {
          name,
          arguments: parseArguments(args),
        },
      };
    }
  } catch {
    // Not a JSON tool call.
  }

  return null;
}

async function executeTerminalList(
  call: OllamaToolCall,
): Promise<unknown> {
  if (call.function.name !== "terminal_list") {
    throw new Error(
      `Tool '${call.function.name}' is disabled.`,
    );
  }

  const args = parseArguments(call.function.arguments);

  // Force this diagnostic to inspect only the project root.
  args.cwd = ".";
  args.path = ".";

  console.log("[NightGuard] Executing real terminal_list...");
  console.log("[NightGuard] Workspace:", workspace);

  return await terminalList.execute(
    args,
    { learn: async () => undefined } as never,
  );
}

async function main(): Promise<void> {
  console.log("\n========================================");
  console.log("          NIGHTGUARD AI");
  console.log("       Manual Tool Controller");
  console.log("========================================");
  console.log("[NightGuard] Model:", MODEL);
  console.log("[NightGuard] Workspace:", workspace);

  let toolExecuted = false;

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    console.log(`\n[NightGuard] Model round ${round}/${MAX_ROUNDS}`);

    const message = await askOllama();

    let calls = message.tool_calls ?? [];

    // Qwen sometimes writes the tool call as ordinary JSON text.
    if (calls.length === 0 && message.content) {
      const textCall = extractTextToolCall(message.content);

      if (textCall) {
        console.log(
          "[NightGuard] Recognized JSON-formatted tool request.",
        );
        calls = [textCall];
      }
    }

    if (calls.length > 0) {
      if (toolExecuted) {
        throw new Error(
          "terminal_list has already been executed in this diagnostic.",
        );
      }

      const call = calls[0];

      const result = await executeTerminalList(call);
      toolExecuted = true;

      console.log("\n[Real tool result]");
      console.log(JSON.stringify(result, null, 2));

      messages.push({
        role: "assistant",
        content: message.content ?? "",
        tool_calls: message.tool_calls ?? [],
      });

      messages.push({
        role: "user",
        content:
          "The terminal_list tool has now executed. Here is its actual result:\n" +
          JSON.stringify(result) +
          "\nSummarize only the actual returned entries.",
      });

      continue;
    }

    const finalText = message.content?.trim();

    if (finalText) {
      console.log("\n========================================");
      console.log("       NIGHTGUARD AGENT RESPONSE");
      console.log("========================================");
      console.log(finalText.replace(/[\r\n\u2028\u2029]/g, " "));

      if (!toolExecuted) {
        throw new Error(
          "Tool proof failed: terminal_list was never executed.",
        );
      }

      console.log(
        "\n[Proof] Real terminal_list execution completed.",
      );

      return;
    }
  }

  throw new Error(
    `No final response within ${MAX_ROUNDS} rounds.`,
  );
}

main().catch((error: unknown) => {
  console.error("\n[NightGuard] Manual runner failed:");
  console.error(
    error instanceof Error ? error.stack ?? error.message : String(error),
  );
  process.exitCode = 1;
});
