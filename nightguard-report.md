# NightGuard AI Reliability Report

Generated: 2026-12-22T17:03:28.141Z

## Repository Information

- **Repository:** NightGuard AI
- **Path:** D:\NightGuard AI
- **Language:** TypeScript (high)
- **Package manager:** npm
- **Has package.json:** Yes
- **Has lockfile:** Yes
- **Test framework:** node:test (high)
- **Test command:** node --import tsx --test
- **Test config files:** None

## Tests Discovered and Executed

- **Tests discovered:** 11
- **Test files executed:** 11

| Test file | Framework | Matched glob |
|---|---|---|
| tests/e2e/nightguard-e2e.test.ts | node:test | **/*.test.ts |
| tests/e2e/session-recovery-e2e.test.ts | node:test | **/*.test.ts |
| tests/nightguard-demo.test.ts | node:test | **/*.test.ts |
| tests/repair-fixture.test.ts | node:test | **/*.test.ts |
| tests/unit/executor-flaky-fingerprint.test.ts | node:test | **/*.test.ts |
| tests/unit/repair-lifecycle.test.ts | node:test | **/*.test.ts |
| tests/unit/repair-verification-consistency.test.ts | node:test | **/*.test.ts |
| tests/unit/scanner-discovery.test.ts | node:test | **/*.test.ts |
| tests/unit/session-recovery.test.ts | node:test | **/*.test.ts |
| tests/unit/sonarqube.test.ts | node:test | **/*.test.ts |
| tests/unit/tools-safety.test.ts | node:test | **/*.test.ts |

## Execution Summary

- **Total test runs:** 22
- **Passing runs:** 19
- **Failing runs:** 3
- **Timed out runs:** 0
- **Interrupted runs:** 0
- **Potentially flaky tests:** 1
- **Execution duration:** 38.81 s
- **Started:** 2026-12-22T17:02:49.312Z
- **Finished:** 2026-12-22T17:03:28.125Z
- **Persistent run id:** 17
- **Workflow session id:** 2

## Per-Test Results

| Test file | Classification | Runs | Passing | Failing | Timed out | Interrupted |
|---|---|---|---|---|---|---|
| nightguard-e2e.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| session-recovery-e2e.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| nightguard-demo.test.ts | potentially_flaky | 2 | 1 | 1 | 0 | 0 |
| repair-fixture.test.ts | consistently_failing | 2 | 0 | 2 | 0 | 0 |
| executor-flaky-fingerprint.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| repair-lifecycle.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| repair-verification-consistency.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| scanner-discovery.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| session-recovery.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| sonarqube.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| tools-safety.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |

## Potential Flaky Tests

| Test file | Classification | Runs | Passing | Failing | Timed out | Interrupted |
|---|---|---|---|---|---|---|
| nightguard-demo.test.ts | potentially_flaky | 2 | 1 | 1 | 0 | 0 |

### Flaky test run history

#### D:\NightGuard AI\tests\nightguard-demo.test.ts

- Command: `node --import tsx --test "D:\NightGuard AI\tests\nightguard-demo.test.ts"`
- Runs: 2 (passing: 1, failing: 1, timed out: 0, interrupted: 0)
| Run # | Passed | Timed out | Interrupted | Exit code | Duration |
|---|---|---|---|---|---|
| 1 | Yes | No | No | 0 | 244.7 ms |
| 2 | No | No | No | 1 | 253.0 ms |

## Failure Fingerprints

| Fingerprint | Category | Failures | Test files | First seen |
|---|---|---|---|---|
| `7a434b37ea94ff1b` | AssertionError | 2 | D:\NightGuard AI\tests\repair-fixture.test.ts | 2026-12-22T17:02:57.526Z |
| `7c733775137ee50d` | AssertionError | 1 | D:\NightGuard AI\tests\nightguard-demo.test.ts | 2026-12-22T17:02:57.273Z |

### Failure evidence details

#### AssertionError (`7a434b37ea94ff1b`) - 2 failure(s)

- **Representative message:** ✖ calculateDiscount returns the final discounted price (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\repair-fixture.test.ts:<number>:<number> ✖ calculateDiscount returns the final discounted price (<duration>) AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: <number> !== <number> at TestContext.<anonymous> (<path> AI\tests\repair-fixture.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.start (node:internal<path>) at startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: true, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }
- **Representative stack:**
```
✖ calculateDiscount returns the final discounted price | ℹ tests 1 | ℹ suites 0 | ℹ pass 0 | ℹ fail 1 | ℹ cancelled 0 | ℹ skipped 0 | ℹ todo 0
```
- **Test files:** D:\NightGuard AI\tests\repair-fixture.test.ts
- **First seen:** 2026-12-22T17:02:57.526Z
- **Last seen:** 2026-12-22T17:02:58.082Z

#### AssertionError (`7c733775137ee50d`) - 1 failure(s)

- **Representative message:** Demo invocation: <number> ✔ NightGuard demo: stable test passes (<duration>) ✖ NightGuard demo: intentionally intermittent test (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<duration>) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (<path> AI\tests\nightguard-demo.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }
- **Representative stack:**
```
Demo invocation: 50 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0
```
- **Test files:** D:\NightGuard AI\tests\nightguard-demo.test.ts
- **First seen:** 2026-12-22T17:02:57.273Z
- **Last seen:** 2026-12-22T17:02:57.526Z

## Errors and Limitations

_No errors encountered._

- **Non-destructive execution:** Commands are checked against a safety allowlist; destructive commands are rejected.
- **File-level granularity:** Tests are executed per test file via the framework command; individual test-case parsing is not performed in this version.
- **Flaky detection requires at least 2 runs:** A single execution is never classified as flaky.
- **Storage:** Evidence is persisted to SQLite under `.nightguard/evidence.sqlite` (no secrets stored).


# NightGuard AI - Failure Investigation

**Run ID:** 17

**Analyzed:** 2 failure fingerprints

**Unresolved:** 0

## Root-cause assessments

### A test assertion did not match the observed result.

- **Category:** assertion
- **Confidence:** low
- **Human review required:** Yes
- **Fingerprint:** `7a434b37ea94ff1b`

The test received a value different from its expected result. The implementation, test expectation, or test setup may be incorrect.

**Supporting evidence:**

- ✖ calculateDiscount returns the final discounted price (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\repair-fixture.test.ts:<number>:<number> ✖ calculateDiscount returns the final discounted price (<duration>) AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: <number> !== <number> at TestContext.<anonymous> (<path> AI\tests\repair-f
- ✖ calculateDiscount returns the final discounted price | ℹ tests 1 | ℹ suites 0 | ℹ pass 0 | ℹ fail 1 | ℹ cancelled 0 | ℹ skipped 0 | ℹ todo 0

**Recommended actions:**

- Compare expected and actual values.
- Inspect the function called by the failing test.
- Check whether shared test data is being mutated.

---

### A test assertion did not match the observed result.

- **Category:** assertion
- **Confidence:** low
- **Human review required:** Yes
- **Fingerprint:** `7c733775137ee50d`

The test received a value different from its expected result. The implementation, test expectation, or test setup may be incorrect.

**Supporting evidence:**

- Demo invocation: <number> ✔ NightGuard demo: stable test passes (<duration>) ✖ NightGuard demo: intentionally intermittent test (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<duration>) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for Night
- Demo invocation: 50 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0

**Recommended actions:**

- Compare expected and actual values.
- Inspect the function called by the failing test.
- Check whether shared test data is being mutated.

---

## Source investigation

These findings contain source context and heuristic hypotheses.

```json
{
  "repository": "D:\\NightGuard AI",
  "totalFailures": 2,
  "investigated": 2,
  "insufficientEvidence": 0,
  "findings": [
    {
      "fingerprint": "7a434b37ea94ff1b",
      "category": "AssertionError",
      "status": "investigated",
      "summary": "Inspected 1 source file(s) associated with 2 matching failure(s).",
      "failureCount": 2,
      "affectedTests": [
        "D:\\NightGuard AI\\tests\\repair-fixture.test.ts"
      ],
      "evidence": {
        "messages": [
          "✖ calculateDiscount returns the final discounted price (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\\repair-fixture.test.ts:<number>:<number> ✖ calculateDiscount returns the final discounted price (<duration>) AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: <number> !== <number> at TestContext.<anonymous> (<path> AI\\tests\\repair-fixture.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.start (node:internal<path>) at startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: true, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
        ],
        "stackTraces": [
          "✖ calculateDiscount returns the final discounted price | ℹ tests 1 | ℹ suites 0 | ℹ pass 0 | ℹ fail 1 | ℹ cancelled 0 | ℹ skipped 0 | ℹ todo 0"
        ],
        "exitCodes": [
          1,
          1
        ],
        "durationsMs": [
          314.7559999999994,
          240.66289999999935
        ]
      },
      "sourceContext": [
        {
          "file": "tests/repair-fixture.test.ts",
          "language": "ts",
          "lineStart": 1,
          "lineEnd": 12,
          "content": "1: \n2: import test from \"node:test\";\n3: import assert from \"node:assert/strict\";\n4: \n5: import { calculateDiscount } from \"../src/repair-fixture.js\";\n6: \n7: test(\"calculateDiscount returns the final discounted price\", () => {\n8:   const result = calculateDiscount(100, 10);\n9: \n10:   assert.equal(result, 90);\n11: });\n12: ",
          "relevance": [
            "Associated with failing test",
            "Referenced by failure output or stack trace"
          ]
        }
      ],
      "hypotheses": [
        {
          "title": "An expected value did not match the observed result",
          "explanation": "The failure appears assertion-related. The underlying cause may be incorrect application behavior, stale test expectations, or nondeterministic test data.",
          "confidence": "low",
          "supportingEvidence": [
            "✖ calculateDiscount returns the final discounted price (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\\repair-fixture.test.ts:<number>:<number> ✖ calculateDiscount returns the final discounted price (<duration>) AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: <number> !== <number> at TestContext.<anonymous> (<path> AI\\tests\\repair-fixture.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.start (node:internal<path>) at startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: true, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
          ],
          "recommendedInvestigation": "Compare the assertion, actual value, test setup, and application code before proposing a change."
        }
      ],
      "recommendedActions": [
        "Compare the assertion, actual value, test setup, and application code before proposing a change."
      ],
      "limitations": [
        "Root-cause hypotheses are heuristic, not confirmed diagnoses.",
        "No source files were modified during investigation.",
        "No repair has been applied or verified."
      ],
      "investigatedAt": "2026-12-22T17:03:28.136Z"
    },
    {
      "fingerprint": "7c733775137ee50d",
      "category": "AssertionError",
      "status": "investigated",
      "summary": "Inspected 1 source file(s) associated with 1 matching failure(s).",
      "failureCount": 1,
      "affectedTests": [
        "D:\\NightGuard AI\\tests\\nightguard-demo.test.ts"
      ],
      "evidence": {
        "messages": [
          "Demo invocation: <number> ✔ NightGuard demo: stable test passes (<duration>) ✖ NightGuard demo: intentionally intermittent test (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<duration>) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (<path> AI\\tests\\nightguard-demo.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
        ],
        "stackTraces": [
          "Demo invocation: 50 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0"
        ],
        "exitCodes": [
          1
        ],
        "durationsMs": [
          253.03139999999985
        ]
      },
      "sourceContext": [
        {
          "file": "tests/nightguard-demo.test.ts",
          "language": "ts",
          "lineStart": 1,
          "lineEnd": 32,
          "content": "1: \n2: import test from \"node:test\";\n3: import assert from \"node:assert/strict\";\n4: import { existsSync, readFileSync, writeFileSync } from \"node:fs\";\n5: import { join, dirname } from \"node:path\";\n6: import { fileURLToPath } from \"node:url\";\n7: \n8: const directory = dirname(fileURLToPath(import.meta.url));\n9: const counterFile = join(directory, \".nightguard-demo-counter\");\n10: \n11: test(\"NightGuard demo: stable test passes\", () => {\n12:   assert.equal(2 + 2, 4);\n13: });\n14: \n15: test(\"NightGuard demo: intentionally intermittent test\", () => {\n16:   const previousCount = existsSync(counterFile)\n17:     ? Number(readFileSync(counterFile, \"utf8\"))\n18:     : 0;\n19: \n20:   const currentCount = previousCount + 1;\n21: \n22:   writeFileSync(counterFile, String(currentCount), \"utf8\");\n23: \n24:   console.log(\"Demo invocation: \" + currentCount);\n25: \n26:   assert.equal(\n27:     currentCount % 2,\n28:     1,\n29:     \"Intentional intermittent failure for NightGuard detection.\"\n30:   );\n31: });\n32: ",
          "relevance": [
            "Associated with failing test",
            "Referenced by failure output or stack trace"
          ]
        }
      ],
      "hypotheses": [
        {
          "title": "An expected value did not match the observed result",
          "explanation": "The failure appears assertion-related. The underlying cause may be incorrect application behavior, stale test expectations, or nondeterministic test data.",
          "confidence": "low",
          "supportingEvidence": [
            "Demo invocation: <number> ✔ NightGuard demo: stable test passes (<duration>) ✖ NightGuard demo: intentionally intermittent test (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<duration>) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (<path> AI\\tests\\nightguard-demo.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
          ],
          "recommendedInvestigation": "Compare the assertion, actual value, test setup, and application code before proposing a change."
        }
      ],
      "recommendedActions": [
        "Compare the assertion, actual value, test setup, and application code before proposing a change."
      ],
      "limitations": [
        "Root-cause hypotheses are heuristic, not confirmed diagnoses.",
        "No source files were modified during investigation.",
        "No repair has been applied or verified.",
        "Only one matching failure was recorded. More executions may be needed to establish a reproducible pattern."
      ],
      "investigatedAt": "2026-12-22T17:03:28.140Z"
    }
  ],
  "createdAt": "2026-12-22T17:03:28.140Z"
}
```


# Repair Proposal Summary

- **Proposals created (local Ollama):** 0
- **Proposals created (Tirion CLI):** 0
- **Automatic code modification:** Disabled unless an approved proposal is explicitly applied.
