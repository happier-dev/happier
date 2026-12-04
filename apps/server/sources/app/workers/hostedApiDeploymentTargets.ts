export const hostedApiDeploymentTargets = {
    'happier.deploy.vercel/vercel': {
        origin: 'https://api.vercel.com', purpose: 'deploy.manage',
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-vercel/hosted').then(module => module.runVercelHostedDeployment),
    },
    'happier.deploy.railway/railway': {
        origin: 'https://backboard.railway.com', purpose: 'cloud-api',
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-railway/hosted').then(module => module.runRailwayHostedDeployment),
    },
    'happier.deploy.cloudflare/cloudflare-pages': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'pages', inspectActionId: 'pages-inspect',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => module.runCloudflarePagesHostedDeployment),
    },
    'happier.deploy.cloudflare/cloudflare-workers': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'workers', inspectActionId: 'workers-inspect',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => module.runCloudflareWorkersHostedDeployment),
    },
};

export type HostedApiDeploymentTargetKey = keyof typeof hostedApiDeploymentTargets;

export function readHostedApiDeploymentTargetKey(pluginId: string | null, targetKind: string): HostedApiDeploymentTargetKey | null {
    const key = `${pluginId}/${targetKind}`;
    return Object.hasOwn(hostedApiDeploymentTargets, key) ? key as HostedApiDeploymentTargetKey : null;
}
