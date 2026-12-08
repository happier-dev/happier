import { z } from 'zod';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { isJsonObject, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { hostedMachineProviderImports } from './hostedMachineProviderImports';

const targetSchema = z.object({
    aliases: z.array(z.string()).optional(),
    networkAccess: z.string(),
    purpose: z.string(),
    credential: z.object({ kind: z.enum(['token', 'json']), configuration: z.array(z.string()).optional() }),
});
type TargetDeclaration = z.infer<typeof targetSchema>;
type Provider = Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'];
type NetworkPolicy = Readonly<{ allowedOrigins: string[]; allowedHttpsHostSuffixes: string[]; allowedMethods: string[] }>;
type ProviderModule = Readonly<{
    PLUGIN: Provider;
    ACCOUNT_ID: string;
    connectedAccountRuntime: Pick<ConnectedAccountRuntime, 'materialize'>;
}>;
type HostedMachineProvisionerTarget = TargetDeclaration & Readonly<{
    localId: string;
    load: () => Promise<ProviderModule>;
}>;

function unavailable(): never { throw new PluginError({ code: 'provider_unavailable' }); }

function readBundledTargets(): Record<string, HostedMachineProvisionerTarget> {
    const targets: Record<string, HostedMachineProvisionerTarget> = Object.create(null);
    for (const { metadata, load } of hostedMachineProviderImports) {
        const pluginId = `happier.machine.${metadata.name.slice('@happier-dev/plugins-machine-'.length)}`;
        for (const [localId, raw] of Object.entries(metadata.happier.hostedMachineProvisioners)) {
            const parsed = targetSchema.safeParse(raw);
            if (!parsed.success) continue;
            const target: HostedMachineProvisionerTarget = {
                ...parsed.data, localId,
                async load() {
                    try {
                        const { PLUGIN, ACCOUNT_ID, connectedAccountRuntime }: Pick<ProviderModule, 'PLUGIN'> & Partial<ProviderModule> = await load();
                        if (PLUGIN.manifest.id === pluginId
                            && PLUGIN.manifest.contributes.machineProvisioners?.some(item => item.id === localId)
                            && typeof ACCOUNT_ID === 'string'
                            && typeof connectedAccountRuntime?.materialize === 'function') {
                            return { PLUGIN, ACCOUNT_ID, connectedAccountRuntime };
                        }
                    } catch { unavailable(); }
                    return unavailable();
                },
            };
            for (const id of [localId, ...(parsed.data.aliases ?? [])]) targets[`${pluginId}/${id}`] = target;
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

/** Adapts the admitted Saved Secret to the provider's ordinary account materializer. */
export function createHostedMachineMaterializer(
    target: HostedMachineProvisionerTarget,
    provider: ProviderModule,
    secret: string,
    context: PluginInvocationContext,
    savedSecret: Readonly<{ resourceId: string; resourceRevision: number }>,
): PluginInvocationContext['services']['connectedAccounts']['materialize'] {
    let capture: Record<string, unknown> = { token: secret };
    if (target.credential.kind === 'json') {
        const parsed = StrictJsonValueSchema.safeParse(readJson(secret));
        if (!parsed.success || !isJsonObject(parsed.data)) unavailable();
        capture = parsed.data;
    }
    const values: Record<string, JsonValue> = {};
    for (const field of target.credential.configuration ?? []) {
        const parsed = StrictJsonValueSchema.safeParse(Object.hasOwn(capture, field) ? capture[field] : undefined);
        if (parsed.success) values[field] = parsed.data;
    }
    const account = { service: { pluginId: provider.PLUGIN.manifest.id, localId: provider.ACCOUNT_ID },
        accountId: savedSecret.resourceId };
    return async (purpose, request, options) => {
        if (purpose !== target.purpose) unavailable();
        return await provider.connectedAccountRuntime.materialize(request, {
            ...context, account,
            configuration: { target: { kind: 'account', account, modeId: 'token' },
                revision: String(savedSecret.resourceRevision), values, async getSecret() { return null; } },
            credentials: { async get(key, options) {
                context.signal.throwIfAborted();
                options?.signal?.throwIfAborted();
                return key === 'token' && typeof capture.token === 'string' ? capture.token : null;
            } },
        }, options);
    };
}

function readJson(value: string): unknown {
    try { return JSON.parse(value); } catch { unavailable(); }
}
