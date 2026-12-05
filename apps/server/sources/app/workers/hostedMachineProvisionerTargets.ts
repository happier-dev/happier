import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { warn } from '../../utils/logging/log';
import serverPackage from '../../../package.json' with { type: 'json' };

const credentialSchema = z.object({
    kind: z.enum(['token', 'json']),
    tokenField: z.string().optional(),
    environment: z.record(z.string(), z.string()).optional(),
    headers: z.array(z.object({
        origin: z.string().url(), name: z.string().min(1), scheme: z.enum(['raw', 'bearer', 'fly']),
    })).min(1),
});
const targetSchema = z.object({
    aliases: z.array(z.string()).optional(),
    networkAccess: z.string(), purpose: z.string(), credential: credentialSchema,
});
type TargetDeclaration = z.infer<typeof targetSchema>;
type Provider = Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'];
type NetworkPolicy = Readonly<{ allowedOrigins: string[]; allowedHttpsHostSuffixes: string[]; allowedMethods: string[] }>;

type HostedMachineProvisionerTarget = TargetDeclaration & Readonly<{
    localId: string;
    load: () => Promise<Provider>;
}>;

function unavailable(): never { throw new PluginError({ code: 'provider_unavailable' }); }

function readBundledTargets(): Record<string, HostedMachineProvisionerTarget> {
    const targets: Record<string, HostedMachineProvisionerTarget> = Object.create(null);
    const packageRoot = fileURLToPath(new URL('../../../', import.meta.url));
    for (const [packageName, version] of Object.entries(serverPackage.dependencies)) {
        if (!packageName.startsWith('@happier-dev/plugins-machine-') || version !== '0.0.0') continue;
        const packagePath = join(packageRoot, 'node_modules', packageName, 'package.json');
        let packageJson: unknown;
        try { packageJson = JSON.parse(readFileSync(packagePath, 'utf8')); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                warn({ module: 'hosted-machine-provisioner-targets', packageName }, 'Bundled machine plugin is unavailable');
                continue;
            }
            throw new Error(`Bundled machine plugin manifest is unreadable: ${packageName}`, { cause: error });
        }
        if (!packageJson || typeof packageJson !== 'object' || Array.isArray(packageJson))
            throw new Error(`Invalid bundled machine plugin manifest: ${packageName}`);
        const pkg = packageJson as Record<string, unknown>;
        if (pkg.name !== packageName || pkg.private !== true || pkg.version !== version)
            throw new Error(`Invalid bundled machine plugin identity: ${packageName}`);
        const happier = pkg.happier;
        if (happier === undefined) continue;
        if (!happier || typeof happier !== 'object' || Array.isArray(happier))
            throw new Error(`Invalid bundled machine plugin capability metadata: ${packageName}`);
        const declarations = (happier as Record<string, unknown>).hostedMachineProvisioners;
        if (declarations === undefined) continue;
        if (!declarations || typeof declarations !== 'object' || Array.isArray(declarations))
            throw new Error(`Invalid hosted machine provisioner declarations: ${packageName}`);
        const pluginId = `happier.machine.${packageName.slice('@happier-dev/plugins-machine-'.length)}`;
        for (const [localId, raw] of Object.entries(declarations)) {
            const parsed = targetSchema.safeParse(raw);
            if (!parsed.success)
                throw new Error(`Invalid hosted machine provisioner declaration: ${packageName}/${localId}`);
            const target: HostedMachineProvisionerTarget = {
                ...parsed.data, localId,
                async load() {
                    const module = await import(packageName) as { PLUGIN?: Provider };
                    const plugin = module.PLUGIN;
                    if (!plugin || plugin.manifest.id !== pluginId
                        || !plugin.manifest.contributes.machineProvisioners?.some(item => item.id === localId)) unavailable();
                    return plugin;
                },
            };
            for (const id of [localId, ...(parsed.data.aliases ?? [])]) {
                targets[`${pluginId}/${id}`] = target;
            }
        }
    }
    return targets;
}

export const hostedMachineProvisionerTargets = readBundledTargets();
export type HostedMachineProvisionerTargetKey = keyof typeof hostedMachineProvisionerTargets;

export function readHostedMachineProvisionerTargetKey(pluginId: string, localId: string): HostedMachineProvisionerTargetKey | null {
    const key = `${pluginId}/${localId}`;
    return Object.hasOwn(hostedMachineProvisionerTargets, key) ? key : null;
}

export function readHostedMachineNetworkPolicy(target: HostedMachineProvisionerTarget, plugin: Provider): NetworkPolicy {
    const hostAccess = (plugin.manifest as unknown as { hostAccess?: { required?: readonly {
        id: string; capability: string; scope?: { targets?: readonly ({ kind: string; origin?: string; hostSuffix?: string })[];
            methods?: readonly string[] };
    }[] } }).hostAccess;
    const grant = hostAccess?.required?.find(item => item.id === target.networkAccess && item.capability === 'network');
    if (!grant?.scope?.targets || !grant.scope.methods) unavailable();
    return {
        allowedOrigins: grant.scope.targets.filter(item => item.kind === 'fixedOrigin' && item.origin).map(item => item.origin!),
        allowedHttpsHostSuffixes: grant.scope.targets.filter(item => item.kind === 'httpsHostSuffix' && item.hostSuffix)
            .map(item => item.hostSuffix!),
        allowedMethods: [...grant.scope.methods],
    };
}

export function createHostedMachineMaterializer(target: HostedMachineProvisionerTarget, secret: string):
    PluginInvocationContext['services']['connectedAccounts']['materialize'] {
    let credential: Record<string, unknown>;
    if (target.credential.kind === 'token') credential = { token: secret };
    else {
        try { credential = JSON.parse(secret) as Record<string, unknown>; } catch { unavailable(); }
        if (!credential || typeof credential !== 'object' || Array.isArray(credential)) unavailable();
    }
    const token = credential[target.credential.tokenField ?? 'token'];
    if (typeof token !== 'string' || !token.trim() || /[\r\n]/u.test(token)) unavailable();
    return async (purpose, materialization) => {
        if (purpose !== target.purpose) unavailable();
        if (materialization.kind === 'environment') {
            const env: Record<string, string> = {};
            for (const key of materialization.keys) {
                const field = target.credential.environment?.[key];
                const value = field && credential[field];
                if (typeof value !== 'string' || !value.trim() || /[\r\n]/u.test(value)) unavailable();
                env[key] = value;
            }
            return { kind: 'environment', env };
        }
        if (materialization.kind !== 'httpHeaders' || materialization.headerNames.length !== 1) unavailable();
        const header = target.credential.headers.find(item => item.origin === materialization.origin
            && item.name.toLowerCase() === materialization.headerNames[0]?.toLowerCase());
        if (!header) unavailable();
        const value = header.scheme === 'raw' ? token : header.scheme === 'fly' && token.startsWith('FlyV1 ')
            ? token : `Bearer ${token}`;
        return { kind: 'httpHeaders', headers: { [header.name]: value } };
    };
}
