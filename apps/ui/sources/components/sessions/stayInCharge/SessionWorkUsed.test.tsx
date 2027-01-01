import * as React from 'react';
import { Pressable } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import {
    UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema, type UsageAnalyticsContribution,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { createEmptyUsageTokens } from '@happier-dev/protocol/usage/usageAggregation';

import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { readOrdinarySessionListCoverageForHome, readOrdinarySessionListLifecycle } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';

import { SessionSurfacePresenceProvider, type SessionSurfaceHostPresence } from '@/components/sessions/shell/sessionSurfacePresence';
import { SessionWorkSourcesProvider, useSessionWorkSourcesOwner } from '@/components/sessions/work/sessionWorkSources';
import {
    createSessionFixture, createSessionListRenderableSessionFixture, renderScreen, renderScreenWithHappierUi, standardCleanup,
} from '@/dev/testkit';
import { createSessionListQuerySourceHarness, waitForSessionListQueryState } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { useSessionAgentActivity } from '@/hooks/session/useSessionAgentActivity';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { applyAcknowledgedConnectedMetadata, resetConnectedMetadataCatalogSnapshotsForTests } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { formatUsageCost } from '@/utils/format/usageNumbers';

import { DetailsTabHeaderActionsCompactContext } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { SessionCrewStopAll } from '../work/SessionCrewStopAll';
import type { WorkSpendingJob } from '../work/sessionWorkTaskItems';
import { describeWorkAgents } from '../work/workAgentsLine';
import { groupWorkByState } from '../work/workProjection';
import { WorkStopsProvider } from '../work/workStops';
import { useSessionWorkUsed, useSessionWorkUsedBeneath, WorkUsed } from './SessionWorkUsed';
import { SessionWorkUsedInHead } from './SessionWorkUsedInHead';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// The call that changes the job's Task in the Home.
const editTask = vi.hoisted(() => vi.fn());
const stop = vi.hoisted(() => vi.fn());
vi.mock('@/components/sessions/actions/sessionActionExecution', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/sessions/actions/sessionActionExecution')>(), executeSessionLifecycleAction: stop,
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { confirm: vi.fn(async () => true) },
}).module);
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(), createFrontDoorActionExecute: () => editTask,
}));

const row = (sessionId: string, total: number): UsageAnalyticsContribution => ({
    id: `${sessionId}-${total}`, observedAtMs: 1, sessionId, turnId: null, agentId: 'claude', modelId: null,
    providerSource: 'native', providerAttribution: 'known', connectedAccount: null,
    machineId: null, projectKey: null, workspaceId: null, source: null,
    tokens: { ...createEmptyUsageTokens(), total },
    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
});
const workers = [['lead', 'Leading'], ['page', 'Page']].map(([key, title]) => ({ key: key!, title: title!, agentId: 'claude', sessionId: key!, accountId: 'me' }));
const sum = { amount: 3_000_000, bound: 'at_least' as const };
const nothing = { amount: null, bound: 'unknown' as const };
const billed = (amount: number) => t('stayInCharge.usedBilled', { amount: formatUsageCost(amount, 'USD') });

function WorkMenu({ scope, inHead = false, job, showCrew }: Readonly<{
    scope: ServerAccountScope; inHead?: boolean; job?: WorkSpendingJob | null; showCrew?: (sources: ReturnType<typeof useSessionWorkSourcesOwner>) => React.ReactNode;
}>) {
    const address = { sessionId: 'lead', serverId: scope.serverId };
    const lifetime = React.useMemo(() => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }), [scope]);
    const agentActivity = useSessionAgentActivity(address);
    const sources = useSessionWorkSourcesOwner({ ...address, accountScope: scope, agentActivity, ownerMetadata: null });
    const { action, amount, page, close } = useSessionWorkUsed({
        sessionId: address.sessionId, agentId: 'claude', reportIds: sources.reportIds,
        recordingPrivacyWithheld: sources.recordingPrivacyWithheld === true,
        archivedReports: { coverageComplete: true, readingMembership: false }, lifetime, job,
    });
    return <>
        {action ? <Pressable testID="work-used-action" onPress={action.onPress} /> : null}
        {inHead ? amount : null}
        {showCrew?.(sources)}
        {page}
        {page ? <Pressable testID="work-used-close" onPress={close} /> : null}
    </>;
}

function WideWorkHead({ scope }: Readonly<{ scope: ServerAccountScope }>) {
    const address = { sessionId: 'lead', serverId: scope.serverId };
    const lifetime = React.useMemo(() => ({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }), [scope]);
    const sources = useSessionWorkSourcesOwner({ ...address, accountScope: scope, agentActivity: useSessionAgentActivity(address), ownerMetadata: null });
    return useSessionWorkUsedBeneath({
        sessionId: 'lead', agentId: 'claude', reportIds: sources.reportIds, recordingPrivacyWithheld: false,
        archivedReports: { coverageComplete: true, readingMembership: false }, lifetime, onSaveAsTasks: null,
    });
}

const PRESENTED: SessionSurfaceHostPresence = {
    sessionId: 'lead', focusedOverride: true, visibleOverride: true, sceneActive: null, routeAnchorOverride: null, presentedWhileVisible: true,
};

function ChatWithWork({ scope }: Readonly<{ scope: ServerAccountScope }>) {
    const [work, setWork] = React.useState(false);
    const address = { sessionId: 'lead', serverId: scope.serverId };
    const sources = useSessionWorkSourcesOwner({ ...address, accountScope: scope, agentActivity: useSessionAgentActivity(address), ownerMetadata: null });
    return <SessionSurfacePresenceProvider {...PRESENTED}><SessionWorkSourcesProvider value={sources}>
        {/* A tight head, as beside an open Work pane at 1440. */}
        <DetailsTabHeaderActionsCompactContext.Provider value><SessionWorkUsedInHead onOpenWork={() => setWork(true)} /></DetailsTabHeaderActionsCompactContext.Provider>
        {work ? <WorkMenu scope={scope} /> : null}
    </SessionWorkSourcesProvider></SessionSurfacePresenceProvider>;
}

/** What a Home answers for an Agent that only reports a running total, whose beginning nobody saw: 6 million, then 15. */
const runningTotal = {
    v: 1,
    totals: { eventCount: 2, tokens: { ...createEmptyUsageTokens(), total: 15_000_000 },
        cost: { reportedUsd: null, estimatedUsd: null, invoiceUsd: null, billingContext: 'unknown', costSource: 'none', currency: 'USD' } },
    coverage: {
        status: 'unknown', reasons: ['missing_baseline', 'unknown_token_categories', 'unattributed_model', 'unknown_source', 'incomplete_history', 'unpriced_tokens'],
        sources: [{ source: 'acp-usage-update', path: 'runtime', status: 'unknown', captureKind: 'measured', asOfMs: 1_797_999_999_000, eventCount: 2 }],
        missingDimensions: ['model', 'machine'], range: { endMs: 1_798_705_101_873, complete: false }, ranked: [],
    },
};

async function setupHome({ rejectUsage = false, hasMoreSessions = false, background = false, payerBySession, usage }: Readonly<{
    /** The Home's whole answer about usage, in place of a complete one. */
    usage?: object;
    rejectUsage?: boolean;
    hasMoreSessions?: boolean;
    background?: boolean;
    payerBySession?: Readonly<Record<string, UsageAnalyticsContribution['connectedAccount']>>;
}> = {}) {
    const home = await createSessionListQuerySourceHarness();
    const focusedServerId = home.serverIds[0]!;
    const serverId = background ? home.serverIds[1]! : focusedServerId;
    try {
        await home.http.selectHomes(background ? [focusedServerId, serverId] : [serverId]);
        if (hasMoreSessions) {
            home.http.answer(serverId, '/v2/sessions', { body: {
                sessions: [], nextCursor: 'more-unarchived', hasNext: true, attentionNextCursor: null, attentionHasNext: false,
            } });
            await sync.refreshSessions({ awaitSessionListHydration: true });
        }
        await waitForSessionListQueryState(() => {
            expect(readOrdinarySessionListLifecycle(serverId)).toMatchObject({
                hasFetchedSnapshot: true, fetchInFlight: false, fetchMoreInFlight: false, frontier: { hasNext: hasMoreSessions },
            });
            expect(readOrdinarySessionListCoverageForHome(serverId)).toBe(hasMoreSessions ? 'incomplete' : 'complete');
        });
    } catch (error) {
        await home.dispose();
        throw error;
    }
    home.http.answer(serverId, '/v2/usage/query-batch', { select(input) {
        if (rejectUsage) return { body: {}, status: 503 };
        const batch = UsageAnalyticsQueryBatchRequestSchema.parse(input);
        return { body: UsageAnalyticsQueryBatchResponseSchema.parse({
            v: 1,
            results: batch.queries.map(query => ({
                query,
                value: usage ?? {
                    v: 1,
                    totals: { eventCount: 1, tokens: { ...createEmptyUsageTokens(), total: 37 },
                        cost: { reportedUsd: 2, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' } },
                    coverage: { status: 'complete', reasons: [], missingDimensions: [], range: { complete: true }, ranked: [], sources: [] },
                    contributions: batch.contributionQueries?.length
                        ? query.filters?.sessionIds?.map(sessionId => ({ ...row(sessionId, 11), connectedAccount: payerBySession?.[sessionId] ?? null }))
                        : undefined,
                },
            })),
        }) };
    } });
    return {
        scope: { serverId, accountId: home.accountId(serverId) },
        focusedScope: { serverId: focusedServerId, accountId: home.accountId(focusedServerId) },
        requests: () => home.http.requests.filter(request =>
            new URL(request.path, request.serverUrl).pathname === '/v2/usage/query-batch'),
        async dispose() {
            standardCleanup();
            invalidateUsageQueryResources();
            await home.dispose();
        },
    };
}

function report(id: string, name: string, parent: string | null, archiveTime: number | null, foreign = false) {
    return createSessionListRenderableSessionFixture({
        id, manager: parent ? { sessionId: parent } : null,
        metadata: { path: '/repo', host: 'home', name },
        archivedAt: archiveTime, createdAt: archiveTime ?? 1,
        ...(foreign ? { accessLevel: 'view' as const } : {}),
    });
}

function installJob(scope: ServerAccountScope, rows: Readonly<Record<string, ReturnType<typeof report>>>) {
    const sessionListRowsByServerId = { [scope.serverId]: rows };
    // A cached Session from a different Home with a colliding ID cannot supply this job's title or payer account.
    const sessions = { missing: createSessionFixture({ id: 'missing', serverId: 'other-home', metadata: { path: '/other', host: 'other', name: 'Other Home title' } }) };
    getStorage().setState({ sessions, sessionListRowsByServerId });
}

describe('What it used', () => {
    it('shows a lower bound and lights the ways of a pressed name', async () => {
        const screen = await renderScreen(<WorkUsed rows={[row('lead', 1_000_000), row('page', 2_000_000)]} workers={workers} tokens={sum} money={nothing} elsewhere={0} readAtMs={null} />);
        expect(screen.getTextContent()).toContain('Page');
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedMissing'));
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedUnknownPayer'));
        const page = () => screen.findByTestId('session-work-used-picture:worker:page')!;
        expect(page().props.accessibilityState).toEqual({ selected: false });
        await screen.pressByTestIdAsync('session-work-used-picture:worker:page');
        expect(page().props.accessibilityState).toEqual({ selected: true });
    });

    it('shows a partial token reading and an exact bill independently of diagram eligibility', async () => {
        const screen = await renderScreen(<WorkUsed rows={[]} workers={workers} tokens={{ amount: 41, bound: 'partial' }} money={{ amount: 2, bound: 'exact' }} elsewhere={1} readAtMs={null} />);
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedMissing'));
        expect(screen.getTextContent()).toContain(billed(2));
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedWithoutOthers', { count: 1 }));
        expect(screen.findByTestId('session-work-used-picture')).toBeNull();
    });

    it('says that all of it is in the plans only when every counted row says so and nothing was billed', async () => {
        const inPlan = (sessionId: string): UsageAnalyticsContribution => {
            const counted = row(sessionId, 1_000_000);
            return { ...counted, cost: { ...counted.cost, billingContext: 'subscription_included' } };
        };
        const total = { amount: 2_000_000, bound: 'exact' as const };
        const show = (rows: readonly UsageAnalyticsContribution[], money: typeof total | typeof nothing) =>
            <WorkUsed rows={rows} workers={workers} tokens={total} money={money} elsewhere={0} readAtMs={null} />;
        const screen = await renderScreen(show([inPlan('lead'), inPlan('page')], nothing));
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedInPlans'));
        expect(screen.getTextContent()).not.toContain(t('stayInCharge.usedMissing'));
        await screen.update(show([inPlan('lead'), row('page', 1_000_000)], nothing));
        expect(screen.getTextContent()).not.toContain(t('stayInCharge.usedInPlans'));
        await screen.update(show([inPlan('lead'), inPlan('page')], { amount: 2, bound: 'exact' }));
        expect(screen.getTextContent()).not.toContain(t('stayInCharge.usedInPlans'));
        expect(screen.getTextContent()).toContain(billed(2));
    });

    it('says that usage may be missing when none was observed', async () => {
        const screen = await renderScreen(<WorkUsed rows={[]} workers={workers} tokens={nothing} money={nothing} elsewhere={0} readAtMs={null} />);
        expect(screen.findByTestId('session-work-used-empty')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedMissing'));
        expect(screen.findByTestId('session-work-used-picture')).toBeNull();
    });

    it('uses only the recording-visible branch and discloses incomplete coverage without hidden details', async () => {
        const home = await setupHome();
        try {
            installJob(home.scope, {
                lead: report('lead', 'Lead', null, null),
                helper: report('helper', 'Visible helper', 'lead', null),
                hidden: report('hidden', 'Hidden helper', 'lead', null),
                behindHidden: report('behindHidden', 'Helper behind hidden branch', 'hidden', null),
            });
            getStorage().setState(state => ({
                settings: { ...state.settings, sessionListHiddenTagIdsWhileRecording: { [home.scope.serverId]: ['private'] } },
                sessionOrganizationTagAssignmentsBySessionKey: {
                    [buildSessionOrganizationSessionKey(home.scope.serverId, 'hidden')]: { sessionId: 'hidden', tagIds: ['private'] },
                },
            }));
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Helper behind hidden branch');
            expect(screen.getTextContent()).toContain('Hidden helper');
            expect(screen.getTextContent()).not.toContain(t('stayInCharge.usedMissing'));
            const requestSessionIds = () => home.requests().flatMap(request => UsageAnalyticsQueryBatchRequestSchema.parse(request.input)
                .queries.map(query => query.filters?.sessionIds));
            expect(requestSessionIds()).toEqual([['behindHidden', 'helper', 'hidden', 'lead']]);

            await React.act(async () => { setScreenSharingPrivacyActive(true); });
            await expect.poll(() => screen.getTextContent()).toContain(t('screenCapture.privacy.hiddenSessionsWhileRecording'));
            expect(screen.getTextContent()).not.toContain('Hidden helper');
            expect(screen.getTextContent()).not.toContain('Helper behind hidden branch');
            expect(screen.findByTestId('session-work-used')).toBeNull();
            expect(home.requests()).toHaveLength(1);

            await screen.pressByTestIdAsync('work-used-close');
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            const visible = screen.getTextContent();
            expect(visible).toContain(t('stayInCharge.usedMissing'));
            expect(visible).not.toContain('Hidden helper');
            expect(visible).not.toContain('Helper behind hidden branch');
            expect(visible).not.toContain(t('stayInCharge.usedWithoutOthers', { count: 1 }));
            expect(visible).not.toContain(t('stayInCharge.usedWithoutOthers', { count: 2 }));
            expect(requestSessionIds()).toEqual([
                ['behindHidden', 'helper', 'hidden', 'lead'], ['helper', 'lead'],
            ]);
            await screen.unmount();
        } finally {
            setScreenSharingPrivacyActive(false);
            await home.dispose();
        }
    });

    it('reads the admitted archived branch and excludes helpers without owner access', async () => {
        const home = await setupHome();
        try {
            installJob(home.scope, {
                lead: report('lead', 'Lead', null, null),
                archived: report('archived', 'Archived helper', 'lead', 2),
                child: report('child', 'Archived descendant', 'archived', 3),
                recipient: report('recipient', 'Recipient helper', 'archived', 4, true),
                missing: { ...report('missing', 'Shell awaiting access', 'lead', null), access: undefined },
            });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Archived descendant');
            expect(screen.getTextContent()).toContain(t('stayInCharge.usedWithoutOthers', { count: 2 }));
            expect(screen.getTextContent()).not.toContain('Other Home title');
            expect(screen.getTextContent()).not.toContain('Shell awaiting access');
            const requests = home.requests();
            expect(requests).toHaveLength(1);
            expect(UsageAnalyticsQueryBatchRequestSchema.parse(requests[0]?.input).queries[0]?.filters?.sessionIds).toEqual(['archived', 'child', 'lead']);
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('counts the helper, includes its usage and stops it', async () => {
        const home = await setupHome();
        stop.mockReset().mockResolvedValue({ success: true });
        try {
            const now = Date.now();
            const lead = createSessionFixture({ id: 'lead', serverId: home.scope.serverId, active: true, activeAt: now,
                latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now });
            const helper = createSessionFixture({ id: 'helper', serverId: home.scope.serverId, active: true, activeAt: now,
                latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now, manager: { sessionId: 'lead' } });
            installJob(home.scope, {
                lead: { ...report('lead', 'Lead', null, null), active: true, activeAt: now, latestTurnStatus: 'in_progress' },
                helper: { ...report('helper', 'Given helper', 'lead', null), active: true, activeAt: now, latestTurnStatus: 'in_progress' },
            });
            getStorage().setState({ sessions: { lead, helper } });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} inHead showCrew={sources => {
                const { projection, leadStatus, operationBinding } = sources;
                const line = describeWorkAgents({ projection, leadStatus, silentKeys: new Set(), stopped: false });
                return <>
                    {line ? <Pressable testID="work-agent-count" accessibilityLabel={t('stepIn.line.agents', { count: line.agents })} /> : null}
                    <WorkStopsProvider sessionId="lead" binding={operationBinding} leadStatus={leadStatus}
                        rows={new Map(projection.sessions.map(row => [row.key, row]))}>
                        <SessionCrewStopAll sessionId="lead" serverId={home.scope.serverId} title="Lead"
                            leadsCrew inner={[]} groups={groupWorkByState(projection)} leadStatus={leadStatus} />
                    </WorkStopsProvider>
                </>;
            }} />);
            expect(screen.findByTestId('work-agent-count')?.props.accessibilityLabel).toBe(t('stepIn.line.agents', { count: 2 }));
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Given helper');
            expect(home.requests().flatMap(request => UsageAnalyticsQueryBatchRequestSchema.parse(request.input)
                .queries.map(query => query.filters?.sessionIds))).toContainEqual(['helper', 'lead']);
            await screen.pressByTestIdAsync('session-crew-stop-all');
            await expect.poll(() => stop.mock.calls.map(([action, id]) => [action, id]))
                .toEqual([['session.stop', 'lead'], ['session.stop', 'helper']]);
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('says the amount where the job is named, and a press on it opens the page', async () => {
        const home = await setupHome();
        try {
            installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Visible helper', 'lead', null) });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} inHead />);
            await expect.poll(() => screen.findByTestId('session-work-used-amount')?.props.accessibilityLabel).toBe(`${t('stayInCharge.usedTitle')}, 37`);
            await screen.pressByTestIdAsync('session-work-used-amount');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('says the amount over Work on the whole width, and a press shows what used it beneath', async () => {
        const home = await setupHome();
        try {
            installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Visible helper', 'lead', null) });
            const screen = await renderScreenWithHappierUi(<WideWorkHead scope={home.scope} />);
            await expect.poll(() => screen.findByTestId('session-work-used-amount')?.props.accessibilityLabel).toBe(`${t('stayInCharge.usedTitle')}, 37`);
            await screen.pressByTestIdAsync('session-work-used-amount');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('requests totals in the chat header and rows only when the page opens with the same total', async () => {
        const home = await setupHome();
        try {
            installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Visible helper', 'lead', null) });
            const screen = await renderScreenWithHappierUi(<ChatWithWork scope={home.scope} />);
            const contributionCounts = () => home.requests().map(request =>
                UsageAnalyticsQueryBatchRequestSchema.parse(request.input).contributionQueries?.length ?? 0);
            await expect.poll(() => screen.findByTestId('session-work-used-amount')?.props.accessibilityLabel).toBe(`${t('stayInCharge.usedTitle')}, 37`);
            expect(screen.findByTestId('session-work-used')).toBeNull();
            expect(contributionCounts()).toEqual([0]);

            await screen.pressByTestIdAsync('session-work-used-amount');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            const page = screen.findByTestId('session-work-used')!;
            expect(screen.getTextContent(page)).toContain(`37 ${t('stayInCharge.usedUnit')}`);
            expect(contributionCounts()).toEqual([0, 1]);
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('names a payer from the opening Home and leaves payers known only on the focused Home unknown', async () => {
        const payer = (accountId: string, displayName: string) => QualifiedConnectedAccountProfileV4Schema.parse({
            ref: { service: { pluginId: 'example.svc', localId: 'acct' }, accountId },
            displayName, status: 'connected', authenticationModeId: 'oauth',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv',
            configurationReady: true, configurationRevision: null, scopes: [],
        });
        const openingPayer = payer('collision', 'Opening Home payer');
        const otherPayer = payer('focused-only', 'Focused Home only');
        const home = await setupHome({ background: true, payerBySession: { lead: openingPayer.ref, helper: otherPayer.ref } });
        try {
            const state = getStorage().getState();
            expect(state.profileScope).toEqual(home.focusedScope);
            state.applyProfileForScope(home.focusedScope, {
                ...profileDefaults, id: home.focusedScope.accountId,
                connectedAccountsV4: [payer('collision', 'Focused Home collision'), otherPayer],
            });
            state.applyProfileForScope(home.scope, {
                ...profileDefaults, id: home.scope.accountId, connectedAccountsV4: [openingPayer],
            });
            applyAcknowledgedConnectedMetadata(home.focusedScope, { kind: 'presentation', record: {
                v: 1, entries: [{ v: 1, subject: { kind: 'account', account: openingPayer.ref }, label: 'Focused Home custom name' }],
            } }, 1, true);
            installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Visible helper', 'lead', null) });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            const page = screen.getTextContent(screen.findByTestId('session-work-used')!);
            expect(page).toContain('Opening Home payer');
            expect(page).toContain(t('stayInCharge.usedYouPay'));
            expect(page).toContain(t('stayInCharge.usedUnknownPayer'));
            expect(page).not.toContain('Focused Home');
            await screen.unmount();
        } finally {
            await home.dispose();
            resetConnectedMetadataCatalogSnapshotsForTests();
        }
    });

    it('sets, moves and removes the limit of the saved job, allows new work again, and says why a change was refused', async () => {
        const home = await setupHome();
        try {
            installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Visible helper', 'lead', null) });
            const address = { ownerAccountId: home.scope.accountId, taskId: 'job' };
            // The Home's Task, as the live list tells it after each change.
            let saved: WorkSpendingJob = { address, title: 'Checkout', mine: true, limit: null, reached: false, held: false };
            const answers: (() => void)[] = [];
            editTask.mockReset().mockImplementation(async (_action: string, input: { fields: { workSpendingLimit?: WorkSpendingJob['limit']; hold?: null } }) => {
                await new Promise<void>(resolve => answers.push(resolve));
                const { fields } = input;
                saved = 'hold' in fields ? { ...saved, held: false } : { ...saved, limit: fields.workSpendingLimit ?? null, reached: false };
                return { ok: true, result: { status: 'applied' } };
            });
            const fields = () => editTask.mock.calls.map(call => call[1].fields);
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} inHead job={saved} />);
            const amount = () => screen.findByTestId('session-work-limit-amount')?.props.children;
            const tokens = (words: string) => t('stayInCharge.limitTokens', { amount: words });
            const settle = async () => {
                for (let answer = answers.shift(); answer; answer = answers.shift()) await React.act(async () => { answer!(); await Promise.resolve(); });
                await screen.update(<WorkMenu scope={home.scope} inHead job={saved} />);
            };
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.findByTestId('session-work-limit-set')).not.toBeNull();

            await screen.pressByTestIdAsync('session-work-limit-set');
            // Shown at once; further presses wait, and only the last of them is sent.
            expect(amount()).toBe(tokens('100 thousand'));
            await screen.pressByTestIdAsync('session-work-limit-more');
            await screen.pressByTestIdAsync('session-work-limit-more');
            expect(amount()).toBe(tokens('300 thousand'));
            await settle();
            await settle();
            const terms = { basis: 'tokens', unit: 'total_tokens', period: { kind: 'job' }, response: 'ask' };
            expect(fields()).toEqual([{ workSpendingLimit: { ...terms, amount: '100000' } }, { workSpendingLimit: { ...terms, amount: '300000' } }]);
            expect(amount()).toBe(tokens('300 thousand'));
            expect(screen.findByTestId('session-work-used-amount')?.props.accessibilityLabel)
                .toBe(`${t('stayInCharge.usedTitle')}, ${t('stayInCharge.usedOf', { used: '0', limit: '300 thousand' })}`);

            await screen.pressByTestIdAsync('session-work-limit-when:pause');
            await settle();
            expect(saved.limit?.response).toBe('pause');

            // It was reached: the job holds new work until the person allows it.
            saved = { ...saved, reached: true, held: true };
            await settle();
            expect(screen.getTextContent()).toContain(t('stayInCharge.limitPaused'));
            await screen.pressByTestIdAsync('session-work-limit-allow');
            await settle();
            expect(fields().at(-1)).toEqual({ hold: null });
            expect(screen.getTextContent()).toContain(t('stayInCharge.limitReached'));
            expect(screen.findByTestId('session-work-limit-allow')).toBeNull();

            // Somebody who doesn't own the job reads its limit and has nothing to press.
            await screen.update(<WorkMenu scope={home.scope} inHead job={{ ...saved, mine: false, held: true }} />);
            expect(amount()).toBe(tokens('300 thousand'));
            expect(screen.getTextContent()).toContain(t('stayInCharge.limitPaused'));
            for (const id of ['remove', 'less', 'more', 'when:pause', 'allow']) expect(screen.findByTestId(`session-work-limit-${id}`)).toBeNull();
            await screen.update(<WorkMenu scope={home.scope} inHead job={saved} />);

            // Closed and opened again it says the same.
            await screen.pressByTestIdAsync('work-used-close');
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(amount).toBe(tokens('300 thousand'));

            editTask.mockResolvedValueOnce({ ok: true, result: { status: 'refused', reason: 'task_version_conflict' } });
            await screen.pressByTestIdAsync('session-work-limit-remove');
            await expect.poll(() => screen.getTextContent()).toContain(t('session.planOutput.saveConflict'));
            expect(amount()).toBe(tokens('300 thousand'));
            await screen.pressByTestIdAsync('session-work-limit-remove');
            await settle();
            expect(fields().at(-1)).toEqual({ workSpendingLimit: null });
            expect(screen.findByTestId('session-work-limit-set')).not.toBeNull();
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    /** Work's page of a job that its spending limit holds; `answer` is what the Home says to each Action. */
    async function openHeldJob(answer: (action: string) => unknown) {
        const home = await setupHome();
        installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Visible helper', 'lead', null) });
        const held: WorkSpendingJob = { address: { ownerAccountId: home.scope.accountId, taskId: 'job' }, title: 'Checkout', mine: true, reached: true, held: true,
            limit: { amount: '300000', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' } };
        editTask.mockReset().mockImplementation(async (action: string) => answer(action));
        const page = (job: WorkSpendingJob) => <WorkMenu scope={home.scope} job={job} />;
        const screen = await renderScreenWithHappierUi(page(held));
        await screen.pressByTestIdAsync('work-used-action');
        await expect.poll(() => screen.findByTestId('session-work-limit-allow')).not.toBeNull();
        return {
            screen,
            allow: () => screen.pressByTestIdAsync('session-work-limit-allow'),
            show: (change: Partial<WorkSpendingJob>) => screen.update(page({ ...held, ...change })),
            amount: () => screen.findByTestId('session-work-limit-amount')?.props.children,
            sent: (action: string) => editTask.mock.calls.filter(call => call[0] === action).map(call => call[1]),
            close: async () => { await screen.unmount(); await home.dispose(); },
        };
    }
    const allowed = { ok: true, result: { status: 'applied', todo: { savedLeadSessionId: 'lead' }, clearedHold: { at: 4, by: { kind: 'person', accountId: 'me' } } } };
    const arrived = { ok: true, result: { status: 'accepted', localId: 'note' } };
    const NOTIFY = 'session-work-notify-lead:job';

    it('tells the lead once the limit lets work go on, and offers another try only when that did not arrive', async () => {
        let note: unknown = { ok: false, errorCode: 'session_input_unauthorized', error: 'refused' };
        const work = await openHeldJob(action => action === 'session.message.send' ? note : allowed);
        try {
            await work.allow();
            await expect.poll(() => work.screen.findByTestId(NOTIFY)).not.toBeNull();
            const [message] = work.sent('session.message.send');
            expect(message).toMatchObject({ sessionId: 'lead', reply: 'none', message: t('stayInCharge.allowNotice', { names: 'Checkout' }) });
            await work.show({ held: false });
            expect(work.screen.getTextContent()).toContain(t('stayInCharge.limitReached'));
            note = arrived;
            await work.screen.pressByTestIdAsync(NOTIFY);
            await expect.poll(() => work.screen.findByTestId(NOTIFY)).toBeNull();
            expect(work.sent('session.message.send')).toEqual([message, message]);
            expect(work.sent('tasks.internal.edit').map(({ fields }) => fields)).toEqual([{ hold: null }]);
        } finally {
            await work.close();
        }
    });

    it.each(['refused', 'uncertain'])('sends the lead nothing when the save is %s, and says so', async status => {
        const work = await openHeldJob(action => action === 'session.message.send' ? arrived : { ok: true, result: { status, reason: 'task_version_conflict' } });
        try {
            await work.allow();
            await expect.poll(() => work.screen.getTextContent()).toContain(t('session.planOutput.saveConflict'));
            expect(work.sent('session.message.send')).toEqual([]);
            expect(work.screen.findByTestId(NOTIFY)).toBeNull();
            expect(work.screen.findByTestId('session-work-limit-allow')).not.toBeNull();
        } finally {
            await work.close();
        }
    });

    it('offers Allow again when the job reaches its limit once more, with the amount unchanged', async () => {
        const work = await openHeldJob(action => action === 'session.message.send' ? arrived : allowed);
        try {
            const amount = work.amount();
            await work.allow();
            await expect.poll(() => work.sent('session.message.send')).toHaveLength(1);
            await work.show({ held: false });
            expect(work.screen.findByTestId('session-work-limit-allow')).toBeNull();
            expect(work.amount()).toBe(amount);
            await work.show({});
            expect(work.screen.getTextContent()).toContain(t('stayInCharge.limitPaused'));
            expect(work.amount()).toBe(amount);
            await work.allow();
            await expect.poll(() => work.sent('session.message.send')).toHaveLength(2);
            const [first, second] = work.sent('session.message.send');
            expect(second.localId).not.toBe(first.localId);
        } finally {
            await work.close();
        }
    });

    it.each(['tell', 'ask', 'pause'] as const)('says that a limit set to %s does not act while what counts against it is not certain', async response => {
        const home = await setupHome({ usage: runningTotal });
        try {
            installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Visible helper', 'lead', null) });
            const job: WorkSpendingJob = { address: { ownerAccountId: home.scope.accountId, taskId: 'job' }, title: 'Checkout', mine: true, reached: false, held: false,
                limit: { amount: '10000000', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response } };
            const amount = t('stayInCharge.limitUsedTokens', { amount: t('stayInCharge.usedOf', { used: '15 million', limit: '10 million' }) });
            const says = { tell: t('stayInCharge.limitUndecidedTell', { amount }), ask: t('stayInCharge.limitUndecidedAsk', { amount }), pause: t('stayInCharge.limitUndecidedPause', { amount }) }[response];
            const promises = { tell: t('stayInCharge.limitTellLine'), ask: t('stayInCharge.limitAskLine'), pause: t('stayInCharge.limitPauseLine') }[response];
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} job={job} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain(says);
            expect(screen.getTextContent()).not.toContain(promises);
            expect(screen.getTextContent()).not.toContain(t('stayInCharge.limitOver'));
            expect(screen.findByTestId('session-work-limit-used')).toBeNull();
            // The one who may not change it reads the same.
            await screen.update(<WorkMenu scope={home.scope} job={{ ...job, mine: false }} />);
            expect(screen.getTextContent()).toContain(says);
            // A pause that is on holds the work, whatever is known about the usage now.
            await screen.update(<WorkMenu scope={home.scope} job={{ ...job, reached: true, held: true }} />);
            expect(screen.getTextContent()).not.toContain(says);
            expect(screen.getTextContent()).toContain(t('stayInCharge.limitPaused'));
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it.each(['partial', 'complete'] as const)('shows zero usage only when the zero is complete (%s)', async status => {
        const complete = status === 'complete';
        const home = await setupHome({ usage: { ...runningTotal,
            totals: { ...runningTotal.totals, eventCount: complete ? 1 : 0, tokens: { ...createEmptyUsageTokens(), total: 0 } },
            coverage: { ...runningTotal.coverage, status, range: { complete }, reasons: complete ? [] : ['incomplete_history'],
                sources: [], missingDimensions: [] } } });
        try {
            installJob(home.scope, { lead: report('lead', 'Lead', null, null), helper: report('helper', 'Helper', 'lead', null) });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.findByTestId('session-work-used')).not.toBeNull();
            const shown = screen.getTextContent(screen.findByTestId('session-work-used')!);
            expect(shown.includes(`0 ${t('stayInCharge.usedUnit')}`)).toBe(complete);
            expect(shown.includes(t('stayInCharge.usedMissing'))).toBe(!complete);
            expect(screen.findByTestId('session-work-used-empty')).toBeNull();
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('says that a limit with nothing counted does not act only once somebody has finished a turn', async () => {
        const home = await setupHome({ usage: { ...runningTotal, totals: { ...runningTotal.totals, eventCount: 0, tokens: createEmptyUsageTokens() },
            coverage: { ...runningTotal.coverage, status: 'partial', reasons: ['incomplete_history'], sources: [], missingDimensions: [] } } });
        try {
            const lead = report('lead', 'Lead', null, null);
            const helper = report('helper', 'Visible helper', 'lead', null);
            const job: WorkSpendingJob = { address: { ownerAccountId: home.scope.accountId, taskId: 'job' }, title: 'Checkout', mine: true, reached: false, held: false,
                limit: { amount: '100000', unit: 'total_tokens', basis: 'tokens', period: { kind: 'job' }, response: 'pause' } };
            installJob(home.scope, { lead, helper: { ...helper, latestTurnStatus: 'in_progress' } });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} job={job} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.findByTestId('session-work-limit-used')).not.toBeNull();
            expect(screen.findByTestId('session-work-limit-undecided')).toBeNull();
            expect(screen.getTextContent()).toContain(t('stayInCharge.limitPauseLine'));

            await React.act(async () => installJob(home.scope, { lead, helper: { ...helper, latestTurnStatus: 'completed' } }));
            await expect.poll(() => screen.getTextContent()).toContain(t('stayInCharge.limitUndecidedUnknown'));
            expect(screen.getTextContent()).not.toContain(t('stayInCharge.limitPauseLine'));
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('keeps Usage incomplete until the ordinary Home listing has finished', async () => {
        const home = await setupHome({ hasMoreSessions: true });
        try {
            installJob(home.scope, {
                lead: report('lead', 'Lead', null, null),
                helper: report('helper', 'Visible helper', 'lead', null),
            });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            expect(screen.getTextContent()).toContain(t('stayInCharge.usedMissing'));
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('shows a failed own-Account read as a retryable error', async () => {
        const home = await setupHome({ rejectUsage: true });
        try {
            installJob(home.scope, {
                lead: report('lead', 'Lead', null, null),
                helper: report('helper', 'Helper', 'lead', null),
            });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} />);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.findByTestId('session-work-used-error')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('common.retry'));
            expect(screen.findByTestId('session-work-used-empty')).toBeNull();
            expect(home.requests().length).toBeGreaterThan(0);
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });

    it('settles when every member is excluded, without starting a Usage read', async () => {
        const home = await setupHome();
        try {
            installJob(home.scope, {
                lead: report('lead', 'Lead', null, null, true),
                helper: report('helper', 'Helper from another Account', 'lead', null, true),
            });
            const screen = await renderScreenWithHappierUi(<WorkMenu scope={home.scope} />);
            await screen.pressByTestIdAsync('work-used-action');
            expect(screen.getTextContent()).toContain(t('stayInCharge.usedWithoutOthers', { count: 2 }));
            expect(screen.getTextContent()).toContain(t('stayInCharge.usedMissing'));
            expect(screen.findByTestId('session-work-used-loading')).toBeNull();
            expect(home.requests()).toHaveLength(0);
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });
});
