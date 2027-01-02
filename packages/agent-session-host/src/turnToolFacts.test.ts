import { expect, it } from 'vitest';

import { matchesAutomationSessionLifecycleFilter } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { createSessionTurnLifecycle } from './sessionTurnLifecycle';

const testChain = 'vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck';
const alternateTestChain = 'vitest run a.test.ts && vitest run b.test.ts && pnpm build && pnpm lint && git commit -m probe';
const testPair = 'vitest run a.test.ts && vitest run b.test.ts';
const testPairWithMessage = testPair + '; echo finished';
const testPairWithTail = testPair + ' 2>&1 | tail -n 25';
const silentA = 'vitest run a.test.ts > a.log';
const silentSequential = 'set -e; ' + silentA + '; vitest run b.test.ts';
const silentConditional = silentA + ' && vitest run b.test.ts';
const failure = 'Tests  1 failed (1)';
const success = 'Tests  1 passed (1)';

const a = 'node --test --test-reporter=tap a.test.cjs';
const b = 'node --test --test-reporter=tap b.test.cjs';
const c = 'node --test --test-reporter=tap c.test.cjs';
const tail = ' 2>&1 | tail -n 25';
const conditionalTail = `${a} && ${b}${tail}`;
const tripleTail = `${a} && ${b} && ${c}${tail}`;
const sequentialTail = `${a}; ${b}${tail}`;
const duplicateReporterTail = `${a} > a.log; ${b} --test-reporter=tap${tail}`;
const tapFail = '# pass 0\n# fail 1';
const tapPass = '# pass 1\n# fail 0';
const tap = (...reports: string[]) => reports.join('\n');

it.each([
    { name: 'plain conditional chain clears the first runner after its standalone retry', first: testPair,
        retry: 'vitest run a.test.ts', cwd: '/app', stdout: success, failed: false },
    { name: 'plain conditional chain keeps the first failure when the skipped sibling passes', first: testPair,
        retry: 'vitest run b.test.ts', cwd: '/app', stdout: success, failed: true },
    { name: 'plain conditional chain clears the second runner after its standalone retry', first: testPair + ' && vitest run c.test.ts',
        firstOutput: success + '\n' + failure, retry: 'vitest run b.test.ts', cwd: '/app', stdout: success, failed: false },
    { name: 'a silent sibling keeps its failure until the whole errexit list passes', first: silentSequential,
        retry: silentSequential, cwd: '/app', stdout: success, failed: false },
    { name: 'a silent sibling cannot take the visible failure on a conditional list', first: silentConditional,
        retry: silentA, cwd: '/app', stdout: '', failed: true },
    { name: 'a silent sibling in a plain semicolon list is still uncertain on exit 0',
        first: silentSequential.replace('set -e; ', ''), retry: silentSequential.replace('set -e; ', ''),
        cwd: '/app', stdout: success, failed: true },
    { name: 'the identical chain passes', first: testChain, retry: testChain, cwd: '/app', stdout: success + '\n' + success, failed: false },
    { name: 'the identical build, lint and commit chain passes', first: alternateTestChain, retry: alternateTestChain, cwd: '/app', stdout: success + '\n' + success, failed: false },
    { name: 'only the short-circuited test passes', first: testChain, retry: 'vitest run b.test.ts', cwd: '/app', stdout: success, failed: true },
    { name: 'the identical chain passes in another directory', first: testChain, retry: testChain, cwd: '/tools', stdout: success + '\n' + success, failed: true },
    { name: 'a test fails after enabling errexit', first: 'set -e; vitest run a.test.ts', failed: true },
    { name: 'a piped test fails after enabling pipefail', first: 'set -o pipefail; vitest run a.test.ts 2>&1 | tail -n 25', failed: true },
    { name: 'a mixed chain retries after the second test failed', first: testPairWithMessage, firstOutput: success + '\n' + failure,
        firstExit: 0, retry: testPairWithMessage, cwd: '/app', stdout: success + '\n' + success, failed: false },
    { name: 'the last test passes on its own after failure through tail', first: testPairWithTail,
        firstOutput: success + '\n' + failure, firstExit: 0, retry: 'vitest run b.test.ts', cwd: '/app',
        stdout: success, failed: false },
    { name: 'the last test passes on its own after failure through tail with pipefail', first: 'set -o pipefail; ' + testPairWithTail,
        firstOutput: success + '\n' + failure, retry: 'vitest run b.test.ts', cwd: '/app', stdout: success, failed: false },
    { name: 'tail output lacks the first same-format summary', first: testPairWithTail,
        firstOutput: failure, firstExit: 0, retry: 'vitest run b.test.ts', cwd: '/app', stdout: success, failed: true },
    { name: 'tail output lacks the final same-format summary', first: 'vitest run b.test.ts',
        retry: testPairWithTail, cwd: '/app', stdout: success, failed: true },
    { name: 'the same retry works without a final message', first: testPair, firstOutput: success + '\n' + failure,
        retry: testPair, cwd: '/app', stdout: success + '\n' + success, failed: false },
    { name: 'a retry clears an earlier failure with combined options', first: 'vitest run a.test.ts 2>&1 | tail -n 25',
        retry: 'set -euo pipefail\nvitest run a.test.ts 2>&1 | tail -n 25', cwd: '/app', stdout: success, failed: false },
    { name: 'an option prelude ends with &&', first: 'set -ux && vitest run a.test.ts', failed: true },
    { name: 'an errexit failure stops before a different runner', first: 'set -e; vitest run a.test.ts; pytest b.py',
        retry: 'vitest run a.test.ts', cwd: '/app', stdout: success, failed: false },
    { name: 'a partial report under errexit does not identify a same-format runner',
        first: 'set -e; vitest run a.test.ts; vitest run b.test.ts', retry: 'vitest run b.test.ts',
        cwd: '/app', stdout: success, failed: true },
    { name: 'a non-test can fail before the test under errexit', first: 'set -e; pnpm build; vitest run a.test.ts',
        firstOutput: '', failed: false },
    { name: 'set receives positional arguments', first: 'set -e -- example; vitest run a.test.ts', failed: false },
    { name: 'set appears after a command', first: 'echo ready; set -e; vitest run a.test.ts', failed: false },
    { name: 'an early failure before tail clears after its standalone retry', first: conditionalTail,
        firstOutput: tapFail, retry: a, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'the second runner short-circuits the final pipeline and then passes alone', first: tripleTail,
        firstOutput: tap(tapPass, tapFail), retry: b, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'a final pipeline after a semicolon fails and then its runner passes alone', first: sequentialTail,
        firstOutput: tap(tapPass, tapFail), firstExit: 0, retry: b, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'the runner before a semicolon fails and then passes alone', first: sequentialTail,
        firstOutput: tap(tapFail, tapPass), firstExit: 0, retry: a, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'the identical semicolon list with a pipeline passes on retry', first: sequentialTail,
        firstOutput: tap(tapPass, tapFail), firstExit: 0, retry: sequentialTail, cwd: '/app',
        stdout: tap(tapPass, tapPass), failed: false },
    { name: 'the last runner of a pipefail semicolon list passes alone', first: `set -o pipefail; ${sequentialTail}`,
        firstOutput: tap(tapPass, tapFail), retry: b, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'the pipeline after a conditional group fails and then passes alone', first: `${a} && ${b}; ${c}${tail}`,
        firstOutput: tap(tapPass, tapPass, tapFail), firstExit: 0, retry: c, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'a standalone failure with shell errexit enabled stays failed', first: `set -e; ${a}`,
        firstOutput: tapFail, failed: true },
    { name: 'the last runner in a conditional pair with tail passes alone', first: conditionalTail,
        firstOutput: tap(tapPass, tapFail), firstExit: 0, retry: b, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'the last runner in a conditional triple with tail passes alone', first: tripleTail,
        firstOutput: tap(tapPass, tapPass, tapFail), firstExit: 0, retry: c, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'a short-circuit failure before tail stays failed without a retry', first: conditionalTail,
        firstOutput: tapFail, failed: true },
    { name: 'a skipped runner passing cannot repair the runner that short-circuited it', first: tripleTail,
        firstOutput: tap(tapPass, tapFail), retry: c, cwd: '/app', stdout: tapPass, failed: true },
    { name: 'a failure in the final pipeline of a semicolon list stays failed without a retry', first: sequentialTail,
        firstOutput: tap(tapPass, tapFail), firstExit: 0, failed: true },
    { name: 'a printed historical report before the current runner is skipped is ignored',
        first: `cat older.log && false && ${a}`, firstOutput: tapFail, failed: false },
    { name: 'an empty turn has no test failure', first: '', failed: false },
    { name: 'the identical conditional pipeline passes after an early failure', first: conditionalTail,
        firstOutput: tapFail, retry: conditionalTail, cwd: '/app', stdout: tap(tapPass, tapPass), failed: false },
    { name: 'an errexit list ends before the pipeline and the failed prefix is repaired', first: `set -e; ${sequentialTail}`,
        firstOutput: tapFail, retry: a, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'an abbreviated tail cannot prove its missing runner passed', first: b, firstOutput: tapFail,
        retry: `${a}; ${b} 2>&1 | tail -n 1`, cwd: '/app', stdout: tap(tapPass, '# duration_ms 20'), failed: true },
    { name: 'a redirected first runner can hide a report even with a nonzero exit', first: `set -o pipefail; ${a} > a.log && ${b}${tail}`,
        firstOutput: tapFail, retry: `${a} > a.log`, cwd: '/app', stdout: '', failed: true },
    { name: 'an errexit short circuit within a list can still reach a later group', first: `set -e -o pipefail; ${a} && ${b}; ${c}${tail}`,
        firstOutput: tap(tapFail, tapFail), retry: b, cwd: '/app', stdout: tapPass, failed: true },
    { name: 'multiple same-format reports cannot fill a position with redirected stdout',
        first: duplicateReporterTail, firstOutput: tap(tapFail, tapFail), firstExit: 0,
        retry: duplicateReporterTail, cwd: '/app', stdout: tap(tapPass, tapPass), failed: true },
    { name: 'the first of two fails where the Agent reports only text and a failure, and then passes alone',
        first: `${a} && ${b}`, firstOutput: tapFail, firstExit: 'text only', retry: a, cwd: '/app', stdout: tapPass, failed: false },
    { name: 'the first of two fails where the Agent reports only text, and the second passes alone',
        first: `${a} && ${b}`, firstOutput: tapFail, firstExit: 'text only', retry: b, cwd: '/app', stdout: tapPass, failed: true },
    { name: 'a runner that ended without a report before a conditional group, and only that group passes again',
        first: `${a}; ${b} && ${c}`, firstOutput: tap(tapPass, tapFail), retry: `${b} && ${c}`, cwd: '/app',
        stdout: tap(tapPass, tapPass), failed: true },
    { name: 'a known failure whose next attempt ended without a report, and only the later group passes again', before: a,
        first: `${a}; ${b} && ${c}`, firstOutput: tap(tapPass, tapFail), retry: `${b} && ${c}`, cwd: '/app',
        stdout: tap(tapPass, tapPass), failed: true },
    { name: 'an errexit list goes on after a runner that ended without a report, and a skipped runner passes alone',
        first: `set -e; ${a} && ${b}; ${c}; node --test --test-reporter=tap d.test.cjs`, firstOutput: tap(tapPass, tapFail),
        retry: b, cwd: '/app', stdout: tapPass, failed: true },
    { name: 'a run with only skipped tests passes before another run fails, and only the skipped one passes again',
        first: 'pytest a_test.py && pytest b_test.py', firstOutput: tap('1 skipped in 0.02s', '1 failed in 0.02s'),
        retry: 'pytest a_test.py', cwd: '/app', stdout: '1 skipped in 0.02s', failed: true },
    { name: 'a run with only expected failures passes before another run fails, and only the first one passes again',
        first: 'pytest a_test.py && pytest b_test.py', firstOutput: tap('==== 2 xfailed, 1 warning in 0.02s ====', '1 failed in 0.02s'),
        retry: 'pytest a_test.py', cwd: '/app', stdout: '1 passed in 0.02s', failed: true },
    { name: 'a run with only skipped tests passes before another run fails, and the whole command passes again',
        first: 'pytest a_test.py && pytest b_test.py', firstOutput: tap('1 skipped in 0.02s', '1 failed in 0.02s'),
        retry: 'pytest a_test.py && pytest b_test.py', cwd: '/app', stdout: tap('1 skipped in 0.02s', '1 passed in 0.02s'), failed: false },
    { name: 'the first of two runs fails before the second starts, and then passes alone',
        first: 'pytest a_test.py && pytest b_test.py', firstOutput: '1 failed in 0.02s',
        retry: 'pytest a_test.py', cwd: '/app', stdout: '1 passed in 0.02s', failed: false },
    { name: 'a run with only skipped tests is followed by another runner that words its failure differently',
        first: 'pytest a_test.py && npm test', firstOutput: tap('1 skipped in 0.02s', '2 failing'), failed: true },
])('publishes the Tests fail fact after $name', async ({ before, first, firstOutput = failure, firstExit = 1, retry, cwd, stdout, failed }) => {
    const sessionId = 'tests-session';
    const turnId = 'test-turn';
    const mutations: SessionTurnMutationV1[] = [];
    const lifecycle = createSessionTurnLifecycle({
        session: { sessionId, enqueueSessionTurnMutation: mutation => { mutations.push(mutation); } },
    });
    let sequence = 0;
    const observe = (event: Readonly<Record<string, unknown>>) => lifecycle.observeRuntimeEvent(
        AgentSessionRuntimeEventV1Schema.parse({ sessionId, turnId, sequence: ++sequence, emittedAtMs: sequence, ...event }),
    );
    observe({ kind: 'turn-start', startedBy: 'host' });
    for (const [command, workingDirectory, output, exitCode] of [
        [before, '/app', tapFail, 1],
        [first, '/app', firstOutput, firstExit],
        [retry, cwd, stdout, 0],
    ] as const) {
        if (!command) continue;
        const toolCallId = `test-${sequence}`;
        observe({ kind: 'tool-call', toolName: 'Bash', toolCallId, input: { command, cwd: workingDirectory } });
        observe({ kind: 'tool-result', toolCallId, output: exitCode === 'text only' ? output : { stdout: output, exitCode }, isError: exitCode !== 0 });
    }
    observe({ kind: 'turn-complete' });
    await lifecycle.drainAcceptedLifecycle();
    lifecycle.dispose();

    const terminal = mutations.find(mutation => mutation.action === 'complete');
    expect(terminal).toBeDefined();
    expect.soft(terminal?.automationLifecycleFacts?.testsFailed).toBe(failed ? true : undefined);
    expect(matchesAutomationSessionLifecycleFilter(
        { v: 1, all: [{ field: '/testsFailed', op: 'eq', value: true }] },
        terminal?.automationLifecycleFacts,
    )).toBe(failed);
});
