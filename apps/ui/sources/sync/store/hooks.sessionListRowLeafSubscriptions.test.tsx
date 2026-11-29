import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import * as rowLookup from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { buildSessionListServerScopedRowKey } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { storage } from '@/sync/domains/state/storageStore';
import { useSessionListRowRenderablesForItems } from './hooks';
import { useDiscussionListRows } from '@/sync/ops/discussions/useDiscussionListRows';
import type { ActiveSignal } from '@/utils/react/activeGatedExternalStore';
import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';

function buildRow(id: string, overrides: Partial<SessionListRenderableSession> = {}): SessionListRenderableSession {
    const now = Date.now();
    return {
        id,
        seq: 10,
        createdAt: now - 60_000,
        updatedAt: now - 5_000,
        meaningfulActivityAt: now - 5_000,
        active: true,
        activeAt: now - 5_000,
        archivedAt: null,
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: { path: `/workspace/${id}`, host: 'host', name: `Session ${id}` },
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        latestTurnStatus: 'completed',
        latestTurnStatusObservedAt: now - 5_000,
        hasUnreadMessages: false,
        ...overrides,
    };
}

function createGate(initialActive: boolean): ActiveSignal & { setActive: (next: boolean) => void } {
    let active = initialActive;
    const listeners = new Set<() => void>();
    return {
        get: () => active,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        setActive: (next) => {
            if (active === next) return;
            active = next;
            for (const listener of [...listeners]) listener();
        },
    };
}

afterEach(() => {
    standardCleanup();
});

describe('useSessionListRowRenderablesForItems leaf subscriptions', () => {
    it('scales selector entries and commits to affected leaves across 100 rows, a Discussion subset, archive ops, and covered-pane resume', async () => {
        const previous = storage.getState();
        const homeA = 'leaf-home-a';
        const homeB = 'leaf-home-b';
        const accountId = 'leaf-account';
        const rowIds = Array.from({ length: 100 }, (_, index) => `s-${index}`);
        const rowsA = Object.fromEntries(rowIds.map(id => [id, buildRow(id)]));
        const rowsB = { 'other-0': buildRow('other-0') };
        const itemsA: Extract<SessionListIndexItem, { type: 'session' }>[] = rowIds.map(sessionId => ({
            type: 'session',
            serverId: homeA,
            sessionId,
        }));

        storage.setState({
            profileScope: { serverId: homeA, accountId },
            isDataReady: true,
            artifactInboxLoaded: true,
            sessionArchiveOperations: {},
            sessionListRowsByServerId: {
                [homeA]: rowsA,
                [homeB]: rowsB,
            },
        });

        const gate = createGate(true);
        const rowCommits = new Map<string, number>();
        const latestRowById = new Map<string, SessionListRenderableSession | null>();
        let discussionCommits = 0;
        let latestDiscussionRows: ReturnType<typeof useDiscussionListRows> = [];

        const RowConsumer = React.memo(function RowConsumer(props: {
            item: Extract<SessionListIndexItem, { type: 'session' }>;
            gate: ActiveSignal;
        }) {
            const singleItem = React.useMemo(() => [props.item], [props.item]);
            const map = useSessionListRowRenderablesForItems(singleItem, props.gate);
            const rowKey = buildSessionListServerScopedRowKey(props.item.serverId, props.item.sessionId)!;
            const row = map.get(rowKey) ?? null;
            latestRowById.set(props.item.sessionId, row);
            React.useEffect(() => {
                rowCommits.set(props.item.sessionId, (rowCommits.get(props.item.sessionId) ?? 0) + 1);
            });
            return null;
        });

        const discussionScope = { serverId: homeA, accountId };
        const discussionItems: readonly DiscussionOpenedSummaryV1[] = [{
            id: 'disc-1',
            ownerAccountId: accountId,
            encryptionMode: 'plain',
            anchor: null,
            access: 'owner',
            keyReadiness: true,
            dataEncryptionKey: null,
            creationLocalId: null,
            title: 'Subset discussion',
            latestMessage: {
                id: 'msg-1',
                localId: null,
                seq: 1,
                authorAccountId: accountId,
                accountActor: { v: 1, accountId, profile: null },
                producerV1: null,
                createdAt: 1,
            },
            messageSeq: 1,
            lastReadSeq: 1,
            unreadCount: 0,
            unreadMentionCount: 0,
            recentAuthorAccountIds: [],
            archivedAt: null,
            participantSessionIds: ['s-17', 's-42'],
            capabilities: {
                postMessages: true,
                rename: true,
                archive: true,
                restore: false,
                askAgent: true,
                sendToSession: true,
                manageAccess: true,
                leave: false,
            },
        }];

        const DiscussionConsumer = React.memo(function DiscussionConsumer() {
            const rows = useDiscussionListRows(discussionScope, discussionItems);
            latestDiscussionRows = rows;
            React.useEffect(() => {
                discussionCommits += 1;
            });
            return null;
        });

        const screen = await renderScreen(
            <>
                {itemsA.map(item => <RowConsumer key={item.sessionId} item={item} gate={gate} />)}
                <DiscussionConsumer />
            </>,
        );

        const resetCounts = () => {
            rowCommits.clear();
            discussionCommits = 0;
        };
        const totalRowCommits = () => [...rowCommits.values()].reduce((sum, count) => sum + count, 0);

        const readSpy = vi.spyOn(rowLookup, 'readSessionListRowForServerId');
        try {
            expect(latestRowById.size).toBe(100);
            expect(latestDiscussionRows[0]?.attentionReason).toBeNull();

            // 1. Different Home row publication: 0 selector entries, 0 commits.
            resetCounts();
            readSpy.mockClear();
            await act(async () => {
                storage.setState(state => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        [homeB]: {
                            ...state.sessionListRowsByServerId[homeB],
                            'other-0': buildRow('other-0', { thinking: true }),
                        },
                    },
                }));
            });
            expect(readSpy.mock.calls.length).toBe(0);
            expect(totalRowCommits()).toBe(0);
            expect(discussionCommits).toBe(0);

            // 2. Same-Home sibling (not in Discussion subset): 1 selector entry, 1 row commit, 0 Discussion commits.
            resetCounts();
            readSpy.mockClear();
            await act(async () => {
                storage.setState(state => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        [homeA]: {
                            ...state.sessionListRowsByServerId[homeA],
                            's-10': buildRow('s-10', { metadata: { path: '/workspace/s-10', host: 'host', name: 'Renamed s-10' } }),
                        },
                    },
                }));
            });
            expect(readSpy.mock.calls.length).toBe(1);
            expect(totalRowCommits()).toBe(1);
            expect(rowCommits.get('s-10')).toBe(1);
            expect(discussionCommits).toBe(0);
            expect(latestRowById.get('s-10')?.metadata?.name).toBe('Renamed s-10');

            // 3. Same-Home Discussion participant update: only row s-17 + Discussion evaluate & commit.
            resetCounts();
            readSpy.mockClear();
            await act(async () => {
                storage.setState(state => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        [homeA]: {
                            ...state.sessionListRowsByServerId[homeA],
                            's-17': buildRow('s-17', {
                                thinking: false,
                                agentState: { requests: { 'req-1': { tool: 'Bash', arguments: {} } } },
                            }),
                        },
                    },
                }));
            });
            // 1 read for row s-17 + 2 reads for Discussion's 2 participants (s-17, s-42).
            expect(readSpy.mock.calls.length).toBe(3);
            expect(totalRowCommits()).toBe(1);
            expect(rowCommits.get('s-17')).toBe(1);
            expect(discussionCommits).toBe(1);
            expect(latestRowById.get('s-17')?.agentState?.requests?.['req-1']).toBeDefined();
            expect(latestDiscussionRows[0]?.waitingSessionId).toBe('s-17');
            expect(latestDiscussionRows[0]?.word).toBeTruthy();

            // 4. Archive operation on s-10: only s-10 evaluates & commits, then clears on finish.
            resetCounts();
            readSpy.mockClear();
            let archiveOp: ReturnType<ReturnType<typeof storage.getState>['beginSessionArchive']> = null;
            await act(async () => {
                archiveOp = storage.getState().beginSessionArchive({ serverId: homeA, sessionId: 's-10' });
            });
            expect(archiveOp).not.toBeNull();
            expect(readSpy.mock.calls.length).toBe(1);
            expect(totalRowCommits()).toBe(1);
            expect(rowCommits.get('s-10')).toBe(1);
            expect(discussionCommits).toBe(0);
            expect(latestRowById.get('s-10')?.archiving).toBe(true);

            resetCounts();
            readSpy.mockClear();
            await act(async () => {
                storage.getState().finishSessionArchive(archiveOp!);
            });
            expect(readSpy.mock.calls.length).toBe(1);
            expect(totalRowCommits()).toBe(1);
            expect(rowCommits.get('s-10')).toBe(1);
            expect(latestRowById.get('s-10')?.archiving).toBeUndefined();

            // 5. Covered pane: while inactive, changes cause 0 selector entries and 0 commits;
            // on resume, only changed row s-20 commits with exact row + archive state.
            await act(async () => {
                gate.setActive(false);
            });
            resetCounts();
            readSpy.mockClear();
            let coveredArchiveOp: ReturnType<ReturnType<typeof storage.getState>['beginSessionArchive']> = null;
            await act(async () => {
                storage.setState(state => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        [homeA]: {
                            ...state.sessionListRowsByServerId[homeA],
                            's-20': buildRow('s-20', { metadata: { path: '/workspace/s-20', host: 'host', name: 'Updated while covered' } }),
                        },
                    },
                }));
                coveredArchiveOp = storage.getState().beginSessionArchive({ serverId: homeA, sessionId: 's-20' });
            });
            expect(readSpy.mock.calls.length).toBe(0);
            expect(totalRowCommits()).toBe(0);
            expect(discussionCommits).toBe(0);

            resetCounts();
            readSpy.mockClear();
            await act(async () => {
                gate.setActive(true);
            });
            expect(totalRowCommits()).toBe(1);
            expect(rowCommits.get('s-20')).toBe(1);
            expect(latestRowById.get('s-20')?.metadata?.name).toBe('Updated while covered');
            expect(latestRowById.get('s-20')?.archiving).toBe(true);
            if (coveredArchiveOp) {
                await act(async () => { storage.getState().finishSessionArchive(coveredArchiveOp!); });
            }
        } finally {
            readSpy.mockRestore();
            await screen.unmount();
            storage.setState(previous);
        }
    });
});
