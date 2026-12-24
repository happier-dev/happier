import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { readLocalSessionLiveWork } from '@/session/transport/rpc/localSessionRpcChannel';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { readProcessIdentityByPid } from '../processIdentity';
import { hashProcessCommand, writeSessionMarker } from '../sessionRegistry';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '../sessions/sessionTrackingKey';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '../types';
import { startDaemonSessionControlRuntime } from './startDaemonSessionControlRuntime';

// The runner is another process; its answer on the owner-only local channel is the boundary.
// `localSessionRpcChannel.test.ts` proves that channel itself.
vi.mock('@/session/transport/rpc/localSessionRpcChannel', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/localSessionRpcChannel')>(),
  readLocalSessionLiveWork: vi.fn(),
}));

afterEach(() => vi.restoreAllMocks());

const idle: SessionInputLiveWork = { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', settledAt: 1 };

/**
 * A computer moved to a newer version while a guest's Session, whose person never signed in here,
 * still runs the older one. The local "refresh Sessions on update" setting keeps its default (off).
 */
it.each([
  { by: 'the restarted computer', work: idle, ends: true },
  { by: 'the restarted computer', work: { ...idle, session: 'active', input: 'active' }, ends: false },
  { by: 'the restarted computer', work: { ...idle, agents: 'active' }, ends: false },
  { by: 'the restarted computer', work: { ...idle, attention: 'active' }, ends: false },
  { by: 'the restarted computer', work: null, ends: false },
  { by: 'the guest', work: idle, ends: true },
  { by: 'the guest', work: { ...idle, session: 'active', input: 'active' }, ends: false },
  // On a computer that asks its owner for each start, the owner's own Session also runs on one signed start.
  { by: 'the restarted computer', work: idle, ends: true, person: 'owner' },
] as const)('$by renews an outdated runner only its person can start ($work): $ends', async (row) => {
  const { by, work, ends } = row;
  const accountId = 'person' in row ? row.person : 'guest';
  await withConfiguredDaemonTestHome({ prefix: 'guest-runner-renewal-' }, async ({ homeDir }) => {
    vi.mocked(readLocalSessionLiveWork).mockResolvedValue(work);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      throw new Error(`This computer has no sign-in for the guest's Home data: ${new URL(String(url)).pathname}`);
    });
    const sessionId = 'guest-session';
    const sessions = new Map<SessionTrackingKey, TrackedSession>();
    const credentials = { token: 'fixture-owner', encryption: null } satisfies StoredCredentials;
    const custody = createDaemonSessionMutationCustody({ credentials });
    const runtime = await startDaemonSessionControlRuntime({
      machineId: 'machine', serverId: configuration.activeServerId, serverBaseUrl: configuration.apiServerUrl,
      externalActionAccountId: 'owner', credentials, api: {} as never, daemonSessionMutationCustody: custody,
      connectedServicesMaterializationBaseDir: join(homeDir, 'connected-services'),
      getConnectedServiceRefreshCoordinator: () => null, getConnectedServiceQuotasCoordinator: () => null,
      trackedSessionsByKey: sessions, spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
      spawnWebhookTimeoutByKey: new Map(), getApiMachineForSessions: () => null, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), connectedServicesRestartRequestedSessions: new Set(),
      startupTerminalRecovery: { disconnectedTerminalHostCandidates: [], unresolvedTerminalHostSessionIds: [] },
      beforeShutdown: async () => {}, onHappySessionWebhook: async () => {}, requestShutdown: () => {},
      resolveRequesterSessionRuntimeContext: async () => null,
      releaseRequesterSessionRuntimeContext: async context => { await context.dispose(); },
      processEnv: { HAPPIER_DAEMON_SESSION_RESPAWN_ENABLED: '0' },
    });
    const entrypoint = join(homeDir, 'versions', '0.0.1', 'package-dist', 'index.mjs');
    await mkdir(join(entrypoint, '..'), { recursive: true });
    await writeFile(entrypoint, "process.send('ready'); setInterval(() => {}, 1000);\n");
    const child = spawn(process.execPath, [entrypoint, '--happy-starting-mode', 'remote', '--started-by', 'daemon'],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message');
      const pid = child.pid!;
      const identity = await readProcessIdentityByPid(pid);
      if (!identity) throw new Error('Missing process fixture identity');
      const witness = { processStartTimeMs: identity.processStartTimeMs, processCommandHash: hashProcessCommand(identity.command) };
      const tracked: TrackedSession = {
        trackingKey: legacyPidSessionTrackingKey(pid), pid, childProcess: child, happySessionId: sessionId, startedBy: 'daemon',
        ...witness, processCommand: identity.command, vendorResumeId: 'agent-conversation',
        scopedSessionRequester: { homeServerIdentityId: 'home-identity', attribution: {
          accountId, serverId: 'home-identity', machineId: 'machine', installationId: 'installation' } },
        spawnOptions: { directory: homeDir, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
      };
      sessions.set(tracked.trackingKey, tracked);
      await writeSessionMarker({ trackingKey: tracked.trackingKey, pid, happySessionId: sessionId, startedBy: 'daemon', ...witness });

      const restart = async () => {
        if (by === 'the restarted computer') {
          const outcome = await runtime.restartStaleSessionRunnersAfterDaemonStart();
          return outcome.status === 'completed' ? outcome.result.results[0] : outcome;
        }
        const response = await fetch(`http://127.0.0.1:${runtime.controlPort}/session-runners/restart`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-happier-daemon-token': runtime.controlToken },
          body: JSON.stringify({ sessionId, mode: 'if_stale', reason: 'ui_stale_runner_banner' }),
        });
        return await response.json();
      };
      const result = await restart();

      if (ends) {
        expect(result).toMatchObject({ ok: true, status: 'restarted', sessionId });
        await exited;
        expect(sessions.size).toBe(0);
      } else {
        expect(result).toMatchObject(work ? { status: 'busy' }
          : { status: 'partial_failure', diagnostics: { activityObservation: 'unavailable' } });
        expect(child.exitCode === null && child.signalCode === null).toBe(true);
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      sessions.clear();
      await runtime.stopControlServer();
      await custody.close();
    }
  });
}, 20_000);
