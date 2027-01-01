import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';

import type { ExecutionRunConnectedServicesLaunchV1 } from '@happier-dev/protocol';

import { writeExecutionRunActivityMarker } from '@/agent/runtime/bridges/executionRun/activityMarkers';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { ensurePrivateConnectedServiceMaterializedRoot } from '@/daemon/connectedServices/materialize/privateMaterializedRoot';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import * as executionRunRegistry from '@/daemon/executionRunRegistry';
import { startDaemonHeartbeatLoop } from '@/daemon/lifecycle/heartbeat';
import {
  findRequesterSessionCredentialBinding,
  listRequesterSessionCredentialBindings,
  retireRequesterSessionCredentialCustody,
} from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
  onListen: undefined as (() => Promise<void>) | undefined,
  refuseRemoval: undefined as ((root: string) => boolean) | undefined,
}));

// Only the listening socket is replaced. Both control runtimes run their real startup.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    await boundary.onListen?.();
    return { port: 43131, stop: async () => {} };
  },
}));

// Fail only the operating system removal of the Run's own materialized root.
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    rm: async (...args: Parameters<typeof fs.rm>) => {
      if (typeof args[0] === 'string' && boundary.refuseRemoval?.(args[0])) {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      }
      return fs.rm(...args);
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  boundary.control = null;
  boundary.onListen = undefined;
  boundary.refuseRemoval = undefined;
});

export async function assertScopedLentRunCleanup(
  parent: 'tracked' | 'savedSignIn' | 'noSignIn' | 'ordinary',
  options?: { refuseRemoval?: true },
) {
  const ordinary = parent === 'ordinary';
  const sessionExited = parent !== 'tracked';
  const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
  const key = `${service.pluginId}/${service.localId}`;
  const ref = { service, accountId: ordinary ? 'own' : 'lent' };
  const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
  const payload = { v: 1 as const, values: { token: 'lent-key' } };
  const custodyServerId = 'session-home';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', true, undefined, undefined,
    { serverId: custodyServerId, requesterSessionCustodyServerId: custodyServerId,
      additionalPluginIds: [service.pluginId],
      ordinaryAccountSession: ordinary,
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } });
  const { attribution, homeServerIdentityId } = h.requester.bootstrap;
  if (!homeServerIdentityId) throw new Error('Missing the Home of the guest');
  const scopedAttribution = { ...attribution, serverId: homeServerIdentityId };
  if (!ordinary) {
    h.tracked.scopedSessionRequester = { attribution: scopedAttribution, homeServerIdentityId };
    h.tracked.requesterWorkAttributionV1 = scopedAttribution;
    h.tracked.lentConnectedAccounts = new Map([[key, {
      account: ref,
      content: { kind: 'connectedService', credentialRevision, authenticationModeId: 'api-key', payload },
    }]]);
  }

  const runId = `run_${randomUUID()}`;
  const run = {
    runId, callId: 'call', sidechainId: 'side', sessionId: h.sessionId, depth: 0, intent: 'agent',
    ...(!ordinary ? { nativeRequester: { kind: 'isolated', separationRequired: true, requester: attribution } as const } : {}),
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Run',
    permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    status: 'running', startedAtMs: Date.now(),
  } satisfies ExecutionRunState;
  await executionRunRegistry.retainExecutionRunState(run);
  const root = resolveConnectedServiceMaterializedRootDir({
    baseDir: join(h.f.directory, 'connected-services'), agentId: 'codex', materializationKey: runId,
  });
  const activationId = randomUUID();
  const connectedServices = {
    v: 2 as const, bindingsByServiceId: { [key]: { source: 'connected' as const, selection: 'profile' as const, profileId: ref.accountId } },
  };
  let registration: ExecutionRunConnectedServicesLaunchV1;
  if (ordinary) {
    // Pre-crash files for an ordinary Run. Exercise the real marker writer and restart below.
    await ensurePrivateConnectedServiceMaterializedRoot(root);
    await writeFile(join(root, 'sign-in.json'), JSON.stringify({ token: 'own-key' }), { mode: 0o600 });
    registration = {
      v: 1, activationId, runKey: runId, agentId: 'codex', materializationKey: runId,
      connectedServicesBindings: connectedServices, connectedServiceSelectionsEnv: {},
      sessionDirectory: h.cwd, materializedRoot: root,
    };
  } else {
    const materialized = await boundary.control!.materializeConnectedServicesForExecutionRun!({
      activationId, runId, runnerPid: h.runner.pid, agentId: 'codex', cwd: h.cwd, connectedServices,
    });
    if (!materialized.ok || !materialized.registration) {
      throw new Error(`Missing account materialization registration: ${JSON.stringify(materialized)}`);
    }
    registration = materialized.registration;
  }
  expect(await readdir(root)).not.toHaveLength(0);

  await writeExecutionRunActivityMarker({
    runId, nowMs: Date.now(), opts: { force: true }, controllers: new Map(),
    runs: new Map([[runId, { ...run, launch: { connectedServicesRegistration: registration } }]]),
    enqueueMarkerWrite: (_id, write) => write(),
  });
  const readMarker = async () => (await executionRunRegistry.listExecutionRunMarkersForRehydration()).find(marker => marker.runId === runId);
  const runningMarker = await readMarker();
  expect(runningMarker?.executionRunConnectedServicesCleanupReceiptV1).toMatchObject({ runKey: runId, activationId: registration.activationId });

  if (sessionExited) {
    // The replacement daemon's process census has no parent Session to reattach.
    h.trackedSessionsByKey.delete(h.tracked.trackingKey);
    if (parent === 'noSignIn') {
      expect(await retireRequesterSessionCredentialCustody({
        happyHomeDir: h.f.directory, sessionId: h.sessionId, attribution,
      })).toBe(true);
    }
    if (!ordinary) {
      const bindings = await listRequesterSessionCredentialBindings({
        happyHomeDir: h.f.directory, serverId: custodyServerId,
        machineId: attribution.machineId, installationId: attribution.installationId,
      });
      expect(findRequesterSessionCredentialBinding(bindings, h.sessionId).status).toBe(parent === 'savedSignIn' ? 'bound' : 'absent');
    }
  }

  const rootAtReceiptClear: boolean[] = [];
  const clearReceipt = executionRunRegistry.clearExecutionRunConnectedServicesCleanupReceipt;
  vi.spyOn(executionRunRegistry, 'clearExecutionRunConnectedServicesCleanupReceipt').mockImplementation(async id => {
    if (id === runId) rootAtReceiptClear.push(existsSync(root));
    await clearReceipt(id);
  });
  let runnerDiedWhileStopped: (() => void) | undefined;
  if (sessionExited) {
    runnerDiedWhileStopped = () => {
      const kill = process.kill.bind(process);
      vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid === h.runner.pid && signal === 0) throw Object.assign(new Error('Runner exited'), { code: 'ESRCH' });
        return kill(pid, signal);
      });
    };
  } else {
    // A Run already terminal before restart still uses passive startup cleanup.
    boundary.onListen = async () => {
      if (!runningMarker) throw new Error('Missing the running marker');
      const finishedAtMs = Date.now();
      await executionRunRegistry.retainExecutionRunState({ ...run, status: 'succeeded', finishedAtMs });
      await executionRunRegistry.writeExecutionRunMarker({
        ...runningMarker, status: 'succeeded', updatedAtMs: finishedAtMs, finishedAtMs,
      });
    };
  }
  let removalAttempts = 0;
  if (options?.refuseRemoval) {
    boundary.refuseRemoval = path => {
      if (path !== root) return false;
      removalAttempts++;
      return true;
    };
  }
  const replacement = await h.restartDaemonControl(runnerDiedWhileStopped);
  if (sessionExited) {
    expect(await readMarker()).toMatchObject({
      status: 'running',
      executionRunConnectedServicesCleanupReceiptV1: runningMarker?.executionRunConnectedServicesCleanupReceiptV1,
    });
    expect(existsSync(root)).toBe(true);
    let retirement: Promise<void> | undefined;
    const heartbeat = startDaemonHeartbeatLoop({
      trackedSessionsByKey: h.trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      retireEndedRunnerOwnedState: reason => (retirement = replacement.retireEndedRunnerOwnedState(reason)),
      fileState: { pid: process.pid, httpPort: 43131, startedAt: Date.now(), startedWithCliVersion: '0.0.0' },
      currentCliVersion: '0.0.0',
    });
    clearInterval(heartbeat);
    if (!retirement) throw new Error('Heartbeat did not start Run reconciliation');
    await retirement;
    expect(await executionRunRegistry.readRetainedExecutionRunRecord(runId)).toMatchObject({
      state: { status: 'failed', error: { code: 'execution_run_host_lost' } },
    });
  }
  const terminalMarker = await readMarker();
  expect(terminalMarker).toMatchObject({ status: sessionExited ? 'failed' : 'succeeded' });
  if (options?.refuseRemoval) {
    expect(existsSync(root)).toBe(true);
    expect(rootAtReceiptClear).toEqual([]);
    expect(terminalMarker?.executionRunConnectedServicesCleanupReceiptV1)
      .toEqual(runningMarker?.executionRunConnectedServicesCleanupReceiptV1);
    // A later, unrelated runner exit has no new transition for this Run.
    await replacement.retireEndedRunnerOwnedState();
    expect(removalAttempts).toBe(1);
    return;
  }
  expect({
    filesRemain: existsSync(root),
    receiptRemains: terminalMarker?.executionRunConnectedServicesCleanupReceiptV1 !== undefined,
    filesAtReceiptClear: rootAtReceiptClear,
  }).toEqual({ filesRemain: false, receiptRemains: false, filesAtReceiptClear: [false] });
}
