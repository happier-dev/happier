import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, createSessionMessagesFixture, renderScreen } from '@/dev/testkit';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { Message } from '@happier-dev/session-core/messages';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const panelRenderSpy = vi.hoisted(() => vi.fn());
const entriesHookRenderSpy = vi.hoisted(() => vi.fn());
const persistedStorage = vi.hoisted(() => new Map<string, string>());

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) { return persistedStorage.get(key); }
        set(key: string, value: string) { persistedStorage.set(key, value); }
        delete(key: string) { persistedStorage.delete(key); }
        getAllKeys() { return [...persistedStorage.keys()]; }
        clearAll() { persistedStorage.clear(); }
    }
    return { MMKV };
});

vi.mock('@/components/sessions/transcript/navigation/useSessionTranscriptNavigationEntries', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/sessions/transcript/navigation/useSessionTranscriptNavigationEntries')>();
    return {
        ...actual,
        useSessionTranscriptNavigationEntries: (sessionId: string) => {
            entriesHookRenderSpy(sessionId);
            return actual.useSessionTranscriptNavigationEntries(sessionId);
        },
    };
});

vi.mock('@/components/sessions/transcript/navigation/TranscriptNavigationPanel', () => ({
    TranscriptNavigationPanel: React.memo((props: Record<string, unknown>) => {
        panelRenderSpy(props);
        return React.createElement('TranscriptNavigationPanel', {
            testID: `${String(props.testIDPrefix ?? 'nav')}-panel`,
            entryCount: Array.isArray(props.entries) ? props.entries.length : 0,
        });
    }),
}));

installNavigationCommonModuleMocks({
    typography: async () => vi.importActual('@/constants/Typography'),
    storage: async (importOriginal) => importOriginal(),
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const { installSessionPaneRuntimeTestHarness } = await import('./sessionPaneRuntimeTestHarness');
const { storage } = await import('@/sync/domains/state/storage');
const runtime = installSessionPaneRuntimeTestHarness({ sessionId: 'session-1' });
const { SessionTranscriptNavigationPane } = await import('./SessionTranscriptNavigationPane');
const {
    clearTranscriptNavigationVisibilityStore,
    getTranscriptNavigationVisibilityStore,
} = await import('@/components/sessions/transcript/viewport/visibility/transcriptNavigationVisibilityStore');

function userMessage(id: string, seq: number, text: string): Message {
    return {
        id,
        localId: null,
        seq,
        createdAt: seq * 1000,
        kind: 'user-text',
        text,
        displayText: text,
    } as unknown as Message;
}

describe('SessionTranscriptNavigationPane render cost', () => {
    beforeEach(() => {
        panelRenderSpy.mockClear();
        entriesHookRenderSpy.mockClear();
        clearTranscriptNavigationVisibilityStore('session-1');
        const m1 = userMessage('m1', 1, 'Initial prompt');
        storage.setState({
            sessions: {
                'session-1': createSessionFixture({
                    id: 'session-1',
                    serverId: runtime.serverId,
                    createdAt: 1000,
                    activeAt: 1000,
                    thinking: false,
                }),
            },
            sessionMessages: {
                'session-1': createSessionMessagesFixture({
                    messageIdsOldestFirst: [m1.id],
                    messagesById: { [m1.id]: m1 },
                    isLoaded: true,
                }),
            },
        });
    });

    it('triggers 0 re-renders on session activeAt heartbeats while visible', async () => {
        const screen = await renderScreen(
            <PluginSurfaceFocusEligibilityProvider active presentationActive>
                <SessionTranscriptNavigationPane sessionId="session-1" testIDPrefix="nav" />
            </PluginSurfaceFocusEligibilityProvider>,
        );
        const rendersAfterMount = entriesHookRenderSpy.mock.calls.length;
        expect(rendersAfterMount).toBeGreaterThan(0);

        for (let tick = 1; tick <= 5; tick += 1) {
            await act(async () => {
                const current = storage.getState().sessions['session-1']!;
                storage.setState({
                    sessions: {
                        ...storage.getState().sessions,
                        'session-1': { ...current, activeAt: 1000 + tick * 5000 },
                    },
                });
            });
        }

        expect(entriesHookRenderSpy.mock.calls.length).toBe(rendersAfterMount);
        await screen.unmount();
    });

    it('triggers 0 renders on transcript streaming & scroll visibility updates while hidden, and catches up on reveal', async () => {
        const tree = (presented: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
                <SessionTranscriptNavigationPane sessionId="session-1" testIDPrefix="nav" />
            </PluginSurfaceFocusEligibilityProvider>
        );
        const screen = await renderScreen(tree(true));
        await screen.update(tree(false));
        const rendersWhileHiddenStart = panelRenderSpy.mock.calls.length;

        for (let i = 2; i <= 6; i += 1) {
            const nextMsg = userMessage(`m${i}`, i, `Streamed turn ${i}`);
            await act(async () => {
                const prev = storage.getState().sessionMessages['session-1']!;
                storage.setState({
                    sessionMessages: {
                        ...storage.getState().sessionMessages,
                        'session-1': createSessionMessagesFixture({
                            messageIdsOldestFirst: [...prev.messageIdsOldestFirst, nextMsg.id],
                            messagesById: { ...prev.messagesById, [nextMsg.id]: nextMsg },
                            isLoaded: true,
                        }),
                    },
                });
                getTranscriptNavigationVisibilityStore('session-1').set({
                    currentAnchorId: `user-turn:${i}`,
                    visibleAnchorIds: [`user-turn:${i}`],
                });
            });
        }

        // Hidden retained outline pane must not re-derive or render on live transcript activity.
        expect(panelRenderSpy.mock.calls.length).toBe(rendersWhileHiddenStart);

        // Revealing the pane immediately reflects all 6 turns.
        await screen.update(tree(true));
        const lastCall = panelRenderSpy.mock.calls.at(-1)?.[0] as { entries?: unknown[] } | undefined;
        expect(lastCall?.entries?.length).toBeGreaterThanOrEqual(6);
        await screen.unmount();
    });
});
