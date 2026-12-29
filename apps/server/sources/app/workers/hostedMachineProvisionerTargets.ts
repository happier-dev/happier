import { z } from 'zod';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { isJsonObject, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { hostedMachineProviderImports, type HostedMachineProviderModule } from './hostedMachineProviderImports';

const localKey = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/);
const targetSchema = z.strictObject({
    aliases: z.array(localKey).optional(),
    transport: z.enum(['native', 'ssh']).default('native'),
    networkAccess: localKey,
    purpose: localKey,
    credential: z.strictObject({ kind: z.enum(['token', 'json']), configuration: z.array(z.string().min(1)).optional() }),
    /** This provider's own launch choices for each standard size. Without it a Home can't offer the provider. */
    sizes: z.partialRecord(z.enum(['small', 'standard', 'large', 'xlarge']), z.record(z.string(), z.json())).optional(),
});
const providerMetadataSchema = z.object({
    name: z.string().regex(/^@happier-dev\/plugins-machine-[a-z0-9-]+$/),
    happier: z.object({ hostedMachineProvisioners: z.record(localKey, targetSchema) }),
});
type TargetDeclaration = z.infer<typeof targetSchema>;
type Provider = Parameters<typeof runManagedMachineProviderSandboxProvision>[0]['plugin'];
type NetworkPolicy = Readonly<{ allowedOrigins: string[]; allowedHttpsHostSuffixes: string[]; allowedMethods: string[] }>;
type HostedMachineProvisionerTarget = TargetDeclaration & Readonly<{
    pluginId: string;
    localId: string;
    load: () => Promise<HostedMachineProviderModule & Readonly<{ supportsHostedComputeOwnership?: true }>>;
}>;

function unavailable(): never { throw new PluginError({ code: 'provider_unavailable' }); }

function readBundledTargets(): Record<string, HostedMachineProvisionerTarget> {
    const targets: Record<string, HostedMachineProvisionerTarget> = Object.create(null);
    for (const { name, metadata, load } of hostedMachineProviderImports) {
        const parsed = providerMetadataSchema.safeParse(metadata);
        if (!parsed.success) throw new Error(`Invalid hosted machine provider metadata in ${name}`, { cause: parsed.error });
        if (name !== parsed.data.name) throw new Error(`Hosted machine provider package name does not match ${name}`);
        const pluginId = `happier.machine.${parsed.data.name.slice('@happier-dev/plugins-machine-'.length)}`;
        const declarations = Object.entries(parsed.data.happier.hostedMachineProvisioners);
        if (declarations.length === 0) throw new Error(`Missing hosted machine provider declarations in ${metadata.name}`);
        for (const [localId, declaration] of declarations) {
            const target: HostedMachineProvisionerTarget = {
                ...declaration, pluginId, localId,
                async load() {
                    try {
                        const { PLUGIN, ACCOUNT_ID, connectedAccountRuntime, openHostedComputeInventory } = await load();
                        const provisioner = PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === localId);
                        if (PLUGIN.manifest.id === pluginId
                            && provisioner
                            && typeof ACCOUNT_ID === 'string'
                            && typeof connectedAccountRuntime?.materialize === 'function') {
                            return { PLUGIN, ACCOUNT_ID, connectedAccountRuntime, supportsHostedComputeOwnership: provisioner.homeComputeOwnership,
                                openHostedComputeInventory };
                        }
                    } catch { unavailable(); }
                    return unavailable();
                },
            };
            for (const id of [localId, ...(declaration.aliases ?? [])]) {
                const key = `${pluginId}/${id}`;
                if (Object.hasOwn(targets, key)) throw new Error(`Duplicate hosted machine provider target ${key} in ${metadata.name}`);
                targets[key] = target;
            }
        }
    }
    return targets;
}

export const hostedMachineProvisionerTargets = readBundledTargets();
export const hostedMachineProviderPackageNames: readonly string[] = hostedMachineProviderImports.map(({ metadata }) => metadata.name);
export type HostedMachineProvisionerTargetKey = keyof typeof hostedMachineProvisionerTargets;

export function readHostedMachineProvisionerTargetKey(pluginId: string, localId: string): HostedMachineProvisionerTargetKey | null {
    const key = `${pluginId}/${localId}`;
    return Object.hasOwn(hostedMachineProvisionerTargets, key) ? key : null;
}

export async function readDeclaredHostedRetentionForProvider(provider: Readonly<{ pluginId: string; localId: string }> | undefined) {
    const key = provider && readHostedMachineProvisionerTargetKey(provider.pluginId, provider.localId);
    if (!key) return undefined;
    const { localId, load } = hostedMachineProvisionerTargets[key]!;
    return (await load()).PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === localId)?.retention;
}

export function readHostedMachineProvisionerSizes(pluginId: string, localId: string): TargetDeclaration['sizes'] {
    const key = readHostedMachineProvisionerTargetKey(pluginId, localId);
    return key ? hostedMachineProvisionerTargets[key].sizes : undefined;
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

/** The provider's own account code reads a key the Home holds as it reads one a person connected. */
export function createHostedMachineAccountContext(
    target: HostedMachineProvisionerTarget,
    provider: HostedMachineProviderModule,
    secret: string,
    context: PluginInvocationContext,
    selectedCredential: Readonly<{ resourceId: string; resourceRevision: number | string }>,
): ConnectedAccountReadContext {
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
        accountId: selectedCredential.resourceId };
    return { ...context, account,
        configuration: { target: { kind: 'account', account, modeId: 'token' },
            revision: String(selectedCredential.resourceRevision), values, async getSecret() { return null; } },
        credentials: { async get(key, options) {
            context.signal.throwIfAborted();
            options?.signal?.throwIfAborted();
            return key === 'token' && typeof capture.token === 'string' ? capture.token : null;
        } } };
}

/** Adapts the admitted credential to the provider's ordinary account materializer. */
export function createHostedMachineMaterializer(
    ...[target, provider, secret, context, selectedCredential]: Parameters<typeof createHostedMachineAccountContext>
): PluginInvocationContext['services']['connectedAccounts']['materialize'] {
    const account = createHostedMachineAccountContext(target, provider, secret, context, selectedCredential);
    return async (purpose, request, options) => {
        if (purpose !== target.purpose) unavailable();
        return await provider.connectedAccountRuntime.materialize(request, account, options);
    };
}

function readJson(value: string): unknown {
    try { return JSON.parse(value); } catch { unavailable(); }
}
