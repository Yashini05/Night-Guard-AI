import type {
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from "@future-agi/omega-core";

/**
 * Wraps an Omega ModelProvider so small local Ollama models (e.g. qwen2.5-coder:3b)
 * that emit JSON tool calls in message text instead of native `tool_calls` still
 * execute real registered tools through OmegaRuntime.
 *
 * Only calls matching `allowedTools` are promoted, and `stream` is omitted so
 * OmegaRuntime routes through the wrapped `generate()` call.
 */
function extractFencedBlock(text: string): string | null {
  const openIdx = text.indexOf("```");
  if (openIdx === -1) return null;
  let bodyStart = openIdx + 3;
  if (text.slice(bodyStart, bodyStart + 4).toLowerCase() === "json") {
    bodyStart += 4;
  }
  const closeIdx = text.indexOf("```", bodyStart);
  if (closeIdx === -1) return null;
  const content = text.slice(bodyStart, closeIdx).trim();
  return content || null;
}

export function withJsonToolCallRecovery(
  base: ModelProvider,
  allowedTools: Set<string>,
): ModelProvider {
  const extractToolCall = (
    text: string,
  ): { name: string; input: Record<string, unknown> } | null => {
    const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const fenceContent = extractFencedBlock(cleaned);
    const candidates = [fenceContent, cleaned].filter(
      Boolean,
    ) as string[];

    for (const candidate of candidates) {
      const start = candidate.indexOf("{");
      const end = candidate.lastIndexOf("}");
      if (start === -1 || end <= start) continue;

      try {
        const parsed = JSON.parse(candidate.slice(start, end + 1)) as {
          name?: unknown;
          arguments?: unknown;
          input?: unknown;
          function?: { name?: unknown; arguments?: unknown };
        };

        const name =
          typeof parsed.name === "string"
            ? parsed.name
            : typeof parsed.function?.name === "string"
              ? parsed.function.name
              : "";

        if (!name || !allowedTools.has(name)) continue;

        let rawArgs: unknown =
          parsed.arguments ?? parsed.input ?? parsed.function?.arguments ?? {};
        if (typeof rawArgs === "string") {
          rawArgs = JSON.parse(rawArgs) as unknown;
        }
        if (
          typeof rawArgs === "object" &&
          rawArgs !== null &&
          !Array.isArray(rawArgs)
        ) {
          return { name, input: rawArgs as Record<string, unknown> };
        }
      } catch {
        // Not a JSON tool call.
      }
    }

    return null;
  };

  const { stream: _ignoredStream, ...baseWithoutStream } = base as ModelProvider & {
    stream?: unknown;
  };

  return {
    ...baseWithoutStream,
    id: base.id,
    supports: base.supports,
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const response = await base.generate(request);
      if (response.toolCalls && response.toolCalls.length > 0) {
        return response;
      }

      const text =
        typeof response.content === "string"
          ? response.content
          : Array.isArray(response.content)
            ? response.content
                .map((part) =>
                  part && typeof part === "object" && "text" in part
                    ? String(part.text ?? "")
                    : "",
                )
                .join("\n")
            : "";

      if (request.tools.length === 0 || !text) {
        return response;
      }

      const recovered = extractToolCall(text);
      if (!recovered) {
        return response;
      }

      return {
        ...response,
        content: "",
        toolCalls: [
          {
            id: `recovered-${Date.now()}`,
            name: recovered.name,
            arguments: recovered.input,
          },
        ] as ModelResponse["toolCalls"],
      };
    },
  };
}
