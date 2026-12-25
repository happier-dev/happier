import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { SessionInputLiveWork } from '@/agent/runtime/session/input/_types';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/merged';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readLocalSessionLiveWork } from '@/session/transport/rpc/localSessionRpcChannel';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import { readProcessIdentityByPid } from '../processIdentity';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '../processSupervision/sessionRunnerRespawnDescriptor';
import { hashProcessCommand, listStoppedScopedSessions, writeSessionMarker } from '../sessionRegistry';
import { reattachTrackedSessionsFromMarkers } from '../sessions/reattachFromMarkers';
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

const AGENT_PLUGIN = 'happier.agent.opencode';
let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  // Naming the plugin only here, not for activation, keeps the daemon's own rule for what starts with it.
  plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { contributes: await resolveMergedContributionRegistry({ pluginIds: [AGENT_PLUGIN] }) } });
}, 120_000);
afterAll(async () => { await plugins?.dispose(); await pluginReloadController.shutdown(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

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
  // The daemon alone was restarted; nothing is newer.
  { by: 'the restarted computer', work: idle, ends: false, sameVersion: true },
] as const)('$by renews an outdated runner only its person can start ($work): $ends', async (row) => {
  const { by, work, ends } = row;
  const sameVersion = 'sameVersion' in row;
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
    const installVersion = async (version: string) => {
      const path = join(homeDir, 'versions', version, 'package-dist', 'index.mjs');
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, "process.send('ready'); setInterval(() => {}, 1000);\n");
      return path;
    };
    const current = await installVersion('0.0.2');
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', current);
    const entrypoint = sameVersion ? current : await installVersion('0.0.1');
    const child = spawn(process.execPath, [entrypoint, '--happy-starting-mode', 'remote', '--started-by', 'daemon'],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message');
      const pid = child.pid!;
      const identity = await readProcessIdentityByPid(pid);
      if (!identity) throw new Error('Missing process fixture identity');
      const witness = { processStartTimeMs: identity.processStartTimeMs, processCommandHash: hashProcessCommand(identity.command) };
      const currentAgentSource = plugins.registry.readPluginSourceCustody?.(AGENT_PLUGIN);
      if (!currentAgentSource) throw new Error('Missing Agent source fixture');
      const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions({
        directory: homeDir, backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' },
      }, { vendorResumeId: 'agent-conversation' });
      if (!respawn) throw new Error('Missing respawn fixture');
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: sessionId, startedBy: 'daemon',
        ...witness, processCommand: identity.command, respawn,
        runnerAgentSourceCustodyV1: sameVersion ? currentAgentSource : { kind: 'development', registeredRootId: 'the-older-version' },
        scopedSessionRequester: { homeServerIdentityId: 'home-identity', attribution: {
          accountId, serverId: 'home-identity', machineId: 'machine', installationId: 'installation' },
          start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
            accountEncryptionMode: 'e2ee', accountId, custodianAccountId: 'owner', serverIdentityId: 'home-identity', machineId: 'machine',
            installationId: 'installation', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true,
            target: { kind: 'machine', machineId: 'machine' } } } } });
      // What a restarted daemon has: the Session from its marker, and an Agent that is installed but not used yet.
      await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: sessions, credentials });
      expect([...sessions.values()].map(tracked => tracked.happySessionId)).toEqual([sessionId]);
      expect(plugins.registry.agentRuntimesByAgentId.has('opencode')).toBe(false);
      expect(await runtime.sessionRunnerStatus.get({ sessionId })).toMatchObject({
        versionState: sameVersion ? 'current' : 'stale', plannedRestart: { eligible: true, disabledReason: null } });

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
        // Their next message opens it from this, on the newer version and in the same conversation.
        expect(await listStoppedScopedSessions()).toMatchObject([{ sessionId, conversationId: 'agent-conversation',
          scopedSessionRequester: { attribution: { accountId } } }]);
      } else {
        expect(result).toMatchObject(sameVersion ? { status: 'already_current' } : work ? { status: 'busy' }
          : { status: 'partial_failure', diagnostics: { activityObservation: 'unavailable' } });
        expect(child.exitCode === null && child.signalCode === null).toBe(true);
        expect(await listStoppedScopedSessions()).toEqual([]);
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
