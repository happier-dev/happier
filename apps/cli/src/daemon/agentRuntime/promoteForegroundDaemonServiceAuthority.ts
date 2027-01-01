import type {
  RunnerAgentInvocationContext,
  TrackedSession,
} from '@/daemon/types';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { buildSessionRunnerRespawnDescriptorV1FromSpawnOptions } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import {
  clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned,
  updateSessionMarkerAgentRuntimeDaemonServiceAuthorityPath,
  updateSessionMarkerRunnerAgentCustody,
} from '@/daemon/sessionRegistry';
import {
  type AgentSessionRunnerBindingV1,
} from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import {
  readCurrentPluginHardRevocationRevision,
  readCurrentPluginImmutableGenerationIntegrityCurrentness,
} from '@/plugins/store/registry/generationStore';
import {
  attachExactRunnerRetainedPluginGenerations,
} from '@/plugins/store/registry/generationCustodyRetirement';
import {
  mergeRunnerManagedDependencyRetentionV1,
  type RunnerManagedDependencyRetentionV1,
} from '@/plugins/runtime/runner/runnerManagedDependencyRetention';
import { verifyPrivateBearer } from '@/daemon/privateBearerFile';
import { isDeepStrictEqual } from 'node:util';
import type { RequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionCredentials';
import { processIdentityMatches } from '@happier-dev/cli-common/processInstance';
import {
  readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker,
  removeAgentRuntimeDaemonServiceAuthorityIfOwned,
  type AgentRuntimeDaemonServiceAuthorityDocumentV2,
  type AgentRuntimeDaemonServiceAuthorityRunnerIdentity,
} from './sessionBridgeAuthorization';
import {
  clearTrackedRunnerAgentDaemonServiceAdmission,
} from './clearTrackedRunnerAgentDaemonServiceAdmission';
import { resolveTrackedSessionRunnerIdentity } from '../sessions/sessionReportCorrelation';
import type { ConnectedServiceMaterializedStateObservationBinding } from '../connectedServices/materialization/materializer';
import { trackedSessionForSingleSessionProcess, type ReadonlyTrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';

function clearPromotedAuthorityIfExact(input: Readonly<{
  tracked: TrackedSession;
  authorityFilePath: string;
  capabilityDigest: string;
}>): void {
  if (
    input.tracked.agentRuntimeDaemonServiceAuthorityFilePath
      !== input.authorityFilePath
    || input.tracked.agentRuntimeDaemonServiceCapabilityHash
      !== input.capabilityDigest
  ) {
    return;
  }
  delete input.tracked.agentRuntimeDaemonServiceAuthorityFilePath;
  delete input.tracked.agentRuntimeDaemonServiceCapabilityHash;
  delete input.tracked.agentRuntimeDaemonServiceNativeRealtimeAdmission;
  delete input.tracked.materializedStateObservationBinding;
  clearTrackedRunnerAgentDaemonServiceAdmission(input.tracked);
}

function resolveRetainedAgentCurrentnessProof(
  retainedAgent: AgentSessionRunnerBindingV1,
): Readonly<{
  requiredAgentSessionRunnerFactoryLocalAgentId?: string;
  retainedManifestAuthority?: 'external' | 'bundled_first_party';
}> {
  return 'kind' in retainedAgent
    && retainedAgent.kind === 'host_declarative_acp_v1'
    ? Object.freeze({})
    : Object.freeze({
        requiredAgentSessionRunnerFactoryLocalAgentId:
          retainedAgent.localAgentId,
      });
}

export async function promoteForegroundDaemonServiceAuthority(input: Readonly<{
  spawnOptions?: SpawnSessionOptions;
  readPendingForegroundLaunch?: TrackedSession['readPendingForegroundLaunch'];
  requesterSessionRuntimeContext?: RequesterSessionRuntimeContext;
  materializedStateObservationBinding?: ConnectedServiceMaterializedStateObservationBinding;
  happyHomeDir: string;
  publicReleaseRing: Parameters<
    typeof readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker
  >[0]['publicReleaseRing'];
  trackedSessions: ReadonlyTrackedSessionMap;
  canonicalSessionId: string;
  foregroundPid: number;
  authorityFilePath: string;
  runnerManagedDependencyRetentionV1?:
    RunnerManagedDependencyRetentionV1;
  capabilityDigest: string;
  invocationContext: RunnerAgentInvocationContext;
  persistAuthorityPath?: typeof updateSessionMarkerAgentRuntimeDaemonServiceAuthorityPath;
  persistRunnerAgentCustody?: typeof updateSessionMarkerRunnerAgentCustody;
  attachRunnerRetainedPluginGenerations?:
    typeof attachExactRunnerRetainedPluginGenerations;
  clearPersistedPromotion?:
    typeof clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned;
  readPluginImmutableGenerationIntegrityCurrentness?: (
    pluginId: string,
    immutableGenerationId: string,
    requiredAgentSessionRunnerFactoryLocalAgentId?: string,
    retainedManifestAuthority?: 'external' | 'bundled_first_party',
  ) => Promise<boolean>;
} & (
  | { retainedAgent: AgentSessionRunnerBindingV1; runner: AgentRuntimeDaemonServiceAuthorityRunnerIdentity; joinedHttpPort?: never }
  | {
      joinedHttpPort: number;
      retainedAgent?: never;
      runner?: never;
      connectedServiceRuntimeRegistry: import('../connectedServices/runtimeRegistry/registry').ConnectedServiceRuntimeRegistry;
      connectedServiceRuntimeTarget?: import('./foregroundAdmissionContract').ForegroundAgentRuntimeJoinRequestV1['connectedServiceRuntimeTarget'];
    }
)>): Promise<boolean> {
  const tracked =
    trackedSessionForSingleSessionProcess(input.trackedSessions, input.foregroundPid)
    ?? [...input.trackedSessions.values()].find((candidate) =>
      candidate.happySessionId === input.canonicalSessionId
      && (
        candidate.pid === input.foregroundPid
        || candidate.sessionRunnerPid === input.foregroundPid
      )
    );
  const requester = input.requesterSessionRuntimeContext;
  const isRequesterCurrent = async () => {
    try {
      return !requester || Boolean(requester.readAccountSettingsSnapshot())
        && requester.bootstrap.getBoundSessionId() === input.canonicalSessionId
        && (!tracked?.requesterSessionRuntimeContext || tracked.requesterSessionRuntimeContext === requester)
        && (!tracked?.requesterWorkAttributionV1 || isDeepStrictEqual(tracked.requesterWorkAttributionV1, requester.bootstrap.attribution))
        && await requester.isCurrent();
    } catch { return false; }
  };
  if (!await isRequesterCurrent()) return false;
  const runnerIdentity = tracked ? resolveTrackedSessionRunnerIdentity(tracked) : null;
  if (
    !tracked
    || tracked.startedBy === 'daemon'
    || tracked.happySessionId !== input.canonicalSessionId
    || !runnerIdentity
    || runnerIdentity.pid !== input.foregroundPid
    || runnerIdentity.processStartTimeMs === undefined
    || runnerIdentity.processCommandHash === undefined
    || (input.joinedHttpPort !== undefined && (tracked.requesterSessionRuntimeContext || tracked.requesterWorkAttributionV1))
  ) {
    return false;
  }

  // A local claim supplies a reference to the private document, never a new Agent selection.
  const joined = input.joinedHttpPort === undefined ? null
    : await readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker({
        happyHomeDir: input.happyHomeDir,
        publicReleaseRing: input.publicReleaseRing,
        path: input.authorityFilePath,
        sessionId: input.canonicalSessionId,
        runner: {
          pid: runnerIdentity.pid,
          processStartTimeMs: runnerIdentity.processStartTimeMs,
          processCommandHash: runnerIdentity.processCommandHash,
        },
      });
  if (input.joinedHttpPort !== undefined && joined?.httpPort !== input.joinedHttpPort) return false;
  const runner = input.runner ?? joined?.runner;
  const retainedAgent = input.retainedAgent ?? joined?.retainedAgent;
  if (!runner || !retainedAgent || !processIdentityMatches(runnerIdentity, runner)) return false;

  const paths = resolvePluginStorePaths({
    happyHomeDir: input.happyHomeDir,
  });
  const readPluginImmutableGenerationIntegrityCurrentness =
    input.readPluginImmutableGenerationIntegrityCurrentness
    ?? (async (
      pluginId: string,
      immutableGenerationId: string,
      requiredAgentSessionRunnerFactoryLocalAgentId?: string,
      retainedManifestAuthority?: 'external' | 'bundled_first_party',
    ) =>
      await readCurrentPluginImmutableGenerationIntegrityCurrentness({
        paths,
        pluginId,
        immutableGenerationId,
        ...(requiredAgentSessionRunnerFactoryLocalAgentId
          ? { requiredAgentSessionRunnerFactoryLocalAgentId }
          : {}),
        ...(retainedManifestAuthority
          ? { retainedManifestAuthority }
          : {}),
      }));
  const generationCurrentnessProof =
    resolveRetainedAgentCurrentnessProof(retainedAgent);
  const runnerManagedDependencyRetentionV1 =
    mergeRunnerManagedDependencyRetentionV1(
      input.runnerManagedDependencyRetentionV1,
    );
  const readExactCurrentAuthority = async (
    expectedDocument?: AgentRuntimeDaemonServiceAuthorityDocumentV2,
  ): Promise<AgentRuntimeDaemonServiceAuthorityDocumentV2 | null> => {
    const document =
      await readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker({
        happyHomeDir: input.happyHomeDir,
        publicReleaseRing: input.publicReleaseRing,
        path: input.authorityFilePath,
        sessionId: input.canonicalSessionId,
        runner,
      });
    if (
      !document
      || !isDeepStrictEqual(
        document.retainedAgent,
        retainedAgent,
      )
      || !verifyPrivateBearer({
        provided: document.capability,
        expectedHash: input.capabilityDigest,
      })
      || (
        expectedDocument
        && JSON.stringify(document) !== JSON.stringify(expectedDocument)
      )
      || (
        retainedAgent.sourceCustody.kind === 'managed'
        && !await readPluginImmutableGenerationIntegrityCurrentness(
          retainedAgent.pluginId,
          retainedAgent.sourceCustody.immutableGenerationId,
          generationCurrentnessProof
            .requiredAgentSessionRunnerFactoryLocalAgentId,
          generationCurrentnessProof.retainedManifestAuthority,
        )
      )
      || await readCurrentPluginHardRevocationRevision({
        paths,
        pluginId: retainedAgent.pluginId,
      }) !== document.pluginHardRevocationRevision
    ) {
      return null;
    }
    return document;
  };
  const removeStaleAuthority = async (): Promise<void> => {
    await removeAgentRuntimeDaemonServiceAuthorityIfOwned({
      happyHomeDir: input.happyHomeDir,
      publicReleaseRing: input.publicReleaseRing,
      path: input.authorityFilePath,
      capabilityDigest: input.capabilityDigest,
    }).catch(() => false);
  };
  const clearPersistedPromotion = async (includeCustody: boolean): Promise<void> => {
    await (
      input.clearPersistedPromotion
      ?? clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned
    )({
      pid: input.foregroundPid,
      trackingKey: tracked.trackingKey,
      sessionId: input.canonicalSessionId,
      processCommandHash: runner.processCommandHash,
      processStartTimeMs: runner.processStartTimeMs,
      authorityFilePath: input.authorityFilePath,
      ...(includeCustody
        ? {
            sourceCustody: retainedAgent.sourceCustody,
            retention: runnerManagedDependencyRetentionV1,
          }
        : {}),
    }).catch(() => false);
  };
  const expectedAuthority = await readExactCurrentAuthority(joined ?? undefined);
  if (!expectedAuthority) {
    await removeStaleAuthority();
    return false;
  }

  if (
    tracked.sessionMarkerPersistence
    && !await tracked.sessionMarkerPersistence
  ) {
    await removeStaleAuthority();
    return false;
  }

  // Marker persistence can wait behind foreground-session startup. A hard
  // revocation that wins during that wait must prevent every later durable
  // marker/custody write, rather than being discovered only after one exists.
  if (!await readExactCurrentAuthority(expectedAuthority)) {
    await removeStaleAuthority();
    return false;
  }

  const persisted = await (
    input.persistAuthorityPath
    ?? updateSessionMarkerAgentRuntimeDaemonServiceAuthorityPath
  )({
    pid: input.foregroundPid,
    trackingKey: tracked.trackingKey,
    sessionId: input.canonicalSessionId,
    processCommandHash: runner.processCommandHash,
    processStartTimeMs: runner.processStartTimeMs,
    authorityFilePath: input.authorityFilePath,
  });
  if (!persisted) {
    await removeStaleAuthority();
    return false;
  }

  // Currentness can change while the authority-path write holds the marker
  // lock. Remove that candidate-owned path before it can acquire generation
  // custody or make a stale marker survive the failed promotion.
  if (!await readExactCurrentAuthority(expectedAuthority)) {
    await clearPersistedPromotion(false);
    await removeStaleAuthority();
    return false;
  }
  const custodyPersisted = await (
    input.attachRunnerRetainedPluginGenerations
    ?? attachExactRunnerRetainedPluginGenerations
  )({
    paths,
      immutableGenerationIds: [
      ...(retainedAgent.sourceCustody.kind === 'managed'
        ? [retainedAgent.sourceCustody.immutableGenerationId]
        : []),
      ...runnerManagedDependencyRetentionV1.sourceCustodies.flatMap(
        (custody) => custody.kind === 'managed'
          ? [custody.immutableGenerationId]
          : [],
      ),
      ...(runnerManagedDependencyRetentionV1
        .adoptedManagedProviderAuthority?.sourceCustody.kind === 'managed'
        ? [runnerManagedDependencyRetentionV1
          .adoptedManagedProviderAuthority.sourceCustody.immutableGenerationId]
        : []),
    ],
    attach: async () => await (
      input.persistRunnerAgentCustody ?? updateSessionMarkerRunnerAgentCustody
    )({
      pid: input.foregroundPid,
      trackingKey: tracked.trackingKey,
      sessionId: input.canonicalSessionId,
      processCommandHash: runner.processCommandHash,
      processStartTimeMs: runner.processStartTimeMs,
      sourceCustody: retainedAgent.sourceCustody,
      retention: runnerManagedDependencyRetentionV1,
      respawn: input.spawnOptions
        ? buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(input.spawnOptions) ?? undefined
        : undefined,
      ...(input.materializedStateObservationBinding
        ? { materializedStateObservationBinding: input.materializedStateObservationBinding } : {}),
      ...(input.invocationContext.commandSecretCustody
        ? { commandSecretCustody: input.invocationContext.commandSecretCustody } : {}),
      ...(requester ? { requesterWorkAttributionV1: requester.bootstrap.attribution } : {}),
    }),
  });
  if (!custodyPersisted) {
    await clearPersistedPromotion(false);
    await removeStaleAuthority();
    return false;
  }

  if (!await readExactCurrentAuthority(expectedAuthority)) {
    await clearPersistedPromotion(true);
    await removeStaleAuthority();
    return false;
  }

  if (tracked.pid === runner.pid) {
    tracked.processStartTimeMs = runner.processStartTimeMs;
    tracked.processCommandHash = runner.processCommandHash;
  }
  tracked.agentRuntimeDaemonServiceAuthorityFilePath =
    input.authorityFilePath;
  tracked.agentRuntimeDaemonServiceCapabilityHash =
    input.capabilityDigest;
  tracked.runnerAgentSourceCustodyV1 = retainedAgent.sourceCustody;
  if (input.materializedStateObservationBinding) {
    tracked.materializedStateObservationBinding = input.materializedStateObservationBinding;
  } else {
    delete tracked.materializedStateObservationBinding;
  }
  tracked.runnerManagedDependencyRetentionV1 =
    runnerManagedDependencyRetentionV1;
  tracked.runnerAgentInvocationContext = Object.freeze({
    cwd: input.invocationContext.cwd,
    ...(input.invocationContext.profileId ? { profileId: input.invocationContext.profileId } : {}),
    ...(input.invocationContext.secretReferenceOverlay ? { secretReferenceOverlay: input.invocationContext.secretReferenceOverlay } : {}),
    environment: Object.freeze({}),
    ...(input.invocationContext.agentCliLaunch
      ? { agentCliLaunch: input.invocationContext.agentCliLaunch }
      : {}),
    ...(input.invocationContext.configuredAcpLaunch
      ? { configuredAcpLaunch: input.invocationContext.configuredAcpLaunch }
      : {}),
    providerBindingActive: false,
  });
  delete tracked.agentRuntimeRunnerRestartDisposition;
  if (!await readExactCurrentAuthority(expectedAuthority)) {
    clearPromotedAuthorityIfExact({
      tracked,
      authorityFilePath: input.authorityFilePath,
      capabilityDigest: input.capabilityDigest,
    });
    await clearPersistedPromotion(true);
    await removeStaleAuthority();
    return false;
  }
  if (!await isRequesterCurrent()) {
    clearPromotedAuthorityIfExact({ tracked, authorityFilePath: input.authorityFilePath, capabilityDigest: input.capabilityDigest });
    await clearPersistedPromotion(true);
    await removeStaleAuthority();
    return false;
  }
  if (input.spawnOptions) {
    tracked.spawnOptions = input.spawnOptions;
    tracked.agentAccountSettings = input.spawnOptions.agentAccountSettings;
  }
  tracked.readPendingForegroundLaunch = input.readPendingForegroundLaunch;
  tracked.commandSecretCustody = input.invocationContext.commandSecretCustody;
  if (requester) {
    tracked.requesterSessionRuntimeContext = requester;
    tracked.requesterWorkAttributionV1 = requester.bootstrap.attribution;
  }
  if (input.joinedHttpPort !== undefined && input.connectedServiceRuntimeTarget) {
    input.connectedServiceRuntimeRegistry.registerTarget({
      ...input.connectedServiceRuntimeTarget,
      agentId: retainedAgent.agentId,
      pid: input.foregroundPid,
      sessionId: input.canonicalSessionId,
    });
  }
  return true;
}
