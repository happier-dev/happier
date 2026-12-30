import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type { ApiMachineClient } from '@/api/apiMachine';
import { configuration, reloadConfiguration } from '@/configuration';
import { saveHttpHomeIdentityId, writeStoredCredentialsForServerId } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCliRegistryHostV1 } from '@/registries/createCliRegistryHost';
import { createApiMachineTransportFixture } from '@/testkit/apiMachineTransport';
import { createBrowserRoutePublication } from '../browser/control/routePublication';
import type { BrowserProfileStore } from '../browser/profiles/store';
import { createDaemonSessionMutationCustody } from '../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import {
  createRetainedExecutionRunTranscriptAppender, readPendingExecutionRunWorkerUpdates,
  readRetainedExecutionRunRecords, readRetainedExecutionRunTranscript, releaseRetainedExecutionRunHost,
  retainExecutionRunState, retainExecutionRunWorkerUpdate,
} from '../executionRunRegistry';
import { createDaemonServerWorkBudget, createDaemonServerWorkScheduler } from '../serverWork';
import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '../testkit/fakeDaemonLifecycle.testkit';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from './bootstrapMachineSyncRuntime';

it('clears only a deleted Session’s Browser storage and retained Runs after its runner stops', async () => {
  await withConfiguredDaemonTestHome({
    prefix: 'browser-session-deletion-',
    env: { HAPPIER_SERVER_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined },
  }, async ({ homeDir }) => {
    await writeDaemonSettingsFixture(homeDir);
    reloadConfiguration();
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: homeDir,
      controller: pluginReloadController, coldStart: true, plugins: [{
        manifest: { schemaVersion: 2, id: 'acme.browser-deletion-test', version: '1.0.0', displayName: 'Browser deletion fixture',
          engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' }, contributes: {} },
        files: { 'daemon.mjs': 'export function activate() {}' },
      }] });
    const credentials = { token: 'e30.eyJzdWIiOiJvd25lciJ9.signature', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({ features: {} });
    let store: BrowserProfileStore | undefined;
    const publication = createBrowserRoutePublication({ params: {
      machineId: 'browser-machine', credentials, serverBaseUrl: 'http://127.0.0.1:3030', processEnv: {},
      getApiMachineForSessions: () => null,
      daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
      onBrowserStoragePurgeOwnerReady: owner => { store = owner.store; },
    }, readSessionAccountId: () => 'owner', runtimeActionRouteProviderTarget: {},
      setGuardBrowserResourceOwner: () => {}, shutdownSignal: new AbortController().signal,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    if (!store) throw new Error('Browser storage owner was not published');
    const profiles = store;
    const rows = [
      profiles.register({ profileId: 'session-deleted-default', storageMode: 'session', owner: { kind: 'session', id: 'deleted' } }),
      profiles.register({ profileId: 'session-deleted-ephemeral', storageMode: 'ephemeral', owner: { kind: 'session', id: 'deleted' }, cleanupOnSessionClose: true }),
      profiles.register({ profileId: 'session-neighbour-default', storageMode: 'session', owner: { kind: 'session', id: 'neighbour' } }),
      await profiles.registerPersistentProfile({ profileId: 'saved-profile', storageMode: 'user', owner: { kind: 'user', id: 'owner' } }),
    ];
    for (const profile of rows) {
      const directory = join(profiles.resolveProfileDirectory(profile.profileId), 'Default');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'marker'), profile.profileId);
    }
    const finished = {
      runId: 'finished', sessionId: 'deleted', callId: 'call', sidechainId: 'side', depth: 0,
      intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
      instructions: 'Fixture input', permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    } satisfies Parameters<typeof retainExecutionRunState>[0];
    const serverId = configuration.activeServerId;
    const homeId = 'srv_browser_test';
    await writeStoredCredentialsForServerId(serverId, credentials);
    await saveHttpHomeIdentityId({ serverId, serverUrl: configuration.serverUrl, homeServerIdentityId: homeId });
    const owner = { accountId: 'owner', serverId, machineId: 'browser-machine', installationId: 'install' };
    const guest = { ...finished, runId: 'guest' };
    const foreign = { ...finished, runId: 'foreign' };
    const resting = { ...finished, runId: 'resting', status: 'running' as const, finishedAtMs: undefined };
    await retainExecutionRunState(finished, undefined, owner);
    await retainExecutionRunState(resting, undefined, owner);
    await releaseRetainedExecutionRunHost(resting);
    await retainExecutionRunState({ ...finished, runId: 'neighbour', sessionId: 'neighbour' }, undefined, owner);
    await retainExecutionRunState({ ...finished, runId: 'detached', sessionId: null }, undefined, owner);
    await retainExecutionRunState(guest, undefined, { ...owner, accountId: 'guest' });
    const serverEnvironment = createEnvKeyScope(['HAPPIER_ACTIVE_SERVER_ID']);
    try {
      serverEnvironment.patch({ HAPPIER_ACTIVE_SERVER_ID: 'company' });
      reloadConfiguration();
      const otherServerId = configuration.activeServerId;
      expect(otherServerId).not.toEqual(serverId);
      await writeStoredCredentialsForServerId(otherServerId, credentials);
      await saveHttpHomeIdentityId({ serverId: otherServerId, serverUrl: configuration.serverUrl, homeServerIdentityId: 'srv_other_home' });
      await retainExecutionRunState(foreign, undefined, { ...owner, serverId: otherServerId });
    } finally {
      serverEnvironment.restore();
      reloadConfiguration();
    }
    const readRunIds = async () => (await readRetainedExecutionRunRecords()).map(record => record.state.runId).sort();
    for (const run of [finished, foreign]) {
      await createRetainedExecutionRunTranscriptAppender(run.runId)({ id: 'answer', createdAt: 2, messageRole: 'agent',
        content: { t: 'plain', v: { type: 'text', text: 'Fixture answer' } } });
      await retainExecutionRunWorkerUpdate({ sessionId: 'deleted', localId: 'delivery', update: {
        v: 1, workerKind: 'execution_run', workerId: run.runId, ownerState: 'succeeded', wake: 'finished',
        headline: 'Finished', result: 'Fixture answer', canInspect: true,
      } });
    }
    expect(await readRunIds()).toEqual(['detached', 'finished', 'foreign', 'guest', 'neighbour', 'resting']);
    expect(await readRetainedExecutionRunTranscript(finished.runId)).toBeDefined();
    expect(await readPendingExecutionRunWorkerUpdates()).toHaveLength(2);
    let runnerStopped = false;
    const listeners = new Set<Parameters<ApiMachineClient['onSessionDeletedChange']>[0]>();
    // The Machine socket is the external boundary. Bootstrap's subscription,
    // deletion ordering, route publication and on-disk profile purge stay real.
    const transport = { ...createApiMachineTransportFixture(), connect() {}, setRPCHandlers: () => ({}),
      onSessionDeletedChange: (listener: Parameters<ApiMachineClient['onSessionDeletedChange']>[0]) => {
        listeners.add(listener); return () => { listeners.delete(listener); };
      }, updateDaemonState: async () => {}, updateMachineMetadata: async () => {},
      emitExternalSessionTranscriptUpdate() {},
    };
    let runtime: Awaited<ReturnType<typeof bootstrapMachineSyncRuntime>> | undefined;
    try {
      const input = { cliVersion: 'test', machineId: 'browser-machine', credentials,
        machine: { id: 'browser-machine', encryptionMode: 'plain' as const, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 },
        preferredHost: 'localhost', happyHomeDir: homeDir, happyLibDir: homeDir,
        filesystemAccessPolicy: { kind: 'osUser' as const }, takeoverRequested: false, isShuttingDown: () => false,
        createConnectedApiMachine: () => transport as unknown as ApiMachineClient,
        attachTransferRuntimeStatePublisher: async () => {}, startAutomationWorkerForMachine: () => null,
        startMemoryWorkerForMachine: async () => null, startVoiceInferenceWorkerForMachine: async () => null,
        spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
        spawnSessionForInternalResume: async () => ({ type: 'success' as const, sessionId: 'unused' }),
        stopSession: async () => runnerStopped ? { status: 'not_found' as const }
          : { status: 'incomplete' as const, reason: 'runner_exit_timeout' as const },
        isSessionAlreadyRunning: async () => false,
        purgeBrowserStorageForSessionDeleted: publication.purgeBrowserStorageForSessionDeleted,
        loadLocalSessionMetadataForHandoff: async () => null, beforeShutdown: async () => {}, requestShutdown() {},
        directPeerServerLifecycle: null, directTransferRegistryHost: createCliRegistryHostV1(),
        connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null,
        daemonServerWorkScheduler: createDaemonServerWorkScheduler({ budget: createDaemonServerWorkBudget({ maxConcurrentWrites: 1 }) }),
        getServerFeaturesSnapshot: () => ({ status: 'ready' as const, features }),
      };
      runtime = await bootstrapMachineSyncRuntime(input);
      expect(listeners.size).toBeGreaterThan(0);
      const deleted = { sessionId: 'deleted', cursor: 12, accountScope: { activeServerDir: homeDir, accountSubject: 'owner' } };
      const consumeDeletion = async (change: Parameters<Parameters<ApiMachineClient['onSessionDeletedChange']>[0]>[0]) => {
        for (const listener of listeners) await listener(change);
      };
      const physicalDeletion = { ...deleted, cursor: 13, deletedFromHomeId: homeId };
      await expect(consumeDeletion(physicalDeletion)).rejects.toThrow('deleted_session_runner_retirement_incomplete');
      expect(await readRunIds()).toContain(finished.runId);
      runnerStopped = true;
      await consumeDeletion(deleted);
      expect(await readRunIds()).toEqual(['detached', 'finished', 'foreign', 'guest', 'neighbour', 'resting']);
      await consumeDeletion(physicalDeletion);
      for (const profile of rows.slice(0, 2)) {
        await expect(access(profiles.resolveProfileDirectory(profile.profileId))).rejects.toMatchObject({ code: 'ENOENT' });
      }
      for (const profile of rows.slice(2)) {
        expect(await readFile(join(profiles.resolveProfileDirectory(profile.profileId), 'Default', 'marker'), 'utf8')).toBe(profile.profileId);
      }
      expect(await readRunIds()).toEqual(['detached', 'foreign', 'neighbour']);
      expect(await readRetainedExecutionRunTranscript(finished.runId)).toBeUndefined();
      expect(await readRetainedExecutionRunTranscript(foreign.runId)).toBeDefined();
      expect((await readPendingExecutionRunWorkerUpdates()).map(delivery => delivery.update.workerId)).toEqual(['foreign']);
      // Replay is idempotent and keeps the unrelated Session's storage intact.
      await consumeDeletion(physicalDeletion);
      expect(await readFile(join(profiles.resolveProfileDirectory(rows[2]!.profileId), 'Default', 'marker'), 'utf8')).toBe(rows[2]!.profileId);
    } finally {
      if (runtime) await retireMachineSyncRuntimeAttempt(runtime);
      await publication.dispose();
      await fixture.dispose();
    }
  });
});
