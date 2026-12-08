import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_DESCRIBE_ACTION_ID_V1, isDatabaseActionIdV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { databaseActionMetadata } from '@happier-dev/protocol/actions/databaseActionMetadata';
import { projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';
import { DATABASE_CONNECTION_RESOURCE_ID_V1 } from '@happier-dev/protocol/databases/databaseResourceIdentityV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginUiHostApiSurfaceTargetV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

export type EnvironmentDatabaseSurfaceTarget = Extract<PluginUiHostApiSurfaceTargetV1, { kind: 'deploymentEnvironment' }>;

/** The mount supplies an address. Home alone admits the requester and the selected Link. */
export function resolveEnvironmentDatabaseSurfaceActionTarget(
    target: EnvironmentDatabaseSurfaceTarget | undefined,
    action: PluginContributionIdentityV1,
    input: unknown,
    intent: 'pageRead' | 'pressedControl',
) {
    if (!target) return undefined;
    if (intent === 'pageRead') {
        // Only declarations that are always safe reads can supply page data. SQL and effects use Action.Control.
        const id = formatQualifiedPluginActionId(action);
        if (!isDatabaseActionIdV1(id)) return undefined;
        const declaration = databaseActionMetadata[id];
        if (declaration.dangerLevel !== 'safe' || declaration.readOnly !== true) return undefined;
    }
    const admission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, { action, input });
    const environment = admission && ('databaseTarget' in admission ? admission.databaseTarget.environment
        : 'databaseEnvironment' in admission ? admission.databaseEnvironment : undefined);
    if (!environment || environment.environmentId !== target.environmentId
        || environment.projectSourceId !== target.projectSourceId
        || !areServerProfileIdentifiersEquivalent(environment.serverId, target.serverId)) return undefined;
    return { kind: 'machine' as const, machineId: target.controllerMachineId };
}

/** Only the bound Environment's describe can borrow Home admission for this Resource. */
export function bindEnvironmentDatabaseSurfaceResource(
    target: EnvironmentDatabaseSurfaceTarget,
    mountInstanceKey: string,
    localId: string,
    input: PluginUiJsonValueV1 | undefined,
) {
    if (input === undefined || localId !== DATABASE_CONNECTION_RESOURCE_ID_V1
        || !resolveEnvironmentDatabaseSurfaceActionTarget(target,
            parseQualifiedPluginActionId(DATABASE_DESCRIBE_ACTION_ID_V1)!, input, 'pageRead')) {
        throw new PluginError({ code: 'plugin_resource_not_found' });
    }
    return { kind: 'surface' as const, mountInstanceKey, launchInput: input };
}
