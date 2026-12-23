# NightGuard AI Reliability Report

Generated: 2026-12-22T14:59:25.892Z

## Repository Information

- **Repository:** .
- **Path:** .
- **Language:** TypeScript (high)
- **Package manager:** npm
- **Has package.json:** Yes
- **Has lockfile:** Yes
- **Test framework:** None detected
- **Test command:** node --test
- **Test config files:** None

## Tests Discovered and Executed

- **Tests discovered:** 1
- **Test files executed:** 1

| Test file | Framework | Matched glob |
|---|---|---|
| tests/nightguard-demo.test.ts | unknown | **/*.test.ts |

## Execution Summary

- **Total test runs:** 3
- **Passing runs:** 1
- **Failing runs:** 2
- **Timed out runs:** 0
- **Interrupted runs:** 0
- **Potentially flaky tests:** 1
- **Execution duration:** 832.9919 ms
- **Started:** 2026-12-22T14:59:24.981Z
- **Finished:** 2026-12-22T14:59:25.814Z
- **Persistent run id:** 10

## Per-Test Results

| Test file | Classification | Runs | Passing | Failing | Timed out | Interrupted |
|---|---|---|---|---|---|---|
| nightguard-demo.test.ts | potentially_flaky | 3 | 1 | 2 | 0 | 0 |

## Potential Flaky Tests

| Test file | Classification | Runs | Passing | Failing | Timed out | Interrupted |
|---|---|---|---|---|---|---|
| nightguard-demo.test.ts | potentially_flaky | 3 | 1 | 2 | 0 | 0 |

### Flaky test run history

#### tests\nightguard-demo.test.ts

- Command: `node --test "tests\nightguard-demo.test.ts"`
- Runs: 3 (passing: 1, failing: 2, timed out: 0, interrupted: 0)
| Run # | Passed | Timed out | Interrupted | Exit code | Duration |
|---|---|---|---|---|---|
| 1 | No | No | No | 1 | 278.69630000000006 ms |
| 2 | Yes | No | No | 0 | 275.6583999999999 ms |
| 3 | No | No | No | 1 | 277.80150000000003 ms |

## Failure Fingerprints

| Fingerprint | Category | Failures | Test files | First seen |
|---|---|---|---|---|
| `28d02486b8af451a` | AssertionError | 1 | tests\nightguard-demo.test.ts | 2026-12-22T14:59:24.981Z |
| `a46b86104016c167` | AssertionError | 1 | tests\nightguard-demo.test.ts | 2026-12-22T14:59:25.536Z |

### Failure evidence details

#### AssertionError (`28d02486b8af451a`) - 1 failure(s)

- **Representative message:** Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.8481ms) ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (file:<path>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }
- **Representative stack:**
```
Demo invocation: 26 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0
```
- **Test files:** tests\nightguard-demo.test.ts
- **First seen:** 2026-12-22T14:59:24.981Z
- **Last seen:** 2026-12-22T14:59:25.260Z

#### AssertionError (`a46b86104016c167`) - 1 failure(s)

- **Representative message:** Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.9304ms) ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (file:<path>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }
- **Representative stack:**
```
Demo invocation: 28 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0
```
- **Test files:** tests\nightguard-demo.test.ts
- **First seen:** 2026-12-22T14:59:25.536Z
- **Last seen:** 2026-12-22T14:59:25.813Z

## Errors and Limitations

_No errors encountered._

- **Non-destructive execution:** Commands are checked against a safety allowlist; destructive commands are rejected.
- **File-level granularity:** Tests are executed per test file via the framework command; individual test-case parsing is not performed in this version.
- **Flaky detection requires at least 2 runs:** A single execution is never classified as flaky.
- **Storage:** Evidence is persisted to SQLite under `.nightguard/evidence.sqlite` (no secrets stored).


# NightGuard AI - Failure Investigation

**Run ID:** 10

**Analyzed:** 2 failure fingerprints

**Unresolved:** 0

## Root-cause assessments

### A test assertion did not match the observed result.

- **Category:** assertion
- **Confidence:** low
- **Human review required:** Yes
- **Fingerprint:** `28d02486b8af451a`

The test received a value different from its expected result. The implementation, test expectation, or test setup may be incorrect.

**Supporting evidence:**

- Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.8481ms) ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) AssertionError [ERR_ASSERTION]: Intentional intermit
- Demo invocation: 26 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0

**Recommended actions:**

- Compare expected and actual values.
- Inspect the function called by the failing test.
- Check whether shared test data is being mutated.

---

### A test assertion did not match the observed result.

- **Category:** assertion
- **Confidence:** low
- **Human review required:** Yes
- **Fingerprint:** `a46b86104016c167`

The test received a value different from its expected result. The implementation, test expectation, or test setup may be incorrect.

**Supporting evidence:**

- Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.9304ms) ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) AssertionError [ERR_ASSERTION]: Intentional intermit
- Demo invocation: 28 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0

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
      "fingerprint": "28d02486b8af451a",
      "category": "AssertionError",
      "status": "investigated",
      "summary": "Inspected 1 source file(s) associated with 1 matching failure(s).",
      "failureCount": 1,
      "affectedTests": [
        "tests\\nightguard-demo.test.ts"
      ],
      "evidence": {
        "messages": [
          "Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.8481ms) ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (file:<path>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
        ],
        "stackTraces": [
          "Demo invocation: 26 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0"
        ],
        "exitCodes": [
          1
        ],
        "durationsMs": [
          278.69630000000006
        ]
      },
      "sourceContext": [
        {
          "file": "tests\\nightguard-demo.test.ts",
          "language": "ts",
          "lineStart": 1,
          "lineEnd": 32,
          "content": "1: \n2: import test from \"node:test\";\n3: import assert from \"node:assert/strict\";\n4: import { existsSync, readFileSync, writeFileSync } from \"node:fs\";\n5: import { join, dirname } from \"node:path\";\n6: import { fileURLToPath } from \"node:url\";\n7: \n8: const directory = dirname(fileURLToPath(import.meta.url));\n9: const counterFile = join(directory, \".nightguard-demo-counter\");\n10: \n11: test(\"NightGuard demo: stable test passes\", () => {\n12:   assert.equal(2 + 2, 4);\n13: });\n14: \n15: test(\"NightGuard demo: intentionally intermittent test\", () => {\n16:   const previousCount = existsSync(counterFile)\n17:     ? Number(readFileSync(counterFile, \"utf8\"))\n18:     : 0;\n19: \n20:   const currentCount = previousCount + 1;\n21: \n22:   writeFileSync(counterFile, String(currentCount), \"utf8\");\n23: \n24:   console.log(\"Demo invocation: \" + currentCount);\n25: \n26:   assert.equal(\n27:     currentCount % 2,\n28:     1,\n29:     \"Intentional intermittent failure for NightGuard detection.\"\n30:   );\n31: });\n32: ",
          "relevance": [
            "Associated with failing test"
          ]
        }
      ],
      "hypotheses": [
        {
          "title": "An expected value did not match the observed result",
          "explanation": "The failure appears assertion-related. The underlying cause may be incorrect application behavior, stale test expectations, or nondeterministic test data.",
          "confidence": "low",
          "supportingEvidence": [
            "Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.8481ms) ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.7474ms) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (file:<path>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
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
      "investigatedAt": "2026-12-22T14:59:25.889Z"
    },
    {
      "fingerprint": "a46b86104016c167",
      "category": "AssertionError",
      "status": "investigated",
      "summary": "Inspected 1 source file(s) associated with 1 matching failure(s).",
      "failureCount": 1,
      "affectedTests": [
        "tests\\nightguard-demo.test.ts"
      ],
      "evidence": {
        "messages": [
          "Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.9304ms) ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (file:<path>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
        ],
        "stackTraces": [
          "Demo invocation: 28 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0"
        ],
        "exitCodes": [
          1
        ],
        "durationsMs": [
          277.80150000000003
        ]
      },
      "sourceContext": [
        {
          "file": "tests\\nightguard-demo.test.ts",
          "language": "ts",
          "lineStart": 1,
          "lineEnd": 32,
          "content": "1: \n2: import test from \"node:test\";\n3: import assert from \"node:assert/strict\";\n4: import { existsSync, readFileSync, writeFileSync } from \"node:fs\";\n5: import { join, dirname } from \"node:path\";\n6: import { fileURLToPath } from \"node:url\";\n7: \n8: const directory = dirname(fileURLToPath(import.meta.url));\n9: const counterFile = join(directory, \".nightguard-demo-counter\");\n10: \n11: test(\"NightGuard demo: stable test passes\", () => {\n12:   assert.equal(2 + 2, 4);\n13: });\n14: \n15: test(\"NightGuard demo: intentionally intermittent test\", () => {\n16:   const previousCount = existsSync(counterFile)\n17:     ? Number(readFileSync(counterFile, \"utf8\"))\n18:     : 0;\n19: \n20:   const currentCount = previousCount + 1;\n21: \n22:   writeFileSync(counterFile, String(currentCount), \"utf8\");\n23: \n24:   console.log(\"Demo invocation: \" + currentCount);\n25: \n26:   assert.equal(\n27:     currentCount % 2,\n28:     1,\n29:     \"Intentional intermittent failure for NightGuard detection.\"\n30:   );\n31: });\n32: ",
          "relevance": [
            "Associated with failing test"
          ]
        }
      ],
      "hypotheses": [
        {
          "title": "An expected value did not match the observed result",
          "explanation": "The failure appears assertion-related. The underlying cause may be incorrect application behavior, stale test expectations, or nondeterministic test data.",
          "confidence": "low",
          "supportingEvidence": [
            "Demo invocation: <number> ✔ NightGuard demo: stable test passes (<number>.9304ms) ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <number>.<number> ✖ failing tests: test at tests\\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<number>.8325ms) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (file:<path>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }"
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
      "investigatedAt": "2026-12-22T14:59:25.891Z"
    }
  ],
  "createdAt": "2026-12-22T14:59:25.891Z"
}
```


# Repair Proposal Summary

- **New proposals created:** 0
- **Automatic code modification:** Disabled unless an approved proposal is explicitly applied.
