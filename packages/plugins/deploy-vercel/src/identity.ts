import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';

export const pluginIdentity = { id: VERCEL_DEPLOYMENT_PLUGIN_ID_V1, version: '0.0.0', displayName: 'Vercel deployments' } as const;
export const runtimeTargetId = 'runtime';

// https://github.com/vercel/vercel/blob/main/packages/client/src/utils/get-polling-delay.ts
export const vercelDeploymentStatusIntervalMs = 1000;

export function readVercelDeploymentStatusIntervalMs(elapsedMs: number): number {
    if (elapsedMs <= 15_000) return vercelDeploymentStatusIntervalMs;
    if (elapsedMs <= 60_000) return 5_000;
    if (elapsedMs <= 300_000) return 15_000;
    return 30_000;
}
