import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import {
    buildOlderSessionIntrinsicScreening,
    OLDER_SESSION_AGE_MS,
    projectOlderSessionRows,
} from '@/sync/domains/session/listing/nestSessionListReports';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { VisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import {
    useSessionListAttentionInteractionOwner,
    useSessionListOlderRows,
} from './useSessionListAttentionInteraction';
import { useSessionListVirtualizedProjection } from './useSessionListVirtualizedProjection';
import { useSessionListRenderModels } from './useSessionListRenderModels';

const DAY_MS = 24 * 60 * 60 * 1_000;

function buildHeavySessionListItems(count: number, serverId = 'home'): SessionListIndexItem[] {
    const items: SessionListIndexItem[] = [
        { type: 'header', headerKind: 'project', groupKey: 'project:main', title: 'Main' } as SessionListIndexItem,
    ];
    for (let i = 0; i < count; i += 1) {
        items.push({
            type: 'session',
            sessionId: `s-${i}`,
            serverId,
            groupKey: 'project:main',
        });
    }
    return items;
}

describe('Heavy Session List O(1) active-session switch contracts', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('reuses the exact empty Map reference in projectOlderSessionRows when no group qualifies', () => {
        const items = buildHeavySessionListItems(120);
        const nowMs = 10 * DAY_MS;
        const first = projectOlderSessionRows({
            items,
            nowMs,
            readFacts: () => ({
                settledAt: nowMs - 1_000,
                lastFocusedAt: null,
                active: false,
                needsYou: false,
                selected: false,
            }),
        });
        const second = projectOlderSessionRows({
            items,
            nowMs: nowMs + 1_000,
            readFacts: () => ({
                settledAt: nowMs - 1_000,
                lastFocusedAt: null,
                active: false,
                needsYou: false,
                selected: false,
            }),
        });
        expect(first.size).toBe(0);
        expect(second).toBe(first);
    });

    it('preserves olderRows Map reference and virtualizedProjection output across active-session switches on 120 sessions', async () => {
        const items = buildHeavySessionListItems(120);
        const nowMs = 10 * DAY_MS;
        const expandedOlderGroups = new Set<string>();
        const hook = await renderHook(
            ({ selectedSessionId }: { selectedSessionId: string }) => {
                const controller = useSessionListAttentionInteractionOwner();
                const olderInput = React.useMemo(() => ({
                    items,
                    nowMs,
                    readFacts: (item: Extract<SessionListIndexItem, { type: 'session' }>) => ({
                        // Sessions s-0..s-9 are recent; s-10..s-119 are >24h old.
                        settledAt: Number(item.sessionId.slice(2)) < 10 ? nowMs - 1_000 : nowMs - 3 * DAY_MS,
                        lastFocusedAt: null,
                        active: Number(item.sessionId.slice(2)) < 10,
                        needsYou: false,
                        selected: item.sessionId === selectedSessionId,
                    }),
                }), [selectedSessionId]);
                const olderRows = useSessionListOlderRows(controller, olderInput, true);
                const virtualized = useSessionListVirtualizedProjection({
                    renderedListItems: items, scopeListItems: items,
                    olderRows,
                    expandedOlderGroups,
                    isSidebar: true,
                    showSessionSections: false,
                });
                return { olderRows, virtualized };
            },
            { initialProps: { selectedSessionId: 's-0' } },
        );

        const initial = hook.getCurrent();
        expect(initial.olderRows?.get('project:main')?.rows).toHaveLength(110);

        // Switch between two recent/active sessions — older-row membership is unchanged!
        await hook.rerender({ selectedSessionId: 's-1' });
        const afterRecentSwitch = hook.getCurrent();
        expect(afterRecentSwitch.olderRows).toBe(initial.olderRows);
        expect(afterRecentSwitch.virtualized).toBe(initial.virtualized);
        expect(afterRecentSwitch.virtualized.nodes).toBe(initial.virtualized.nodes);

        // Selecting an older-folded session MUST still immediately reveal it!
        await hook.rerender({ selectedSessionId: 's-50' });
        const afterOlderSwitch = hook.getCurrent();
        expect(afterOlderSwitch.olderRows).not.toBe(initial.olderRows);
        expect(afterOlderSwitch.olderRows?.get('project:main')?.rows.some((r) => r.sessionId === 's-50')).toBe(false);
        expect(afterOlderSwitch.olderRows?.get('project:main')?.rows).toHaveLength(109);
    });

    it('keeps renderModels, rowViewModels, and selectionScopeRowViewModels reference-identical on session switch in deferred mode', async () => {
        const items = buildHeavySessionListItems(120, 'srv-switch');
        const sessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
        for (let i = 0; i < 120; i += 1) {
            const session = createSessionFixture({ id: `s-${i}`, serverId: 'srv-switch', active: i < 10 });
            sessions[session.id] = session;
        }
        await act(async () => {
            storage.setState({ sessions: { ...storage.getState().sessions, ...sessions } });
        });

        const paneState = {
            visibleSessionListIndex: items,
            summary: { sessionCount: 120 },
            filterResult: null,
            filterMatchedEntityIds: null,
            filterAttentionSupplementEntityIds: null,
        } as unknown as VisibleSessionListPaneState;
        const collapsedGroupKeys = Object.freeze({});
        const workspaceLabels = Object.freeze({});
        const workspaceRefs: readonly never[] = Object.freeze([]);
        const pinnedKeySet = new Set<string>();
        const sessionTags = Object.freeze({});
        const machineDisplayById = Object.freeze({});

        const hook = await renderHook(
            ({ selectedSessionId }: { selectedSessionId: string }) => useSessionListRenderModels({
                paneState,
                collapsedGroupKeys,
                machineDisplayById,
                workspaceLabels,
                workspaceRefs,
                pinnedKeySet,
                sessionTags,
                selectedSessionId,
                selectedSessionServerId: 'srv-switch',
                showServerBadge: false,
                showPinnedServerBadge: false,
                rowSubscriptionKeys: null,
                clocksActive: false,
                rowViewModelMode: 'deferred',
            }),
            { initialProps: { selectedSessionId: 's-0' } },
        );

        const before = hook.getCurrent();
        expect(before.rowViewModels).toHaveLength(121);

        await hook.rerender({ selectedSessionId: 's-1' });
        const after = hook.getCurrent();
        expect(after.rowViewModels).toBe(before.rowViewModels);
        expect(after.selectionScopeRowViewModels).toBe(before.selectionScopeRowViewModels);
        expect(after).toBe(before);
    });

    it('screens intrinsic older candidates independently of selection and skips status evaluation for recent/active rows', () => {
        const items = buildHeavySessionListItems(120);
        const nowMs = 10 * DAY_MS;
        let expensiveStatusCalls = 0;

        // 116 recent/active sessions + 4 older settled sessions (s-116..s-119)
        const screening = buildOlderSessionIntrinsicScreening({
            items,
            nowMs,
            readIntrinsicFacts: (item, evalNowMs) => {
                const idx = Number(item.sessionId.slice(2));
                if (idx < 60) return { kind: 'excluded' }; // active
                const settledAt = idx < 116 ? evalNowMs - 60_000 : evalNowMs - 2 * DAY_MS;
                if (settledAt + OLDER_SESSION_AGE_MS > evalNowMs) return { kind: 'too_recent', settledAt };
                expensiveStatusCalls += 1;
                return { kind: 'eligible', settledAt };
            },
        });

        expect(expensiveStatusCalls).toBe(4);
        expect(screening.eligibleItems).toHaveLength(4);
        expect(screening.earliestFutureEligibilityMs).toBe(nowMs - 60_000 + OLDER_SESSION_AGE_MS);

        // Switching selection across recent sessions only checks the 4 pre-screened items with 0 status calls.
        let readFactsCalls = 0;
        const projected = projectOlderSessionRows({
            items: screening.eligibleItems,
            nowMs,
            readFacts: (item) => {
                readFactsCalls += 1;
                return {
                    settledAt: screening.settledAtByNodeId.get(buildSessionListIndexNodeId(item)) ?? null,
                    lastFocusedAt: null,
                    active: false,
                    needsYou: false,
                    selected: item.sessionId === 's-116',
                };
            },
        });
        expect(readFactsCalls).toBe(4);
        expect(expensiveStatusCalls).toBe(4);
        expect(projected.get('project:main')?.rows.map((r) => r.sessionId)).toEqual(['s-117', 's-118', 's-119']);
    });
});
