import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

export const GITHUB_MANAGED_APP_BROKER_PLUGIN_ID = GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId;
export const GITHUB_MANAGED_APP_BROKER_SERVICE = { pluginId: GITHUB_MANAGED_APP_BROKER_PLUGIN_ID, localId: 'managed-app' } as const;
export const GITHUB_MANAGED_APP_BROKER_MODE = 'githubApp';
export const GITHUB_MANAGED_APP_MANIFEST_BROKER_MODE = 'githubAppManifest';
export const GITHUB_MANAGED_APP_BROKER_OAUTH = {
    [GITHUB_MANAGED_APP_BROKER_SERVICE.localId]: [GITHUB_MANAGED_APP_MANIFEST_BROKER_MODE],
} as const;

export const GITHUB_MANAGED_APP_BROKER_OPERATIONS = {
    'managed-app/verify-installation': 'read',
    'managed-app/directory': 'read',
    'managed-app/membership': 'read',
    'managed-app/repository-credential': 'write',
} as const;

export function githubManagedAppBrokerActionId(id: keyof typeof GITHUB_MANAGED_APP_BROKER_OPERATIONS) {
    return formatQualifiedPluginActionId({ pluginId: GITHUB_MANAGED_APP_BROKER_PLUGIN_ID, localId: id });
}
