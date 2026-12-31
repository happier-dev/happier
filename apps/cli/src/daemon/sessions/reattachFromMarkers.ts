import { processGenerationMatches } from '@happier-dev/cli-common/processInstance';
import { logger } from '@/ui/logger';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isAnotherAccountsSession } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { createConfiguredBrowserProfileStore } from '../browser/profiles/configuredStore';
import { daemonProcessMatchesCurrentScope } from '../ownership/daemonProcessScopeIdentity';
import type { StoredCredentials } from '@/persistence';
import { parseOptionalBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { hasActiveTerminalControlServiceabilityDescriptor } from '@/daemon/startup/terminalControlServiceabilityProjection';
import {
  resolveCatalogAgentId,
  resolveCatalogAgentIdForCliSubcommand,
} from '@/agent/catalog/resolution';
import {
  buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
  readAppliedConnectedServiceSelections,
  resolveSessionRunnerRespawnAccountContent,
  restoreSpawnSessionOptionsFromRespawnDescriptor,
  type SessionRunnerRespawnDescriptorV1,
  SessionRunnerRespawnDescriptorV1Schema,
} from '../processSupervision/sessionRunnerRespawnDescriptor';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServices/connectedServiceChildEnvironment';

import type { TrackedSession } from '../types';
import { findAllHappyProcesses, findHappyProcessesByPid, type HappyProcessInfo } from '../doctor';
import {
  adoptLiveDaemonSessionsFromProcesses,
  adoptSessionsFromMarkers,
  hasAuthorityRestorationMarker,
  isOwnedLiveDaemonSessionProcessCommand,
  restoreMarkerSpawnOptions,
} from '../reattach';
import { buildTrackedSessionFromMarker } from './trackedSessionFromMarker';
import { probeAdoptableSessionHolder, stopDetachedLocalSessionHolder } from '@/subprocess/supervision/sessionHolder';
import {
  clearSessionMarkerConnectedServiceRestartIntent,
  hashProcessCommand,
  listSessionMarkers,
  removeSessionMarker,
  writeSessionMarker,
  type DaemonSessionMarker,
} from '../sessionRegistry';
import { resolveSessionRuntimeSnapshot } from './runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { resolveReattachedRunnerAgentInvocationContext } from './trackedSessionFromMarker';
import { extractResumeIdFromCommand } from './extractResumeIdFromCommand';
import { readTerminalHostAttachmentState } from '@/terminal/attachment/terminalAttachmentInfo';
import { resolveTerminalHostRealizedMode } from '@/terminal/runtime/terminalMetadata';
import type { DisconnectedTerminalHostCandidate } from './disconnectedTerminalHostSupervision';
import {
  PersistedProviderResumeBindingError,
  readPersistedProviderResumeState,
} from '@/providers/lifecycle/readPersistedResumeSelection';
import { inspectProcessGeneration, readProcessIdentitiesByPid } from '../processIdentity';
import type { LocalServiceProcessFact } from '../local/services/inventory/provenance';
import type { DeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { mintSessionTrackingKey, trackSession, trackedSessionsForProcess, type SessionTrackingKey, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';

function extractExistingSessionIdFromCommand(command: string): string | null {
  const match = /(?:^|\s)--existing-session(?:=|\s+)(\S+)/.exec(command);
  const sessionId = typeof match?.[1] === 'string' ? match[1].trim() : '';
  return sessionId || null;
}

function indicatesDaemonStartedSessionCommand(command: string): boolean {
  const normalized = command.replace(/\s+/g, ' ').trim();
  return /(?:^|[\s"])--started-by"?(?:=|\s+)\s*"?daemon"?(?=$|[\s"])/i.test(normalized);
}


function extractBackendTargetFromCommand(command: string): SpawnSessionOptions['backendTarget'] | undefined {
  const happyStartingModeIndex = command.indexOf(' --happy-starting-mode');
  if (happyStartingModeIndex <= 0) return undefined;
  const beforeHappyStartingMode = command.slice(0, happyStartingModeIndex).trim();
  const subcommand = beforeHappyStartingMode.split(/\s+/).pop()?.trim() ?? '';
  if (!subcommand) return undefined;
  // The `happy <subcommand>` word is either an Agent's CLI subcommand or the
  // installed Agent id itself; the catalog owns both readings.
  const agentId = resolveCatalogAgentIdForCliSubcommand(subcommand)
    ?? resolveCatalogAgentId(subcommand);
  return agentId ? { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } : undefined;
}

function buildRecoveredSpawnOptions(
  processInfo: Readonly<{ command: string; cwd?: string; environmentVariables?: Record<string, string> }>,
): SpawnSessionOptions | undefined {
  const directory = readWorkspacePathSpellingV1(processInfo.cwd);
  const backendTarget = extractBackendTargetFromCommand(processInfo.command);
  if (!directory || !backendTarget) {
    return undefined;
  }

  const resume = extractResumeIdFromCommand(processInfo.command);
  return {
    directory,
    backendTarget,
    ...(resume ? { resume } : {}),
    ...(processInfo.environmentVariables ? { environmentVariables: processInfo.environmentVariables } : {}),
  };
}

function mergeRecoveredSpawnOptions(params: Readonly<{
  liveSpawnOptions?: SpawnSessionOptions;
  respawnSpawnOptions?: SpawnSessionOptions;
  appliedSelections?: string;
}>): SpawnSessionOptions | undefined {
  const { liveSpawnOptions, respawnSpawnOptions, appliedSelections } = params;
  const directory = liveSpawnOptions?.directory ?? respawnSpawnOptions?.directory;
  if (!directory) {
    return undefined;
  }

  const environmentVariables =
    liveSpawnOptions?.environmentVariables || respawnSpawnOptions?.environmentVariables
      ? {
          ...(respawnSpawnOptions?.environmentVariables ?? {}),
          ...(liveSpawnOptions?.environmentVariables ?? {}),
          ...(appliedSelections === undefined
            ? {}
            : { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: appliedSelections }),
        }
      : undefined;

  return {
    directory,
    ...(respawnSpawnOptions ?? {}),
    ...(liveSpawnOptions ?? {}),
    ...(environmentVariables ? { environmentVariables } : {}),
  };
}

function readRuntimeSnapshotMetadata(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function applyRecoveredRuntimeSnapshot(params: Readonly<{
  spawnOptions?: SpawnSessionOptions;
  metadata?: unknown;
  vendorResumeId?: string | null;
  persistedVendorResumeId?: string | null;
}>): SpawnSessionOptions | undefined {
  if (!params.spawnOptions) return undefined;
  return resolveSessionRuntimeSnapshot({
    resolutionMode: 'retained_live_process',
    incomingOptions: params.spawnOptions,
    persistedMetadata: readRuntimeSnapshotMetadata(params.metadata),
    trackedVendorResumeId: params.vendorResumeId ?? null,
    persistedVendorResumeId: params.persistedVendorResumeId ?? null,
  }).spawnOptions;
}

function parseRecoveredRespawnDescriptor(respawn: unknown): SessionRunnerRespawnDescriptorV1 | null {
  const parsedRespawn = SessionRunnerRespawnDescriptorV1Schema.safeParse(respawn);
  return parsedRespawn.success ? parsedRespawn.data : null;
}

async function buildRecoveredRespawnDescriptor(params: Readonly<{
  spawnOptions?: SpawnSessionOptions;
  parsedRespawnDescriptor: SessionRunnerRespawnDescriptorV1 | null;
  credentials?: StoredCredentials | null;
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
  vendorResumeId?: string | null;
}>): Promise<SessionRunnerRespawnDescriptorV1 | null> {
  const {
    spawnOptions,
    parsedRespawnDescriptor,
    credentials,
    deviceLocalSecretStorage,
    vendorResumeId,
  } = params;
  const accountContent = spawnOptions && !parsedRespawnDescriptor?.sealedEnvironmentVariables
    ? await resolveSessionRunnerRespawnAccountContent(spawnOptions, credentials, deviceLocalSecretStorage)
    : undefined;
  const rebuiltRespawn = spawnOptions
    ? buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions, {
        ...(accountContent ? { accountContent } : {}),
        ...(deviceLocalSecretStorage ? { deviceLocalSecretStorage } : {}),
        ...(vendorResumeId ? { vendorResumeId } : {}),
      })
    : null;
  if (!parsedRespawnDescriptor) {
    return rebuiltRespawn;
  }
  if (!rebuiltRespawn) {
    return parsedRespawnDescriptor;
  }
  if (parsedRespawnDescriptor.version === 2 && rebuiltRespawn.version !== 2) {
    return parsedRespawnDescriptor;
  }

  const appliedSelections = readAppliedConnectedServiceSelections(parsedRespawnDescriptor);
  const mergedRespawn = SessionRunnerRespawnDescriptorV1Schema.safeParse({
    ...parsedRespawnDescriptor,
    ...rebuiltRespawn,
    ...(appliedSelections === undefined ? {} : {
      environmentVariables: { ...rebuiltRespawn.environmentVariables,
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: appliedSelections },
    }),
    ...(parsedRespawnDescriptor.sealedEnvironmentVariables
      ? {
          sealedEnvironmentVariables:
            parsedRespawnDescriptor.sealedEnvironmentVariables,
        }
      : {}),
  });
  return mergedRespawn.success
    ? mergedRespawn.data
    : parsedRespawnDescriptor.version === 2
      ? parsedRespawnDescriptor
      : rebuiltRespawn;
}

async function restoreSpawnOptionsFromRespawnDescriptor(params: Readonly<{
  parsedRespawnDescriptor: SessionRunnerRespawnDescriptorV1 | null;
  credentials?: StoredCredentials | null;
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
}>): Promise<SpawnSessionOptions | undefined> {
  const { parsedRespawnDescriptor, credentials, deviceLocalSecretStorage } = params;
  if (!parsedRespawnDescriptor) {
    return undefined;
  }
  try {
    return await restoreSpawnSessionOptionsFromRespawnDescriptor(parsedRespawnDescriptor, {
      credentials,
      ...(deviceLocalSecretStorage ? { deviceLocalSecretStorage } : {}),
    });
  } catch {
    return undefined;
  }
}

function normalizeSessionId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function readConnectedServiceRestartIntent(marker: DaemonSessionMarker): Readonly<{
  requestedAtMs: number;
}> | null {
  const intent = marker.connectedServiceRestartIntent;
  if (!intent || intent.v !== 1) return null;
  return {
    requestedAtMs: Math.max(0, Math.trunc(intent.requestedAtMs)),
  };
}

function shouldRecoverMarkerlessDaemonSpawnedSessions(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseOptionalBooleanEnv(env.HAPPIER_DAEMON_MARKERLESS_REATTACH_ENABLED) !== false;
}

async function includePidSpecificHappyProcessesForAliveMarkers(params: Readonly<{
  happyProcesses: ReadonlyArray<HappyProcessInfo>;
  aliveMarkers: ReadonlyArray<DaemonSessionMarker>;
}>): Promise<HappyProcessInfo[]> {
  const discoveredPids = new Set(params.happyProcesses.map(processInfo => processInfo.pid));
  const missingPids = [...new Set(params.aliveMarkers.map(marker => marker.pid))]
    .filter(pid => !discoveredPids.has(pid));
  if (missingPids.length === 0) return [...params.happyProcesses];
  const found = await findHappyProcessesByPid(missingPids).catch(() => []);
  return [...params.happyProcesses, ...found];
}

async function recoverMarkerlessDaemonSpawnedSessions(params: Readonly<{
  happyProcesses: ReadonlyArray<HappyProcessInfo>;
  incompleteMarkerByPid: ReadonlyMap<number, Readonly<{
    trackingKey: SessionTrackingKey;
    happySessionId: string;
    startedBy?: string;
    cwd?: string;
    processCommandHash?: string;
    processStartTimeMs?: number;
    processCommand?: string;
    metadata?: unknown;
    respawn?: unknown;
    connectedServiceRestartIntent?: DaemonSessionMarker['connectedServiceRestartIntent'];
    activeTurnId?: string;
    agentSessionStartupInstructionsMarkerV1?:
      DaemonSessionMarker['agentSessionStartupInstructionsMarkerV1'];
    agentRuntimeDaemonServiceAuthorityFilePath?:
      DaemonSessionMarker['agentRuntimeDaemonServiceAuthorityFilePath'];
    agentRuntimeDaemonServiceActiveAdmission?:
      DaemonSessionMarker['agentRuntimeDaemonServiceActiveAdmission'];
    runnerAgentSourceCustodyV1?:
      DaemonSessionMarker['runnerAgentSourceCustodyV1'];
    runnerManagedDependencyRetentionV1?:
      DaemonSessionMarker['runnerManagedDependencyRetentionV1'];
  }>>;
  markedPids: ReadonlySet<number>;
  claimedSessionIds: Set<string>;
  trackedSessionsByKey: TrackedSessionMap;
  credentials?: StoredCredentials | null;
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
  processIdentityByPid?: ReadonlyMap<
    number,
    LocalServiceProcessFact
  >;
}>): Promise<number> {
  const {
    happyProcesses,
    incompleteMarkerByPid,
    markedPids,
    claimedSessionIds,
    trackedSessionsByKey,
    credentials,
    deviceLocalSecretStorage,
    processIdentityByPid,
  } = params;
  let recovered = 0;

  for (const processInfo of happyProcesses) {
    if (markedPids.has(processInfo.pid) || trackedSessionsForProcess(trackedSessionsByKey, processInfo.pid).length > 0) {
      continue;
    }
    const incompleteMarker = incompleteMarkerByPid.get(processInfo.pid);
    if (!daemonProcessMatchesCurrentScope(processInfo, { requireScopeIdentity: !incompleteMarker })) continue;
    const isGenericHappySession = processInfo.type === 'user-session' || processInfo.type === 'dev-session';
    const liveExistingSessionId = extractExistingSessionIdFromCommand(processInfo.command);
    const incompleteMarkerSessionId =
      typeof incompleteMarker?.happySessionId === 'string' ? incompleteMarker.happySessionId.trim() : '';
    const incompleteMarkerStartedBy =
      typeof incompleteMarker?.startedBy === 'string' ? incompleteMarker.startedBy.trim() : '';
    const incompleteMarkerHasRespawnDescriptor = !!(incompleteMarker && typeof incompleteMarker.respawn === 'object' && incompleteMarker.respawn !== null);
    const normalizedProcessCommand = processInfo.command.trim().toLowerCase();
    const liveCommandLooksLikeBareRuntime =
      normalizedProcessCommand === 'node'
      || normalizedProcessCommand === 'bun'
      || normalizedProcessCommand === 'tsx'
      || normalizedProcessCommand === 'node.exe'
      || normalizedProcessCommand === 'bun.exe'
      || normalizedProcessCommand === 'tsx.exe';
    const canRecoverFromIncompleteMarker =
      incompleteMarker &&
      isGenericHappySession &&
      !!liveExistingSessionId &&
      liveExistingSessionId === incompleteMarkerSessionId;
    const canRecoverDaemonSessionFromIncompleteMarker =
      incompleteMarker &&
      (
        processInfo.type === 'daemon-spawned-session' ||
        processInfo.type === 'dev-daemon-spawned' ||
        indicatesDaemonStartedSessionCommand(processInfo.command) ||
        (isGenericHappySession && incompleteMarkerHasRespawnDescriptor && liveCommandLooksLikeBareRuntime)
      ) &&
      incompleteMarkerStartedBy === 'daemon' &&
      !!incompleteMarkerSessionId;
    if (
      processInfo.type !== 'daemon-spawned-session' &&
      processInfo.type !== 'dev-daemon-spawned' &&
      !canRecoverFromIncompleteMarker &&
      !canRecoverDaemonSessionFromIncompleteMarker
    ) {
      continue;
    }
    if (!isOwnedLiveDaemonSessionProcessCommand(processInfo.command)) {
      if (canRecoverDaemonSessionFromIncompleteMarker) {
        // CLI update takeover can reattach daemon-started runners from a previous runtime root
        // when the prior daemon only persisted incomplete markers (no process-command hash).
      } else {
        continue;
      }
    }

    const happySessionId = canRecoverDaemonSessionFromIncompleteMarker
      ? liveExistingSessionId || incompleteMarkerSessionId
      : isGenericHappySession
        ? liveExistingSessionId
        : liveExistingSessionId ?? incompleteMarkerSessionId;
    if (!happySessionId) {
      continue;
    }
    if (claimedSessionIds.has(happySessionId)) continue;

    const processIdentity = processIdentityByPid?.get(
      processInfo.pid,
    );
    const processCommand = processIdentity?.command || undefined;
    const processCommandHash = processCommand ? hashProcessCommand(processCommand) : undefined;
    const observedProcessStartTimeMs =
      processIdentity?.pid === processInfo.pid
        ? processIdentity.processStartTimeMs
        : undefined;
    if (
      incompleteMarker?.processStartTimeMs !== undefined
      && !processGenerationMatches(
        incompleteMarker.processStartTimeMs,
        observedProcessStartTimeMs,
      )
    ) {
      continue;
    }
    const parsedRespawnDescriptor = parseRecoveredRespawnDescriptor(incompleteMarker?.respawn);
    if (incompleteMarker?.respawn && !parsedRespawnDescriptor) {
      continue;
    }
    const persistedMetadata = readRuntimeSnapshotMetadata(incompleteMarker?.metadata);
    let persistedProviderResumeState: ReturnType<typeof readPersistedProviderResumeState>;
    try {
      persistedProviderResumeState = readPersistedProviderResumeState(persistedMetadata);
    } catch (error) {
      if (error instanceof PersistedProviderResumeBindingError) continue;
      throw error;
    }
    if (persistedProviderResumeState.binding && parsedRespawnDescriptor?.version !== 2) {
      continue;
    }
    const liveSpawnOptions = buildRecoveredSpawnOptions({
      ...processInfo,
      cwd: incompleteMarker?.cwd,
    });
    const respawnSpawnOptions = await restoreSpawnOptionsFromRespawnDescriptor({
      parsedRespawnDescriptor,
      credentials,
      deviceLocalSecretStorage,
    });
    if (parsedRespawnDescriptor?.version === 2 && !respawnSpawnOptions) {
      continue;
    }
    const recoveredSpawnOptions = mergeRecoveredSpawnOptions({
      liveSpawnOptions,
      respawnSpawnOptions,
      appliedSelections: readAppliedConnectedServiceSelections(parsedRespawnDescriptor),
    });
    const vendorResumeId = extractResumeIdFromCommand(processInfo.command);
    const spawnOptions = applyRecoveredRuntimeSnapshot({
      spawnOptions: recoveredSpawnOptions,
      metadata: persistedMetadata,
      vendorResumeId,
      persistedVendorResumeId: parsedRespawnDescriptor?.vendorResumeId,
    });
    const validatedRecoveredRespawn = spawnOptions
      ? buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions)
      : null;
    if ((spawnOptions && !validatedRecoveredRespawn)
      || (parsedRespawnDescriptor
        && validatedRecoveredRespawn
        && validatedRecoveredRespawn.version !== parsedRespawnDescriptor.version)
      || (parsedRespawnDescriptor?.version === 2 && validatedRecoveredRespawn?.version !== 2)) {
      continue;
    }
    const resolvedVendorResumeId = readNonBlankOpaqueIdentifier(spawnOptions?.resume)
      ?? vendorResumeId
      ?? parsedRespawnDescriptor?.vendorResumeId
      ?? null;
    const runnerAgentInvocationContext =
      resolveReattachedRunnerAgentInvocationContext({
        startedBy: 'daemon',
        cwd: spawnOptions?.directory ?? incompleteMarker?.cwd,
        metadata: incompleteMarker?.metadata,
        agentRuntimeDaemonServiceAuthorityFilePath:
          incompleteMarker?.agentRuntimeDaemonServiceAuthorityFilePath,
        runnerManagedDependencyRetentionV1:
          incompleteMarker?.runnerManagedDependencyRetentionV1,
      }, spawnOptions);
    const trackingKey = incompleteMarker?.trackingKey ?? mintSessionTrackingKey();
    trackSession(trackedSessionsByKey, {
      trackingKey,
      startedBy: 'daemon',
      happySessionId,
      pid: processInfo.pid,
      processCommandHash,
      ...(observedProcessStartTimeMs !== undefined
        ? { processStartTimeMs: observedProcessStartTimeMs }
        : {}),
      processCommand,
      reattachedFromDiskMarker: true,
      ...(resolvedVendorResumeId ? { vendorResumeId: resolvedVendorResumeId } : {}),
      ...(spawnOptions ? { spawnOptions } : {}),
      ...(runnerAgentInvocationContext
        ? { runnerAgentInvocationContext }
        : {}),
      ...(incompleteMarker
        ?.agentRuntimeDaemonServiceAuthorityFilePath
        ? {
            agentRuntimeDaemonServiceAuthorityFilePath:
              incompleteMarker
                .agentRuntimeDaemonServiceAuthorityFilePath,
          }
        : {}),
      ...(incompleteMarker
        ?.agentRuntimeDaemonServiceActiveAdmission
        ? {
            agentRuntimeDaemonServiceAdmittedTurnId:
              incompleteMarker
                .agentRuntimeDaemonServiceActiveAdmission
                .turnId,
            agentRuntimeDaemonServiceAdmittedInputId:
              incompleteMarker
                .agentRuntimeDaemonServiceActiveAdmission
                .inputId,
            agentRuntimeDaemonServiceAdmittedUserMessageSeq:
              incompleteMarker
                .agentRuntimeDaemonServiceActiveAdmission
                .userMessageSeq,
            agentRuntimeDaemonServiceAdmittedUserMessageSeqs: [
              ...incompleteMarker
                .agentRuntimeDaemonServiceActiveAdmission
                .userMessageSeqs,
            ],
          }
        : {}),
      ...(incompleteMarker?.runnerAgentSourceCustodyV1
        ? {
            runnerAgentSourceCustodyV1:
              incompleteMarker.runnerAgentSourceCustodyV1,
          }
        : {}),
      ...(incompleteMarker?.runnerManagedDependencyRetentionV1
        ? {
            runnerManagedDependencyRetentionV1:
              incompleteMarker.runnerManagedDependencyRetentionV1,
          }
        : {}),
      ...(incompleteMarker?.activeTurnId
        ? { reattachedInterruptedTurnId: incompleteMarker.activeTurnId }
        : {}),
      ...(incompleteMarker?.agentSessionStartupInstructionsMarkerV1
        ? {
            agentSessionStartupInstructionsMarkerV1:
              incompleteMarker.agentSessionStartupInstructionsMarkerV1,
          }
        : {}),
    });

    const respawn = await buildRecoveredRespawnDescriptor({
      spawnOptions,
      parsedRespawnDescriptor,
      credentials,
      deviceLocalSecretStorage,
      vendorResumeId: resolvedVendorResumeId,
    });

    await writeSessionMarker({
      trackingKey,
      pid: processInfo.pid,
      happySessionId,
      startedBy: 'daemon',
      ...(spawnOptions?.directory ? { cwd: spawnOptions.directory } : {}),
      processCommandHash,
      ...(observedProcessStartTimeMs !== undefined
        ? {
            processStartTimeMs:
              observedProcessStartTimeMs,
          }
        : {}),
      processCommand,
      ...(respawn ? { respawn } : {}),
      ...(incompleteMarker?.connectedServiceRestartIntent
        ? { connectedServiceRestartIntent: incompleteMarker.connectedServiceRestartIntent }
        : {}),
      ...(incompleteMarker
        ?.agentRuntimeDaemonServiceAuthorityFilePath
        ? {
            agentRuntimeDaemonServiceAuthorityFilePath:
              incompleteMarker
                .agentRuntimeDaemonServiceAuthorityFilePath,
          }
        : {}),
      ...(incompleteMarker
        ?.agentRuntimeDaemonServiceActiveAdmission
        ? {
            agentRuntimeDaemonServiceActiveAdmission:
              incompleteMarker
                .agentRuntimeDaemonServiceActiveAdmission,
          }
        : {}),
      ...(incompleteMarker?.runnerAgentSourceCustodyV1
        ? {
            runnerAgentSourceCustodyV1:
              incompleteMarker.runnerAgentSourceCustodyV1,
          }
        : {}),
      ...(incompleteMarker?.runnerManagedDependencyRetentionV1
        ? {
            runnerManagedDependencyRetentionV1:
              incompleteMarker.runnerManagedDependencyRetentionV1,
          }
        : {}),
      ...(incompleteMarker?.activeTurnId ? { activeTurnId: incompleteMarker.activeTurnId } : {}),
      ...(incompleteMarker?.agentSessionStartupInstructionsMarkerV1
        ? {
            agentSessionStartupInstructionsMarkerV1:
              incompleteMarker.agentSessionStartupInstructionsMarkerV1,
          }
        : {}),
    });
    recovered++;
    claimedSessionIds.add(happySessionId);
  }

  return recovered;
}

export type OrphanedDeadDaemonSession = Readonly<{
  sessionId: string;
  trackingKey: SessionTrackingKey;
  pid: number;
  activeTurnId?: string;
  processCommandHash?: string;
  processStartTimeMs?: number;
  hostedCommandEnded?: true;
  recoveredLiveSession?: boolean;
  requesterWorkAttributionV1?: DaemonSessionMarker['requesterWorkAttributionV1'];
  commandSecretCustody?: DaemonSessionMarker['commandSecretCustody'];
}>;

function projectOrphanedDeadDaemonSession(marker: DaemonSessionMarker): OrphanedDeadDaemonSession {
  return { sessionId: normalizeSessionId(marker.happySessionId), trackingKey: marker.trackingKey, pid: marker.pid,
    ...(marker.activeTurnId ? { activeTurnId: marker.activeTurnId } : {}),
    ...(marker.processCommandHash ? { processCommandHash: marker.processCommandHash } : {}),
    ...(marker.processStartTimeMs !== undefined ? { processStartTimeMs: marker.processStartTimeMs } : {}),
    ...(marker.hostedCommandEnded ? { hostedCommandEnded: true } : {}),
    ...(marker.commandSecretCustody ? { commandSecretCustody: marker.commandSecretCustody } : {}),
    ...(marker.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: marker.requesterWorkAttributionV1 } : {}) };
}

async function hasMarkerRunnerEnded(
  marker: DaemonSessionMarker,
  observedProcess: LocalServiceProcessFact | null,
): Promise<boolean> {
  return Boolean(marker.hostedCommandEnded)
    || await inspectProcessGeneration(marker, { observedProcess }) === 'verified_stopped';
}

/** Reconnect consumes the same dead plain-runner evidence as cold startup. */
export async function readOrphanedDeadPlainRunnerMarkers(): Promise<readonly OrphanedDeadDaemonSession[]> {
  const markers = (await listSessionMarkers({ requireComplete: true })).filter(marker =>
    (marker.startedBy === 'daemon' || marker.startedBy === 'terminal') && normalizeSessionId(marker.happySessionId));
  const identities = await readProcessIdentitiesByPid(
    [...new Set(markers.filter(marker => !marker.hostedCommandEnded).map(marker => marker.pid))],
  );
  const orphans: OrphanedDeadDaemonSession[] = [];
  for (const marker of markers) {
    if (!await hasMarkerRunnerEnded(marker, identities.get(marker.pid) ?? null)) continue;
    const attachment = await readTerminalHostAttachmentState({ happyHomeDir: marker.happyHomeDir, sessionId: marker.happySessionId });
    if (attachment.status === 'absent') orphans.push(projectOrphanedDeadDaemonSession(marker));
  }
  return orphans;
}

export type ReattachTrackedSessionsFromMarkersResult = Readonly<{
  inventoryReliable: boolean;
  orphanedDeadDaemonSessions: ReadonlyArray<OrphanedDeadDaemonSession>;
  recoveredLiveSessionIds?: ReadonlyArray<string>;
  disconnectedTerminalHostCandidates?: ReadonlyArray<DisconnectedTerminalHostCandidate>;
  /** Dead runners whose primary Agent is still held: the respawn owner adopts each one. */
  heldAgentRespawnCandidates?: ReadonlyArray<TrackedSession>;
  unresolvedTerminalHostSessionIds?: ReadonlyArray<string>;
  connectedServiceRestartIntents: ReadonlyArray<never>;
  directoryMissingSessions?: ReadonlyArray<Readonly<{ sessionId: string; errorCode: 'SESSION_DIRECTORY_MISSING' }>>;
}>;

function buildReattachResult(params: Readonly<{
  inventoryReliable: boolean;
  orphanedDeadDaemonSessions: ReadonlyArray<OrphanedDeadDaemonSession>;
  recoveredLiveSessionIds: ReadonlySet<string>;
  disconnectedTerminalHostCandidates?: ReadonlyArray<DisconnectedTerminalHostCandidate>;
  heldAgentRespawnCandidates?: ReadonlyArray<TrackedSession>;
  unresolvedTerminalHostSessionIds?: ReadonlyArray<string>;
  directoryMissingSessions: ReadonlyArray<Readonly<{ sessionId: string; errorCode: 'SESSION_DIRECTORY_MISSING' }>>;
}>): ReattachTrackedSessionsFromMarkersResult {
  const missingSessionIds = new Set(params.directoryMissingSessions.map((session) => session.sessionId));
  const recoveredLiveSessionIds = new Set([...params.recoveredLiveSessionIds].filter((id) => !missingSessionIds.has(id)));
  const orphanedDeadDaemonSessions = params.orphanedDeadDaemonSessions.map((session) => ({
    ...session,
    ...(recoveredLiveSessionIds.has(session.sessionId)
      ? { recoveredLiveSession: true as const }
      : {}),
  }));

  return {
    inventoryReliable: params.inventoryReliable,
    orphanedDeadDaemonSessions,
    ...(recoveredLiveSessionIds.size > 0
      ? { recoveredLiveSessionIds: Array.from(recoveredLiveSessionIds).sort() }
      : {}),
    ...(params.disconnectedTerminalHostCandidates?.length
      ? { disconnectedTerminalHostCandidates: params.disconnectedTerminalHostCandidates }
      : {}),
    ...(params.heldAgentRespawnCandidates?.length
      ? { heldAgentRespawnCandidates: params.heldAgentRespawnCandidates }
      : {}),
    ...(params.unresolvedTerminalHostSessionIds?.length
      ? { unresolvedTerminalHostSessionIds: Array.from(new Set(params.unresolvedTerminalHostSessionIds)) }
      : {}),
    connectedServiceRestartIntents: [],
    ...(params.directoryMissingSessions.length ? { directoryMissingSessions: params.directoryMissingSessions } : {}),
  };
}

export async function reattachTrackedSessionsFromMarkers(params: Readonly<{
  trackedSessionsByKey: TrackedSessionMap;
  credentials?: StoredCredentials | null;
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
  // Compatibility-only inputs: cold startup intentionally never probes or
  // mutates terminal hosts for dead runner markers.
  terminalHostAdapters?: unknown;
  loadTerminalHostAdapters?: unknown;
  readProcessIdentitiesByPidFn?: typeof readProcessIdentitiesByPid;
  /** Whether a held Agent is alive and adoptable, from its holder (record, socket, PIDs). */
  probeHeldAgent?: typeof probeAdoptableSessionHolder;
}>): Promise<ReattachTrackedSessionsFromMarkersResult> {
  const { trackedSessionsByKey, credentials, deviceLocalSecretStorage } = params;
  const orphanedDeadDaemonSessions: OrphanedDeadDaemonSession[] = [];
  const disconnectedTerminalHostCandidates: DisconnectedTerminalHostCandidate[] = [];
  const heldAgentRespawnCandidates: TrackedSession[] = [];
  const probeHeldAgent = params.probeHeldAgent ?? probeAdoptableSessionHolder;
  const unresolvedTerminalHostSessionIds: string[] = [];
  const directoryMissingSessions: Array<Readonly<{ sessionId: string; errorCode: 'SESSION_DIRECTORY_MISSING' }>> = [];
  // On daemon restart, reattach to still-running sessions via disk markers (stack-scoped by HAPPIER_HOME_DIR).
  try {
    const markers = await listSessionMarkers({ requireComplete: true });
    const markerlessRecoveryEnabled = shouldRecoverMarkerlessDaemonSpawnedSessions();
    const happyProcesses = markerlessRecoveryEnabled ? await findAllHappyProcesses() : [];
    const processPids = new Set([
      ...markers.filter(marker => !marker.hostedCommandEnded).map(marker => marker.pid),
      ...happyProcesses.map(processInfo => processInfo.pid),
    ]);
    const observedIdentities = await (
      params.readProcessIdentitiesByPidFn ?? readProcessIdentitiesByPid
    )([...processPids]);
    const aliveMarkers = [];
    const markerlessRecoveryBlockedPidSet = new Set<number>();
    for (const marker of markers) {
      const observedProcess = observedIdentities.get(marker.pid) ?? null;
      if (!await hasMarkerRunnerEnded(marker, observedProcess)) {
        aliveMarkers.push(marker);
      } else {
        // A census row left at an ended runner's PID cannot inherit its Session.
        if (observedProcess && !marker.hostedCommandEnded) markerlessRecoveryBlockedPidSet.add(marker.pid);
        const sessionId = normalizeSessionId(marker.happySessionId);
        const heldAgent = marker.heldAgentsV1?.find(agent => agent.role === 'primary');
        // The runner ended (its crash, or this daemon's predecessor's death) but its Agent is
        // still held: an adoptable Agent is a known state for the respawn owner, not a dead host.
        if (!marker.hostedCommandEnded && heldAgent && marker.startedBy === 'daemon' && sessionId && await probeHeldAgent(heldAgent, { acceptExitedTail: true })) {
          const restored = await restoreMarkerSpawnOptions({
            marker,
            ...(marker.processCommand ? { command: marker.processCommand } : {}),
            ...(deviceLocalSecretStorage ? { deviceLocalSecretStorage } : {}),
            credentials,
          });
          heldAgentRespawnCandidates.push(buildTrackedSessionFromMarker({
            marker,
            startedByFallback: 'daemon',
            ...(restored?.spawnOptions ? { spawnOptions: restored.spawnOptions } : {}),
            ...(restored?.vendorResumeId ? { vendorResumeId: restored.vendorResumeId } : {}),
            reattachedFromDiskMarker: true,
          }));
          continue;
        }
        const hasRetainedPlainRunnerOrigin = marker.startedBy === 'daemon' || marker.startedBy === 'terminal';
        const attachmentState = hasRetainedPlainRunnerOrigin && sessionId
          ? await readTerminalHostAttachmentState({ happyHomeDir: marker.happyHomeDir, sessionId })
          : { status: 'absent' as const };
        if (
          attachmentState.status === 'unreadable'
          || (attachmentState.status === 'present' && attachmentState.info.version !== 2)
        ) {
          unresolvedTerminalHostSessionIds.push(sessionId);
          continue;
        }
        if (attachmentState.status === 'present' && attachmentState.info.version === 2) {
          const terminalMode = resolveTerminalHostRealizedMode({
            terminal: marker.metadata?.terminal,
            hostKind: attachmentState.info.handle.kind,
            attachmentId: attachmentState.info.attachmentId,
          });
          if (!terminalMode) {
            unresolvedTerminalHostSessionIds.push(sessionId);
            continue;
          }
          disconnectedTerminalHostCandidates.push({
            sessionId,
            trackingKey: marker.trackingKey,
            pid: marker.pid,
            happyHomeDir: marker.happyHomeDir,
            attachmentId: attachmentState.info.attachmentId,
            handle: attachmentState.info.handle,
            terminalMode,
            ...(marker.metadata ? { metadata: marker.metadata } : {}),
            ...(heldAgent ? { heldAgent } : {}),
            controlDescriptorAvailable: hasActiveTerminalControlServiceabilityDescriptor({
              terminal: marker.metadata?.terminal,
              attachmentId: attachmentState.info.attachmentId,
            }),
          });
          continue;
        }
        if (hasRetainedPlainRunnerOrigin && sessionId) {
          // A plain runner without an adoption or terminal owner must release its native writer
          // before the daemon can start a replacement for the same Session.
          if (heldAgent && marker.startedBy === 'daemon') await stopDetachedLocalSessionHolder(heldAgent);
          orphanedDeadDaemonSessions.push(projectOrphanedDeadDaemonSession(marker));
          continue;
        }
        await removeSessionMarker(marker.trackingKey);
        continue;
      }
    }
    const happyProcessesForReattach = await includePidSpecificHappyProcessesForAliveMarkers({
      happyProcesses,
      aliveMarkers,
    });
    const processIdentityByPid = new Map<number, LocalServiceProcessFact>();
    for (const pid of [...aliveMarkers.map(marker => marker.pid), ...happyProcessesForReattach.map(info => info.pid)]) {
      const identity = observedIdentities.get(pid);
      if (identity) processIdentityByPid.set(pid, identity);
    }
    const { adopted } = await adoptSessionsFromMarkers({
      markers: aliveMarkers,
      happyProcesses: happyProcessesForReattach,
      trackedSessionsByKey,
      credentials,
      deviceLocalSecretStorage,
      processIdentityByPid,
    });
    if (adopted > 0) logger.debug(`[DAEMON RUN] Reattached ${adopted} sessions from disk markers`);
    const directories = createManagedSessionDirectories();
    for (const marker of aliveMarkers) {
      const tracked = trackedSessionsByKey.get(marker.trackingKey);
      const sessionId = normalizeSessionId(marker.happySessionId);
      if (!tracked || !sessionId || readSessionDirectoryKind(marker.metadata) !== 'managed') continue;
      if (tracked.spawnOptions) {
        tracked.spawnOptions = { ...tracked.spawnOptions, directoryKind: 'managed', approvedNewDirectoryCreation: false };
      }
      const path = tracked.spawnOptions?.directory ?? marker.cwd ?? '';
      const resolved = await directories.resolveForSession({ sessionId, path, sessionCreationTag: tracked.spawnOptions?.sessionCreationTag });
      if (!resolved.ok) directoryMissingSessions.push({ sessionId, errorCode: resolved.errorCode });
    }
    const adoptedPidSet = new Set([...trackedSessionsByKey.values()].map((tracked) => tracked.pid));
    const claimedSessionIds = new Set(
      [...trackedSessionsByKey.values()]
        .map((tracked) => normalizeSessionId(tracked.happySessionId))
        .filter(Boolean),
    );
    for (const marker of aliveMarkers) {
      if (hasAuthorityRestorationMarker(marker)) {
        claimedSessionIds.add(normalizeSessionId(marker.happySessionId));
      }
    }
    const safetyBlockedMarkerPidSet = new Set(
      aliveMarkers
        .filter((marker) => !adoptedPidSet.has(marker.pid))
        .filter((marker) => {
          const hasProcessIdentity = marker.processStartTimeMs !== undefined
            || (typeof marker.processCommandHash === 'string' && marker.processCommandHash.trim().length > 0);
          const hasRespawnDescriptor = typeof marker.respawn === 'object' && marker.respawn !== null;
          return hasProcessIdentity && !hasRespawnDescriptor;
        })
        .map((marker) => marker.pid),
    );
    for (const pid of [...adoptedPidSet, ...safetyBlockedMarkerPidSet]) markerlessRecoveryBlockedPidSet.add(pid);
    const incompleteMarkerByPid = new Map(
      aliveMarkers
        .filter((marker) => {
          if (adoptedPidSet.has(marker.pid)) return false;
          const hasProcessIdentity = marker.processStartTimeMs !== undefined
            || (typeof marker.processCommandHash === 'string' && marker.processCommandHash.trim().length > 0);
          const hasRespawnDescriptor = typeof marker.respawn === 'object' && marker.respawn !== null;
          return !hasProcessIdentity || hasRespawnDescriptor;
        })
        .map((marker) => [
          marker.pid,
          {
            trackingKey: marker.trackingKey,
            happySessionId: marker.happySessionId,
            startedBy: marker.startedBy,
            cwd: marker.cwd,
            linuxLaunchUnit: marker.linuxLaunchUnit,
            processCommandHash:
              marker.processCommandHash,
            processStartTimeMs:
              marker.processStartTimeMs,
            processCommand:
              marker.processCommand,
            metadata: marker.metadata,
            respawn: marker.respawn,
            connectedServiceRestartIntent: marker.connectedServiceRestartIntent,
            activeTurnId: marker.activeTurnId,
            agentSessionStartupInstructionsMarkerV1:
              marker.agentSessionStartupInstructionsMarkerV1,
            agentRuntimeDaemonServiceAuthorityFilePath:
              marker.agentRuntimeDaemonServiceAuthorityFilePath,
            agentRuntimeDaemonServiceActiveAdmission:
              marker.agentRuntimeDaemonServiceActiveAdmission,
            runnerAgentSourceCustodyV1:
              marker.runnerAgentSourceCustodyV1,
            runnerManagedDependencyRetentionV1:
              marker.runnerManagedDependencyRetentionV1,
          },
        ] as const),
    );
    const liveRecovered = markerlessRecoveryEnabled
      ? await recoverMarkerlessDaemonSpawnedSessions({
          happyProcesses: happyProcessesForReattach,
          incompleteMarkerByPid,
          markedPids: markerlessRecoveryBlockedPidSet,
          claimedSessionIds,
          trackedSessionsByKey,
          credentials,
          deviceLocalSecretStorage,
          processIdentityByPid,
        })
      : 0;
    if (liveRecovered > 0) {
      logger.debug(`[DAEMON RUN] Recovered ${liveRecovered} live daemon session(s) without disk markers`);
    }
    const liveRecoveredWithoutMarkers = markerlessRecoveryEnabled
      ? await adoptLiveDaemonSessionsFromProcesses({
          happyProcesses: happyProcessesForReattach.filter((processInfo) => {
            const sessionId = extractExistingSessionIdFromCommand(processInfo.command);
            return !sessionId || !claimedSessionIds.has(sessionId);
          }),
          // A rejected marker must not be bypassed by the path for processes
          // with no marker. That path cannot restore its session authority.
          markedPids: new Set([...markerlessRecoveryBlockedPidSet, ...aliveMarkers.map((marker) => marker.pid)]),
          trackedSessionsByKey,
        })
      : 0;
    if (liveRecoveredWithoutMarkers > 0) {
      logger.debug(`[DAEMON RUN] Recovered ${liveRecoveredWithoutMarkers} live daemon session(s) without disk markers`);
    }
    const recoveredLiveSessionIds = new Set(
      Array.from(trackedSessionsByKey.values())
        .map((trackedSession) => trackedSession.happySessionId)
        .filter((sessionId): sessionId is string => typeof sessionId === 'string' && sessionId.trim().length > 0)
        .map((sessionId) => sessionId.trim()),
    );
    // Reuse the dead-runner decision after markerless recovery: a live sibling keeps its Browser
    // workspace. An ended Session keeps its sign-ins for its next message; what Chromium downloads
    // again goes. Saved user/plugin profiles under the same identity stay whole.
    const endedSessionIds = new Set(orphanedDeadDaemonSessions.map(session => session.sessionId)
      .filter(sessionId => !recoveredLiveSessionIds.has(sessionId)));
    if (endedSessionIds.size > 0) {
      const profiles = createConfiguredBrowserProfileStore({ emitAudit: record => {
        logger.infoFile('[DAEMON RUN] Browser profile startup purge', record);
      } });
      // One unreadable profile must not cost the rest of startup reattachment (as at Session exit).
      const custodianAccountId = credentials ? readAccountIdFromToken(credentials.token) : null;
      const otherPeoplesSessionIds = new Set(markers.filter(marker => isAnotherAccountsSession(marker, custodianAccountId))
        .map(marker => normalizeSessionId(marker.happySessionId)));
      for (const sessionId of endedSessionIds) {
        // This daemon may never hear that another person deleted their Session, so theirs goes now.
        await (otherPeoplesSessionIds.has(sessionId) ? profiles.purgeForSessionDeleted({ sessionId })
          : profiles.releaseRebuildableSessionData(sessionId)).catch((error: unknown) => {
          logger.infoFile('[DAEMON RUN] Browser profile startup purge', { sessionId, outcome: 'failed',
            error: error instanceof Error ? error.message : String(error) });
        });
      }
    }
    for (const marker of aliveMarkers) {
      const restartIntent = readConnectedServiceRestartIntent(marker);
      if (!restartIntent) continue;
      await clearSessionMarkerConnectedServiceRestartIntent(marker.trackingKey).catch((error: unknown) => {
        logger.debug('[DAEMON RUN] Failed to clear stale connected-service restart intent during startup reattach reconciliation', error);
      });
    }
    return buildReattachResult({
      inventoryReliable: unresolvedTerminalHostSessionIds.length === 0,
      orphanedDeadDaemonSessions,
      recoveredLiveSessionIds,
      disconnectedTerminalHostCandidates,
      heldAgentRespawnCandidates,
      unresolvedTerminalHostSessionIds,
      directoryMissingSessions,
    });
  } catch (e) {
    logger.debug('[DAEMON RUN] Failed to reattach sessions from disk markers', e);
  }

  const recoveredLiveSessionIds = new Set(
    Array.from(trackedSessionsByKey.values())
      .map((trackedSession) => trackedSession.happySessionId)
      .filter((sessionId): sessionId is string => typeof sessionId === 'string' && sessionId.trim().length > 0)
      .map((sessionId) => sessionId.trim()),
  );

  return buildReattachResult({
    inventoryReliable: false,
    orphanedDeadDaemonSessions,
    recoveredLiveSessionIds,
    disconnectedTerminalHostCandidates,
    unresolvedTerminalHostSessionIds,
    directoryMissingSessions,
  });
}
