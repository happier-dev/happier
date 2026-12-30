import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { useVoiceTargetStore } from '@/voice/runtime/voiceTargetStore';

import { createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storage';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/session/target-session' }).module;
});

const initialStorageState = getStorage().getState();

const TARGET_SESSION_ID = 'target-session';

function seedSession(thinking: boolean, serverId?: string): void {
    getStorage().setState((state) => ({
        ...state,
        isDataReady: true,
        settings: {
            ...state.settings,
            voice: voiceSettingsParse({
                providerId: 'local_conversation',
                ui: {
                    activityFeedEnabled: false,
                    scopeDefault: 'session',
                    surfaceLocation: 'session',
                },
            }),
        },
        sessions: {
            ...state.sessions,
            [TARGET_SESSION_ID]: createSessionFixture({
                id: TARGET_SESSION_ID,
                serverId,
                thinking,
                thinkingAt: thinking ? 10 : 0,
                presence: 'online',
                active: true,
                metadata: { path: '/workspace', host: 'test', summaryText: 'Dashboard auth' },
            }),
        },
    }));
}

async function renderModel() {
    const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');
    return renderHook(() => useVoiceSurfaceModel({
        variant: 'session',
        sessionId: TARGET_SESSION_ID,
    }));
}

describe('useVoiceSurfaceModel delegated work', () => {
    beforeEach(async () => {
        getStorage().setState(initialStorageState, true);
        const { setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
        setVoiceSessionSnapshot({
            adapterId: 'local_conversation',
            sessionId: TARGET_SESSION_ID,
            status: 'connected',
            mode: 'listening',
            canStop: true,
        });
    });

    afterEach(() => {
        standardCleanup();
        getStorage().setState(initialStorageState, true);
    });

    it('projects agent-authored status text and session thinking as a separate delegated-work channel', async () => {
        seedSession(true);
        const { voiceOutputStatusStore } = await import('@/voice/runtime/outputStatus/voiceOutputStatusStore');
        voiceOutputStatusStore.show({
            sessionId: TARGET_SESSION_ID,
            turnId: 'turn-1',
            statusId: 'status-1',
            text: 'Codex is editing AgentInput.tsx',
        });

        const hook = await renderModel();
        const model = hook.getCurrent();

        expect(model).not.toBeNull();
        expect(model?.delegatedWork).toEqual({
            sessionId: TARGET_SESSION_ID,
            serverId: null,
            statusText: 'Codex is editing AgentInput.tsx',
            thinking: true,
        });

        await hook.unmount();
    });

    it('keeps the subtitle on the target/error channel instead of flattening agent status text into it', async () => {
        seedSession(false);
        const { voiceOutputStatusStore } = await import('@/voice/runtime/outputStatus/voiceOutputStatusStore');
        voiceOutputStatusStore.show({
            sessionId: TARGET_SESSION_ID,
            turnId: 'turn-2',
            statusId: 'status-2',
            text: 'Codex is editing AgentInput.tsx',
        });

        const hook = await renderModel();
        const model = hook.getCurrent();

        expect(model?.subtitle ?? '').not.toContain('Codex is editing AgentInput.tsx');
        expect(model?.delegatedWork?.statusText).toBe('Codex is editing AgentInput.tsx');

        await hook.unmount();
    });

    it('keeps Global unnamed on both surfaces when the next call targets a focused Session', async () => {
        const address = { serverId: 'target-home', sessionId: TARGET_SESSION_ID };
        const target = useVoiceTargetStore.getState();
        seedSession(false, address.serverId);
        const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');
        const { beginVoiceSessionRuntimePreparation } = await import('@/voice/session/voiceSessionStore');
        const snapshot = { adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            status: 'connecting', mode: 'idle', canStop: true } as const;
        const preparation = beginVoiceSessionRuntimePreparation(snapshot, {
            accountScope: { serverId: address.serverId, accountId: 'target-account' },
            conversationScope: { kind: 'voice_home' }, targetSessionAddress: null,
        });
        preparation.adopt({ ...snapshot, status: 'connected', mode: 'listening' });
        const hook = await renderHook(() => ({
            composer: useVoiceSurfaceModel({ variant: 'session', sessionAddress: address }),
            sidebar: useVoiceSurfaceModel({ variant: 'sidebar' }),
        }));
        try {
            await act(async () => { target.setLastFocusedSessionAddress(address); });
            for (const model of [hook.getCurrent().composer, hook.getCurrent().sidebar]) {
                expect(model?.attemptControl.live).toBe(true);
                expect(model?.targetLabel).toBeNull();
                expect(model?.subtitle ?? '').not.toContain('Dashboard auth');
            }
        } finally {
            await hook.unmount();
            target.setLastFocusedSessionAddress(target.lastFocusedSessionAddress);
        }
    });

    it('reports no delegated work when neither the agent nor the session is doing any', async () => {
        seedSession(false);
        const { voiceOutputStatusStore } = await import('@/voice/runtime/outputStatus/voiceOutputStatusStore');
        voiceOutputStatusStore.clear({ sessionId: TARGET_SESSION_ID, turnId: 'turn-2' });

        const hook = await renderModel();

        expect(hook.getCurrent()?.delegatedWork).toBeNull();

        await hook.unmount();
    });

    it('stops carrying the redundant isSpeaking, openLabel and controlsActive fields across the seam', async () => {
        seedSession(false);

        const hook = await renderModel();
        const model = hook.getCurrent();

        expect(model).not.toBeNull();
        expect(model).not.toHaveProperty('isSpeaking');
        expect(model).not.toHaveProperty('openLabel');
        expect(model).not.toHaveProperty('controlsActive');

        await hook.unmount();
    });
});
