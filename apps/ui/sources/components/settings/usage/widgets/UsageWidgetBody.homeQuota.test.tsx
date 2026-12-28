import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { buildProviderAccountUsagePageProjectionV1, packProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { ProviderAccountUsageDaySummaryBatchReadV1Schema } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, QualifiedConnectedAccountGroupV4Schema, QualifiedProviderAccountUsageRecordResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { PENDING_RESET_STARTS_READ_BATCH_PATH } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { UsageAnalyticsQueryBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { collectUsageAnalyticsBatchDelivery, projectUsageAnalyticsBatchDelivery } from '@happier-dev/protocol/usage/usageCost';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { WidgetInstanceRefV1 } from '@happier-dev/protocol/widgets';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createRootLayoutFeaturesResponse, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { serveProviderUsageCoverage } from '@/dev/testkit/harness/providerUsageCoverageHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { resolveUiUsageQueryAccountContext } from '@/sync/api/account/usageQueryResource';
import { storage } from '@/sync/domains/state/storageStore';
import { readMountedUsageWidgetRefresh } from '@/sync/domains/usage/mountedUsageWidgetRefresh';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { UsageWidgetBody } from './UsageWidgetBody';
import { UsageWidgetBatchProvider, useUsageWidgetModel } from './usageWidgetBatch';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
afterEach(() => { standardCleanup(); vi.restoreAllMocks(); });

const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'personal' };
const source = { bindingKind: 'account', ref } as const;
const profile = { connectedAccountsV4: [{
    ref, status: 'connected' as const, authenticationModeId: 'manual', revisionSemantics: 'revisioned' as const,
    credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [],
}] };
const quotaPath = '/v4/connect/qualified/provider-account-usage/';
const quotaResolvePath = `${quotaPath}sources/resolve`;
const quotaRecordPath = `${quotaPath}record`;
const quotaSummaryPath = `${quotaPath}day-summaries`;
const accountingPath = '/v2/usage/query-batch';

const sessionId = 'fixture-session';
const sessionGroup = QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1, ref: { service: ref.service, groupId: 'session-pool' }, incarnation: 'incarnation',
    displayName: 'Session pool', policy: { strategy: 'priority' }, activeConnectedAccountId: 'personal', generation: 1,
    runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
    members: [{ v: 1, connectedAccountId: 'personal', priority: 1, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }],
});
const sessionPlanInput = { session: sessionId, period: { relative: '30days' } };

function SessionPlanProbe({ observe }: Readonly<{ observe: (slice: UsageQueryResultSlice | null) => void }>) {
    const { model } = useUsageWidgetModel(sessionPlanInput, 'usage_plan_fit');
    React.useEffect(() => { observe(model.slice); }, [observe, model.slice]);
    return null;
}

function isSessionQuotaBatch(body: unknown) {
    return ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(body).queries.every(query => 'teamQuotaForSession' in query);
}

async function openQuotaSurface(
    id: 'usage_resets' | 'usage_plan_fit' | 'usage_projections',
    displayedHome: 'project' | 'front',
    observeSession?: (slice: UsageQueryResultSlice | null) => void,
) {
    let accountingRevision = 0;
    const now = Date.now();
    const previous = storage.getState();
    const fixture = await serveAccountHomes({
        homes: ['project', 'front'].map(key => ({
            key, serverUrl: `https://${key}-quota-widget.test`, accountId: `${key}-account`, currentAccount: true,
            profile: observeSession && key === 'project' ? { ...profile, connectedAccountGroupsV4: [sessionGroup] } : profile,
        })),
        route(request) {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({
                    features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
                }));
            }
            if (request.path === PENDING_RESET_STARTS_READ_BATCH_PATH) {
                return Response.json({ entries: [], unboundEntries: [] });
            }
            if (request.path === accountingPath) {
                const batch = UsageAnalyticsQueryBatchRequestSchema.parse(request.body);
                const eventCount = ++accountingRevision;
                return Response.json(collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery({
                    v: 1, results: batch.queries.map(query => ({ query, value: { v: 1, totals: { eventCount,
                        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                        cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' },
                    } } })),
                }, batch, false)));
            }
            if (!request.path.startsWith(quotaPath)) return undefined;
            if (request.path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH && isSessionQuotaBatch(request.body)) {
                return new Response(JSON.stringify({
                    index: 0, kind: 'team_quota_for_session', value: { ok: false, reasonCode: 'not_bound' },
                }) + '\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
            }
            const recordKey = { providerId: 'codex', accountSubjectId: `${request.home}-provider-personal`,
                subjectKind: 'account', quotaScope: 'account' } as const;
            const recordId = buildProviderAccountUsageRecordId(recordKey);
            const availableCount = request.home === 'project' ? 3 : 1;
            const resolved = { source, recordId, providerAccountId: recordKey.accountSubjectId, fetchedAt: now, staleAfterMs: 600_000 };
            const record = QualifiedProviderAccountUsageRecordResponseV4Schema.parse({
                content: { t: 'plain', v: {
                    v: 1, recordKey, recordId, providerId: recordKey.providerId,
                    accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
                    observedAtMs: now, fetchedAtMs: now, staleAfterMs: 600_000,
                    source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [],
                    recoveryCredits: { availableCount, credits: Array.from({ length: availableCount }, (_, index) => ({
                        id: `${request.home}-credit-${index}`, kind: 'usage_limit_reset', status: 'available',
                    })) },
                } },
                metadata: { fetchedAt: now, staleAfterMs: 600_000, status: 'ok' }, sources: [source],
            });
            if (request.path === quotaResolvePath) return Response.json(resolved);
            if (request.path === quotaRecordPath) return Response.json(record);
            if (request.path === quotaSummaryPath) return Response.json({ summaries: [], missingDays: [] });
            return serveProviderUsageCoverage(request, {
                resolve: () => resolved,
                readRecord: () => record,
                readProjection: (_recordId, demand) => ({
                    projection: { recordId, demand, frontier: null, observationCount: 0,
                        content: { t: 'plain', v: packProviderAccountUsagePageProjectionV1(buildProviderAccountUsagePageProjectionV1({
                            recordId, range: demand.range, history: { entries: [], nextCursor: null },
                        })) } },
                    complete: true,
                }),
            });
        },
    });
    try {
        const front = fixture.homes.front!;
        const credentials = await TokenStorage.getCredentialsForServerUrl(front.serverUrl);
        if (!credentials) throw new Error('Missing focused Home credentials');
        // The focused Home bootstraps independently of anything the widget reads.
        await vi.waitFor(() => expect(fixture.httpRequests.some(request =>
            request.home === 'front' && request.path === '/v1/account/profile')).toBe(true));
        const frontScope = { serverId: front.id, accountId: 'front-account' };
        storage.getState().activateProfileScope(frontScope);
        await storage.getState().activateSettingsScope(frontScope);
        storage.getState().applyProfile({ ...storage.getState().profile, ...profile, id: frontScope.accountId });

        const serverId = fixture.homes[displayedHome]!.id;
        const accountId = `${displayedHome}-account`;
        const scope = { serverId, accountId };
        const authority = observeSession ? (await resolveUiUsageQueryAccountContext(scope))?.accountLifetime : undefined;
        if (observeSession && !authority) throw new Error('Missing second Home Session authority');
        const firstRequest = fixture.httpRequests.length;
        const widget: WidgetInstanceRefV1 = { instanceId: id, surface: {
            serverId, accountId, owner: { kind: 'project', projectId: 'fixture-project' },
        } };
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            {observeSession
                ? <UsageWidgetBatchProvider authority={authority} clauses={{ session: sessionId }}>
                    <SessionPlanProbe observe={observeSession} />
                </UsageWidgetBatchProvider>
                : <UsageWidgetBody id={id} input={{ projects: ['fixture-project'], period: { relative: '30days' } }}
                    serverId={serverId} testID="project-widget" widgetInstanceId={widget.instanceId} widgetSurface={widget.surface} />}
        </InjectedAuthProvider>);
        return {
            screen, widget, scope,
            opening: () => fixture.httpRequests.slice(firstRequest),
            dispose: async () => {
                try { await screen.unmount(); }
                finally { await fixture.dispose(); storage.setState(previous); }
            },
        };
    } catch (error) {
        await fixture.dispose();
        storage.setState(previous);
        throw error;
    }
}

it.each([
    { displayedHome: 'project', count: 3, profileRequests: ['project'] },
    { displayedHome: 'front', count: 1, profileRequests: [] },
] as const)('shows the signed-in Project wallet on $displayedHome with only that Home’s quota', async ({ displayedHome, count, profileRequests }) => {
    const mounted = await openQuotaSurface('usage_resets', displayedHome);
    try {
        await vi.waitFor(() => expect(mounted.screen.getTextContent()).toContain(`connectedServicesCollection.usageResetsCount(count=${count})`));
        const opening = mounted.opening();
        expect(opening.filter(request => request.path === '/v1/account/profile').map(request => request.home)).toEqual(profileRequests);
        expect(opening.filter(request => request.path.startsWith(quotaPath))
            .map(request => ({ home: request.home, accountId: request.accountId, path: request.path }))).toEqual([
            { home: displayedHome, accountId: mounted.scope.accountId, path: PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH },
        ]);
        expect(opening.filter(request => request.path === PENDING_RESET_STARTS_READ_BATCH_PATH).map(request => request.home)).toEqual([displayedHome]);
        expect(opening.filter(request => request.path === accountingPath)).toEqual([]);
    } finally {
        await mounted.dispose();
    }
});

it.each(['usage_plan_fit', 'usage_projections'] as const)('%s refreshes the same Home that owns the Project widget', async id => {
    const mounted = await openQuotaSurface(id, 'project');
    const rosterAndQuota = () => mounted.opening().filter(request => request.path === '/v1/account/profile' || request.path.startsWith(quotaPath))
        .map(request => ({ home: request.home, accountId: request.accountId, path: request.path }));
    const projectRead = (path: string) => ({ home: 'project', accountId: mounted.scope.accountId, path });
    const opening = [projectRead('/v1/account/profile'), projectRead(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH)];
    try {
        await vi.waitFor(() => expect(rosterAndQuota()).toEqual(opening));
        await vi.waitFor(() => expect(mounted.screen.findByTestId('project-widget')).not.toBeNull());
        await flushHookEffects({ cycles: 4 });
        expect(rosterAndQuota()).toEqual(opening);
        expect(mounted.opening().filter(request => request.path === PENDING_RESET_STARTS_READ_BATCH_PATH)).toEqual([]);
        expect(mounted.opening().filter(request => request.path === accountingPath).map(request => request.home))
            .toEqual(id === 'usage_plan_fit' ? ['project'] : []);
        const refresh = readMountedUsageWidgetRefresh(mounted.widget, id, mounted.scope);
        expect(refresh).toBeDefined();
        await act(async () => {
            const result = await refresh?.refresh({ surface: 'ui', authority: 'present_user', serverId: mounted.scope.serverId,
                expectedAccountId: mounted.scope.accountId });
            expect(result).toEqual({ ok: true, result: { status: 'refreshed' } });
        });
        expect(rosterAndQuota()).toEqual([
            ...opening, projectRead('/v1/account/profile'), projectRead(quotaResolvePath),
            projectRead(quotaRecordPath), projectRead(quotaSummaryPath),
        ]);
    } finally {
        await mounted.dispose();
    }
});

it('keeps the background Home roster quiet when an open Plan Fit only receives accounting changes', async () => {
    const mounted = await openQuotaSurface('usage_plan_fit', 'project');
    const reads = (path: string) => mounted.opening().filter(request => request.path === path).map(request => request.home);
    try {
        await vi.waitFor(() => expect(mounted.screen.findByTestId('project-widget')).not.toBeNull());
        await flushHookEffects({ cycles: 4 });
        for (const expectedAccountingReads of [2, 3]) {
            publishHomeAccountChange(mounted.scope.serverId, [], {
                changeKinds: ['account'], usageQueryAffects: true, usageAccountingChange: { sessionId: null },
            });
            await vi.waitFor(() => expect(reads(accountingPath)).toHaveLength(expectedAccountingReads));
            await flushHookEffects({ cycles: 4 });
        }
        expect(reads(PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH)).toEqual(['project']);
        expect(reads('/v1/account/profile')).toEqual(['project']);
    } finally {
        await mounted.dispose();
    }
});

it('retains the second Home Session’s pool and allowance across two accounting updates', async () => {
    const observed: { slice: UsageQueryResultSlice | null } = { slice: null };
    const mounted = await openQuotaSurface('usage_plan_fit', 'project', slice => { observed.slice = slice; });
    const quotaBatches = () => mounted.opening().filter(request => request.path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH);
    try {
        await vi.waitFor(() => {
            expect(observed.slice?.accounting?.totals.eventCount).toBe(1);
            expect(observed.slice?.pools).toMatchObject([{ group: sessionGroup.ref, activeAccountId: 'personal' }]);
            expect(observed.slice?.quota?.[0]?.current?.recoveryCredits?.availableCount).toBe(3);
        });
        const retainedPools = observed.slice?.pools;
        for (const eventCount of [2, 3]) {
            publishHomeAccountChange(mounted.scope.serverId, [sessionId], {
                changeKinds: ['session'], usageQueryAffects: true, usageAccountingChange: { sessionId },
            });
            await vi.waitFor(() => expect(observed.slice?.accounting?.totals.eventCount).toBe(eventCount));
            expect(observed.slice?.pools).toEqual(retainedPools);
            expect(observed.slice?.quota?.[0]?.current?.recoveryCredits?.availableCount).toBe(3);
        }
        expect(quotaBatches().map(request => request.home)).toEqual(['project', 'project']);
        expect(quotaBatches().filter(request => isSessionQuotaBatch(request.body))).toHaveLength(1);
        expect(mounted.opening().filter(request => request.path === '/v1/account/profile').map(request => request.home)).toEqual(['project']);
    } finally {
        await mounted.dispose();
    }
});
