import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderAccountUsageSnapshotV1Schema, buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { createDeferred, createRenderCommitCounter, createRootLayoutFeaturesResponse, flushHookEffects, renderHook, renderScreen, standardCleanup, useRenderCommitCounter } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { updateEffectiveHomeViewState } from '@/sync/domains/server/selection/homeViewSelectionState';
import { storage } from '@/sync/domains/state/storageStore';
import * as usageCache from '@/sync/domains/connectedServices/accountUsage/providerAccountUsageCache';
import { getProviderAccountUsageCacheState, subscribeProviderAccountUsageCache, updateProviderAccountUsageCacheEntries } from '@/sync/domains/connectedServices/accountUsage/providerAccountUsageCache';
import { buildProviderAccountUsageScopeKey } from '@/sync/domains/connectedServices/accountUsage/providerAccountUsageLoadRoute';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { handleEphemeralSocketUpdate } from '@/sync/engine/socket/socket';
import { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { createQualifiedQuotaTestHarness, quotaTestProviderUsageSnapshot, quotaTestProviderUsageResponse,
    quotaTestRef, quotaTestResponse, quotaTestSnapshot } from './qualifiedConnectedAccountQuotaTestHarness';
import { useProviderAccountUsageSnapshots } from './useProviderAccountUsageSnapshots';
import { useQualifiedConnectedAccountQuota } from './useQualifiedConnectedAccountQuota';
import { ConnectedAccountIndexLiveFacts } from '@/components/settings/connectedServices/index/ConnectedAccountIndexRow';
import {
    buildQualifiedQuotaSnapshotScopeKey,
    getQualifiedQuotaSnapshotEntry,
    loadQualifiedQuotaSnapshotOnce,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { SurfaceAsOfLabel } from '@/components/ui/surfaces/SurfaceAsOfLabel';
import { useUsageSummary } from '@/components/hub/usage/useUsageSummary';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { Session } from '@/sync/domains/state/storageTypes';
import { writeProviderAccountUsageRecordIdToMetadata } from '@happier-dev/protocol/sessions/metadata/providerAccountUsageRefsV1';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

const runtime = vi.hoisted(() => ({ active: true, listeners: new Set<() => void>() }));
// Visibility is an environment boundary. Auth, Home, mode, features, cache and opening remain real.
vi.mock('@/utils/runtime/isRuntimeActive', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/runtime/isRuntimeActive')>(),
    isRuntimeActive: () => runtime.active,
    subscribeToRuntimeActiveChange: (listener: () => void) => {
        runtime.listeners.add(listener); return () => runtime.listeners.delete(listener);
    },
}));
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
installDisconnectedServerSocketBoundary();

function makeUsageSnapshot(subject = 'provider-work') {
    const base = quotaTestProviderUsageSnapshot();
    const recordKey = { ...base.recordKey, accountSubjectId: subject };
    return ProviderAccountUsageSnapshotV1Schema.parse({ ...base, recordKey, recordId: buildProviderAccountUsageRecordId(recordKey),
        accountSubject: { kind: 'providerSubject', id: subject } });
}

it('starts one cold record read while the Account mode request is pending and waits to open it', async () => {
    const account = createProviderSettingsAccountHarness();
    const mode = createDeferred<{ body: { mode: 'plain'; updatedAt: number } }>();
    const snapshot = makeUsageSnapshot('cold-mode-usage');
    // This reader intentionally has no settled socket identity to borrow.
    const credentials = { token: 'fixture-cold-provider-usage' };
    const readMode = vi.fn(() => mode.promise);
    const readUsage = vi.fn(() => ({ body: quotaTestProviderUsageResponse(snapshot) }));
    const openMode = () => mode.resolve({ body: { mode: 'plain', updatedAt: 0 } });
    try {
        const { serverId } = await account.restore({ machines: [], features: createRootLayoutFeaturesResponse(),
            settings: { featureToggles: { connectedServices: true, 'connectedServices.quotas': true } } });
        account.home.answer(serverId, 'GET /v1/account/encryption', { select: readMode });
        account.home.answer(serverId, 'GET /v4/connect/qualified/provider-account-usage/record', { select: readUsage });
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), {
            wrapper: ({ children }) => React.createElement(InjectedAuthProvider, { credentials, children }),
        });
        try {
            await vi.waitFor(() => expect(readMode).toHaveBeenCalledTimes(1));
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toBeNull();
            await vi.waitFor(() => expect(readUsage).toHaveBeenCalledTimes(1));
            await act(async () => { openMode(); });
            await vi.waitFor(() => expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot));
            expect(readUsage).toHaveBeenCalledTimes(1);
        } finally {
            openMode();
            await hook.unmount();
        }
    } finally {
        standardCleanup();
        await account.reset();
        resetServerFeaturesClientForTests();
    }
});

describe('useProviderAccountUsageSnapshots', () => {
    let boundary: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>>;
    function Wrapper({ children }: React.PropsWithChildren) {
        return React.createElement(InjectedAuthProvider, { credentials: boundary.account.credentials, children });
    }
    async function installFeatures() {
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: boundary.account.home.serverIdentityId! },
            connectedServices: { credentialDelete: { revisionGuard: true }, qualifiedAccounts: { protocolVersion: 4 } },
        } });
        boundary.features.mockImplementation(async () => Response.json(features));
        primeServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId, snapshot: { status: 'ready', features } });
        storage.getState().applySettingsLocal({ featureToggles: { connectedServices: true, 'connectedServices.quotas': true } });
        await updateEffectiveHomeViewState(current => ({ ...current, activeTargetKind: 'server',
            activeTargetId: getActiveServerSnapshot().serverId }), { scope: 'device' });
    }
    async function connectForWakeCounts(options?: Parameters<typeof createQualifiedQuotaTestHarness>[0]) {
        await boundary.dispose();
        boundary = await createQualifiedQuotaTestHarness({
            ...options, configureSocket: configureConnectedServerSocketBoundary,
            request: async (input, init) => {
                const pathname = new URL(String(input)).pathname;
                const response = await options?.request?.(input, init);
                return response ?? (pathname === '/v1/account/profile'
                    ? Response.json(AccountProfileSchema.parse({ id: 'quota-account' }))
                    : pathname === '/v1/machines' ? null : createEmptyAccountBootstrapHttpResponse(pathname, init));
            },
        });
        await installFeatures();
        const { fetchAccountEncryptionIdentity } = await import('@/sync/api/account/apiAccountEncryptionMode');
        await fetchAccountEncryptionIdentity(boundary.account.credentials, { usage: 'identity' });
        await flushHookEffects({ cycles: 16, turns: 16 });
    }
    function wake() { publishHomeAccountChange(getActiveServerSnapshot().serverId,
        [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] }); }
    async function active(value: boolean) {
        await act(async () => { runtime.active = value; for (const listener of [...runtime.listeners]) listener(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
    }
    beforeEach(async () => {
        standardCleanup(); runtime.active = true; resetServerFeaturesClientForTests();
        boundary = await createQualifiedQuotaTestHarness(); await installFeatures();
    });
    afterEach(async () => {
        standardCleanup(); await boundary.dispose(); resetServerFeaturesClientForTests();
        vi.useRealTimers(); vi.restoreAllMocks();
    });

    it('shares Home and Connected Account meter acquisition and leaves settled or hidden Home without Provider connection reads', async () => {
        const snapshot = quotaTestProviderUsageSnapshot();
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse({ ...quotaTestSnapshot, meters: snapshot.meters })));
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [{ ref: quotaTestRef,
            status: 'connected', authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision: 'revision-1',
            configurationReady: true, configurationRevision: null, scopes: [] }] });
        let home!: ReturnType<typeof useUsageSummary>;
        let meter!: ReturnType<typeof useProviderAccountUsageSnapshots>;
        function HomeReader() { home = useUsageSummary({ load: 'visible' }); return null; }
        function MeterReader() {
            const quota = useQualifiedConnectedAccountQuota(quotaTestRef);
            meter = useProviderAccountUsageSnapshots(quota.usageRecordId ? [quota.usageRecordId] : []);
            return null;
        }
        // Home, the existing account detail meter, and a second meter share the real
        // authority stores. Neither qualified quota transport nor PAU record opening is mocked.
        const page = (visible: boolean, peers: boolean) => React.createElement(Wrapper, null,
            React.createElement(PluginSurfaceFocusEligibilityProvider, { active: visible, presentationActive: visible,
                children: React.createElement(HomeReader) }), peers ? React.createElement(React.Fragment, null,
                React.createElement(MeterReader), React.createElement(MeterReader)) : null);
        const screen = await renderScreen(page(true, true));
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(home.accounts).toEqual([expect.objectContaining({ accountId: quotaTestRef.accountId, state: 'ready' })]);
        expect(meter.snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        expect(boundary.read).toHaveBeenCalledTimes(1);
        expect(boundary.usageRead).toHaveBeenCalledTimes(1);
        const connectionReads = () => boundary.socket.mock.calls.filter(([, method]) => method === RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH);
        expect(connectionReads()).toHaveLength(0);
        vi.useFakeTimers();
        // Exercise the real source-status producer while the minute settles;
        // those pushes change no Provider allowance or its admitted record.
        for (let index = 0; index < 12; index++) await act(async () => {
            await handleEphemeralSocketUpdate({ sourceServerId: getActiveServerSnapshot().serverId,
                update: { type: 'usage-sources-invalidated', machineId: 'idle-source-machine', installationId: 'idle-source-installation' },
                addActivityUpdate: () => {}, addMachineActivityUpdate: () => {},
                getSessionEncryption: () => null, getSession: () => undefined, applyMessages: () => {},
            });
            await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(boundary.read).toHaveBeenCalledTimes(1);
        expect(boundary.usageRead).toHaveBeenCalledTimes(1);
        expect(connectionReads()).toHaveLength(0);
        const changed = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 1, planLabel: 'Changed allowance plan' };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse({ ...quotaTestSnapshot,
            fetchedAt: changed.fetchedAtMs, planLabel: changed.planLabel ?? null, meters: changed.meters })));
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(changed)));
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(meter.snapshotsByRecordId[snapshot.recordId]).toEqual(changed);
        expect(boundary.read).toHaveBeenCalledTimes(2);
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        const wakeObservation = () =>
            publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                changeKinds: ['account'], providerAccountUsageRecordIds: [snapshot.recordId],
            });
        const later = changed.fetchedAtMs + 30_000;
        boundary.usageRead.mockImplementation(async () => Response.json({ ...quotaTestProviderUsageResponse({
            ...changed, fetchedAtMs: later, observedAtMs: later,
        }), sources: [{ bindingKind: 'account', ref: quotaTestRef }] }));
        await act(async () => { wakeObservation(); });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(home.asOf, 'Home presentation uses the newer observation').toBe(later);
        expect(meter.snapshotsByRecordId[snapshot.recordId]?.fetchedAtMs).toBe(later);
        expect(boundary.read).toHaveBeenCalledTimes(2);
        expect(boundary.usageRead).toHaveBeenCalledTimes(3);

        const newer = { ...changed, observedAtMs: later + 1, fetchedAtMs: later + 1, planLabel: 'Another allowance plan' };
        boundary.usageRead.mockImplementation(async () => Response.json({ ...quotaTestProviderUsageResponse(newer),
            sources: [{ bindingKind: 'account', ref: quotaTestRef }] }));
        await act(async () => { wakeObservation(); });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(home.asOf).toBe(newer.fetchedAtMs);
        expect(meter.snapshotsByRecordId[snapshot.recordId]).toEqual(newer);
        expect(boundary.read).toHaveBeenCalledTimes(2);
        expect(boundary.usageRead, 'Home and both meters share the changed record').toHaveBeenCalledTimes(4);
        await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
        expect(boundary.read).toHaveBeenCalledTimes(2);
        expect(boundary.usageRead).toHaveBeenCalledTimes(4);
        expect(connectionReads()).toHaveLength(0);
        await screen.update(page(false, false));
        boundary.read.mockClear(); boundary.usageRead.mockClear();
        await act(async () => { wake(); await vi.advanceTimersByTimeAsync(10 * 60_000); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).not.toHaveBeenCalled();
        expect(boundary.usageRead).not.toHaveBeenCalled();
        expect(connectionReads()).toHaveLength(0);
        await screen.unmount();
    });

    it('matches a cold opener and Plans price when quota and subscription clocks advance independently', async () => {
        await connectForWakeCounts();
        const { openProviderAccountUsageRecordV4 } = await import('@happier-dev/protocol/connect/providerAccountUsageHistory');
        const { projectProviderAccountSubscriptionMonetaryFacts } = await import('@happier-dev/protocol/connect/accountSubscription');
        const start = Date.now() - 10_000;
        const subscription = {
            status: 'subscribed' as const, renewal: 'on' as const, observedAtMs: start + 1_000, staleAfterMs: 5_000,
            currentPeriodStartAtMs: start, currentPeriodEndAtMs: start + 30_000,
            lastRefreshError: { code: 'network' as const, observedAtMs: start },
            monetaryFacts: [{ kind: 'paid' as const, amount: 20, currency: 'USD',
                source: { kind: 'provider' as const, id: 'fixture', version: '1' },
                effectiveAtMs: start, asOfMs: start, period: { startAtMs: start, endAtMs: start + 30_000 } }],
        };
        let reading = { ...quotaTestProviderUsageSnapshot(start + 1_000), subscription };
        const recordId = reading.recordId;
        const record = () => ({ ...quotaTestProviderUsageResponse(reading), sources: [{ bindingKind: 'account', ref: quotaTestRef }] });
        const { projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4 } =
            await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
        boundary.usageRead.mockImplementation(async () => Response.json(record()));
        const cold = () => openProviderAccountUsageRecordV4({ accountMode: 'plain', recordId, record: record() });
        const coldQualified = () => projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4({
            ref: quotaTestRef, snapshot: cold(),
        });
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(coldQualified())));
        const mounted = await renderHook(() => ({
            raw: useProviderAccountUsageSnapshots([recordId]),
            qualified: useQualifiedConnectedAccountQuota(quotaTestRef),
        }), { wrapper: Wrapper });
        try {
            await flushHookEffects({ cycles: 16, turns: 16 });
            const assertCold = () => {
                expect.soft(mounted.getCurrent().raw.snapshotsByRecordId[recordId]).toEqual(cold());
                expect.soft(mounted.getCurrent().qualified.snapshot).toEqual(coldQualified());
            };
            assertCold();
            const wake = async () => {
                await act(async () => {
                    publishHomeAccountChangeWake(getActiveServerSnapshot().serverId, {
                        t: 'account-change', changeKinds: ['account'],
                        entityIds: [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1, `provider-account-usage-record:${recordId}`],
                        sessionSystemRecords: [],
                    }, 'socket');
                });
                await flushHookEffects({ cycles: 16, turns: 16 });
            };
            const requests = boundary.requests.length;
            reading = { ...reading, fetchedAtMs: start + 5_500, observedAtMs: start + 5_500,
                subscription: { ...subscription, observedAtMs: start + 5_500 } };
            await wake();
            const price = (snapshot: Pick<ReturnType<typeof coldQualified>, 'subscription'> | null | undefined) =>
                projectProviderAccountSubscriptionMonetaryFacts({ subscription: snapshot?.subscription, nowMs: start + 6_500 }).paid;
            expect(price(cold())).toMatchObject({ amount: 20, currency: 'USD' });
            expect.soft(price(mounted.getCurrent().qualified.snapshot)).toEqual(price(coldQualified()));
            assertCold();
            const readRoute = { method: 'GET', path: '/v4/connect/qualified/provider-account-usage/record' };
            expect.soft(boundary.requests.slice(requests)).toEqual([readRoute]);

            for (const [fetch, observed] of [[5_600, 5_500], [5_700, 2_300]] as const) {
                reading = { ...reading, fetchedAtMs: start + fetch, observedAtMs: start + observed };
                const before = boundary.requests.length;
                await wake();
                await wake();
                assertCold();
                expect.soft(boundary.requests.slice(before)).toEqual([readRoute, readRoute]);
            }

            reading = { ...reading, subscription: { ...reading.subscription, observedAtMs: start + 5_750 } };
            const beforeIndependentSubscription = boundary.requests.length;
            await wake();
            assertCold();
            expect.soft(boundary.requests.slice(beforeIndependentSubscription)).toEqual([readRoute]);

            reading = { ...reading, subscription: { ...reading.subscription,
                lastRefreshError: { ...subscription.lastRefreshError, observedAtMs: start + 5_800 } } };
            const beforeIndependentError = boundary.requests.length;
            await wake();
            assertCold();
            expect.soft(boundary.requests.slice(beforeIndependentError)).toEqual([readRoute]);

            // The client misses a material body with new meters and a different subscription clock.
            const beforeMissedBody = boundary.requests.length;
            reading = { ...reading, fetchedAtMs: start + 6_000, observedAtMs: start + 2_000,
                subscription: { ...reading.subscription, observedAtMs: start + 5_750 },
                meters: reading.meters.map(meter => ({ ...meter, used: 70, remainingPct: 30 })) };
            await wake();
            assertCold();
            // The connected harness may still complete its independent Account Settings bootstrap here.
            // The Resource cost test counts all HTTP on a settled Home for this same addressed wake.
            expect.soft(boundary.requests.slice(beforeMissedBody).filter(request =>
                request.path !== '/v1/account/encryption/currentness' && request.path !== '/v2/account/settings',
            )).toEqual([readRoute]);
            const afterRecovery = boundary.requests.length;
            await wake();
            assertCold();
            expect(boundary.requests.slice(afterRecovery)).toEqual([readRoute]);
        } finally { await mounted.unmount(); }
    });

    it.each(['predecessor', 'current'] as const)('matches cold sealed Pace and quota clocks after reading the %s sealed body', async format => {
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { sealProviderAccountUsageSnapshot } = await import('@happier-dev/protocol/connect/accountUsage');
        const { openProviderAccountUsageRecordV4 } = await import('@happier-dev/protocol/connect/providerAccountUsageHistory');
        const { deriveProviderAccountUsagePace } = await import('@happier-dev/protocol/connect/deriveProviderAccountUsagePace');
        const { projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4: projectQuota } =
            await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const secret = new Uint8Array(32).fill(3);
        const material = { type: 'legacy' as const, secret, contentRoot: deriveAccountContentRootV2(secret) };
        const accountScopedWriteV2At = format === 'current' ? 1 : null;
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At });
        const credentials = { token: createAccountTokenForTests('quota-account', { currentAccount: true }),
            secret: Buffer.from(material.secret).toString('base64url') };
        await connectForWakeCounts({ credentials, accountMode: 'e2ee',
            request: async input => new URL(String(input)).pathname === '/v1/account/encryption/currentness'
                ? Response.json({ ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), accountScopedWriteV2At,
                // A current-write Account with an unfinished reseal wakes the reseal job on each profile apply; this test counts the read's own requests.
                ...(accountScopedWriteV2At === null ? {} : { accountScopedResealComplete: true as const }) }) : null,
        });
        const start = Date.now() - 4_000;
        const base = quotaTestProviderUsageSnapshot(start);
        const first = { ...base, staleAfterMs: 1_200,
            meters: base.meters.map(meter => ({ ...meter, utilizationPct: 40, resetsAt: start + 6_000,
                windowDurationMs: 7_000 })) };
        const { recordId } = first;
        let nonce = 0;
        const seal = (reading: typeof first) => {
            const { ciphertext } = sealProviderAccountUsageSnapshot({ writePolicy, material, snapshot: reading,
                randomBytes: length => new Uint8Array(length).fill(++nonce) });
            return { content: { t: 'encrypted' as const, c: ciphertext }, sources: [{ bindingKind: 'account', ref: quotaTestRef }],
                metadata: { fetchedAt: reading.fetchedAtMs, staleAfterMs: reading.staleAfterMs, status: 'ok' } };
        };
        let record = seal(first);
        const cold = () => openProviderAccountUsageRecordV4({ recordId, accountMode: 'e2ee', material, record });
        const coldQuota = () => projectQuota({ snapshot: cold(), ref: quotaTestRef });
        boundary.usageRead.mockImplementation(async () => Response.json(record));
        boundary.read.mockImplementation(async () => Response.json({ ...quotaTestResponse(coldQuota()),
            content: record.content }));
        const mounted = await renderHook(() => ({
            raw: useProviderAccountUsageSnapshots([recordId]),
            qualified: useQualifiedConnectedAccountQuota(quotaTestRef),
        }), { wrapper: Wrapper });
        try {
            await flushHookEffects({ cycles: 16, turns: 16 });
            const current = () => mounted.getCurrent().raw.snapshotsByRecordId[recordId];
            expect(current()).toEqual(cold());
            expect(mounted.getCurrent().qualified.snapshot).toEqual(coldQuota());
            const pace = (snapshot: NonNullable<ReturnType<typeof current>>) =>
                deriveProviderAccountUsagePace({ snapshot, meterId: 'weekly', nowMs: start + 1_400 });
            for (const [next, expectedPace] of [
                [{ ...first, fetchedAtMs: start + 1_000 }, 'unavailable'],
                [{ ...first, fetchedAtMs: start + 1_100, observedAtMs: start + 1_050 }, 'available'],
                [{ ...first, fetchedAtMs: start + 1_200, observedAtMs: start + 1_050,
                    meters: first.meters.map(meter => ({ ...meter, used: 60, remainingPct: 40, utilizationPct: 60 })) }, 'available'],
                [{ ...first, fetchedAtMs: start + 1_300 }, 'unavailable'],
            ] as const) {
                record = seal(next);
                const requests = boundary.requests.length;
                await act(async () => {
                    publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                        changeKinds: ['account'], providerAccountUsageRecordIds: [recordId],
                    });
                });
                await flushHookEffects({ cycles: 16, turns: 16 });
                expect.soft(current()).toEqual(cold());
                expect.soft(mounted.getCurrent().qualified.snapshot).toEqual(coldQuota());
                expect.soft(pace(cold()).status).toBe(expectedPace);
                expect.soft(pace(current()!)).toEqual(pace(cold()));
                expect.soft(boundary.requests.slice(requests)).toEqual([{ method: 'GET', path: '/v4/connect/qualified/provider-account-usage/record' }]);
            }
        } finally { await mounted.unmount(); }
    });

    it('opens a material wake with the connected Home mode and exactly one HTTP request', async () => {
        const { fetchAccountEncryptionIdentity } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const { readQualifiedConnectedAccountQuota } = await import('@/sync/api/account/qualifiedConnectedAccountQuotaTransport');
        let blockModeHttp = false;
        await boundary.dispose();
        boundary = await createQualifiedQuotaTestHarness({
            configureSocket: configureConnectedServerSocketBoundary,
            request: async input => blockModeHttp && new URL(String(input)).pathname.startsWith('/v1/account/encryption')
                ? Response.json({ error: 'unavailable' }, { status: 503 }) : null,
        });
        await installFeatures();
        await fetchAccountEncryptionIdentity(boundary.account.credentials, { usage: 'identity' });
        const reading = quotaTestProviderUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => Response.json({ ...quotaTestProviderUsageResponse(reading),
            sources: [{ bindingKind: 'account', ref: quotaTestRef }] }));
        // The connected Home finishes its own catch-up reads before the wake is counted.
        for (const path of ['/v2/sessions', '/v1/account/project-rows/list']) {
            await vi.waitFor(() => expect(boundary.requests.map(request => request.path)).toContain(path));
        }
        blockModeHttp = true;
        const requests = boundary.requests.length;
        const result = readQualifiedConnectedAccountQuota(boundary.context(), reading.recordId);
        await expect.soft(result).resolves.toMatchObject({ recordId: reading.recordId, snapshot: { fetchedAt: reading.fetchedAtMs } });
        expect(boundary.requests.slice(requests)).toEqual([{ method: 'GET', path: '/v4/connect/qualified/provider-account-usage/record' }]);
    });

    it('withdraws hidden presentation reads and renders without disturbing a visible peer, then reopens fresh', async () => {
        const snapshot = makeUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const counter = createRenderCommitCounter();
        let current!: ReturnType<typeof useProviderAccountUsageSnapshots>;
        let peerCurrent!: ReturnType<typeof useProviderAccountUsageSnapshots>;
        function ParkedReader() {
            useRenderCommitCounter(counter);
            current = useProviderAccountUsageSnapshots([snapshot.recordId]);
            return null;
        }
        function PeerReader() {
            peerCurrent = useProviderAccountUsageSnapshots([snapshot.recordId]);
            return null;
        }
        // The app has one Auth owner. Unmounting a separate injected Auth root
        // would withdraw getCurrentAuth and invalidate the surviving reader artificially.
        const page = (visible: boolean, peer: boolean) => React.createElement(Wrapper, null,
            React.createElement(PluginSurfaceFocusEligibilityProvider, { active: visible, presentationActive: visible,
                children: React.createElement(ParkedReader) }), peer ? React.createElement(PeerReader) : null);
        const screen = await renderScreen(page(false, false));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).not.toHaveBeenCalled();
        await screen.update(page(true, false));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(current.snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        await screen.update(page(true, true));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(1);
        await screen.update(page(false, true));
        await flushHookEffects({ cycles: 8, turns: 8 });
        counter.reset();
        const held = current;
        const fresh = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 1 };
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(fresh)));
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(peerCurrent.snapshotsByRecordId[snapshot.recordId]).toEqual(fresh);
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        expect(current).toBe(held);
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        await screen.update(page(false, false));
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        await screen.update(page(true, false));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(current.snapshotsByRecordId[snapshot.recordId]).toEqual(fresh);
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        await screen.unmount();
    });

    it('does no cache selection without a raw quota record and follows an admitted record when reopened', async () => {
        const snapshot = makeUsageSnapshot('gauge-resolved');
        const scope = buildProviderAccountUsageScopeKey({ ...getActiveServerSnapshot(),
            credentialScope: resolveAuthCredentialsScopeKey(boundary.account.credentials) });
        const publish = async (used: number) => {
            const value = { ...snapshot, meters: [{ ...snapshot.meters[0]!, used }] };
            await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries,
                [snapshot.recordId]: { snapshot: value, loading: false, hadError: false, nextFetchAtMs: Number.POSITIVE_INFINITY },
            })));
            return value;
        };
        // Count cache reads without substituting the owner or its publications.
        const reads = vi.spyOn(usageCache, 'getProviderAccountUsageCacheState');
        const hook = await renderHook(({ recordIds }: { recordIds: string[] }) =>
            useProviderAccountUsageSnapshots(recordIds, { fetchPolicy: 'cache_only' }),
        { initialProps: { recordIds: [] as string[] }, wrapper: Wrapper });
        try {
            await flushHookEffects();
            reads.mockClear();
            const cached = await publish(11);
            expect.soft(reads, 'a visible gauge without a raw record does no work on a cache publication')
                .not.toHaveBeenCalled();
            await hook.rerender({ recordIds: [snapshot.recordId] });
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(cached);
            const current = await publish(22);
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(current);
            await hook.rerender({ recordIds: [] });
            reads.mockClear();
            const latest = await publish(33);
            expect.soft(reads, 'withdrawing the raw record also withdraws observation').not.toHaveBeenCalled();
            await hook.rerender({ recordIds: [snapshot.recordId] });
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(latest);
            expect(boundary.usageRead).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
            reads.mockRestore();
        }
    });

    it('subscribes only to requested records while still delivering changes to those records', async () => {
        const first = makeUsageSnapshot('selected'), second = makeUsageSnapshot('other');
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useProviderAccountUsageSnapshots([first.recordId], { fetchPolicy: 'cache_only' });
        }, { wrapper: Wrapper });
        await renderHook(() => useProviderAccountUsageSnapshots([second.recordId], { fetchPolicy: 'cache_only' }), { wrapper: Wrapper });
        const scope = buildProviderAccountUsageScopeKey({ ...getActiveServerSnapshot(),
            credentialScope: resolveAuthCredentialsScopeKey(boundary.account.credentials) });
        const entry = (snapshot: typeof first) => ({ snapshot, loading: false, hadError: false,
            nextFetchAtMs: Number.POSITIVE_INFINITY });
        await act(async () => updateProviderAccountUsageCacheEntries(scope, () => ({
            [first.recordId]: entry(first), [second.recordId]: entry(second),
        })));
        counter.reset();
        const before = hook.getCurrent();
        for (let index = 0; index < 5; index++) {
            await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries,
                [second.recordId]: entry({ ...second, meters: [{ ...second.meters[0]!, used: index }] }),
            })));
        }
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });
        expect(hook.getCurrent()).toBe(before);
        const fresh = { ...first, meters: [{ ...first.meters[0]!, used: 51 }] };
        await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries,
            [first.recordId]: entry(fresh),
        })));
        expect(hook.getCurrent().snapshotsByRecordId[first.recordId]).toEqual(fresh);
        expect(counter.read().commits).toBeGreaterThan(0);
        expect(boundary.usageRead).not.toHaveBeenCalled();
    });

    it('keeps a reader still for loading alone and retains independent provider evidence', async () => {
        const snapshot = makeUsageSnapshot();
        const counter = createRenderCommitCounter();
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useProviderAccountUsageSnapshots([snapshot.recordId], { fetchPolicy: 'cache_only' });
        }, { wrapper: Wrapper });
        const scope = buildProviderAccountUsageScopeKey({ ...getActiveServerSnapshot(),
            credentialScope: resolveAuthCredentialsScopeKey(boundary.account.credentials) });
        const entry = (value: typeof snapshot, loading: boolean) => ({ snapshot: value, loading, hadError: false,
            nextFetchAtMs: Number.POSITIVE_INFINITY });
        await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries, [snapshot.recordId]: entry(snapshot, false) })));
        await flushHookEffects({ cycles: 4, turns: 4 });
        const before = hook.getCurrent();
        counter.reset();
        // A revalidation of the retained row: loading on, then the same usage re-observed later.
        await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries, [snapshot.recordId]: entry(snapshot, true) })));
        expect(counter.read(), 'loading is hidden by this reader').toEqual({ renders: 0, commits: 0 });
        expect(hook.getCurrent()).toBe(before);
        const restamped = { ...snapshot, observedAtMs: snapshot.observedAtMs + 60_000 };
        await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries,
            [snapshot.recordId]: entry(restamped, false) })));
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(restamped);
        // A meter change still reaches it.
        const fresh = { ...snapshot, meters: [{ ...snapshot.meters[0]!, used: 51 }] };
        await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries, [snapshot.recordId]: entry(fresh, false) })));
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(fresh);
    });

    it('shows a retained row loading to a reader that presents loading', async () => {
        const snapshot = makeUsageSnapshot();
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId], { fetchPolicy: 'cache_only', loading: true }), { wrapper: Wrapper });
        const scope = buildProviderAccountUsageScopeKey({ ...getActiveServerSnapshot(),
            credentialScope: resolveAuthCredentialsScopeKey(boundary.account.credentials) });
        await act(async () => updateProviderAccountUsageCacheEntries(scope, entries => ({ ...entries,
            [snapshot.recordId]: { snapshot, loading: true, hadError: false, nextFetchAtMs: Number.POSITIVE_INFINITY } })));
        expect(hook.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(true);
    });

    it('publishes the new observation once without putting the retained usage reading back into loading', async () => {
        const snapshot = makeUsageSnapshot('warm-refresh');
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId], { loading: true }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        const pending = createDeferred<Response>();
        boundary.usageRead.mockImplementation(() => pending.promise);
        const changed = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 1_000,
            observedAtMs: snapshot.observedAtMs + 1_000,
            meters: snapshot.meters.map(meter => ({ ...meter, used: 51 })) };
        const publications = vi.fn();
        const unsubscribe = subscribeProviderAccountUsageCache(publications);
        const respond = () => pending.resolve(Response.json(quotaTestProviderUsageResponse(changed)));
        try {
            await act(async () => publishHomeAccountChange(getActiveServerSnapshot().serverId,
                [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                    changeKinds: ['account'], providerAccountUsageRecordIds: [snapshot.recordId],
                }));
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(boundary.usageRead).toHaveBeenCalledTimes(2);
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
            expect(hook.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(false);
            expect(publications).not.toHaveBeenCalled();
            await act(async () => { respond(); });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(changed);
            expect(publications).toHaveBeenCalledTimes(1);
        } finally {
            unsubscribe();
            respond();
            await hook.unmount();
        }
    });

    it('parks background readers and immediately refreshes retained data on foreground return', async () => {
        vi.useFakeTimers(); runtime.active = false;
        const snapshot = makeUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        expect(boundary.usageRead).not.toHaveBeenCalled();
        await active(true);
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        await active(false);
        const refreshed = { ...snapshot, observedAtMs: Date.now(), fetchedAtMs: Date.now() };
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(refreshed)));
        await active(true);
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(refreshed);
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        await hook.unmount();
        await active(false); await active(true);
        await act(async () => { wake(); await vi.advanceTimersByTimeAsync(120_000); });
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
    });

    it('presents three cache-only Index rows from qualified quota without a usage GET or live observer', async () => {
        const now = Date.now();
        const rows = ['personal', 'work', 'shared'].map(accountId => ({
            ref: { ...quotaTestRef, accountId },
            snapshot: {
                ...makeUsageSnapshot(`provider-${accountId}`),
                subscription: { status: 'subscribed', renewal: 'on', observedAtMs: now, staleAfterMs: 60_000,
                    currentPeriodEndAtMs: now + 86_400_000 } as const,
            },
        }));
        boundary.read.mockImplementation(async ref => {
            const row = rows.find(row => row.ref.accountId === ref.accountId);
            if (!row) return new Response(null, { status: 404 });
            const response = quotaTestResponse(projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4({
                snapshot: row.snapshot, ref,
            }));
            return Response.json({ ...response, sourceResolution: { ...response.sourceResolution, recordId: row.snapshot.recordId } });
        });
        boundary.usageRead.mockImplementation(async recordId => Response.json(
            quotaTestProviderUsageResponse(rows.find(row => row.snapshot.recordId === recordId)?.snapshot),
        ));
        for (const { ref } of rows) {
            const context = boundary.context(ref);
            const key = buildQualifiedQuotaSnapshotScopeKey(context);
            loadQualifiedQuotaSnapshotOnce(key, context);
            await vi.waitFor(() => expect(getQualifiedQuotaSnapshotEntry(key).snapshot?.subscription).toBeDefined());
        }
        const presented = new Map<string, unknown>();
        const observers = runtime.listeners.size;
        const screen = await renderScreen(React.createElement(Wrapper, null, rows.map(({ ref }) =>
            React.createElement(ConnectedAccountIndexLiveFacts, {
                key: ref.accountId, identity: { kind: 'qualified', account: ref },
                status: 'connected', billedPerUse: false, showsUsage: true, signedOut: false,
                render(facts) {
                    presented.set(ref.accountId, facts.subscription);
                    return React.createElement(React.Fragment);
                },
            }))));
        try {
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect.soft([...presented.values()]).toEqual(rows.map(row => row.snapshot.subscription));
            expect.soft(boundary.usageRead).toHaveBeenCalledTimes(0);
            expect.soft(runtime.listeners.size - observers).toBe(0);
            await act(async () => { wake(); });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(boundary.usageRead).toHaveBeenCalledTimes(0);
        } finally {
            await screen.unmount();
        }
    });

    it('uses one GET across back-navigation to a fresh record and still reads on a Home wake', async () => {
        const snapshot = makeUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const first = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(first.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        expect(boundary.usageRead).toHaveBeenCalledTimes(1);
        await first.unmount();

        const reopen = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId], { loading: true }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(reopen.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        expect.soft(boundary.usageRead).toHaveBeenCalledTimes(1);

        const next = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 1 };
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(next)));
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(reopen.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(next);
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        await reopen.unmount();
    });

    it('settles cancelled refresh activity across close and reopen without publishing its late response', async () => {
        const snapshot = makeUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const first = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId], { loading: true }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        let finishOld!: (response: Response) => void;
        boundary.usageRead.mockImplementationOnce(() => new Promise<Response>(resolve => { finishOld = resolve; }));
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        expect(first.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        expect(first.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(false);
        await first.unmount();
        const cached = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId], { fetchPolicy: 'cache_only', loading: true }), { wrapper: Wrapper });
        expect(cached.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        expect(cached.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(false);
        const reopened = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId], { loading: true }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        const retired = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 1, meters: [{ ...snapshot.meters[0]!, used: 90 }] };
        await act(async () => { finishOld(Response.json(quotaTestProviderUsageResponse(retired))); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(reopened.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        expect(reopened.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(false);
        let finishNew!: (response: Response) => void;
        boundary.usageRead.mockImplementationOnce(() => new Promise<Response>(resolve => { finishNew = resolve; }));
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(3);
        const fresh = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 2, meters: [{ ...snapshot.meters[0]!, used: 50 }] };
        await act(async () => { finishNew(Response.json(quotaTestProviderUsageResponse(fresh))); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(reopened.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(fresh);
        expect(reopened.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(false);
        await reopened.unmount();
        await cached.unmount();
    });

    it('loads canonical usage by record id without exposing connected-service quota projections', async () => {
        const snapshot = makeUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        expect(hook.getCurrent().stateByRecordId[snapshot.recordId]).toBe('loaded_data');
        expect('connectedServiceSnapshotsByKey' in hook.getCurrent()).toBe(false);
        expect(boundary.usageRead).toHaveBeenCalledWith(snapshot.recordId);
    });

    it('passes a cold read failure to Session usage and the existing popover error, then recovers on a Home change', async () => {
        const { useSessionProviderUsage } = await import('@/components/sessions/usage/useSessionProviderUsage');
        const { SidebarUsagePopoverView, useUsagePopoverData } = await import('@/components/navigation/shell/sidebarFooter/SidebarUsagePopoverContent');
        const { projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4: projectQuota } =
            await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
        // Read a moment ago: a reading dated ahead of this device's clock counts as expired.
        const readAt = Date.now() - 10_000;
        const connected = { ...quotaTestProviderUsageSnapshot(), observedAtMs: readAt, fetchedAtMs: readAt };
        const nativeRecordKey = { ...connected.recordKey, providerId: 'openai-codex', accountSubjectId: 'native-user' };
        const native = ProviderAccountUsageSnapshotV1Schema.parse({
            ...connected,
            recordKey: nativeRecordKey,
            recordId: buildProviderAccountUsageRecordId(nativeRecordKey),
            providerId: nativeRecordKey.providerId,
            accountSubject: { kind: 'providerSubject', id: nativeRecordKey.accountSubjectId },
            source: 'runtimeSignal',
        });
        boundary.read.mockImplementation(async () => Response.json({ error: 'connected_account_service_unavailable' }, { status: 400 }));
        boundary.usageRead.mockImplementation(async () => new Response('{}', { status: 503 }));
        storage.getState().applyProfile({ ...storage.getState().profile, connectedAccountsV4: [{ ref: quotaTestRef,
            status: 'connected', authenticationModeId: 'api-key', revisionSemantics: 'revisioned', credentialRevision: 'revision-1',
            configurationReady: true, configurationRevision: null, scopes: [] }] });
        storage.getState().applySettingsLocal({ sessionProviderUsageGaugeMode: 'auto' });
        // The Session owns a native sign-in and the rail observes the separate connected Account.
        const session = { id: 'usage-fixture', active: true, seq: 1, agentState: {}, encryptionMode: 'plain',
            metadata: writeProviderAccountUsageRecordIdToMetadata({
                flavor: 'codex', host: 'fixture', path: '/fixture',
                connectedServices: {
                    v: 2,
                    bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'native' } },
                },
            }, { recordId: native.recordId, updatedAtMs: native.fetchedAtMs }) } as Session;
        function Popover() {
            const data = useUsagePopoverData();
            return React.createElement(SidebarUsagePopoverView, { ...data, onOpenUsage() {}, onOpenConnectedServices() {} });
        }
        const sessionUsage = await renderHook(() => useSessionProviderUsage({
            session, serverId: getActiveServerSnapshot().serverId, agentId: 'codex', activeModelId: null,
        }), { wrapper: Wrapper });
        const screen = await renderScreen(React.createElement(Wrapper, null, React.createElement(Popover)));
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(boundary.usageRead).toHaveBeenCalledWith(native.recordId);
        expect(boundary.read).toHaveBeenCalledWith(quotaTestRef);
        expect(sessionUsage.getCurrent()).toMatchObject({ gauge: null, quotaReadFailed: true });
        expect(screen.findByTestId('sidebar-usage-refresh-error')).toBeTruthy();

        function answerUsage(nativeObservation = native, connectedObservation = connected) {
            boundary.usageRead.mockImplementation(async recordId => {
                if (recordId === native.recordId) return Response.json(quotaTestProviderUsageResponse(nativeObservation));
                if (recordId === connected.recordId) return Response.json({
                    ...quotaTestProviderUsageResponse(connectedObservation),
                    sources: [{ bindingKind: 'account', ref: quotaTestRef }],
                });
                return new Response('{}', { status: 404 });
            });
        }
        answerUsage();
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(projectQuota({ snapshot: connected, ref: quotaTestRef }))));
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(sessionUsage.getCurrent()).toMatchObject({ quotaReadFailed: false, gauge: { paceReading: native } });
        expect(screen.findByTestId('sidebar-usage-refresh-error')).toBeNull();

        const usageReads = (recordId: string) => boundary.usageRead.mock.calls.filter(([id]) => id === recordId).length;
        const nativeReads = usageReads(native.recordId);
        const connectedReads = usageReads(connected.recordId);
        const nextAsOf = connected.fetchedAtMs + 1_000;
        const tick = () => publishHomeAccountChange(getActiveServerSnapshot().serverId,
            [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                changeKinds: ['account'], providerAccountUsageRecordIds: [native.recordId, connected.recordId],
            });
        const { openProviderAccountUsageRecordV4 } = await import('@happier-dev/protocol/connect/providerAccountUsageHistory');
        const cold = openProviderAccountUsageRecordV4({ recordId: native.recordId, accountMode: 'plain',
            record: quotaTestProviderUsageResponse({ ...native, fetchedAtMs: nextAsOf, observedAtMs: nextAsOf }) });
        const connectedAt = { ...connected, fetchedAtMs: nextAsOf, observedAtMs: nextAsOf };
        answerUsage(cold, connectedAt);
        await act(async () => { tick(); });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(sessionUsage.getCurrent().gauge?.paceReading, 'composer equals a cold opening').toEqual(cold);
        expect(screen.findAllByType(SurfaceAsOfLabel).find(node => node.props.testID === 'sidebar-usage-as-of')?.props.at, 'sidebar as-of').toBe(nextAsOf);
        await act(async () => { tick(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(sessionUsage.getCurrent().gauge?.paceReading?.fetchedAtMs).toBe(nextAsOf);
        expect(usageReads(native.recordId)).toBe(nativeReads + 2);
        expect(usageReads(connected.recordId)).toBe(connectedReads + 2);

        const changed = { ...cold, fetchedAtMs: nextAsOf + 1_000, observedAtMs: nextAsOf + 1_000,
            meters: cold.meters.map(meter => ({ ...meter, used: 50 })) };
        answerUsage(changed, { ...connectedAt, fetchedAtMs: changed.fetchedAtMs, observedAtMs: changed.observedAtMs,
            meters: changed.meters });
        await act(async () => { tick(); });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(sessionUsage.getCurrent().gauge?.paceReading).toEqual(changed);
        expect(screen.findAllByType(SurfaceAsOfLabel).find(node => node.props.testID === 'sidebar-usage-as-of')?.props.at).toBe(changed.fetchedAtMs);
        expect(usageReads(native.recordId)).toBe(nativeReads + 3);
        expect(usageReads(connected.recordId)).toBe(connectedReads + 3);
        await screen.unmount();
        await sessionUsage.unmount();
    });

    it.each([[404, 'missing'], [403, 'denied'], [503, 'failed']] as const)(
        'keeps a cold provider usage response with HTTP %s distinct as %s', async (status, state) => {
            const snapshot = makeUsageSnapshot();
            boundary.usageRead.mockImplementation(async () => new Response('{}', { status }));
            const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
            await flushHookEffects({ cycles: 8, turns: 8 });
            expect(boundary.usageRead).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toBeNull();
            expect(hook.getCurrent().stateByRecordId[snapshot.recordId]).toBe(state);
            await hook.unmount();
        },
    );

    it('ages retained usage once at its presentation deadline without another read', async () => {
        vi.useFakeTimers();
        const snapshot = { ...makeUsageSnapshot(), staleAfterMs: 100 };
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(50);
            const fetchedAtMs = snapshot.fetchedAtMs + 50;
            boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse({
                ...snapshot, fetchedAtMs, observedAtMs: fetchedAtMs,
            })));
            publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                changeKinds: ['account'], providerAccountUsageRecordIds: [snapshot.recordId],
            });
        });
        await flushHookEffects({ cycles: 8, turns: 8 });
        const fresh = hook.getCurrent();
        expect(fresh.snapshotsByRecordId[snapshot.recordId]?.fetchedAtMs).toBe(snapshot.fetchedAtMs + 50);
        expect(fresh.stateByRecordId[snapshot.recordId]).toBe('loaded_data');
        await act(async () => { await vi.advanceTimersByTimeAsync(99); });
        expect(hook.getCurrent()).toBe(fresh);
        await act(async () => { await vi.advanceTimersByTimeAsync(1); });
        const stale = hook.getCurrent();
        expect(stale.stateByRecordId[snapshot.recordId]).toBe('stale_data');
        expect(stale.snapshotsByRecordId[snapshot.recordId]).toBe(fresh.snapshotsByRecordId[snapshot.recordId]);
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        expect(hook.getCurrent()).toBe(stale);
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
    });

    it('preserves a cold miss and admits the first reading from a named wake', async () => {
        await connectForWakeCounts();
        const snapshot = makeUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => new Response('{}', { status: 404 }));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toBeNull();
        expect(hook.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(false);

        const record = quotaTestProviderUsageResponse(snapshot);
        boundary.usageRead.mockImplementation(async () => Response.json(record));
        const { openProviderAccountUsageRecordV4 } = await import('@happier-dev/protocol/connect/providerAccountUsageHistory');
        const requests = boundary.requests.length;
        await act(async () => {
            publishHomeAccountChange(getActiveServerSnapshot().serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], {
                changeKinds: ['account'], providerAccountUsageRecordIds: [snapshot.recordId],
            });
        });
        await flushHookEffects({ cycles: 16, turns: 16 });
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(openProviderAccountUsageRecordV4({
            recordId: snapshot.recordId, accountMode: 'plain', record,
        }));
        expect(boundary.requests.slice(requests)).toEqual([{ method: 'GET', path: '/v4/connect/qualified/provider-account-usage/record' }]);
    });

    it.each([false, true])('does not commit a held response after Home/generation replacement (same Home: %s)', async sameHome => {
        const snapshot = makeUsageSnapshot();
        let finishOld!: () => void;
        boundary.usageRead.mockImplementationOnce(() => new Promise<Response>(resolve => {
            finishOld = () => resolve(Response.json(quotaTestProviderUsageResponse(snapshot)));
        }));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        const oldBasis = getActiveServerSnapshot();
        const oldIdentity = boundary.account.home.serverIdentityId!;
        const oldUrl = boundary.account.home.serverUrl;
        const updated = { ...snapshot, meters: [{ ...snapshot.meters[0]!, used: 50 }] };
        await act(async () => {
            await boundary.dispose();
            boundary = await createQualifiedQuotaTestHarness({ serverUrl: sameHome ? oldUrl : 'https://provider-usage-replacement.test',
                serverIdentityId: sameHome ? oldIdentity : 'srv_provider_usage_replacement' });
            await installFeatures();
            boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(updated)));
        });
        // An equal selection keeps the healthy focused generation (6cc1f1de730); only a real Home switch advances it.
        if (!sameHome) expect(getActiveServerSnapshot().generation).not.toBe(oldBasis.generation);
        await hook.rerender(); await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]?.meters[0]?.used).toBe(50);
        await act(async () => { finishOld(); }); await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]?.meters[0]?.used).toBe(50);
    });

    it('settles failed records without timed retries, retains last-known-good, and recovers on a quota push', async () => {
        vi.useFakeTimers();
        const first = makeUsageSnapshot('first'), second = makeUsageSnapshot('second');
        const rows = new Map([first, second].map(snapshot => [snapshot.recordId, snapshot]));
        let failing = false;
        boundary.usageRead.mockImplementation(async recordId => failing ? new Response('{}', { status: 400 })
            : Response.json(quotaTestProviderUsageResponse(rows.get(recordId)!)));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([first.recordId, second.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        failing = true; await act(async () => { wake(); }); await flushHookEffects({ cycles: 8, turns: 8 });
        for (const snapshot of rows.values()) {
            expect(hook.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
            expect(hook.getCurrent().stateByRecordId[snapshot.recordId]).toBe('error_last_known_good');
            expect(hook.getCurrent().loadingByRecordId[snapshot.recordId]).toBe(false);
        }
        failing = false;
        await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(4);
        for (const snapshot of rows.values()) rows.set(snapshot.recordId, { ...snapshot,
            observedAtMs: Date.now(), fetchedAtMs: Date.now() });
        await act(async () => { wake(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(6);
        expect(hook.getCurrent().stateByRecordId[first.recordId]).toBe('loaded_data');
    });

    it('serves cache-only demand without acquiring and shares acquisition until the final observing reader releases', async () => {
        const snapshot = makeUsageSnapshot();
        boundary.usageRead.mockImplementation(async () => Response.json(quotaTestProviderUsageResponse(snapshot)));
        const loader = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        const sibling = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId]), { wrapper: Wrapper });
        const cached = await renderHook(() => useProviderAccountUsageSnapshots([snapshot.recordId], { fetchPolicy: 'cache_only' }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 }); expect(boundary.usageRead).toHaveBeenCalledTimes(1);
        await loader.unmount(); await act(async () => { wake(); }); await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        await sibling.unmount(); await act(async () => { wake(); }); await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.usageRead).toHaveBeenCalledTimes(2);
        expect(cached.getCurrent().snapshotsByRecordId[snapshot.recordId]).toEqual(snapshot);
        await cached.unmount();
        expect(Object.values(getProviderAccountUsageCacheState().entriesByCredentialScope)
            .some(entries => entries[snapshot.recordId]?.snapshot?.recordId === snapshot.recordId)).toBe(true);
    });

    it('batches records settled in the same turn into one cache publication', async () => {
        const first = makeUsageSnapshot('first'), second = makeUsageSnapshot('second');
        const releases = new Map<string, () => void>();
        boundary.usageRead.mockImplementation(recordId => new Promise<Response>(resolve => {
            releases.set(recordId, () => resolve(Response.json(quotaTestProviderUsageResponse(recordId === first.recordId ? first : second))));
        }));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([first.recordId, second.recordId]), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        const listener = vi.fn(); const release = subscribeProviderAccountUsageCache(listener);
        await act(async () => { for (const finish of releases.values()) finish(); });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(listener).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent().snapshotsByRecordId[first.recordId]).toEqual(first);
        expect(hook.getCurrent().snapshotsByRecordId[second.recordId]).toEqual(second);
        release();
    });

    it('publishes a fast record while a slower sibling remains loading', async () => {
        const fast = makeUsageSnapshot('fast'), slow = makeUsageSnapshot('slow');
        let finishSlow!: () => void;
        boundary.usageRead.mockImplementation(async recordId => recordId === fast.recordId
            ? Response.json(quotaTestProviderUsageResponse(fast)) : new Promise<Response>(resolve => {
                finishSlow = () => resolve(Response.json(quotaTestProviderUsageResponse(slow)));
            }));
        const hook = await renderHook(() => useProviderAccountUsageSnapshots([fast.recordId, slow.recordId], { loading: true }), { wrapper: Wrapper });
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByRecordId[fast.recordId]).toEqual(fast);
        expect(hook.getCurrent().loadingByRecordId[slow.recordId]).toBe(true);
        await act(async () => { finishSlow(); }); await flushHookEffects({ cycles: 8, turns: 8 });
        expect(hook.getCurrent().snapshotsByRecordId[slow.recordId]).toEqual(slow);
    });
});
