import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';

import { writeExecutionRunActivityMarker } from '@/agent/runtime/bridges/executionRun/activityMarkers';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import * as executionRunRegistry from '@/daemon/executionRunRegistry';
import {
  findRequesterSessionCredentialBinding,
  listRequesterSessionCredentialBindings,
  retireRequesterSessionCredentialCustody,
} from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
  onListen: undefined as (() => Promise<void>) | undefined,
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

afterEach(() => {
  vi.restoreAllMocks();
  boundary.control = null;
  boundary.onListen = undefined;
});

export async function assertScopedLentRunCleanup(parent: 'tracked' | 'savedSignIn' | 'noSignIn') {
  const sessionExited = parent !== 'tracked';
  const custodyServerId = 'session-home';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'codex', true, undefined, undefined,
    { serverId: custodyServerId, requesterSessionCustodyServerId: custodyServerId,
      additionalPluginIds: ['happier.voice.openai'],
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) } });
  const { attribution, homeServerIdentityId } = h.requester.bootstrap;
  if (!homeServerIdentityId) throw new Error('Missing the Home of the guest');
  const scopedAttribution = { ...attribution, serverId: homeServerIdentityId };
  h.tracked.scopedSessionRequester = { attribution: scopedAttribution, homeServerIdentityId };
  h.tracked.requesterWorkAttributionV1 = scopedAttribution;
  const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
  const key = `${service.pluginId}/${service.localId}`;
  h.tracked.lentConnectedAccounts = new Map([[key, {
    account: { service, accountId: 'lent' },
    content: { kind: 'connectedService', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
      authenticationModeId: 'api-key', payload: { v: 1, values: { token: 'lent-key' } } },
  }]]);

  const runId = `run_${randomUUID()}`;
  const run = {
    runId, callId: 'call', sidechainId: 'side', sessionId: h.sessionId, depth: 0, intent: 'agent',
    nativeRequester: { kind: 'isolated', separationRequired: true, requester: attribution },
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex', instructions: 'Run',
    permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    status: 'running', startedAtMs: Date.now(),
  } satisfies ExecutionRunState;
  await executionRunRegistry.retainExecutionRunState(run);
  const materialized = await boundary.control!.materializeConnectedServicesForExecutionRun!({
    activationId: randomUUID(), runId, runnerPid: h.runner.pid, agentId: 'codex', cwd: h.cwd,
    connectedServices: { v: 2, bindingsByServiceId: { [key]: { source: 'connected', selection: 'profile', profileId: 'lent' } } },
  });
  if (!materialized.ok || !materialized.registration) throw new Error('Missing the lent account materialization registration');
  const registration = materialized.registration;
  const root = resolveConnectedServiceMaterializedRootDir({
    baseDir: join(h.f.directory, 'connected-services'), agentId: 'codex', materializationKey: runId,
  });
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
    const bindings = await listRequesterSessionCredentialBindings({
      happyHomeDir: h.f.directory, serverId: custodyServerId,
      machineId: attribution.machineId, installationId: attribution.installationId,
    });
    expect(findRequesterSessionCredentialBinding(bindings, h.sessionId).status).toBe(parent === 'savedSignIn' ? 'bound' : 'absent');
  }

  const rootAtReceiptClear: boolean[] = [];
  const clearReceipt = executionRunRegistry.clearExecutionRunConnectedServicesCleanupReceipt;
  vi.spyOn(executionRunRegistry, 'clearExecutionRunConnectedServicesCleanupReceipt').mockImplementation(async id => {
    if (id === runId) rootAtReceiptClear.push(existsSync(root));
    await clearReceipt(id);
  });
  // Settle the Run before startup reads the markers and reclaims files.
  boundary.onListen = async () => {
    expect(existsSync(root)).toBe(true);
    if (!runningMarker) throw new Error('Missing the running marker');
    if (sessionExited) {
      const reconciled = await executionRunRegistry.reconcileRetainedExecutionRunRecord(runId, {
        nowMs: Date.now(), isPidAlive: () => false,
      });
      expect(reconciled).toMatchObject({ state: { status: 'failed', error: { code: 'execution_run_host_lost' } } });
      expect((await readMarker())?.executionRunConnectedServicesCleanupReceiptV1).toEqual(
        runningMarker.executionRunConnectedServicesCleanupReceiptV1,
      );
      return;
    }
    const finishedAtMs = Date.now();
    await executionRunRegistry.retainExecutionRunState({ ...run, status: 'succeeded', finishedAtMs });
    await executionRunRegistry.writeExecutionRunMarker({
      ...runningMarker, status: 'succeeded', updatedAtMs: finishedAtMs, finishedAtMs,
    });
  };
  await h.restartDaemonControl();
  const terminalMarker = await readMarker();
  expect(terminalMarker).toMatchObject({ status: sessionExited ? 'failed' : 'succeeded' });
  expect({
    filesRemain: existsSync(root),
    receiptRemains: terminalMarker?.executionRunConnectedServicesCleanupReceiptV1 !== undefined,
    filesAtReceiptClear: rootAtReceiptClear,
  }).toEqual({ filesRemain: false, receiptRemains: false, filesAtReceiptClear: [false] });
}
