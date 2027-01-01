import { expect, it } from 'vitest';

import { matchesAutomationSessionLifecycleFilter } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { SessionTurnMutationV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { createSessionTurnLifecycle } from './sessionTurnLifecycle';

const testChain = 'vitest run a.test.ts && vitest run b.test.ts && pnpm typecheck';
const alternateTestChain = 'vitest run a.test.ts && vitest run b.test.ts && pnpm build && pnpm lint && git commit -m probe';
const failure = 'Tests  1 failed (1)';
const success = 'Tests  1 passed (1)';

it.each([
    { name: 'the identical chain passes', first: testChain, retry: testChain, cwd: '/app', stdout: success + '\n' + success, failed: false },
    { name: 'the identical build, lint and commit chain passes', first: alternateTestChain, retry: alternateTestChain, cwd: '/app', stdout: success + '\n' + success, failed: false },
    { name: 'only the short-circuited test passes', first: testChain, retry: 'vitest run b.test.ts', cwd: '/app', stdout: success, failed: true },
    { name: 'the identical chain passes in another directory', first: testChain, retry: testChain, cwd: '/tools', stdout: success + '\n' + success, failed: true },
])('publishes the Tests fail fact after $name', async ({ first, retry, cwd, stdout, failed }) => {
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
        [first, '/app', failure, 1],
        [retry, cwd, stdout, 0],
    ] as const) {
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
