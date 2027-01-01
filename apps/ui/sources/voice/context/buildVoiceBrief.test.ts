import { describe, expect, it } from 'vitest';
import { createSessionFixture, createSessionOwnerViewerFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { buildActivityOverviewFromCandidates, buildActivityOverviewSnapshot } from '@/activity/attention/buildActivityOverviewSnapshot';
import { buildInboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import type { WorkflowAttentionSource } from '@/hooks/inbox/useWorkflowAttentionSource';
import { buildVoiceBrief as buildBrief, type VoiceBriefSource } from './buildVoiceBrief';
import { createWorkflowRunSummaryFixture, createAutomationRunFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { buildInboxSessionContextLine, buildInboxSessionReasonLine, readInboxSessionNeed } from '@/components/inbox/workGroups/inboxSessionContextLine';
import { t } from '@/text';
import { WorkflowRunPrivateMetadataV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readInboxSessionTitle } from '@/components/inbox/sessionAttention/inboxSessionPrivacy';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionListPresentationSource, readSessionPresentationControl } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { buildInboxItems } from '@/components/inbox/inboxItems';
import { countInboxNeedsYou } from '@/components/inbox/inboxCounts';
import { computeVisibleSessionListIndex } from '@/sync/domains/session/listing/computeVisibleSessionListIndex';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { projectSessionListNeedsYou } from '@/components/sessions/shell/sessionListPaneRetention';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

const EMPTY_WORKFLOW_ATTENTION_SOURCE: WorkflowAttentionSource = { serverId: null, available: false, phase: 'idle', runIds: [], refreshFailed: false,
    knownAt: null, hasMore: false, loadingMore: false, loadMoreFailed: false, retry: async () => {}, loadMore: async () => {} };

/** Most cases vary Inbox content; keep their sidebar input on the actual list producer too. */
function buildVoiceBrief(input: Parameters<typeof buildBrief>[0]) {
    const { inbox } = input;
    if ('needsYouShelf' in inbox) return buildBrief(input);
    const candidates = [...inbox.sessionPresentation.sessionsNeedingAttention.map(entry => entry.candidate), ...inbox.sessionPresentation.readySessions]
        .map(candidate => {
            if (!candidate.address) throw new Error('The sidebar fixture requires a qualified Session address');
            return { ...candidate, address: candidate.address };
        });
    const workflowRuns = inbox.workGroups.flatMap(group => group.items.flatMap(item =>
        item.kind === 'workflow_run' && item.row.summary
            ? [{ serverId: inbox.workflowAttention.serverId ?? 'home-a', summary: item.row.summary }] : []));
    const index = computeVisibleSessionListIndex({
        source: candidates.map(candidate => ({ type: 'session' as const, serverId: candidate.address.serverId, sessionId: candidate.sessionId })),
        resolveSessionRow: (serverId, id) => {
            const candidate = candidates.find(candidate => candidate.sessionId === id && candidate.address.serverId === serverId);
            return candidate ? candidate.presentationSource?.row ?? buildSessionListRenderableFromSession(readSessionPresentationControl(candidate.session)) : null;
        },
        hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
        sessionListAttentionPlacementV1: 'both', attentionPlacement: { mode: 'global' },
        presentation: { enabled: false, presentation: 'grouped' }, nowMs: 1_000,
        workflowRuns, workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'],
            homeServerIds: [...new Set([...candidates.map(candidate => candidate.address.serverId), ...workflowRuns.map(run => run.serverId)])] }),
        viewerAccountIdByServerId: new Map(workflowRuns.map(run => [run.serverId, run.summary.ownerAccountId])),
    });
    return buildBrief({ ...input, inbox: { ...inbox, needsYouShelf: projectSessionListNeedsYou({
        visibleSessionListIndex: index, showLoading: false, filterResult: { matchedCount: candidates.length, coverage: 'complete' },
    }) } });
}

function source(): VoiceBriefSource {
    const candidates = [
        ['failed', 'failed'], ['needs', 'permission_required'], ['ready', 'ready_after_read'],
    ].map(([id, reason]) => buildSessionActivityAttention({
        session: createSessionFixture({ id, serverId: 'home-a', latestTurnStatus: 'completed',
            metadata: { path: '/home/alice/private', host: 'test-host', summary: { text: `${id} /home/alice/private`, updatedAt: 1 } },
            viewer: { latestFailureSeq: null, readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
                relevance: { relevant: true, reasons: ['owned_by_me'] }, follow: { follows: false, notificationLevel: null, includeInVoice: true },
                notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: [reason as 'failed' | 'permission_required' | 'ready_after_read'],
                    primary: reason as 'failed' | 'permission_required' | 'ready_after_read', presentation: 'full' } },
        }), nowMs: 1000,
    }));
    return {
        items: [], openApprovals: [], openUsageNotices: [], actionOperationEntries: [], friendRequests: [],
        source: { isDataReady: true, personalSessionListCoverageComplete: true,
            sessionListHomeObservationByServerId: { 'home-a': { phase: 'ready', lastSuccessAt: 900 } } },
        sessionPresentation: buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates(candidates) }),
        workGroups: [], automationAttentionItems: [], isLoading: false, showCaughtUp: false,
        workflowAttention: EMPTY_WORKFLOW_ATTENTION_SOURCE, automationAttention: EMPTY_WORKFLOW_ATTENTION_SOURCE,
    };
}

/** Keep tests that vary the held Session/Run slices on the real Inbox row producer. */
function buildBriefFromInboxFixture(input: Parameters<typeof buildVoiceBrief>[0]) {
    const { inbox } = input;
    const sessionGroups = buildInboxWorkGroups({ sessionEntries: inbox.sessionPresentation.sessionsNeedingAttention,
        workflowRuns: [], automationRuns: [], automationServerId: null, openApprovals: [], stalledSessions: [], landings: [], snoozed: [],
        resolveSession: () => null, resolveOriginRunId: () => null });
    const workflowServerId = inbox.workflowAttention.serverId ?? 'home-a';
    const runIds = [...new Set([...inbox.workflowAttention.runIds,
        ...inbox.workGroups.flatMap(group => group.items.flatMap(item => item.kind === 'workflow_run' ? [item.runId] : []))])];
    const items = buildInboxItems({ workGroups: [...inbox.workGroups, ...sessionGroups], sessionPresentation: inbox.sessionPresentation,
        workflowServerId, accountServerId: 'home-a', notices: [] });
    return buildVoiceBrief({ ...input, inbox: { ...inbox, items,
        workflowAttention: { ...inbox.workflowAttention, serverId: workflowServerId, runIds } } });
}

describe('Voice brief from the mounted Inbox', () => {
    it('names explicitly requested Brief work independently of automatic updates at Account scale', () => {
        const base = source();
        const original = readSessionPresentationControl(base.sessionPresentation.readySessions[0]!.session);
        const candidates = Array.from({ length: 1000 }, (_, index) => buildSessionActivityAttention({
            session: createSessionFixture({ ...original, id: `brief-${index}`,
                pendingBlockedCount: index < 8 ? 1 : 0,
                metadata: { host: 'test-host', path: '/private/project', summary: { text: index === 0 ? 'Amber' : index === 1 ? 'Silver' : `Work ${index}`, updatedAt: 1 } },
                viewer: { ...original.viewer!, follow: { follows: false, notificationLevel: null, includeInVoice: false },
                    attention: { needsAttention: true, reasons: [index < 8 ? 'pending_blocked' : 'failed'],
                        primary: index < 8 ? 'pending_blocked' : 'failed', presentation: 'full' } },
            }), nowMs: 1000,
        }));
        const inbox = { ...base, sessionPresentation: buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates(candidates) }) };
        const brief = buildBriefFromInboxFixture({ inbox, settings: { voice: { privacy: { shareSessionSummary: true },
            ui: { updates: { activeSession: 'summaries', otherSessions: 'activity' } } } } });
        const context = JSON.parse(brief.context);
        expect(context.counts).toEqual({ needs_you: 8, failed: 992, ready: 0 });
        expect(context.items.filter((item: { category: string }) => item.category === 'needs_you').map((item: { title: string }) => item.title))
            .toEqual(['Amber', 'Silver', ...Array.from({ length: 6 }, (_, index) => `Work ${index + 2}`)]);
        expect(context.remaining).toEqual({ needs_you: 0, failed: 0, ready: 0 });
        console.info(JSON.stringify({ voiceBriefCost: { sourceSessions: candidates.length,
            disclosedItems: context.items.length, contextBytes: new TextEncoder().encode(brief.context).byteLength } }));
        const withheld = JSON.parse(buildBriefFromInboxFixture({ inbox, settings: { voice: { privacy: { shareSessionSummary: false } } } }).context);
        expect(withheld.items).toEqual([]);
        expect(withheld.remaining).toEqual(context.counts);
    });
    it('uses the displayed sidebar membership and total instead of the larger Account Inbox', () => {
        // The sidebar filters three admitted Session requests out of the larger
        // Account Inbox; both projections use their real producers.
        const base = source();
        const original = readSessionPresentationControl(base.sessionPresentation.readySessions[0]!.session);
        const candidates = ([['pending_blocked', 13], ['failed', 29], ['ready_after_read', 49]] as const)
            .flatMap(([reason, count]) => Array.from({ length: count }, (_, index) => buildSessionActivityAttention({
                session: createSessionFixture({ ...original, id: `${reason}-sidebar-${index}`,
                    pendingBlockedCount: reason === 'pending_blocked' ? 1 : 0,
                    viewer: { ...original.viewer!, attention: { needsAttention: true, reasons: [reason], primary: reason, presentation: 'full' } },
                }), nowMs: 1_000,
            })));
        const rows = new Map(candidates.map(candidate => [candidate.session.id, buildSessionListRenderableFromSession(readSessionPresentationControl(candidate.session))]));
        const index = computeVisibleSessionListIndex({
            source: candidates.filter(candidate => !['pending_blocked-sidebar-10', 'pending_blocked-sidebar-11', 'pending_blocked-sidebar-12'].includes(candidate.session.id))
                .map(candidate => ({ type: 'session' as const, serverId: 'home-a', sessionId: candidate.session.id })),
            resolveSessionRow: (_serverId, id) => rows.get(id) ?? null,
            hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
            sessionListAttentionPlacementV1: 'both', attentionPlacement: { mode: 'global' },
            presentation: { enabled: false, presentation: 'grouped' }, nowMs: 1_000,
        })!;
        const header = index.find(item => item.type === 'header' && item.headerKind === 'attention');
        if (!header || header.type !== 'header') throw new Error('The real sidebar producer must admit its Needs you shelf');
        const shelfItems = index.filter((item): item is Extract<SessionListIndexItem, { type: 'session' | 'workflow_run' }> =>
            (item.type === 'session' && item.occurrenceRole === 'needsYou') || (item.type === 'workflow_run' && item.groupKind === 'attention'));
        expect(header.eligibleCount).toBe(10);
        const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates(candidates) });
        const workGroups = buildInboxWorkGroups({ sessionEntries: sessionPresentation.sessionsNeedingAttention,
            workflowRuns: [], automationRuns: [], automationServerId: null, openApprovals: [], stalledSessions: [], landings: [], snoozed: [],
            resolveSession: () => null, resolveOriginRunId: () => null });
        const inbox = { ...base, sessionPresentation, workGroups,
            items: buildInboxItems({ sessionPresentation, workGroups, workflowServerId: 'home-a', accountServerId: 'home-a', notices: [] }),
            needsYouShelf: { count: header.eligibleCount!, items: shelfItems, incomplete: false },
        };
        expect(countInboxNeedsYou(inbox)).toBe(13);
        const brief = buildVoiceBrief({ inbox, settings: {} });
        expect(JSON.parse(brief.context).counts).toEqual({ needs_you: 10, failed: 29, ready: 49 });
        expect(brief.items.filter(item => item.category === 'needs_you').map(item => item.destination)).toEqual(
            shelfItems.flatMap(item => item.type === 'session' ? [{ kind: 'session', address: { serverId: item.serverId, sessionId: item.sessionId } }] : []));
    });
    it('speaks the counted Run and its nested approval, then drops the cleared approval while keeping its step', () => {
        const base = source();
        const summary = createWorkflowRunSummaryFixture({ id: 'release', ownerAccountId: 'owner', startedBy: 'user',
            state: 'running', attentionRequired: true, invocationAttentionRequired: true });
        const run = { ...workflowRunRowFromSummary(summary),
            metadata: WorkflowRunPrivateMetadataV1Schema.parse({ kind: 'available', value: { title: 'Release Run' } }) };
        const brief = (pending: boolean) => {
            const step = createSessionFixture({ id: 'step', serverId: 'home-a', active: true,
                origin: { kind: 'run_step', runId: summary.id },
                metadata: { path: '/Users/tester/project', host: 'tester.local', summary: { text: 'Verify Release', updatedAt: 1 } },
                agentState: { requests: pending ? { check: { tool: 'Bash', kind: 'permission', arguments: { command: 'verify-release' } } } : {} },
                viewer: createSessionViewerFixture({ attention: pending
                    ? { needsAttention: true, reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' }
                    : { needsAttention: false, reasons: [], primary: null, presentation: 'full' } }),
            });
            const index = computeVisibleSessionListIndex({
                source: [{ type: 'session', serverId: 'home-a', sessionId: step.id }],
                resolveSessionRow: () => buildSessionListRenderableFromSession(step),
                hideInactiveSessions: false, pinnedSessionKeysV1: [], sessionListGroupOrderV1: {},
                presentation: { enabled: false, presentation: 'grouped' }, nowMs: 1_000,
                sessionListAttentionPlacementV1: 'top', attentionPlacement: { mode: 'global' },
                workFilter: normalizeSessionListFilterV1({ show: ['sessions', 'runs'], homeServerIds: ['home-a'] }),
                workflowRuns: [{ serverId: 'home-a', summary }], viewerAccountIdByServerId: new Map([['home-a', 'owner']]),
            });
            expect(index?.filter(item => item.type === 'session')).toEqual([
                expect.objectContaining({ sessionId: step.id, groupKind: 'attention', reportsDepth: 1 }),
            ]);
            const shelf = projectSessionListNeedsYou({ visibleSessionListIndex: index, showLoading: false,
                filterResult: { matchedCount: 2, coverage: 'complete' } });
            expect(shelf?.count).toBe(pending ? 2 : 1);
            const candidate = buildSessionActivityAttention({ session: step, nowMs: 1_000 });
            const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates([candidate]) });
            const workGroups = buildInboxWorkGroups({ sessionEntries: sessionPresentation.sessionsNeedingAttention,
                workflowRuns: [run], automationRuns: [], automationServerId: null, openApprovals: [], stalledSessions: [], landings: [], snoozed: [],
                resolveSession: () => candidate.session, resolveOriginRunId: () => step.origin?.runId ?? null });
            return buildBrief({ inbox: { ...base, sessionPresentation, workGroups, needsYouShelf: shelf,
                workflowAttention: { ...base.workflowAttention, serverId: 'home-a', runIds: [summary.id] } },
                settings: { voice: { privacy: { shareSessionSummary: true, sharePermissionRequests: true, shareToolArgs: true } } } });
        };
        const held = JSON.parse(brief(true).context);
        expect(held).toMatchObject({ incomplete: false, counts: { needs_you: 2 }, remaining: { needs_you: 0 } });
        const heldItems = held.items.filter((item: { category: string }) => item.category === 'needs_you');
        expect(heldItems).toHaveLength(2);
        expect(heldItems).toEqual(expect.arrayContaining([
            expect.objectContaining({ title: 'Release Run', count: 1 }),
            expect.objectContaining({ title: 'Verify Release', count: 1, requests: [expect.stringContaining('needs permission')] }),
        ]));
        const cleared = JSON.parse(brief(false).context);
        expect(cleared).toMatchObject({ incomplete: false, counts: { needs_you: 1 }, remaining: { needs_you: 0 } });
        expect(cleared.items.filter((item: { category: string }) => item.category === 'needs_you')).toEqual([
            expect.objectContaining({ title: 'Release Run', count: 1 }),
        ]);
    });

    it('names Account Inbox blocked deliveries even when the Home shelf excludes them', () => {
        const base = source();
        const ready = base.sessionPresentation.readySessions[0]!;
        const session = readSessionPresentationControl(ready.session);
        const blocked = Array.from({ length: 20 }, (_, index) => buildSessionActivityAttention({
            session: createSessionFixture({ ...session, id: `blocked-${index}`, active: false, pendingBlockedCount: 1,
                metadata: { ...session.metadata!, summary: { text: `Queued follow-up ${index + 1}`, updatedAt: 1 } },
                viewer: { ...session.viewer!, attention: { needsAttention: true, reasons: ['pending_blocked', 'unread'],
                    primary: 'pending_blocked', presentation: 'full' } },
            }), nowMs: 1_000,
        }));
        const sessionPresentation = buildInboxSessionPresentation({
            overview: buildActivityOverviewFromCandidates([...blocked, ready]),
        });
        const run = createAutomationRunFixture({ id: 'scheduled-check', state: 'dispatch_failed' });
        const workGroups = buildInboxWorkGroups({ sessionEntries: sessionPresentation.sessionsNeedingAttention,
            workflowRuns: [], automationRuns: [{ ...workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: run.id })),
                automation: run }], automationServerId: 'home-a', openApprovals: [], stalledSessions: [], landings: [], snoozed: [],
            resolveSession: () => null, resolveOriginRunId: () => null });
        const inbox = { ...base, sessionPresentation, workGroups,
            items: buildInboxItems({ sessionPresentation, workGroups, workflowServerId: 'home-a', accountServerId: 'home-a', notices: [] }),
            automationAttentionItems: [{ key: `automation-run:${run.id}`, title: 'Scheduled checks', run,
                route: '/workflows/runs/scheduled-check?target=occurrence&automationId=automation' as const }],
        };
        expect(inbox.items.filter(item => item.focus.kind === 'session' && item.view === 'needs_you')).toHaveLength(20);
        const settings = { voice: { privacy: { shareSessionSummary: true, shareFilePaths: false } } };
        const accountBrief = buildBrief({ inbox, settings });
        expect(JSON.parse(accountBrief.context)).toMatchObject({
            counts: { needs_you: 20, failed: 1, ready: 1 },
            remaining: { needs_you: 0, failed: 0, ready: 0 },
            items: expect.arrayContaining([expect.objectContaining({
                category: 'needs_you', title: 'Queued follow-up 1',
                reason: t('inbox.messageMaybeNotArrived'),
            })]),
        });
        const homeBrief = buildBrief({ inbox: { ...inbox, needsYouShelf: { count: 0, items: [], incomplete: false } }, settings });
        expect(JSON.parse(homeBrief.context).counts).toEqual({ needs_you: 0, failed: 1, ready: 1 });
    });
    it('counts a failed Action once: as failed beside the sidebar, as needing the person in the Account Inbox', () => {
        const base = source();
        const inbox = { ...base, items: [], actionOperationEntries: [{ reason: 'failed' }, { reason: 'unknown' }] as unknown as VoiceBriefSource['actionOperationEntries'] };
        const sidebar = JSON.parse(buildBrief({ inbox: { ...inbox, needsYouShelf: { count: 0, items: [], incomplete: false } }, settings: {} }).context);
        expect(sidebar.counts).toMatchObject({ needs_you: 0, failed: 2 });
        const account = JSON.parse(buildBrief({ inbox, settings: {} }).context);
        expect(account.counts).toMatchObject({ needs_you: 2, failed: 1 });
    });
    it('reports the sidebar total unavailable when its projection is absent rather than using an Account Inbox total', () => {
        const inbox = source();
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, needsYouShelf: null }, settings: {} });
        expect(JSON.parse(brief.context).counts).toEqual({ needs_you: null, failed: 1, ready: 1 });
        expect(brief.items.some(item => item.category === 'needs_you')).toBe(false);
        expect(brief.incomplete).toBe(true);
    });
    it('uses the sidebar display label for Sessions without authored names while retaining exact totals', () => {
        const inbox = source();
        const base = readSessionPresentationControl(inbox.sessionPresentation.readySessions[0]!.session);
        const unnamed = ([['pending_blocked', 13], ['failed', 14]] as const).flatMap(([reason, count]) =>
            Array.from({ length: count }, (_, index) => {
                const session = createSessionFixture({ ...base, id: `${reason}-unnamed-${index}`,
                    metadata: { host: 'test-host', path: '/private/unnamed-work' }, pendingBlockedCount: reason === 'pending_blocked' ? 1 : 0,
                    viewer: { ...base.viewer!, attention: { needsAttention: true, reasons: [reason], primary: reason, presentation: 'full' } },
                });
                const row = buildSessionListRenderableFromSession(session, undefined, [{ id: 'first-message', kind: 'user-text',
                    localId: null, createdAt: 1, text: 'Unapproved first-message display title' }]);
                return buildSessionActivityAttention({ session,
                    presentationSource: createSessionListPresentationSource(row, { baseSession: session }), nowMs: 1_000 });
            }));
        const candidates = [...inbox.sessionPresentation.sessionsNeedingAttention.map(entry => entry.candidate),
            ...inbox.sessionPresentation.readySessions, ...unnamed];
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation:
            buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates(candidates) }) },
            settings: { voice: { privacy: { shareSessionSummary: true, sharePermissionRequests: true } } } });
        const context = JSON.parse(brief.context);
        expect(context.counts).toEqual({ needs_you: 14, failed: 15, ready: 1 });
        expect(context.remaining).toEqual({ needs_you: 0, failed: 0, ready: 0 });
        expect(context.items).toHaveLength(5);
        expect(context.items.every((item: { title?: string }) => Boolean(item.title))).toBe(true);
        expect(brief.items).toHaveLength(30);
        expect(context.items.filter((item: { title: string }) => item.title === unnamed[0]!.title)
            .map((item: { count: number }) => item.count)).toEqual([13, 14]);
        expect(brief.context).not.toContain('/private/unnamed-work');
    });
    it.each([true, false])('shares sidebar fallback labels only when Session summary disclosure allows it (share=%s)', shareSessionSummary => {
        const inbox = source();
        const original = readSessionPresentationControl(inbox.sessionPresentation.readySessions[0]!.session);
        const session = createSessionFixture({ ...original, id: 'fallback-ready', metadata: { host: 'test-host', path: '/home/alice/project' } });
        const candidate = buildSessionActivityAttention({ session, nowMs: 1_000 });
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation:
            buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates([candidate]) }) },
            settings: { voice: { privacy: { shareSessionSummary } } } });
        const context = JSON.parse(brief.context);
        expect(context.counts.ready).toBe(1);
        expect(context.remaining.ready).toBe(shareSessionSummary ? 0 : 1);
        expect(context.items).toEqual(shareSessionSummary ? [{ category: 'ready', title: candidate.title, count: 1 }] : []);
        expect(brief.context).not.toContain('/home/alice/project');
    });
    it.each([false, true])('preserves the sidebar count when the Account Inbox has another unloaded Run (unloaded run=%s)', (unloadedRun) => {
        const base = source();
        const session = readSessionPresentationControl(base.sessionPresentation.readySessions[0]!.session);
        const candidates = ([['pending_blocked', 11], ['manual', 8], ['failed', 31], ['ready_after_read', 45]] as const)
            .flatMap(([reason, count]) => Array.from({ length: count }, (_, index) => buildSessionActivityAttention({
                session: createSessionFixture({ ...session, id: `${reason}-${index}`, pendingBlockedCount: reason === 'pending_blocked' ? 1 : 0,
                    viewer: { ...session.viewer!, attention: { needsAttention: true, reasons: [reason], primary: reason, presentation: 'full' } },
                }), nowMs: 1_000,
            })));
        const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates(candidates) });
        const workGroups = buildInboxWorkGroups({ sessionEntries: sessionPresentation.sessionsNeedingAttention,
            workflowRuns: [], automationRuns: [], automationServerId: null, openApprovals: [], stalledSessions: [], landings: [], snoozed: [],
            resolveSession: () => null, resolveOriginRunId: () => null });
        const inbox = { ...base, sessionPresentation, workGroups,
            workflowAttention: unloadedRun ? { ...base.workflowAttention, serverId: 'home-a', available: true, phase: 'loaded' as const,
                runIds: ['unloaded-run'] } : base.workflowAttention,
            items: buildInboxItems({ sessionPresentation, workGroups, workflowServerId: 'home-a', accountServerId: 'home-a', notices: [] }),
            openApprovals: [], openUsageNotices: [], actionOperationEntries: [], friendRequests: [],
        };
        const accountCount = countInboxNeedsYou(inbox);
        // The Account Inbox includes manually kept Sessions; the sidebar still has its own membership.
        // An unloaded Run does not add a row to either projection.
        expect(accountCount).toBe(11 + 8);
        const brief = buildVoiceBrief({ inbox, settings: {} });
        const context = JSON.parse(brief.context);
        expect(context.counts).toEqual({ needs_you: 11, failed: 31, ready: 45 });
        expect(brief.items).toHaveLength(11 + 31 + 45);
        expect(brief.items.filter(item => item.category === 'needs_you')).toHaveLength(11);
        // The person asked for the Brief and never turned summaries off, so it names the work, without file paths.
        expect(context.items.filter((item: { category: string }) => item.category === 'needs_you'))
            .toEqual([{ category: 'needs_you', title: 'ready <path_redacted>', count: 11 }]);
        expect(context.remaining.needs_you).toBe(0);
        expect(context.incomplete).toBe(false);
        expect(brief.items.filter(item => item.destination.kind === 'session'
            && item.destination.address.sessionId.startsWith('pending_blocked-'))).toHaveLength(11);
        expect(brief.context).not.toContain('pending_blocked-');
        expect(brief.context).not.toContain('/home/alice');
    });
    it.each([undefined, true, false])('carries current delegated-approval guidance (enabled=%s)', (canApproveRequests) => {
        const brief = buildBriefFromInboxFixture({ inbox: source(), settings: { voice: { canApproveRequests } } });
        const guidance: unknown = JSON.parse(brief.context).approval;
        expect(guidance).toEqual(expect.stringContaining(canApproveRequests === false ? 'Voice approvals are off' : 'Voice approvals are enabled'));
        if (canApproveRequests === false) {
            expect(guidance).toEqual(expect.stringContaining('It waits for a tap on its card on the screen'));
            expect(guidance).not.toEqual(expect.stringContaining('Use the canonical request tools to approve or deny'));
        } else {
            expect(guidance).toEqual(expect.stringContaining('Use the canonical request tools to approve or deny'));
        }
    });
    it.each([
        { total: 2, working: 0, needsYou: 0, stalled: 2, finished: 0, attentionPrimary: null },
        { total: 2, working: 0, needsYou: 2, stalled: 0, finished: 0, attentionPrimary: null },
        { total: 6, working: 2, needsYou: 1, stalled: 3, finished: 0, attentionPrimary: null },
    ])('keeps report buckets truthful in the spoken session context: %j', (reports) => {
        const inbox = source();
        const candidates = [...inbox.sessionPresentation.sessionsNeedingAttention.map(entry => entry.candidate),
            ...inbox.sessionPresentation.readySessions].map(candidate => buildSessionActivityAttention({
                session: { ...candidate.session, managedSessions: reports }, nowMs: 1_000,
            }));
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation: buildInboxSessionPresentation({
            overview: buildActivityOverviewFromCandidates(candidates),
        }) }, settings: { voice: { privacy: { shareSessionSummary: true } } } });
        // A finished Session whose reports still work isn't Ready yet, so it waits outside the Brief.
        expect(brief.items.map(item => item.category).sort()).toEqual(reports.working > 0
            ? ['failed', 'needs_you'] : ['failed', 'needs_you', 'ready']);
        for (const item of brief.items) {
            expect(item.subtitle ?? '').not.toContain(t('sessionWork.strip.stillWorking', { count: reports.total }));
            if (reports.working > 0) expect(item.subtitle).toContain(t('sessionWork.strip.stillWorking', { count: reports.working }));
        }
        expect(brief.context).not.toContain(t('sessionWork.strip.stillWorking', { count: reports.total }));
    });
    it.each([true, false])('keeps originless work routes while sharing permitted redacted names (summary=%s)', (shareSessionSummary) => {
        const inbox = source();
        const row = { ...workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'run/a', state: 'waiting_for_review', attentionRequired: true })),
            metadata: WorkflowRunPrivateMetadataV1Schema.parse({ kind: 'available', value: { title: 'Publish release notes' } }) };
        const route = '/workflows/runs/run%2Fb?target=occurrence&automationId=automation' as const;
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox,
            workflowAttention: { ...inbox.workflowAttention, serverId: 'home-b' },
            workGroups: buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
                openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null }),
            automationAttentionItems: [{ key: 'automation:run/b', title: 'Nightly dependency check /home/alice/private', run: createAutomationRunFixture({ id: 'run/b', state: 'dispatch_failed' }), route }] }, settings: { voice: { privacy: { shareSessionSummary, shareFilePaths: false } } } });
        expect(brief.items.find((item) => item.destination.kind === 'workflow')).toMatchObject({ title: 'Publish release notes', destination: { kind: 'workflow', runId: 'run/a' }, route: '/workflows/runs/run%2Fa?serverId=home-b' });
        expect(brief.items.find((item) => item.destination.kind === 'automation')).toMatchObject({ title: 'Nightly dependency check /home/alice/private', destination: { kind: 'automation', route }, route });
        expect(brief.items).toHaveLength(5);
        const spoken = JSON.parse(brief.context).items;
        if (shareSessionSummary) expect(spoken[1]).toEqual({ category: 'needs_you', title: 'Publish release notes', count: 1 });
        else {
            expect(spoken).toEqual([]);
            expect(JSON.parse(brief.context).remaining).toEqual({ needs_you: 2, failed: 2, ready: 1 });
        }
        expect(spoken.find((item: { title?: string }) => item.title?.startsWith('Nightly')))
            .toEqual(shareSessionSummary ? { category: 'failed', title: 'Nightly dependency check <path_redacted>', count: 1 } : undefined);
        expect(brief.context).not.toContain('/home/alice');
        expect(brief.context).not.toContain(route);
    });
    it('uses the Inbox’s readable session identity even when notification previews are status-only', () => {
        const inbox = source();
        const candidates = [...inbox.sessionPresentation.sessionsNeedingAttention.map(entry => entry.candidate),
            ...inbox.sessionPresentation.readySessions].map(candidate => buildSessionActivityAttention({ session: {
                ...candidate.session, viewer: { ...candidate.session.viewer!,
                    attention: { ...candidate.session.viewer!.attention, presentation: 'status_only' as const } },
            }, presentationSource: candidate.presentationSource, nowMs: 1_000 }));
        const sessions = candidates.map(candidate => candidate.session);
        const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates(candidates) });
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation }, settings: { voice: { privacy: { shareSessionSummary: true } } } });
        expect(brief.items).toHaveLength(3);
        for (const session of sessions) {
            const item = brief.items.find(item => item.destination.kind === 'session' && item.destination.address.sessionId === session.id);
            expect(item?.title)
                .toBe(readInboxSessionTitle(session, session.serverId ?? null));
            const candidate = [...sessionPresentation.sessionsNeedingAttention.map(entry => entry.candidate), ...sessionPresentation.readySessions]
                .find(candidate => candidate.sessionId === session.id)!;
            expect(item?.subtitle).toBe(item?.category === 'ready'
                ? buildInboxSessionReasonLine(candidate, { underReadyHeading: true })
                : buildInboxSessionReasonLine(candidate) || t('common.unavailable'));
        }
        // Notification previews do not override the Account's Voice disclosure policy.
        expect(JSON.parse(brief.context).items.map((item: { title?: string }) => item.title)).toEqual([
            'needs <path_redacted>', 'failed <path_redacted>', 'ready <path_redacted>',
        ]);
    });
    it('keeps the sidebar untitled fallback but omits unreadable work without claiming caught up', () => {
        const inbox = source();
        const original = readSessionPresentationControl(inbox.sessionPresentation.readySessions[0]!.session);
        const sessions = [createSessionFixture({ ...original, id: 'locked', encryptionMode: 'e2ee', encryptedContentAvailability: 'encrypted_access_pending', metadata: null }),
            createSessionFixture({ ...original, id: 'unnamed', metadata: null })];
        const row = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'unnamed-run', state: 'interrupted' }));
        const route = '/workflows/runs/unnamed-automation-run?target=occurrence&automationId=automation' as const;
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox,
            sessionPresentation: buildInboxSessionPresentation({ overview: buildActivityOverviewSnapshot({ sessions, nowMs: 1000 }) }),
            workGroups: buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
                openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null }),
            automationAttentionItems: [{ key: 'unnamed-automation-run', run: createAutomationRunFixture(), route }] },
            settings: { voice: { privacy: { shareSessionSummary: true } } } });
        expect(brief.items).toMatchObject([{ category: 'ready', title: t('session.untitled'),
            destination: { kind: 'session', address: { serverId: 'home-a', sessionId: 'unnamed' } } }]);
        expect(JSON.parse(brief.context).items).toEqual([{ category: 'ready', title: t('session.untitled'), count: 1 }]);
        expect(brief.caughtUp).toBe(false);
    });
    it('orders existing attention without losing exact Home destinations or reclassifying ready work', () => {
        const brief = buildBriefFromInboxFixture({ inbox: source(), settings: { voice: { privacy: { shareSessionSummary: true } } } });
        expect(brief.items.map((item) => item.category)).toEqual(['needs_you', 'failed', 'ready']);
        expect(brief.items.map((item) => item.destination)).toEqual([
            { kind: 'session', address: { serverId: 'home-a', sessionId: 'needs' } },
            { kind: 'session', address: { serverId: 'home-a', sessionId: 'failed' } },
            { kind: 'session', address: { serverId: 'home-a', sessionId: 'ready' } },
        ]);
        expect(brief.freshness.sessionHomes).toEqual({ 'home-a': { phase: 'ready', lastSuccessAt: 900 } });
    });

    it('names where a ready session runs beside its title and never repeats its heading as the reason', () => {
        const base = source();
        const ready0 = base.sessionPresentation.readySessions[0]!;
        // The Session context owner's workspace segment (the project the Inbox row names).
        const candidate = { ...ready0, context: { ...ready0.context!, segments: [...(ready0.context?.segments ?? []), { kind: 'workspace' as const, label: 'relay-service' }] } };
        const inbox = { ...base, sessionPresentation: { ...base.sessionPresentation, readySessions: [candidate] } };
        const brief = buildBriefFromInboxFixture({ inbox, settings: { voice: { privacy: { shareSessionSummary: true } } } });
        const ready = brief.items.find((item) => item.category === 'ready')!;
        // The Inbox row says "Unread"; under a "Ready" heading that only repeats it (review D1).
        const need = readInboxSessionNeed(candidate);
        expect(need).toBeTruthy();
        expect(ready.subtitle ?? '').not.toContain(need!);
        expect(ready.place).toBe('relay-service');
        // Drawn beside the name only: speech never carries where the session runs.
        expect(brief.context).not.toContain('relay-service');
    });

    it('says why each session needs the person, never where it runs', () => {
        const inbox = source();
        const brief = buildBriefFromInboxFixture({ inbox, settings: {} });
        const candidates = [
            ...inbox.sessionPresentation.sessionsNeedingAttention.map((entry) => entry.candidate),
            ...inbox.sessionPresentation.readySessions,
        ];
        for (const item of brief.items) {
            const candidate = candidates.find((entry) => item.destination.kind === 'session' && entry.sessionId === item.destination.address.sessionId)!;
            expect(item.subtitle).toBe(item.category === 'ready'
                ? buildInboxSessionReasonLine(candidate, { underReadyHeading: true })
                : buildInboxSessionReasonLine(candidate) || t('common.unavailable'));
            // The Inbox row's "where" (Home, folder) is the context line's job; it is not a reason.
            const place = buildInboxSessionContextLine(candidate, { showHome: true, showNeed: false });
            if (place) expect(item.subtitle ?? '').not.toContain(place);
        }
    });

    // Expected copy is read lazily, after the test locale is active; named readers keep the case table's inference acyclic.
    const expectRunCommand = (): string => t('voiceMoments.briefWantsTo', { action: t('voiceMoments.briefRunCommand', { command: 'yarn test:e2e' }) });
    const expectAccessFile = (): string => t('voiceMoments.briefWantsTo', { action: t('voice.readiness.permissionAccessFile', { path: 'src/index.ts' }) });
    const expectContinueAction = (): string => t('voiceMoments.briefWantsTo', { action: t('voice.readiness.permissionContinueAction') });
    const expectQuestion = (): string => 'Which branch?';
    it.each([
        ['permission', { tool: 'Bash', arguments: { command: 'yarn test:e2e' } }, expectRunCommand],
        ['permission', { tool: 'Edit', arguments: { file_path: 'src/index.ts' } }, expectAccessFile],
        ['permission', { tool: 'WebFetch', arguments: {} }, expectContinueAction],
        ['user_action', { tool: 'AskUserQuestion', arguments: { questions: [{ question: 'Which branch?', header: 'Branch', options: [], multiSelect: false }] } }, expectQuestion],
    ] as const)('leads with what the %s request asks for (%#)', (kind, request, expected) => {
        const inbox = source();
        const sessionsNeedingAttention = inbox.sessionPresentation.sessionsNeedingAttention.map((entry) => entry.candidate.sessionId === 'needs'
            ? { ...entry, requestDetails: undefined, ...(kind === 'permission'
                ? { pendingPermissions: [{ id: 'r1', ...request, kind: 'permission' as const, createdAt: 1 }] }
                : { pendingUserActions: [{ id: 'r1', ...request, kind: 'user_action' as const, createdAt: 1 }] }) }
            : entry);
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation: { ...inbox.sessionPresentation, sessionsNeedingAttention } }, settings: {} });
        const subtitle = brief.items.find((item) => item.destination.kind === 'session' && item.destination.address.sessionId === 'needs')?.subtitle;
        expect(subtitle?.startsWith(expected())).toBe(true);
    });

    it.each([true, false])('shows the readable Inbox request despite notification status-only, with Voice sharing=%s', (sharePermissionRequests) => {
        const inbox = source();
        const original = readSessionPresentationControl(inbox.sessionPresentation.sessionsNeedingAttention.find(entry => entry.candidate.sessionId === 'needs')!.candidate.session);
        // Restart126b's observed Home has 766 waiting rows. Exercise that admitted
        // shape without introducing a competing Brief window or disclosure cap.
        const waitingCount = 766;
        const question = 'Which branch should I publish to /home/alice/private?';
        const candidates = Array.from({ length: waitingCount }, (_, index) => buildSessionActivityAttention({ session: createSessionFixture({
            ...original, id: `waiting-${index}`, active: true, activeAt: 1_000,
            viewer: { ...original.viewer!, attention: { ...original.viewer!.attention,
                reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'status_only' } },
            agentState: { controlledByUser: false, requests: { r1: { tool: 'AskUserQuestion',
                kind: 'user_action', arguments: { questions: [{ question: index === waitingCount - 1 ? 'Resume from the summary?' : question,
                    header: 'Branch', options: [], multiSelect: false }] }, createdAt: 950 } } },
        }), nowMs: 1_000 }));
        const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates(candidates) });
        expect(sessionPresentation.sessionsNeedingAttention).toHaveLength(waitingCount);
        expect(sessionPresentation.sessionsNeedingAttention.every(entry => entry.pendingUserActions.length === 1)).toBe(true);
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation }, settings: { voice: { privacy: {
            sharePermissionRequests, shareToolArgs: true, shareSessionSummary: true,
        } } } });
        expect(brief.items).toHaveLength(waitingCount);
        expect(brief.items.filter(item => item.subtitle === question)).toHaveLength(waitingCount - 1);
        expect(brief.items.filter(item => item.subtitle === 'Resume from the summary?')).toHaveLength(1);
        const spoken: readonly { title?: string; requests?: readonly string[]; count: number }[] = JSON.parse(brief.context).items;
        expect(spoken).toHaveLength(sharePermissionRequests ? 2 : 1);
        expect(spoken.map(item => item.count)).toEqual(sharePermissionRequests ? [waitingCount - 1, 1] : [waitingCount]);
        expect(JSON.parse(brief.context).counts).toEqual({ needs_you: waitingCount, failed: 0, ready: 0 });
        expect(spoken.every(item => item.title === 'needs <path_redacted>')).toBe(true);
        expect(spoken.every(item => (item.requests?.length ?? 0) === (sharePermissionRequests ? 1 : 0))).toBe(true);
        expect(brief.context.includes('Which branch should I publish')).toBe(sharePermissionRequests);
        expect(brief.context).not.toContain('home-a');
        expect(brief.context).not.toContain('waiting-');
        expect(brief.context).not.toContain('/home/alice');
    });

    it('leaves out a question that the lead still holds until it is passed on', () => {
        const inbox = source();
        const ask = (question: string, createdAt: number) => ({
            tool: 'AskUserQuestion', kind: 'user_action' as const, createdAt,
            arguments: { questions: [{ question, header: 'Letter', options: [], multiSelect: false }] },
            questionV1: { mode: 'wait' as const, type: 'decision' as const, lasting: false },
        });
        const briefWith = (handler: Readonly<{ kind: 'session'; sessionId: string }> | Readonly<{ kind: 'person' }>) => {
            const session = createSessionFixture({ id: 'mixed', serverId: 'home-a', active: true, activeAt: 1_000, viewer: undefined,
                metadata: { host: 'test-host', path: '/project', summary: { text: 'Mixed', updatedAt: 1 } },
                pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 2, pendingRequestObservedAt: 1,
                agentState: { controlledByUser: false, requests: { held: ask('Which paper?', 940), own: ask('Which size?', 950) } } });
            const candidate = buildSessionActivityAttention({ session: { ...session, viewer: createSessionOwnerViewerFixture(session) }, nowMs: 1_000 });
            const presentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates([candidate]) });
            const sessionsNeedingAttention = presentation.sessionsNeedingAttention.map(entry => {
                const holder = <T extends { id: string }>(request: T): T => request.id === 'held' ? { ...request, currentHandler: handler } : request;
                return { ...entry, pendingUserActions: entry.pendingUserActions.map(holder),
                    ...(entry.requestDetails ? { requestDetails: { ...entry.requestDetails, userActions: entry.requestDetails.userActions.map(holder) } } : {}) };
            });
            return buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation: { ...presentation, sessionsNeedingAttention } },
                settings: { voice: { privacy: { sharePermissionRequests: true, shareToolArgs: true, shareSessionSummary: true } } } });
        };
        const held = briefWith({ kind: 'session', sessionId: 'lead' });
        expect(held.items[0]?.subtitle).toContain('Which size?');
        expect(held.context).toContain('Which size?');
        expect(held.context).not.toContain('Which paper?');
        const passedOn = briefWith({ kind: 'person' });
        expect(passedOn.items[0]?.subtitle).toContain('Which paper?');
        expect(passedOn.context).toContain('Which paper?');
    });

    it('uses the sidebar label in permission speech for both first-message and authored titles', () => {
        const inbox = source();
        const entry = inbox.sessionPresentation.sessionsNeedingAttention.find(entry => entry.candidate.sessionId === 'needs')!;
        const dictated = 'NOW ASK IT TO CREATE ANOTHER FILE CALLED SECOND NOTES DOT TEXT WITH THE WORD GOOD BY INSIDE';
        const messages = [{ id: 'dictated', kind: 'user-text' as const, localId: null, createdAt: 1, text: dictated }];
        const settings = { voice: { privacy: { shareSessionSummary: true, sharePermissionRequests: true } } };
        const permissionSpeech = (title?: string) => {
            const running = createSessionFixture({ ...readSessionPresentationControl(entry.candidate.session), viewer: undefined,
                active: true, pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: 1,
                agentState: { requests: { r1: { tool: 'Bash', kind: 'permission', arguments: {}, createdAt: 1 } } },
                metadata: { host: 'test-host', path: '/project', ...(title ? { summary: { text: title, updatedAt: 2 } } : {}) },
            });
            const session = { ...running, viewer: createSessionOwnerViewerFixture(running) };
            const row = buildSessionListRenderableFromSession(session, undefined, messages);
            const candidate = buildSessionActivityAttention({ session, presentationSource: createSessionListPresentationSource(row, { baseSession: session }), nowMs: 1_000 });
            const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates([candidate]) });
            const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation }, settings });
            expect(brief.items[0]?.title).toBe(title ?? dictated);
            expect(JSON.parse(brief.context).items[0]?.title).toBe(candidate.title);
            return JSON.parse(brief.context);
        };
        expect(permissionSpeech().items[0]?.title).toBe(dictated);
        expect(permissionSpeech().remaining.needs_you).toBe(0);
        expect(permissionSpeech('Second notes').items[0]?.requests[0]).toContain('Second notes');
    });

    it('does not substitute a status word when the Inbox request reason is not yet known', () => {
        const brief = buildBriefFromInboxFixture({ inbox: source(), settings: {} });
        const unknown = brief.items.filter(item => item.destination.kind === 'session' && item.destination.address.sessionId !== 'ready');
        expect(unknown.map(item => item.subtitle)).toEqual([t('common.unavailable'), t('common.unavailable')]);
    });

    it('retains a readable inactive question without offering request controls', () => {
        const inbox = source();
        const original = readSessionPresentationControl(inbox.sessionPresentation.sessionsNeedingAttention.find(entry => entry.candidate.sessionId === 'needs')!.candidate.session);
        const running = createSessionFixture({ ...original, viewer: undefined, active: true,
            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 1, pendingRequestObservedAt: 1,
            agentState: { requests: {
                stale: { tool: 'Bash', kind: 'permission', arguments: { command: 'do not revive stale permission' } },
                resume: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions: [{ question: 'Resume from the summary?' }] } },
            } },
        });
        // The Session detached before the viewer refreshed. Inbox still holds its readable question ledger.
        const inactive = { ...running, active: false, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
            pendingRequestObservedAt: 2, viewer: createSessionOwnerViewerFixture(running) };
        const candidate = buildSessionActivityAttention({ session: inactive, nowMs: 1_000 });
        const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates([candidate]) });
        const settings = { voice: { privacy: { shareSessionSummary: true, sharePermissionRequests: true, shareToolArgs: true } } };
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation, needsYouShelf: undefined }, settings });
        expect(brief.items[0]).toMatchObject({ subtitle: 'Resume from the summary?', hasRequestControls: false });
        expect(brief.context).toContain('Resume from the summary?');
        expect(brief.context).not.toContain('do not revive stale permission');
        expect(sessionPresentation.sessionsNeedingAttention[0]?.requestDetails?.permissions).toEqual([]);
        expect(sessionPresentation.sessionsNeedingAttention[0]?.pendingUserActions).toEqual([]);
        const sidebarBrief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation }, settings });
        expect(JSON.parse(sidebarBrief.context).counts.needs_you).toBe(0);
    });

    it.each([true, false])('uses the actual authored or typed failure reason before an unavailable label (authored=%s)', authored => {
        const inbox = source();
        const original = readSessionPresentationControl(inbox.sessionPresentation.sessionsNeedingAttention.find(entry => entry.candidate.sessionId === 'failed')!.candidate.session);
        const candidate = buildSessionActivityAttention({ session: createSessionFixture({ ...original, latestTurnStatus: 'failed',
            metadata: { ...original.metadata!, work: { statusReason: authored ? 'Waiting for release sign-off' : undefined } },
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                code: 'agent_startup_rpc_rejected', occurredAt: 950 },
        }), nowMs: 1_000 });
        const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates([candidate]) });
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation }, settings: {} });
        expect(brief.items[0]?.subtitle).toBe(authored ? 'Waiting for release sign-off' : t('session.startFailure.cause.agent_startup_rpc_rejected'));
    });

    it('states the known blocked delivery condition without inventing a delivery cause', () => {
        const inbox = source();
        const original = readSessionPresentationControl(inbox.sessionPresentation.sessionsNeedingAttention.find(entry => entry.candidate.sessionId === 'needs')!.candidate.session);
        const candidate = buildSessionActivityAttention({ session: createSessionFixture({ ...original, active: false, pendingBlockedCount: 1,
            viewer: { ...original.viewer!, attention: { ...original.viewer!.attention, reasons: ['pending_blocked', 'unread'], primary: 'pending_blocked' } },
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                code: 'agent_startup_rpc_rejected', occurredAt: 950 },
        }), nowMs: 1_000 });
        const sessionPresentation = buildInboxSessionPresentation({ overview: buildActivityOverviewFromCandidates([candidate]) });
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation }, settings: {} });
        expect(brief.items[0]?.subtitle).toBe(t('inbox.messageMaybeNotArrived'));
        expect(brief.items[0]?.hasRequestControls).toBe(false);
    });

    it('preserves workflow hold reasons and automation occurrence causes in navigable rows', () => {
        const inbox = source();
        const row = { ...workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'held', state: 'waiting_for_review', attentionRequired: true,
            heldCount: 1, heldStep: { invocationId: 'invocation', label: 'Approve release', laneLabel: 'Release' } })),
            metadata: WorkflowRunPrivateMetadataV1Schema.parse({ kind: 'available', value: { title: 'Do an action' } }) };
        const run = createAutomationRunFixture({ id: 'failed-occurrence', state: 'dispatch_failed' });
        const failedRow = { ...workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'failed-workflow', state: 'failed', failureUnseen: true,
            errorCode: 'agent_startup_rpc_rejected' })), metadata: row.metadata };
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox,
            workGroups: buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row, failedRow], automationRuns: [], automationServerId: null,
                openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null }),
            automationAttentionItems: [{ key: 'occurrence', title: 'Memory upkeep', run, route: '/workflows/runs/failed-occurrence?target=occurrence&automationId=automation' }],
        }, settings: {} });
        expect(brief.items.find(item => item.destination.kind === 'workflow')?.subtitle).toContain('Approve release');
        expect(brief.items.find(item => item.destination.kind === 'workflow')?.subtitle).toContain('Release');
        expect(brief.items.find(item => item.destination.kind === 'automation')?.subtitle).toBeTruthy();
        expect(brief.items.find(item => item.key === 'run:failed-workflow')?.category).toBe('failed');
        expect(brief.items.find(item => item.key === 'run:failed-workflow')?.subtitle).toBe(t('session.startFailure.cause.agent_startup_rpc_rejected'));
        expect(brief.items.find(item => item.key === 'occurrence')?.category).toBe('failed');
        expect(JSON.parse(brief.context).counts).toEqual({ needs_you: 2, failed: 3, ready: 1 });
    });

    it('counts workflow and automation failures through the existing Run status owner', () => {
        const inbox = source();
        const row = { ...workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'failure', state: 'failed', failureUnseen: true })),
            metadata: WorkflowRunPrivateMetadataV1Schema.parse({ kind: 'available', value: { title: 'Do an action' } }) };
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox,
            workGroups: buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
                openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null }),
            automationAttentionItems: [{ key: 'automation-failure', title: 'Memory upkeep', run: createAutomationRunFixture({ state: 'dispatch_failed' }),
                route: '/workflows/runs/failure?target=occurrence&automationId=automation' }],
        }, settings: {} });
        expect(brief.items.filter(item => item.destination.kind !== 'session').map(item => item.category)).toEqual(['failed', 'failed']);
        expect(JSON.parse(brief.context).counts).toEqual({ needs_you: 1, failed: 3, ready: 1 });
    });

    it('withholds titles, destinations and request details from speech unless the canonical privacy policy admits them', () => {
        const inbox = source();
        const brief = buildBriefFromInboxFixture({ inbox, settings: { voice: { privacy: { shareSessionSummary: false, sharePermissionRequests: false } } } });
        expect(brief.items).toHaveLength(3);
        expect(brief.context).not.toContain('private');
        expect(brief.context).not.toContain('home-a');
        expect(brief.context).not.toContain('permission_required');
        expect(JSON.parse(brief.context).items).toEqual([]);
        expect(JSON.parse(brief.context).remaining).toEqual({ needs_you: 1, failed: 1, ready: 1 });
        const allowed = buildBriefFromInboxFixture({ inbox, settings: { voice: { privacy: { shareSessionSummary: true } } } });
        expect(JSON.parse(allowed.context).items.map((item: { title?: string }) => item.title)).toEqual([
            'needs <path_redacted>', 'failed <path_redacted>', 'ready <path_redacted>',
        ]);
        expect(allowed.context).not.toContain('/home/alice');
    });

    it('retains paging/failure facts and never announces caught up from unknown or partial sources', () => {
        const inbox = source();
        const brief = buildBriefFromInboxFixture({ inbox: { ...inbox, sessionPresentation: { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] },
            isLoading: true, showCaughtUp: true, source: { isDataReady: false, personalSessionListCoverageComplete: false },
            workflowAttention: { ...EMPTY_WORKFLOW_ATTENTION_SOURCE, available: true, phase: 'loaded', refreshFailed: true, knownAt: 700, hasMore: true } }, settings: {} });
        expect(brief.caughtUp).toBe(false);
        expect(brief.incomplete).toBe(true);
        expect(brief.freshness.workflow).toMatchObject({ knownAt: 700, refreshFailed: true, hasMore: true });
    });
});
