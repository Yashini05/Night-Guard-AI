
import type { FailureFingerprint } from "./fingerprint.js";

export type DiagnosisCategory =
  | "timeout"
  | "assertion"
  | "null-reference"
  | "type-error"
  | "module-resolution"
  | "permission"
  | "port-conflict"
  | "async-race"
  | "environment"
  | "unknown";

export interface DiagnosisEvidence {
  fingerprint: string;
  category: DiagnosisCategory;
  likelyCause: string;
  explanation: string;
  evidence: string[];
  recommendedActions: string[];
  confidence: "low" | "medium" | "high";
  needsHumanReview: true;
}

export interface ReasoningResult {
  analyzedAt: string;
  totalAnalyzed: number;
  diagnoses: DiagnosisEvidence[];
  unresolved: number;
}

interface Rule {
  category: DiagnosisCategory;
  patterns: RegExp[];
  cause: string;
  explanation: string;
  actions: string[];
}

const RULES: Rule[] = [
  {
    category: "timeout",
    patterns: [
      /timeout/i,
      /timed out/i,
      /exceeded.*time/i,
    ],
    cause: "Test execution exceeded its time limit.",
    explanation:
      "The test did not complete within the configured execution window. " +
      "Possible causes include slow operations, blocked asynchronous work, " +
      "or an environment-dependent delay.",
    actions: [
      "Inspect asynchronous operations and awaited promises.",
      "Check for network or filesystem operations that may hang.",
      "Compare execution duration across repeated runs.",
    ],
  },
  {
    category: "assertion",
    patterns: [
      /assertionerror/i,
      /expected .* to (equal|be|match)/i,
      /expect\(.*\)\.to/i,
      /assert\./i,
    ],
    cause: "A test assertion did not match the observed result.",
    explanation:
      "The test received a value different from its expected result. " +
      "The implementation, test expectation, or test setup may be incorrect.",
    actions: [
      "Compare expected and actual values.",
      "Inspect the function called by the failing test.",
      "Check whether shared test data is being mutated.",
    ],
  },
  {
    category: "null-reference",
    patterns: [
      /cannot read propert(y|ies) of (null|undefined)/i,
      /cannot read.*undefined/i,
      /is not defined/i,
    ],
    cause: "Code attempted to access a missing value.",
    explanation:
      "A value may not have been initialized, returned, or supplied before it was accessed.",
    actions: [
      "Inspect the failing property access.",
      "Trace where the value is initialized.",
      "Check whether optional data needs validation.",
    ],
  },
  {
    category: "type-error",
    patterns: [
      /typeerror/i,
      /is not a function/i,
      /not assignable to type/i,
      /invalid type/i,
    ],
    cause: "An operation received an unexpected type or value.",
    explanation:
      "The failure suggests a mismatch between the expected and actual type or operation.",
    actions: [
      "Inspect the failing expression and its input types.",
      "Check function return values.",
      "Review TypeScript declarations and runtime validation.",
    ],
  },
  {
    category: "module-resolution",
    patterns: [
      /cannot find module/i,
      /module not found/i,
      /err_module_not_found/i,
      /failed to resolve import/i,
    ],
    cause: "A dependency or module could not be resolved.",
    explanation:
      "The runtime could not locate a required module or import target.",
    actions: [
      "Check the import path and file name.",
      "Verify dependency installation.",
      "Inspect package export and module configuration.",
    ],
  },
  {
    category: "permission",
    patterns: [
      /eacces/i,
      /eperm/i,
      /permission denied/i,
      /access is denied/i,
    ],
    cause: "The process could not access a required resource.",
    explanation:
      "The operating system denied a filesystem or process operation.",
    actions: [
      "Inspect the resource permissions.",
      "Check whether another process holds a lock.",
      "Avoid changing permissions without understanding the resource.",
    ],
  },
  {
    category: "port-conflict",
    patterns: [
      /eaddrinuse/i,
      /address already in use/i,
      /port.*already.*use/i,
    ],
    cause: "A required network port is already occupied.",
    explanation:
      "Another process may already be listening on the requested port.",
    actions: [
      "Identify the process using the port.",
      "Check for duplicate test servers.",
      "Use isolated ports for parallel tests.",
    ],
  },
  {
    category: "async-race",
    patterns: [
      /unhandledrejection/i,
      /unhandled promise rejection/i,
      /race condition/i,
      /flaky/i,
    ],
    cause: "An asynchronous timing or synchronization issue may exist.",
    explanation:
      "The failure may depend on execution order, shared state, or incomplete asynchronous cleanup.",
    actions: [
      "Check missing await statements.",
      "Inspect shared state between tests.",
      "Verify timers, event listeners, and background tasks are cleaned up.",
      "Compare repeated test outcomes.",
    ],
  },
  {
    category: "environment",
    patterns: [
      /environment variable/i,
      /configuration.*missing/i,
      /enoent/i,
      /connection refused/i,
    ],
    cause: "A required environment resource or configuration may be unavailable.",
    explanation:
      "The test may depend on a missing configuration value, file, or external service.",
    actions: [
      "Inspect required environment variables.",
      "Check expected files and service availability.",
      "Compare local and CI execution environments.",
    ],
  },
];

function collectEvidence(
  fingerprint: FailureFingerprint,
): string[] {
  const evidence = new Set<string>();

  if (fingerprint.representativeMessage) {
    evidence.add(fingerprint.representativeMessage);
  }

  if (fingerprint.representativeStack) {
    evidence.add(
      fingerprint.representativeStack.slice(0, 1500),
    );
  }

  for (const item of fingerprint.evidence ?? []) {
    if (item.message) evidence.add(item.message);
    if (item.stack) evidence.add(item.stack.slice(0, 1500));
  }

  return [...evidence].slice(0, 10);
}

function diagnose(
  fingerprint: FailureFingerprint,
): DiagnosisEvidence {
  const evidence = collectEvidence(fingerprint);
  const searchableText = [
    fingerprint.category,
    fingerprint.representativeMessage,
    fingerprint.representativeStack,
    ...evidence,
  ].join("\n");

  const matchingRule = RULES.find((rule) =>
    rule.patterns.some((pattern) => pattern.test(searchableText)),
  );

  if (!matchingRule) {
    return {
      fingerprint: fingerprint.fingerprint,
      category: "unknown",
      likelyCause: "Root cause could not be determined.",
      explanation:
        "Available failure evidence does not match a sufficiently reliable diagnostic rule.",
      evidence,
      recommendedActions: [
        "Inspect the complete test output.",
        "Review the associated test and source files.",
        "Gather additional evidence before proposing a repair.",
      ],
      confidence: "low",
      needsHumanReview: true,
    };
  }

  const confidence =
    evidence.length >= 3 ? "medium" : "low";

  return {
    fingerprint: fingerprint.fingerprint,
    category: matchingRule.category,
    likelyCause: matchingRule.cause,
    explanation: matchingRule.explanation,
    evidence,
    recommendedActions: matchingRule.actions,
    confidence,
    needsHumanReview: true,
  };
}

export function reasonAboutFailures(
  fingerprints: FailureFingerprint[],
): ReasoningResult {
  const diagnoses = fingerprints.map(diagnose);

  return {
    analyzedAt: new Date().toISOString(),
    totalAnalyzed: diagnoses.length,
    diagnoses,
    unresolved: diagnoses.filter(
      (item) => item.category === "unknown",
    ).length,
  };
}
