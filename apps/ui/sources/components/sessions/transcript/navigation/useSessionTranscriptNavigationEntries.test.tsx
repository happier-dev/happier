import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook as renderBaseHook, standardCleanup, createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { Message, MessageMeta } from "@happier-dev/session-core/messages";
import type { SessionMessageHistoryRemoteRow } from '@/sync/engine/sessions/fetchUserMessageHistoryPage';
import { deriveManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { buildTrustedHostSessionInputAdmissionV1, SESSION_MESSAGE_PROVENANCE_META_KEY, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { t } from '@/text';
import { resetUserMessageHistoryRemoteEntriesForTests } from '@/hooks/session/useUserMessageHistory';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const persistedStorage = vi.hoisted(() => new Map<string, string>());

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return persistedStorage.get(key);
        }

        set(key: string, value: string) {
            persistedStorage.set(key, value);
        }

        delete(key: string) {
            persistedStorage.delete(key);
        }

        getAllKeys() {
            return [...persistedStorage.keys()];
        }

        clearAll() {
            persistedStorage.clear();
        }
    }

    return { MMKV };
});

const transcriptState = vi.hoisted(() => ({
    ids: [] as string[],
    messagesById: {} as Record<string, Message>,
}));

function renderHook<Result>(hook: () => Result, readPresented = () => true, ownerAccountId?: string) {
    const source = createTestSessionTranscriptSource({
        sessionId: 'session-1', messages: transcriptState.ids.flatMap((id) => transcriptState.messagesById[id] ?? []),
        history: { useState: () => ({ isLoaded: true, hasOlder: true, isLoadingOlder: false }) },
        authorship: { viewerScope: null, hasOtherNamedCollaborator: true, ownerAccountId },
    });
    return renderBaseHook(hook, {
        wrapper: ({ children }) => wrapWithSessionTranscriptSource(
            <PluginSurfaceFocusEligibilityProvider active={readPresented()}>
                {children}
            </PluginSurfaceFocusEligibilityProvider>,
            source,
        ),
    });
}

vi.mock('@/sync/store/hooks', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    useActiveServerAccountScope: () => null,
}));

const fetchUserMessageHistoryPageMock = vi.hoisted(() => vi.fn());

// Only the transport is stubbed: the real shared remote-history record, its cache key and its
// in-flight cursor de-duplication stay in the path, because "one record, no double fetch" is
// exactly what these tests have to be able to falsify.
vi.mock('@/sync/sync', () => ({
    sync: {
        prefetchForkedTranscriptContext: async () => undefined,
        fetchUserMessageHistoryPage: (...args: unknown[]) => fetchUserMessageHistoryPageMock(...args),
    },
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession', () => ({
    usePreferredServerIdForSession: () => 'server-1',
}));

vi.mock('@/sync/domains/features/featureDecisionRuntime', () => ({
    useServerFeaturesSnapshotForServerId: () => ({
        status: 'ready',
        features: { capabilities: { session: { messages: { role: true } } } },
    }),
}));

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

function agentMessage(id: string, seq: number, text: string): Message {
    return {
        id,
        localId: null,
        seq,
        createdAt: seq * 1000,
        kind: 'agent-text',
        text,
    } as unknown as Message;
}

function seedTranscript(messages: readonly Message[]) {
    transcriptState.ids = messages.map((message) => message.id);
    transcriptState.messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
}

function defaultTranscript(): Message[] {
    return [
        userMessage('m1', 1, 'Set up the project'),
        agentMessage('m2', 2, 'Project is ready'),
        userMessage('m3', 3, 'Run the tests'),
    ];
}

function remoteRow(seq: number, role: SessionMessageHistoryRemoteRow['role'], text: string): SessionMessageHistoryRemoteRow {
    return {
        messageId: `r${seq}`,
        routeMessageId: `server:r${seq}`,
        seq,
        createdAt: seq * 1000,
        role,
        text,
    };
}

function loadedPage(rows: readonly SessionMessageHistoryRemoteRow[], nextBeforeSeq: number | null) {
    return {
        status: 'loaded' as const,
        rows: [...rows],
        hasMore: nextBeforeSeq !== null,
        nextBeforeSeq,
    };
}

/** Effect -> fetch -> state -> effect chains need one flush per round trip. */
async function drainRemoteHistoryPaging(rounds = 20) {
    for (let round = 0; round < rounds; round += 1) {
        await flushHookEffects();
    }
}

describe('useSessionTranscriptNavigationEntries', () => {
    beforeEach(() => {
        standardCleanup();
        persistedStorage.clear();
        resetUserMessageHistoryRemoteEntriesForTests();
        fetchUserMessageHistoryPageMock.mockReset();
        fetchUserMessageHistoryPageMock.mockResolvedValue(loadedPage([], null));
        seedTranscript(defaultTranscript());
    });

    it('derives entries for a session with no transcript host mounted', async () => {
        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));

        const entries = rendered.getCurrent().transcriptNavigationEntries;
        expect(entries.map((entry) => entry.promptPreview)).toEqual([
            'Set up the project',
            'Run the tests',
        ]);
        expect(entries[0]?.responsePreview).toBe('Project is ready');
        expect(rendered.getCurrent().isLoaded).toBe(true);
    });

    it('keeps the manager notice preview when the Session owner is its recorded writer', async () => {
        const { provenance, request } = buildTrustedHostSessionInputAdmissionV1('agent');
        const meta = {
            ...withSessionInputAuthorityV1({}, { ...request, permission: { admittedPermissionCeiling: 'default' } }),
            [SESSION_MESSAGE_PROVENANCE_META_KEY]: provenance,
            sentFrom: 'cli' as const,
        };
        const notice = {
            kind: 'user-text', id: 'notice', seq: 1, createdAt: 1, text: 'Review the latest notes.',
            localId: deriveManagerNoticeLocalId({ sessionId: 'session-1', version: 'relation-2', managerSessionId: null }),
            accountActor: { v: 1, accountId: 'owner', serverId: 'home', profile: null },
            meta,
        } satisfies Message;
        seedTranscript([notice]);
        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'), () => true, 'owner');
        expect(rendered.getCurrent().transcriptNavigationEntries[0]?.promptPreview).toBe(t('message.managerRemoved'));
    });

    it('can continue paging the transcript after the server rejects the turn projection', async () => {
        fetchUserMessageHistoryPageMock.mockResolvedValue({ status: 'unsupported' });
        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await drainRemoteHistoryPaging();

        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalled();
        expect(rendered.getCurrent().hasEarlierTranscript).toBe(true);
        expect(rendered.getCurrent().historyComplete).toBe(false);
    });

    it('refreshes entries when a pin is written through a writer that is not the navigation toggle', async () => {
        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const { savePersistedSessionMessagePins } = await import('@/sync/domains/state/sessionMessagePinsPersistence');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));

        expect(rendered.getCurrent().transcriptNavigationEntries.some((entry) => entry.pinned)).toBe(false);

        await act(async () => {
            savePersistedSessionMessagePins('session-1', [{
                version: 1,
                sessionId: 'session-1',
                seq: 2,
                transcriptBlockIndex: null,
                routeMessageId: 'm2',
                role: 'assistant',
                pinnedAtMs: 5_000,
                label: null,
            }], null);
        });

        expect(rendered.getCurrent().transcriptNavigationEntries.some((entry) => entry.pinned)).toBe(true);
    });

    it('keeps saved prompt and reply pins visible as their rows leave and return to the transcript window', async () => {
        const { useSessionTranscriptNavigationEntriesFromMessages } = await import('./useSessionTranscriptNavigationEntries');
        const { savePersistedSessionMessagePins } = await import('@/sync/domains/state/sessionMessagePinsPersistence');
        const prompt = userMessage('saved-prompt', 3, 'Pinned prompt');
        const reply = agentMessage('saved-reply', 4, 'Pinned reply');
        const earlier = userMessage('earlier-prompt', 1, 'Unrelated prompt');
        let messages: readonly Message[] = [earlier, prompt, reply];
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntriesFromMessages({
            activeServerAccountScope: null,
            forkedTranscriptEnabled: false,
            messageIdsOldestFirst: messages.map(({ id }) => id),
            messagesById: Object.fromEntries(messages.map((message) => [message.id, message])),
            sessionId: 'session-1',
        }));
        await act(async () => {
            savePersistedSessionMessagePins('session-1', [{
                version: 1, sessionId: 'session-1', seq: 3, transcriptBlockIndex: null,
                routeMessageId: `server:${prompt.id}`, role: 'user', pinnedAtMs: 5_000, label: 'Saved prompt',
            }, {
                version: 1, sessionId: 'session-1', seq: 4, transcriptBlockIndex: null,
                routeMessageId: `server:${reply.id}`, role: 'assistant', pinnedAtMs: 5_001, label: 'Saved reply',
            }], null);
        });
        const pins = () => rendered.getCurrent().transcriptNavigationEntries
            .filter((entry) => entry.pinned)
            .map(({ routeMessageId, label, loaded }) => ({ routeMessageId, label, loaded }));
        const loadedPins = [
            { routeMessageId: `server:${prompt.id}`, label: 'Saved prompt', loaded: true },
            { routeMessageId: `server:${reply.id}`, label: 'Saved reply', loaded: true },
        ];
        expect(pins()).toEqual(loadedPins);

        messages = [earlier];
        await rendered.rerender();
        expect(pins()).toEqual(loadedPins.map((pin) => ({ ...pin, loaded: false })));
        expect(rendered.getCurrent().transcriptNavigationEntries
            .find((entry) => entry.routeMessageId === `server:${prompt.id}`)?.promptPreview).toBeNull();

        messages = [earlier, prompt];
        await rendered.rerender();
        expect(pins()).toEqual([loadedPins[0], { ...loadedPins[1], loaded: false }]);
    });

    it('keeps entry identity stable for two concurrent consumers across re-renders', async () => {
        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const first = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        const second = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await flushHookEffects();

        const firstEntries = first.getCurrent().transcriptNavigationEntries;
        const secondEntries = second.getCurrent().transcriptNavigationEntries;

        await first.rerender();
        await second.rerender();
        await first.rerender();

        // A shared single-slot derivation cache would be invalidated by the other
        // consumer's per-hook input identities and re-derive on every pass.
        expect(first.getCurrent().transcriptNavigationEntries).toBe(firstEntries);
        expect(second.getCurrent().transcriptNavigationEntries).toBe(secondEntries);
    });

    it('builds the timeline from server history when the session message store is empty', async () => {
        seedTranscript([]);
        fetchUserMessageHistoryPageMock.mockResolvedValue(loadedPage([
            remoteRow(4, 'assistant', 'Deployed to staging'),
            remoteRow(3, 'user', 'Deploy it'),
            remoteRow(2, 'assistant', 'Project is ready'),
            remoteRow(1, 'user', 'Set up the project'),
        ], null));

        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await drainRemoteHistoryPaging(4);

        // No loaded row means no cursor: the newest page is a first-class request, not a reason
        // to fetch nothing.
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledWith('session-1', { limit: 40, signal: expect.any(AbortSignal) });
        const entries = rendered.getCurrent().transcriptNavigationEntries;
        expect(entries.map((entry) => entry.promptPreview)).toEqual([
            'Set up the project',
            'Deploy it',
        ]);
        expect(entries.map((entry) => entry.responsePreview)).toEqual([
            'Project is ready',
            'Deployed to staging',
        ]);
        expect(entries.every((entry) => entry.loaded === false)).toBe(true);
    });

    it('builds the timeline from server history when the loaded window holds only non-user rows', async () => {
        seedTranscript([agentMessage('m4', 4, 'Project is ready')]);
        fetchUserMessageHistoryPageMock.mockResolvedValue(loadedPage([
            remoteRow(3, 'user', 'Deploy it'),
            remoteRow(1, 'user', 'Set up the project'),
        ], null));

        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await drainRemoteHistoryPaging(4);

        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledWith('session-1', { limit: 40, beforeSeq: 4, signal: expect.any(AbortSignal) });
        expect(rendered.getCurrent().transcriptNavigationEntries.map((entry) => entry.promptPreview)).toEqual([
            'Set up the project',
            'Deploy it',
        ]);
    });

    it('makes zero history reads on a cold web transcript open and pages only while the rail has demand', async () => {
        let finishFirstPage!: (page: ReturnType<typeof loadedPage>) => void;
        fetchUserMessageHistoryPageMock
            .mockImplementationOnce(() => new Promise<ReturnType<typeof loadedPage>>((resolve) => { finishFirstPage = resolve; }))
            .mockResolvedValue(loadedPage([], null));
        const { useTranscriptRootNavigationState } = await import('./useTranscriptRootNavigationState');
        const messages = defaultTranscript().map((message, index) => ({ ...message, seq: 101 + index }));
        seedTranscript(messages);
        const params = {
            activeServerAccountScope: null,
            forkedTranscriptEnabled: false,
            messageIdsOldestFirst: messages.map((message) => message.id),
            messagesById: Object.fromEntries(messages.map((message) => [message.id, message])),
            sessionId: 'session-1',
            turnEnds: [],
        };
        const rendered = await renderHook(() => useTranscriptRootNavigationState(params));
        await drainRemoteHistoryPaging();
        const previews = () => rendered.getCurrent().transcriptNavigationEntries.map((entry) => entry.promptPreview);
        expect(previews()).toEqual(['Set up the project', 'Run the tests']);
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(0);

        await act(async () => rendered.getCurrent().setRailHistoryDemand(true));
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(1);
        expect(fetchUserMessageHistoryPageMock).toHaveBeenLastCalledWith('session-1', {
            beforeSeq: 101, limit: 40, signal: expect.any(AbortSignal),
        });

        await act(async () => rendered.getCurrent().setRailHistoryDemand(false));
        await act(async () => finishFirstPage(loadedPage([remoteRow(90, 'user', 'Older prompt')], 90)));
        await drainRemoteHistoryPaging();
        expect(previews()).toEqual(['Older prompt', 'Set up the project', 'Run the tests']);
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(1);

        await act(async () => rendered.getCurrent().setRailHistoryDemand(true));
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(2);
        expect(fetchUserMessageHistoryPageMock).toHaveBeenNthCalledWith(2, 'session-1', {
            beforeSeq: 90, limit: 40, signal: expect.any(AbortSignal),
        });
    });

    it('stops automatic backfill when an opened navigation pane is retained out of view', async () => {
        let presented = true;
        let finishFirstPage!: (page: ReturnType<typeof loadedPage>) => void;
        fetchUserMessageHistoryPageMock
            .mockImplementationOnce(() => new Promise<ReturnType<typeof loadedPage>>((resolve) => { finishFirstPage = resolve; }))
            .mockResolvedValue(loadedPage([], null));

        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'), () => presented);
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(1);

        presented = false;
        await rendered.rerender();
        await act(async () => finishFirstPage(loadedPage([], 0)));
        await drainRemoteHistoryPaging();
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(1);

        presented = true;
        await rendered.rerender();
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(2);
    });

    it('backfills one bounded page for an active navigation consumer with a settled window', async () => {
        fetchUserMessageHistoryPageMock.mockResolvedValue(loadedPage([
            remoteRow(0, 'user', 'Older prompt'),
        ], null));

        const { useSessionTranscriptNavigationEntriesFromMessages } = await import('./useSessionTranscriptNavigationEntries');
        const messages = defaultTranscript();
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        const messageIdsOldestFirst = messages.map((message) => message.id);
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntriesFromMessages({
            activeServerAccountScope: null,
            forkedTranscriptEnabled: false,
            messageIdsOldestFirst,
            messagesById,
            sessionId: 'session-1',
        }));
        await drainRemoteHistoryPaging();

        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(1);
        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledWith('session-1', { limit: 40, beforeSeq: 1, signal: expect.any(AbortSignal) });
        const entries = rendered.getCurrent().transcriptNavigationEntries;
        expect(entries.map((entry) => entry.promptPreview)).toEqual([
            'Older prompt',
            'Set up the project',
            'Run the tests',
        ]);
        expect(entries[1]?.responsePreview).toBe('Project is ready');
    });

    it('keeps parent and fork prompts and replies distinct as the fork loads its own history', async () => {
        fetchUserMessageHistoryPageMock.mockResolvedValue(loadedPage([
            remoteRow(1, 'user', 'Fork prompt'),
            remoteRow(2, 'assistant', 'Fork reply'),
        ], null));

        const { useSessionTranscriptNavigationEntriesFromMessages } = await import('./useSessionTranscriptNavigationEntries');
        const parentMessages = [
            userMessage('parent-prompt', 1, 'Parent prompt'),
            agentMessage('parent-reply', 2, 'Parent reply'),
        ];
        let messages: readonly Message[] = parentMessages;
        const forkMetadataByMessageId = Object.fromEntries(parentMessages.map(({ id }, index) => [id, {
            messageId: id,
            originSessionId: 'parent-session',
            isReadOnlyContext: true,
            segmentIndex: 0,
            hasForkBoundaryBefore: index === 0,
        }]));
        const renderEntries = () => useSessionTranscriptNavigationEntriesFromMessages({
            activeServerAccountScope: null,
            forkedTranscriptEnabled: true,
            forkMetadataByMessageId,
            messageIdsOldestFirst: messages.map(({ id }) => id),
            messagesById: Object.fromEntries(messages.map((message) => [message.id, message])),
            sessionId: 'session-1',
        });
        const rendered = await renderHook(renderEntries);
        await drainRemoteHistoryPaging();

        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledWith('session-1', { limit: 40, signal: expect.any(AbortSignal) });
        const previewRows = () => rendered.getCurrent().transcriptNavigationEntries.map((entry) => [
            entry.promptPreview, entry.responsePreview, entry.routeMessageId, entry.loaded,
        ]);
        expect(previewRows()).toEqual([
            ['Parent prompt', 'Parent reply', 'parent-prompt', true],
            ['Fork prompt', 'Fork reply', 'server:r1', false],
        ]);
        const ids = rendered.getCurrent().transcriptNavigationEntries.map((entry) => entry.id);
        expect(new Set(ids).size).toBe(2);

        messages = [...parentMessages, userMessage('fork-prompt', 1, 'Fork prompt')];
        await rendered.rerender();
        expect(previewRows()).toEqual([
            ['Parent prompt', 'Parent reply', 'parent-prompt', true],
            ['Fork prompt', 'Fork reply', 'fork-prompt', true],
        ]);

        messages = [...messages, agentMessage('fork-reply', 2, 'Loaded fork reply')];
        await rendered.rerender();
        expect(previewRows()).toEqual([
            ['Parent prompt', 'Parent reply', 'parent-prompt', true],
            ['Fork prompt', 'Loaded fork reply', 'fork-prompt', true],
        ]);

        messages = [...messages, userMessage('fork-next', 3, 'Next prompt')];
        await rendered.rerender();
        expect(previewRows()).toEqual([
            ['Parent prompt', 'Parent reply', 'parent-prompt', true],
            ['Fork prompt', 'Loaded fork reply', 'fork-prompt', true],
            ['Next prompt', null, 'fork-next', true],
        ]);
        expect(rendered.getCurrent().transcriptNavigationEntries.slice(0, 2).map((entry) => entry.id)).toEqual(ids);
    });

    it('names a followed update by its report card, loaded or from an earlier page, and never by the text for the Agent', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { fetchUserMessageHistoryPage } = await import('@/sync/engine/sessions/fetchUserMessageHistoryPage');
        const worker = (name: string) => {
            const base = createSessionFixture({ id: 'worker', encryptionMode: 'plain' });
            return { ...base, metadata: { ...base.metadata!, name } };
        };
        storage.setState({ sessions: { worker: worker('Prepare the itinerary') } });
        const text = 'Followed source changed. Read the original source context.';
        const meta = (status: 'completed' | 'failed'): MessageMeta => ({
            happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
            happierInputAuthorityV1: { v: 1, producer: 'sessionAction', caller: { kind: 'host' },
                permission: { admittedPermissionCeiling: 'default' },
                followDeliveryV1: { v: 1, delivery: 'wake', original: { sourceSessionId: 'worker', sourceTurn: { id: `turn-${status}`, status } },
                    event: { kind: status === 'completed' ? 'finished' : 'failed_or_stopped' } } },
        });
        seedTranscript([
            userMessage('mine', 4, 'Plan the weekend'),
            { kind: 'user-text', id: 'follow', localId: 'follow-input', seq: 5, createdAt: 5000, text, meta: meta('completed') },
            { kind: 'agent-event', id: 'card', localId: null, seq: 6, createdAt: 6000, event: { type: 'worker-update', followInputLocalId: 'follow-input',
                update: { v: 1, workerKind: 'session', workerId: 'worker', ownerState: 'published', wake: 'published', headline: 'The itinerary is ready', canInspect: false } } },
        ]);
        // The real page reader produces the earlier row, so what it keeps of the input is part of this.
        fetchUserMessageHistoryPageMock.mockResolvedValueOnce(await fetchUserMessageHistoryPage({ sessionId: 'session-1', sessionEncryptionMode: 'plain',
            getSessionEncryption: () => null, request: async () => ({ ok: true, status: 200, json: async () => ({ hasMore: false, nextBeforeSeq: null, messages: [
                { id: 'earlier', seq: 2, localId: null, createdAt: 2000, messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text }, meta: meta('failed') } } }] }) }) as Response }));

        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const rendered = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await drainRemoteHistoryPaging();
        const names = () => rendered.getCurrent().transcriptNavigationEntries.map((entry) => entry.promptPreview);
        expect(names()).toEqual([
            'Prepare the itinerary failed',
            'Plan the weekend',
            'Prepare the itinerary published · The itinerary is ready',
        ]);

        await act(async () => { storage.setState({ sessions: { worker: worker('Weekend itinerary') } }); });
        expect(names()[2]).toBe('Weekend itinerary published · The itinerary is ready');
    });

    it('stops paging at the bounded page cap', async () => {
        seedTranscript([]);
        let cursor = 1_000;
        fetchUserMessageHistoryPageMock.mockImplementation(async () => {
            cursor -= 1;
            // Agent-only pages never advance the prior-turn target, so only the page cap can stop this.
            return loadedPage([remoteRow(cursor, 'assistant', `agent ${cursor}`)], cursor);
        });

        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await drainRemoteHistoryPaging();

        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(12);
    });

    it('stops paging once the prior-turn target is reached', async () => {
        seedTranscript([]);
        fetchUserMessageHistoryPageMock.mockResolvedValue(loadedPage(
            Array.from({ length: 60 }, (_unused, index) => remoteRow(900 - index, 'user', `prompt ${index}`)),
            800,
        ));

        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await drainRemoteHistoryPaging();

        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(1);
    });

    it('serves two concurrently mounted consumers from one history request', async () => {
        seedTranscript([]);
        fetchUserMessageHistoryPageMock.mockResolvedValue(loadedPage([
            remoteRow(1, 'user', 'Set up the project'),
        ], null));

        const { useSessionTranscriptNavigationEntries } = await import('./useSessionTranscriptNavigationEntries');
        const first = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        const second = await renderHook(() => useSessionTranscriptNavigationEntries('session-1'));
        await drainRemoteHistoryPaging();

        expect(fetchUserMessageHistoryPageMock).toHaveBeenCalledTimes(1);
        expect(first.getCurrent().transcriptNavigationEntries.map((entry) => entry.promptPreview)).toEqual(['Set up the project']);
        expect(second.getCurrent().transcriptNavigationEntries.map((entry) => entry.promptPreview)).toEqual(['Set up the project']);
    });
});
