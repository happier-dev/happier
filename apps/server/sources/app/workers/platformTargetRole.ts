import type { HostedDeploymentRoleIo } from '@happier-dev/plugin-sdk/deployment-targets';
import type { DeploymentTargetHostedOptionsInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentTargetRoleV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { VERCEL_DEPLOYMENT_HOSTED_HTTP_SCOPE_V1, VERCEL_DEPLOYMENT_TARGET_KEY_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';

import { RAILWAY_DEPLOYMENT_TARGET_KEY_V1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';

const targets = {
    [VERCEL_DEPLOYMENT_TARGET_KEY_V1]: {
        ...VERCEL_DEPLOYMENT_HOSTED_HTTP_SCOPE_V1,
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-vercel/hosted').then(module => ({
            run: module.runVercelHostedDeployment,
            readOptions: module.readVercelHostedTargetOptions,
            supportsRole: module.vercelHostedDeploymentSupportsRole,
            readStatusIntervalMs: module.readVercelDeploymentStatusIntervalMs,
        })),
    },
    [RAILWAY_DEPLOYMENT_TARGET_KEY_V1]: {
        origin: 'https://backboard.railway.com', purpose: 'cloud-api',
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-railway/hosted').then(module => ({
            run: module.runRailwayHostedDeployment,
            readOptions: module.readRailwayHostedTargetOptions,
            supportsRole: module.railwayHostedDeploymentSupportsRole,
            readStatusIntervalMs: () => module.railwayDeploymentStatusIntervalMs,
        })),
    },
    'happier.deploy.cloudflare/cloudflare-pages': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'pages', inspectActionId: 'pages-inspect',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => ({
            run: module.runCloudflarePagesHostedDeployment,
            readOptions: module.readCloudflarePagesHostedTargetOptions,
            supportsRole: module.cloudflarePagesHostedDeploymentSupportsRole,
            readStatusIntervalMs: () => module.cloudflareDeploymentStatusIntervalMs,
        })),
    },
    'happier.deploy.cloudflare/cloudflare-workers': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'workers', inspectActionId: 'workers-inspect', publicHostSuffix: 'workers.dev',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => ({
            run: module.runCloudflareWorkersHostedDeployment,
            readOptions: module.readCloudflareWorkersHostedTargetOptions,
            supportsRole: module.cloudflareWorkersHostedDeploymentSupportsRole,
            readStatusIntervalMs: () => module.cloudflareDeploymentStatusIntervalMs,
        })),
    },
};

export type PlatformDeploymentTargetKey = keyof typeof targets;

export type PlatformDeploymentTarget = Readonly<{
    origin: string;
    purpose: string;
    contributionId: string;
    inspectActionId: string;
    targetKind: string;
    /** Where this provider serves its apps; one of them may be asked, without the sign-in, whether it answers. */
    publicHostSuffix?: string;
}>;

export type PlatformTargetRoleIo = HostedDeploymentRoleIo;

export type PlatformTargetRole = DeploymentTargetRoleV1 | 'options';

type OptionsReader = Awaited<ReturnType<(typeof targets)[PlatformDeploymentTargetKey]['load']>>['readOptions'];
type Options = Awaited<ReturnType<OptionsReader>>;

export function isPlatformDeploymentTargetKey(value: unknown): value is PlatformDeploymentTargetKey {
    return typeof value === 'string' && Object.hasOwn(targets, value);
}

export function readPlatformDeploymentTargetKey(pluginId: string | null, targetKind: string): PlatformDeploymentTargetKey | null {
    const key = `${pluginId}/${targetKind}`;
    return isPlatformDeploymentTargetKey(key) ? key : null;
}

export function readPlatformDeploymentContributionKey(pluginId: string, localId: string): PlatformDeploymentTargetKey | null {
    return (Object.keys(targets) as PlatformDeploymentTargetKey[]).find(key =>
        key.startsWith(`${pluginId}/`) && targets[key].contributionId === localId) ?? null;
}

export function readPlatformDeploymentTarget(key: PlatformDeploymentTargetKey): PlatformDeploymentTarget {
    const target = targets[key];
    const { origin, purpose, contributionId, inspectActionId } = target;
    return { origin, purpose, contributionId, inspectActionId, targetKind: key.slice(key.indexOf('/') + 1),
        ...('publicHostSuffix' in target ? { publicHostSuffix: target.publicHostSuffix } : {}) };
}

export async function platformTargetSupportsRole(key: PlatformDeploymentTargetKey, role: string): Promise<boolean> {
    return role === 'options' || (await targets[key].load()).supportsRole(role);
}

export async function readPlatformTargetStatusIntervalMs(key: PlatformDeploymentTargetKey, elapsedMs: number): Promise<number> {
    return (await targets[key].load()).readStatusIntervalMs(elapsedMs);
}

export function runPlatformTargetRole(key: PlatformDeploymentTargetKey, role: 'options',
    input: DeploymentTargetHostedOptionsInputV1, io: PlatformTargetRoleIo): Promise<Options>;
export function runPlatformTargetRole(key: PlatformDeploymentTargetKey, role: DeploymentTargetRoleV1,
    input: unknown, io: PlatformTargetRoleIo): Promise<JsonValue>;
export async function runPlatformTargetRole(key: PlatformDeploymentTargetKey, role: PlatformTargetRole,
    input: unknown, io: PlatformTargetRoleIo): Promise<JsonValue | Options> {
    io.signal.throwIfAborted();
    const target = await targets[key].load();
    return role === 'options' ? await target.readOptions(input as DeploymentTargetHostedOptionsInputV1, io)
        : await target.run(role, input, io);
}
