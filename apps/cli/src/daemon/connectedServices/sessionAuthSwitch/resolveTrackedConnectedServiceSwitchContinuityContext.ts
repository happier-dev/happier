import { isAbsolute } from 'node:path';

import { resolveNativeResumeFileHintFromSessionMetadata } from '@happier-dev/agents';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { readRuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { ConnectedServiceMaterializationIdentityV1, RuntimeDescriptorV1 } from '@happier-dev/protocol';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { TrackedSession } from '@/daemon/types';
import {
  readConnectedServiceMaterializationIdentityFromMetadata,
  readConnectedServiceMaterializationIdentityFromSpawnOptions,
} from '@/daemon/connectedServices/materialization/identity';
import { resolveConnectedServiceSwitchTargetMaterializedContext } from '@/daemon/connectedServices/materialize/resolveConnectedServiceSwitchTargetMaterializedContext';

type ContinuityTrackedSession = Pick<
  TrackedSession,
  'happySessionMetadataFromLocalWebhook' | 'spawnOptions' | 'vendorResumeId'
>;

type ResolvedTrackedResumeContext = Readonly<{
  vendorResumeId: string | null;
  candidatePersistedSessionFile: string | null;
}>;

function normalizeOptionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Some Agents mint a resume id that is also a persisted session-file path. That
 * secondary *path* reading is Happier-owned and keeps its own canonicalization;
 * the identity it was derived from stays byte-exact.
 */
function normalizeOptionalAbsolutePath(value: unknown): string | null {
  const normalized = normalizeOptionalString(value);
  return normalized && isAbsolute(normalized) ? normalized : null;
}

function resolveBuiltInVendorResumeId(
  agentId: CatalogAgentId,
  metadata: unknown,
): string | null {
  return resolveVendorResumeIdFromSessionMetadata(agentId, metadata);
}

export function resolveTrackedConnectedServiceMaterializationIdentity(input: Readonly<{
  tracked: ContinuityTrackedSession | null;
  connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
  persistedSessionMetadata?: unknown;
}>): ConnectedServiceMaterializationIdentityV1 | null {
  return readConnectedServiceMaterializationIdentityFromSpawnOptions(
    input.tracked?.spawnOptions ?? null,
  )
    ?? input.connectedServiceMaterializationIdentityV1
    ?? readConnectedServiceMaterializationIdentityFromMetadata(input.persistedSessionMetadata ?? null)
    ?? readConnectedServiceMaterializationIdentityFromMetadata(
      input.tracked?.happySessionMetadataFromLocalWebhook ?? null,
    );
}

export function resolveTrackedConnectedServiceVendorResumeId(input: Readonly<{
  agentId: CatalogAgentId;
  tracked: ContinuityTrackedSession | null;
  vendorResumeId?: string | null;
}>): string | null {
  const metadata = input.tracked?.happySessionMetadataFromLocalWebhook ?? null;
  // Opaque Agent identity: presence only, bytes preserved.
  return readNonBlankOpaqueIdentifier(input.tracked?.vendorResumeId)
    ?? readNonBlankOpaqueIdentifier(input.tracked?.spawnOptions?.resume)
    ?? resolveBuiltInVendorResumeId(input.agentId, metadata)
    ?? readNonBlankOpaqueIdentifier(input.vendorResumeId);
}

function resolveTrackedConnectedServiceResumeContext(input: Readonly<{
  agentId: CatalogAgentId;
  tracked: ContinuityTrackedSession | null;
  persistedSessionMetadata?: unknown;
  vendorResumeId?: string | null;
  candidatePersistedSessionFile?: string | null;
}>): ResolvedTrackedResumeContext {
  const trackedMetadata = input.tracked?.happySessionMetadataFromLocalWebhook ?? null;
  const persistedMetadata = input.persistedSessionMetadata ?? null;
  const trackedMetadataVendorResumeId = resolveBuiltInVendorResumeId(input.agentId, trackedMetadata);
  const persistedMetadataVendorResumeId = resolveBuiltInVendorResumeId(input.agentId, persistedMetadata);
  // Opaque Agent identity: presence only, bytes preserved.
  const trackedVendorResumeId = readNonBlankOpaqueIdentifier(input.tracked?.vendorResumeId);
  const trackedSpawnResume = readNonBlankOpaqueIdentifier(input.tracked?.spawnOptions?.resume);
  const trackedSpawnResumeCandidate = normalizeOptionalAbsolutePath(trackedSpawnResume);
  const explicitVendorResumeId = readNonBlankOpaqueIdentifier(input.vendorResumeId);
  const explicitCandidatePersistedSessionFile = normalizeOptionalString(input.candidatePersistedSessionFile);
  const metadataCandidate = (vendorResumeId: string) =>
    (persistedMetadataVendorResumeId === vendorResumeId
      ? resolveNativeResumeFileHintFromSessionMetadata(input.agentId, persistedMetadata) : null)
    ?? (trackedMetadataVendorResumeId === vendorResumeId
      ? resolveNativeResumeFileHintFromSessionMetadata(input.agentId, trackedMetadata) : null);

  if (trackedVendorResumeId) {
    return {
      vendorResumeId: trackedVendorResumeId,
      candidatePersistedSessionFile: trackedSpawnResumeCandidate
        ?? (explicitVendorResumeId === trackedVendorResumeId ? explicitCandidatePersistedSessionFile : null)
        ?? metadataCandidate(trackedVendorResumeId),
    };
  }

  if (trackedSpawnResume) {
    return {
      vendorResumeId: trackedSpawnResume,
      candidatePersistedSessionFile: trackedSpawnResumeCandidate
        ?? (explicitVendorResumeId === trackedSpawnResume ? explicitCandidatePersistedSessionFile : null)
        ?? metadataCandidate(trackedSpawnResume),
    };
  }

  if (persistedMetadataVendorResumeId) {
    return {
      vendorResumeId: persistedMetadataVendorResumeId,
      candidatePersistedSessionFile: (explicitVendorResumeId === persistedMetadataVendorResumeId
        ? explicitCandidatePersistedSessionFile
        : null) ?? metadataCandidate(persistedMetadataVendorResumeId),
    };
  }

  if (trackedMetadataVendorResumeId) {
    return {
      vendorResumeId: trackedMetadataVendorResumeId,
      candidatePersistedSessionFile: (explicitVendorResumeId === trackedMetadataVendorResumeId
        ? explicitCandidatePersistedSessionFile
        : null) ?? metadataCandidate(trackedMetadataVendorResumeId),
    };
  }

  return {
    vendorResumeId: explicitVendorResumeId,
    candidatePersistedSessionFile: explicitCandidatePersistedSessionFile
      ?? (explicitVendorResumeId === null
        ? resolveNativeResumeFileHintFromSessionMetadata(input.agentId, persistedMetadata)
          ?? resolveNativeResumeFileHintFromSessionMetadata(input.agentId, trackedMetadata)
        : null),
  };
}

export function resolveTrackedConnectedServiceSwitchContinuityContext(input: Readonly<{
  agentId: CatalogAgentId;
  baseDir: string;
  tracked: ContinuityTrackedSession | null;
  connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
  persistedSessionMetadata?: unknown;
  vendorResumeId?: string | null;
  cwd?: string | null;
  candidatePersistedSessionFile?: string | null;
  runtimeAuthSelection?: unknown;
}>): Readonly<{
  connectedServiceMaterializationIdentityV1: ConnectedServiceMaterializationIdentityV1 | null;
  targetMaterializedRoot: string | null;
  targetMaterializedEnv: Readonly<Record<string, string>> | null;
  vendorResumeId: string | null;
  cwd: string | null;
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  candidatePersistedSessionFile: string | null;
}> {
  const metadata = input.tracked?.happySessionMetadataFromLocalWebhook ?? null;
  const persistedMetadata = input.persistedSessionMetadata ?? null;
  const resumeContext = resolveTrackedConnectedServiceResumeContext({
    agentId: input.agentId,
    tracked: input.tracked,
    persistedSessionMetadata: input.persistedSessionMetadata,
    vendorResumeId: input.vendorResumeId,
    candidatePersistedSessionFile: input.candidatePersistedSessionFile,
  });
  const effectiveIdentity = resolveTrackedConnectedServiceMaterializationIdentity({
    tracked: input.tracked,
    connectedServiceMaterializationIdentityV1: input.connectedServiceMaterializationIdentityV1,
    persistedSessionMetadata: input.persistedSessionMetadata,
  });
  const { targetMaterializedEnv, targetMaterializedRoot } =
    resolveConnectedServiceSwitchTargetMaterializedContext({
      agentId: input.agentId,
      baseDir: input.baseDir,
      inheritedEnv: input.tracked?.spawnOptions?.environmentVariables ?? null,
      effectiveIdentity,
      runtimeAuthSelection: input.runtimeAuthSelection,
    });
  const runtimeDescriptorV1 =
    readRuntimeDescriptorV1(input.tracked?.spawnOptions?.runtimeDescriptorV1)
    ?? readRuntimeDescriptorV1((persistedMetadata as { runtimeDescriptorV1?: unknown } | null)?.runtimeDescriptorV1)
    ?? readRuntimeDescriptorV1((metadata as { runtimeDescriptorV1?: unknown } | null)?.runtimeDescriptorV1);
  return {
    connectedServiceMaterializationIdentityV1: effectiveIdentity,
    targetMaterializedRoot,
    targetMaterializedEnv,
    vendorResumeId: resumeContext.vendorResumeId,
    cwd: normalizeOptionalString(input.tracked?.spawnOptions?.directory)
      ?? normalizeOptionalString((metadata as { path?: unknown } | null)?.path)
      ?? normalizeOptionalString(input.cwd)
      ?? normalizeOptionalString((persistedMetadata as { path?: unknown } | null)?.path),
    ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
    candidatePersistedSessionFile: resumeContext.candidatePersistedSessionFile,
  };
}
