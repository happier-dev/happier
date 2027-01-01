import { isReleasedGeminiAutomaticModelId } from '@happier-dev/protocol/providers/model-selection';
import { sessionUsesCloudRuntime } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

import { getAgentCore } from '@/agents/catalog/catalog';
import type { ExistingSessionAuthoringSnapshotSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { ModelMode, PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { SessionAuthoringSnapshot } from '@/sync/domains/sessionAuthoring/sessionAuthoringSnapshot';
import { readSessionModelsState } from '@/sync/domains/sessionControl/readSessionControlMetadata';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

export type SessionComposerState = Readonly<{
    agentId: string | null;
    machineName: string | null;
    permissionMode: PermissionMode;
    modelMode: ModelMode;
    profileId: string | null;
    currentPath: string;
}>;

export function resolveSessionComposerState(params: Readonly<{
    snapshot: Pick<SessionAuthoringSnapshot, 'agentId' | 'permissionMode' | 'modelId' | 'modelUpdatedAt' | 'profileId' | 'directory'>;
    session: ExistingSessionAuthoringSnapshotSession;
    fallbackAgentId?: string | null;
    permissionModeOverride?: PermissionMode | null;
    modelModeOverride?: ModelMode | null;
    profileIdOverride?: string | null;
    currentPathOverride?: string | null;
}>): SessionComposerState {
    const agentId = typeof params.snapshot.agentId === 'string' && params.snapshot.agentId.trim().length > 0
        ? params.snapshot.agentId
        : (params.fallbackAgentId ?? null);
    const metadata = readSessionOwnerMetadataView(params.session);
    const machineNameCandidate = metadata?.displayName
        || metadata?.host
        || metadata?.machineId
        || null;
    // A frame receives only its granted controls, never a complete owner view.
    const bounded = metadata === null ? params.session.composerOptionsInput : undefined;
    const boundedLegacyModelId = bounded?.modelOverrideV1?.modelId;
    const presentationAgentId = boundedLegacyModelId == null ? null : readSessionPresentationAgentId(params.session);
    const boundedLegacyIsAutomatic = presentationAgentId != null
        && isReleasedGeminiAutomaticModelId(boundedLegacyModelId, { kind: 'backend', backendId: presentationAgentId });
    const boundedModelId = bounded?.modelSelectionIntentV2?.ref.modelId ?? (bounded?.modelSelectionIntentV1
        ? bounded.modelSelectionIntentV1.selection?.modelId ?? 'default'
        : (boundedLegacyIsAutomatic ? 'default' : boundedLegacyModelId)
            ?? readSessionModelsState(bounded)?.currentModelId);
    const modelMode = params.modelModeOverride
        ?? boundedModelId
        ?? params.snapshot.modelId
        ?? (params.snapshot.modelUpdatedAt != null ? 'default' : null)
        ?? (agentId && !sessionUsesCloudRuntime(metadata) ? getAgentCore(agentId)?.model?.defaultMode : null)
        ?? 'default';

    return {
        agentId,
        machineName: typeof machineNameCandidate === 'string' ? machineNameCandidate : null,
        permissionMode: params.permissionModeOverride
            ?? (params.snapshot.permissionMode ?? 'default') as PermissionMode,
        modelMode,
        profileId: params.profileIdOverride ?? params.snapshot.profileId ?? null,
        currentPath: params.currentPathOverride ?? params.snapshot.directory,
    };
}
