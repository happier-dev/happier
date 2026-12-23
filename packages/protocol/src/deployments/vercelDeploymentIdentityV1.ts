export const VERCEL_DEPLOYMENT_PLUGIN_ID_V1 = 'happier.deploy.vercel';
export const VERCEL_DEPLOYMENT_TARGET_KEY_V1 = `${VERCEL_DEPLOYMENT_PLUGIN_ID_V1}/vercel` as const;

export const VERCEL_DEPLOYMENT_HOSTED_HTTP_SCOPE_V1 = { origin: 'https://api.vercel.com', purpose: 'deploy.manage' } as const;

/** Hosted deploy and rollback for this target use the Account's private Broker custody. */
export function requiresPrivateBrokerDeploymentCustodyV1(pluginId: string | null, targetKind: string): boolean {
    return pluginId === VERCEL_DEPLOYMENT_PLUGIN_ID_V1 && targetKind === 'vercel';
}
