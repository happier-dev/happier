import { resolveAgentExecutionTargetFromSessionMetadata, resolveSessionMetadataAgentIdentity } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import { SessionCreationCorrespondenceV1ReadSchema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';

import { isCatalogAgentId } from '@/agent/catalog/resolution';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { resolveSessionMachineWorkspacePath } from '@/session/machineControlLocality';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import {
  isHomeDirPath,
  resolveCanonicalAbsolutePath,
  type CanonicalAbsolutePath,
} from '@/utils/path/expandHomeDirPath';

import { isWindowsAbsoluteWorkspacePathV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';

import {
  resolveSessionRuntimeSnapshot,
  SessionRuntimeDescriptorSelectionError,
  type ResolveSessionRuntimeSnapshotResult,
} from './resolveSessionRuntimeSnapshot';

/** Launch controls only: persisted Session identity and workspace stay authoritative. */
export type InactiveSessionResumeRuntimeOptions = Partial<Pick<SpawnSessionOptions,
  'permissionMode' | 'permissionModeUpdatedAt' | 'modelSelection' | 'resume' | 'environmentVariables'
  | 'profileId' | 'terminal' | 'windowsRemoteSessionLaunchMode' | 'windowsRemoteSessionConsole' | 'windowsTerminalWindowName'
  | 'agentModeId' | 'capabilitySelection' | 'connectedServices' | 'transcriptStorage' | 'runtimeDescriptorV1'
  | 'sessionConfigOptionOverrides' | 'sessionEncryptionMode'>>;

export type BuildInactiveSessionResumeSpawnOptionsParams = Readonly<{
  fallbackMachineId?: string | null;
  /** Ephemeral placement, supplied only after the caller proves Session locality. */
  executionMachineId?: string;
  sessionId: string;
  rawSession: unknown;
  metadata: Record<string, unknown>;
  incomingOptions?: InactiveSessionResumeRuntimeOptions;
  /** Folder explicitly chosen by the person after exact Session and Machine admission. */
  selectedWorkspaceDirectory?: string;
  initialTranscriptAfterSeq?: number;
  executionAuthorization?: import('@happier-dev/protocol').SpawnSessionExecutionAuthorization;
}>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

type PersistedDirectory = CanonicalAbsolutePath | Readonly<{ path: string; comparisonKey: null }>;

function resolveCanonicalPersistedDirectory(raw: string | null): PersistedDirectory | null {
  if (!raw) return null;
  // Home belongs to the effective native identity, which is selected later.
  if (isHomeDirPath(raw)) return { path: raw, comparisonKey: null };
  // The execution host checks whether a recorded workspace can be used.
  return resolveCanonicalAbsolutePath(raw) ?? (isWindowsAbsoluteWorkspacePathV1(raw)
    ? resolveCanonicalAbsolutePath(raw, { platform: 'win32' })
    : null);
}

function selectCanonicalPersistedDirectory(
  rawDirectory: PersistedDirectory | null,
  metadataDirectory: PersistedDirectory | null,
): string | null {
  if (
    rawDirectory
    && metadataDirectory
    && rawDirectory.comparisonKey !== null
    && metadataDirectory.comparisonKey !== null
    && rawDirectory.comparisonKey !== metadataDirectory.comparisonKey
  ) return null;
  if (!rawDirectory) return metadataDirectory?.path ?? null;
  if (!metadataDirectory) return rawDirectory.path;
  // An unresolved birth intent cannot contradict a runtime workspace. Use the
  // same metadata workspace precedence as ordinary existing-Session startup;
  // the native directory owner resolves any remaining home intent.
  if (rawDirectory.comparisonKey === null || metadataDirectory.comparisonKey === null) {
    return metadataDirectory.path;
  }

  // Windows can preserve different case spellings for one identity. Select a
  // stable preserved spelling independent of which persisted carrier supplied
  // it; never lowercase the execution path merely to obtain a comparison key.
  return rawDirectory.path <= metadataDirectory.path
    ? rawDirectory.path
    : metadataDirectory.path;
}

/**
 * Resolves the exact Agent this inactive Session must be resumed as.
 *
 * Identity precedence is owned by `resolveSessionMetadataAgentIdentity`: a
 * declared runtime/linked identity wins, then `flavor`, then exactly one flat
 * vendor resume key. Deriving it here from a union of every piece of evidence
 * would be a second decision-maker, and the union's unanimity rule made any
 * Session that had ever carried two flat resume keys permanently unresumable —
 * `REQ-STATE-01` allows at most one key on an active view, so a second key is
 * legacy residue, not a competing identity.
 *
 * Ambiguity still fails closed: several flat keys with no higher authority
 * resolve to no Agent rather than to the first Agent in catalog order.
 */
export function resolveSessionPersistedRuntimeIdentity(metadata: Record<string, unknown>): Readonly<{
  agentTarget?: NonNullable<SpawnSessionOptions['agentTarget']>;
  backendTarget?: NonNullable<SpawnSessionOptions['backendTarget']>;
  runtimeDescriptorV1?: SpawnSessionOptions['runtimeDescriptorV1'];
}> | null {
  const backendTarget = resolveBackendTargetFromSessionMetadata(metadata);
  const runtimeDescriptorV1 = readRuntimeDescriptorV1FromMetadata(metadata);
  const identity = resolveSessionMetadataAgentIdentity(metadata);

  const correspondence = SessionCreationCorrespondenceV1ReadSchema.safeParse(
    metadata.sessionCreationCorrespondenceV1,
  );
  const linked = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
  const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(metadata);

  // Creation correspondence is immutable provenance. Its qualified target can
  // still address the current Agent, but must not override a later cutover's
  // persisted target. Before the first native open publishes an Agent identity,
  // the admitted qualified birth target is already sufficient to retry it.
  if (agentTarget
    && (correspondence.success || linked.ok && linked.linkedSession.qualifiedIdentity
      || backendTarget?.sourceKind === 'configured')
    && !identity.ambiguousVendorResumeKeys) {
    return {
      agentTarget,
      ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
    };
  }

  if (!backendTarget) return null;

  if (backendTarget.sourceKind === 'configured') {
    const definitionId = backendTarget.configuredBackendId ?? backendTarget.backendId;
    const flavorBackendId = readLegacyConfiguredAcpBackendId(metadata.flavor);
    if (flavorBackendId !== null && flavorBackendId !== definitionId) return null;
    // The predecessor carrier has no contribution identity. Foreign Agent
    // evidence contradicts it rather than supplying a configured runtime.
    if (identity.agentId || identity.vendorResumeKeyAgentIds.length > 0 || runtimeDescriptorV1) return null;
  } else {
    if (!isCatalogAgentId(backendTarget.backendId)) return null;
    if (!identity.agentId || identity.agentId !== backendTarget.backendId) return null;
  }

  return {
    backendTarget,
    ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
  };
}

export function buildInactiveSessionResumeSpawnOptions(
  params: BuildInactiveSessionResumeSpawnOptionsParams,
): SpawnSessionOptions | null {
  return buildInactiveSessionResumeSnapshot(params)?.spawnOptions ?? null;
}

/** Canonical provider-neutral inactive-session snapshot composition. */
export function buildInactiveSessionResumeSnapshot(
  params: BuildInactiveSessionResumeSpawnOptionsParams,
): Pick<ResolveSessionRuntimeSnapshotResult, 'snapshot' | 'spawnOptions'> | null {
  const rawSession = params.rawSession && typeof params.rawSession === 'object' && !Array.isArray(params.rawSession)
    ? params.rawSession as Record<string, unknown>
    : {};
  const rawMachineId = readNonEmptyString(rawSession.machineId);
  const metadataMachineId = readNonEmptyString(params.metadata.machineId);
  if (rawMachineId && metadataMachineId && rawMachineId !== metadataMachineId) return null;
  const recordedMachineId = rawMachineId ?? metadataMachineId ?? readNonEmptyString(params.fallbackMachineId);
  const machineId = readNonEmptyString(params.executionMachineId) ?? recordedMachineId;
  const resolveDirectory = (candidatePath: unknown) => resolveCanonicalPersistedDirectory(resolveSessionMachineWorkspacePath({
    metadata: params.metadata, currentMachineId: machineId, candidatePath,
  }));
  const hasRowPath = readNonEmptyString(rawSession.path) !== null;
  const hasMetadataPath = readNonEmptyString(params.metadata.path) !== null;
  // A Machine mapping can recover a missing workspace, but a missing carrier
  // cannot use that fallback to contradict a recorded path on the other carrier.
  const rawDirectory = hasRowPath ? resolveDirectory(rawSession.path) : null;
  const metadataDirectory = hasMetadataPath || !hasRowPath ? resolveDirectory(params.metadata.path) : null;

  const rawCorrespondence = params.metadata.sessionCreationCorrespondenceV1;
  const parsedCorrespondence = SessionCreationCorrespondenceV1ReadSchema.safeParse(rawCorrespondence);
  if (rawCorrespondence !== undefined && !parsedCorrespondence.success) return null;
  const correspondence = parsedCorrespondence.success ? parsedCorrespondence.data : null;
  // No native identity has been published for a failed first open. Recover its
  // admitted initial choices, then let the ordinary snapshot owner arbitrate
  // newer persisted or explicitly authored intent. A later Agent cutover must
  // never inherit these original-Agent launch choices.
  const identityBasis = resolveSessionMetadataAgentIdentity(params.metadata).basis;
  const initialRecipe = identityBasis === 'none' || identityBasis === 'birth'
    ? correspondence?.recipe
    : undefined;
  const initialPermissionMode = initialRecipe?.requestedPermissionMode
    ? parsePermissionIntentAlias(initialRecipe.requestedPermissionMode)
    : null;
  if (initialRecipe?.requestedPermissionMode && !initialPermissionMode) return null;
  const createdAt = typeof rawSession.createdAt === 'number' && Number.isFinite(rawSession.createdAt)
    ? rawSession.createdAt : 0;

  const firstManagedBirth = params.selectedWorkspaceDirectory === undefined && !rawDirectory && !metadataDirectory
    && rawSession.runtimeActivityRevision === 0
    && initialRecipe?.execution.directory.kind === 'managed'
    && correspondence !== null;
  const persistedDirectory = firstManagedBirth
    ? createManagedSessionDirectories().prepareForCreation({ sessionCreationTag: correspondence.sessionCreationTag }).directory
    : selectCanonicalPersistedDirectory(rawDirectory, metadataDirectory);
  const runtimeIdentity = resolveSessionPersistedRuntimeIdentity(params.metadata);
  const directory = params.selectedWorkspaceDirectory ?? persistedDirectory;
  if (!directory || !machineId || !runtimeIdentity) return null;
  const directoryKind = firstManagedBirth
    ? 'managed'
    : params.selectedWorkspaceDirectory ? 'path' : readSessionDirectoryKind(params.metadata);

  let resolved: ResolveSessionRuntimeSnapshotResult;
  try {
    resolved = resolveSessionRuntimeSnapshot({
      incomingOptions: {
        existingSessionId: params.sessionId,
        machineId,
        directory,
        directoryKind,
        freshSessionCreation: firstManagedBirth || undefined,
        ...(initialRecipe?.modelSelection ? { modelSelection: initialRecipe.modelSelection } : {}),
        ...(initialRecipe?.checkoutCreationDraft ? { checkoutCreationDraft: initialRecipe.checkoutCreationDraft } : {}),
        ...(initialPermissionMode ? { permissionMode: initialPermissionMode,
          permissionModeUpdatedAt: initialRecipe?.configuration?.permissionIntent.updatedAtMs ?? createdAt } : {}),
        ...(correspondence
          ? {
              sessionCreationTag: correspondence.sessionCreationTag,
              sessionCreationCorrespondence: correspondence,
              ...(correspondence.recipe.profileId
                ? { profileId: correspondence.recipe.profileId }
                : {}),
              ...(correspondence.recipe.secretReferenceOverlay
                ? { secretReferenceOverlay: correspondence.recipe.secretReferenceOverlay }
                : {}),
            }
          : {}),
        ...(runtimeIdentity.agentTarget ? { agentTarget: runtimeIdentity.agentTarget } : {}),
        ...(runtimeIdentity.backendTarget ? { backendTarget: runtimeIdentity.backendTarget } : {}),
        ...(runtimeIdentity.runtimeDescriptorV1 ? { runtimeDescriptorV1: runtimeIdentity.runtimeDescriptorV1 } : {}),
        ...params.incomingOptions,
      },
      persistedMetadata: params.metadata,
    });
  } catch (error) {
    if (error instanceof SessionRuntimeDescriptorSelectionError) return null;
    throw error;
  }

  // Snapshot resolution intentionally excludes request-scoped controls from
  // durable tracked state. Reattach only this invocation's fresh controls.
  return {
    snapshot: resolved.snapshot,
    spawnOptions: {
      ...resolved.spawnOptions,
      ...(params.selectedWorkspaceDirectory ? { directoryKind, approvedNewDirectoryCreation: false,
        attachMetadataIdentityPolicy: 'replace_with_runtime_identity' } : {}),
      ...(firstManagedBirth ? { freshSessionCreation: true, attachMetadataIdentityPolicy: 'replace_with_runtime_identity' } : {}),
      ...(typeof params.initialTranscriptAfterSeq === 'number'
        && Number.isSafeInteger(params.initialTranscriptAfterSeq)
        && params.initialTranscriptAfterSeq >= 0
        ? { initialTranscriptAfterSeq: params.initialTranscriptAfterSeq }
        : {}),
      ...(params.executionAuthorization ? { executionAuthorization: params.executionAuthorization } : {}),
    },
  };
}
