import { readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { isAccountCurrentnessEntityIdV1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { homeAccountChangeAffectsArtifactKinds } from '@/sync/runtime/orchestration/changesPlanner';
import { isArtifactWakeAwaitingClassifiedFeed, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';

/** One routing projection from Home socket wakes to deployment reads. */
export function readDeploymentHomeWake(event: HomeAccountChangeEvent) {
    if (event.changeKinds?.includes('artifact') && !isArtifactWakeAwaitingClassifiedFeed(event)
        && homeAccountChangeAffectsArtifactKinds(event, [DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1])) return 'all';
    if (event.changeKinds && !event.changeKinds.includes('account')) return null;
    if (!event.entityIds || event.entityIds.some(id => isAccountCurrentnessEntityIdV1(id)
        || id === PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 || id === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1)) return 'all';
    return event.entityIds.flatMap(entityId => {
        const hint = readDeploymentAccountChangeV1({ kind: 'account', entityId });
        if (!hint) return [];
        const revision = hint.deploymentId === undefined ? undefined : event.entityRevisions?.[entityId];
        return [revision === undefined ? hint : { ...hint, revision }];
    });
}
