import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { TrackedSession } from "@/daemon/types";
import { stripInheritedConnectedServiceEnvironment } from "@/daemon/connectedServices/connectedServiceChildEnvironment";
import { readTrackedSessionDirectory } from "../readTrackedSessionDirectory";
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { resolveSessionRuntimeSnapshot } from "@/daemon/sessions/runtimeSnapshot/resolveSessionRuntimeSnapshot";

export async function refreshTrackedSessionsRuntimeSnapshot(
  input: Readonly<{
    sessionId: string;
    incomingOptions: SpawnSessionOptions;
    trackedSessions: Iterable<TrackedSession>;
    readPersistedSessionMetadata: (
      sessionId: string,
    ) => Promise<Record<string, unknown> | null>;
  }>,
): Promise<void> {
  const metadata = await input.readPersistedSessionMetadata(input.sessionId);
  if (!metadata) return;

  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const persistedVendorResumeId = agentId
    ? resolveVendorResumeIdFromSessionMetadata(agentId, metadata)
    : null;

  for (const tracked of input.trackedSessions) {
    if (tracked.happySessionId !== input.sessionId) continue;
    const directory = readTrackedSessionDirectory(tracked);
    const workspace = directory === null ? {} : {
      directory,
      approvedNewDirectoryCreation: tracked.spawnOptions?.approvedNewDirectoryCreation,
    };
    const trackedSpawnOptions = tracked.spawnOptions ? { ...tracked.spawnOptions, ...workspace } : null;
    const incomingOptions: SpawnSessionOptions = {
      ...trackedSpawnOptions,
      ...input.incomingOptions,
      ...workspace,
      existingSessionId: input.sessionId,
      sessionEncryptionMode: trackedSpawnOptions?.sessionEncryptionMode ?? input.incomingOptions.sessionEncryptionMode,
    };
    const runtimeSnapshot = resolveSessionRuntimeSnapshot({
      resolutionMode: 'retained_live_process',
      incomingOptions,
      persistedMetadata: metadata,
      persistedVendorResumeId,
      trackedSpawnOptions,
      trackedVendorResumeId: tracked.vendorResumeId ?? null,
    });
    // What a later start may reuse carries no request; the runner that lives still answers for the message it was started for.
    const startedFor = tracked.spawnOptions?.executionAuthorization;
    tracked.spawnOptions = { ...runtimeSnapshot.spawnOptions, ...(startedFor ? { executionAuthorization: startedFor } : {}) };
    const vendorResumeId = runtimeSnapshot.snapshot.vendorResumeId?.value;
    if (vendorResumeId) {
      tracked.vendorResumeId = vendorResumeId;
    }
  }
}

export async function resolveRespawnSessionOptionsWithRuntimeSnapshot(
  input: Readonly<{
    sessionId: string;
    spawnOptions: SpawnSessionOptions;
    vendorResumeId: string;
    retiringRunnerTarget?: SpawnSessionOptions['agentTarget'] | SpawnSessionOptions['backendTarget'] | null;
    defaultOptions: SpawnSessionOptions;
    readPersistedSessionMetadata: (
      sessionId: string,
    ) => Promise<Record<string, unknown> | null>;
  }>,
): Promise<SpawnSessionOptions> {
  const target = input.retiringRunnerTarget === undefined
    ? input.spawnOptions.agentTarget ?? input.spawnOptions.backendTarget
    : input.retiringRunnerTarget;
  const observed = readNonBlankOpaqueIdentifier(input.vendorResumeId);
  const observedRespawnVendorResumeId = target && observed
    ? { agentTargetKey: buildBackendTargetKeyV2(target), value: observed }
    : undefined;

  const metadata = await input.readPersistedSessionMetadata(input.sessionId);
  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const persistedVendorResumeId = agentId
    ? resolveVendorResumeIdFromSessionMetadata(agentId, metadata)
    : null;
  const incomingOptions = { ...input.defaultOptions,
    sessionEncryptionMode: input.spawnOptions.sessionEncryptionMode ?? input.defaultOptions.sessionEncryptionMode };
  const spawnOptions = metadata ? resolveSessionRuntimeSnapshot({
    incomingOptions,
    persistedMetadata: metadata,
    persistedVendorResumeId,
    trackedSpawnOptions: input.spawnOptions,
    trackedVendorResumeId: input.vendorResumeId,
  }).spawnOptions : incomingOptions;
  // The retained runner's materialized homes and credentials describe its
  // applied sign-in. A replacement launches from the current Session binding,
  // just as wake does, and materializes that binding in the spawn pipeline.
  return {
    ...spawnOptions,
    ...(spawnOptions.environmentVariables ? {
      environmentVariables: stripInheritedConnectedServiceEnvironment(spawnOptions.environmentVariables),
    } : {}),
    ...(observedRespawnVendorResumeId ? { observedRespawnVendorResumeId } : {}),
  };
}
