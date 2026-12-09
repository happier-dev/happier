import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { createSessionListRenderableSessionFixture, renderHook } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { useAppRailBotHomes } from '@/components/navigation/shell/appRail/AppRailBots';
import { useBotsSummary, useOrderedBots } from './botsSummary';

describe('botsSummary & AppRailBots subscription scope cost contract', () => {
    it('invokes 0 bot deadline listeners and 0 rail selectors on 30 unrelated store writes, while updating on real bot changes', async () => {
        const previousState = storage.getState();
        const previousServerId = getActiveServerSnapshot().serverId;
        const home = await upsertAndActivateServer({ serverUrl: 'https://bots-scope-contract.test' });
        const serverId = home.id;

        const bot = createSessionListRenderableSessionFixture({
            id: 'bot-1',
            metadata: { path: '/repo', name: 'Helper Bot', bot: { kind: 'bot' } },
        });
        const otherBot = createSessionListRenderableSessionFixture({
            id: 'bot-other',
            metadata: { path: '/other', name: 'Other Bot', bot: { kind: 'bot' } },
        });

        let subscribeListenerInvocations = 0;
        const originalSubscribe = storage.subscribe.bind(storage);
        const subscribeSpy = vi.spyOn(storage, 'subscribe').mockImplementation((listener, scope) => {
            return originalSubscribe((state, prev) => {
                subscribeListenerInvocations += 1;
                listener(state, prev);
            }, scope);
        });

        let hook: Awaited<ReturnType<typeof renderHook<{
            summary: ReturnType<typeof useBotsSummary>;
            bots: ReturnType<typeof useOrderedBots>;
            railHomes: ReturnType<typeof useAppRailBotHomes>;
        }>>> | undefined;

        try {
            storage.setState({
                sessionListBotRowsByServerId: { [serverId]: { 'bot-1': bot } },
                sessionListRowsByServerId: { [serverId]: { 'bot-1': bot } },
            });
            storage.getState().setSessionPinOptimistic(serverId, 'bot-1', {
                sessionId: 'bot-1',
                sortKey: null,
                pinnedAt: 1,
                listPinned: false,
                railPinned: true,
            });

            let railRenderCount = 0;
            hook = await renderHook(() => {
                railRenderCount += 1;
                return {
                    summary: useBotsSummary(),
                    bots: useOrderedBots(),
                    railHomes: useAppRailBotHomes(),
                };
            });

            expect(hook.getCurrent().bots.map((entry) => entry.sessionId)).toEqual(['bot-1']);
            expect(Object.keys(hook.getCurrent().railHomes[0]?.rowsBySessionId ?? {})).toEqual(['bot-1']);

            // Reset counters after mount settlement.
            subscribeListenerInvocations = 0;
            railRenderCount = 0;

            // 30 unrelated store writes across sessions, artifacts, settings, and an unrelated server.
            await act(async () => {
                for (let i = 0; i < 10; i += 1) {
                    storage.setState((state) => ({
                        sessions: { ...state.sessions, [`unrelated-session-${i}`]: { id: `unrelated-session-${i}` } as any },
                    }));
                }
                for (let i = 0; i < 10; i += 1) {
                    storage.setState((state) => ({
                        artifacts: { ...state.artifacts, [`unrelated-artifact-${i}`]: { id: `unrelated-artifact-${i}` } as any },
                    }));
                }
                for (let i = 0; i < 10; i += 1) {
                    storage.setState((state) => ({
                        sessionListBotRowsByServerId: {
                            ...state.sessionListBotRowsByServerId,
                            'unrelated-home': { [`other-${i}`]: otherBot },
                        },
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            'unrelated-home': { [`other-${i}`]: otherBot },
                        },
                    }));
                }
            });

            // All 30 unrelated writes must wake 0 bot deadline subscribers and trigger 0 renders.
            expect(subscribeListenerInvocations).toBe(0);
            expect(railRenderCount).toBe(0);

            // A real change on the active Home's bot rows must still propagate immediately.
            const bot2 = createSessionListRenderableSessionFixture({
                id: 'bot-2',
                metadata: { path: '/repo2', name: 'Second Bot', bot: { kind: 'bot' } },
            });
            await act(async () => {
                storage.setState((state) => ({
                    sessionListBotRowsByServerId: {
                        ...state.sessionListBotRowsByServerId,
                        [serverId]: { 'bot-1': bot, 'bot-2': bot2 },
                    },
                }));
            });
            expect(hook.getCurrent().bots.map((entry) => entry.sessionId).sort()).toEqual(['bot-1', 'bot-2']);
        } finally {
            subscribeSpy.mockRestore();
            await hook?.unmount();
            if (previousServerId) await setActiveServerId(previousServerId);
            await removeServerProfile(home.id);
            storage.setState(previousState, true);
        }
    });
});
