import { spawn } from "node:child_process";
import { basename, resolve } from "node:path";
import type { EvidenceStore } from "./store.js";
import { redactErrorMessage, redactSecrets, stripSecretEnv } from "./redact.js";

/**
 * SonarQube integration for NightGuard AI.
 *
 * Connects to a local or configured SonarQube server using environment
 * variables (`SONAR_HOST_URL`, optional `SONAR_TOKEN`). Never stores or logs
 * authentication tokens, and never fabricates passing quality gates when
 * SonarQube or `sonar-scanner` is unavailable.
 */

export interface SonarQubeIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  file: string;
  line: number | null;
  message: string;
  status: string;
}

export interface SonarQubeCondition {
  metricKey: string;
  status: string;
  actualValue: string;
  errorThreshold?: string;
}

export type SonarMode = "cloud" | "server";
export type SonarErrorKind =
  | "auth"
  | "not_found"
  | "network"
  | "scanner"
  | "unavailable"
  | "api";

export interface SonarQubeResult {
  status: "passed" | "failed" | "warning" | "unavailable" | "error";
  mode?: SonarMode;
  hostUrl: string;
  projectKey: string;
  organization?: string | null;
  projectUrl?: string | null;
  analysisId?: string | null;
  qualityGate: "OK" | "WARN" | "ERROR" | "NONE" | null;
  conditions: SonarQubeCondition[];
  issues: SonarQubeIssue[];
  totalIssues: number;
  scannerExecuted: boolean;
  scannerAvailable: boolean;
  tokenConfigured?: boolean;
  httpStatus?: number | null;
  errorKind?: SonarErrorKind | null;
  reason?: string;
  checkedAt: string;
}

export interface SonarQubeOptions {
  hostUrl?: string;
  projectKey?: string;
  organization?: string;
  token?: string;
  runScanner?: boolean;
  scannerBin?: string;
  timeoutMs?: number;
  maxIssues?: number;
  store?: EvidenceStore;
  runId?: number;
  proposalId?: number | null;
}

interface SonarStatusResponse {
  status?: string;
}

interface SonarQualityGateResponse {
  projectStatus?: {
    status?: string;
    conditions?: Array<{
      metricKey?: string;
      status?: string;
      actualValue?: string;
      errorThreshold?: string;
    }>;
  };
}

interface SonarIssuesResponse {
  total?: number;
  issues?: Array<{
    key?: string;
    rule?: string;
    severity?: string;
    type?: string;
    component?: string;
    line?: number;
    message?: string;
    status?: string;
  }>;
}

interface SonarAnalysesResponse {
  analyses?: Array<{
    key?: string;
    date?: string;
  }>;
}

const DEFAULT_HOST_URL = "http://127.0.0.1:9000";
const DEFAULT_CLOUD_URL = "https://sonarcloud.io";

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return value.slice(0, end);
}

function stripEdgeDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 45) start += 1;
  while (end > start && value.charCodeAt(end - 1) === 45) end -= 1;
  return value.slice(start, end);
}

function normalizeHostUrl(value?: string): string {
  return stripTrailingSlashes(
    (value ?? process.env.SONAR_HOST_URL ?? DEFAULT_HOST_URL).trim(),
  );
}

export function detectSonarMode(hostUrl: string): SonarMode {
  try {
    const parsed = new URL(hostUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === "sonarcloud.io" || host.endsWith(".sonarcloud.io") || host === "sonarqube.io") {
      return "cloud";
    }
  } catch {
    // Fall through to server mode.
  }
  return "server";
}

export function buildSonarProjectUrl(
  hostUrl: string,
  projectKey: string,
  mode: SonarMode = detectSonarMode(hostUrl),
): string | null {
  if (!projectKey.trim()) return null;
  try {
    const clean = validateHostUrl(hostUrl);
    if (mode === "cloud") {
      return `${DEFAULT_CLOUD_URL}/project/overview?id=${encodeURIComponent(projectKey)}`;
    }
    return `${clean}/dashboard?id=${encodeURIComponent(projectKey)}`;
  } catch {
    return null;
  }
}

export function getSonarConfigSummary(
  repoPath: string,
  overrides: { hostUrl?: string; projectKey?: string; organization?: string } = {},
): {
  mode: SonarMode;
  hostUrl: string;
  projectKey: string;
  organization: string | null;
  projectUrl: string | null;
  tokenConfigured: boolean;
} {
  const hostUrl = normalizeHostUrl(overrides.hostUrl);
  const mode = detectSonarMode(hostUrl);
  const projectKey =
    overrides.projectKey?.trim() ||
    process.env.SONAR_PROJECT_KEY?.trim() ||
    defaultProjectKey(repoPath);
  const organization =
    overrides.organization?.trim() ||
    process.env.SONAR_ORGANIZATION?.trim() ||
    null;
  const tokenConfigured = Boolean(process.env.SONAR_TOKEN?.trim());
  return {
    mode,
    hostUrl,
    projectKey,
    organization,
    projectUrl: buildSonarProjectUrl(hostUrl, projectKey, mode),
    tokenConfigured,
  };
}

const SAFE_PROJECT_KEY_PATTERN = /^[A-Za-z0-9._:/-]+$/;
const SAFE_ORGANIZATION_PATTERN = /^[A-Za-z0-9._-]+$/;
const SAFE_SCANNER_BIN_PATTERN = /^[A-Za-z0-9._:\\/-]+$/;

function validateHostUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported SonarQube URL protocol: ${parsed.protocol}`);
  }
  return stripTrailingSlashes(parsed.toString());
}

function validateScannerBin(bin: string): string {
  const trimmed = bin.trim();
  if (!trimmed || !SAFE_SCANNER_BIN_PATTERN.test(trimmed) || /[;&|`$<>\r\n]/.test(trimmed)) {
    throw new Error("Invalid sonar-scanner binary path.");
  }
  return trimmed;
}

function quoteWinCmdArg(value: string): string {
  if (/["\r\n]/.test(value)) {
    throw new Error("Unsafe character in sonar-scanner argument.");
  }
  return /\s/.test(value) ? `"${value}"` : value;
}

function defaultProjectKey(repoPath: string): string {
  const raw = basename(resolve(repoPath)) || "nightguard-project";
  return stripEdgeDashes(raw.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")) || "nightguard-project";
}

function buildAuthHeaders(token?: string): Record<string, string> {
  if (!token) return {};
  const encoded = Buffer.from(`${token}:`, "utf8").toString("base64");
  return { Authorization: `Basic ${encoded}` };
}

function extractFileFromComponent(component: string | undefined, projectKey: string): string {
  if (!component) return "";
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}

export async function isSonarQubeAvailable(
  hostUrl?: string,
  timeoutMs = 5_000,
): Promise<{ available: boolean; hostUrl: string; status?: string; reason?: string }> {
  const url = normalizeHostUrl(hostUrl);
  try {
    const response = await fetch(`${url}/api/system/status`, {
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      return {
        available: false,
        hostUrl: url,
        reason: `SonarQube responded with HTTP ${response.status}.`,
      };
    }

    const data = (await response.json()) as SonarStatusResponse;
    const isUp = data.status === "UP";
    return {
      available: isUp,
      hostUrl: url,
      status: data.status,
      reason: isUp ? undefined : `SonarQube status is "${data.status ?? "unknown"}" (expected "UP").`,
    };
  } catch (error) {
    return {
      available: false,
      hostUrl: url,
      reason: redactErrorMessage(error),
    };
  }
}

export async function checkSonarScannerAvailable(
  scannerBin = process.env.SONAR_SCANNER_BIN || "sonar-scanner",
): Promise<boolean> {
  let safeBin: string;
  try {
    safeBin = validateScannerBin(scannerBin);
  } catch {
    return false;
  }

  return new Promise((resolveResult) => {
    try {
      // Spawn directly with shell: false first; avoid passing args array with shell: true (DEP0190).
      const direct = spawn(safeBin, ["--version"], {
        shell: false,
        windowsHide: true,
        stdio: "ignore",
        env: stripSecretEnv(process.env),
      });

      const tryWindowsShim = () => {
        if (process.platform !== "win32") {
          resolveResult(false);
          return;
        }
        try {
          const cmdLine = `${quoteWinCmdArg(safeBin)} --version`;
          const viaShell = spawn(cmdLine, {
            shell: true,
            windowsHide: true,
            stdio: "ignore",
            env: stripSecretEnv(process.env),
          });
          viaShell.once("error", () => resolveResult(false));
          viaShell.once("close", (code) => resolveResult(code === 0));
        } catch {
          resolveResult(false);
        }
      };

      direct.once("error", () => tryWindowsShim());
      direct.once("close", (code) => {
        if (code === 0) {
          resolveResult(true);
        } else {
          resolveResult(false);
        }
      });
    } catch {
      resolveResult(false);
    }
  });
}

function runSonarScanner(
  repoPath: string,
  hostUrl: string,
  projectKey: string,
  organization: string | null,
  scannerBin: string,
  token: string | undefined,
  timeoutMs: number,
): Promise<{ ok: boolean; reason?: string }> {
  return new Promise((resolveResult) => {
    let safeBin: string;
    let safeUrl: string;
    try {
      safeBin = validateScannerBin(scannerBin);
      safeUrl = validateHostUrl(hostUrl);
      if (!SAFE_PROJECT_KEY_PATTERN.test(projectKey)) {
        resolveResult({ ok: false, reason: "Invalid SonarQube project key." });
        return;
      }
      if (organization && !SAFE_ORGANIZATION_PATTERN.test(organization)) {
        resolveResult({ ok: false, reason: "Invalid SonarQube organization key." });
        return;
      }
    } catch (error) {
      resolveResult({ ok: false, reason: redactErrorMessage(error, token ? [token] : []) });
      return;
    }

    const args = [
      `-Dsonar.projectKey=${projectKey}`,
      `-Dsonar.sources=src,dashboard/src,tools.ts,skills.ts,quickstart.ts`,
      `-Dsonar.tests=tests`,
      `-Dsonar.test.inclusions=**/*.test.ts`,
      `-Dsonar.tsconfigPaths=tsconfig.json`,
      `-Dsonar.host.url=${safeUrl}`,
      `-Dsonar.exclusions=**/node_modules/**,**/dist/**,**/coverage/**,**/.omega/**,**/.nightguard/**,**/.npm-cache/**,**/.npm-global/**,**/submission/**`,
    ];
    if (organization) {
      args.unshift(`-Dsonar.organization=${organization}`);
    }

    // Strip unrelated credentials from child env; pass only SONAR_TOKEN when explicitly set.
    const env = stripSecretEnv(process.env);
    if (token) {
      env.SONAR_TOKEN = token;
    }

    const secrets = token ? [token] : [];
    const spawnOptions = {
      cwd: resolve(repoPath),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"],
      env,
    };

    const isWinShim = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(safeBin);
    const child = isWinShim
      ? spawn([safeBin, ...args].map(quoteWinCmdArg).join(" "), {
          ...spawnOptions,
          shell: true,
        })
      : spawn(safeBin, args, {
          ...spawnOptions,
          shell: false,
        });

    let stderr = "";
    let timedOut = false;
    let settled = false;

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 4000) {
        stderr += chunk.toString("utf8");
      }
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // Already exited.
      }
    }, timeoutMs);

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut) {
        resolveResult({ ok: false, reason: `sonar-scanner timed out after ${timeoutMs}ms.` });
        return;
      }
      if (code === 0) {
        resolveResult({ ok: true });
        return;
      }
      const sanitized = redactSecrets(stderr, secrets);
      resolveResult({
        ok: false,
        reason: `sonar-scanner exited with code ${code ?? "null"}${sanitized.trim() ? `: ${sanitized.trim().slice(0, 400)}` : "."}`,
      });
    };

    child.once("error", (error) => {
      resolveResult({ ok: false, reason: redactErrorMessage(error, secrets) });
    });

    child.once("close", (code) => finish(code));
  });
}

function persistResult(
  result: SonarQubeResult,
  options: SonarQubeOptions,
): void {
  if (!options.store || options.runId === undefined) return;
  options.store.saveVerification(
    options.runId,
    {
      provider: "sonarqube",
      ...result,
    },
    options.proposalId ?? null,
    `sonarqube_${result.status}`,
  );
}

/**
 * Analyze a repository with SonarQube when available.
 * Never fabricates passing results and never persists secrets.
 */
export async function analyzeWithSonarQube(
  repoPath: string,
  options: SonarQubeOptions = {},
): Promise<SonarQubeResult> {
  const hostUrl = normalizeHostUrl(options.hostUrl);
  const mode = detectSonarMode(hostUrl);
  const projectKey = options.projectKey?.trim() || process.env.SONAR_PROJECT_KEY?.trim() || defaultProjectKey(repoPath);
  const organization = options.organization?.trim() || process.env.SONAR_ORGANIZATION?.trim() || null;
  const projectUrl = buildSonarProjectUrl(hostUrl, projectKey, mode);
  const token = options.token ?? process.env.SONAR_TOKEN;
  const tokenConfigured = Boolean(token?.trim());
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxIssues = options.maxIssues ?? 50;
  const scannerBin = options.scannerBin ?? process.env.SONAR_SCANNER_BIN ?? "sonar-scanner";
  const checkedAt = new Date().toISOString();
  const secrets = token ? [token] : [];

  const baseFields = {
    mode,
    hostUrl,
    projectKey,
    organization,
    projectUrl,
    analysisId: null as string | null,
    tokenConfigured,
    checkedAt,
  };

  const health = await isSonarQubeAvailable(hostUrl, Math.min(timeoutMs, 5_000));
  const scannerAvailable = await checkSonarScannerAvailable(scannerBin);

  if (!health.available) {
    const result: SonarQubeResult = {
      ...baseFields,
      status: "unavailable",
      qualityGate: null,
      conditions: [],
      issues: [],
      totalIssues: 0,
      scannerExecuted: false,
      scannerAvailable,
      errorKind: health.reason?.includes("HTTP ") ? "unavailable" : "network",
      reason: redactSecrets(
        `SonarQube ${mode === "cloud" ? "Cloud" : "server"} not reachable at ${hostUrl}: ${health.reason ?? "unavailable"}`,
        secrets,
      ),
    };
    persistResult(result, options);
    return result;
  }

  let scannerExecuted = false;
  if (options.runScanner) {
    if (mode === "cloud" && !tokenConfigured) {
      const result: SonarQubeResult = {
        ...baseFields,
        status: "error",
        qualityGate: null,
        conditions: [],
        issues: [],
        totalIssues: 0,
        scannerExecuted: false,
        scannerAvailable,
        errorKind: "auth",
        reason: "SONAR_TOKEN is required to run a SonarQube Cloud analysis.",
      };
      persistResult(result, options);
      return result;
    }
    if (mode === "cloud" && !organization) {
      const result: SonarQubeResult = {
        ...baseFields,
        status: "error",
        qualityGate: null,
        conditions: [],
        issues: [],
        totalIssues: 0,
        scannerExecuted: false,
        scannerAvailable,
        errorKind: "api",
        reason: "SONAR_ORGANIZATION is required to run a SonarQube Cloud analysis.",
      };
      persistResult(result, options);
      return result;
    }
    if (scannerAvailable) {
      const scan = await runSonarScanner(
        repoPath,
        hostUrl,
        projectKey,
        organization,
        scannerBin,
        token,
        timeoutMs,
      );
      scannerExecuted = scan.ok;
      if (!scan.ok) {
        const result: SonarQubeResult = {
          ...baseFields,
          status: "error",
          qualityGate: null,
          conditions: [],
          issues: [],
          totalIssues: 0,
          scannerExecuted: false,
          scannerAvailable,
          errorKind: "scanner",
          reason: scan.reason,
        };
        persistResult(result, options);
        return result;
      }
    }
  }

  const headers = buildAuthHeaders(token);

  try {
    const qgRes = await fetch(
      `${hostUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(projectKey)}`,
      {
        headers,
        signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
      },
    );

    if (!qgRes.ok) {
      const isAuthError = qgRes.status === 401 || qgRes.status === 403;
      const isNotFound = qgRes.status === 404;
      const errorKind: SonarErrorKind = isAuthError ? "auth" : isNotFound ? "not_found" : "api";
      const reason = isAuthError
        ? `SonarQube authentication failed (HTTP ${qgRes.status}). Check SONAR_TOKEN permissions.`
        : isNotFound
          ? `SonarQube project "${projectKey}" was not found (HTTP 404). Verify SONAR_PROJECT_KEY and run an initial analysis.`
          : `Quality gate query failed with HTTP ${qgRes.status}.`;
      const result: SonarQubeResult = {
        ...baseFields,
        status: "error",
        qualityGate: null,
        conditions: [],
        issues: [],
        totalIssues: 0,
        scannerExecuted,
        scannerAvailable,
        httpStatus: qgRes.status,
        errorKind,
        reason,
      };
      persistResult(result, options);
      return result;
    }

    const qgData = (await qgRes.json()) as SonarQualityGateResponse;
    const rawGate = qgData.projectStatus?.status;
    const qualityGate: SonarQubeResult["qualityGate"] =
      rawGate === "OK" || rawGate === "WARN" || rawGate === "ERROR" || rawGate === "NONE"
        ? rawGate
        : null;

    const conditions: SonarQubeCondition[] = (qgData.projectStatus?.conditions ?? []).map((c) => ({
      metricKey: c.metricKey ?? "unknown",
      status: c.status ?? "UNKNOWN",
      actualValue: c.actualValue ?? "",
      errorThreshold: c.errorThreshold,
    }));

    // Retrieve the real latest analysis ID when available (never fabricate one).
    let analysisId: string | null = null;
    try {
      const analysesRes = await fetch(
        `${hostUrl}/api/project_analyses/search?project=${encodeURIComponent(projectKey)}&ps=1`,
        {
          headers,
          signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000)),
        },
      );
      if (analysesRes.ok) {
        const analysesData = (await analysesRes.json()) as SonarAnalysesResponse;
        const firstKey = analysesData.analyses?.[0]?.key;
        if (typeof firstKey === "string" && firstKey.trim()) {
          analysisId = firstKey.trim();
        }
      }
    } catch {
      analysisId = null;
    }

    const issuesRes = await fetch(
      `${hostUrl}/api/issues/search?componentKeys=${encodeURIComponent(projectKey)}&resolved=false&ps=${Math.min(Math.max(1, maxIssues), 500)}`,
      {
        headers,
        signal: AbortSignal.timeout(Math.min(timeoutMs, 15_000)),
      },
    );

    let issues: SonarQubeIssue[] = [];
    let totalIssues = 0;

    if (issuesRes.ok) {
      const issuesData = (await issuesRes.json()) as SonarIssuesResponse;
      totalIssues = Number(issuesData.total ?? 0);
      issues = (issuesData.issues ?? []).map((issue) => ({
        key: issue.key ?? "",
        rule: issue.rule ?? "",
        severity: issue.severity ?? "INFO",
        type: issue.type ?? "CODE_SMELL",
        file: extractFileFromComponent(issue.component, projectKey),
        line: typeof issue.line === "number" ? issue.line : null,
        message: redactSecrets(issue.message ?? "", secrets),
        status: issue.status ?? "OPEN",
      }));
    }

    const status: SonarQubeResult["status"] =
      qualityGate === "OK"
        ? "passed"
        : qualityGate === "WARN"
          ? "warning"
          : qualityGate === "ERROR"
            ? "failed"
            : "warning";

    const result: SonarQubeResult = {
      ...baseFields,
      analysisId,
      status,
      qualityGate,
      conditions,
      issues,
      totalIssues,
      scannerExecuted,
      scannerAvailable,
      httpStatus: qgRes.status,
      errorKind: null,
      reason:
        options.runScanner && !scannerAvailable
          ? "sonar-scanner CLI not installed; fetched existing project status only."
          : undefined,
    };
    persistResult(result, options);
    return result;
  } catch (error) {
    const sanitized = redactErrorMessage(error, secrets);
    const result: SonarQubeResult = {
      ...baseFields,
      status: "error",
      qualityGate: null,
      conditions: [],
      issues: [],
      totalIssues: 0,
      scannerExecuted,
      scannerAvailable,
      errorKind: "network",
      reason: sanitized,
    };
    persistResult(result, options);
    return result;
  }
}

/**
 * Generates sonar-project.properties content without modifying the repo.
 */
export function buildSonarPropertiesContent(
  repoPath: string,
  projectKey?: string,
  hostUrl?: string,
  organization?: string,
): string {
  const key = projectKey?.trim() || process.env.SONAR_PROJECT_KEY?.trim() || defaultProjectKey(repoPath);
  const url = normalizeHostUrl(hostUrl);
  const org = organization?.trim() || process.env.SONAR_ORGANIZATION?.trim() || "";
  const lines = [
    `sonar.projectKey=${key}`,
    `sonar.projectName=${basename(resolve(repoPath)) || key}`,
  ];
  if (org) {
    lines.push(`sonar.organization=${org}`);
  }
  lines.push(
    `sonar.sources=src,dashboard/src,tools.ts,skills.ts,quickstart.ts`,
    `sonar.tests=tests`,
    `sonar.test.inclusions=**/*.test.ts`,
    `sonar.tsconfigPaths=tsconfig.json`,
    `sonar.sourceEncoding=UTF-8`,
    `sonar.host.url=${url}`,
    `sonar.exclusions=**/node_modules/**,**/dist/**,**/coverage/**,**/.omega/**,**/.nightguard/**,**/.npm-cache/**,**/.npm-global/**,**/submission/**`,
    "",
  );
  return lines.join("\n");
}
