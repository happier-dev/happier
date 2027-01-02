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
])('publishes the Tests fail fact after $name', async ({ first, firstOutput = failure, firstExit = 1, retry, cwd, stdout, failed }) => {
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
        [first, '/app', firstOutput, firstExit],
        [retry, cwd, stdout, 0],
    ] as const) {
        if (!command) continue;
        const toolCallId = `test-${sequence}`;
        observe({ kind: 'tool-call', toolName: 'Bash', toolCallId, input: { command, cwd: workingDirectory } });
        observe({ kind: 'tool-result', toolCallId, output: { stdout: output, exitCode }, isError: exitCode !== 0 });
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
