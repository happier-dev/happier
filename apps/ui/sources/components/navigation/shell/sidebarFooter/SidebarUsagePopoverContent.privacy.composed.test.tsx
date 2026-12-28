import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { installConnectedServicesCommonModuleMocks } from '@/components/settings/connectedServices/connectedServicesTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installConnectedServicesCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
setRuntimeFetch(home.request);
await loadSyncSingletonForTests();
// Load the real composition once, after its network boundary. Cold module
// transformation belongs to collection, rather than an interaction's timeout.
const { SidebarUsagePopoverContent, SidebarUsagePopoverView } = await import('./SidebarUsagePopoverContent');
const { SessionUsagePopoverContent } = await import('./SessionUsagePopoverContent');
const { renderUsageFrame } = await import('@/components/dev/connectedServices/usageFrames');
const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { Modal, ModalProvider } = await import('@/modal');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const restoreExecutorLoader = await installRealActionExecutorModuleLoader();

afterEach(async () => { await standardCleanup(); await home.reset(); });
afterAll(() => { restoreExecutorLoader(); resetRuntimeFetch(); });

describe('Usage identity privacy through real Action wiring', () => {
    it.each((['rail', 'dev-frame'] as const).flatMap(surface =>
        (['direct', 'confirm', 'cancel'] as const).map(consent => ({ surface, consent }))))(
        'routes the $surface own press through $consent consent without an approval Artifact', async ({ surface, consent }) => {
            setRuntimeFetch(home.request);
            const serverId = await home.addHome({ name: 'Usage privacy', serverUrl: 'https://usage-privacy-admission.test',
                accountId: 'privacy-owner', currentAccount: true });
            const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-privacy-admission.test', { serverId });
            if (!credentials) throw new Error('Expected the admitted Home credentials');
            const connection = await restoreServerAccountForTest({ serverUrl: 'https://usage-privacy-admission.test',
                accountId: 'privacy-owner', credentials, request: home.request });
            if (consent !== 'direct') await home.requireUiApproval(serverId, 'connectedServices.identityPrivacy.set');
            vi.mocked(Modal.show).mockClear();
            const previousRuntime = getAppliedActiveServerSnapshot();
            const previousAvailable = isAppliedActiveServerRuntimeAvailable();
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            const previousHidden = storage.getState().localSettings.hideConnectedAccountIdentities;
            storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: false }, { source: 'ui' });
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><ModalProvider>
                {surface === 'rail' ? <SidebarUsagePopoverContent close={() => {}} maxHeight={520} /> : renderUsageFrame('U1')}
            </ModalProvider></InjectedAuthProvider>);
            try {
                await flushHookEffects();
                // Deliberate Ask waits for the person's native confirmation, never
                // a deferred request to approve their own press.
                await act(async () => { screen.pressByTestId('usage-popover-privacy'); });
                if (consent !== 'direct') {
                    await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).toBeTruthy());
                    expect(home.artifacts(serverId).list()).toHaveLength(0);
                    expect(storage.getState().localSettings.hideConnectedAccountIdentities).toBe(false);
                    expect(screen.findAllByType(SidebarUsagePopoverView)[0]?.props.privacy.hidden).toBe(false);
                    await screen.pressByTestIdAsync(`actions.confirmation-review.decision-${consent === 'confirm' ? 'approve' : 'reject'}`);
                }
                await expect.poll(async () => {
                    await flushHookEffects();
                    return storage.getState().localSettings.hideConnectedAccountIdentities;
                }).toBe(consent !== 'cancel');
                expect(screen.findAllByType(SidebarUsagePopoverView)[0]?.props.privacy.hidden).toBe(consent !== 'cancel');
                expect(Modal.show).toHaveBeenCalledTimes(consent === 'direct' ? 0 : 1);
                expect(home.artifacts(serverId).list()).toHaveLength(0);
            } finally {
                Modal.hideAll();
                await screen.unmount();
                storage.getState().applyLocalSettings({ hideConnectedAccountIdentities: previousHidden }, { source: 'ui' });
                publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable);
                await connection.dispose();
            }
        },
    );
});

it.each(['rail', 'Session'] as const)('shows the dated saved reading once in the %s until the account needs sign-in', async (surface) => {
    const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
    const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const { connectedServiceProfileKey } = await import('@/sync/domains/connectedServices/connectedServiceProfilePreferences');
    const { prepareWarmCacheEncryptionKey } = await import('@/sync/domains/state/warmCacheEncryptionKey');
    const { saveUsageSummaryWarmCache } = await import('@/sync/domains/state/warmCachePersistence');
    const { createQualifiedQuotaTestHarness } = await import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness');
    const quotaHome = await createQualifiedQuotaTestHarness();
    const read = Promise.withResolvers<Response>();
    const previousRuntime = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        quotaHome.read.mockImplementation(() => read.promise);
        storage.getState().applySettingsLocal({ featureToggles: { connectedServices: true, 'connectedServices.quotas': true } });
        const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'saved-quota' };
        const serviceKey = buildQualifiedPluginContributionKey(ref.service);
        const key = connectedServiceProfileKey({ serviceId: serviceKey, profileId: ref.accountId });
        const profile = storage.getState().profile;
        const connection = { ref, authenticationModeId: 'manual', revisionSemantics: 'revisioned',
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] };
        storage.getState().applyProfile(AccountProfileSchema.parse({ ...profile,
            connectedAccountsV4: [{ ...connection, status: 'connected' }] }));
        await prepareWarmCacheEncryptionKey();
        const fetchedAt = Date.now() - 60_000;
        saveUsageSummaryWarmCache(getActiveServerSnapshot().serverId, profile.id, {
            v: 1, entries: [{ key, serviceLabel: 'Codex', profileLabel: null, planLabel: null, fetchedAt,
                meters: [{ meterId: 'weekly', label: 'Weekly', remainingPct: 60, resetsAt: null }] }],
        });
        screen = await renderScreen(<InjectedAuthProvider credentials={quotaHome.account.credentials}><ModalProvider>
            {surface === 'rail' ? <SidebarUsagePopoverContent close={() => {}} maxHeight={520} />
                : <SessionUsagePopoverContent close={() => {}} agentId="codex" viewModel={null} metadata={{
                    connectedServices: { v: 2, bindingsByServiceId: {
                        [serviceKey]: { source: 'connected', selection: 'profile', profileId: ref.accountId },
                    } },
                }} />}
        </ModalProvider></InjectedAuthProvider>);
        const popover = screen;
        await vi.waitFor(() => expect(quotaHome.read).toHaveBeenCalled());
        expect(popover.findAllByType(SidebarUsagePopoverView)[0]?.props.usage.accounts.map(({ key, fetchedAt }) => ({
            key, fetchedAt,
        }))).toEqual([{ key, fetchedAt }]);
        expect(popover.findByTestId('sidebar-usage-as-of')).toBeTruthy();
        expect(popover.findByTestId(`sidebar-usage-sign-in-again-${key}`)).toBeNull();

        await act(async () => {
            storage.getState().applyProfile(AccountProfileSchema.parse({ ...profile,
                connectedAccountsV4: [{ ...connection, status: 'needs_reauth' }] }));
        });
        await vi.waitFor(() => expect(popover.findByTestId(`sidebar-usage-sign-in-again-${key}`)).toBeTruthy());
        expect(popover.findByTestId('sidebar-usage-as-of')).toBeNull();
    } finally {
        await screen?.unmount();
        read.resolve(new Response(null, { status: 404 }));
        publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable);
        await quotaHome.dispose();
    }
});

it.each([
    { surface: 'rail', initialReads: 12, canWiden: false },
    { surface: 'known Session', initialReads: 1, canWiden: true },
    { surface: 'Session with a quota read failure', initialReads: 0, canWiden: true },
    { surface: 'unknown Session', initialReads: 12, canWiden: false },
] as const)('limits $surface quota reads to its shown scope', async ({ surface, initialReads, canWiden }) => {
    const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
    const { ConnectedServiceAuthGroupPolicyV2Schema } = await import('@happier-dev/protocol/connect/connected-service-schemas');
    const { buildProviderAccountUsageRecordId } = await import('@happier-dev/protocol/connect/account-usage-primitives');
    const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const { connectedServiceProfileKey } = await import('@/sync/domains/connectedServices/connectedServiceProfilePreferences');
    const { prepareWarmCacheEncryptionKey } = await import('@/sync/domains/state/warmCacheEncryptionKey');
    const { loadUsageSummaryWarmCache, saveUsageSummaryWarmCache } = await import('@/sync/domains/state/warmCachePersistence');
    const { createQualifiedQuotaTestHarness, quotaTestResponse, quotaTestSnapshot,
        quotaTestProviderUsageSnapshot, quotaTestProviderUsageResponse } =
        await import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness');
    const now = Date.now();
    const observedAtMs = now - 10_000;
    const subscription = { status: 'subscribed', renewal: 'on', observedAtMs: now,
        staleAfterMs: 60_000, currentPeriodEndAtMs: now + 86_400_000 } as const;
    const accounts = Array.from({ length: 12 }, (_, index) => {
        const accountId = `codex-${index}`;
        const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId };
        const seed = quotaTestProviderUsageSnapshot(now);
        const recordKey = { ...seed.recordKey, providerId: 'codex', accountSubjectId: accountId };
        const activeMeter = { ...seed.meters[0]!, used: 80, remainingPct: 20,
            resetsAt: observedAtMs + 50_000, windowDurationMs: 100_000 };
        const backupMeters = [
            { ...activeMeter, used: 70, remainingPct: 30, resetsAt: observedAtMs + 30_000 },
            { ...activeMeter, used: 10, remainingPct: 90, resetsAt: observedAtMs + 60_000 },
        ];
        const backupMeter = surface === 'known Session' ? backupMeters[index - 1] : undefined;
        const meters = index === 0 ? [activeMeter] : backupMeter ? [backupMeter] : seed.meters;
        const reading = { ...seed, recordKey, recordId: buildProviderAccountUsageRecordId(recordKey), providerId: 'codex',
            accountSubject: { kind: 'providerSubject' as const, id: accountId }, subscription, observedAtMs, meters };
        return { ref, reading };
    });
    const quotaHome = await createQualifiedQuotaTestHarness();
    const remainingReads = Promise.withResolvers<void>();
    const previousRuntime = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        quotaHome.read.mockImplementation(async ref => {
            const account = accounts.find(row => row.ref.accountId === ref.accountId);
            if (!account) throw new Error(`Unexpected quota read for ${ref.accountId}`);
            if (surface === 'known Session' && account !== accounts[0]) await remainingReads.promise;
            const { recordId, meters } = account.reading;
            const value = quotaTestResponse({ ...quotaTestSnapshot, ref, activeAccountId: ref.accountId,
                fetchedAt: now, meters, subscription, state: 'loaded_data', confidence: 'exact',
                evidence: { observedAtMs } });
            return Response.json({ ...value, sourceResolution: { ...value.sourceResolution, recordId } });
        });
        quotaHome.usageRead.mockImplementation(async recordId => {
            const account = accounts.find(row => row.reading.recordId === recordId);
            return account ? Response.json({ ...quotaTestProviderUsageResponse(account.reading),
                sources: [{ ref: account.ref, bindingKind: 'account' }] }) : new Response(null, { status: 404 });
        });
        storage.getState().applySettingsLocal({ featureToggles: { connectedServices: true, 'connectedServices.quotas': true } });
        const target = accounts[0]!.ref;
        const group = {
            v: 1, ref: { service: target.service, groupId: 'work' }, displayName: 'Work pool',
            policy: ConnectedServiceAuthGroupPolicyV2Schema.parse({ strategy: 'expiry_first', autoSwitch: true }),
            activeConnectedAccountId: target.accountId, incarnation: 'work-pool', generation: 1,
            runtimeStateRevision: 1, state: {}, createdAt: 0, updatedAt: 0,
            members: accounts.slice(0, 3).map(({ ref }, index) => ({
                v: 1, connectedAccountId: ref.accountId, priority: (index + 1) * 100,
                enabled: true, state: {}, createdAt: 0, updatedAt: 0,
            })),
        };
        storage.getState().applyProfile(AccountProfileSchema.parse({ ...storage.getState().profile,
            connectedAccountGroupsV4: surface === 'known Session' ? [group] : [],
            connectedAccountsV4: accounts.map(({ ref }) => ({ ref, status: 'connected', authenticationModeId: 'manual',
                revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
                configurationReady: false, configurationRevision: null, scopes: [] })) }));
        const serviceKey = buildQualifiedPluginContributionKey(target.service);
        const { serverId } = getActiveServerSnapshot();
        const accountId = storage.getState().profile.id;
        const readSavedUsage = () => loadUsageSummaryWarmCache(serverId, accountId);
        const savedEntries = accounts.map(({ ref }) => ({
            key: connectedServiceProfileKey({ serviceId: serviceKey, profileId: ref.accountId }),
            serviceLabel: 'Codex', profileLabel: null, planLabel: null, fetchedAt: now - 60_000, meters: [],
        }));
        await prepareWarmCacheEncryptionKey();
        if (canWiden) {
            saveUsageSummaryWarmCache(serverId, accountId, { v: 1, entries: savedEntries });
            expect(readSavedUsage()?.entries).toEqual(savedEntries);
        }
        const content = <InjectedAuthProvider credentials={quotaHome.account.credentials}><ModalProvider>
            {surface === 'rail' ? <SidebarUsagePopoverContent close={() => {}} maxHeight={520} />
                : <SessionUsagePopoverContent close={() => {}} agentId="codex" viewModel={null}
                    quotaReadFailure={surface === 'Session with a quota read failure' ? {} : undefined}
                    metadata={surface === 'known Session' ? {
                        connectedServices: { v: 2, bindingsByServiceId: {
                            [serviceKey]: { source: 'connected', selection: 'group', groupId: 'work', profileId: target.accountId },
                        } },
                    } : null} />}
        </ModalProvider></InjectedAuthProvider>;
        screen = await renderScreen(content);
        const facts = () => Object.values(screen?.findAllByType(SidebarUsagePopoverView)[0]?.props.facts.accounts ?? {});
        await vi.waitFor(() => expect(facts().filter(row => row.subscription?.renewal === 'on').length).toBeGreaterThanOrEqual(initialReads));
        await flushHookEffects();
        expect.soft(quotaHome.read, `${surface} quota reads before explicit widening`).toHaveBeenCalledTimes(initialReads);
        if (surface === 'known Session') {
            const { t } = await import('@/text');
            expect(screen.findHostByTestId('usage-popover-next-move')).toBeTruthy();
            expect(screen.getTextContent()).toContain(t('connectedServicesPool.leadExpiryFirst'));
            for (const [recoveryMode, key] of [
                ['off', 'connectedServices.detail.groupDetail.recoveryModeOffSubtitle'],
                ['wait_until_reset', 'connectedServices.detail.groupDetail.recoveryModeWaitUntilResetSubtitle'],
            ] as const) {
                await act(async () => {
                    storage.getState().applyProfile(AccountProfileSchema.parse({ ...storage.getState().profile,
                        connectedAccountGroupsV4: [{ ...group, policy: { ...group.policy, recoveryMode } }] }));
                });
                expect(screen.getTextContent()).toContain(t(key));
            }
        }
        if (canWiden) {
            expect.soft(readSavedUsage()?.entries, 'the scoped observer preserves the Account snapshot').toEqual(savedEntries);
            expect(screen.findByTestId('usage-popover-all-accounts')).toBeTruthy();
            await screen.pressByTestIdAsync('usage-popover-all-accounts');
            if (surface === 'known Session') {
                await vi.waitFor(() => expect(quotaHome.read.mock.calls.length).toBeGreaterThan(initialReads));
                expect.soft(readSavedUsage()?.entries, 'widening preserves the Account snapshot until the other reads settle').toEqual(savedEntries);
                remainingReads.resolve();
            }
            await vi.waitFor(() => expect(facts().filter(row => row.subscription?.renewal === 'on')).toHaveLength(accounts.length));
        } else {
            expect(screen.findByTestId('usage-popover-all-accounts')).toBeNull();
        }
        const meter = 'sidebar-usage-account-happier.agent.codex%2Fopenai-codex/codex-0.meter-weekly';
        expect(screen.findHostByTestId(`${meter}:bar-even-pace`)).toBeTruthy();
        expect(screen.findByTestId(`${meter}:depletion`)).toBeTruthy();
        expect(quotaHome.read).toHaveBeenCalledTimes(accounts.length);
        expect(quotaHome.usageRead).toHaveBeenCalledTimes(0);
        await vi.waitFor(() => expect(readSavedUsage()?.entries.map(entry => entry.fetchedAt)).toEqual(accounts.map(() => now)));
        if (surface === 'rail') {
            const profile = storage.getState().profile;
            await act(async () => { storage.getState().applyProfile({ ...profile, connectedAccountsV4: profile.connectedAccountsV4.slice(0, 1) }); });
            await vi.waitFor(() => expect(readSavedUsage()?.entries).toHaveLength(1));
            expect(screen.findHostByTestId(`${meter}:bar-even-pace`)).toBeTruthy();

            await act(async () => { storage.getState().applyProfile({ ...profile, connectedAccountsV4: [] }); });
            expect.soft(screen.findByTestId('sidebar-usage-status')).toBeTruthy();
            expect.soft(screen.findByTestId('sidebar-usage-as-of')).toBeNull();
            await screen.unmount();
            screen = await renderScreen(content);
            expect(screen.findByTestId('sidebar-usage-status')).toBeTruthy();
            expect(screen.findByTestId('sidebar-usage-as-of')).toBeNull();
        }
    } finally {
        remainingReads.resolve();
        await screen?.unmount();
        publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable);
        await quotaHome.dispose();
    }
});
