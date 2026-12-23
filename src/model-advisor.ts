
import { createHash } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import { redactSecrets } from "./redact.js";

export interface ModelRepairInput {
  failureMessage: string;
  failureStack?: string;
  hypothesis: string;
  sourceFile: string;
  sourceContent: string;
  testCommand: string;
}

export interface ModelRepairDraft {
  shouldRepair: boolean;
  explanation: string;
  targetFile: string;
  originalContent: string;
  replacementContent: string;
  verificationCommand: string;
  confidence: "low" | "medium" | "high";
}

export interface ModelAdvisorOptions {
  host?: string;
  model?: string;
  timeoutMs?: number;
}

interface OllamaResponse {
  message?: {
    content?: string;
  };
  error?: string;
}

const DEFAULT_HOST = "http://127.0.0.1:11434";
const DEFAULT_MODEL = "qwen2.5-coder:3b";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeEol(value: string): string {
  return value.replace(/\r\n/g, "\n");
}

function restoreEol(value: string, template: string): string {
  return template.includes("\r\n")
    ? normalizeEol(value).replace(/\n/g, "\r\n")
    : value;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function stripJsonFence(value: string): string {
  let trimmed = value.trim();
  if (trimmed.startsWith("```")) {
    trimmed = trimmed.slice(3);
    if (trimmed.toLowerCase().startsWith("json")) {
      trimmed = trimmed.slice(4);
    }
    trimmed = trimmed.trimStart();
  }
  if (trimmed.endsWith("```")) {
    trimmed = trimmed.slice(0, -3).trimEnd();
  }
  return trimmed.trim();
}

function extractJson(content: string): unknown {
  const withoutThink = content
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();

  const cleaned = stripJsonFence(withoutThink);

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("Model did not return valid JSON.");
  }
}

function validateDraft(
  value: unknown,
  input: ModelRepairInput,
): ModelRepairDraft {
  if (!value || typeof value !== "object") {
    throw new Error("Model returned an invalid repair response.");
  }

  const draft = value as Record<string, unknown>;

  if (typeof draft.shouldRepair !== "boolean") {
    throw new Error("Model response is missing shouldRepair.");
  }

  if (
    typeof draft.explanation !== "string" ||
    typeof draft.replacementContent !== "string"
  ) {
    throw new Error("Model response contains invalid repair fields.");
  }

  const confidence: ModelRepairDraft["confidence"] =
    draft.confidence === "low" ||
    draft.confidence === "medium" ||
    draft.confidence === "high"
      ? draft.confidence
      : "low";

  if (!draft.shouldRepair) {
    return {
      shouldRepair: false,
      explanation: draft.explanation,
      targetFile: "",
      originalContent: "",
      replacementContent: "",
      verificationCommand: "",
      confidence,
    };
  }

  const normalizedExpectedTarget = input.sourceFile.replace(/\\/g, "/");
  if (typeof draft.targetFile === "string" && draft.targetFile.trim()) {
    const normalizedTarget = draft.targetFile.replace(/\\/g, "/");
    if (normalizedTarget !== normalizedExpectedTarget) {
      throw new Error(
        "Model attempted to change a file other than the supplied target.",
      );
    }
  }

  // Always bind originalContent and verificationCommand from the trusted host
  // snapshot (re-checked before save and apply). Never trust echoed model copies.
  const replacementContent = restoreEol(draft.replacementContent, input.sourceContent);

  if (
    !replacementContent.trim() ||
    normalizeEol(replacementContent).trim() === normalizeEol(input.sourceContent).trim()
  ) {
    throw new Error("Model did not produce a meaningful replacement.");
  }

  return {
    shouldRepair: true,
    explanation: draft.explanation,
    targetFile: normalizedExpectedTarget,
    originalContent: input.sourceContent,
    replacementContent,
    verificationCommand: input.testCommand,
    confidence,
  };
}

export class LocalModelAdvisor {
  private readonly host: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(options: ModelAdvisorOptions = {}) {
    this.host = stripTrailingSlashes(
      options.host ?? process.env.OLLAMA_HOST ?? DEFAULT_HOST,
    );

    this.model =
      options.model ??
      process.env.NIGHTGUARD_MODEL ??
      process.env.OLLAMA_MODEL ??
      DEFAULT_MODEL;
    this.timeoutMs = options.timeoutMs ?? 120000;
  }

  async isAvailable(): Promise<boolean> {
    try {
      const response = await fetch(`${this.host}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });

      return response.ok;
    } catch {
      return false;
    }
  }

  async generateRepairDraft(
    repoPath: string,
    input: ModelRepairInput,
  ): Promise<ModelRepairDraft> {
    const root = resolve(repoPath);
    const target = resolve(root, input.sourceFile);
    const rel = relative(root, target);

    if (
      !rel ||
      rel.startsWith("..") ||
      isAbsolute(rel)
    ) {
      throw new Error("Repair target must be inside the repository.");
    }

    const systemPrompt = `
You are NightGuard AI, a cautious software reliability engineer.

Analyze the supplied failure and source code.
Only propose a repair when the evidence supports a specific correction.

Rules:
- Never claim a test passed unless verification actually ran.
- Never invent source code that is not supported by the evidence.
- Modify only the supplied target file.
- Preserve unrelated behavior and formatting.
- Return the complete replacement file, not a partial diff.
- originalContent must reproduce the supplied source exactly.
- If the cause is unclear, set shouldRepair to false.
- Do not execute commands or modify files.
- Return only valid JSON matching the requested fields.

Required JSON:
{
  "shouldRepair": boolean,
  "explanation": "string",
  "targetFile": "${input.sourceFile.replace(/\\/g, "/")}",
  "replacementContent": "string (complete corrected file contents)",
  "confidence": "low | medium | high"
}
`;

    const userPrompt = `
Failure message:
${input.failureMessage}

Failure stack:
${input.failureStack ?? "Not available"}

Investigation hypothesis:
${input.hypothesis}

Target file:
${input.sourceFile}

Test command:
${input.testCommand}

Source SHA-256:
${sha256(input.sourceContent)}

Complete source file:
<source>
${input.sourceContent}
</source>

Analyze the evidence and return a repair draft.
`;

    const response = await fetch(`${this.host}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        stream: false,
        format: "json",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        options: {
          temperature: 0.1,
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(
        `Ollama request failed: HTTP ${response.status}`,
      );
    }

    const result = await response.json() as OllamaResponse;

    if (result.error) {
      throw new Error(`Ollama error: ${redactSecrets(result.error)}`);
    }

    const content = result.message?.content;

    if (!content) {
      throw new Error("Ollama returned an empty response.");
    }

    return validateDraft(extractJson(content), input);
  }

  getModelName(): string {
    return this.model;
  }
}
