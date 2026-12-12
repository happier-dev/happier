import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';

export const hostedApiDeploymentTargets = {
    [`${VERCEL_DEPLOYMENT_PLUGIN_ID_V1}/vercel`]: {
        origin: 'https://api.vercel.com', purpose: 'deploy.manage',
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-vercel/hosted').then(module => ({
            run: module.runVercelHostedDeployment, readOptions: module.readVercelHostedTargetOptions,
        })),
    },
    'happier.deploy.railway/railway': {
        origin: 'https://backboard.railway.com', purpose: 'cloud-api',
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-railway/hosted').then(module => ({
            run: module.runRailwayHostedDeployment, readOptions: module.readRailwayHostedTargetOptions,
        })),
    },
    'happier.deploy.cloudflare/cloudflare-pages': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'pages', inspectActionId: 'pages-inspect',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => ({
            run: module.runCloudflarePagesHostedDeployment, readOptions: module.readCloudflarePagesHostedTargetOptions,
        })),
    },
    'happier.deploy.cloudflare/cloudflare-workers': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'workers', inspectActionId: 'workers-inspect',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => ({
            run: module.runCloudflareWorkersHostedDeployment, readOptions: module.readCloudflareWorkersHostedTargetOptions,
        })),
    },
};

export type HostedApiDeploymentTargetKey = keyof typeof hostedApiDeploymentTargets;

export function readHostedApiDeploymentTargetKey(pluginId: string | null, targetKind: string): HostedApiDeploymentTargetKey | null {
    const key = `${pluginId}/${targetKind}`;
    return Object.hasOwn(hostedApiDeploymentTargets, key) ? key as HostedApiDeploymentTargetKey : null;
}
