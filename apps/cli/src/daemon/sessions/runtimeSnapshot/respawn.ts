import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import type { TrackedSession } from "@/daemon/types";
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
    defaultOptions: SpawnSessionOptions;
    readPersistedSessionMetadata: (
      sessionId: string,
    ) => Promise<Record<string, unknown> | null>;
  }>,
): Promise<SpawnSessionOptions> {
  const metadata = await input.readPersistedSessionMetadata(input.sessionId);
  if (!metadata) return input.defaultOptions;

  const agentId = resolveAgentIdFromSessionMetadata(metadata);
  const persistedVendorResumeId = agentId
    ? resolveVendorResumeIdFromSessionMetadata(agentId, metadata)
    : null;

  const { spawnOptions } = resolveSessionRuntimeSnapshot({
    incomingOptions: input.defaultOptions,
    persistedMetadata: metadata,
    persistedVendorResumeId,
    trackedSpawnOptions: input.spawnOptions,
    trackedVendorResumeId: input.vendorResumeId,
  });
  // The snapshot is durable. Only this replacement attempt carries the confirmation
  // admitted by the planned restart, which Provider launch validates against both bindings.
  const confirmation = input.defaultOptions.providerBindingSecurityChangeConfirmationV1;
  return confirmation ? { ...spawnOptions, providerBindingSecurityChangeConfirmationV1: confirmation } : spawnOptions;
}
