import { join } from 'node:path';
import { AsyncResource } from 'node:async_hooks';
import axios from 'axios';
import { Agent, MockAgent } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY } from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { QualifiedProviderAccountUsageWriteV4Schema, projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4,
  type QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import type { RequesterConnectedAccountObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createBuiltInQualifiedRefreshHarness } from '../connectedServices/refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { resolveConnectedAccountStatusConsentContext } from '../connectedServices/consent/connectedAccountStatusConsent';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../connectedServices/accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { observeConnectedServiceMaterializationPhase } from '../connectedServices/materialize/materializationPhase';
import { logger } from '@/utils/logger';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { deriveSettingsSecretsReadKeysForCredentials } from '@/settings/secrets/settingsSecretsKey';
import { startDaemonConnectedServiceRuntime } from './startDaemonRuntimeBootstrap';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import type { TrackedSession } from '../types';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('qualified Connected Account deadline composition', () => {
  it.each(['both', 'health-only', 'quota-only', 'demanded-quota', 'wake-admission'] as const)('prepares one initial pair for coincident health and quota despite nonoverlapping startup preparation (%s)', async mode => {
    const fixture = await createBuiltInQualifiedRefreshHarness();
    fixture.credentials.token = `e30.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;
    const settingsSecretsReadKeys = deriveSettingsSecretsReadKeysForCredentials(fixture.credentials);
    // Push delivery is a network boundary; the real bootstrap still owns
    // notification policy and quota acceptance callbacks.
    Object.assign(fixture.api, { push: () => ({ async sendToAllDevicesAsync() { return true; } }) });
    let resolveHealth!: () => void;
    const healthSettled = new Promise<void>(resolve => { resolveHealth = resolve; });
    const healthWrites: unknown[] = [];
    const quotaWrites: ReturnType<typeof QualifiedProviderAccountUsageWriteV4Schema.parse>[] = [];
    let manualRefreshRequestedAt: number | undefined;
    const invalidations = new Set<(event?: RequesterConnectedAccountObservation) => void>();
    const profiles: QualifiedConnectedAccountProfileV4[] = [{ ref: fixture.account,
      status: 'connected', kind: 'oauth', expiresAt: null, authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned', credentialRevision: fixture.firstRevision,
      configurationReady: true, configurationRevision: null, scopes: [], providerIdentity: { accountId: 'work' } }];
    const quotaAdmissions: number[] = [];
    const refreshRequestReads: number[] = [];
    let failQuotaAdmission = false;
    let listings = 0;
    const previousSettings = getActiveAccountSettingsSnapshot();
    let clock = Date.now();
    const useFakeLoopClock = mode === 'demanded-quota' || mode === 'wake-admission';
    vi.useFakeTimers({ toFake: useFakeLoopClock ? ['Date', 'setTimeout', 'clearTimeout'] : ['Date'] });
    const fakeSetTimeout = globalThis.setTimeout;
    // Node timers capture their creator's async context. Sinon invokes a queued
    // callback in the clock advancer's context, which would hide this incident.
    const timerContext = useFakeLoopClock ? vi.spyOn(globalThis, 'setTimeout').mockImplementation(
      (callback, delay, ...args) => fakeSetTimeout(AsyncResource.bind(callback), delay, ...args),
    ) : undefined;
    vi.setSystemTime(clock);
    const reads = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      // Native startup reobserves the Account through the real warm/catalog owners.
      const { pathname: path, hostname } = new URL(url);
      if (hostname === 'quota-admission-home.test') {
        quotaAdmissions.push(Date.now());
        if (failQuotaAdmission) throw new DOMException('Home admission aborted', 'AbortError');
      }
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null,
        contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === '/v1/account/entity-rows/notification-channels') return { status: 200, data: {
        status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, channels: [] } },
      } };
      // This fixture has no closed day awaiting maintenance.
      if (path === '/v4/connect/qualified/provider-account-usage/day-summaries') {
        return { status: 200, data: { summaries: [], missingDays: [] } };
      }
      if (url.includes('/v4/connect/qualified/credential?')) return { status: 200, data: await fixture.readCredential() };
      if (url.includes('/v4/connect/qualified/quotas?')) {
        const latest = quotaWrites.at(-1);
        if (manualRefreshRequestedAt !== undefined && latest?.snapshot) {
          refreshRequestReads.push(Date.now());
          return { status: 200, data: {
            ref: fixture.account, sourceResolution: { source: latest.source, recordId: latest.recordId,
              providerAccountId: 'work', fetchedAt: latest.snapshot.fetchedAtMs, staleAfterMs: latest.snapshot.staleAfterMs },
            content: { t: 'plain', v: projectProviderAccountUsageSnapshotToQualifiedConnectedAccountQuotaSnapshotV4({
              snapshot: latest.snapshot, ref: fixture.account }) },
            metadata: { fetchedAt: latest.snapshot.fetchedAtMs, staleAfterMs: latest.snapshot.staleAfterMs,
              status: 'ok', refreshRequestedAt: manualRefreshRequestedAt },
          } };
        }
        return { status: 404, data: { error: 'not_found' } };
      }
      // Startup hydration restores the live quota path's accounts from their persisted usage.
      if (path === '/v4/connect/qualified/accounts') return { status: 200, data: { service: fixture.account.service, accounts: profiles } };
      if (path === '/v4/connect/qualified/groups') return { status: 200, data: { groups: [] } };
      if (path === '/v4/connect/qualified/provider-account-usage/sources/resolve') return { status: 404, data: { error: 'not_found' } };
      throw new Error(`Unexpected deadline HTTP read: ${new URL(url).pathname}`);
    });
    const health = vi.spyOn(axios, 'patch').mockImplementation(async (url: string, body: unknown) => {
      if (!url.includes('/credential/health')) throw new Error('Unexpected health HTTP mutation');
      healthWrites.push(body); resolveHealth();
      return { status: 200, data: { success: true, credentialRevision: fixture.firstRevision, configurationRevision: null } };
    });
    const writes = vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
      if (url.includes('/provider-account-usage')) quotaWrites.push(QualifiedProviderAccountUsageWriteV4Schema.parse(body));
      else throw new Error(`Unexpected deadline HTTP write: ${new URL(url).pathname}`);
      return { status: 200, data: { success: true } };
    });
    const vendorQuotaBody = () => ({ rate_limit: { primary_window: { used_percent: 25,
      reset_at: Math.trunc(Date.now() / 1000) + 3600, limit_window_seconds: 18_000 } } });
    const featureRequests = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      if (new URL(String(url)).pathname !== '/v1/features') throw new Error('Unexpected global fetch in quota startup');
      return Response.json(FeaturesResponseSchema.parse({
        features: { connectedServices: { enabled: true, quotas: { enabled: true } } }, capabilities: {},
      }));
    });
    // The provider transport uses its own Undici dispatcher. Keep the real request
    // path and count responses at that boundary with outbound networking disabled.
    const providerReads = vi.fn(vendorQuotaBody);
    const providerAgent = new Agent();
    providerAgent.dispatch = providerAgent.dispatch.bind(providerAgent);
    const providerNetwork = new MockAgent({ agent: providerAgent });
    providerNetwork.disableNetConnect();
    providerNetwork.get('https://chatgpt.com').intercept({ method: 'GET', path: '/backend-api/wham/usage' })
      .reply(200, providerReads, { headers: { 'content-type': 'application/json' } }).persist();
    const dispatch = vi.spyOn(Agent.prototype, 'dispatch').mockImplementation(providerNetwork.dispatch.bind(providerNetwork));
    const phases = vi.spyOn(logger, 'infoFile');
    const registry = new ConnectedServiceRuntimeRegistry();
    const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
    const startupFailures: string[] = [];
    let control: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | undefined;
    let runtime: Awaited<ReturnType<typeof startDaemonConnectedServiceRuntime>> | undefined;
    try {
      control = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: fixture.happyHomeDir,
        activeServerDir: join(fixture.happyHomeDir, 'active'), serverId: 'deadline-home',
        serverHttpBaseUrl: 'https://deadline-home.test', machineId: 'machine', custodianAccountId: 'account',
        credentials: fixture.credentials, connectedServicesMaterializationBaseDir: join(fixture.happyHomeDir, 'materialized'),
        beforeStartup: async () => {
          setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(mode === 'demanded-quota'
            ? { usageQuotaNotificationsV1: { pace: true } } : {}), settingsVersion: 1,
            loadedAtMs: clock, settingsSecretsReadKeys, scopeKey: resolveAccountSettingsScopeKey(fixture.credentials),
            notificationChannelCatalog: { status: 'ready', revision: 1, channels: [], diagnostics: [] } });
        },
        registry, trackedSessions, getRequester: () => null, resolveQualifiedConnectedAccountV4Support: () => 'advertised' });
      await observeConnectedServiceMaterializationPhase({ agentId: 'codex', materializationKey: 'coincident-deadline' },
        'credential_refresh', async () => {
          runtime = await startDaemonConnectedServiceRuntime({ api: fixture.api, credentials: fixture.credentials,
            machineId: 'machine', machineIdProvider: () => 'machine', runtimeId: 'runtime',
            happyHomeDir: fixture.happyHomeDir, activeServerDir: join(fixture.happyHomeDir, 'active'),
            nativeAccountSettingsReady: Promise.resolve(true),
            logger: { debug(_message, error) { if (error instanceof Error) startupFailures.push(error.message); },
              info() {}, warn(_message, error) { if (error instanceof Error) startupFailures.push(error.message); } }, processEnv: {
              HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: mode === 'quota-only' ? 'false' : 'true',
              ...(mode === 'health-only' ? { HAPPIER_BUILD_FEATURES_DENY: 'connectedServices.quotas' } : {}),
            },
            ...(mode === 'wake-admission' ? {
              isAccountRuntimeCurrent: async (signal?: AbortSignal) => {
                await fetchAccountEncryptionCurrentness({ token: fixture.credentials.token,
                  serverBaseUrl: 'https://quota-admission-home.test', signal });
                return true;
              },
            } : {}),
            trackedSessionsByKey: trackedSessions,
            connectedServiceRuntimeRegistry: registry,
            connectedServiceAuthGroupPreTurnSwitchCoordinator: control!.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator,
            connectedServiceRuntimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
            providerAccountUsageStore: createProviderAccountUsageStore(),
            qualifiedConnectedAccountEstablishedRuntimeOwner: fixture.establishedRuntimeOwner,
            resolveQualifiedConnectedAccountPeerClass: () => 'advertised_v4',
            resolveConnectedAccountStatusConsent: async service =>
              resolveConnectedAccountStatusConsentContext(fixture.registry.contributes, service),
            subscribeConnectedAccountInvalidations(listener) { invalidations.add(listener); return () => { invalidations.delete(listener); }; },
            // The incumbent startup starts health, then lists the live quota path's accounts
            // for hydration. Hold the quota tick's listing that follows until health has
            // settled, so pending-only sharing fails.
            listScheduledQualifiedConnectedAccounts: async () => {
              if (++listings === 3 && mode !== 'quota-only') await healthSettled;
              return profiles;
            },
          });
          expect(runtime.connectedServiceQuotasLoopHandle === null, startupFailures.join('; ')).toBe(mode === 'health-only');
          const initialTick = useFakeLoopClock ? new Promise<void>(resolve => {
            const release = runtime!.connectedServiceQuotasLoopHandle!.subscribeAfterTick(() => { release(); resolve(); });
          }) : undefined;
          await vi.waitFor(() => {
            expect(healthWrites).toHaveLength(mode === 'quota-only' ? 0 : 1);
            if (mode !== 'health-only') expect(quotaWrites.some(write => (write.snapshot?.meters.length ?? 0) > 0)).toBe(true);
          });
          await initialTick;
        });
      const initialPreparations = phases.mock.calls.filter(([message, detail]) => message === '[CONNECTED ACCOUNT] Materialization phase'
        && typeof detail === 'object' && detail !== null && 'phase' in detail && detail.phase === 'established_snapshots'
        && 'status' in detail && detail.status === 'started');
      expect(initialPreparations).toHaveLength(1);
      // The health-only startup has no quota effect. Quota re-acquires material
      // when the provider request actually runs.
      if (mode === 'health-only') {
        expect(fixture.readCredential).toHaveBeenCalledOnce();
        expect(providerReads).not.toHaveBeenCalled();
      } else {
        expect(fixture.readCredential.mock.calls.length).toBeGreaterThan(1);
        expect(providerReads).toHaveBeenCalled();
      }
      if (mode === 'demanded-quota') {
        const initialCredentialReads = fixture.readCredential.mock.calls.length;
        const initialProviderReads = providerReads.mock.calls.length;
        phases.mockClear();
        const deadlineTick = new Promise<void>(resolve => {
          const release = runtime!.connectedServiceQuotasLoopHandle!.subscribeAfterTick(() => { release(); resolve(); });
        });
        const resetAt = quotaWrites.at(-1)?.snapshot?.meters[0]?.resetsAt;
        if (resetAt == null) throw new Error('Expected a reset deadline in the published observation');
        await vi.advanceTimersByTimeAsync(resetAt - Date.now());
        await deadlineTick;
        expect(fixture.readCredential.mock.calls.length).toBeGreaterThan(initialCredentialReads);
        expect(providerReads.mock.calls.length).toBeGreaterThan(initialProviderReads);
        expect(phases.mock.calls.filter(([message, detail]) => message === '[CONNECTED ACCOUNT] Materialization phase'
          && typeof detail === 'object' && detail !== null && 'materializationKey' in detail
          && detail.materializationKey === 'coincident-deadline')).toHaveLength(0);
        console.info('[c217 quota demanded cost]', { idleSeconds: 61, initialCredentialReads,
          demandedCredentialReads: fixture.readCredential.mock.calls.length - initialCredentialReads,
          demandedProviderReads: providerReads.mock.calls.length - initialProviderReads });
      }
      if (mode === 'wake-admission') {
        const loop = runtime!.connectedServiceQuotasLoopHandle!;
        const notifyInventory = (event: RequesterConnectedAccountObservation) => {
          for (const listener of invalidations) listener(event);
        };
        const register = (pid: number) => registry.registerTarget({ pid, agentId: null,
          materializationKey: `quota-wake-${pid}`, connectedServicesBindingsRaw: { v: 1, bindingsByServiceId: {} } });
        const failWithBurst = async (pid: number) => {
          failQuotaAdmission = true;
          const beganAt = Date.now();
          const count = quotaAdmissions.length;
          register(pid);
          for (let i = 1; i <= 20; i++) register(pid + i);
          await vi.advanceTimersByTimeAsync(100);
          for (let i = 21; i <= 40; i++) register(pid + i);
          notifyInventory({ services: [fixture.account.service] });
          await vi.advanceTimersByTimeAsync(900);
          expect(quotaAdmissions.slice(count)).toEqual([beganAt]);
          failQuotaAdmission = false;
          return beganAt;
        };
        const firstAttemptIndex = quotaAdmissions.length;
        const firstFailure = await failWithBurst(100);
        await vi.advanceTimersByTimeAsync(58_999);
        expect(quotaAdmissions.at(-1)).toBe(firstFailure);
        const deadlineSettled = new Promise<void>(resolve => {
          const release = loop.subscribeAfterTick(() => { release(); resolve(); });
        });
        await vi.advanceTimersByTimeAsync(1);
        await deadlineSettled;
        await vi.advanceTimersByTimeAsync(0);
        expect(quotaAdmissions.slice(firstAttemptIndex)).toEqual([firstFailure, firstFailure + 60_000]);

        // A second currentness fault recreates the same waiting slot. Home has
        // already accepted an explicit Refresh and offers its durable row.
        const latest = quotaWrites.at(-1);
        if (!latest?.snapshot) throw new Error('Expected an accepted quota observation');
        const writesBeforeRefresh = quotaWrites.length;
        const secondAttemptIndex = quotaAdmissions.length;
        const secondFailure = await failWithBurst(200);
        manualRefreshRequestedAt = Date.now();
        notifyInventory({ quotaRefreshOnly: true, quotaRefreshRecordIds: [latest.recordId] });
        await vi.advanceTimersByTimeAsync(0);
        expect(quotaAdmissions.slice(secondAttemptIndex), 'record Refresh admits promptly alongside queued ordinary wakes')
          .toEqual([secondFailure, secondFailure + 1_000]);
        await vi.waitFor(() => expect(quotaWrites).toHaveLength(writesBeforeRefresh + 1));
        expect(refreshRequestReads).toHaveLength(1);
        expect(refreshRequestReads[0]).toBeLessThan(secondFailure + 60_000);
        expect(quotaWrites.at(-1)?.recordId).toBe(latest.recordId);
        expect(quotaWrites.at(-1)?.snapshot?.observedAtMs).toBeGreaterThanOrEqual(manualRefreshRequestedAt);
      }
      if (mode === 'both') {
        const idleReads = reads.mock.calls.length;
        const idleCredentialReads = fixture.readCredential.mock.calls.length;
        const idleProviderReads = providerReads.mock.calls.length;
        clock += 61_000;
        // K scheduler demands with unchanged health/quota authority must not
        // reacquire material or poll the provider before its real deadline.
        for (let tick = 0; tick < 25; tick++) {
          vi.setSystemTime(clock++);
          expect((await runtime!.connectedServiceQuotasCoordinator!.tickOnce()).nextAutomaticRunAfterMs).toBeNull();
        }
        expect(reads).toHaveBeenCalledTimes(idleReads);
        expect(fixture.readCredential).toHaveBeenCalledTimes(idleCredentialReads);
        expect(providerReads).toHaveBeenCalledTimes(idleProviderReads);
        for (let wake = 0; wake < 25; wake++) {
          const settled = new Promise<void>(resolve => {
            const release = runtime!.connectedServiceQuotasLoopHandle!.subscribeAfterTick(() => { release(); resolve(); });
          });
          for (const listener of invalidations) listener({ services: [fixture.account.service] });
          await settled;
        }
        expect(fixture.readCredential).toHaveBeenCalledTimes(idleCredentialReads);
        expect(providerReads).toHaveBeenCalledTimes(idleProviderReads);
        phases.mockClear();
        const beforeRefresh = quotaWrites.length;
        const latest = quotaWrites.at(-1);
        if (!latest?.snapshot) throw new Error('Expected the completed quota observation');
        manualRefreshRequestedAt = latest.snapshot.fetchedAtMs + 1;
        for (const listener of invalidations) listener({ quotaRefreshRecordIds: [latest.recordId] });
        await vi.waitFor(() => expect(reads.mock.calls.filter(([url]) => typeof url === 'string'
          && url.includes('/v4/connect/qualified/quotas?')).length).toBeGreaterThan(1));
        await vi.waitFor(() => expect(quotaWrites.length).toBeGreaterThan(beforeRefresh));
        // The real Account quota loop was created inside the now-completed
        // Run materialization above. Its later demanded read is Account work;
        // an inherited async context must not attribute it to that old Run.
        expect(fixture.readCredential.mock.calls.length).toBeGreaterThan(idleCredentialReads);
        expect(phases.mock.calls.filter(([message, detail]) => message === '[CONNECTED ACCOUNT] Materialization phase'
          && typeof detail === 'object' && detail !== null && 'materializationKey' in detail
          && detail.materializationKey === 'coincident-deadline')).toHaveLength(0);
        expect(healthWrites).toHaveLength(1);
        const beforeOptIn = providerReads.mock.calls.length;
        const beforeOptInCredentialReads = fixture.readCredential.mock.calls.length;
        const beforeOptInListings = listings;
        const optInSettled = new Promise<void>(resolve => {
          const release = runtime!.connectedServiceQuotasLoopHandle!.subscribeAfterTick(() => { release(); resolve(); });
        });
        clock += 61_000;
        vi.setSystemTime(clock);
        // A settings publication wakes the coordinator. Without a running pool
        // Session, the accepted observation remains valid until its reset.
        setActiveAccountSettingsSnapshot({ ...getActiveAccountSettingsSnapshot()!, source: 'network', settings: accountSettingsParse({ usageQuotaNotificationsV1: { pace: true, depletion: true } }),
          settingsVersion: getActiveAccountSettingsSnapshot()!.settingsVersion + 1, loadedAtMs: clock, settingsSecretsReadKeys });
        await vi.waitFor(() => expect(listings).toBeGreaterThan(beforeOptInListings));
        await optInSettled;
        expect(providerReads).toHaveBeenCalledTimes(beforeOptIn);
        expect(fixture.readCredential.mock.calls).toHaveLength(beforeOptInCredentialReads);
        expect(healthWrites).toHaveLength(1);
        console.info('[c217 quota cost]', { initialCredentialReads: idleCredentialReads, idleSeconds: 61,
          idleDemands: 25, inventoryWakes: 25, extraIdleCredentialReads: 0,
          optInCredentialReads: fixture.readCredential.mock.calls.length - beforeOptInCredentialReads,
          optInProviderReads: providerReads.mock.calls.length - beforeOptIn });

        // Run the key-wake probe after PF23's idle/manual-refresh/opt-in
        // journey so its preference changes cannot alter that journey's setup.
        await runtime!.connectedServiceQuotasCoordinator!.tickOnce();
        const before = listings;
        const refreshTicks = vi.spyOn(runtime!.connectedServiceRefreshCoordinator!, 'tickOnce');
        const quotaTicks = vi.spyOn(runtime!.connectedServiceQuotasCoordinator!, 'tickOnce');
        for (let index = 0; index < 25; index++) {
          const current = getActiveAccountSettingsSnapshot()!;
          setActiveAccountSettingsSnapshot({ ...current,
            settingsVersion: current.settingsVersion + 1,
            settings: accountSettingsParse({ ...current.settings, analyticsOptOut: index % 2 === 0 }) });
          await new Promise<void>(resolve => setImmediate(resolve));
        }
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(listings).toBe(before);
        expect(refreshTicks).not.toHaveBeenCalled();
        expect(quotaTicks).not.toHaveBeenCalled();
        const current = getActiveAccountSettingsSnapshot()!;
        setActiveAccountSettingsSnapshot({ ...current, settingsVersion: current.settingsVersion + 1,
          settings: accountSettingsParse({ ...current.settings, usageQuotaNotificationsV1: { pace: true } }) });
        await vi.waitFor(() => expect(listings).toBeGreaterThan(before));
        expect(quotaTicks).toHaveBeenCalledOnce();
        await quotaTicks.mock.results[0]?.value;
        expect(refreshTicks).not.toHaveBeenCalled();

        const quota = runtime!.connectedServiceQuotasCoordinator!;
        expect(await quota.listStatusReadAccounts()).toEqual([fixture.account]);
        const beforeStatusProviderReads = providerReads.mock.calls.length;
        const persisted = getActiveAccountSettingsSnapshot()!;
        setActiveAccountSettingsSnapshot({ ...persisted, settingsVersion: persisted.settingsVersion + 1,
          settings: accountSettingsParse({ ...persisted.settings,
            [CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY]: { [buildQualifiedPluginContributionKey(fixture.account.service)]: false } }) });
        await vi.waitFor(() => expect(quotaTicks).toHaveBeenCalledTimes(2));
        await quotaTicks.mock.results[1]?.value;
        expect(await quota.listStatusReadAccounts()).toEqual([]);
        expect(providerReads).toHaveBeenCalledTimes(beforeStatusProviderReads);
        expect(refreshTicks).not.toHaveBeenCalled();
        refreshTicks.mockRestore(); quotaTicks.mockRestore();
      }
    } finally {
      await runtime?.connectedServiceRefreshLoopHandle?.stop();
      await runtime?.connectedServiceQuotasLoopHandle?.stop();
      expect(invalidations.size).toBe(0);
      const stoppedReads = reads.mock.calls.length;
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}),
        settingsVersion: (getActiveAccountSettingsSnapshot()?.settingsVersion ?? 0) + 1,
        loadedAtMs: clock, settingsSecretsReadKeys, scopeKey: resolveAccountSettingsScopeKey(fixture.credentials) });
      if (useFakeLoopClock) await vi.advanceTimersByTimeAsync(20);
      else await new Promise(resolve => setTimeout(resolve, 20));
      expect(reads).toHaveBeenCalledTimes(stoppedReads);
      phases.mockRestore(); featureRequests.mockRestore(); writes.mockRestore(); health.mockRestore(); reads.mockRestore();
      dispatch.mockRestore();
      await providerNetwork.close();
      timerContext?.mockRestore();
      vi.useRealTimers();
      if (previousSettings) setActiveAccountSettingsSnapshot(previousSettings); else clearActiveAccountSettingsSnapshot();
      await control?.dispose();
      await fixture.dispose();
    }
  });
});
