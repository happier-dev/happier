import { posix } from 'node:path';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { mintManagedMachineSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { inTx } from '@/storage/inTx';
import { readRuntimeWorkerWakeSecretInTx } from './hostedWorkerExecution';
import { hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
import type { DefinedPluginContributes, PluginInvocationContext, PluginAccountApi } from '@happier-dev/plugin-sdk';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isJsonObject, sameStrictJsonValue, StrictJsonValueSchema, type JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { createConnectedAccountHttpPurposeHost, createFetchPluginHttpRuntime, type HttpService } from '@happier-dev/cli-common/plugins/http';
import { ManagedMachineControllerError, ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { createManagedNativeObservationWait } from '@happier-dev/cli-common/machines/managed/nativeObservationWait';
import { createHappierJsonExecutorFromTextRunner, runManagedBootstrapRegistration } from '@happier-dev/cli-common/systemTasks';
import { buildManagedBootstrapInput } from '@happier-dev/cli-common/machines/managed/reconcile';
import { readManagedSshTrustedHostKey } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { AcquireResultV1Schema, ManagedBootstrapSshCarrierV1Schema, type AcquireResultV1, type ManagedBootstrapCarrierV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { MachineInstallationPublicFactsV1Schema, type MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { RetentionV1 } from '@happier-dev/protocol/machines/managed/retentionV1';
import { MachineProvisionerNativeExecResultV1Schema, MachineProvisionerOptionsResultV1Schema,
    projectMachineProvisionerSelectionV1, readMachineProvisionerSelectionForLaunchV1, type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

const UTF8_DECODER = new TextDecoder();

type Policy = Readonly<{ allowedOrigins: readonly string[]; allowedHttpsHostSuffixes?: readonly string[];
    allowedMethods: readonly string[] }>;
type Materialize = PluginInvocationContext['services']['connectedAccounts']['materialize'];

export function createManagedMachineProviderEffectContext(input: Policy & Readonly<{
    pluginId: string; localId: string; signal: AbortSignal; fetch: typeof fetch; materialize: Materialize;
}>): PluginInvocationContext {
    const transport = createFetchPluginHttpRuntime(input.fetch);
    const seed = { plugin: { id: input.pluginId }, signal: input.signal,
        isOccurrenceCurrent: () => !input.signal.aborted };
    const purposeHost = createConnectedAccountHttpPurposeHost({ bind: () => ({ materialize: input.materialize }) });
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
        const signal = options?.signal ? AbortSignal.any([input.signal, options.signal]) : input.signal;
        signal.throwIfAborted();
        const method = request.method ?? 'GET';
        admit(request.url, method);
        return await purposeHost.request({ request, seed, serviceBinding: {}, signal, async execute(injection) {
            const result = await transport.request({ ...request, redirect: 'error',
                ...(injection ? { headers: { ...request.headers, ...injection.headers } } : {}) }, { signal });
            if (result.finalUrl !== request.url || result.status >= 300 && result.status < 400)
                throw new PluginError({ code: 'provider_unavailable' });
            return result;
        } });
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
    actions?: readonly Pick<NonNullable<DefinedPluginContributes['actions']>[number], 'id' | 'inputSchema'>[];
    machineProvisioners?: readonly Readonly<{ id: string; launchSchema?: MachineProvisionerContributionV1['launchSchema']; actions?: Readonly<{ acquire: string; options?: string; bootstrap?: string; destroy?: string; power?: string; renew?: string; inspect?: string }>;
        reconciliation?: Readonly<{ action: string }>;
        bootstrapTransport?: Readonly<{ kind: string; exec: string }> }>[] }> }>;
    activateAccount: (api: PluginAccountApi, target?: Readonly<{ artifactId: string; exportName: string }>) => void }>;

export function openManagedMachineProviderEffectHost(input: Policy & Readonly<{
    plugin: Provider; pluginId: string; localId: string; bindMaterializer(context: PluginInvocationContext): Materialize;
    signal: AbortSignal; fetch: typeof fetch;
}>) {
    const context = createManagedMachineProviderEffectContext({
        ...input, materialize: (...args) => materialize(...args),
    });
    const materialize = input.bindMaterializer(context);
    const provisioner = input.plugin.manifest.contributes.machineProvisioners?.find(item => item.id === input.localId);
    if (!provisioner) throw new PluginError({ code: 'provider_unavailable' });
    const handlers = new Map<string, (value: never, context: PluginInvocationContext) => unknown>();
    input.plugin.activateAccount({
        actions: { register(id, handler) { handlers.set(id, handler as (value: never, context: PluginInvocationContext) => unknown); } },
        connectedAccounts: { register() {} }, resources: { registerDynamicResource() {} },
        // This host only invokes provisioner Actions. Provider parsers belong to the Account runtime.
        providers: { registerCatalogParser() {}, registerUsageParser() {} },
    }, { artifactId: 'account-runtime', exportName: 'activateAccount' });
    const invoke = async (action: string, value: unknown) => {
        if (input.signal.aborted) throw new ManagedMachineControllerError('cancelled');
        const handler = handlers.get(action);
        if (!handler) throw new PluginError({ code: 'provider_unavailable' });
        return await handler(value as never, context) as Record<string, unknown>;
    };
    return { context, provisioner, invoke };
}

/** Prepare SSH only from the provider's retained acquisition and installed host identity. */
export async function resolveHostedManagedSshBootstrap(input: Parameters<typeof openManagedMachineProviderEffectHost>[0] & Readonly<{
    resource: Extract<AcquireResultV1, { kind: 'bound' }>['resource'];
    credentialRef: Extract<ManagedBootstrapCarrierV1, { kind: 'ssh' }>['credentialRef'];
    guestHostPublicKey: string;
}>) {
    const { resource, credentialRef, guestHostPublicKey } = input;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost(input);
    if (provisioner.bootstrapTransport || !provisioner.actions?.bootstrap) throw new ManagedMachineControllerError('provider_unavailable');
    if (resource.contributionRef.pluginId !== input.pluginId || resource.contributionRef.localId !== input.localId) {
        throw new ManagedMachineControllerError('resource_mismatch');
    }
    const carrier = ManagedBootstrapSshCarrierV1Schema.parse(await invoke(provisioner.actions.bootstrap,
        buildManagedBootstrapInput({ resource: resource.value, credentialKind: 'ssh', credentialRef,
            credential: { guestHostPublicKey } })));
    if (!sameStrictJsonValue(carrier.credentialRef, credentialRef)) throw new ManagedMachineControllerError('credential_unavailable');
    const trustedHostKey = readManagedSshTrustedHostKey(carrier, guestHostPublicKey);
    if (!trustedHostKey) throw new ManagedMachineControllerError('credential_unavailable');
    return { carrier, trustedHostKey };
}

type HostedMachineProvisioner = NonNullable<Provider['manifest']['contributes']['machineProvisioners']>[number];
type HostedProviderTarget = (typeof hostedMachineProvisionerTargets)[string];

export type HostedProviderOpenInput = Readonly<{
    managedId: string; requesterAccountId: string; requestId: string;
    pluginId: string; localId: string; resourceId: string; resourceRevision: number;
    orphanCleanup?: true;
}>;

export type OpenedHostedProvider = Readonly<{
    target: HostedProviderTarget;
    provider: Awaited<ReturnType<HostedProviderTarget['load']>>;
    policy: ReturnType<typeof readHostedMachineNetworkPolicy>;
    credential: string;
    savedSecret: Readonly<{ resourceId: string; resourceRevision: number }>;
}>;

export async function openHostedProvider(
    input: HostedProviderOpenInput & Readonly<{ ifSupported: (provisioner: HostedMachineProvisioner) => unknown }>,
): Promise<OpenedHostedProvider | null>;
export async function openHostedProvider(
    input: HostedProviderOpenInput,
): Promise<OpenedHostedProvider>;
export async function openHostedProvider(
    input: HostedProviderOpenInput & Readonly<{ ifSupported?: (provisioner: HostedMachineProvisioner) => unknown }>,
): Promise<OpenedHostedProvider | null> {
    const targetKey = readHostedMachineProvisionerTargetKey(input.pluginId, input.localId);
    if (!targetKey) throw new ManagedMachineError('provider_unavailable');
    const target = hostedMachineProvisionerTargets[targetKey];
    if (target.transport !== 'native') throw new ManagedMachineError('provider_unavailable');
    const provider = await target.load();
    const provisioner = provider.PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === target.localId);
    if (input.ifSupported && (!provisioner || !input.ifSupported(provisioner))) {
        return null;
    }
    const policy = readHostedMachineNetworkPolicy(target, provider.PLUGIN);
    const credential = await inTx(async tx => {
        const minted = await mintManagedMachineSecretUseInTx(tx, {
            managedMachineId: input.managedId, requesterAccountId: input.requesterAccountId,
            resourceId: input.resourceId, expectedRevision: input.resourceRevision,
            jobId: input.requestId, workerIdentity: 'runtime_worker',
            hostedPreset: input.orphanCleanup ? 'orphan-cleanup' : true,
            expiresAt: new Date(Date.now() + 60_000),
        });
        if (!minted.ok) return null;
        const grant = await readRuntimeWorkerWakeSecretInTx(tx, minted.value);
        if (!grant.ok) {
            if (grant.error === 'automation_rearm_required' || grant.error === 'automation_resource_consent_required') {
                throw new ManagedMachineError(grant.error);
            }
            return null;
        }
        const { hostedWakeConfiguration, secretValue } = grant.value;
        return hostedWakeConfiguration && target.credential.kind === 'json'
            ? JSON.stringify({ ...hostedWakeConfiguration, token: secretValue })
            : secretValue;
    });
    if (credential === null) throw new ManagedMachineError('provider_unavailable');
    return { target, provider, policy, credential,
        savedSecret: { resourceId: input.resourceId, resourceRevision: input.resourceRevision } };
}

type SandboxProvisionInput = Policy & Readonly<{
    plugin: Provider; pluginId: string; localId: string; bindMaterializer(context: PluginInvocationContext): Materialize;
    choices: Record<string, unknown>; managedId: string; retention: RetentionV1; signal: AbortSignal; fetch: typeof fetch;
    requireRestrictedInstallation?: true;
    retainedResult?: AcquireResultV1;
    recoverUnreportedSubmission?: boolean; requestId?: string;
    reportResult(result: AcquireResultV1): Promise<void>;
}>;

type SandboxProvisionResult = Readonly<{
    nativeResource: JsonObject;
    installationPublicKey: Uint8Array;
}>;
type RestrictedSandboxProvisionResult = SandboxProvisionResult & Readonly<{
    installation: MachineInstallationPublicFactsV1;
    nativeExecutor: ReturnType<typeof createHappierJsonExecutorFromTextRunner>;
}>;
type SandboxProvisionOutcome = RestrictedSandboxProvisionResult | (SandboxProvisionResult & Readonly<{
    installation?: never;
    nativeExecutor?: never;
}>);

export function runManagedMachineProviderSandboxProvision(
    input: SandboxProvisionInput & Readonly<{ requireRestrictedInstallation: true }>,
): Promise<RestrictedSandboxProvisionResult>;
export function runManagedMachineProviderSandboxProvision(input: SandboxProvisionInput): Promise<SandboxProvisionOutcome>;
export async function runManagedMachineProviderSandboxProvision(input: SandboxProvisionInput): Promise<SandboxProvisionOutcome> {
    const { context, provisioner, invoke } = openManagedMachineProviderEffectHost(input);
    if (provisioner.bootstrapTransport?.kind !== 'native' || !provisioner.actions?.acquire) {
        throw new PluginError({ code: 'provider_unavailable' });
    }
    const report = async (value: unknown, previous?: AcquireResultV1) => {
        const result = AcquireResultV1Schema.parse(value);
        if (!sameStrictJsonValue(result, previous)) await input.reportResult(result);
        return result;
    };
    const recoverByCorrelation = async (previous: AcquireResultV1 | undefined) => {
        if (!provisioner.reconciliation?.action || !input.requestId) throw new PluginError({ code: 'provider_unavailable' });
        return await report(await invoke(provisioner.reconciliation.action, { correlation: {
            managedId: input.managedId, requestId: input.requestId, launch: input.choices,
        } }), previous);
    };
    let result = input.recoverUnreportedSubmission || input.retainedResult?.kind === 'unknown'
        ? await recoverByCorrelation(input.retainedResult)
        : input.retainedResult ?? await report(await invoke(provisioner.actions.acquire,
            { managedId: input.managedId, launch: input.choices, ...(input.retention.kind === 'until-delete' ? {} : { finiteRun: true }) }));
    while (result.kind === 'pending' || result.kind === 'unknown') {
        if (result.kind === 'unknown') {
            // The provider may have created the resource. Reconcile only; a
            // repeated acquire could create a second billable sandbox.
            await context.services.machineProvisioners.waitForNativeObservation();
            result = await recoverByCorrelation(result);
        } else {
            if (!provisioner.reconciliation?.action) throw new PluginError({ code: 'provider_unavailable' });
            await context.services.machineProvisioners.waitForNativeObservation();
            result = await report(await invoke(provisioner.reconciliation.action,
                { nativeOperation: result.nativeOperationRef.value }), result);
        }
    }
    if (result.kind === 'rejected') throw new ManagedMachineNativeRefusal(result.code);
    if (result.kind !== 'bound') throw new PluginError({ code: 'provider_unavailable' });
    const parsedResource = StrictJsonValueSchema.safeParse(result.resource.value);
    if (!parsedResource.success || !isJsonObject(parsedResource.data)) {
        throw new PluginError({ code: 'provider_unavailable' });
    }
    const nativeResource = parsedResource.data;
    const transport = provisioner.bootstrapTransport;
    let remoteHomeDir: string | undefined;
    if (provisioner.actions.options) {
        const action = input.plugin.manifest.contributes.actions?.find(item => item.id === provisioner.actions?.options);
        if (!action?.inputSchema || !provisioner.launchSchema) throw new PluginError({ code: 'provider_unavailable' });
        const selectors = createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(action.inputSchema)).parse(input.choices);
        const options = MachineProvisionerOptionsResultV1Schema.parse(await invoke(provisioner.actions.options, selectors));
        const projection = projectMachineProvisionerSelectionV1({ options, launchSchema: provisioner.launchSchema,
            selection: readMachineProvisionerSelectionForLaunchV1(options, input.choices) });
        if (projection.kind !== 'ready') throw new PluginError({ code: 'provider_unavailable' });
        remoteHomeDir = projection.nativeFacts.preparationGuest?.remoteHomeDir;
    }
    const binary = remoteHomeDir ? posix.join(remoteHomeDir, 'bin', 'happier') : 'happier';
    const nativeExecutor = createHappierJsonExecutorFromTextRunner(async (args, options) => {
        options?.signal?.throwIfAborted();
        const execution = MachineProvisionerNativeExecResultV1Schema.safeParse(await invoke(transport.exec, {
            resource: nativeResource, argv: [binary, ...args], allowWake: false,
            ...(options?.input === undefined ? {} : { inputBase64: encodeBase64(Buffer.from(options.input)) }),
        }));
        if (!execution.success || 'kind' in execution.data || execution.data.termination.requestedBy.kind !== 'none'
            || execution.data.termination.observed.kind !== 'exit'
            || execution.data.stdoutTruncated || execution.data.stderrTruncated) {
            throw new ManagedMachineNativeRefusal('provider_unavailable');
        }
        return { status: execution.data.termination.observed.exitCode,
            stdout: UTF8_DECODER.decode(decodeBase64(execution.data.stdoutBase64)),
            stderr: options?.includeStdoutInError === false ? '' : UTF8_DECODER.decode(decodeBase64(execution.data.stderrBase64)) };
    });
    const argv = input.requireRestrictedInstallation
        ? [binary, 'machine', 'installation-public-key', '--format=installation']
        : [binary, 'machine', 'installation-public-key'];
    const executed = await invoke(provisioner.bootstrapTransport.exec, { resource: nativeResource, argv, allowWake: false });
    let stdoutBase64: string;
    if (input.requireRestrictedInstallation) {
        const execution = MachineProvisionerNativeExecResultV1Schema.safeParse(executed);
        if (!execution.success || 'kind' in execution.data || execution.data.termination.requestedBy.kind !== 'none'
            || execution.data.termination.observed.kind !== 'exit' || execution.data.termination.observed.exitCode !== 0
            || execution.data.stdoutTruncated || execution.data.stderrTruncated) {
            throw new ManagedMachineNativeRefusal('provider_unavailable');
        }
        stdoutBase64 = execution.data.stdoutBase64;
    } else {
        if (typeof executed.stdoutBase64 !== 'string' || (executed.termination as { observed?: { exitCode?: number } })?.observed?.exitCode !== 0) {
            throw new PluginError({ code: 'provider_unavailable' });
        }
        stdoutBase64 = executed.stdoutBase64;
    }
    let publicKey: Uint8Array;
    try {
        const encoded = UTF8_DECODER.decode(decodeBase64(stdoutBase64, 'base64')).trim();
        if (input.requireRestrictedInstallation) {
            const installation = MachineInstallationPublicFactsV1Schema.parse(JSON.parse(encoded));
            return { nativeResource, installationPublicKey: decodeBase64(installation.installationEd25519Pk, 'base64url'), installation, nativeExecutor };
        }
        publicKey = decodeBase64(encoded, 'base64url');
        if (publicKey.length !== 32 || encodeBase64(publicKey, 'base64url') !== encoded) throw new Error('Invalid public key');
    } catch {
        // The acquired resource is known and the guest returned an unusable key.
        // Settle the Run before the worker reaps it. A concurrent enrollment can still win.
        throw new ManagedMachineNativeRefusal('provider_unavailable');
    }
    return { nativeResource, installationPublicKey: publicKey };
}

/** One hosted guest bootstrap for the Home-native and Broker-funded paths: register with the Home, then start the daemon. */
export async function runHostedGuestBootstrap(params: Parameters<typeof runManagedBootstrapRegistration>[0]): Promise<void> {
    await runManagedBootstrapRegistration(params);
    await params.executor.runHappierJson(['daemon', 'start', '--json'], { signal: params.signal, includeStdoutInError: false });
}
