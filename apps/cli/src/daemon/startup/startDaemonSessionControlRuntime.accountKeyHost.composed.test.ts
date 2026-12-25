import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { handOverLocalSessionHost, readLocalSessionHostLiveWork } from '@/session/transport/rpc/localSessionRpcChannel';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { mintSessionTrackingKey, type SessionTrackingKey } from '../sessions/sessionTrackingKey';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '../types';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';

// The Session host is another process; its owner-only local channel is the boundary. What the host does when it is
// asked to hand over, and where the next Session goes, is proven in sessionHost.test.ts and daemonSessionHost.test.ts.
vi.mock('@/session/transport/rpc/localSessionRpcChannel', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/localSessionRpcChannel')>(),
  watchLocalSessionHostSession: vi.fn(() => ({ admitted: Promise.resolve(true), ended: new Promise(() => {}) })),
  readLocalSessionHostLiveWork: vi.fn(async () => null),
  hasLocalSessionHostEndpoint: vi.fn(() => true),
  handOverLocalSessionHost: vi.fn(async () => true),
}));
afterEach(() => { vi.restoreAllMocks(); });

it.each([
  { accountKeyReceived: true, handsOver: true },
  { accountKeyReceived: false, handsOver: false },
])('replaces a Session host of the same version when the Account key arrived after it started ($accountKeyReceived)', async ({ accountKeyReceived, handsOver }) => {
  await withConfiguredDaemonTestHome({ prefix: 'account-key-host-' }, async ({ homeDir }) => {
    vi.mocked(handOverLocalSessionHost).mockClear();
    vi.mocked(readLocalSessionHostLiveWork).mockClear();
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('The Home is not reachable in this test'));
    const host = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'session-host'], { stdio: 'ignore' });
    await once(host, 'spawn');
    const trackingKey = mintSessionTrackingKey();
    const sessions = new Map<SessionTrackingKey, TrackedSession>([[trackingKey, { trackingKey, pid: host.pid!, startedBy: 'daemon',
      happySessionId: 'hosted-session', reattachedFromDiskMarker: true, processCommand: `${process.execPath} session-host`,
      spawnOptions: { directory: homeDir } }]]);
    const credentials = { token: 'fixture-owner', encryption: null } satisfies StoredCredentials;
    const custody = createDaemonSessionMutationCustody({ credentials });
    const runtime = await startDaemonSessionControlRuntime({
      accountKeyReceived,
      machineId: 'machine', serverId: configuration.activeServerId, serverBaseUrl: configuration.apiServerUrl,
      externalActionAccountId: 'owner', credentials, api: {} as never, daemonSessionMutationCustody: custody,
      connectedServicesMaterializationBaseDir: join(homeDir, 'connected-services'),
      getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
      trackedSessionsByKey: sessions, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
      spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => null, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), connectedServicesRestartRequestedSessions: new Set(),
      startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
      beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {},
      processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0' },
    });
    try {
      await vi.waitFor(() => expect(readLocalSessionHostLiveWork).toHaveBeenCalled(), { timeout: 10_000 });
      if (handsOver) await vi.waitFor(() => expect(handOverLocalSessionHost).toHaveBeenCalledWith({ hostPid: host.pid }), { timeout: 10_000 });
      else {
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(handOverLocalSessionHost).not.toHaveBeenCalled();
      }
    } finally {
      const exited = once(host, 'exit');
      host.kill('SIGKILL');
      await exited;
      sessions.clear();
      await runtime.stopControlServer();
      await custody.close();
    }
  });
}, 60_000);
