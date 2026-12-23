async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${response.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  health: () => request<import("./types").HealthResponse>("/api/health"),
  overview: () => request<import("./types").OverviewResponse>("/api/overview"),
  runs: () => request<{ runs: import("./types").RunSummary[] }>("/api/runs"),
  runDetail: (id: number) =>
    request<{
      run: import("./types").RunSummary;
      testResults: import("./types").TestResultRecord[];
      fingerprints: import("./types").FingerprintRecord[];
    }>(`/api/runs/${id}`),
  startScan: (payload: {
    repoPath?: string;
    repeats?: number;
    proposeRepairs?: boolean;
    tirionProposeRepairs?: boolean;
    sonarQube?: boolean;
  }) =>
    request<{
      runId: number;
      sessionId: number;
      language: string;
      framework: string;
      testsDiscovered: number;
      totalRuns: number;
      passing: number;
      failing: number;
      potentiallyFlaky: number;
      fingerprints: number;
      proposalsCreated: number;
      sonarStatus: string;
    }>("/api/scan", { method: "POST", body: JSON.stringify(payload) }),
  investigations: () =>
    request<{
      investigations: import("./types").InvestigationRecord[];
      fingerprints: import("./types").FingerprintRecord[];
    }>("/api/investigations"),
  proposals: () =>
    request<{
      proposals: import("./types").ProposalRecord[];
      outcomes: Array<{
        id: number;
        proposalId: number;
        status: string;
        outcome: Record<string, unknown>;
        createdAt: string;
      }>;
    }>("/api/proposals"),
  approveProposal: (id: number) =>
    request(`/api/proposals/${id}/approve`, { method: "POST" }),
  rejectProposal: (id: number) =>
    request(`/api/proposals/${id}/reject`, { method: "POST" }),
  applyProposal: (id: number, verifyRepeats = 3, verifySonarQube = false) =>
    request<{
      outcome: Record<string, unknown>;
      proposalStatus: string;
      sonarVerification: Record<string, unknown> | null;
    }>(`/api/proposals/${id}/apply`, {
      method: "POST",
      body: JSON.stringify({ verifyRepeats, verifySonarQube }),
    }),
  sessions: () =>
    request<{ sessions: import("./types").SessionRecord[] }>("/api/sessions"),
  overnight: (lines = 150) =>
    request<import("./types").OvernightResponse>(`/api/overnight?lines=${lines}`),
  startOvernight: (payload: {
    repeats?: number;
    intervalMs?: number;
    durationMs?: number;
    maxCycles?: number;
    proposeRepairs?: boolean;
    tirionProposeRepairs?: boolean;
    sonarQube?: boolean;
  }) =>
    request<{ ok: boolean; pid: number }>("/api/overnight/start", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  stopOvernight: () =>
    request<{ stopped: boolean; pid: number | null; message: string }>(
      "/api/overnight/stop",
      { method: "POST" },
    ),
  reconcileOvernight: () =>
    request<{ reconciled: boolean; reason: string; interruptedSessions: number }>(
      "/api/overnight/reconcile",
      { method: "POST" },
    ),
  reports: (name?: string) =>
    request<import("./types").ReportsResponse>(
      name ? `/api/reports?name=${encodeURIComponent(name)}` : "/api/reports",
    ),
  sonarQube: () =>
    request<import("./types").SonarQubeResponse>("/api/sonarqube"),
  checkSonarQube: (payload: {
    runScanner?: boolean;
    hostUrl?: string;
    projectKey?: string;
    organization?: string;
  } = {}) =>
    request<{ result: import("./types").SonarQubeLatestResult }>("/api/sonarqube/check", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  omega: () => request<import("./types").OmegaResponse>("/api/omega"),
};
