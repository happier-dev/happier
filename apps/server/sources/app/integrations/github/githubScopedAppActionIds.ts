import {
    GITHUB_APP_BROKER_ACTIONS_V1, GITHUB_APP_BROKER_SERVICE_V1, GITHUB_APP_MANIFEST_BROKER_MODE_V1,
} from '@happier-dev/protocol/identity/githubApps';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

export const GITHUB_MANAGED_APP_BROKER_PLUGIN_ID = GITHUB_APP_BROKER_SERVICE_V1.pluginId;
export const GITHUB_MANAGED_APP_BROKER_OAUTH = {
    [GITHUB_APP_BROKER_SERVICE_V1.localId]: [GITHUB_APP_MANIFEST_BROKER_MODE_V1],
} as const;

/** Only the repository token is a write. A sign-in is read through its own hosted mode. */
export const GITHUB_MANAGED_APP_BROKER_OPERATIONS: Readonly<Record<string, 'read' | 'write'>> = Object.fromEntries(
    Object.values(GITHUB_APP_BROKER_ACTIONS_V1).map(actionId => [
        parseQualifiedPluginActionId(actionId)!.localId,
        actionId === GITHUB_APP_BROKER_ACTIONS_V1.repositoryCredential ? 'write' : 'read',
    ]),
);
