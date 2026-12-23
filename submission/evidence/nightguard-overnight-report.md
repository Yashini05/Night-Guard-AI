# NightGuard AI Reliability Report

Generated: 2026-12-23T00:37:10.149Z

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

- **Tests discovered:** 18
- **Test files executed:** 18

| Test file | Framework | Matched glob |
|---|---|---|
| tests/e2e/nightguard-e2e.test.ts | node:test | **/*.test.ts |
| tests/e2e/session-recovery-e2e.test.ts | node:test | **/*.test.ts |
| tests/nightguard-demo.test.ts | node:test | **/*.test.ts |
| tests/repair-fixture.test.ts | node:test | **/*.test.ts |
| tests/unit/ai-repair.test.ts | node:test | **/*.test.ts |
| tests/unit/dashboard-api.test.ts | node:test | **/*.test.ts |
| tests/unit/executor-flaky-fingerprint.test.ts | node:test | **/*.test.ts |
| tests/unit/investigator-reasoning-report.test.ts | node:test | **/*.test.ts |
| tests/unit/model-advisor.test.ts | node:test | **/*.test.ts |
| tests/unit/overnight-recovery.test.ts | node:test | **/*.test.ts |
| tests/unit/overnight-runner.test.ts | node:test | **/*.test.ts |
| tests/unit/repair-lifecycle.test.ts | node:test | **/*.test.ts |
| tests/unit/repair-verification-consistency.test.ts | node:test | **/*.test.ts |
| tests/unit/scanner-discovery.test.ts | node:test | **/*.test.ts |
| tests/unit/security-redaction.test.ts | node:test | **/*.test.ts |
| tests/unit/session-recovery.test.ts | node:test | **/*.test.ts |
| tests/unit/sonarqube.test.ts | node:test | **/*.test.ts |
| tests/unit/tools-safety.test.ts | node:test | **/*.test.ts |

## Execution Summary

- **Total test runs:** 36
- **Passing runs:** 33
- **Failing runs:** 3
- **Timed out runs:** 0
- **Interrupted runs:** 0
- **Potentially flaky tests:** 1
- **Execution duration:** 43.11 s
- **Started:** 2026-12-23T00:36:18.981Z
- **Finished:** 2026-12-23T00:37:02.087Z
- **Persistent run id:** 41
- **Workflow session id:** 27

## Per-Test Results

| Test file | Classification | Runs | Passing | Failing | Timed out | Interrupted |
|---|---|---|---|---|---|---|
| nightguard-e2e.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| session-recovery-e2e.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| nightguard-demo.test.ts | potentially_flaky | 2 | 1 | 1 | 0 | 0 |
| repair-fixture.test.ts | consistently_failing | 2 | 0 | 2 | 0 | 0 |
| ai-repair.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| dashboard-api.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| executor-flaky-fingerprint.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| investigator-reasoning-report.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| model-advisor.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| overnight-recovery.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| overnight-runner.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| repair-lifecycle.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| repair-verification-consistency.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| scanner-discovery.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
| security-redaction.test.ts | consistently_passing | 2 | 2 | 0 | 0 | 0 |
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
| 1 | Yes | No | No | 0 | 342.6 ms |
| 2 | No | No | No | 1 | 347.5 ms |

## Failure Fingerprints

| Fingerprint | Category | Failures | Test files | First seen |
|---|---|---|---|---|
| `7a434b37ea94ff1b` | AssertionError | 2 | D:\NightGuard AI\tests\repair-fixture.test.ts | 2026-12-23T00:36:30.189Z |
| `096766af9e0d707b` | AssertionError | 1 | D:\NightGuard AI\tests\nightguard-demo.test.ts | 2026-12-23T00:36:29.841Z |

### Failure evidence details

#### AssertionError (`7a434b37ea94ff1b`) - 2 failure(s)

- **Representative message:** ✖ calculateDiscount returns the final discounted price (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\repair-fixture.test.ts:<number>:<number> ✖ calculateDiscount returns the final discounted price (<duration>) AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: <number> !== <number> at TestContext.<anonymous> (<path> AI\tests\repair-fixture.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.start (node:internal<path>) at startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: true, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }
- **Representative stack:**
```
✖ calculateDiscount returns the final discounted price | ℹ tests 1 | ℹ suites 0 | ℹ pass 0 | ℹ fail 1 | ℹ cancelled 0 | ℹ skipped 0 | ℹ todo 0
```
- **Test files:** D:\NightGuard AI\tests\repair-fixture.test.ts
- **First seen:** 2026-12-23T00:36:30.189Z
- **Last seen:** 2026-12-23T00:36:30.886Z

#### AssertionError (`096766af9e0d707b`) - 1 failure(s)

- **Representative message:** Demo invocation: <number> ✔ NightGuard demo: stable test passes (<duration>) ✖ NightGuard demo: intentionally intermittent test (<duration>) ℹ tests <number> ℹ suites <number> ℹ pass <number> ℹ fail <number> ℹ cancelled <number> ℹ skipped <number> ℹ todo <number> ℹ duration_ms <duration> ✖ failing tests: test at tests\nightguard-demo.test.ts:<number>:<number> ✖ NightGuard demo: intentionally intermittent test (<duration>) AssertionError [ERR_ASSERTION]: Intentional intermittent failure for NightGuard detection. <number> !== <number> at TestContext.<anonymous> (<path> AI\tests\nightguard-demo.test.ts:<number>:<number>) at Test.runInAsyncScope (node:async_hooks:<number>:<number>) at Test.run (node:internal<path>) at Test.processPendingSubtests (node:internal<path>) at Test.postRun (node:internal<path>) at Test.run (node:internal<path>) at async startSubtestAfterBootstrap (node:internal<path>) { generatedMessage: false, code: 'ERR_ASSERTION', actual: <number>, expected: <number>, operator: 'strictEqual', diff: 'simple' }
- **Representative stack:**
```
Demo invocation: 100 | ✔ NightGuard demo: stable test passes | ✖ NightGuard demo: intentionally intermittent test | ℹ tests 2 | ℹ suites 0 | ℹ pass 1 | ℹ fail 1 | ℹ cancelled 0
```
- **Test files:** D:\NightGuard AI\tests\nightguard-demo.test.ts
- **First seen:** 2026-12-23T00:36:29.841Z
- **Last seen:** 2026-12-23T00:36:30.189Z

## Errors and Limitations

_No errors encountered._

- **Non-destructive execution:** Commands are checked against a safety allowlist; destructive commands are rejected.
- **File-level granularity:** Tests are executed per test file via the framework command; individual test-case parsing is not performed in this version.
- **Flaky detection requires at least 2 runs:** A single execution is never classified as flaky.
- **Storage:** Evidence is persisted to SQLite under `.nightguard/evidence.sqlite` (no secrets stored).
