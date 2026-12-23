import {
  jsonObjectSchema,
  tool,
  type JsonObject,
  type JsonValue,
} from "@future-agi/omega-core";
import {
  join,
  resolve,
  basename,
  extname,
  dirname,
  isAbsolute,
  relative,
} from "node:path";
import {
  readdirSync,
  statSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
} from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { performance } from "node:perf_hooks";
import { redactSecrets, stripSecretEnv } from "./src/redact.js";


/**
 * NightGuard AI - real Omega tool implementations.
 *
 * Replaces the generated scaffold stubs in tools.ts. Each tool performs real,
 * local, non-destructive work:
 *  - terminal_exec: run an allowed command and capture stdout/stderr/exit/duration.
 *  - terminal_read: read a file's contents.
 *  - terminal_write: write a file's contents (create/overwrite).
 *  - terminal_list: list a directory's entries.
 *
 * Safety rules:
 *  - terminal_exec rejects destructive commands and commands whose binary is not
 *    on the allowlist.
 *  - All file operations are confined to the provided working directory.
 */

/* ------------------------------------------------------------------ */
/* JSON helper                                                        */
/* ------------------------------------------------------------------ */

/**
 * Cast a plain object to JsonValue. The SDK types tool execute() results as
 * JsonValue, which does not permit `undefined` property values.
 */
function json(value: Record<string, unknown>): JsonValue {
  return value as unknown as JsonValue;
}

/* ------------------------------------------------------------------ */
/* Shared schemas                                                     */
/* ------------------------------------------------------------------ */

const cwdSchema = {
  type: "string" as const,
  description: "Working directory for the operation (absolute or relative path).",
} as const;

const commandSchema = {
  type: "string" as const,
  description: "The command to execute.",
} as const;

const filePathSchema = {
  type: "string" as const,
  description: "File path (relative to cwd or absolute).",
} as const;

const fileContentSchema = {
  type: "string" as const,
  description: "File contents to write.",
} as const;

/* ------------------------------------------------------------------ */
/* Command safety                                                       */
/* ------------------------------------------------------------------ */

const DESTRUCTIVE_KEYWORDS = [
  "rm ",
  "rmdir",
  "del ",
  "erase",
  "format",
  "fdisk",
  "mkfs",
  "shutdown",
  "reboot",
  "halt",
  "init 0",
  "init 6",
  "mkfs.",
  "> /dev/",
  "dd if=",
  ":(){",
  "chmod -R",
  "chown -R",
];

const SHELL_META_PATTERN = /[;&|`$<>]/;

const DEFAULT_ALLOWLIST = [
  "node",
  "npx",
  "npm",
  "python",
  "python3",
  "pytest",
  "jest",
  "vitest",
  "mocha",
  "ava",
  "tsx",
];

function extractCommandBinary(command: string): string {
  const trimmed = command.trimStart();
  let binary = "";
  let inQuotes = false;
  let quoteChar = "";
  for (const ch of trimmed) {
    if (inQuotes) {
      if (ch === quoteChar) {
        inQuotes = false;
      } else {
        binary += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = true;
      quoteChar = ch;
      continue;
    }
    if (ch === " " || ch === "\t") break;
    binary += ch;
  }
  const lastSlash = Math.max(binary.lastIndexOf("/"), binary.lastIndexOf("\\"));
  return lastSlash === -1 ? binary : binary.slice(lastSlash + 1);
}

function isDestructive(command: string): boolean {
  const lower = command.toLowerCase();
  return DESTRUCTIVE_KEYWORDS.some((kw) => lower.includes(kw.toLowerCase()));
}

function isAllowed(command: string, allowlist: string[]): boolean {
  const binary = extractCommandBinary(command).toLowerCase();
  return allowlist.some((a) => a.toLowerCase() === binary);
}

function splitCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;
  let quoteChar = "";
  for (const ch of command) {
    if (inQuotes) {
      if (ch === quoteChar) {
        inQuotes = false;
        tokens.push(current);
        current = "";
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      inQuotes = true;
      quoteChar = ch;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

/* ------------------------------------------------------------------ */
/* Resolve a safe cwd                                                 */
/* ------------------------------------------------------------------ */


function resolveCwd(inputCwd: unknown): string {
  if (typeof inputCwd !== "string" || inputCwd.trim() === "") {
    return process.cwd();
  }

  const target = inputCwd.trim();

  try {
    return isAbsolute(target)
      ? resolve(target)
      : resolve(process.cwd(), target);
  } catch {
    return process.cwd();
  }
}

function resolveInsideCwd(cwd: string, targetPath: string): string | null {
  const base = resolve(cwd);
  const full = resolve(base, targetPath);
  const rel = relative(base, full);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  return full;
}

/* ------------------------------------------------------------------ */
/* Tool definitions                                                     */
/* ------------------------------------------------------------------ */

export const scaffoldTools = [
  tool({
    name: "terminal_exec",
    description: "Run an approved terminal command safely and capture stdout, stderr, exit code and duration.",
    inputSchema: jsonObjectSchema(
      {
        command: commandSchema,
        cwd: cwdSchema,
        timeoutMs: {
          type: "number" as const,
          description: "Timeout in milliseconds for the command (default 120000).",
        },
        repeats: {
          type: "number" as const,
          description: "Number of times to repeat the command (default 1).",
        },
      },
      {
        additionalProperties: false,
        required: ["command"],
      },
    ),
    annotations: {
      title: "Terminal Exec",
      readOnly: true,
      destructive: false,
      idempotent: false,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Implemented local command executor with safety allowlist.",
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200,
      },
      provenance: {
        kind: "local",
        source: "nightguard-ai",
      }
    },
    async execute(input, context) {
      const command = String(input.command ?? "");
      const cwd = resolveCwd(input.cwd);
      const timeoutMs = Number(input.timeoutMs) || 120_000;
      const repeats = Math.max(1, Number(input.repeats) || 1);

      if (SHELL_META_PATTERN.test(command) || /[\r\n]/.test(command)) {
        return json({
          tool: "terminal_exec",
          status: "rejected",
          reason: "Command contains disallowed shell metacharacters.",
          command,
          cwd,
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      if (isDestructive(command)) {
        return json({
          tool: "terminal_exec",
          status: "rejected",
          reason: "Command matches destructive command pattern.",
          command,
          cwd,
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      if (!isAllowed(command, DEFAULT_ALLOWLIST)) {
        return json({
          tool: "terminal_exec",
          status: "rejected",
          reason: `Command binary not in allowlist: ${extractCommandBinary(command)}`,
          command,
          cwd,
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      const runs: Array<Record<string, unknown>> = [];

      const abortController = new AbortController();
      let stopped = false;

      for (let i = 0; i < repeats && !stopped; i++) {
        if (abortController.signal.aborted) {
          stopped = true;
          break;
        }

        const start = performance.now();
        let child: ChildProcess | null = null;
        let killed = false;
        let interrupted = false;

        const timeoutId = setTimeout(() => {
          if (child && !child.killed) {
            killed = true;
            try { child.kill("SIGTERM"); } catch {}
            setTimeout(() => {
              try { if (child && !child.killed) child.kill("SIGKILL"); } catch {}
            }, 2000).unref?.();
          }
        }, timeoutMs);
        timeoutId.unref?.();

        const onAbort = () => {
          interrupted = true;
          try { if (child && !child.killed) child.kill("SIGINT"); } catch {}
        };
        abortController.signal.addEventListener("abort", onAbort, { once: true });

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];

        try {
          const [cmd, ...args] = splitCommand(command);
          const childEnv = stripSecretEnv(process.env);

          const nodeDir = dirname(process.execPath);
          const npmCliJs = join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js");
          const npxCliJs = join(nodeDir, "node_modules", "npx", "bin", "npx-cli.js");
          const npxAltJs = join(nodeDir, "node_modules", "npm", "bin", "npx-cli.js");
          const lowerCmd = cmd.toLowerCase();

          if (lowerCmd === "node") {
            child = spawn(process.execPath, args, {
              cwd,
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: true,
              shell: false,
              env: childEnv,
            });
          } else if (process.platform === "win32" && lowerCmd === "npm" && existsSync(npmCliJs)) {
            child = spawn(process.execPath, [npmCliJs, ...args], {
              cwd,
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: true,
              shell: false,
              env: childEnv,
            });
          } else if (
            process.platform === "win32" &&
            lowerCmd === "npx" &&
            (existsSync(npxAltJs) || existsSync(npxCliJs))
          ) {
            child = spawn(process.execPath, [existsSync(npxAltJs) ? npxAltJs : npxCliJs, ...args], {
              cwd,
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: true,
              shell: false,
              env: childEnv,
            });
          } else if (process.platform === "win32" && (lowerCmd === "npm" || lowerCmd === "npx" || lowerCmd === "pnpm")) {
            // Pass single command string (no args array) to avoid Node DEP0190;
            // metacharacters and destructive patterns are already rejected above.
            child = spawn(command, {
              cwd,
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: true,
              shell: true,
              env: childEnv,
            });
          } else {
            child = spawn(cmd, args, {
              cwd,
              stdio: ["pipe", "pipe", "pipe"],
              windowsHide: true,
              shell: false,
              env: childEnv,
            });
          }

          if (child.stdout) child.stdout.on("data", (c) => stdoutChunks.push(c));
          if (child.stderr) child.stderr.on("data", (c) => stderrChunks.push(c));

          await new Promise<void>((resolve) => {
            if (!child) { resolve(); return; }
            child.on("close", () => resolve());
            child.on("error", () => resolve());
          });

          const exitCode = child.exitCode ?? null;
          const passed = exitCode === 0 && !killed && !interrupted;

          runs.push({
            runIndex: i,
            stdout: redactSecrets(Buffer.concat(stdoutChunks).toString("utf8")),
            stderr: redactSecrets(Buffer.concat(stderrChunks).toString("utf8")),
            exitCode: exitCode === null ? undefined : exitCode,
            timedOut: killed,
            interrupted,
            signal: null,
            durationMs: performance.now() - start,
            passed,
          });
        } catch (err) {
          runs.push({
            runIndex: i,
            stdout: "",
            stderr: "",
            exitCode: undefined,
            timedOut: false,
            interrupted: false,
            signal: null,
            durationMs: performance.now() - start,
            passed: false,
          });
        } finally {
          abortController.signal.removeEventListener("abort", onAbort);
          clearTimeout(timeoutId);
        }
      }

      const passing = runs.filter((r) => r.passed === true).length;
      const failing = runs.length - passing;

      try {
        await context.learn({
          kind: "tool_success",
          content: `terminal_exec ran "${extractCommandBinary(command)}" ${repeats}x: ${passing} passed, ${failing} failed.`,
          confidence: 0.9,
          source: "terminal_exec",
          tags: ["nightguard-ai", "terminal_exec"],
        });
      } catch {
        // learn is best-effort
      }

      return json({
        tool: "terminal_exec",
        status: "ok",
        command,
        cwd,
        repeats,
        runs,
        summary: {
          totalRuns: runs.length,
          passing,
          failing,
          timedOut: runs.filter((r) => r.timedOut === true).length,
          interrupted: runs.filter((r) => r.interrupted === true).length,
          potentiallyFlaky: runs.length >= 2 && passing > 0 && failing > 0,
        },
        evidence: {
          source: "nightguard-ai",
          checkedAt: new Date().toISOString(),
        },
      });
    },
  }),

  tool({
    name: "terminal_read",
    description: "Read a file's contents as UTF-8 text.",
    inputSchema: jsonObjectSchema(
      {
        path: filePathSchema,
        cwd: cwdSchema,
      },
      {
        additionalProperties: false,
        required: ["path"],
      },
    ),
    annotations: {
      title: "Terminal Read",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Implemented local file reader.",
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200,
      },
      provenance: {
        kind: "local",
        source: "nightguard-ai",
      }
    },
    async execute(input, context) {
      const filePath = String(input.path ?? "");
      const cwd = resolveCwd(input.cwd);
      const full = resolveInsideCwd(cwd, filePath);

      if (!full) {
        return json({
          tool: "terminal_read",
          status: "rejected",
          reason: "Path escapes the configured working directory.",
          path: filePath,
          cwd,
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      if (!existsSync(full)) {
        return json({
          tool: "terminal_read",
          status: "not_found",
          path: filePath,
          cwd,
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      let st;
      try {
        st = statSync(full);
      } catch (err) {
        return json({
          tool: "terminal_read",
          status: "error",
          path: filePath,
          reason: err instanceof Error ? err.message : String(err),
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      if (!st.isFile()) {
        return json({
          tool: "terminal_read",
          status: "not_a_file",
          path: filePath,
          cwd,
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      let content = "";
      try {
        content = readFileSync(full, "utf8");
      } catch (err) {
        return json({
          tool: "terminal_read",
          status: "error",
          path: filePath,
          reason: err instanceof Error ? err.message : String(err),
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      return json({
        tool: "terminal_read",
        status: "ok",
        path: filePath,
        cwd,
        size: content.length,
        content,
        evidence: {
          source: "nightguard-ai",
          checkedAt: new Date().toISOString(),
        },
      });
    },
  }),

  tool({
    name: "terminal_write",
    description: "Write UTF-8 text to a file, creating it or overwriting it.",
    inputSchema: jsonObjectSchema(
      {
        path: filePathSchema,
        content: fileContentSchema,
        cwd: cwdSchema,
        createDirs: {
          type: "boolean" as const,
          description: "Create parent directories if they do not exist (default false).",
        },
      },
      {
        additionalProperties: false,
        required: ["path", "content"],
      },
    ),
    annotations: {
      title: "Terminal Write",
      readOnly: false,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Implemented local file writer confined to cwd.",
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200,
      },
      provenance: {
        kind: "local",
        source: "nightguard-ai",
      }
    },
    async execute(input, context) {
      const filePath = String(input.path ?? "");
      const content = String(input.content ?? "");
      const cwd = resolveCwd(input.cwd);
      const createDirs = Boolean(input.createDirs);
      const full = resolveInsideCwd(cwd, filePath);

      if (!full) {
        return json({
          tool: "terminal_write",
          status: "rejected",
          reason: "Path escapes the configured working directory.",
          path: filePath,
          cwd,
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      if (createDirs) {
        try {
          mkdirSync(dirname(full), { recursive: true });
        } catch (err) {
          return json({
            tool: "terminal_write",
            status: "error",
            path: filePath,
            reason: err instanceof Error ? err.message : String(err),
            evidence: {
              source: "nightguard-ai",
              checkedAt: new Date().toISOString(),
            },
          });
        }
      }

      try {
        writeFileSync(full, content, "utf8");
      } catch (err) {
        return json({
          tool: "terminal_write",
          status: "error",
          path: filePath,
          reason: err instanceof Error ? err.message : String(err),
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      return json({
        tool: "terminal_write",
        status: "ok",
        path: filePath,
        cwd,
        bytesWritten: content.length,
        evidence: {
          source: "nightguard-ai",
          checkedAt: new Date().toISOString(),
        },
      });
    },
  }),

  tool({
    name: "terminal_list",
    description: "List entries in a directory (files and subdirectories).",
    inputSchema: jsonObjectSchema(
      {
        path: {
          type: "string" as const,
          description: "Directory path (relative to cwd or absolute). Defaults to cwd.",
        },
        cwd: cwdSchema,
      },
      {
        additionalProperties: false,
      },
    ),
    annotations: {
      title: "Terminal List",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: {
        mode: "never",
        reason: "Implemented local directory lister.",
      },
      evidence: {
        required: true,
        kinds: ["argument_keys", "content_preview"],
        maxPreviewChars: 1200,
      },
      provenance: {
        kind: "local",
        source: "nightguard-ai",
      }
    },
    async execute(input, context) {
      const dirPath = String(input.path ?? ".");
      const cwd = resolveCwd(input.cwd);
      const full = resolveInsideCwd(cwd, dirPath);

      if (!full) {
        return json({
          tool: "terminal_list",
          status: "rejected",
          reason: "Path escapes the configured working directory.",
          path: dirPath,
          cwd,
          entries: [],
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      if (!existsSync(full)) {
        return json({
          tool: "terminal_list",
          status: "not_found",
          path: dirPath,
          cwd,
          entries: [],
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      let st;
      try {
        st = statSync(full);
      } catch (err) {
        return json({
          tool: "terminal_list",
          status: "error",
          path: dirPath,
          reason: err instanceof Error ? err.message : String(err),
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      if (!st.isDirectory()) {
        return json({
          tool: "terminal_list",
          status: "not_a_directory",
          path: dirPath,
          cwd,
          entries: [],
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      let entries: string[];
      try {
        entries = readdirSync(full, { withFileTypes: true }).map((e) => e.name);
      } catch (err) {
        return json({
          tool: "terminal_list",
          status: "error",
          path: dirPath,
          reason: err instanceof Error ? err.message : String(err),
          entries: [],
          evidence: {
            source: "nightguard-ai",
            checkedAt: new Date().toISOString(),
          },
        });
      }

      entries.sort((a, b) => a.localeCompare(b));

      return json({
        tool: "terminal_list",
        status: "ok",
        path: dirPath,
        cwd,
        entries,
        count: entries.length,
        evidence: {
          source: "nightguard-ai",
          checkedAt: new Date().toISOString(),
        },
      });
    },
  }),
];
