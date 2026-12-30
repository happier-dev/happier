import { expect, it } from 'vitest';
import type { AgentRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { createVoiceSessionContextLease } from './testkit/nativeSessionContext';

it("hands a Run's own running command output to its transcript, and keeps a child's in the child's own", async () => {
    let publish: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let turnId: string | undefined;
    let sequence = 0;
    const event = (value: Record<string, unknown>) => AgentSessionRuntimeEventSchema.parse({
        sequence: ++sequence, sessionId: 'session-parent', emittedAtMs: sequence, ...value });
    const runtime: AgentRuntime = { sessions: { async open() { return {
        send: async request => {
            turnId = request.delivery.turnId;
            publish?.(event({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery }));
            publish?.(event({ kind: 'turn-start', turnId, startedBy: 'host' }));
            return { status: 'admitted' as const };
        },
        cancel: async () => ({ status: 'notRunning' as const }),
        watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
        dispose: async () => {},
    }; } } };
    const host = createNativeAgentSessionInteractionHostRuntime({
        runtime,
        lease: { pluginId: 'acme.live', pluginVersion: '1.0.0', agentId: 'acme.live/default',
            localAgentId: 'default', occurrenceId: 'live-output-run', isCurrent: () => true },
        options: { cwd: '/repo', runId: 'live-run', scope: 'session_owned', backendId: 'acme.live/default', permissionMode: 'read_only',
            start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' } },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
    });
    const messages: AgentMessage[] = [];
    host.subscribeMessages(message => { messages.push(message); });
    try {
        await host.provisionRuntime({ initialPrompt: 'Build' });
        const progress = { toolName: 'Bash', rawInput: { command: 'build' }, content: [{ type: 'text', text: 'step 1' }] };
        publish?.(event({ kind: 'tool-progress', turnId, toolCallId: 'build', progress }));
        publish?.(event({ kind: 'tool-progress', turnId, toolCallId: 'child-build', sidechainId: 'child', progress }));
        expect(messages.filter(message => message.type === 'tool-progress')).toEqual([
            { type: 'tool-progress', callId: 'build', progress },
            { type: 'tool-progress', callId: 'child-build', progress, sidechainId: 'child' },
        ]);
    } finally {
        await host.dispose();
    }
});
