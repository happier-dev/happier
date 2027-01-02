import { projectSessionRuntimeConfigOptions, projectSessionRuntimeModes } from '@happier-dev/agent-session-host/sessionControlsMetadata';
import type { NativeSessionOperations } from '@happier-dev/agent-session-host/nativeSessionOperationTypes';
import type { AgentSessionModelsSource, AgentSessionModesSource } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionAgentControlCatalogReadResponseV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { projectRuntimeModel, readObservedRuntimeModelId } from './sessionRuntimeModelsPublisher';

export function readRunningAgentControlCatalog(agentId: string, runtime: Readonly<{
    models?: AgentSessionModelsSource;
    modes?: AgentSessionModesSource;
    readConfigOptions?: NativeSessionOperations['readConfigOptions'];
}>): SessionAgentControlCatalogReadResponseV1 {
    const models = runtime.models?.read();
    const currentModelId = readObservedRuntimeModelId(models);
    const modes = runtime.modes?.read();
    const sessionModesV2 = modes && projectSessionRuntimeModes({ agentId, snapshot: modes });
    const options = runtime.readConfigOptions?.();
    if (!(currentModelId && models?.models) && !sessionModesV2 && !options) return null;
    return {
        ...(currentModelId && models?.models ? { sessionModelsV1: {
            v: 1,
            agentId,
            updatedAt: models.observedAt ?? 0,
            currentModelId,
            availableModels: models.models.map(projectRuntimeModel),
            ...(models.currentModel ? { currentModel: projectRuntimeModel(models.currentModel) } : {}),
        } } : {}),
        ...(sessionModesV2 ? { sessionModesV2 } : {}),
        ...(options ? { sessionConfigOptionsV1: projectSessionRuntimeConfigOptions(agentId, options, 0) } : {}),
    };
}
