import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentTargetHostedOptionsInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentTargetRoleV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';

const targets = {
    [`${VERCEL_DEPLOYMENT_PLUGIN_ID_V1}/vercel`]: {
        origin: 'https://api.vercel.com', purpose: 'deploy.manage',
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-vercel/hosted').then(module => ({
            run: module.runVercelHostedDeployment,
            readOptions: module.readVercelHostedTargetOptions,
            supportsRole: module.vercelHostedDeploymentSupportsRole,
        })),
    },
    'happier.deploy.railway/railway': {
        origin: 'https://backboard.railway.com', purpose: 'cloud-api',
        contributionId: 'runtime', inspectActionId: 'targets-inspect-v1',
        load: () => import('@happier-dev/plugins-deploy-railway/hosted').then(module => ({
            run: module.runRailwayHostedDeployment,
            readOptions: module.readRailwayHostedTargetOptions,
            supportsRole: module.railwayHostedDeploymentSupportsRole,
        })),
    },
    'happier.deploy.cloudflare/cloudflare-pages': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'pages', inspectActionId: 'pages-inspect',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => ({
            run: module.runCloudflarePagesHostedDeployment,
            readOptions: module.readCloudflarePagesHostedTargetOptions,
            supportsRole: module.cloudflarePagesHostedDeploymentSupportsRole,
        })),
    },
    'happier.deploy.cloudflare/cloudflare-workers': {
        origin: 'https://api.cloudflare.com', purpose: 'deploy.manage',
        contributionId: 'workers', inspectActionId: 'workers-inspect',
        load: () => import('@happier-dev/plugins-deploy-cloudflare/hosted').then(module => ({
            run: module.runCloudflareWorkersHostedDeployment,
            readOptions: module.readCloudflareWorkersHostedTargetOptions,
            supportsRole: module.cloudflareWorkersHostedDeploymentSupportsRole,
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
}>;

export type PlatformTargetRoleIo = Readonly<{
    http: Pick<HttpService, 'request'>;
    signal: AbortSignal;
    now(): number;
}>;

export type PlatformTargetRole = DeploymentTargetRoleV1 | 'options';

type ReviewedRoleIo = Readonly<{
    invoke(role: DeploymentTargetRoleV1, input: JsonValue): Promise<ActionExecuteResult>;
}>;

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
    const { origin, purpose, contributionId, inspectActionId } = targets[key];
    return { origin, purpose, contributionId, inspectActionId, targetKind: key.slice(key.indexOf('/') + 1) };
}

export async function platformTargetSupportsRole(key: PlatformDeploymentTargetKey, role: string): Promise<boolean> {
    return role === 'options' || (await targets[key].load()).supportsRole(role);
}

export function runPlatformTargetRole(key: PlatformDeploymentTargetKey, role: 'options',
    input: DeploymentTargetHostedOptionsInputV1, io: PlatformTargetRoleIo): Promise<Options>;
export function runPlatformTargetRole(key: PlatformDeploymentTargetKey, role: DeploymentTargetRoleV1,
    input: unknown, io: PlatformTargetRoleIo): Promise<JsonValue>;
export function runPlatformTargetRole(key: PlatformDeploymentTargetKey, role: DeploymentTargetRoleV1,
    input: JsonValue, io: ReviewedRoleIo): Promise<ActionExecuteResult>;
export async function runPlatformTargetRole(key: PlatformDeploymentTargetKey, role: PlatformTargetRole,
    input: unknown, io: PlatformTargetRoleIo | ReviewedRoleIo): Promise<JsonValue | Options | ActionExecuteResult> {
    if ('invoke' in io) {
        // The daemon supplies its reviewed installed plugin invocation and keeps its authority and version.
        return await io.invoke(role as DeploymentTargetRoleV1, input as JsonValue);
    }
    io.signal.throwIfAborted();
    const target = await targets[key].load();
    return role === 'options' ? await target.readOptions(input as DeploymentTargetHostedOptionsInputV1, io)
        : await target.run(role, input, io);
}
