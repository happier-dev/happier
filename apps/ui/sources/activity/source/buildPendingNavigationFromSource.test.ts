import { describe, expect, it } from 'vitest';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { resolveSessionPersonalAttentionForViewer } from '@/sync/domains/session/readState/sessionViewerAttention';
import { buildInboxSessionPresentation } from '../presentation/buildInboxSessionPresentation';
import { buildActivityOverviewFromSource, buildActivityOverviewSummaryFromSource } from './buildActivityOverviewFromSource';
import { createActivityRequestMachineReachabilitySelector } from './activityRequestMachineReachability';
import { storage } from '@/sync/domains/state/storageStore';
import type { ActivityAttentionSource } from './activityAttentionSourceTypes';
import { buildPendingNavigationFromSource, isPendingNavigationRequestAnswerable, selectPendingNavigationTarget } from './buildPendingNavigationFromSource';

describe('pending navigation projection', () => {
    it('counts another pending session from an archived destination and clears it when the request settles', () => {
        const archived = createSessionFixture({ id: 'archived', serverId: 'a', archivedAt: 15 });
        const pending = createSessionFixture({ id: 'pending', serverId: 'a', active: true,
            agentState: { requests: { approval: { tool: 'Bash', arguments: {}, createdAt: 10 } } } });
        let source: ActivityAttentionSource = { isDataReady: true, sessionsById: { archived, pending },
            sessionListRowsByServerId: { a: Object.fromEntries([archived, pending].map(s => [s.id, buildSessionListRenderableFromSession(s)])) },
            ordinarySessionListMembershipByServerId: { a: ['archived', 'pending'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {}, activeServerId: 'a' };
        const read = () => buildPendingNavigationFromSource({ source, nowMs: 20,
            excluding: { serverId: 'a', sessionId: 'archived' } }).map(candidate => candidate.address.sessionId);
        expect(read()).toEqual(['pending']);
        const settled = createSessionFixture({ ...pending, agentState: { requests: {} } });
        source = { ...source, sessionsById: { archived, pending: settled },
            sessionListRowsByServerId: { a: { archived: buildSessionListRenderableFromSession(archived),
                pending: buildSessionListRenderableFromSession(settled) } } };
        expect(read()).toEqual([]);
    });

    it('excludes inactive native dialogs from the summary count while retaining Action approval grants', () => {
        const inactive = createSessionFixture({ id: 'inactive', serverId: 'a', active: false,
            agentState: { requests: { dialog: { tool: 'AskUserQuestion', kind: 'user_action',
                source: 'claude_unified_terminal_dialog_choice', arguments: {}, createdAt: 10 } } } });
        expect(isPendingNavigationRequestAnswerable(inactive, { kind: 'user_action', source: 'claude_unified_terminal_dialog_choice' })).toBe(false);
        expect(isPendingNavigationRequestAnswerable(inactive, { kind: 'user_action', source: 'happier_action' })).toBe(true);
        const source: ActivityAttentionSource = { isDataReady: true, sessionsById: { inactive },
            sessionListRowsByServerId: { a: { inactive: buildSessionListRenderableFromSession(inactive) } },
            ordinarySessionListMembershipByServerId: { a: ['inactive'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {}, activeServerId: 'a' };
        expect(buildPendingNavigationFromSource({ source, nowMs: 20 })).toEqual([]);
    });
    it('offers the same Home question in the Inbox and Next while the publisher Machine is away', () => {
        const base = createSessionFixture({ id: 'held', serverId: 'home', active: false });
        const session = createSessionFixture({
            ...base,
            metadata: { ...base.metadata!, machineId: 'computer' },
            latestTurnId: 'turn-open',
            agentState: { requests: { question: {
                tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 10, turnId: 'turn-open',
            } } },
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: { follows: false, notificationLevel: null },
                notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' },
            },
        });
        const machine = createAnsweredMachineFixture({ id: 'computer', active: false });
        const other = createAnsweredMachineFixture({ id: 'computer', active: true });
        const source: ActivityAttentionSource = {
            isDataReady: true, sessionsById: { held: session }, activeServerId: 'home',
            sessionListRowsByServerId: { home: { held: buildSessionListRenderableFromSession(session) } },
            ordinarySessionListMembershipByServerId: { home: ['held'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
            audienceScopes: new Map([['home', { serverId: 'home', accountId: 'owner' }]]),
        };
        const state = {
            ...storage.getState(),
            machines: {},
            machineListByServerId: { home: [machine], other: [other] },
            machineRecordsByServerId: { home: { computer: machine }, other: { computer: other } },
        };
        const select = createActivityRequestMachineReachabilitySelector();
        const project = (input: ActivityAttentionSource, nowMs: number): ActivityAttentionSource => ({
            ...input, requestMachineReachability: select(input, state, nowMs),
        });
        expect(buildPendingNavigationFromSource({ source: project(source, 20), nowMs: 20 })).toMatchObject([
            { address: { serverId: 'home', sessionId: 'held' }, waitsFor: 'input' },
        ]);
        const inbox = buildInboxSessionPresentation({ overview: buildActivityOverviewFromSource({ source: project(source, 20), nowMs: 20 }) });
        expect(inbox.sessionsNeedingAttention).toHaveLength(1);
        expect(inbox.sessionsNeedingAttention[0]?.pendingUserActions.map(request => request.id)).toEqual(['question']);
        expect(buildActivityOverviewSummaryFromSource({ source: project(source, 20), nowMs: 20 }).inboxNeedsYouCount).toBe(1);

        publishMachineActivity(machine, { active: true, activeAt: 21 }, []);
        expect(buildPendingNavigationFromSource({ source: project(source, 21), nowMs: 21 })).toEqual([]);
        const returning = buildInboxSessionPresentation({ overview: buildActivityOverviewFromSource({ source: project(source, 21), nowMs: 21 }) });
        expect(returning.sessionsNeedingAttention.flatMap(entry => entry.pendingUserActions)).toEqual([]);

        const refreshed = createSessionFixture({ ...session, viewer: {
            ...session.viewer!,
            attention: { ...session.viewer!.attention, needsAttention: false, reasons: [], primary: null },
        } });
        const refreshedSource = { ...source, sessionsById: { held: refreshed },
            sessionListRowsByServerId: { home: { held: buildSessionListRenderableFromSession(refreshed) } },
        };
        expect(buildInboxSessionPresentation({ overview: buildActivityOverviewFromSource({ source: project(refreshedSource, 21), nowMs: 21 }) })
            .sessionsNeedingAttention).toEqual([]);
        expect(buildActivityOverviewSummaryFromSource({ source: project(refreshedSource, 21), nowMs: 21 }).inboxNeedsYouCount).toBe(0);
    });

    it('keeps the question of a lost process in Inbox, Needs you, Next and the Session list while its computer is on', () => {
        const base = createSessionFixture({ id: 'lost', serverId: 'home', active: false });
        const lost = createSessionFixture({ ...base,
            metadata: { ...base.metadata!, machineId: 'computer' },
            latestTurnId: 'turn-lost', latestTurnStatus: 'failed',
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'session_host_lost', source: 'stream_error', occurredAt: 15 },
            pendingUserActionRequestCount: 1,
            agentState: { requests: { question: {
                tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 10, turnId: 'turn-lost',
            } } },
            viewer: {
                latestFailureSeq: null, readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: { follows: false, notificationLevel: null }, notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' },
            },
        });
        const machine = createAnsweredMachineFixture({ id: 'computer', active: true });
        const row = buildSessionListRenderableFromSession(lost);
        const source: ActivityAttentionSource = { isDataReady: true, sessionsById: { lost }, activeServerId: 'home',
            sessionListRowsByServerId: { home: { lost: row } }, ordinarySessionListMembershipByServerId: { home: ['lost'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
            audienceScopes: new Map([['home', { serverId: 'home', accountId: 'owner' }]]),
        };
        const state = { ...storage.getState(), machines: {}, machineListByServerId: { home: [machine] },
            machineRecordsByServerId: { home: { computer: machine } } };
        const projected = { ...source, requestMachineReachability: createActivityRequestMachineReachabilitySelector()(source, state, 20) };
        expect.soft(buildPendingNavigationFromSource({ source: projected, nowMs: 20 })).toMatchObject([
            { address: { serverId: 'home', sessionId: 'lost' }, waitsFor: 'input' },
        ]);
        expect.soft(buildActivityOverviewSummaryFromSource({ source: projected, nowMs: 20 }).inboxNeedsYouCount).toBe(1);
        expect.soft(buildInboxSessionPresentation({ overview: buildActivityOverviewFromSource({ source: projected, nowMs: 20 }) })
            .sessionsNeedingAttention).toHaveLength(1);
        expect.soft(resolveSessionPersonalAttentionForViewer(row, 20).reasons).toEqual(['user_action_required']);

        // A list row whose requests aren't loaded can't say what is open; the Home did.
        const unread = createSessionFixture({ ...lost, pendingPermissionRequestCount: 0, agentState: null });
        const unreadRow = buildSessionListRenderableFromSession(unread);
        const loadedSessionStates: ActivityAttentionSource['sessionsById'][] = [{}, { lost: unread }];
        for (const sessionsById of loadedSessionStates) {
            const unreadSource = { ...projected, sessionsById, sessionListRowsByServerId: { home: { lost: unreadRow } } };
            expect.soft(buildPendingNavigationFromSource({ source: unreadSource, nowMs: 20 })).toHaveLength(1);
            expect.soft(buildActivityOverviewSummaryFromSource({ source: unreadSource, nowMs: 20 }).inboxNeedsYouCount).toBe(1);
        }

        // Withdrawn, passed up or answered elsewhere: the count can say so before this person's own attention does.
        const settled = createSessionFixture({ ...lost, pendingUserActionRequestCount: 0, agentState: { requests: {} } });
        const settledRow = buildSessionListRenderableFromSession(settled);
        const settledSource = { ...projected, sessionsById: { lost: settled }, sessionListRowsByServerId: { home: { lost: settledRow } } };
        expect.soft(buildPendingNavigationFromSource({ source: settledSource, nowMs: 20 })).toEqual([]);
        expect.soft(buildActivityOverviewSummaryFromSource({ source: settledSource, nowMs: 20 }).inboxNeedsYouCount).toBe(0);
        expect(resolveSessionPersonalAttentionForViewer(settledRow, 20).reasons).toEqual([]);
    });

    it('clears stale Home request reasons from Inbox, Needs you and Next after an inactive Session is stopped', () => {
        const base = createSessionFixture({ id: 'stopped', serverId: 'home', active: false });
        const stopped = createSessionFixture({ ...base,
            metadata: { ...base.metadata!, machineId: 'computer',
                sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 15 },
            },
            agentState: { requests: {
                permission: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: 10 },
                question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 11 },
            } },
            viewer: {
                latestFailureSeq: null, readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: { follows: false, notificationLevel: null }, notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['permission_required', 'user_action_required'],
                    primary: 'permission_required', presentation: 'full' },
            },
        });
        const source: ActivityAttentionSource = { isDataReady: true, sessionsById: { stopped }, activeServerId: 'home',
            sessionListRowsByServerId: { home: { stopped: buildSessionListRenderableFromSession(stopped) } },
            ordinarySessionListMembershipByServerId: { home: ['stopped'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
        };
        const overview = buildActivityOverviewFromSource({ source, nowMs: 20 });
        expect.soft(buildInboxSessionPresentation({ overview }).sessionsNeedingAttention).toEqual([]);
        expect.soft(buildActivityOverviewSummaryFromSource({ source, nowMs: 20 }).inboxNeedsYouCount).toBe(0);
        expect(buildPendingNavigationFromSource({ source, nowMs: 20 })).toEqual([]);
    });

    it('uses the actual answer grant for Action confirmations rather than the question input grant', () => {
        const editor = createSessionFixture({ active: true,
            access: createSessionAccessFixture('edit', { submitAgentInput: true, approveRuntimePermissions: false }),
        });
        const question = { id: 'question', tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: {}, createdAt: 10 };
        const confirmation = { ...question, id: 'confirmation', tool: 'Happier Action confirmation', source: 'happier_action' };
        expect(isPendingNavigationRequestAnswerable(editor, question)).toBe(true);
        expect(isPendingNavigationRequestAnswerable(editor, confirmation)).toBe(false);
    });
    it('counts distinct other answerable sessions in their exact Home, excluding delivery and read-only attention', () => {
        const current = createSessionFixture({ id: 'same', serverId: 'a', active: true, agentState: {
            requests: { question: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 10 } },
        } });
        const other = createSessionFixture({ ...current, serverId: 'b' });
        const delivery = createSessionFixture({ id: 'delivery', serverId: 'a', pendingBlockedCount: 1 });
        const readOnly = createSessionFixture({ ...current, id: 'read-only', access: {
            ...current.access!, capabilities: { ...current.access!.capabilities, approveRuntimePermissions: false, submitAgentInput: false },
        } });
        const source: ActivityAttentionSource = {
            isDataReady: true,
            sessionsById: { same: current, delivery, 'read-only': readOnly },
            sessionListRowsByServerId: {
                a: Object.fromEntries([current, delivery, readOnly].map((s) => [s.id, buildSessionListRenderableFromSession(s)])),
                b: { same: buildSessionListRenderableFromSession(other) },
            },
            ordinarySessionListMembershipByServerId: { a: ['same', 'delivery', 'read-only'], b: ['same'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
            activeServerId: 'a',
        };
        expect(buildPendingNavigationFromSource({ source, nowMs: 20, excluding: { serverId: 'a', sessionId: 'same' } })
            .map((c) => c.address)).toEqual([{ serverId: 'b', sessionId: 'same' }]);
    });

    it('selects approvals first, then uses age with stable scoped ties and unknown times last', () => {
        const requests = [
            { address: { serverId: 'a', sessionId: 'newer' }, requestId: 'permission', requestKind: 'permission' as const, requestClass: 'approval' as const, createdAt: 200 },
            { address: { serverId: 'b', sessionId: 'older' }, requestId: 'question', requestKind: 'user_action' as const, requestClass: 'wait' as const, createdAt: 100 },
            { address: { serverId: 'a', sessionId: 'unknown' }, requestId: 'unknown', requestKind: 'user_action' as const, requestClass: 'wait' as const, createdAt: null },
        ];
        expect(selectPendingNavigationTarget(requests)?.address).toEqual({ serverId: 'a', sessionId: 'newer' });
        expect(selectPendingNavigationTarget(requests.slice(1), 'oldest')?.address).toEqual({ serverId: 'b', sessionId: 'older' });
        const sameRequest = requests[1]!;
        const ties = [
            { ...sameRequest, address: { serverId: 'b', sessionId: 'same' } },
            { ...sameRequest, address: { serverId: 'a', sessionId: 'same' } },
        ];
        expect(selectPendingNavigationTarget(ties)?.address).toEqual({ serverId: 'a', sessionId: 'same' });
        expect(selectPendingNavigationTarget([...ties].reverse())?.address).toEqual({ serverId: 'a', sessionId: 'same' });
        expect(selectPendingNavigationTarget([])).toBeNull();
    });

    it('excludes status-only locked attention from both counting and navigation', () => {
        const locked = createSessionFixture({ id: 'locked', serverId: 'a', active: true,
            encryptionMode: 'e2ee', encryptedContentAvailability: 'encrypted_access_pending',
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 1 },
                relevance: { relevant: true, reasons: ['owned_by_me'] },
                follow: { follows: false, notificationLevel: null },
                notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'status_only' },
            },
        });
        const source: ActivityAttentionSource = { isDataReady: true, sessionsById: { locked },
            sessionListRowsByServerId: { a: { locked: buildSessionListRenderableFromSession(locked) } }, ordinarySessionListMembershipByServerId: { a: ['locked'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {}, activeServerId: 'a' };
        expect(buildPendingNavigationFromSource({ source, nowMs: 20 })).toEqual([]);
    });

    it('does not count content-unavailable rows as destinations even when retained viewer attention says full', () => {
        const session = createSessionFixture({ id: 'locked', serverId: 'a', active: true,
            encryptionMode: 'e2ee', encryptedContentAvailability: 'encrypted_content_unavailable',
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: 1 },
                relevance: { relevant: true, reasons: ['owned_by_me'] }, follow: { follows: false, notificationLevel: null },
                notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full' },
            },
        });
        const source: ActivityAttentionSource = { isDataReady: true, sessionsById: { locked: session },
            sessionListRowsByServerId: { a: { locked: buildSessionListRenderableFromSession(session) } }, ordinarySessionListMembershipByServerId: { a: ['locked'] },
            sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {}, activeServerId: 'a' };
        expect(buildPendingNavigationFromSource({ source, nowMs: 20 })).toEqual([]);
    });
});
