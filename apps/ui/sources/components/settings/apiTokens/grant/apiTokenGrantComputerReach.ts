import { ACTION_ID_FAMILIES_V1, isClientCommandOrFileActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSurfaceKey } from '@happier-dev/protocol/actions/actionSettings';
import { findActionSpec, isActionSpecSurfacedOn, listActionSpecsForSurface, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { hasAgentMachineDriveActionV1, isAgentStartActionV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { isBuiltInReadOnlyProfileActionAllowedV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { isApiTokenGrantActionAllowedV1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

/** A key calls through the API; an assistant's connection through MCP. */
export type ApiTokenGrantAudience = 'api' | 'mcp';

export function resolveApiTokenGrantAudience(grant: Pick<ApiTokenGrantV1, 'oauth'>): ApiTokenGrantAudience {
    return grant.oauth ? 'mcp' : 'api';
}

/** Unknown when the grant inherits Account rules or an allowed capability cannot be resolved. */
export type ApiTokenGrantComputerReach = 'reaches' | 'none' | 'unknown';

/**
 * Whether an Action runs commands or reads files on a computer, from the catalog's own facts: it starts or drives work
 * on a Machine (the Agent Machine limit's owner), returns that computer's files, clipboard or screen, or is one of the
 * open app's command and file Actions, or saves executable Machine configuration. Whatever Read only admits doesn't count.
 */
function reachesComputer(spec: ActionSpec): boolean {
    const { id: actionId } = spec;
    if (isBuiltInReadOnlyProfileActionAllowedV1(actionId)) return false;
    if (spec.agentMachineReach === 'configures') return true;
    return isAgentStartActionV1(actionId) || hasAgentMachineDriveActionV1(actionId) || isClientCommandOrFileActionId(actionId)
        || (spec.executionPlacement !== 'account' && spec.returnsContent !== undefined && spec.returnsContent !== 'none');
}

/** Reads the materialized grant for the credential's own surface. */
export function readApiTokenGrantComputerReach(
    grant: ApiTokenGrantV1,
    audience: ActionSurfaceKey = resolveApiTokenGrantAudience(grant),
): ApiTokenGrantComputerReach {
    const { actions, approvalProfile } = grant;
    if (approvalProfile?.profileId === READ_ONLY_APPROVAL_PROFILE_ID) return 'none';
    if (actions === null) {
        if (approvalProfile) return 'unknown';
        if (!grant.actionPolicy) return 'reaches';
        return listActionSpecsForSurface(audience).some(spec =>
            reachesComputer(spec) && isApiTokenGrantActionAllowedV1(grant, spec.id, undefined, undefined, audience),
        ) ? 'reaches' : 'unknown';
    }

    // A selected family also admits future members. A qualified Action's capability can depend on the Machine's catalog.
    let unresolved = actions.families.length > 0;
    const ids = [...actions.ids, ...actions.families.flatMap<string>(family => ACTION_ID_FAMILIES_V1[family])];
    for (const id of ids) {
        if (!isApiTokenGrantActionAllowedV1(grant, id, undefined, undefined, audience)) continue;
        const spec = findActionSpec(id);
        if (!spec) {
            unresolved = true;
        } else if (isActionSpecSurfacedOn(spec, audience) && reachesComputer(spec)) {
            return 'reaches';
        }
    }
    return unresolved ? 'unknown' : 'none';
}
