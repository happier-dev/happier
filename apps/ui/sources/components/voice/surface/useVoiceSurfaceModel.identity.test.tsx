import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, createSessionMessagesFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getStorage } from '@/sync/domains/state/storage';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { setVoiceActivityFeedExpanded } from './voiceActivityFeedExpansionStore';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/session/target-session' }).module;
});

const initialStorageState = getStorage().getState();

const TARGET_SESSION_ID = 'target-session';

function seedVoiceSession(): void {
    getStorage().setState((state) => ({
        ...state,
        isDataReady: true,
        settings: {
            ...state.settings,
            voice: voiceSettingsParse({
                ...state.settings.voice,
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
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
                active: true,
                metadata: { path: '/repo', host: 'test', summaryText: 'Dashboard auth' },
            }),
        },
    }));
}

/**
 * M2 — the view-model seam is only substitutable if it is also stable.
 *
 * `VoiceSurfaceView` is `React.memo` over a single `model` prop, so a model that
 * is a fresh object on every render makes that memo decorative: Horizon, the
 * transcript stream and every light leaf below them re-render on any unrelated
 * parent render. The contract asserted here is the one the memo needs — an
 * unchanged Voice setting, snapshot and session produce the *same* model object.
 */
describe('useVoiceSurfaceModel identity', () => {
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

    it('returns the same model object across a re-render with unchanged inputs', async () => {
        seedVoiceSession();
        const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');

        const hook = await renderHook(() => useVoiceSurfaceModel({
            variant: 'session',
            sessionId: TARGET_SESSION_ID,
        }));

        const first = hook.getCurrent();
        expect(first).not.toBeNull();

        await hook.rerender();
        const second = hook.getCurrent();

        expect(Object.is(first, second)).toBe(true);

        await hook.unmount();
    });

    it('presents the Companion model independently of a retained Horizon placement preference', async () => {
        seedVoiceSession();
        const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');
        const hook = await renderHook(() => useVoiceSurfaceModel({ variant: 'sidebar' }));
        expect(hook.getCurrent()?.attemptControl.canStop).toBe(true);
        await hook.unmount();
    });

    it('keeps the admitted service label when next-call preferences change, including Off', async () => {
        seedVoiceSession();
        const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');
        const hook = await renderHook(() => useVoiceSurfaceModel({ variant: 'sidebar' }));
        const admittedTitle = hook.getCurrent()?.attemptControl.serviceTitle;
        expect(admittedTitle).toBeTruthy();
        const { createDefaultVoiceProviderRegistry } = await import('@/voice/registry/defaultRegistry');
        const nextProvider = createDefaultVoiceProviderRegistry().list().find(entry =>
            entry.kind === 'voice.conversation-provider.v1' && entry.providerId !== 'local_conversation');
        if (!nextProvider) throw new Error('Expected a second conversation provider in the bundled registry');
        for (const providerId of [nextProvider.providerId, 'off']) {
            getStorage().setState((state) => ({ settings: {
                ...state.settings,
                voice: voiceSettingsParse({ ...state.settings.voice, providerId }),
            } }));
            await hook.rerender();
            expect(hook.getCurrent()?.providerLabel).toBe(admittedTitle);
        }
        await hook.unmount();
    });

    it('suspends transcript projection when isPresented is false (hidden tab) and resumes when presented', async () => {
        seedVoiceSession();
        const carrierId = 'voice-carrier-hidden';
        getStorage().setState((state) => ({
            ...state,
            settings: {
                ...state.settings,
                voice: voiceSettingsParse({
                    ...state.settings.voice,
                    providerId: 'local_conversation',
                    ui: {
                        activityFeedEnabled: true,
                        activityFeedAutoExpandOnStart: true,
                        scopeDefault: 'session',
                        surfaceLocation: 'session',
                    },
                }),
            },
            sessions: {
                ...state.sessions,
                [carrierId]: createSessionFixture({ id: carrierId, serverId: 'server-active' }),
            },
            sessionMessages: {
                ...state.sessionMessages,
                [carrierId]: createSessionMessagesFixture({
                    messageIdsOldestFirst: ['m1', 'm2'],
                    messagesById: {
                        m1: { kind: 'user-text', id: 'm1', localId: null, createdAt: 1, text: 'hello' },
                        m2: { kind: 'agent-text', id: 'm2', localId: null, createdAt: 2, text: 'world' },
                    },
                }),
            },
        }));
        voiceSessionBindingStore.getState().bind({
            adapterId: 'local_conversation',
            controlSessionId: TARGET_SESSION_ID,
            conversationSessionId: carrierId,
            conversationSessionAddress: { serverId: 'server-active', sessionId: carrierId },
            transcriptMode: 'synthetic',
            targetSessionAddress: { serverId: 'server-active', sessionId: TARGET_SESSION_ID },
            updatedAt: 1,
        });
        setVoiceActivityFeedExpanded(true);
        const { useVoiceSurfaceModel } = await import('./useVoiceSurfaceModel');
        let presented = false;
        const hook = await renderHook(
            () => useVoiceSurfaceModel({ variant: 'sidebar', sessionId: TARGET_SESSION_ID, isPresented: presented }),
        );
        try {
            expect(hook.getCurrent()?.visibleTranscriptEntries).toHaveLength(0);

            presented = true;
            await hook.rerender();
            expect(hook.getCurrent()?.visibleTranscriptEntries.length).toBeGreaterThan(0);
        } finally {
            voiceSessionBindingStore.getState().unbind(carrierId);
            await hook.unmount();
        }
    });
});
