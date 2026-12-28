import { afterEach, describe, expect, it, vi } from 'vitest';
import { router } from 'expo-router';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { AgentStateSchema } from '@happier-dev/session-core/state/agentState';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { deriveSubAgentSidechainSubagents } from '@/sync/domains/session/subagents/subAgentSidechains/deriveSubAgentSidechainSubagents';

import { useSessionWorkOpeners } from './useSessionWorkOpeners';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

describe('phone Work approval navigation', () => {
    afterEach(standardCleanup);

    it.each(['unbound', 'bound'] as const)('opens each repeated launch’s own full page with %s approval routing', async (binding) => {
        const input = { description: 'Inspect the project', prompt: 'List the key files', subagent_type: 'general' };
        const normalize = (seq: number, data: Record<string, unknown>, turnId: string) => {
            const row = normalizeRawMessage(`row-${seq}`, null, seq * 100, {
                role: 'agent',
                content: { type: 'acp', agentId: 'opencode', data },
                meta: { source: 'runtime', runtimeTurnId: turnId },
            }, { seq });
            if (!row) throw new Error(`Unreadable transcript row ${seq}`);
            return row;
        };
        const transcript = [
            normalize(1, { type: 'tool-call', callId: 'first', name: 'SubAgent', input }, 'turn-1'),
            normalize(2, { type: 'tool-result', callId: 'first', output: 'Done' }, 'turn-1'),
            normalize(3, { type: 'tool-call', callId: 'second', name: 'SubAgent', input }, 'turn-2'),
        ];
        const unbound = { tool: 'task', arguments: { metadata: input }, createdAt: 500 };
        const state = AgentStateSchema.parse({ requests: {
            'approval-later': unbound,
            ...(binding === 'bound' ? {
                'approval-second': { tool: 'task', arguments: input, createdAt: 400, turnId: 'turn-2', toolCallId: 'second' },
            } : {}),
        } });
        const { messages } = reducer(createReducer(), transcript, state);
        const subagents = deriveSubAgentSidechainSubagents({ messages });
        const first = subagents.find((row) => row.id === 'subagent_sidechain:first');
        const second = subagents.find((row) => row.id === 'subagent_sidechain:second');
        if (!first || !second) throw new Error('Both launches must be present in Work');
        expect(first.status).toBe('succeeded');
        expect(second.status).toBe('running');
        const push = vi.mocked(router.push);
        push.mockClear();
        const hook = await renderHook(() => useSessionWorkOpeners({
            sessionId: 'lead', serverId: 'lead-home', scopeId: 'session:lead', subagents,
        }));

        hook.getCurrent().openSubagentPreview(second);
        const approvalRoute = binding === 'bound' ? 'second' : 'approval-later';
        expect.soft(push).toHaveBeenLastCalledWith(`/session/lead/message/tool%3A${approvalRoute}?serverId=lead-home`);

        hook.getCurrent().openSubagentPreview(first);
        expect(push).toHaveBeenLastCalledWith('/session/lead/message/tool%3Afirst?serverId=lead-home');
    });
});
