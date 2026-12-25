import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentExecutionRunConversationRuntimeV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { withCodexEngine } from './codex';
import { startRun } from './host';

it('keeps an autonomous report of a detached Run before taking another message', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-run-report-'));
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    try {
        await withCodexEngine(async engine => {
            type Listener = Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0];
            let observer: Listener | undefined;
            const emit: Listener = event => {
                if (!observer) throw new Error('The host has not opened the provider conversation');
                observer(event);
            };
            const inputReceived = Promise.withResolvers<string>();
            const open = createFixtureConversationOpener(() => ({
                watch(listener) {
                    observer = listener;
                    return { dispose() { observer = undefined; } };
                },
                async send(request) {
                    const { turnId } = request.delivery;
                    emit({ kind: 'input-accepted', delivery: { kind: 'newTurn', turnId }, inputIds: request.inputIds });
                    emit({ kind: 'provider-session-id', providerSessionId: 'native-report-thread' });
                    emit({ kind: 'turn-start', turnId, startedBy: 'host' });
                    inputReceived.resolve(turnId);
                    if (request.inputIds[0] !== 'input-1') {
                        emit({ kind: 'message-delta', turnId, channel: 'assistant', text: 'I can investigate the failure.' });
                        emit({ kind: 'turn-complete', turnId });
                    }
                    return { status: 'admitted' };
                },
                dispose() {},
            }));
            const run = await startRun({ ...engine, runtime: { ...engine.runtime, sessions: { open } } }, 'Tell me when the tests are done');
            try {
                const firstTurn = await inputReceived.promise;
                emit({ kind: 'message-delta', turnId: firstTurn, channel: 'assistant', text: 'I will report back.' });
                emit({ kind: 'turn-complete', turnId: firstTurn });
                expect(await run.outcome()).toMatchObject({ status: 'completed' });

                const turnId = 'background-report';
                emit({ kind: 'turn-start', turnId, startedBy: 'provider' });
                emit({ kind: 'tool-call', turnId, toolCallId: 'read-tests', toolName: 'Read', input: { path: 'test-results.txt' } });
                emit({ kind: 'tool-result', turnId, toolCallId: 'read-tests', output: { failed: 1 } });
                const report = 'The tests finished with one failure.';
                emit({ kind: 'message-delta', turnId, channel: 'assistant', text: report });
                emit({ kind: 'turn-complete', turnId });

                const { runId } = run.readRun()!;
                await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
                    status: 'running', latestToolResult: report,
                }));
                await run.send('Please investigate the failure');
                expect(await run.outcome()).toMatchObject({ status: 'completed' });
                await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state.latestToolResult)
                    .toBe('I can investigate the failure.'));
            } finally {
                await run.dispose();
            }
        });
    } finally {
        vi.unstubAllEnvs();
        reloadConfiguration();
        rmSync(home, { recursive: true, force: true });
    }
});
