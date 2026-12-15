import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';

export const pluginIdentity = { id: VERCEL_DEPLOYMENT_PLUGIN_ID_V1, version: '0.0.0', displayName: 'Vercel deployments' } as const;
export const runtimeTargetId = 'runtime';

// Vercel client getPollingDelay starts at one second.
export const vercelDeploymentStatusIntervalMs = 1000;
