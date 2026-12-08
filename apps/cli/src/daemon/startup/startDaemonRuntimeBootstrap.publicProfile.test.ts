import { InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from "@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator";
import axios from 'axios';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createDeferred } from '@/testkit/async/deferred';
import { ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore } from '../connectedServices/accountGroups/quotas/ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore';
import { createProviderAccountUsageStore } from '../connectedServices/accountUsage/store';
import { startDaemonRuntimeBootstrap } from './startDaemonRuntimeBootstrap';
import { warmDaemonAccountCatalogs } from './warmDaemonAccountCatalogs';
import { createNativePublicProfileRefreshFixture } from '../account/publicProfileRefresh.testkit';

const healthSwitchContext = { credentialHealthSwitchLeases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry<import("@happier-dev/protocol").QualifiedConnectedAccountServiceRef>(), };

describe('native public-profile bootstrap composition', () => {
  const accounts: Awaited<ReturnType<typeof createNativePublicProfileRefreshFixture>>[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const account of accounts.splice(0)) await account.dispose();
    resetActiveAccountSettingsSnapshotForTests();
    resetServerFeaturesClientForTests();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each([false, true])('starts native Account refresh and retires its loop (Connected Service quotas enabled: %s)', async (quotasEnabled) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.stubEnv('HAPPIER_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED', 'false');
    vi.stubEnv('HAPPIER_MACHINE_TRANSFER_TAILSCALE_SERVE_ENABLED', 'false');
    const lifetime = new AbortController();
    const account = await createNativePublicProfileRefreshFixture();
    accounts.push(account);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      const path = String(input);
      if (new URL(path).pathname === '/v1/features') return Response.json(FeaturesResponseSchema.parse({
        features: { connectedServices: { enabled: quotasEnabled, quotas: { enabled: quotasEnabled } } }, capabilities: {},
      }));
      throw new Error(`Unexpected HTTP request ${init?.method ?? 'GET'} ${path}`);
    }));
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'native-profile-bootstrap' })).toString('base64url')}.fixture`, encryption: null };
    const notification = createDeferred();
    const startupReads: string[] = [];
    if (quotasEnabled) {
      const get = axios.get.bind(axios);
      vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
        if (config?.headers?.Authorization !== `Bearer ${credentials.token}`) return await get(input, config);
        const path = new URL(String(input)).pathname;
        startupReads.push(path);
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
        if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
        if (path === '/v1/account/entity-rows/acp') return {
          status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } } },
        };
        if (path === '/v1/account/entity-rows/notification-channels') {
          await notification.promise;
          return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, channels: [] } } } };
        }
        throw new Error(`Unexpected bootstrap Account request: ${path}`);
      });
    }
    const unsupported = async () => { throw new Error('Connected Services are disabled'); };
    const logger = { debug() {}, info() {}, warn() {} };
    const accountCatalogWarmup = quotasEnabled
      ? warmDaemonAccountCatalogs({ credentials, logger, signal: lifetime.signal })
      : null;
    const params = {
      api: {} as never,
      credentials,
      logger,
      nativeAccountSettingsReady: accountCatalogWarmup?.settingsReady ?? Promise.resolve(false),
      processEnv: { NODE_ENV: 'test', HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: 'false' },
      controlPort: 43101, machineId: 'machine-1', machineIdProvider: () => 'machine-1', runtimeId: 'runtime-1', cliVersion: '0.0.0',
        runningRuntime: { entrypoint: null, tree: null, builtAt: null, manifestVerified: false },
      startupSource: 'manual' as const, serviceLabel: undefined, daemonLogPath: '/tmp/daemon.log', controlToken: 'control',
      publishDaemonState: () => true, happyHomeDir: '/tmp/profile-bootstrap-home', activeServerDir: '/tmp/profile-bootstrap-server',
      filesystemAccessPolicy: { kind: 'osUser' as const }, publicReleaseChannel: 'dev' as const,
      connectedServicesRestartRequestedSessions: new Set<SessionTrackingKey>(), trackedSessionsByKey: new Map(),
      connectedServiceAuthGroupPreTurnSwitchCoordinator: { ...healthSwitchContext, switchBeforeTurn: unsupported, applyCommittedGeneration: unsupported, applyCredentialUpdate: unsupported },
      connectedServiceRuntimeQuotaSnapshots: new ConnectedServiceAuthGroupRuntimeQuotaSnapshotStore(),
      providerAccountUsageStore: createProviderAccountUsageStore(),
      publicProfileRefresh: { signal: lifetime.signal, isCurrent: account.isCurrent, actions: account.actions },
    };
    let runtime: Awaited<ReturnType<typeof startDaemonRuntimeBootstrap>> | undefined;
    const started = startDaemonRuntimeBootstrap(params).then(result => { runtime = result; return result; });
    try {
      if (quotasEnabled) await vi.waitFor(() => expect(startupReads).toContain('/v1/account/entity-rows/notification-channels'));
      await vi.waitFor(() => expect(runtime).toBeDefined());
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(account.refreshes).toHaveLength(1), { interval: 0 });
      expect(account.refreshes).toHaveLength(1);
      expect(account.refreshes[0]?.snapshot.facts.tokens).toBe(10);
      expect(runtime?.connectedServiceRefreshCoordinator).toBeNull();
      expect(Boolean(runtime?.connectedServiceQuotasCoordinator)).toBe(quotasEnabled);
      if (quotasEnabled) {
        await accountCatalogWarmup?.catalogsReady;
        expect(startupReads.filter(path => path === '/v2/account/settings')).toHaveLength(1);
        expect(startupReads.filter(path => path === '/v1/account/entity-rows/notification-channels')).toHaveLength(1);
      }
      const requestsBeforeRetirement = account.requests.length;
      lifetime.abort();
      await runtime?.publicProfileRefreshHandle?.stop();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
      expect(account.requests).toHaveLength(requestsBeforeRetirement);
      expect(account.refreshes).toHaveLength(1);
    } finally {
      notification.resolve();
      lifetime.abort();
      await started.catch(() => undefined);
      await accountCatalogWarmup?.catalogsReady.catch(() => undefined);
      await runtime?.publicProfileRefreshHandle?.stop();
      await runtime?.connectedServiceQuotasLoopHandle?.stop();
      await runtime?.stopDirectPeerServer();
      await runtime?.stopTailscaleTransferServeLifecycle();
    }
  });
});
