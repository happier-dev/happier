import { evaluatePermissionResponseAuthorityV1 } from '@happier-dev/agents/permissions';
import type { SessionPermissionDecisionActorV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { resolveCanonicalToolNameAliasV2 } from '@happier-dev/protocol/tools/v2/aliases';

import type { PermissionResult } from './BasePermissionHandler';

export function mayCarryPermissionModeAfterPlan(
    response: Pick<PermissionResult, 'mode' | 'updatedPermissions'>,
    actor: SessionPermissionDecisionActorV1 | undefined,
): boolean {
    return response.mode === undefined && response.updatedPermissions === undefined
        && evaluatePermissionResponseAuthorityV1({
            response,
            nativeScope: 'localPersistent',
            relationship: actor?.kind === 'accountUser' ? actor.relationship : undefined,
        }).allowed;
}

export function isNativePlanExit(toolName: string): boolean {
    const name = toolName.trim();
    return name.toLowerCase() === 'exitplanmode' || resolveCanonicalToolNameAliasV2(name, undefined) === 'ExitPlanMode';
}
