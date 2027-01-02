import { AgentSessionStartupInstructionsMarkerV1Schema } from '@happier-dev/protocol/runtime/agentSessionStartupInstructionsV1';
import { processIdentityMatches } from '@happier-dev/cli-common/processInstance';

import { readProcessIdentityByPid } from '../processIdentity';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '../processSupervision/sessionRunnerRespawnDescriptor';
import {
  hashProcessCommand,
  keepSessionLaunchEnvironment,
  writeSessionMarker,
} from '../sessionRegistry';
import type { TrackedSession } from '../types';
import type { DeviceLocalSecretStorage } from '../deviceLocalSecretStorage';

export async function persistAcceptedSpawnMarker(params: Readonly<{
  trackedSession: TrackedSession;
  respawnEnvironmentOwner?: Parameters<typeof keepSessionLaunchEnvironment>[0]['owner'];
  explicitLaunchEnvironment?: Record<string, string>;
  deviceLocalSecretStorage: DeviceLocalSecretStorage;
  readProcessIdentityByPidFn?: typeof readProcessIdentityByPid;
  processPid?: number;
  expectedProcessIdentity?: Readonly<{
    processStartTimeMs: number;
    processCommandHash: string;
  }>;
}>): Promise<void> {
  const { trackedSession } = params;
  const processPid = params.processPid ?? trackedSession.sessionRunnerPid ?? trackedSession.pid;
  if (!Number.isInteger(processPid) || processPid <= 0) {
    throw new Error('Accepted spawn custody requires a valid process PID');
  }
  if (trackedSession.startedBy !== 'daemon' || !trackedSession.spawnOptions) {
    throw new Error(`Cannot persist non-daemon accepted spawn custody for PID ${trackedSession.pid}`);
  }

  const respawn = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(
    trackedSession.spawnOptions,
    { deviceLocalSecretStorage: params.deviceLocalSecretStorage },
  );
  if (!respawn) {
    throw new Error(`Could not persist accepted spawn custody for PID ${trackedSession.pid}`);
  }

  const canonicalSessionId = typeof trackedSession.happySessionId === 'string'
    && trackedSession.happySessionId.trim().length > 0
    ? trackedSession.happySessionId.trim()
    : null;
  const processIdentity = params.readProcessIdentityByPidFn
    ? await params.readProcessIdentityByPidFn(processPid)
    : await readProcessIdentityByPid(processPid, { fields: ['argv'] });
  if (
    processIdentity?.pid !== processPid
    || !Number.isInteger(processIdentity.processStartTimeMs)
    || (processIdentity.processStartTimeMs ?? -1) < 0
  ) {
    throw new Error('Accepted spawn process start witness is unavailable');
  }
  const observedProcessCommand = processIdentity?.command?.trim() ?? '';
  const observedProcessCommandHash =
    observedProcessCommand
      ? hashProcessCommand(observedProcessCommand)
      : null;
  if (
    params.expectedProcessIdentity
    && !processIdentityMatches({
      pid: processPid,
      ...params.expectedProcessIdentity,
    }, {
      pid: processIdentity?.pid ?? -1,
      processStartTimeMs: processIdentity?.processStartTimeMs,
      processCommandHash: observedProcessCommandHash ?? undefined,
    })
  ) {
    throw new Error(
      'Accepted spawn process identity changed before marker persistence',
    );
  }
  // These fields witness the tracked launcher, which can differ from the
  // runner whose accepted marker is being refreshed.
  if (processPid === trackedSession.pid) {
    trackedSession.processStartTimeMs = processIdentity.processStartTimeMs;
    trackedSession.processCommand = observedProcessCommand || undefined;
    trackedSession.processCommandHash = observedProcessCommandHash ?? undefined;
  }
  const startupInstructions =
    trackedSession.spawnOptions.agentSessionStartupInstructionsV1;
  const startupInstructionsMarker = startupInstructions
    ? AgentSessionStartupInstructionsMarkerV1Schema.parse({
        v: startupInstructions.v,
        id: startupInstructions.id,
        revision: startupInstructions.revision,
      })
    : undefined;

  const requesterWorkAttributionV1 = trackedSession.requesterWorkAttributionV1
    ?? trackedSession.spawnOptions.requesterWorkAttributionV1;
  const marker: Parameters<typeof writeSessionMarker>[0] = {
    trackingKey: trackedSession.trackingKey,
    pid: processPid,
    happySessionId: canonicalSessionId ?? `PID-${processPid}`,
    startedBy: 'daemon',
    ...(trackedSession.sessionRunnerStartingMode !== undefined
      ? { sessionRunnerStartingMode: trackedSession.sessionRunnerStartingMode } : {}),
    cwd: trackedSession.spawnOptions.directory,
    ...(trackedSession.activeTurnId ? { activeTurnId: trackedSession.activeTurnId } : {}),
    processStartTimeMs: processIdentity.processStartTimeMs,
    ...(trackedSession.linuxLaunchUnit ? { linuxLaunchUnit: trackedSession.linuxLaunchUnit } : {}),
    ...(observedProcessCommand
      ? {
          processCommand: observedProcessCommand,
          processCommandHash: observedProcessCommandHash!,
        }
      : {}),
    respawn,
    ...(trackedSession.controllerWorkspaceRelaySocketPath
      ? { controllerWorkspaceRelaySocketPath: trackedSession.controllerWorkspaceRelaySocketPath } : {}),
    ...(trackedSession.materializedStateObservationBinding
      ? { materializedStateObservationBinding: trackedSession.materializedStateObservationBinding }
      : {}),
    ...(trackedSession.commandSecretCustody ? { commandSecretCustody: trackedSession.commandSecretCustody } : {}),
    ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
    ...(trackedSession.connectedAccountDelivery?.requesterAccountId === null
      ? { brokerConnectedAccountDeliveryWithheld: true } : {}),
    ...(trackedSession.scopedSessionRequester ? { scopedSessionRequester: trackedSession.scopedSessionRequester } : {}),
    ...(trackedSession.agentRuntimeDaemonServiceAuthorityFilePath
      ? {
          agentRuntimeDaemonServiceAuthorityFilePath:
            trackedSession.agentRuntimeDaemonServiceAuthorityFilePath,
        }
      : {}),
    ...(trackedSession.runnerManagedDependencyRetentionV1
      ? {
          runnerManagedDependencyRetentionV1:
            trackedSession.runnerManagedDependencyRetentionV1,
        }
      : {}),
    ...(trackedSession.runnerAgentSourceCustodyV1
      ? {
          runnerAgentSourceCustodyV1:
            trackedSession.runnerAgentSourceCustodyV1,
        }
      : {}),
    ...(startupInstructionsMarker
      ? {
          agentSessionStartupInstructionsMarkerV1:
            startupInstructionsMarker,
        }
      : {}),
  };
  await writeSessionMarker(marker);
  if (canonicalSessionId && !trackedSession.scopedSessionRequester && params.respawnEnvironmentOwner && params.explicitLaunchEnvironment) {
    await keepSessionLaunchEnvironment({
      sessionId: canonicalSessionId, owner: params.respawnEnvironmentOwner,
      environmentVariables: params.explicitLaunchEnvironment, deviceLocalSecretStorage: params.deviceLocalSecretStorage,
    });
  }
  if (marker.requesterWorkAttributionV1) {
    trackedSession.requesterWorkAttributionV1 = marker.requesterWorkAttributionV1;
  }
  if (startupInstructionsMarker) {
    trackedSession.agentSessionStartupInstructionsMarkerV1 =
      startupInstructionsMarker;
  }
}
