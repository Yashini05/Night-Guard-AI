/**
 * Centralized secret redaction and child-environment sanitization for NightGuard AI.
 *
 * Ensures API keys, bearer/basic tokens, passwords, private keys, connection
 * strings, and sensitive environment-variable values are redacted before output
 * is stored in SQLite, written to Markdown reports, saved in session evidence,
 * or printed in errors/logs.
 */

const REDACTED = "[REDACTED]";

const SECRET_ENV_NAME_PATTERN =
  /(?:^|_)(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|ACCESS_?KEY|AUTH_?TOKEN|CLIENT_?SECRET|DATABASE_?URL|DB_?PASS(?:WORD)?|CONNECTION_?STRING|SONAR_?TOKEN|GEMINI_?API_?KEY|GOOGLE_?API_?KEY|OPENAI_?API_?KEY|ANTHROPIC_?API_?KEY|GITHUB_?TOKEN|NPM_?TOKEN)(?:$|_)/i;

// Ordered from multi-line / specific patterns to general key-value patterns.
const SECRET_PATTERNS: Array<{ regex: RegExp; replace: (...args: string[]) => string }> = [
  // PEM private key blocks.
  {
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => `-----BEGIN PRIVATE KEY-----\n${REDACTED}\n-----END PRIVATE KEY-----`,
  },
  // Connection strings with embedded user:password@host credentials.
  {
    regex: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|mssql|https?):\/\/[^:/?#\s"'`]+:)([^@\s"'`]+)(@)/gi,
    replace: (_m, prefix, _secret, at) => `${prefix}${REDACTED}${at}`,
  },
  // Authorization headers (Bearer / Basic / Token).
  {
    regex: /(authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+)([A-Za-z0-9._~+/=-]+)/gi,
    replace: (_m, prefix) => `${prefix}${REDACTED}`,
  },
  // Standalone Bearer tokens.
  {
    regex: /(\bbearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
    replace: (_m, prefix) => `${prefix}${REDACTED}`,
  },
  // Well-known provider/token prefixes.
  {
    regex: /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|sq[pau]_[A-Za-z0-9]{16,})/g,
    replace: () => REDACTED,
  },
  // JWT tokens (header.payload.signature).
  {
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replace: () => REDACTED,
  },
  // JSON key-value secrets: "apiKey": "value", "password": "value", etc.
  {
    regex: /(["'](?:[A-Za-z0-9_]*(?:api_?key|token|secret|password|passwd|private_?key|access_?key|client_?secret|credential|auth_?token|database_?url|connection_?string)[A-Za-z0-9_]*)["']\s*:\s*["'])([^"'\r\n]{4,})(["'])/gi,
    replace: (_m, prefix, _val, suffix) => `${prefix}${REDACTED}${suffix}`,
  },
  // Env-var / assignment secrets: API_KEY=value, password: value, etc.
  {
    regex: /(\b(?:[A-Za-z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_?KEY|ACCESS_?KEY|CLIENT_?SECRET|CREDENTIAL|AUTH_?TOKEN|DATABASE_?URL|CONNECTION_?STRING)[A-Za-z0-9_]*)\s*[:=]\s*["']?)([^\s"'`,;}\r\n]{4,})/gi,
    replace: (_m, prefix, val) => {
      // Avoid redacting obvious placeholders already redacted.
      if (val === REDACTED || val.toUpperCase() === "[REDACTED]") return `${prefix}${REDACTED}`;
      return `${prefix}${REDACTED}`;
    },
  },
];

/**
 * Collect exact values from currently set sensitive environment variables.
 * Never returns variable names; ignores trivially short values (< 6 chars)
 * to avoid corrupting normal output.
 */
export function collectEnvSecrets(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const secrets = new Set<string>();
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.length < 6) continue;
    if (SECRET_ENV_NAME_PATTERN.test(key)) {
      secrets.add(value);
    }
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

function redactWithLiterals(
  input: string,
  literals: readonly string[],
): string {
  if (!input) return input;

  let output = input;

  for (const secret of literals) {
    if (output.includes(secret)) {
      output = output.split(secret).join(REDACTED);
    }
  }

  // Apply pattern-based secret scrubbing.
  for (const { regex, replace } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    output = output.replace(regex, replace);
  }

  return output;
}

/**
 * Redact known secret patterns, active sensitive env-var values, and any
 * caller-supplied extra secrets from a string.
 */
export function redactSecrets(
  input: string,
  extraSecrets: readonly string[] = [],
): string {
  if (!input) return input;

  // Replace exact known secrets first (longest first to prevent partial leaks).
  const literals = [...extraSecrets, ...collectEnvSecrets()]
    .filter((value) => typeof value === "string" && value.length >= 4)
    .sort((a, b) => b.length - a.length);

  return redactWithLiterals(input, literals);
}

/**
 * Recursively redact strings inside plain objects/arrays while preserving
 * non-string primitives and skipping explicitly exempted exact-patch keys
 * (such as `originalContent` / `replacementContent` / `expected` / `replacement`).
 */
export function redactValue<T>(
  value: T,
  options: {
    extraSecrets?: readonly string[];
    skipKeys?: ReadonlySet<string>;
  } = {},
  seen = new WeakSet<object>(),
  precomputedLiterals?: readonly string[],
): T {
  const literals =
    precomputedLiterals ??
    [...(options.extraSecrets ?? []), ...collectEnvSecrets()]
      .filter((entry) => typeof entry === "string" && entry.length >= 4)
      .sort((a, b) => b.length - a.length);
  const skipKeys = options.skipKeys;

  if (typeof value === "string") {
    return redactWithLiterals(value, literals) as T;
  }

  if (value === null || typeof value !== "object") {
    return value;
  }

  if (seen.has(value)) {
    return value;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) =>
      redactValue(item, options, seen, literals),
    ) as T;
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (skipKeys?.has(key)) {
      out[key] = entry;
    } else {
      out[key] = redactValue(entry, options, seen, literals);
    }
  }
  return out as T;
}

/**
 * Format an error safely with secret redaction.
 */
export function redactErrorMessage(
  error: unknown,
  extraSecrets: readonly string[] = [],
): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw, extraSecrets);
}

/**
 * Create a copy of `env` with sensitive credential variables removed so child
 * verification/scanner processes do not accidentally inherit unrelated secrets.
 */
export function stripSecretEnv(
  env: NodeJS.ProcessEnv = process.env,
  keepKeys: readonly string[] = [],
): NodeJS.ProcessEnv {
  const keep = new Set(keepKeys.map((k) => k.toUpperCase()));
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === "NODE_TEST_CONTEXT") continue;
    if (keep.has(key.toUpperCase())) {
      sanitized[key] = value;
      continue;
    }
    if (SECRET_ENV_NAME_PATTERN.test(key)) continue;
    sanitized[key] = value;
  }
  return sanitized;
}
