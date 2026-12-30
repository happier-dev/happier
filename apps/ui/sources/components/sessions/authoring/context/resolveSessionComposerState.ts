import { sessionUsesCloudRuntime } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

import { getAgentCore } from '@/agents/catalog/catalog';
import type { ExistingSessionAuthoringSnapshotSession } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { ModelMode, PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { SessionAuthoringSnapshot } from '@/sync/domains/sessionAuthoring/sessionAuthoringSnapshot';
import { readSessionModelsState } from '@/sync/domains/sessionControl/readSessionControlMetadata';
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
    snapshot: Pick<SessionAuthoringSnapshot, 'agentId' | 'permissionMode' | 'modelId' | 'profileId' | 'directory'>;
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
    const boundedModelId = bounded?.modelSelectionIntentV2?.ref.modelId ?? (bounded?.modelSelectionIntentV1
        ? bounded.modelSelectionIntentV1.selection?.modelId ?? 'default'
        : bounded?.modelOverrideV1?.modelId ?? readSessionModelsState(bounded)?.currentModelId);
    const modelMode = params.modelModeOverride
        ?? boundedModelId
        ?? params.snapshot.modelId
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
