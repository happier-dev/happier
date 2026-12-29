import { resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { SESSION_MODEL_CHOICE_BY_OWNER_V1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { projectReleasedConfiguredAcpNativeResumeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { BackendTargetRefV2, PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';

import {
    isBundledAgentId,
    resolveBundledAgentIdFromContributionIdentity,
    type AgentId,
} from '@/agents/catalog/catalog';
import { isLegacyCompatAgentType } from '@/agents/backendCatalog/legacyCompatAgents';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';

export type ResolvedSessionActionDefaultBackend = Readonly<{
  /** Current Agent identity used by fork/replay/Run and ordinary resume. */
  agentTarget: AgentExecutionTargetV1 | null;
  /** Released configured-ACP compatibility; never an Agent identity. */
  backendTarget: BackendTargetRefV2 | null;
  defaultAgentId: string | null;
  /** Legacy presentation spelling retained while consumers move to `defaultAgentId`. */
  defaultBackendId: string | null;
  displayAgentType: AgentId | null;
}>;

export function resolveSessionActionDefaultTarget(
  resolved: ResolvedSessionActionDefaultBackend | null | undefined,
): PersistedBackendTargetRefV2 | null {
  return resolved?.agentTarget ?? resolved?.backendTarget ?? null;
}

export function resolveSessionModelActionTarget(
  session: Pick<Session, 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'access' | 'accessLevel'>,
  scopedModelActionGranted = false,
): PersistedBackendTargetRefV2 | typeof SESSION_MODEL_CHOICE_BY_OWNER_V1 | null {
  const target = resolveSessionActionDefaultTarget(resolveSessionActionDefaultBackend({ session }));
  if (session.metadata == null || !isSessionAccessRecipient(session.access, session.accessLevel)) return target;

  // A granted embed invokes its token-scoped model Action without the owner's Agent target.
  // The shared gateway bit still tells that frame when it cannot change the model.
  const gatewayOwnerChooses = session.metadataLayoutVersion === 1
    && 'modelChoiceByOwner' in session.metadata && session.metadata.modelChoiceByOwner === true;
  return gatewayOwnerChooses || (!scopedModelActionGranted && target === null)
    ? SESSION_MODEL_CHOICE_BY_OWNER_V1
    : target;
}

export function resolveSessionActionDefaultTargetKey(
  resolved: ResolvedSessionActionDefaultBackend | null | undefined,
): string | null {
  // A presentation id is not an execution selection, especially while the
  // private definition/correspondence is still hydrating.
  return readBackendTargetKeyV2(resolveSessionActionDefaultTarget(resolved));
}

function normalizeEnabledAgentIds(enabledAgentIds: readonly AgentId[] | null | undefined): readonly AgentId[] {
  return Array.isArray(enabledAgentIds) ? enabledAgentIds.filter((value): value is AgentId => typeof value === 'string' && value.trim().length > 0) : [];
}

function readRawMetadataAgent(metadata: unknown): string | null {
  const record = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : null;
  const sessionAgent = typeof record?.agent === 'string' ? record.agent.trim() : '';
  return sessionAgent.length > 0 ? sessionAgent : null;
}

function resolveDefaultBuiltInAgentId(params: Readonly<{
  metadata: unknown;
  enabledAgentIds: readonly AgentId[];
  fallbackAgentId?: AgentId | null;
}>): AgentId | null {
  const sessionAgent = readRawMetadataAgent(params.metadata);
  if (sessionAgent && isBundledAgentId(sessionAgent) && (params.enabledAgentIds.length === 0 || params.enabledAgentIds.includes(sessionAgent))) {
    return sessionAgent;
  }

  const metadata = params.metadata && typeof params.metadata === 'object' && !Array.isArray(params.metadata)
    ? (params.metadata as Record<string, unknown>)
    : null;
  const metadataAgentId = resolveAgentIdFromSessionMetadata(metadata);
  if (metadataAgentId && isBundledAgentId(metadataAgentId) && (params.enabledAgentIds.length === 0 || params.enabledAgentIds.includes(metadataAgentId))) {
    return metadataAgentId;
  }

  const fallbackAgentId = typeof params.fallbackAgentId === 'string' && params.fallbackAgentId.trim().length > 0
    ? params.fallbackAgentId
    : null;
  if (fallbackAgentId && (params.enabledAgentIds.length === 0 || params.enabledAgentIds.includes(fallbackAgentId))) {
    return fallbackAgentId;
  }

  return null;
}

function resolveDefaultBackendId(params: Readonly<{
  metadata: unknown;
  defaultBuiltInAgentId: AgentId | null;
  configuredBackendId: string | null;
}>): string | null {
  const sessionAgent = readRawMetadataAgent(params.metadata);
  if (sessionAgent && !(params.configuredBackendId && isLegacyCompatAgentType(sessionAgent))) {
    return sessionAgent;
  }
  return params.defaultBuiltInAgentId ?? null;
}

function resolveDisplayAgentType(params: Readonly<{
  defaultAgentId: AgentId | null;
}>): AgentId | null {
  return params.defaultAgentId;
}


export function resolveSessionActionDefaultBackend(params: Readonly<{
  session: Pick<Session, 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView'> | null | undefined;
  enabledAgentIds?: readonly AgentId[] | null;
  fallbackAgentId?: AgentId | null;
}>): ResolvedSessionActionDefaultBackend | null {
  const storedMetadata = params.session ? readSessionOwnerMetadataView(params.session) : null;
  const released = projectReleasedConfiguredAcpNativeResumeV1(storedMetadata);
  const metadata = released?.ok
    ? { ...storedMetadata, runtimeDescriptorV1: released.runtimeDescriptorV1 }
    : storedMetadata;
  const enabledAgentIds = normalizeEnabledAgentIds(params.enabledAgentIds);
  const configuredBackend = readAcpConfiguredBackendV1FromMetadata(metadata);
  const defaultBuiltInAgentId = resolveDefaultBuiltInAgentId({
    metadata,
    enabledAgentIds,
    fallbackAgentId: params.fallbackAgentId ?? null,
  });
  const defaultBackendId = resolveDefaultBackendId({
    metadata,
    defaultBuiltInAgentId,
    configuredBackendId: configuredBackend?.backendId ?? null,
  });
  const metadataAgentId = resolveAgentIdFromSessionMetadata(metadata);
  const linked = resolveLinkedExternalSessionMetadataV1(metadata, 'stored');
  const resolvedAgentId = metadataAgentId
    ?? (linked.ok ? linked.linkedSession.agentId : null)
    ?? defaultBuiltInAgentId;
  const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(metadata, resolvedAgentId);
  const defaultAgentId = resolvedAgentId
    ?? (agentTarget ? resolveBundledAgentIdFromContributionIdentity(agentTarget.identity) : null);
  const displayAgentType = resolveDisplayAgentType({
    defaultAgentId,
  });

  // Compatibility for Sessions whose configured carrier predates current Agent identity.
  if (configuredBackend?.backendId && !metadataAgentId) {
    return {
      agentTarget: null,
      backendTarget: {
        kind: 'backend',
        backendId: configuredBackend.backendId,
        configuredBackendId: configuredBackend.backendId,
        sourceKind: 'configured',
      },
      defaultAgentId: null,
      defaultBackendId,
      displayAgentType,
    };
  }

  if (!agentTarget) return null;
  return {
    agentTarget,
    backendTarget: null,
    defaultAgentId: defaultAgentId ?? defaultBackendId,
    defaultBackendId: defaultAgentId ?? defaultBackendId,
    displayAgentType,
  };
}
