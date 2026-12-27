import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storageStore');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const {
    resetUserMessageHistoryRemoteEntriesForTests,
    useUserMessageHistoryRemoteEntries,
} = await import('./useUserMessageHistoryEntries');

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('useUserMessageHistoryEntries all-day memory bound', () => {
    let serverId = '';
    const fetchedSessionIds: string[] = [];

    function registerSessions(sessionIds: readonly string[]) {
        const sessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
        for (const sessionId of sessionIds) {
            sessions[sessionId] = createSessionFixture({ id: sessionId, serverId });
            const path = `/v1/sessions/${sessionId}/messages`;
            account.home.answer(serverId, path, {
                select: async () => {
                    fetchedSessionIds.push(sessionId);
                    return {
                        body: SessionMessagesPageV1Schema.parse({
                            messages: [{
                                id: `msg-${sessionId}`,
                                seq: 1,
                                createdAt: 1000,
                                localId: null,
                                messageRole: 'user',
                                content: {
                                    t: 'plain',
                                    v: { role: 'user', content: { type: 'text', text: `prompt for ${sessionId}` } },
                                },
                            }],
                            hasMore: false,
                            nextBeforeSeq: null,
                        }),
                    };
                },
            });
        }
        storage.setState((state) => ({
            ...state,
            profileScope: { serverId, accountId: 'account-1' },
            sessions: { ...state.sessions, ...sessions },
            sessionListRowsByServerId: {},
        }));
    }

    beforeEach(async () => {
        await account.reset();
        ({ serverId } = await account.restore({ accountId: 'account-1' }));
        fetchedSessionIds.length = 0;
        const features = createRootLayoutFeaturesResponse();
        features.capabilities.session.messages.role = true;
        account.home.answer(serverId, '/v1/features', { body: features });
        account.home.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    });

    afterEach(async () => {
        resetUserMessageHistoryRemoteEntriesForTests();
        await account.reset();
    });

    it('recovers the same older page after its contents cannot be opened', async () => {
        const sessionId = 'recall-retry';
        registerSessions([sessionId]);
        const olderCursors: string[] = [];
        const row = (seq: number, text: string) => ({
            id: `prompt-${seq}`, seq, createdAt: 1000, localId: null, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
        });
        account.home.answer(serverId, `/v1/sessions/${sessionId}/messages`, {
            select: (_input, request) => {
                const cursor = new URL(request.url).searchParams.get('beforeSeq');
                if (cursor === null) {
                    return { body: { messages: [row(25, 'Most recent prompt')], hasMore: true, nextBeforeSeq: 25 } };
                }
                olderCursors.push(cursor);
                const older = row(24, 'Earlier prompt');
                const stored = olderCursors.length === 1
                    ? { ...older, content: { t: 'encrypted', c: 'unreadable-for-this-session' } }
                    : older;
                return { body: { messages: [stored], hasMore: false, nextBeforeSeq: null } };
            },
        });
        const hook = await renderHook(() => useUserMessageHistoryRemoteEntries({ sessionId, serverId }));
        try {
            const requestPage = (retry = false) => act(async () => {
                hook.getCurrent().requestNextPage(retry);
                await flushHookEffects();
            });
            await requestPage();
            await vi.waitFor(() => expect(hook.getCurrent().pagesLoaded).toBe(1));

            await requestPage();
            await vi.waitFor(() => expect(hook.getCurrent().failure).toBe('error'));
            expect(hook.getCurrent()).toMatchObject({ hasMore: true, nextBeforeSeq: 25, pagesLoaded: 1 });
            expect(hook.getCurrent().rows.map(entry => entry.text)).toEqual(['Most recent prompt']);

            await requestPage(true);
            await vi.waitFor(() => expect(hook.getCurrent().pagesLoaded).toBe(2));
            expect(olderCursors).toEqual(['25', '25']);
            expect(hook.getCurrent()).toMatchObject({ hasMore: false, failure: null });
            expect(hook.getCurrent().rows.map(entry => entry.text)).toEqual(['Most recent prompt', 'Earlier prompt']);
        } finally {
            await hook.unmount();
        }
    });

    it('evicts oldest cached session history records instead of growing unboundedly across all-day sessions', async () => {
        const totalSessions = 80;
        const sessionIds = Array.from({ length: totalSessions }, (_, index) => `s-${index}`);
        registerSessions(sessionIds);

        let currentSessionId = sessionIds[0]!;
        const hook = await renderHook(
            ({ sessionId }: Readonly<{ sessionId: string }>) => useUserMessageHistoryRemoteEntries({
                sessionId,
                serverId,
                enabled: true,
            }),
            { initialProps: { sessionId: currentSessionId } },
        );

        for (const sessionId of sessionIds) {
            currentSessionId = sessionId;
            await hook.rerender({ sessionId });
            await act(async () => {
                hook.getCurrent().requestNextPage();
                await flushHookEffects();
            });
            await vi.waitFor(() => {
                expect(hook.getCurrent().pagesLoaded).toBe(1);
            });
        }

        // Most recent session stays warm in the bounded LRU cache.
        await hook.rerender({ sessionId: sessionIds[totalSessions - 1]! });
        expect(hook.getCurrent().pagesLoaded).toBe(1);
        expect(hook.getCurrent().rows).toHaveLength(1);

        // Oldest session was evicted so decrypted history rows do not accumulate forever.
        await hook.rerender({ sessionId: sessionIds[0]! });
        expect(hook.getCurrent().pagesLoaded).toBe(0);
        expect(hook.getCurrent().rows).toHaveLength(0);

        // Evicted session cleanly re-fetches on demand.
        const fetchesBeforeRevisit = fetchedSessionIds.filter((id) => id === sessionIds[0]).length;
        await act(async () => {
            hook.getCurrent().requestNextPage();
            await flushHookEffects();
        });
        await vi.waitFor(() => {
            expect(hook.getCurrent().pagesLoaded).toBe(1);
        });
        expect(fetchedSessionIds.filter((id) => id === sessionIds[0]).length).toBe(fetchesBeforeRevisit + 1);

        await hook.unmount();
    });

    it('does not pollute or evict fetched cache entries during pure read-only session mounts', async () => {
        const watchedIds = Array.from({ length: 120 }, (_, index) => `ro-${index}`);
        registerSessions(['fetched-session', ...watchedIds]);

        const hook = await renderHook(
            ({ sessionId }: Readonly<{ sessionId: string }>) => useUserMessageHistoryRemoteEntries({
                sessionId,
                serverId,
                enabled: true,
            }),
            { initialProps: { sessionId: 'fetched-session' } },
        );

        await act(async () => {
            hook.getCurrent().requestNextPage();
            await flushHookEffects();
        });
        await vi.waitFor(() => {
            expect(hook.getCurrent().pagesLoaded).toBe(1);
        });

        // Mounting 120 other sessions without fetching history must not insert idle records or evict the fetched session.
        for (const sessionId of watchedIds) {
            await hook.rerender({ sessionId });
            expect(hook.getCurrent().pagesLoaded).toBe(0);
        }

        await hook.rerender({ sessionId: 'fetched-session' });
        expect(hook.getCurrent().pagesLoaded).toBe(1);
        expect(hook.getCurrent().rows).toHaveLength(1);

        await hook.unmount();
    });
});
