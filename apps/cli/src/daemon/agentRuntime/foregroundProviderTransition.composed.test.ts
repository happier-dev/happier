import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod/mini';

import {
  authorizeCurrentAgentRuntimeDaemonModelTransition,
  dispatchCurrentRunnerDaemonPluginService,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient';
import { configuration } from '@/configuration';
import { readCredentials } from '@/persistence';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { readProcessIdentityByPid } from '../processIdentity';
import { adoptSessionsFromMarkers } from '../reattach';
import { readSessionMarker } from '../sessionRegistry';
import { registerExternalSessionIdentity } from '../sessions/onHappySessionWebhook';
import type { TrackedSessionMap } from '../sessions/sessionTrackingKey';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { createForegroundAgentRuntimeAdmissionOwner } from './foregroundAdmission';
import { withForegroundProviderFixture } from './prepareForegroundAdmission.providers.testkit';
import { promoteForegroundDaemonServiceAuthority } from './promoteForegroundDaemonServiceAuthority';
import type { AgentRuntimeDaemonServiceAuthorityExpectedInput } from './sessionBridgeAuthorization';

it.each(['provider', 'default'] as const)('changes Provider models in a terminal Session launched on %s and after daemon reattachment', { timeout: 60_000 }, async (initialModel) => {
  await withForegroundProviderFixture({ configFileAgent: true, additionalProviderConnection: true,
    settings: { version: 1, providerSecretValue: 'selected-terminal-key' } }, async (fixture) => {
    const trackedSessions: TrackedSessionMap = new Map();
    const registry = new ConnectedServiceRuntimeRegistry();
    const credentials = await readCredentials();
    if (!credentials) throw new Error('Foreground fixture credentials unavailable');
    const startHost = (tracked: TrackedSessionMap) => createRequesterSessionControlRuntimeFixture({
      happyHomeDir: fixture.home,
      activeServerDir: configuration.activeServerDir,
      serverId: configuration.activeServerId,
      serverHttpBaseUrl: configuration.serverUrl,
      machineId: 'machine-1',
      custodianAccountId: 'foreground-account',
      credentials,
      connectedServicesMaterializationBaseDir: join(fixture.home, 'connected-services'),
      registry,
      trackedSessions: tracked,
      getRequester: () => null,
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      startup: {
        pluginRuntimeController: fixture.runtime.controller,
        resolveSessionSpawnDirectTargetTransport: undefined,
        resolveCurrentMachineExecutionOriginContext: async () => ({
          machineId: 'machine-1', serverIdentityId: configuration.activeServerId,
        }),
      },
    });
    const providerSelection = fixture.request({ profileId: undefined }).selection?.ref;
    if (!providerSelection || !('providerConnectionId' in providerSelection) || !providerSelection.providerConnectionId) {
      throw new Error('Foreground fixture Provider selection unavailable');
    }
    const provider = { ...providerSelection, providerConnectionId: providerSelection.providerConnectionId };
    const overrides = { profileId: undefined, ...(initialModel === 'default' ? { selection: undefined } : {}) };
    const request = fixture.request(overrides);
    const sessionId = request.sessionId;
    let host = await startHost(trackedSessions);
    let authority: AgentRuntimeDaemonServiceAuthorityExpectedInput | undefined;
    const admission = createForegroundAgentRuntimeAdmissionOwner({
      connectedServiceRuntimeRegistry: registry,
      prepare: () => fixture.prepare(overrides),
      getHttpPort: () => host.runtime.controlPort,
      async promoteDaemonServiceAuthority(input) {
        const promoted = await promoteForegroundDaemonServiceAuthority({
          ...input, trackedSessions, happyHomeDir: fixture.home, publicReleaseRing: configuration.publicReleaseRing,
        });
        if (promoted) authority = {
          happyHomeDir: fixture.home, publicReleaseRing: configuration.publicReleaseRing,
          path: input.authorityFilePath, sessionId, runner: input.runner, retainedAgent: input.retainedAgent,
        };
        return promoted;
      },
    });
    try {
      const admitted = await admission.admit(request);
      if (!admitted.ok) throw new Error(admitted.error.code);
      const report = () => registerExternalSessionIdentity({
        trackedSessionsByKey: trackedSessions, pid: request.foregroundPid, sessionId,
        metadata: { path: request.directory, host: 'fixture', startedBy: 'terminal', machineId: 'machine-1' },
      });
      const tracked = await report();
      if (!tracked) throw new Error('Foreground process registration unavailable');
      const { descriptor, admissionFilePath } = admitted.capability;
      const { capability } = z.looseObject({ capability: z.string() }).parse(JSON.parse(await readFile(admissionFilePath, 'utf8')));
      const claimed = await admission.claimEnvironment({
        v: 1, attemptId: request.attemptId, provisionalSessionId: sessionId, canonicalSessionId: sessionId,
        foregroundPid: request.foregroundPid, pluginId: descriptor.pluginId, agentId: descriptor.agentId,
        occurrenceId: descriptor.occurrenceId, sourceCustody: descriptor.sourceCustody, capability,
        foregroundSatisfiedProfileSecretRequirementNames: [],
      });
      if (!claimed.ok || !authority) throw new Error('Foreground claim unavailable');
      const expectedAuthority = authority;
      const send = (operation: Parameters<typeof dispatchCurrentRunnerDaemonPluginService>[0]['operation']) =>
        dispatchCurrentRunnerDaemonPluginService({ authority: expectedAuthority, operation });
      await expect(send({ kind: 'plugin_services.prepare_v1', requestId: 'control', invocationId: 'control' }))
        .resolves.toHaveProperty('availability');
      await send({ kind: 'plugin_services.close_v1', requestId: 'close-control', invocationId: 'control' });

      const authorize = async (requestId: string, selection: typeof provider) => {
        await expect(authorizeCurrentAgentRuntimeDaemonModelTransition({ authority: expectedAuthority, requestId, selection }))
          .resolves.toMatchObject({ selection, sessionBindingMetadata: {
            connectionId: selection.providerConnectionId, model: { id: selection.modelId },
          } });
      };
      const open = async (invocationId: string, selection: typeof provider) => {
        await expect(send({ kind: 'plugin_services.prepare_v1', requestId: invocationId, invocationId, providerTransition: selection }))
          .resolves.toMatchObject({ providerTransition: { handoff: { sessionBindingMetadata: { connectionId: selection.providerConnectionId } },
            environmentOverlay: expect.arrayContaining([{ name: 'PROVIDER_KEY', value: 'selected-terminal-key', source: 'provider' }]) } });
        await authorize(`running-${invocationId}`, selection);
      };
      const close = (invocationId: string) => send({ kind: 'plugin_services.close_v1', requestId: `close-${invocationId}`, invocationId });
      const switchProviders = async (prefix: string) => {
        await open(`${prefix}-first`, provider);
        const secondModel = { ...provider, modelId: 'model-b' };
        await authorize(`${prefix}-another-model`, secondModel);
        await open(`${prefix}-second`, secondModel);
        await close(`${prefix}-first`);
        await open(`${prefix}-other`, { ...provider, providerConnectionId: fixture.additionalConnectionId });
        await close(`${prefix}-second`);
        await close(`${prefix}-other`);
        await open(`${prefix}-back`, provider);
        await close(`${prefix}-back`);
      };
      if (initialModel === 'provider') await authorize('original-launch', provider);
      await switchProviders('before');
      expect(await report()).toBe(tracked);
      const marker = await readSessionMarker(tracked.trackingKey);
      if (!marker) throw new Error('Terminal marker unavailable');
      await host.dispose();

      const process = await readProcessIdentityByPid(request.foregroundPid);
      const reattachedSessions: TrackedSessionMap = new Map();
      if (!process?.command) throw new Error('Foreground process witness unavailable');
      await expect(adoptSessionsFromMarkers({
        markers: [marker], trackedSessionsByKey: reattachedSessions, credentials,
        happyProcesses: [{ pid: process.pid, command: process.command, type: 'user-session' }],
        processIdentityByPid: new Map([[process.pid, { ...process, command: process.command }]]),
      })).resolves.toMatchObject({ adopted: 1 });
      expect(reattachedSessions.get(tracked.trackingKey)).toMatchObject({
        startedBy: 'terminal', happySessionId: sessionId, pid: request.foregroundPid,
        runnerAgentInvocationContext: { cwd: request.directory },
      });
      host = await startHost(reattachedSessions);
      if (initialModel === 'provider') await authorize('restored-launch', provider);
      await switchProviders('after');
    } finally {
      await admission.dispose();
      await host.dispose();
    }
  });
});
