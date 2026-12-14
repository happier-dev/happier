import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeepStrictEqual } from 'node:util';
import { projectDeploymentRailpackComposeSelectionV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { DeploymentEnvironmentDetailV1, DeploymentSourceIntentV1 } from '@happier-dev/deployments/contracts/v1';
import { requireOpenedDeploymentEnvironmentForHost } from './readEnvironmentForHost';

export function matchesDeploymentRepositoryBuildSelection(
    definition: Extract<NonNullable<DeploymentEnvironmentDetailV1['content']>['definition'], { kind: 'repository' }>,
    intent: Extract<DeploymentSourceIntentV1, { kind: 'repository' }>,
): boolean {
    return isDeepStrictEqual(intent.railpack, definition.railpack)
        && isDeepStrictEqual(intent.compose, definition.railpack === undefined
            ? definition.compose : projectDeploymentRailpackComposeSelectionV1());
}

/** Placement and row versions may advance without changing the exact definition.
 * Retained recovery uses its receipt proof rather than today's editor content. */
export function admitDeploymentSourceIntent(environment: Pick<DeploymentEnvironmentDetailV1, 'content'>, intent: DeploymentSourceIntentV1): void {
    const definition = requireOpenedDeploymentEnvironmentForHost(environment).content.definition;
    const authored = intent.kind === 'folder'
        ? { kind: intent.kind, workspaceId: intent.workspaceId,
            ...(intent.compose === undefined ? {} : { compose: intent.compose }),
            ...(intent.includeEnvFiles === undefined ? {} : { includeEnvFiles: intent.includeEnvFiles }) }
        : intent;
    if (intent.kind !== definition.kind || (intent.kind === 'repository' && definition.kind === 'repository'
        ? !matchesDeploymentRepositoryBuildSelection(definition, intent)
        : !isDeepStrictEqual(authored, definition))) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' });
    }
}
