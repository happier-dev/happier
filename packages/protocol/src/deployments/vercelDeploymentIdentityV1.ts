export const VERCEL_DEPLOYMENT_PLUGIN_ID_V1 = 'happier.deploy.vercel';

/** Hosted deploy and rollback for this target use the Account's private Broker custody. */
export function requiresPrivateBrokerDeploymentCustodyV1(pluginId: string | null, targetKind: string): boolean {
    return pluginId === VERCEL_DEPLOYMENT_PLUGIN_ID_V1 && targetKind === 'vercel';
}
