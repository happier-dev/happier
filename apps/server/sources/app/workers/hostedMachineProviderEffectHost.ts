import type { PluginInvocationContext, PluginAccountApi } from '@happier-dev/plugin-sdk';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { createFetchPluginHttpRuntime, type HttpService } from '@happier-dev/cli-common/plugins/http';
import { createManagedNativeObservationWait } from '@happier-dev/cli-common/machines/managed/nativeObservationWait';
import { warn } from '@/utils/logging/log';

type Policy = Readonly<{ allowedOrigins: readonly string[]; allowedHttpsHostSuffixes?: readonly string[];
    allowedMethods: readonly string[] }>;
type Materialize = PluginInvocationContext['services']['connectedAccounts']['materialize'];

export function createManagedMachineProviderEffectContext(input: Policy & Readonly<{
    pluginId: string; localId: string; signal: AbortSignal; fetch: typeof fetch; materialize: Materialize;
}>): PluginInvocationContext {
    const transport = createFetchPluginHttpRuntime(input.fetch);
    const admit = (url: string, method: string) => {
        let parsed: URL;
        try { parsed = new URL(url); } catch { throw new PluginError({ code: 'provider_unavailable' }); }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port
            || !(input.allowedOrigins.includes(parsed.origin)
                || input.allowedHttpsHostSuffixes?.some(suffix => parsed.hostname.endsWith(`.${suffix}`)))
            || !input.allowedMethods.includes(method.toUpperCase())) {
            throw new PluginError({ code: 'provider_unavailable' });
        }
    };
    const http: Pick<HttpService, 'request'> = { async request(request, options) {
        admit(request.url, request.method ?? 'GET');
        const result = await transport.request({ ...request, redirect: 'error' }, { signal: options?.signal ?? input.signal });
        admit(result.finalUrl, request.method ?? 'GET');
        if (result.finalUrl !== request.url || result.status >= 300 && result.status < 400)
            throw new PluginError({ code: 'provider_unavailable' });
        return result;
    } };
    return {
        plugin: { id: input.pluginId, version: '0.0.0' },
        contribution: { id: input.localId, qualifiedId: `${input.pluginId}/${input.localId}` },
        surface: 'plugin', signal: input.signal, invokedAtMs: Date.now(),
        services: { http, connectedAccounts: { materialize: input.materialize },
            machineProvisioners: { waitForNativeObservation: createManagedNativeObservationWait(input.signal) } } as unknown as PluginInvocationContext['services'],
    } as PluginInvocationContext;
}

type Provider = Readonly<{ manifest: Readonly<{ id: string; contributes: Readonly<{
    machineProvisioners?: readonly Readonly<{ id: string; actions?: Readonly<{ acquire: string; destroy?: string }>;
        reconciliation?: Readonly<{ action: string }>;
        bootstrapTransport?: Readonly<{ kind: string; exec: string }> }>[] }> }>;
    activateAccount: (api: PluginAccountApi, target?: Readonly<{ artifactId: string; exportName: string }>) => void }>;

export async function runManagedMachineProviderSandboxProvision(input: Policy & Readonly<{
    plugin: Provider; pluginId: string; localId: string; materialize: Materialize;
    choices: Record<string, unknown>; managedId: string; signal: AbortSignal; fetch: typeof fetch;
}>) {
    const context = createManagedMachineProviderEffectContext(input);
    const provisioner = input.plugin.manifest.contributes.machineProvisioners?.find(item => item.id === input.localId);
    if (provisioner?.bootstrapTransport?.kind !== 'native') throw new PluginError({ code: 'provider_unavailable' });
    const handlers = new Map<string, (value: never, context: PluginInvocationContext) => unknown>();
    input.plugin.activateAccount({
        actions: { register(id, handler) { handlers.set(id, handler as (value: never, context: PluginInvocationContext) => unknown); } },
        connectedAccounts: { register() {} }, resources: { registerDynamicResource() {} },
    } as PluginAccountApi, { artifactId: 'account-runtime', exportName: 'activateAccount' });
    const invoke = async (action: string, value: unknown) => {
        input.signal.throwIfAborted();
        const handler = handlers.get(action);
        if (!handler) throw new PluginError({ code: 'provider_unavailable' });
        return await handler(value as never, context) as Record<string, unknown>;
    };
    if (!provisioner.actions?.acquire) throw new PluginError({ code: 'provider_unavailable' });
    let result = await invoke(provisioner.actions.acquire, { managedId: input.managedId, launch: input.choices });
    for (let attempt = 0; result.kind === 'pending' && attempt < 20; attempt++) {
        await context.services.machineProvisioners.waitForNativeObservation();
        if (!provisioner.reconciliation?.action) throw new PluginError({ code: 'provider_unavailable' });
        result = await invoke(provisioner.reconciliation.action,
            { nativeOperation: (result.nativeOperationRef as { value: unknown }).value });
    }
    if (result.kind !== 'bound') throw new PluginError({ code: 'provider_unavailable' });
    const resource = result.resource;
    const parsedResource = StrictJsonValueSchema.safeParse(
        resource && typeof resource === 'object' && 'value' in resource ? resource.value : undefined,
    );
    if (!parsedResource.success || !isJsonObject(parsedResource.data)) {
        throw new PluginError({ code: 'provider_unavailable' });
    }
    const nativeResource = parsedResource.data;
    const cleanup = async () => {
        const destroy = provisioner.actions?.destroy && handlers.get(provisioner.actions.destroy);
        if (!destroy) throw new PluginError({ code: 'provider_unavailable' });
        const cleanupContext = createManagedMachineProviderEffectContext({ ...input, signal: new AbortController().signal });
        const outcome = await destroy({ resource: nativeResource } as never, cleanupContext) as { kind?: string };
        if (outcome.kind !== 'confirmed') throw new PluginError({ code: 'provider_unavailable' });
    };
    try {
        const command = 'umask 077; mkdir -p "$HOME/.happier"; test -s "$HOME/.happier/installation-ed25519.pem" || openssl genpkey -algorithm Ed25519 -out "$HOME/.happier/installation-ed25519.pem"; openssl pkey -in "$HOME/.happier/installation-ed25519.pem" -pubout -outform DER | tail -c 32 | base64 | tr "+/" "-_" | tr -d "=\\n"';
        const executed = await invoke(provisioner.bootstrapTransport.exec, { resource: nativeResource,
            argv: ['sh', '-c', command], allowWake: false });
        if (typeof executed.stdoutBase64 !== 'string' || (executed.termination as { observed?: { exitCode?: number } })?.observed?.exitCode !== 0)
            throw new PluginError({ code: 'provider_unavailable' });
        let publicKey: Uint8Array;
        try {
            const encoded = new TextDecoder().decode(decodeBase64(executed.stdoutBase64, 'base64')).trim();
            publicKey = decodeBase64(encoded, 'base64url');
            if (publicKey.length !== 32 || encodeBase64(publicKey, 'base64url') !== encoded) throw new Error('Invalid public key');
        } catch { throw new PluginError({ code: 'provider_unavailable' }); }
        return { nativeResource, installationPublicKey: publicKey, cleanup };
    } catch (error) {
        try { await cleanup(); } catch (cleanupError) {
            warn({ module: 'hosted-machine-provider-effect-host',
                cleanupErrorName: cleanupError instanceof Error ? cleanupError.name : 'unknown' },
            'Could not clean up failed sandbox provision');
        }
        throw error;
    }
}
