import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { readBoardMachineSourceState } from './model/boardEntityBinding';
import { useBoardWidgets } from './model/useBoardContent';
import { InboxSessionRowMenu } from '@/components/inbox/workGroups/InboxSessionRowMenu';
import { ActionOperationRows } from '@/components/inbox/actionOperations/ActionOperationLedger';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { buildWorkBoardWidgetKeyV1, type BoardItemRefV1, type WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { SessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';

const refreshArtifactsByIdsMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/sync/sync', () => ({ sync: { refreshArtifactsByIds: refreshArtifactsByIdsMock } }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const initialState = storage.getState();

afterEach(async () => {
    await standardCleanup();
    storage.setState(initialState, true);
    vi.restoreAllMocks();
});

describe('W60-DISC-REV-P4 Boards, Inbox & Artifacts cost contracts', () => {
    it('reads board machine source states in O(M) rather than O(M^2)', () => {
        const machineCount = 200;
        let idReads = 0;
        const machines: Machine[] = Array.from({ length: machineCount }, (_, i) => {
            const m: Record<string, unknown> = { active: true };
            Object.defineProperty(m, 'id', {
                enumerable: true,
                get() {
                    idReads += 1;
                    return `mach-${i}`;
                },
            });
            return m as unknown as Machine;
        });
        const refs: BoardItemRefV1[] = Array.from({ length: machineCount }, (_, i) => ({
            kind: 'machine' as const,
            qualifiedId: { serverId: 'srv-1', id: `mach-${machineCount - 1 - i}` },
        }));
        const state = {
            machineListByServerId: { 'srv-1': machines },
            machineListStatusByServerId: { 'srv-1': 'idle' as const },
        };

        for (const ref of refs) {
            expect(readBoardMachineSourceState(state, ref)).toBe('ready');
        }
        // O(M): indexing machines once per array reads m.id <= 200 times. O(M^2) reads ~20,100 times!
        expect(idReads).toBeLessThanOrEqual(machineCount * 2);
    });

    it('sorts board widgets in O(W log W + M) without order.indexOf or repeated Zod parses inside comparator', async () => {
        const widgetCount = 120;
        const orderCount = 300;
        const surface = { serverId: 'srv-1', accountId: 'acc-1', owner: { kind: 'workBoard' as const, boardId: 'b-1' } };
        const widgets = Array.from({ length: widgetCount }, (_, i) => ({
            ref: { surface, instanceId: `w-${widgetCount - 1 - i}` },
            instance: { id: `w-${widgetCount - 1 - i}`, definition: { kind: 'builtin', pluginId: 'p', widgetId: 'w' } },
            size: 'medium',
        }));
        const rawOrder = [
            ...Array.from({ length: orderCount - widgetCount }, (_, i) => `other:${i}`),
            ...Array.from({ length: widgetCount }, (_, i) => buildWorkBoardWidgetKeyV1({ surface, instanceId: `w-${i}` })),
        ];
        const itemOrder = rawOrder;
        const board = {
            id: 'b-1',
            name: 'Board',
            source: { picked: [], sections: [] },
            positionsByItemRef: {},
            widgets,
            itemOrder,
        } as unknown as WorkBoardV1;

        let sorted: ReturnType<typeof useBoardWidgets> = [];
        function Harness() {
            sorted = useBoardWidgets(board);
            return null;
        }
        let widgetOrderIndexOfCalls = 0;
        const originalIndexOf = Array.prototype.indexOf;
        const indexOfSpy = vi.spyOn(Array.prototype, 'indexOf').mockImplementation(function (this: unknown[], searchElement: unknown, fromIndex?: number) {
            if (typeof searchElement === 'string' && searchElement.includes('w-')) {
                widgetOrderIndexOfCalls += 1;
            }
            return originalIndexOf.call(this, searchElement, fromIndex);
        });
        try {
            await renderScreen(<Harness />);
            expect(sorted).toHaveLength(widgetCount);
            expect(sorted[0]?.ref.instanceId).toBe('w-0');
            // Sorting 120 widgets must NOT call order.indexOf inside the comparator (0 calls vs ~1,400!).
            expect(widgetOrderIndexOfCalls).toBe(0);
        } finally {
            indexOfSpy.mockRestore();
        }
    });

    it('scopes InboxSessionRowMenu attention standing subscriptions to its own session key', async () => {
        const rowCount = 20;
        const settle = vi.fn(async () => {});
        const setReminder = vi.fn(async () => {});
        const sessions: SessionPresentationRecord[] = Array.from({ length: rowCount }, (_, i) => ({
            id: `sess-${i}`,
            serverId: 'srv-1',
        }) as unknown as SessionPresentationRecord);

        let unrelatedReads = 0;
        const initialStandings: Record<string, { remindAt: number | null }> = {};
        for (let i = 0; i < rowCount; i += 1) {
            initialStandings[buildSessionOrganizationSessionKey('srv-1', `sess-${i}`)] = { remindAt: null };
        }
        storage.setState((prev) => ({
            ...prev,
            sessionOrganizationAttentionStandingsBySessionKey: initialStandings as typeof prev.sessionOrganizationAttentionStandingsBySessionKey,
        }));

        await renderScreen(
            <>
                {sessions.map((session) => (
                    <InboxSessionRowMenu
                        key={session.id}
                        session={session}
                        settle={settle}
                        setReminder={setReminder}
                    />
                ))}
            </>,
        );

        const changedKey = buildSessionOrganizationSessionKey('srv-1', 'sess-0');
        const prevMap = storage.getState().sessionOrganizationAttentionStandingsBySessionKey;
        const nextMap: Record<string, unknown> = { ...prevMap, [changedKey]: { remindAt: 123456 } };
        for (let i = 1; i < rowCount; i += 1) {
            const key = buildSessionOrganizationSessionKey('srv-1', `sess-${i}`);
            const val = prevMap[key];
            Object.defineProperty(nextMap, key, {
                enumerable: true,
                configurable: true,
                get() {
                    unrelatedReads += 1;
                    return val;
                },
            });
        }
        markChangedStorageKeys(nextMap, prevMap, [changedKey]);

        await act(async () => {
            storage.setState((prev) => ({
                ...prev,
                sessionOrganizationAttentionStandingsBySessionKey: nextMap as typeof prev.sessionOrganizationAttentionStandingsBySessionKey,
            }));
        });

        // Scoped subscription: only sess-0 wakes; sess-1..sess-19 selectors do NOT run (0 reads vs 19!).
        expect(unrelatedReads).toBe(0);
    });

    it('scopes ActionOperationRow concurrentSessionListCacheByServerId subscription to its own Home', async () => {
        const ops: ActionOperationProjection[] = Array.from({ length: 10 }, (_, i) => ({
            serverId: 'home-a',
            snapshot: ActionOperationSnapshotV1Schema.parse({
                version: 1,
                operationId: `op-${i}`,
                revision: 1,
                actionId: 'projects.prepare',
                state: 'accepted',
                scope: { accountId: 'acc-1', machineId: 'm-1' },
                title: `Op ${i}`,
                createdAt: 1,
                cancellation: 'supported',
            }),
            observation: 'available',
            isUnavailableProjection: false,
            followUpAttention: null,
        }));
        const onOpen = vi.fn();

        await renderScreen(
            <ActionOperationRows operations={ops} onOpenOperation={onOpen} />,
        );

        let homeAReads = 0;
        const prevCache = storage.getState().concurrentSessionListCacheByServerId;
        const nextCache: Record<string, unknown> = {
            ...prevCache,
            'home-b': { listObservation: { phase: 'ready', lastSuccessAt: 100 } },
        };
        const homeAVal = prevCache['home-a'];
        Object.defineProperty(nextCache, 'home-a', {
            enumerable: true,
            configurable: true,
            get() {
                homeAReads += 1;
                return homeAVal;
            },
        });
        markChangedStorageKeys(nextCache, prevCache, ['home-b']);

        await act(async () => {
            storage.setState((prev) => ({
                ...prev,
                concurrentSessionListCacheByServerId: nextCache as typeof prev.concurrentSessionListCacheByServerId,
            }));
        });

        // Updating home-b cache MUST NOT wake home-a ActionOperationRows (0 reads vs 10!).
        expect(homeAReads).toBe(0);
    });

    it('keeps useArtifactTitleProjections hydration stable when callers pass fresh equal artifactIds arrays', async () => {
        const scope = { serverId: 'srv-1', accountId: 'acc-1' };
        storage.setState((prev) => ({
            ...prev,
            profileScope: scope,
            artifacts: {},
        }));
        refreshArtifactsByIdsMock.mockClear();

        function Harness({ tick }: { tick: number }) {
            const ids = ['art-1', 'art-2'];
            void tick;
            useArtifactTitleProjections(scope, ids, true, null);
            return null;
        }

        const screen = await renderScreen(<Harness tick={0} />);
        for (let tick = 1; tick <= 4; tick += 1) {
            await screen.update(<Harness tick={tick} />);
        }
        expect(refreshArtifactsByIdsMock).toHaveBeenCalledTimes(1);
    });
});
