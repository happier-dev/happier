import { describe, expect, it, vi } from 'vitest';

import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../engine.testkit.js';
import { createClaudeAgentSdkTurnOperations } from './session.js';

describe('Claude results after reopening', () => {
    it.each(['background', 'user'] as const)('settles an empty zero-turn result according to its %s origin', async (origin) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const providerSessionId = '20cfb13d-b6d8-4502-a28a-d54a94962b8c';
        const sessionId = 'claude-reopened';
        const turnId = 'new-turn';
        const directory = '/tmp/claude-project';
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory, launchEnv: {}, permissionMode: 'default', happierSessionId: sessionId,
            initialProviderSessionId: providerSessionId, publishTranscriptMessages: true,
        });
        const runtime = createClaudeNativeSessionRuntimeFromOperations(
            operations, { kind: 'resume', sessionId, providerSessionId, cwd: directory },
            { services: { exec: exec.service, logger: ctx.logger }, session: { services: {
                activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
                models: { bind: () => ({ dispose() {} }) },
            } } } as unknown as AgentSessionRuntimeContext,
        );
        const events: AgentSessionRuntimeEvent[] = [];
        const subscription = runtime.watch(event => events.push(event));
        const turnEnds = () => events.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-failed');
        try {
            await expect(runtime.send({ inputIds: ['new-input'], input: { text: 'continue' },
                delivery: { kind: 'newTurn', turnId } })).resolves.toEqual({ status: 'admitted' });
            await exec.emit({ type: 'system', subtype: 'task_notification', task_id: 'old-background-task',
                status: 'stopped', session_id: providerSessionId, uuid: 'old-notification' });
            await exec.emit({ type: 'system', subtype: 'init', session_id: providerSessionId });
            await exec.emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '',
                session_id: providerSessionId, queued_turn_count: 0,
                ...(origin === 'background' ? { origin: { kind: 'task-notification' } } : {}) });

            if (origin === 'background') {
                await exec.emit({ type: 'assistant', uuid: 'the-real-answer', session_id: providerSessionId,
                    message: { role: 'assistant', content: [{ type: 'text', text: 'The new answer.' }] } });
                await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
                    kind: 'transcript-message-committed', role: 'assistant', text: 'The new answer.',
                })));
                expect(turnEnds()).toEqual([]);
                await exec.emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1,
                    result: 'The new answer.', session_id: providerSessionId, queued_turn_count: 0 });
            }
            await vi.waitFor(() => expect(turnEnds()).toEqual([expect.objectContaining({ kind: 'turn-complete', turnId })]));
        } finally { subscription.dispose(); await runtime.dispose(); }
    });
});
