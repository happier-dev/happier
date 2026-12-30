import { projectAgentSessionConfigurationFromMetadataSnapshot } from '@happier-dev/agent-session-host/nativeSessionConfiguration';
import {
    readAcpSessionModeIntentFromMetadata,
    resolvePermissionIntentFromSessionMetadata,
    resolveSessionModelSelectionFromMetadata,
} from '@happier-dev/agents/session/state/metadataReaders';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { readSessionModelSelectionProviderConnectionId, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { projectAdmittedSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import type { readAdmittedHomeCloudOwnerMetadata } from './homeCloudOwnerMetadata';

type SelectModel = (sessionModel: SessionModelSelection | null) => SessionModelSelection | null;

/** Build native Open input from the admitted Session, including on its first Open after birth. */
export function projectHomeCloudOpenConfiguration(
    admitted: Awaited<ReturnType<typeof readAdmittedHomeCloudOwnerMetadata>>,
    identity: PluginContributionIdentityV1,
    supportsCloudModelSelection: boolean,
    selectModel?: SelectModel,
) {
    const metadata = projectAdmittedSessionOwnerCompatibilityViewV1({
        sharedMetadata: admitted.admittedSharedMetadata,
        ownerMetadata: admitted.ownerEnvelope.v,
    });
    return projectHomeCloudRuntimeConfiguration(metadata, identity, supportsCloudModelSelection, selectModel);
}

export function projectHomeCloudRuntimeConfiguration(
    metadata: Readonly<Record<string, unknown>>,
    identity: PluginContributionIdentityV1,
    supportsCloudModelSelection: boolean,
    selectModel?: SelectModel,
) {
    const sessionModel = supportsCloudModelSelection
        ? resolveSessionModelSelectionFromMetadata(metadata, buildBackendTargetKeyV2({ kind: 'agent', identity }))
        : null;
    const model = selectModel ? selectModel(sessionModel) : sessionModel;
    const mode = readAcpSessionModeIntentFromMetadata(metadata);
    const permission = resolvePermissionIntentFromSessionMetadata(metadata);
    const configuration = projectAgentSessionConfigurationFromMetadataSnapshot({
        metadata,
        modelSelection: model ? { ...model.ref, providerConnectionId: readSessionModelSelectionProviderConnectionId(model) } : null,
        includeMetadataConfigurationOptions: model !== null && model.ref.modelId === sessionModel?.ref.modelId,
        mode: { value: mode?.modeId ?? null, updatedAtMs: mode?.updatedAt ?? 0 },
        model: model ? { value: model.ref.modelId, updatedAtMs: model.updatedAt, selectionSource: 'explicit' }
            : { value: null, updatedAtMs: 0 },
        permissionIntent: { value: permission?.intent ?? null, updatedAtMs: permission?.updatedAt ?? 0 },
        allowedTools: metadata.allowedTools,
        unlistedTools: metadata.unlistedTools,
        workspaceWrites: readSessionWorkspaceWritesV1(metadata),
        nativeSandbox: metadata.nativeSandbox,
    });
    return { ...configuration, modelRef: model?.ref ?? 'automatic' as const };
}
