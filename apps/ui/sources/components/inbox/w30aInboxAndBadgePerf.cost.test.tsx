import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { createStorageStoreMock } from '@/dev/testkit/mocks/storage';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { StorageState } from '@/sync/store/types';
import * as deliveryPlanModule from '@/activity/delivery/resolveActivityAttentionDeliveryPlan';
import { createLocalActivityBadgeSnapshotSelector } from '@/activity/badges/createLocalActivityBadgeSnapshotSelector';
import { buildInboxItems, type InboxItemsInput } from './inboxItems';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { deriveInboxSnoozedSessions, deriveInboxStalledSessions } from '@/hooks/inbox/useInboxWorkProjection';

function makeSession(id: string, updatedAt = 1_000): Session {
    return {
        id,
        serverId: 'server-1',
        seq: 1,
        createdAt: 1_000,
        updatedAt,
        active: true,
        activeAt: updatedAt,
        metadata: { path: `/repo/${id}`, name: `Session ${id}` },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        pendingCount: 0,
    } as unknown as Session;
}

describe('W30-A UI Inbox Projection & Activity Badge Selector Cost Contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('reconciles 50 unchanged Inbox items with 0 JSON.stringify calls and preserves exact item identities', () => {
        const readySessions = Array.from({ length: 50 }, (_, idx) => {
            const session = makeSession(`sess-${idx}`, 2_000 + idx);
            return {
                sessionId: session.id,
                serverId: 'server-1',
                address: { serverId: 'server-1', sessionId: session.id },
                title: `Session ${idx}`,
                subtitle: 'main',
                session,
                lastTurnCompletedAt: 2_000 + idx,
                attentionState: 'ready',
                reasons: { hasBlockedPendingDelivery: false },
                personalAttention: { needsAttention: false, reasons: [] },
                workStatus: { tone: 'neutral', word: 'Ready', attentionType: null },
                awareness: { operational: { reasons: [] } },
            };
        });

        const input = {
            workGroups: [],
            sessionPresentation: {
                sessionsNeedingAttention: [],
                readySessions,
            },
            workflowServerId: 'server-1',
            accountServerId: 'server-1',
            notices: [],
            isRecordingVisible: () => true,
        } as unknown as InboxItemsInput;

        const first = buildInboxItems(input);
        expect(first).toHaveLength(50);

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const second = buildInboxItems(input, first);

        expect(second).toBe(first);
        // 50 unchanged items must require 0 JSON.stringify calls (was up to 600!).
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });

    it('caches badge policy model across 20 store commits within the same policy window and short-circuits hasLocalActivitySource', () => {
        const planSpy = vi.spyOn(deliveryPlanModule, 'resolveActivityAttentionDeliveryPlan');
        const accountSettings = accountSettingsParse({});
        const selector = createLocalActivityBadgeSnapshotSelector({
            accountSettingsByServerId: {
                'server-1': accountSettings,
                'server-2': accountSettings,
                'server-3': accountSettings,
            },
            friendRequestCount: 0,
            hasNonNumericInboxAttention: false,
            localSettings: localSettingsDefaults,
        });

        const sessionIndexByServerId = {
            'server-1': Array.from({ length: 200 }, (_, i) => ({ type: 'session' as const, sessionId: `s-${i}` })),
            'server-2': Array.from({ length: 200 }, (_, i) => ({ type: 'session' as const, sessionId: `t-${i}` })),
        };

        const keysSpy = vi.spyOn(Object, 'keys');
        let lastSnapshot = null;
        for (let tick = 0; tick < 20; tick += 1) {
            const state: StorageState = createStorageStoreMock({
                sessions: { 's-0': makeSession('s-0', 5_000 + tick) },
                sessionListRowsByServerId: {},
                ordinarySessionListMembershipByServerId: { 'server-1': ['s-0'] },
                sessionListIndexByServerId: sessionIndexByServerId as unknown as StorageState['sessionListIndexByServerId'],
                concurrentSessionListCacheByServerId: {},
                sessionMessages: {},
                isDataReady: true,
                profileScope: { serverId: 'server-1', accountId: 'acc-1' },
            }).getState();
            lastSnapshot = selector(state);
        }

        expect(lastSnapshot).not.toBeNull();
        // 3 Homes * 3 event kinds = 9 plan resolutions once, NOT 20 * 9 = 180!
        expect(planSpy).toHaveBeenCalledTimes(9);
        // sessionIndexByServerId should not be scanned by hasLocalActivitySource when state.sessions is non-empty.
        const indexKeyScans = keysSpy.mock.calls.filter(([arg]) => arg === sessionIndexByServerId);
        expect(indexKeyScans.length).toBe(0);
    });

    it('derives snoozed & stalled sessions in O(standings) with stable empty/unchanged identity across 200-session store updates', () => {
        const sessionsById: Record<string, Session> = {};
        for (let i = 0; i < 200; i += 1) {
            sessionsById[`sess-${i}`] = makeSession(`sess-${i}`, 10_000 + i);
        }

        const valuesSpy = vi.spyOn(Object, 'values');
        const snoozed1 = deriveInboxSnoozedSessions(sessionsById, {}, 20_000, undefined);
        const snoozed2 = deriveInboxSnoozedSessions({ ...sessionsById, 'sess-0': makeSession('sess-0', 99_999) }, {}, 20_000, snoozed1);
        expect(snoozed1).toBe(snoozed2);
        expect(snoozed1).toHaveLength(0);
        // Empty standings must not call Object.values(sessionsById) at all.
        expect(valuesSpy.mock.calls.filter(([arg]) => arg === sessionsById)).toHaveLength(0);

        // With 1 snoozed standing out of 200 sessions, snoozed retains exact array identity across unrelated updates
        const standings = {
            [buildSessionOrganizationSessionKey('server-1', 'sess-42')]: { sessionId: 'sess-42', standing: true, remindAt: 99_999_999, updatedAt: 1 },
        };
        const withSnooze1 = deriveInboxSnoozedSessions(sessionsById, standings, 20_000, snoozed1);
        expect(withSnooze1).toHaveLength(1);
        expect(withSnooze1[0]?.session.id).toBe('sess-42');
        const withSnooze2 = deriveInboxSnoozedSessions(
            { ...sessionsById, 'sess-0': makeSession('sess-0', 88_888) },
            standings,
            20_000,
            withSnooze1,
        );
        // Unrelated session update keeps exact array identity so downstream workGroups memo does not rebuild.
        expect(withSnooze2).toBe(withSnooze1);

        // Stalled sessions keep identity across unrelated updates when stalled list is unchanged.
        const stalled1 = deriveInboxStalledSessions(sessionsById, 20_000, undefined);
        const stalled2 = deriveInboxStalledSessions(
            { ...sessionsById, 'sess-0': makeSession('sess-0', 88_888) },
            20_000,
            stalled1,
        );
        expect(stalled2).toBe(stalled1);

        // Sanity: workGroups retains identity when fed stable inputs
        const groups1 = buildInboxWorkGroups({
            sessionEntries: [],
            workflowRuns: [],
            automationRuns: [],
            automationServerId: null,
            openApprovals: [],
            stalledSessions: stalled1,
            landings: [],
            snoozed: withSnooze1,
            resolveSession: (id) => sessionsById[id] ?? null,
            resolveOriginRunId: () => null,
        });
        const groups2 = buildInboxWorkGroups({
            sessionEntries: [],
            workflowRuns: [],
            automationRuns: [],
            automationServerId: null,
            openApprovals: [],
            stalledSessions: stalled2,
            landings: [],
            snoozed: withSnooze2,
            resolveSession: (id) => sessionsById[id] ?? null,
            resolveOriginRunId: () => null,
        }, groups1);
        expect(groups2).toBe(groups1);
    });
});
