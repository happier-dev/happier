import * as React from 'react';
import { Pressable } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import {
    UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryBatchResponseSchema, type UsageAnalyticsContribution,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { createEmptyUsageTokens } from '@happier-dev/protocol/usage/usageAggregation';

import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { readOrdinarySessionListCoverageForHome, readOrdinarySessionListLifecycle } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';

import { useSessionWorkSourcesOwner } from '@/components/sessions/work/sessionWorkSources';
import {
    createSessionFixture, createSessionListRenderableSessionFixture, renderScreen, renderScreenWithHappierUi, standardCleanup,
} from '@/dev/testkit';
import { createSessionListQuerySourceHarness, waitForSessionListQueryState } from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { useSessionAgentActivity } from '@/hooks/session/useSessionAgentActivity';
import { Modal, ModalProvider } from '@/modal';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { formatUsageCost } from '@/utils/format/usageNumbers';

import { useSessionWorkUsedAction, WorkUsed } from './SessionWorkUsed';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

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

function WorkMenu({ scope }: Readonly<{ scope: ServerAccountScope }>) {
    const address = { sessionId: 'lead', serverId: scope.serverId };
    const agentActivity = useSessionAgentActivity(address);
    const sources = useSessionWorkSourcesOwner({ ...address, accountScope: scope, agentActivity, ownerMetadata: null });
    const action = useSessionWorkUsedAction({
        sessionId: address.sessionId, agentId: 'claude', reportIds: sources.reportIds,
        recordingPrivacyWithheld: sources.recordingPrivacyWithheld === true,
        archivedReports: { coverageComplete: true, readingMembership: false }, scope,
    });
    return action ? <Pressable testID="work-used-action" onPress={action.onPress} /> : null;
}

async function setupHome({ rejectUsage = false, hasMoreSessions = false } = {}) {
    const home = await createSessionListQuerySourceHarness();
    const serverId = home.serverIds[0]!;
    try {
        await home.http.selectHomes([serverId]);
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
                value: {
                    v: 1,
                    totals: { eventCount: 1, tokens: { ...createEmptyUsageTokens(), total: 37 },
                        cost: { reportedUsd: 2, estimatedUsd: null, currency: 'USD', costSource: 'provider_reported' } },
                    coverage: { status: 'complete', reasons: [], missingDimensions: [], range: { complete: true }, ranked: [], sources: [] },
                    contributions: query.filters?.sessionIds?.map(sessionId => row(sessionId, 37)),
                },
            })),
        }) };
    } });
    return {
        scope: { serverId, accountId: home.accountId(serverId) },
        requests: () => home.http.requests.filter(request =>
            new URL(request.path, request.serverUrl).pathname === '/v2/usage/query-batch'),
        async dispose() {
            Modal.hideAll();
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
        const screen = await renderScreen(<WorkUsed rows={[row('lead', 1_000_000), row('page', 2_000_000)]} workers={workers} tokens={sum} money={nothing} elsewhere={0} />);
        expect(screen.getTextContent()).toContain('Page');
        expect(screen.getTextContent()).toContain(t('usage.board.page.atLeast'));
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedUnknownPayer'));
        const page = () => screen.findByTestId('session-work-used-picture:worker:page')!;
        expect(page().props.accessibilityState).toEqual({ selected: false });
        await screen.pressByTestIdAsync('session-work-used-picture:worker:page');
        expect(page().props.accessibilityState).toEqual({ selected: true });
    });

    it('shows a partial token reading and an exact bill independently of diagram eligibility', async () => {
        const screen = await renderScreen(<WorkUsed rows={[]} workers={workers} tokens={{ amount: 41, bound: 'partial' }} money={{ amount: 2, bound: 'exact' }} elsewhere={1} />);
        expect(screen.getTextContent()).toContain(t('usage.board.charts.coveragePartialShort'));
        expect(screen.getTextContent()).toContain(billed(2));
        expect(screen.getTextContent()).toContain(t('stayInCharge.usedWithoutOthers', { count: 1 }));
        expect(screen.getTextContent()).not.toContain(t('usage.board.page.atLeast'));
        expect(screen.findByTestId('session-work-used-picture')).toBeNull();
    });

    it('distinguishes an unobserved token total from a measured zero bill', async () => {
        const screen = await renderScreen(<WorkUsed rows={[]} workers={workers} tokens={nothing} money={{ amount: 0, bound: 'exact' }} elsewhere={0} />);
        expect(screen.getTextContent()).toContain(t('usage.board.sources.coverageUnknown'));
        expect(screen.getTextContent()).toContain(billed(0));
        expect(screen.findByTestId('session-work-used-picture')).toBeNull();
    });

    it('distinguishes unobserved money from a measured bill and unresolved usage from an empty read', async () => {
        const screen = await renderScreen(<WorkUsed rows={[]} workers={workers} tokens={{ amount: 41, bound: 'exact' }} money={nothing} elsewhere={0} />);
        expect(screen.getTextContent()).toContain(t('usage.board.page.noCostFactsTitle'));
        expect(screen.getTextContent()).not.toContain(billed(0));
        await screen.update(<WorkUsed rows={[]} workers={workers} tokens={nothing} money={nothing} elsewhere={0} />);
        expect(screen.getTextContent()).toContain(t('usage.board.sources.coverageUnknown'));
        expect(screen.getTextContent()).not.toContain(t('stayInCharge.usedNothing'));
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
            const screen = await renderScreenWithHappierUi(<ModalProvider><WorkMenu scope={home.scope} /></ModalProvider>);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Helper behind hidden branch');
            expect(screen.getTextContent()).toContain('Hidden helper');
            expect(screen.getTextContent()).not.toContain(t('usage.board.page.atLeast'));
            const requestSessionIds = () => home.requests().flatMap(request => UsageAnalyticsQueryBatchRequestSchema.parse(request.input)
                .queries.map(query => query.filters?.sessionIds));
            expect(requestSessionIds()).toEqual([['behindHidden', 'helper', 'hidden', 'lead']]);

            await React.act(async () => { setScreenSharingPrivacyActive(true); });
            await expect.poll(() => screen.getTextContent()).toContain(t('usage.board.charts.coveragePartialShort'));
            expect(screen.getTextContent()).not.toContain('Hidden helper');
            expect(screen.getTextContent()).not.toContain('Helper behind hidden branch');
            expect(screen.findByTestId('session-work-used')).toBeNull();
            expect(home.requests()).toHaveLength(1);

            await React.act(async () => { Modal.hideAll(); });
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            const visible = screen.getTextContent();
            expect(visible).toContain(t('usage.board.page.atLeast'));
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
            const screen = await renderScreenWithHappierUi(<ModalProvider><WorkMenu scope={home.scope} /></ModalProvider>);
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

    it('keeps Usage incomplete until the ordinary Home listing has finished', async () => {
        const home = await setupHome({ hasMoreSessions: true });
        try {
            installJob(home.scope, {
                lead: report('lead', 'Lead', null, null),
                helper: report('helper', 'Visible helper', 'lead', null),
            });
            const screen = await renderScreenWithHappierUi(<ModalProvider><WorkMenu scope={home.scope} /></ModalProvider>);
            await screen.pressByTestIdAsync('work-used-action');
            await expect.poll(() => screen.getTextContent()).toContain('Visible helper');
            expect(screen.getTextContent()).toContain(t('usage.board.page.atLeast'));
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
            const screen = await renderScreenWithHappierUi(<ModalProvider><WorkMenu scope={home.scope} /></ModalProvider>);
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
            const screen = await renderScreenWithHappierUi(<ModalProvider><WorkMenu scope={home.scope} /></ModalProvider>);
            await screen.pressByTestIdAsync('work-used-action');
            expect(screen.getTextContent()).toContain(t('stayInCharge.usedWithoutOthers', { count: 2 }));
            expect(screen.getTextContent()).toContain(t('usage.board.sources.coverageUnknown'));
            expect(screen.findByTestId('session-work-used-loading')).toBeNull();
            expect(home.requests()).toHaveLength(0);
            await screen.unmount();
        } finally {
            await home.dispose();
        }
    });
});
