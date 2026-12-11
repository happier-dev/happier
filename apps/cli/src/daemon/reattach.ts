import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { processIdentityMatches, readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';

import { ALLOWED_HAPPY_SESSION_PROCESS_TYPES } from './pidSafety';
import { daemonProcessMatchesCurrentScope } from './ownership/daemonProcessScopeIdentity';
import type { HappyProcessInfo } from './doctor';
import { hashProcessCommand, writeSessionMarker } from './sessionRegistry';
import type { DaemonSessionMarker } from './sessionRegistry';
import type { StoredCredentials } from '@/persistence';
import type { TrackedSession } from './types';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { projectPath } from '@/projectPath';
import { resolvePackagedRuntimeProjectRoots } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';
import {
  buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
  restoreSpawnSessionOptionsFromRespawnDescriptor,
  SessionRunnerRespawnDescriptorV1Schema,
} from './processSupervision/sessionRunnerRespawnDescriptor';
import { extractResumeIdFromCommand } from './sessions/extractResumeIdFromCommand';
import { resolveSessionRuntimeSnapshot } from './sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot';
import { buildTrackedSessionFromMarker } from './sessions/trackedSessionFromMarker';
import {
  PersistedProviderResumeBindingError,
  readPersistedProviderResumeState,
} from '@/providers/lifecycle/readPersistedResumeSelection';
import { readProcessIdentityByPid } from './processIdentity';
import type { LocalServiceProcessFact } from './local/services/inventory/provenance';
import {
  normalizeProcessCommandPathValue,
  processCommandContainsPathFragment,
} from '@/subprocess/processCommandPathMatch';
import type { DeviceLocalSecretStorage } from './deviceLocalSecretStorage';
import { mintSessionTrackingKey, trackSession, trackedSessionsForProcess, type TrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';

const LIVE_RECOVERABLE_HAPPY_SESSION_PROCESS_TYPES = new Set([
  'daemon-spawned-session',
  'dev-daemon-spawned',
] as const);

type LiveRecoverableHappySessionProcessType = 'daemon-spawned-session' | 'dev-daemon-spawned';

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveCliRuntimeRootFromEntrypoint(pathLike: string | undefined): string | null {
  const normalized = normalizeOptionalString(pathLike);
  if (!normalized) return null;

  const normalizedPath = normalizeProcessCommandPathValue(normalized);
  // The marker nearest the entrypoint: a checkout may itself live under a `src` or `dist` directory.
  const index = Math.max(...['/package-dist/', '/dist/', '/src/'].map(marker => normalizedPath.lastIndexOf(marker)));
  return index >= 0 ? normalizedPath.slice(0, index) : null;
}

function resolveOwnedLiveDaemonSessionRuntimeRoots(): string[] {
  const ownedRoots = new Set<string>();

  const currentSubprocessEntrypointRoot = resolveCliRuntimeRootFromEntrypoint(
    normalizeOptionalString(process.env.HAPPIER_CLI_SUBPROCESS_ENTRYPOINT),
  );
  if (currentSubprocessEntrypointRoot) {
    ownedRoots.add(currentSubprocessEntrypointRoot);
  }

  for (const runtimeRoot of resolvePackagedRuntimeProjectRoots()) {
    ownedRoots.add(normalizeProcessCommandPathValue(runtimeRoot));
  }

  ownedRoots.add(normalizeProcessCommandPathValue(projectPath()));

  return [...ownedRoots];
}

function isOwnedLiveDaemonSessionProcessCommandWithRoots(command: string, ownedRoots: readonly string[]): boolean {
  const normalizedCommand = normalizeOptionalString(command);
  if (!normalizedCommand || ownedRoots.length === 0) return false;

  const normalizedProcessCommand = normalizeProcessCommandPathValue(normalizedCommand);
  return ownedRoots.some((ownedRoot) => processCommandContainsPathFragment(normalizedProcessCommand, ownedRoot));
}

export function isOwnedLiveDaemonSessionProcessCommand(command: string): boolean {
  return isOwnedLiveDaemonSessionProcessCommandWithRoots(command, resolveOwnedLiveDaemonSessionRuntimeRoots());
}

function canAdoptDaemonStartedHashDriftMarker(params: Readonly<{
  markerStartedBy: DaemonSessionMarker['startedBy'];
  markerProcessCommand: string | undefined;
  currentProcessCommand: string | undefined;
  procType: string | undefined;
  markerHasRespawnDescriptor: boolean;
}>): boolean {
  if (params.markerStartedBy !== 'daemon') return false;

  const markerCommand = normalizeOptionalString(params.markerProcessCommand);
  const currentCommand = normalizeOptionalString(params.currentProcessCommand);
  if (!markerCommand || !currentCommand) return false;

  const markerRuntimeRoot = resolveCliRuntimeRootFromEntrypoint(markerCommand);
  const currentRuntimeRoot = resolveCliRuntimeRootFromEntrypoint(currentCommand);
  if (markerRuntimeRoot && currentRuntimeRoot && markerRuntimeRoot === currentRuntimeRoot) {
    return true;
  }

  const isDaemonSpawnedProcessType =
    params.procType === 'daemon-spawned-session' || params.procType === 'dev-daemon-spawned';
  if (params.markerHasRespawnDescriptor && isDaemonSpawnedProcessType) {
    // During CLI-update takeover, marker command identity can degrade (e.g. bare "happier ...")
    // and live process inspection can degrade (e.g. just "node"). For daemon-started sessions,
    // a validated respawn descriptor is the durable ownership contract, so allow adoption.
    return true;
  }

  return (
    isOwnedLiveDaemonSessionProcessCommand(markerCommand) &&
    isOwnedLiveDaemonSessionProcessCommand(currentCommand)
  );
}

export function hasAuthorityRestorationMarker(marker: DaemonSessionMarker): boolean {
  return marker.startedBy === 'daemon'
    && marker.processStartTimeMs !== undefined
    && !!marker.respawn
    && !!marker.agentRuntimeDaemonServiceAuthorityFilePath;
}

/**
 * A marker's restorable launch: the respawn descriptor's spawn options under the retained
 * runtime snapshot, and the Agent's resume id. `null` when the marker cannot be restored
 * (unreadable resume binding, or a descriptor that does not round-trip).
 */
export async function restoreMarkerSpawnOptions(params: Readonly<{
  marker: DaemonSessionMarker;
  /** The runner's command line (live process, or the marker's record of it). */
  command?: string;
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
  credentials?: StoredCredentials | null;
}>): Promise<Readonly<{ spawnOptions?: SpawnSessionOptions; vendorResumeId?: string }> | null> {
  const { marker } = params;
  const respawnParsed = SessionRunnerRespawnDescriptorV1Schema.safeParse(marker.respawn);
  if (marker.respawn !== undefined && !respawnParsed.success) return null;
  const persistedMetadata = marker.metadata && typeof marker.metadata === 'object' && !Array.isArray(marker.metadata)
    ? marker.metadata as Record<string, unknown>
    : null;
  let persistedProviderResumeState: ReturnType<typeof readPersistedProviderResumeState>;
  try {
    persistedProviderResumeState = readPersistedProviderResumeState(persistedMetadata);
  } catch (error) {
    if (error instanceof PersistedProviderResumeBindingError) return null;
    throw error;
  }
  if (persistedProviderResumeState.binding && (!respawnParsed.success || respawnParsed.data.version !== 2)) {
    return null;
  }

  // Opaque Agent identity on every reattach branch: presence only, bytes kept.
  const commandVendorResumeId =
    readNonBlankOpaqueIdentifier(extractResumeIdFromCommand(params.command ?? '')) ?? undefined;
  let spawnOptions: SpawnSessionOptions | undefined;
  let vendorResumeId = commandVendorResumeId;
  if (respawnParsed.success) {
    const restoredSpawnOptions = await restoreSpawnSessionOptionsFromRespawnDescriptor(
      respawnParsed.data,
      {
        ...(params.deviceLocalSecretStorage
          ? { deviceLocalSecretStorage: params.deviceLocalSecretStorage }
          : {}),
        credentials: params.credentials,
      },
    );
    const runtimeSnapshot = resolveSessionRuntimeSnapshot({
      resolutionMode: 'retained_live_process',
      incomingOptions: restoredSpawnOptions,
      persistedMetadata,
      trackedVendorResumeId: commandVendorResumeId,
      persistedVendorResumeId: respawnParsed.data.vendorResumeId,
    });
    spawnOptions = runtimeSnapshot.spawnOptions;
    vendorResumeId = runtimeSnapshot.snapshot.vendorResumeId?.value
      ?? commandVendorResumeId
      ?? readNonBlankOpaqueIdentifier(respawnParsed.data.vendorResumeId) ?? undefined;

    const validatedRespawnDescriptor = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(spawnOptions);
    if (!validatedRespawnDescriptor || validatedRespawnDescriptor.version !== respawnParsed.data.version) {
      return null;
    }
  }
  return { ...(spawnOptions ? { spawnOptions } : {}), ...(vendorResumeId ? { vendorResumeId } : {}) };
}

export async function adoptSessionsFromMarkers(params: {
  markers: DaemonSessionMarker[];
  happyProcesses: HappyProcessInfo[];
  trackedSessionsByKey: TrackedSessionMap;
  credentials?: StoredCredentials | null;
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
  processIdentityByPid: ReadonlyMap<number, LocalServiceProcessFact>;
  readProcessInstanceFingerprintFn?: (pid: number, expected: string) => string | null;
}): Promise<{ adopted: number; eligible: number }> {
  const happyPidToType = new Map(params.happyProcesses.map((p) => [p.pid, p.type] as const));
  const happyPidToProcess = new Map(params.happyProcesses.map((p) => [p.pid, p] as const));
  const happyPidToCommandHash = new Map<number, string>();
  for (const identity of params.processIdentityByPid.values()) {
    const command = identity.command;
    if (command) {
      happyPidToCommandHash.set(identity.pid, hashProcessCommand(command));
    }
  }
  const happyPidToCommand = new Map(params.happyProcesses.map((p) => [p.pid, p.command] as const));

  let adopted = 0;
  let eligible = 0;
  const preferredSessionIds = new Set(
    params.markers
      .filter(hasAuthorityRestorationMarker)
      .map((marker) => marker.happySessionId),
  );
  const adoptedSessionIds = new Set(
    [...params.trackedSessionsByKey.values()]
      .map((tracked) => tracked.happySessionId)
      .filter((sessionId): sessionId is string => !!sessionId),
  );

  for (const marker of [...params.markers].sort((left, right) =>
    Number(hasAuthorityRestorationMarker(right)) - Number(hasAuthorityRestorationMarker(left))
  )) {
    if (adoptedSessionIds.has(marker.happySessionId)) continue;
    if (preferredSessionIds.has(marker.happySessionId) && !hasAuthorityRestorationMarker(marker)) continue;
    const liveProcess = happyPidToProcess.get(marker.pid);
    if (liveProcess && !daemonProcessMatchesCurrentScope(liveProcess)) continue;
    // Safety: avoid PID reuse adopting an unrelated process. Only adopt if PID currently looks
    // like a Happy session process (best-effort classification over the process census).
    const procType = happyPidToType.get(marker.pid);
    if (!procType || !ALLOWED_HAPPY_SESSION_PROCESS_TYPES.has(procType)) {
      continue;
    }
    eligible++;
    if (marker.processInstanceFingerprint) {
      const observedFingerprint = params.readProcessInstanceFingerprintFn
        ? params.readProcessInstanceFingerprintFn(marker.pid, marker.processInstanceFingerprint)
        : readProcessInstanceFingerprintSync(marker.pid, {
            expectedFingerprint: marker.processInstanceFingerprint,
          });
      if (observedFingerprint !== marker.processInstanceFingerprint) continue;
    }

    // Legacy markers without a process-generation witness require strict command continuity.
    if (!marker.processCommandHash && marker.processStartTimeMs === undefined) {
      continue;
    }
    const currentHash = happyPidToCommandHash.get(marker.pid);
    if (!currentHash && marker.processStartTimeMs === undefined) {
      continue;
    }
    const observedStartTimeMs = params.processIdentityByPid
      ?.get(marker.pid)?.processStartTimeMs;
    const markerHasRespawnDescriptor = marker.respawn !== undefined;
    const respawnParsed = SessionRunnerRespawnDescriptorV1Schema.safeParse(marker.respawn);
    if (markerHasRespawnDescriptor && !respawnParsed.success) {
      continue;
    }
    if (!processIdentityMatches(marker, {
      pid: marker.pid,
      processStartTimeMs: observedStartTimeMs,
      processCommandHash: currentHash,
    })) {
      if (marker.processStartTimeMs !== undefined) continue;
      const currentCommand = happyPidToCommand.get(marker.pid);
      if (
        !canAdoptDaemonStartedHashDriftMarker({
          markerStartedBy: marker.startedBy,
          markerProcessCommand: marker.processCommand,
          currentProcessCommand: currentCommand,
          procType,
          markerHasRespawnDescriptor: respawnParsed.success,
        })
      ) {
        continue;
      }
    }
    const processIdentity = params.processIdentityByPid?.get(marker.pid);
    const observedProcessStartTimeMs =
      marker.processStartTimeMs
      ?? (
        processIdentity && currentHash !== undefined
          ? processIdentity.processStartTimeMs
          : undefined
      );

    if (params.trackedSessionsByKey.has(marker.trackingKey)) continue;
    const currentCommand = happyPidToCommand.get(marker.pid);
    if (!currentCommand) {
      continue;
    }

    const restored = await restoreMarkerSpawnOptions({
      marker,
      command: currentCommand,
      ...(params.deviceLocalSecretStorage ? { deviceLocalSecretStorage: params.deviceLocalSecretStorage } : {}),
      credentials: params.credentials,
    });
    if (!restored) continue;
    const { spawnOptions, vendorResumeId } = restored;

    params.trackedSessionsByKey.set(marker.trackingKey, buildTrackedSessionFromMarker({
      marker,
      startedByFallback: 'reattached',
      ...(spawnOptions ? { spawnOptions } : {}),
      ...(vendorResumeId ? { vendorResumeId } : {}),
      processCommandHash: currentHash,
      ...(observedProcessStartTimeMs !== undefined
        ? { processStartTimeMs: observedProcessStartTimeMs }
        : {}),
      processCommand: processIdentity?.command || undefined,
      reattachedFromDiskMarker: true,
    }));
    adoptedSessionIds.add(marker.happySessionId);
    adopted++;
  }

  return { adopted, eligible };
}

export async function adoptLiveDaemonSessionsFromProcesses(params: Readonly<{
  happyProcesses: HappyProcessInfo[];
  markedPids: ReadonlySet<number>;
  trackedSessionsByKey: TrackedSessionMap;
  readProcessIdentityByPidFn?: typeof readProcessIdentityByPid;
}>): Promise<number> {
  const ownedRoots = resolveOwnedLiveDaemonSessionRuntimeRoots();
  if (ownedRoots.length === 0) return 0;

  const eligibleProcesses: HappyProcessInfo[] = [];
  const seenPids = new Set<number>();
  for (const proc of params.happyProcesses) {
    if (seenPids.has(proc.pid)) continue;
    if (!daemonProcessMatchesCurrentScope(proc, { requireScopeIdentity: true })) continue;
    if (!LIVE_RECOVERABLE_HAPPY_SESSION_PROCESS_TYPES.has(proc.type as LiveRecoverableHappySessionProcessType)) {
      continue;
    }
    if (params.markedPids.has(proc.pid)) {
      continue;
    }
    if (trackedSessionsForProcess(params.trackedSessionsByKey, proc.pid).length > 0) {
      continue;
    }
    if (typeof proc.command !== 'string' || proc.command.trim().length === 0) {
      continue;
    }
    if (!isOwnedLiveDaemonSessionProcessCommandWithRoots(proc.command, ownedRoots)) {
      continue;
    }
    seenPids.add(proc.pid);
    eligibleProcesses.push(proc);
  }
  if (eligibleProcesses.length === 0) return 0;

  const readIdentity = params.readProcessIdentityByPidFn ?? readProcessIdentityByPid;
  const identities = await Promise.all(eligibleProcesses.map((proc) => readIdentity(proc.pid)));

  let adopted = 0;
  const markerWrites: Promise<void>[] = [];
  for (let i = 0; i < eligibleProcesses.length; i += 1) {
    const proc = eligibleProcesses[i]!;
    const processIdentity = identities[i];
    if (
      processIdentity?.processStartTimeMs === undefined
      || !isOwnedLiveDaemonSessionProcessCommandWithRoots(processIdentity.command, ownedRoots)
    ) {
      continue;
    }

    const happySessionId = `PID-${proc.pid}`;
    const processCommandHash = hashProcessCommand(processIdentity.command);
    const processStartTimeMs = processIdentity.processStartTimeMs;
    const trackingKey = mintSessionTrackingKey();
    trackSession(params.trackedSessionsByKey, {
      trackingKey,
      startedBy: 'daemon',
      happySessionId,
      pid: proc.pid,
      processCommandHash,
      processStartTimeMs,
    });
    adopted++;

    markerWrites.push(writeSessionMarker({
      trackingKey,
      pid: proc.pid,
      happySessionId,
      startedBy: 'daemon',
      processCommandHash,
      processStartTimeMs,
      processCommand: processIdentity.command,
    }).catch((e) => {
      // Best-effort healing only; keep the recovered live session tracked in memory even if
      // the placeholder marker could not be written.
      void e;
    }));
  }

  if (markerWrites.length > 0) {
    await Promise.all(markerWrites);
  }

  return adopted;
}
