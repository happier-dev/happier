import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { buildProviderAccountUsageDaySummaryV1, PROVIDER_ACCOUNT_USAGE_DAY_MS, ProviderAccountUsageDaySummaryBatchReadV1Schema, ProviderAccountUsageDaySummaryBatchFrameV1Schema, type ProviderAccountUsageDaySummaryBatchFrameV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { QualifiedProviderAccountUsageHistoryRequestV4Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { PENDING_RESET_STARTS_READ_BATCH_PATH } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, type QualifiedProviderAccountUsageRecordResponseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import AgentInputResetStartPicker from './AgentInputResetStartPicker';

let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => {
    standardCleanup();
    retireActiveServerAccountScopeLifetime();
    invalidateUsageQueryResources();
    await home?.dispose();
    home = undefined;
});

it('settles the reset picker from quota demand without reading Session accounting', async () => {
    let accountingReads = 0;
    home = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: 'https://reset-picker.test', accountId: 'alice' }],
        route: request => {
            if (request.path === '/v2/usage/query') {
                accountingReads += 1;
                return Response.json({ v: 1, totals: { eventCount: 0,
                    tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                    cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } });
            }
            if (request.path === '/v1/account/encryption/currentness') {
                return Response.json({ mode: 'plain', version: 1, signingKeyFingerprint: null,
                    contentKeyFingerprint: null, updatedAt: 1 });
            }
            return undefined;
        },
    });
    const target = home.homes.home!;
    publishAppliedActiveServerSnapshot({ serverId: target.id, serverUrl: target.serverUrl, generation: 0 });
    storage.setState({ profileScope: { serverId: target.id, accountId: 'alice' },
        profile: AccountProfileSchema.parse({ id: 'alice' }) });
    const credentials = await TokenStorage.getCredentialsForServerUrl(target.serverUrl);
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
        <AgentInputResetStartPicker sessionId="session-a" accountLifetime={captureActiveServerAccountScopeLifetime()} onSelect={() => {}} />
    </InjectedAuthProvider>);
    await expect.poll(() => screen.findAllByType(SurfaceStateCard).some(card => card.props.kind === 'unavailable'
        && card.props.reason === t('usage.board.plans.resetStartNoReset'))).toBe(true);
    expect(accountingReads).toBe(0);
});

it('reads and selects only the addressed Session Home’s witnessed reset while another Home is focused', async () => {
    const now = Date.now() - 2_000;
    const dayStartAtMs = Math.floor(now / PROVIDER_ACCOUNT_USAGE_DAY_MS) * PROVIDER_ACCOUNT_USAGE_DAY_MS;
    const makeAllowance = (key: string, resetInMs: number) => {
        const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: `plan-${key}` };
        const source = { bindingKind: 'account' as const, ref };
        const recordKey = { providerId: 'codex', accountSubjectId: ref.accountId, subjectKind: 'account' as const, quotaScope: 'account' as const };
        const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({
            v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'codex', accountSubject: { kind: 'providerSubject', id: ref.accountId },
            observedAtMs: now, fetchedAtMs: now, staleAfterMs: 600_000, source: 'providerHttp',
            confidence: 'confirmed', state: 'loaded_data',
            meters: [{ meterId: `window-${key}`, label: `Window ${key}`, used: 40, limit: 100, usedPct: 40, utilizationPct: 40,
                unit: 'count', status: 'ok', resetsAt: now + resetInMs, windowDurationMs: 18_000_000 }],
        });
        const record: ReturnType<typeof QualifiedProviderAccountUsageRecordResponseV4Schema.parse> = { content: { t: 'plain', v: snapshot },
            metadata: { fetchedAt: now, staleAfterMs: 600_000, status: 'ok' }, sources: [source] };
        const resolution = { source, recordId: snapshot.recordId, providerAccountId: ref.accountId,
            fetchedAt: now, staleAfterMs: 600_000 };
        const profile = AccountProfileSchema.parse({ id: `account-${key}`, connectedAccountsV4: [{
            ref, status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [],
        }] });
        const witness = { id: `witness-${key}`, observedAtMs: now };
        const summary = buildProviderAccountUsageDaySummaryV1({ recordId: snapshot.recordId, dayStartAtMs,
            snapshots: [snapshot], completeDayHistory: true });
        return { source, snapshot, record, resolution, profile, witness, summary };
    };
    const allowances = { a: makeAllowance('a', 1_800_000), b: makeAllowance('b', 3_600_000) };
    const prefix = '/v4/connect/qualified/provider-account-usage/';
    home = await serveAccountHomes({
        homes: (['b', 'a'] as const).map(key => ({
            key, serverUrl: `https://reset-picker-${key}.test`, accountId: `account-${key}`,
            profile: allowances[key].profile, currentAccount: true,
        })),
        route: request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse());
            }
            const allowance = request.home === 'a' ? allowances.a : allowances.b;
            if (request.path === '/v4/connect/qualified/quotas') {
                return Response.json({
                    ref: allowance.source.ref, sourceResolution: allowance.resolution,
                    content: { t: 'plain', v: {
                        v: 1, ref: allowance.source.ref, activeAccountId: allowance.source.ref.accountId,
                        fetchedAt: now, staleAfterMs: 600_000, planLabel: null, accountLabel: null,
                        meters: allowance.snapshot.meters,
                    } },
                    metadata: allowance.record.metadata,
                });
            }
            if (request.path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) {
                const { queries } = ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(request.body);
                const frames = queries.flatMap((query, index): ProviderAccountUsageDaySummaryBatchFrameV1[] => {
                    if ('teamQuotaForSession' in query) return [{ index, kind: 'team_quota_for_session',
                        value: { ok: false, reasonCode: 'not_bound' } }];
                    const frames: ProviderAccountUsageDaySummaryBatchFrameV1[] = [];
                    if ('source' in query) {
                        frames.push({ index, kind: 'source', value: allowance.resolution });
                        if (query.includeCurrent) frames.push({ index, kind: 'record', value: { status: 'resolved', body: allowance.record } });
                    }
                    if ('includeCoverage' in query && query.includeCoverage) frames.push({ index, kind: 'summary',
                        value: { status: 'resolved', summaries: [{
                            dayStartAtMs, content: { t: 'plain', v: allowance.summary },
                            coverage: { observationCount: 1, frontier: allowance.witness },
                        }], missingDays: [] } });
                    if ('projection' in query && query.projection) frames.push({ index, kind: 'projection',
                        value: { status: 'resolved', etag: null, body: { projection: null, complete: false } } });
                    return frames;
                });
                return new Response(frames.map(frame => JSON.stringify(ProviderAccountUsageDaySummaryBatchFrameV1Schema.parse(frame)) + '\n').join(''),
                    { headers: { 'content-type': 'application/x-ndjson' } });
            }
            if (request.path === prefix + 'sources/resolve') return Response.json(allowance.resolution);
            if (request.path === prefix + 'record') return Response.json(allowance.record);
            if (request.path === prefix + 'history') {
                if (request.method === 'HEAD') return new Response(null, { status: 405 });
                if (request.method === 'PUT') return Response.json({ success: true });
                const query = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema,
                    request.url.searchParams.get('query'));
                return Response.json('projection' in query ? { projection: null, complete: false } : {
                    entries: [{ ...allowance.witness, record: allowance.record }], nextCursor: null,
                });
            }
            if (request.path === PENDING_RESET_STARTS_READ_BATCH_PATH) return Response.json({ entries: [] });
            return undefined;
        },
    });
    const a = home.homes.a!;
    const b = home.homes.b!;
    publishAppliedActiveServerSnapshot({ serverId: a.id, serverUrl: a.serverUrl, generation: 0 });
    storage.setState({ profileScope: { serverId: a.id, accountId: 'account-a' }, profile: allowances.a.profile });
    const credentials = await TokenStorage.getCredentialsForServerUrl(a.serverUrl);
    const focused = captureActiveServerAccountScopeLifetime();
    expect(focused?.scope.serverId).toBe(a.id);
    expect(getActiveServerSnapshot().serverId).toBe(a.id);
    const onSelect = vi.fn();
    function ViewedSession() {
        const { binding } = useServerCredentialAccountScopeBinding(b.id);
        return binding ? <AgentInputResetStartPicker sessionId="same-session" accountLifetime={binding} onSelect={onSelect} /> : null;
    }
    const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><ViewedSession /></InjectedAuthProvider>);
    try {
        const quotaReads = () => home!.requests.filter(request => request.path.startsWith(prefix)
            || request.path === '/v4/connect/qualified/quotas');
        await expect.poll(() => Array.from(new Set(quotaReads().map(request => request.accountId)))).toEqual(['account-b']);
        const optionId = (key: 'a' | 'b') => `agent-input-reset-start-option.happier.agent.codex/openai-codex:plan-${key}:window-${key}`;
        await expect.poll(() => screen.findHostByTestId(optionId('b')) ? true : {
            text: screen.getTextContent(),
            reads: [...new Set(home!.httpRequests.map(request =>
                [request.home, request.accountId, request.method, request.path].join(' ')))],
        }).toBe(true);
        expect(screen.findHostByTestId(optionId('a'))).toBeNull();
        await screen.pressByTestIdAsync(optionId('b'));
        expect(onSelect).toHaveBeenCalledExactlyOnceWith({
            source: allowances.b.source, recordId: allowances.b.snapshot.recordId,
            meterId: 'window-b', witness: { id: 'witness-b', observedAtMs: now },
        });
        expect(new Set(quotaReads().map(request => request.home))).toEqual(new Set(['b']));
        expect(captureActiveServerAccountScopeLifetime()).toBe(focused);
        expect(getActiveServerSnapshot().serverId).toBe(a.id);
    } finally { await screen.unmount(); }
});
