import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { __resetQualifiedConnectedAccountQuotaSnapshotStore } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { reloadQualifiedQuotaSnapshotAfterRecovery } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { createQualifiedQuotaTestHarness, quotaTestRef as ref, quotaTestSnapshot as snapshot, quotaTestResponse, quotaTestProviderUsageSnapshot } from './qualifiedConnectedAccountQuotaTestHarness';
import { projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { useQualifiedConnectedAccountQuota } from './useQualifiedConnectedAccountQuota';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { t } from '@/text';
import { readQualifiedConnectedAccountQuota } from '@/sync/api/account/qualifiedConnectedAccountQuotaTransport';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createLegacyQuotaTestHarness, makeQuotaSnapshot, plainQuotaResponse } from './useConnectedServiceQuotaSnapshots.testkit';
import { storage } from '@/sync/domains/state/storageStore';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
installDisconnectedServerSocketBoundary();
// The loaded app already owns Sync before an Account's first Action; warm that real graph before restoration.
await loadSyncSingletonForTests();

describe('useQualifiedConnectedAccountQuota', () => {
    let boundary: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>>;
    function Wrapper({ children }: React.PropsWithChildren) {
        return <InjectedAuthProvider credentials={boundary.account.credentials}>{children}</InjectedAuthProvider>;
    }
    const missing = () => new Response(JSON.stringify({ error: 'connect_quotas_not_found' }), { status: 404 });

    beforeEach(async () => {
        __resetQualifiedConnectedAccountQuotaSnapshotStore();
        boundary = await createQualifiedQuotaTestHarness();
    });
    afterEach(async () => {
        standardCleanup();
        __resetQualifiedConnectedAccountQuotaSnapshotStore();
        await boundary?.dispose();
        vi.restoreAllMocks();
    });

    it('E2 mounts an account row without quota acquisition, consumes detail updates, and keeps explicit Refresh', async () => {
        const { ConnectedAccountIndexLiveFacts, ConnectedAccountIndexRowView, ConnectedAccountIndexActions } =
            await import('@/components/settings/connectedServices/index/ConnectedAccountIndexRow');
        storage.getState().applySettingsLocal({ featureToggles: { connectedServices: true, 'connectedServices.quotas': true } });
        const held = { ...snapshot, fetchedAt: Date.now(), planLabel: 'Held plan' };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(held)));
        const screen = await renderScreen(<Wrapper>
            <ConnectedAccountIndexLiveFacts identity={{ kind: 'qualified', account: ref }}
                status="connected" billedPerUse={false} showsUsage signedOut={false}
                render={facts => <>
                    <ConnectedAccountIndexRowView testID="E2-row" title="Work" identityLabel={null}
                        roles={[]} signedOut={null} legacyServiceId={null} accountId={ref.accountId}
                        star={null} onOpen={() => {}} facts={facts} now={held.fetchedAt} compact />
                    <ConnectedAccountIndexActions testID="E2-row" star={null} refresh={facts.refresh} refreshing={facts.refreshing} />
                </>} />
        </Wrapper>);
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).not.toHaveBeenCalled();
        expect(screen.findByTestId('E2-row:meters-loading')).toBeNull();

        const detail = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await vi.waitFor(() => expect(detail.getCurrent().snapshot?.planLabel).toBe('Held plan'));
        await flushHookEffects();
        expect(boundary.read).toHaveBeenCalledTimes(1);
        expect(screen.getTextContent()).toContain('Held plan');

        const changed = { ...held, fetchedAt: held.fetchedAt + 1, planLabel: 'Pushed plan' };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(changed)));
        await act(async () => publishHomeAccountChange(boundary.context().serverBasis.serverId,
            [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] }));
        await vi.waitFor(() => expect(detail.getCurrent().snapshot?.planLabel).toBe('Pushed plan'));
        expect(boundary.read).toHaveBeenCalledTimes(2);
        expect(screen.getTextContent()).toContain('Pushed plan');
        await detail.unmount();

        await act(async () => publishHomeAccountChange(boundary.context().serverBasis.serverId,
            [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1], { changeKinds: ['account'] }));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect(boundary.read).toHaveBeenCalledTimes(2);
        expect(screen.getTextContent()).toContain('Pushed plan');

        await screen.pressByTestIdAsync('E2-row:refresh');
        await vi.waitFor(() => expect(boundary.refresh).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(3));
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('Pushed plan');
    });

    it('offers no refresh for a service that needs a Machine while none is chosen', async () => {
        await boundary.dispose();
        boundary = await createQualifiedQuotaTestHarness({ selectedMachine: false });
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
        expect(hook.getCurrent().canRefresh).toBe(false);

        const { ConnectedAccountIndexLiveFacts, ConnectedAccountIndexActions } =
            await import('@/components/settings/connectedServices/index/ConnectedAccountIndexRow');
        storage.getState().applySettingsLocal({ featureToggles: { connectedServices: true, 'connectedServices.quotas': true } });
        const screen = await renderScreen(<Wrapper>
            <ConnectedAccountIndexLiveFacts identity={{ kind: 'qualified', account: ref }}
                status="connected" billedPerUse={false} showsUsage signedOut={false}
                render={facts => <ConnectedAccountIndexActions testID="row" star={null} refresh={facts.refresh} refreshing={facts.refreshing} />} />
        </Wrapper>);
        expect(screen.findByTestId('row:refresh')).toBeNull();
    });

    it('PC-3 keeps 100 mounted meters quiet through equal background refreshes and delivers a real change', async () => {
        let commits = 0;
        const readings: Array<ReturnType<typeof useQualifiedConnectedAccountQuota>> = [];
        function Meter({ index }: Readonly<{ index: number }>) {
            const quota = useQualifiedConnectedAccountQuota(ref);
            React.useEffect(() => { commits++; readings[index] = quota; });
            return null;
        }
        function Grid({ children }: React.PropsWithChildren) {
            return <Wrapper>{children}{Array.from({ length: 100 }, (_, index) => <Meter key={index} index={index} />)}</Wrapper>;
        }
        await renderHook(() => undefined, { wrapper: Grid });
        await vi.waitFor(() => expect(readings).toHaveLength(100));
        await vi.waitFor(() => expect(readings.every(quota => quota.snapshot !== null)).toBe(true));
        await flushHookEffects();
        const held = readings[0]!.snapshot;
        commits = 0;
        await act(async () => {
            await reloadQualifiedQuotaSnapshotAfterRecovery(boundary.context());
        });
        expect(commits).toBe(0);
        readings.forEach(quota => expect(quota.snapshot).toBe(held));

        const changed = { ...snapshot, fetchedAt: 2, planLabel: 'Changed plan' };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(changed)));
        await act(async () => {
            await reloadQualifiedQuotaSnapshotAfterRecovery(boundary.context());
        });
        expect(commits).toBe(100);
        readings.forEach(quota => expect(quota.snapshot?.planLabel).toBe('Changed plan'));
    });

    it.each([
        ['happier.agent.codex', 'openai-codex', 'pro', 'ChatGPT Pro (More)'],
        ['happier.agent.codex', 'openai-codex', 'promax', 'ChatGPT Pro (Max)'],
        ['happier.agent.claude', 'claude-subscription', 'max', 'Claude Max'],
        ['happier.agent.codex', 'openai-codex', 'ChatGPT Pro (Max)', 'ChatGPT Pro (Max)'],
        ['happier.agent.codex', 'openai-codex', 'Future vendor plan', 'Future vendor plan'],
    ])('backfills retained %s/%s plan %s on its normal quota read without a Machine effect', async (pluginId, localId, planLabel, label) => {
        const exactRef = { service: { pluginId, localId }, accountId: ref.accountId };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse({ ...snapshot, ref: exactRef, planLabel })));
        const result = await readQualifiedConnectedAccountQuota({ ...boundary.context(), ref: exactRef });
        expect(result?.snapshot?.planLabel).toBe(label);
        expect(boundary.controls).toEqual([]);
        expect(boundary.read).toHaveBeenCalledTimes(1);
    });

    it('keeps an absent retained plan absent instead of inventing a label', async () => {
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse({ ...snapshot, planLabel: null })));
        const result = await readQualifiedConnectedAccountQuota(boundary.context());
        expect(result?.snapshot?.planLabel).toBeNull();
        expect(boundary.controls).toEqual([]);
    });

    it('backfills a retained predecessor plan on a normal plaintext read without refresh effects', async () => {
        const credentials = { token: boundary.account.credentials.token };
        await boundary.dispose();
        const legacy = await createLegacyQuotaTestHarness({ credentials });
        boundary = legacy;
        const { __resetConnectedServiceQuotaSnapshotStore } = await import('./connectedServiceQuotaSnapshotStore');
        __resetConnectedServiceQuotaSnapshotStore();
        try {
            const retained = { ...makeQuotaSnapshot({ serviceId: 'openai-codex' }), planLabel: 'promax' };
            legacy.plainRead.mockImplementation(async () => plainQuotaResponse(retained));
            const { useConnectedServiceQuotaSnapshots } = await import('./useConnectedServiceQuotaSnapshots');
            const hook = await renderHook(() => useConnectedServiceQuotaSnapshots([{ serviceId: 'openai-codex', profileId: 'work' }]), { wrapper: Wrapper });
            await vi.waitFor(() => expect(hook.getCurrent().snapshotsByKey['openai-codex/work']?.planLabel).toBe('ChatGPT Pro (Max)'));
            expect(legacy.control).not.toHaveBeenCalled();
            expect(legacy.refreshRead).not.toHaveBeenCalled();
            expect(legacy.plainRead).toHaveBeenCalledTimes(1);
            expect(legacy.sealedRead).not.toHaveBeenCalled();
            await hook.unmount();
        } finally { __resetConnectedServiceQuotaSnapshotStore(); }
    });

    it.each([false, true])('parks hidden quota demand and renders while preserving a visible reader=%s and fresh reopen', async shared => {
        let visible = true;
        let renders = 0;
        const ParkedWrapper = ({ children }: React.PropsWithChildren) => <Wrapper>
            <PluginSurfaceFocusEligibilityProvider active={visible} presentationActive={visible}>{children}</PluginSurfaceFocusEligibilityProvider>
        </Wrapper>;
        const hook = await renderHook(() => { renders += 1; return useQualifiedConnectedAccountQuota(ref); }, { wrapper: ParkedWrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
        const peer = shared ? await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper }) : null;
        await flushHookEffects({ cycles: 8, turns: 8 });
        visible = false;
        await hook.rerender();
        await flushHookEffects({ cycles: 8, turns: 8 });
        const reads = boundary.read.mock.calls.length;
        const held = hook.getCurrent();
        renders = 0;
        const fresh = { ...snapshot, fetchedAt: 2 };
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(fresh)));
        await act(async () => {
            publishHomeAccountChange(boundary.context().serverBasis.serverId, [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });
        if (peer) await vi.waitFor(() => expect(peer.getCurrent().snapshot).toEqual(fresh));
        await flushHookEffects({ cycles: 8, turns: 8 });
        expect({ reads: boundary.read.mock.calls.length - reads, renders }).toEqual({ reads: shared ? 1 : 0, renders: 0 });
        expect(hook.getCurrent()).toBe(held);
        await peer?.unmount();
        visible = true;
        await hook.rerender();
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(fresh));
        expect(boundary.controls).toEqual([]);
        await hook.unmount();
    });

    it('opens the exact server quota and resolved usage record without machine effects', async () => {
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
        expect(hook.getCurrent()).toMatchObject({ supported: true, usageRecordId: quotaTestResponse().sourceResolution.recordId, error: null });
        expect(boundary.read).toHaveBeenCalledWith(ref);
        expect(boundary.controls).toEqual([]);
    });

    it.each([false, true])('carries no observation for an unloaded usage record without losing its record identity (failed refresh=%s)', async failedRefresh => {
        const unobserved = projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4({
            snapshot: { ...quotaTestProviderUsageSnapshot(0), state: 'not_loaded', confidence: 'unknown', meters: [],
                ...(failedRefresh ? { diagnostics: [{ kind: 'provider_http', status: 429, observedAtMs: 5, retryAtMs: 10 }] } : {}),
            },
            ref,
        });
        const response = quotaTestResponse(unobserved);
        boundary.read.mockImplementation(async () => Response.json({
            ...response, metadata: { ...response.metadata, status: failedRefresh ? 'error' : 'unavailable',
            },
        }));
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().loading).toBe(false));
        expect(hook.getCurrent()).toMatchObject({
            snapshot: { state: 'not_loaded', fetchedAt: 0 }, usageRecordId: response.sourceResolution.recordId,
            supported: true, refreshing: false,
            error: null,
        });

        // A real observation with no quota windows still has an honest read time.
        boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(snapshot)));
        await act(async () => {
            publishHomeAccountChange(boundary.context().serverBasis.serverId,
                [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
        expect(hook.getCurrent().supported).toBe(true);
    });

    it('refreshes the exact account through the persisted selected machine and reloads its observation', async () => {
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
        const fresh = { ...snapshot, fetchedAt: 2 };
        boundary.read.mockImplementation(async () => new Response(JSON.stringify(quotaTestResponse(fresh)), { status: 200 }));
        await act(async () => { await hook.getCurrent().refresh(); });
        expect(boundary.controls).toEqual([{ machineId: 'machine-selected', command: expect.objectContaining({
            operation: 'describeService', service: ref.service,
        }) }]);
        expect(boundary.refresh).toHaveBeenCalledWith(ref);
        expect(hook.getCurrent().snapshot).toEqual(fresh);
    });

    it.each(['fresh observation', 'producer failure', 'native no login', 'native mint failed', 'native rate window'] as const)(
        'keeps an acknowledged refresh pending across shared readers until a %s arrives', async outcome => {
            const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
            const detail = await renderHook(() => useQualifiedConnectedAccountQuota(ref, { refreshMachineId: null }), { wrapper: Wrapper });
            await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
            const waiting = outcome !== 'fresh observation'
                ? { ...snapshot, diagnostics: [{ kind: 'provider_http' as const, status: 429, observedAtMs: 5 }] }
                : snapshot;
            boundary.refresh.mockImplementation(async () => {
                boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(waiting,
                    outcome !== 'fresh observation' ? 'error' : 'ok', 10)));
                return Response.json({ success: true });
            });
            await act(async () => { await hook.getCurrent().refresh(); });
            expect(boundary.refresh).toHaveBeenCalledWith(ref);
            // An older failure is last-known evidence, not completion of the newly requested attempt.
            expect(hook.getCurrent()).toMatchObject({ snapshot: waiting, refreshing: true });
            expect(detail.getCurrent()).toMatchObject({ snapshot: waiting, refreshing: true });
            // The daemon's later publication removes refreshRequestedAt to supply completion.
            const retryAtMs = Date.now() + 60_000;
            const settled = outcome === 'fresh observation' ? { ...snapshot, fetchedAt: 11 }
                : { ...snapshot, diagnostics: [{ kind: 'provider_http' as const, code: outcome === 'native no login' ? '-32081' : outcome === 'native mint failed' ? '-32082' : 'provider_backoff', status: 429, observedAtMs: 11, ...(outcome === 'native rate window' ? { retryAtMs } : {}) }] };
            boundary.read.mockImplementation(async () => Response.json(quotaTestResponse(settled,
                outcome !== 'fresh observation' ? 'error' : 'ok')));
            await act(async () => {
                publishHomeAccountChange(boundary.context().serverBasis.serverId,
                    [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1]);
            });
            await vi.waitFor(() => expect(hook.getCurrent().refreshing).toBe(false));
            expect(hook.getCurrent().snapshot).toEqual(settled);
            expect(detail.getCurrent().snapshot).toEqual(settled);
            expect(hook.getCurrent().error).toEqual(outcome !== 'fresh observation'
                ? outcome === 'native no login' ? t('connectedServices.errors.quotaRefreshNoLogin')
                  : outcome === 'native mint failed' ? t('connectedServices.errors.quotaRefreshMintFailed')
                  : outcome === 'native rate window' ? t('connectedServices.errors.quotaRefreshRetryAt', { error: t('connectedServices.errors.quotaRefreshRateLimited'), time: new Date(retryAtMs).toLocaleString() })
                  : t('connectedServices.errors.quotaRefreshRateLimited') : null);
            expect(boundary.refresh).toHaveBeenCalledOnce();
        },
    );

    it('keeps an absent first observation typed and refreshable until the real quota leaf refuses', async () => {
        boundary.read.mockImplementation(async () => missing());
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().loading).toBe(false));
        expect(hook.getCurrent()).toMatchObject({
            supported: true,
            snapshot: { state: 'not_loaded', fetchedAt: 0, meters: [] },
            error: null,
        });
        boundary.control.mockResolvedValue({ status: 'unavailable', code: 'connected_account_v4_operation_unsupported' });
        await act(async () => { await hook.getCurrent().refresh(); });
        expect(hook.getCurrent().supported).toBe(false);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it.each([null, 'machine-first'])('keeps last-known quota readable while the explicit detail refresh target %s is refused', async (refreshMachineId) => {
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref, { refreshMachineId }), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
        await act(async () => { await hook.getCurrent().refresh(); });
        expect(hook.getCurrent()).toMatchObject({ snapshot, refreshing: false });
        expect(hook.getCurrent().error).not.toBeNull();
        expect(boundary.controls).toEqual([]);
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it('keeps last-known-good quota and localizes a daemon refusal', async () => {
        const hook = await renderHook(() => useQualifiedConnectedAccountQuota(ref), { wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().snapshot).toEqual(snapshot));
        boundary.control.mockResolvedValue({ status: 'unavailable', code: 'quota_refresh_unavailable' });
        await act(async () => { await hook.getCurrent().refresh(); });
        expect(boundary.controls).toEqual([{ machineId: 'machine-selected', command: expect.objectContaining({
            operation: 'describeService', service: ref.service,
        }) }]);
        expect(hook.getCurrent()).toMatchObject({ snapshot, refreshing: false, error: t('connectedServices.errors.quotaRefreshFailed') });
        expect(boundary.refresh).not.toHaveBeenCalled();
    });

    it.each([true, false])('never exposes a prior account observation or support state after a changed-ref read fails (observed=%s)', async (observed) => {
        if (!observed) boundary.read.mockImplementation(async () => missing());
        const hook = await renderHook((currentRef: typeof ref) => useQualifiedConnectedAccountQuota(currentRef), { initialProps: ref, wrapper: Wrapper });
        await vi.waitFor(() => expect(hook.getCurrent().loading).toBe(false));
        if (observed) expect(hook.getCurrent().snapshot).toEqual(snapshot);
        // Use a terminal refusal; HTTP 503 legitimately stays in the real
        // transport's retry lifecycle before publishing a final read error.
        boundary.read.mockImplementation(async () => new Response(JSON.stringify({ error: 'connected_account_service_unavailable' }), { status: 400 }));
        const changedRef = { ...ref, accountId: 'account-b' };
        await hook.rerender(changedRef);
        expect(hook.getCurrent().snapshot).toBeNull();
        await vi.waitFor(() => expect(hook.getCurrent().error).not.toBeNull());
        expect(boundary.read).toHaveBeenLastCalledWith(changedRef);
        expect(hook.getCurrent()).toMatchObject({ supported: null, snapshot: null, loading: false });
    });
});
