import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeepStrictEqual } from 'node:util';
import { projectDeploymentRepositoryBuildSelectionV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentEnvironmentDetailV1, DeploymentSourceIntentV1 } from '@happier-dev/deployments/contracts/v1';
import { requireOpenedDeploymentEnvironmentForHost } from './readEnvironmentForHost';

export function matchesDeploymentRepositoryBuildSelection(
    definition: Extract<NonNullable<DeploymentEnvironmentDetailV1['content']>['definition'], { kind: 'repository' }>,
    intent: Extract<DeploymentSourceIntentV1, { kind: 'repository' }>,
): boolean {
    const saved = projectDeploymentRepositoryBuildSelectionV1(definition);
    return isDeepStrictEqual(intent.railpack, saved.railpack) && isDeepStrictEqual(intent.compose, saved.compose);
}

export function matchesDeploymentFolderDefinition(
    definition: Extract<NonNullable<DeploymentEnvironmentDetailV1['content']>['definition'], { kind: 'folder' }>,
    intent: Extract<DeploymentSourceIntentV1, { kind: 'folder' }>,
): boolean {
    const authored = {
        kind: intent.kind,
        workspaceId: intent.workspaceId,
        ...(intent.compose === undefined ? {} : { compose: intent.compose }),
        ...(intent.includeEnvFiles === undefined ? {} : { includeEnvFiles: intent.includeEnvFiles }),
    };
    // Saved copies are read from the Environment when it deploys; a captured folder doesn't carry them.
    const { copiesPerComputer: _copies, ...selection } = definition;
    return isDeepStrictEqual(authored, selection);
}

/** Placement and row versions may advance without changing the exact definition.
 * Retained recovery uses its receipt proof rather than today's editor content. */
export function admitDeploymentSourceIntent(environment: Pick<DeploymentEnvironmentDetailV1, 'content'>, intent: DeploymentSourceIntentV1): void {
    const definition = requireOpenedDeploymentEnvironmentForHost(environment).content.definition;
    if (intent.kind === 'folder' && definition.kind === 'folder' && matchesDeploymentFolderDefinition(definition, intent)) return;
    if (intent.kind === 'repository' && definition.kind === 'repository' && matchesDeploymentRepositoryBuildSelection(definition, intent)) return;
    if (intent.kind === 'stored' && isDeepStrictEqual(intent, definition)) return;
    throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' });
}
