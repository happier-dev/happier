import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { mintManagedMachineSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { reportManagedComputerCondition } from '@/app/activity/managedComputerNoticeEpisodes';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { openMadeComputerCredentialInTx } from '@/app/machines/managed/madeComputerCredential';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { emitHostedWorkerSecretAudit, isHostedWakeKeyUnchangedSinceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import type { OutboundIdentityFetch } from '@/app/net/outboundIdentityFetch';
import { readHomeComputerKeyInTx } from '@/app/sandboxes/homeComputeProviders';
import type { HostedCredentialRef } from '@/app/machines/managed/managedMachineProjection';
import { renewHostedMachineSignIn } from './hostedMachineSignIn';
import { readRuntimeWorkerWakeSecretInTx } from './hostedWorkerExecution';
import { hostedMachineProvisionerTargets, readHostedMachineNetworkPolicy, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
import { resolvePublicReleaseRingLabelForId } from '@happier-dev/release-runtime/releaseRings';
import { openHostedManagedSsh } from './hostedManagedSshEnrollment';
import type { HostedServerSshKeys } from './hostedServerSshKeys';
import type { DefinedPluginContributes, PluginInvocationContext, PluginAccountApi } from '@happier-dev/plugin-sdk';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isJsonObject, sameStrictJsonValue, StrictJsonValueSchema, type JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { createConnectedAccountHttpPurposeHost, createFetchPluginHttpRuntime, type HttpService } from '@happier-dev/cli-common/plugins/http';
import { ManagedMachineControllerError, ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { createManagedNativeObservationWait } from '@happier-dev/cli-common/machines/managed/nativeObservationWait';
import { buildRemoteHappierInvocationCommand, createEnrollMachineFlowExecutorFromHappierJsonExecutor, createHappierJsonExecutorFromTextRunner,
    runManagedBootstrapRegistration, type HappierJsonExecutor } from '@happier-dev/cli-common/systemTasks';
import { buildManagedBootstrapInput } from '@happier-dev/cli-common/machines/managed/reconcile';
import { resolveManagedMachinePresetPreparationV1 } from '@happier-dev/cli-common/machines/managed/presetPreparation';
import { buildKeepUserServicesRunningCommand, buildManagedNativeGuestCommand, createManagedNativeBootstrapIO, deliverManagedNativeArchive, installManagedGuestCliViaRemoteDownload,
    installRemoteCli, prepareDedicatedDaemonBootstrap, probeManagedNativeGuestPlatform, readManagedSshTrustedHostKey, resolveManagedGuestCliBuildIdentity, resolveManagedNativeGuestStartup,
    DEDICATED_DAEMON_INSTALL_HOME, resolveRemoteInstalledFirstPartyBinaryPath,
    SystemTaskExecutionError, type ManagedNativeBootstrapIO } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import type { GuestCliIdentityV1 } from '@happier-dev/protocol/features/payload/capabilities/guestCliIdentityV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ManagedMachinePresetPreparationExecutionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';
import { MANAGED_NATIVE_NO_MATCH_V1, AcquireResultV1Schema, ManagedBootstrapCarrierV1Schema, ManagedBootstrapSshCarrierV1Schema, type AcquireResultV1, type ManagedBootstrapCarrierV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { MachineAdminAccessFieldV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1, resolveManagedMachineEnrollmentAdminAccessV1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import type { ManagedEnrollmentCorrelationV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineInstallationPublicFactsV1Schema, type MachineInstallationPublicFactsV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import type { RetentionV1 } from '@happier-dev/protocol/machines/managed/retentionV1';
import { MachineProvisionerNativeExecResultV1Schema, MachineProvisionerOptionsResultV1Schema, projectMachineProvisionerSelectionV1,
    readMachineProvisionerPreparedLaunchV1, readMachineProvisionerSelectionForLaunchV1, type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';

const UTF8_DECODER = new TextDecoder();

type Policy = Readonly<{ allowedOrigins: readonly string[]; allowedHttpsHostSuffixes?: readonly string[];
    allowedMethods: readonly string[] }>;
type Materialize = PluginInvocationContext['services']['connectedAccounts']['materialize'];

export function createManagedMachineProviderEffectContext(input: Policy & Readonly<{
    pluginId: string; localId: string; signal: AbortSignal; fetch: OutboundIdentityFetch['fetch']; materialize: Materialize;
    /** The host identity a new server is made with, for the create call only. */
    guestHostPrivateKey?: string;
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
            machineProvisioners: { waitForNativeObservation: createManagedNativeObservationWait(input.signal),
                async materializeGuestHostCredential() {
                    if (!input.guestHostPrivateKey) throw new PluginError({ code: 'credential_unavailable' });
                    const bytes = new TextEncoder().encode(input.guestHostPrivateKey);
                    return { kind: 'bytes' as const, bytes, async dispose() { bytes.fill(0); } };
                } } } as unknown as PluginInvocationContext['services'],
    } as PluginInvocationContext;
}

type ProviderMachineProvisioner = NonNullable<DefinedPluginContributes['machineProvisioners']>[number];

type Provider = Readonly<{ manifest: Readonly<{ id: string; contributes: Readonly<{
    actions?: readonly Pick<NonNullable<DefinedPluginContributes['actions']>[number], 'id' | 'inputSchema'>[];
    machineProvisioners?: readonly Readonly<{ id: string; title?: MachineProvisionerContributionV1['title']; schemaVersion?: number; launchSchema?: MachineProvisionerContributionV1['launchSchema'];
        preparation?: MachineProvisionerContributionV1['preparation']; homeComputeOwnership?: true; billing?: ProviderMachineProvisioner['billing'];
        actions: Readonly<{ acquire: string; inspect: string; destroy: string; check?: string; options?: string; bootstrap?: string; power?: string; renew?: string }>;
        reconciliation?: Readonly<{ action: string; continueAcquire?: true }>; retention?: Readonly<{
            supportedIntents: readonly NonNullable<MachineProvisionerContributionV1['retention']>['supportedIntents'][number][];
            deletionNotices?: readonly NonNullable<NonNullable<MachineProvisionerContributionV1['retention']>['deletionNotices']>[number][] }>;
        bootstrapTransport?: Readonly<{ kind: string; exec: string; putFile?: string }> }>[] }> }>;
    activateAccount: (api: PluginAccountApi, target?: Readonly<{ artifactId: string; exportName: string }>) => void }>;

export function openManagedMachineProviderEffectHost(input: Policy & Readonly<{
    plugin: Provider; pluginId: string; localId: string; bindMaterializer(context: PluginInvocationContext): Materialize;
    signal: AbortSignal; fetch: OutboundIdentityFetch['fetch']; guestHostPrivateKey?: string;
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

/** The Home has no key it may use for this computer, so its provider was not asked. */
export class HostedKeyMissingError extends ManagedMachineNativeRefusal {}

/** Making a computer takes minutes with one key. A device renews a sign-in this long before its end as well. */
const SIGN_IN_RENEW_AHEAD_MS = 10 * 60_000;

export type HostedProviderOpenInput = Readonly<{
    managedId: string; requesterAccountId: string; requestId: string;
    pluginId: string; localId: string; credentialRef: HostedCredentialRef;
    orphanCleanup?: true;
    /** Only to stop, start, keep or delete this computer, or to look for it: one made with a connected account then uses the key on its own row. */
    made?: true;
}>;

export type OpenedHostedProvider = Readonly<{
    target: HostedProviderTarget;
    provider: Awaited<ReturnType<HostedProviderTarget['load']>>;
    policy: ReturnType<typeof readHostedMachineNetworkPolicy>;
    credential: string;
    account: Readonly<{ resourceId: string; resourceRevision: number }>;
    /** Still the key this computer was made with? To another account's key every computer is absent. */
    isKeyUnchangedSince(since: Date): Promise<boolean>;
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
    const provider = await target.load();
    const provisioner = provider.PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === target.localId);
    if (input.ifSupported && (!provisioner || !input.ifSupported(provisioner))) {
        return null;
    }
    const policy = readHostedMachineNetworkPolicy(target, provider.PLUGIN);
    const { credentialRef } = input;
    if (credentialRef.kind === 'home') {
        const own = await inReadSnapshot(tx => readHomeComputerKeyInTx(tx, input.managedId));
        // The operator took the provider or its key away; the computer itself is still there.
        if (!own) throw new HostedKeyMissingError('credential_unavailable');
        // The console only takes a new key that knows the computers made with the old one.
        return { target, provider, policy, credential: own.key, account: { resourceId: own.provider, resourceRevision: 1 },
            isKeyUnchangedSince: async () => true };
    }
    const { resourceId, resourceRevision } = credentialRef;
    const open = () => inTx(async tx => {
        const minted = await mintManagedMachineSecretUseInTx(tx, {
            managedMachineId: input.managedId, requesterAccountId: input.requesterAccountId,
            resourceId, expectedRevision: resourceRevision,
            jobId: input.requestId, workerIdentity: 'runtime_worker',
            hostedPreset: input.orphanCleanup ? 'orphan-cleanup' : true,
            expiresAt: new Date(Date.now() + 60_000),
        });
        if (!minted.ok) return null;
        const own = input.made
            ? await openMadeComputerCredentialInTx(tx, await tx.managedMachine.findUniqueOrThrow({ where: { id: input.managedId } }))
            : undefined;
        if (own !== undefined) emitHostedWorkerSecretAudit(minted.value, { outcome: own ? 'granted' : 'cloud_credential_missing', ownerAccountId: input.requesterAccountId });
        if (own === null) throw new HostedKeyMissingError('computer_key_unavailable');
        const grant = own ? { ok: true as const, value: own } : await readRuntimeWorkerWakeSecretInTx(tx, minted.value);
        if (!grant.ok) {
            if (grant.error === 'automation_rearm_required'
                || grant.error === 'automation_resource_consent_required'
                || grant.error === 'broker_operation_unavailable') {
                throw new HostedKeyMissingError(grant.error);
            }
            if (grant.error === 'hosted_worker_use_not_allowed') throw new HostedKeyMissingError('automation_resource_consent_required');
            // The person deleted the key or disconnected the account, so no later try finds one. The computer itself is still there.
            if (grant.error === 'resource_not_found' || grant.error === 'cloud_credential_missing') throw new HostedKeyMissingError('credential_unavailable');
            return null;
        }
        const { hostedWakeConfiguration, secretValue } = grant.value;
        return { isOwn: own !== undefined, signIn: 'signIn' in grant.value ? grant.value.signIn : undefined, credential: hostedWakeConfiguration && target.credential.kind === 'json'
            ? JSON.stringify({ ...hostedWakeConfiguration, token: secretValue })
            : secretValue };
    });
    let opened = await open();
    if (opened?.signIn && opened.signIn.expiresAtMs <= Date.now() + SIGN_IN_RENEW_AHEAD_MS) {
        const renewed = await renewHostedMachineSignIn({ ownerAccountId: input.requesterAccountId, ...opened.signIn,
            requestId: input.requestId, resource: credentialRef, provider });
        opened = await open();
        // One that still works for a few minutes is used all the same.
        if (opened?.signIn && opened.signIn.expiresAtMs <= Date.now()) {
            if (renewed === 'refused') {
                await reportManagedComputerCondition({ managedMachineId: input.managedId, cause: 'provider_sign_in',
                    credentialResourceId: resourceId, phase: 'open' });
                throw new ManagedMachineNativeRefusal('connected_service_credential_reconnect_required');
            }
            throw new ManagedMachineError('provider_unavailable');
        }
    }
    if (opened === null) throw new ManagedMachineError('provider_unavailable');
    if (!opened.isOwn && (!opened.signIn || opened.signIn.expiresAtMs > Date.now())) {
        await reportManagedComputerCondition({ managedMachineId: input.managedId, cause: 'provider_sign_in',
            credentialResourceId: resourceId, phase: 'recovered' });
    }
    // The revision the computer was made with: a later one may hold another team's key.
    return { target, provider, policy, credential: opened.credential,
        account: { resourceId, resourceRevision },
        isKeyUnchangedSince: opened.isOwn ? async () => true : since => inReadSnapshot(tx => isHostedWakeKeyUnchangedSinceInTx(tx, { resourceId, resourceRevision, since })) };
}

/** What the Home knows when it makes a computer from a preset by itself. */
type HostedGuest = Readonly<{
    preset: ManagedMachinePresetContentV1;
    guestCli: GuestCliIdentityV1;
    readHomeUrl(): Promise<string>;
    /** Happier answered on this computer before, so it isn't installed again. */
    installed?: true;
    /** Present when the caller reaches this server over SSH with its provisioned identity. */
    server?: Readonly<{
        keys: HostedServerSshKeys;
        credentialRef: Extract<ManagedBootstrapCarrierV1, { kind: 'ssh' }>['credentialRef'];
        correlation: ManagedEnrollmentCorrelationV1;
        enrolledMachineId?: string;
        homeTarget: ResolvedHomeTarget;
        reportHostKeyCondition?(phase: 'open' | 'recovered'): Promise<unknown>;
    }>;
}>;

type SandboxProvisionInput = Policy & Readonly<{
    plugin: Provider; pluginId: string; localId: string; bindMaterializer(context: PluginInvocationContext): Materialize;
    choices: Record<string, unknown>; managedId: string; retention: RetentionV1; signal: AbortSignal; fetch: OutboundIdentityFetch['fetch'];
    brokerDeadlineAt?: number;
    machinePoolId?: string | null;
    homeCompute?: Readonly<{ homeId: string; connectionId: string }>;
    retainedResult?: AcquireResultV1;
    recoverUnreportedSubmission?: boolean | 'lookup-only'; requestId?: string;
    /** Absent when the chosen image is known to hold Happier already. */
    guest?: HostedGuest;
    reportResult(result: AcquireResultV1, execution?: ManagedMachinePresetPreparationExecutionV1): Promise<void>;
}>;

type SandboxProvisionResult = Readonly<{
    nativeResource: JsonObject;
    installationMlDsa65PublicKey: Uint8Array;
    installation: MachineInstallationPublicFactsV1;
    nativeExecutor: HappierJsonExecutor;
    /** Happier runs as a service here, so it starts again with the computer. */
    service?: true;
    /** The setup rights Happier got on the server, recorded with the Machine as a person's device does. */
    metadata?: Readonly<Record<string, unknown>>;
    /** Ends the connection to the computer. */
    close?(): Promise<void>;
}>;

type OpenedProvisioner = ReturnType<typeof openManagedMachineProviderEffectHost>;
type NativeGuestCli = Pick<HostedGuest, 'guestCli' | 'readHomeUrl' | 'installed'>;

async function readPreparationGuest(input: SandboxProvisionInput, { provisioner, invoke }: OpenedProvisioner) {
    if (!provisioner.actions?.options) return undefined;
    const action = input.plugin.manifest.contributes.actions?.find(item => item.id === provisioner.actions?.options);
    if (!action?.inputSchema || !provisioner.launchSchema) throw new PluginError({ code: 'provider_unavailable' });
    const selectors = createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(action.inputSchema)).parse(input.choices);
    const options = MachineProvisionerOptionsResultV1Schema.parse(await invoke(provisioner.actions.options, selectors));
    const projection = projectMachineProvisionerSelectionV1({ options, launchSchema: provisioner.launchSchema,
        selection: readMachineProvisionerSelectionForLaunchV1(options, input.choices) });
    if (projection.kind !== 'ready') throw new PluginError({ code: 'provider_unavailable' });
    return projection.nativeFacts.preparationGuest;
}

function rethrowHostedGuestCliFailure(error: unknown): never {
    if (error instanceof SystemTaskExecutionError && ['guest_payload_missing', 'guest_architecture_unsupported', 'remote_command_failed'].includes(error.code)) {
        throw new ManagedMachineNativeRefusal(error.code, undefined, undefined, undefined, error);
    }
    throw error;
}

/** The choice a person's own device makes for the same preset: its prepared image when usable, otherwise the preset's own choices. */
async function selectPreparedExecution(input: SandboxProvisionInput, guest: HostedGuest, opened: OpenedProvisioner):
    Promise<ManagedMachinePresetPreparationExecutionV1 | undefined> {
    const { provisioner: { id, schemaVersion, launchSchema, preparation } } = opened;
    const { launch, prepared } = guest.preset;
    if (!launch || !prepared || !preparation || !launchSchema || schemaVersion === undefined) return undefined;
    const decision = await resolveManagedMachinePresetPreparationV1({ content: guest.preset, preparationDefaults: preparation,
        // The Home spends its own saved key, so it has no device key revision to compare.
        credentialConfigurations: prepared.binding.credentialConfigurations,
        readCliIdentity: async () => {
            try {
                const { source } = guest.guestCli;
                return (await resolveManagedGuestCliBuildIdentity({ guestCli: guest.guestCli, target: (await readPreparationGuest(input, opened))?.target,
                    homeUrl: source === 'home-payload' ? await guest.readHomeUrl() : '', fetchImpl: input.fetch, signal: input.signal })).identity;
            } catch (error) {
                input.signal.throwIfAborted();
                if (guest.guestCli.channel === 'alpha') rethrowHostedGuestCliFailure(error);
                // The image's own version still works when the current one cannot be named right now.
                return prepared.binding.cliIdentity;
            }
        } });
    if (decision.kind === 'cold') return undefined;
    const choices = readMachineProvisionerPreparedLaunchV1({ provisioner: launch.provider,
        descriptor: { id, schemaVersion, launchSchema, preparation }, artifact: decision.artifact });
    if (!choices.success) return undefined;
    // Rebuilding the image stays with the person's own device; this computer updates the image's version instead.
    const updateCli = decision.kind === 'rebuild' || decision.updateCli;
    return { launch: { ...launch, choices: choices.data as typeof launch.choices }, binaryPath: decision.binaryPath, ...(updateCli ? { updateCli } : {}),
        ...(decision.deferredSetup === undefined ? {} : { deferredSetup: decision.deferredSetup }) };
}

/** Address this Home's Happier inside a new computer, installing it first when the image does not hold it. */
async function openHostedGuestCli(input: Pick<SandboxProvisionInput, 'signal' | 'fetch'>, guest: NativeGuestCli, { provisioner, invoke }: OpenedProvisioner,
    resource: JsonObject, execution?: ManagedMachinePresetPreparationExecutionV1):
    Promise<Pick<SandboxProvisionResult, 'nativeExecutor' | 'service'>> {
    const { actions, bootstrapTransport: transport } = provisioner;
    if (transport?.kind !== 'native') throw new ManagedMachineNativeRefusal('provider_unavailable');
    if (!actions?.bootstrap || !transport.putFile) throw new PluginError({ code: 'provider_unavailable' });
    const { exec: execAction, putFile: putFileAction } = transport;
    const { signal } = input;
    const { guestCli } = guest;
    const native = createManagedNativeBootstrapIO({ resource: { value: resource } }, async (role, body) =>
        StrictJsonValueSchema.parse(await invoke(role === 'putFile' ? putFileAction : execAction, body)));
    const run: ManagedNativeBootstrapIO['exec'] = request => native.exec({ ...request, allowWake: false });
    const carrier = ManagedBootstrapCarrierV1Schema.parse(await invoke(actions.bootstrap, buildManagedBootstrapInput({ resource })));
    if (carrier.kind !== 'native') throw new PluginError({ code: 'provider_unavailable' });
    const startup = await resolveManagedNativeGuestStartup(carrier, run, signal, guestCli.channel);
    const wrap = (command: string) => buildManagedNativeGuestCommand(command, startup.home);
    const exec: ManagedNativeBootstrapIO['exec'] = request => run({ ...request, command: wrap(request.command) });
    const install = async () => {
        const homeUrl = guestCli.source === 'home-payload' ? await guest.readHomeUrl() : '';
        try {
            const { os, arch } = startup.platform ?? await probeManagedNativeGuestPlatform(exec, signal);
            return (await installManagedGuestCliViaRemoteDownload({ guestCli, channel: guestCli.channel, os, arch, homeUrl,
                remoteHomeDir: startup.home?.happyHomeDir, signal, fetchImpl: input.fetch,
                runRemoteText: command => exec({ command, signal }),
                transferArchive: ({ path, chunks }) => deliverManagedNativeArchive({ chunks, guestPath: path, resource, signal },
                    { exec, putFile: native.putFile }),
            })).binaryPath;
        } catch (error) {
            signal.throwIfAborted();
            // Without the package, or when this computer cannot install it, the Run says so instead of waiting.
            rethrowHostedGuestCliFailure(error);
        }
    };
    const binaryPath = execution && !execution.updateCli ? execution.binaryPath : guest.installed
        ? resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli', channel: guestCli.channel, remoteHomeDir: startup.home?.happyHomeDir })
        : await install();
    // Without a process start of its own, only the computer's enabled services come back after a stop.
    const service = startup.home ? undefined : true;
    if (service && (await exec({ command: buildKeepUserServicesRunningCommand(), signal })).status !== 0) throw new PluginError({ code: 'provider_unavailable' });
    const nativeExecutor = createNativeExecutor(invoke, execAction, resource,
        args => ['sh', '-c', wrap(buildRemoteHappierInvocationCommand({ binaryPath, args, channel: guestCli.channel }))]);
    return { nativeExecutor, ...(service ? { service } : {}) };
}

/** Run Happier inside a computer whose provider runs commands itself. */
function createNativeExecutor(invoke: OpenedProvisioner['invoke'], execAction: string, nativeResource: JsonObject,
    argvFor: (args: readonly string[]) => string[]): HappierJsonExecutor {
    return createHappierJsonExecutorFromTextRunner(async (args, options) => {
        options?.signal?.throwIfAborted();
        const parsed = MachineProvisionerNativeExecResultV1Schema.safeParse(await invoke(execAction, {
            resource: nativeResource, argv: argvFor(args), allowWake: false,
            ...(options?.input === undefined ? {} : { inputBase64: encodeBase64(Buffer.from(options.input)) }),
            ...(options?.timeoutMs == null ? {} : { timeoutMs: options.timeoutMs }),
        }));
        options?.signal?.throwIfAborted();
        if (!parsed.success || 'kind' in parsed.data) throw new ManagedMachineNativeRefusal('provider_unavailable');
        const { data } = parsed;
        const { observed, requestedBy } = data.termination;
        if (options?.timeoutMs != null && requestedBy.kind === 'timeout') {
            throw new SystemTaskExecutionError('native_command_timeout', 'The native provider ended the guest command at its execution limit.');
        }
        if (requestedBy.kind !== 'none' || observed.kind !== 'exit' || data.stdoutTruncated || data.stderrTruncated) {
            throw new ManagedMachineNativeRefusal('provider_unavailable');
        }
        return { status: observed.exitCode,
            stdout: UTF8_DECODER.decode(decodeBase64(data.stdoutBase64)),
            stderr: options?.includeStdoutInError === false ? '' : UTF8_DECODER.decode(decodeBase64(data.stderrBase64)) };
    });
}

/** Reopen the already allocated native computer using only its public provider resource. */
export async function openRetainedHostedNativeGuest(input: Parameters<typeof openManagedMachineProviderEffectHost>[0] & Readonly<{
    nativeResource: JsonObject;
    guest: NativeGuestCli;
}>) {
    return await openHostedGuestCli(input, input.guest, openManagedMachineProviderEffectHost(input), input.nativeResource);
}

async function readGuestInstallation(nativeExecutor: HappierJsonExecutor): Promise<MachineInstallationPublicFactsV1> {
    const keys = await nativeExecutor.runHappierText(['machine', 'installation-public-key', '--format=installation']);
    // Without the command this computer never becomes usable. Any other failure keeps the Run queued for the next attempt.
    if (keys.status === 126 || keys.status === 127) throw new ManagedMachineNativeRefusal('provider_unavailable');
    if (keys.status !== 0) throw new PluginError({ code: 'provider_unavailable' });
    try {
        return MachineInstallationPublicFactsV1Schema.parse(JSON.parse(keys.stdout));
    } catch {
        // The acquired resource is known and the guest returned an unusable key.
        // Settle the Run before the worker reaps it. A concurrent enrollment can still win.
        throw new ManagedMachineNativeRefusal('provider_unavailable');
    }
}

/** Causes that stay the same however often the Home tries again. Everything else, such as a server still starting, is retried. */
const TERMINAL_SERVER_SETUP_CODES = ['guest_payload_missing', 'guest_architecture_unsupported', 'dedicated_identity_unsupported', 'ssh_host_key_changed'];

/** Select the same host and login pair the provider installed, including across Home key rotation. */
export async function openHostedServerSsh(input: Omit<Parameters<typeof resolveHostedManagedSshBootstrap>[0], 'guestHostPublicKey'> & Readonly<{
    keys: NonNullable<HostedGuest['server']>['keys'];
    channel: ReturnType<typeof resolvePublicReleaseRingLabelForId>;
}>) {
    const { keys, channel, signal } = input;
    const { carrier, trustedHostKey } = await resolveHostedManagedSshBootstrap({ ...input, guestHostPublicKey: keys.active.host.publicKey });
    const identities = [{ trustedHostKey, ...keys.active.login }, ...keys.previous.flatMap(({ host, login }) => {
        const earlier = readManagedSshTrustedHostKey(carrier, host.publicKey);
        return earlier ? [{ trustedHostKey: earlier, ...login }] : [];
    })];
    return openHostedManagedSsh({ carrier, identities, channel, signal, homeFetchImpl: input.fetch });
}

/** Prepare a rented server the way a person's device does: its own user, Happier installed for it, and setup rights. */
async function openHostedServerCli(input: SandboxProvisionInput, guest: HostedGuest, server: NonNullable<HostedGuest['server']>,
    resource: Extract<AcquireResultV1, { kind: 'bound' }>['resource'], execution: ManagedMachinePresetPreparationExecutionV1 | undefined) {
    const { signal } = input;
    const { keys, credentialRef, correlation, enrolledMachineId, homeTarget } = server;
    const { guestCli } = guest;
    const channel = resolvePublicReleaseRingLabelForId(guestCli.channel);
    const enrollmentIdentity = MANAGED_SERVER_ENROLLMENT_IDENTITY_V1;
    let close: (() => Promise<void>) | undefined;
    try {
        const ssh = await openHostedServerSsh({ ...input, resource, credentialRef, keys, channel });
        close = ssh.close;
        await server.reportHostKeyCondition?.('recovered');
        if (guest.installed) {
            const binaryPath = execution && !execution.updateCli ? execution.binaryPath
                : resolveRemoteInstalledFirstPartyBinaryPath({ componentId: 'happier-cli', channel: guestCli.channel,
                    remoteHomeDir: DEDICATED_DAEMON_INSTALL_HOME });
            return { nativeExecutor: ssh.createExecutor({ enrollmentIdentity, installedBinaryPath: binaryPath }), close };
        }
        const { launch } = guest.preset;
        if (!launch) throw new ManagedMachineNativeRefusal('provider_unavailable');
        const { binaryPath } = await installRemoteCli({ channel, transport: ssh.transport, signal, bootstrap: {
            parsed: { relay: { relayUrl: homeTarget.applicationUrl }, homeTarget, managedEnrollment: correlation, enrollmentIdentity, guestCli },
            enrolledMachineId,
            ...(execution && !execution.updateCli ? { preparedCliPath: execution.binaryPath } : {}),
            context: { taskId: correlation.requestId, emit: () => {},
                prompt: async () => { throw new SystemTaskExecutionError('admission_unavailable', 'Nobody is there to answer.'); } },
            createPromptId: randomUUID,
            prepareManagedBootstrap: async ({ exec, binaryPath, context, channel }) => {
                await prepareDedicatedDaemonBootstrap({ row: { launch, enrollmentIdentity, enrolledMachineId }, correlation,
                    binaryPath, channel, exec, emit: context.emit, prompt: context.prompt, signal, createPromptId: randomUUID });
            },
        } });
        return { nativeExecutor: ssh.createExecutor({ enrollmentIdentity, installedBinaryPath: binaryPath }), close };
    } catch (error) {
        await close?.();
        signal.throwIfAborted();
        if (error instanceof SystemTaskExecutionError && TERMINAL_SERVER_SETUP_CODES.includes(error.code)) {
            if (error.code === 'ssh_host_key_changed') {
                await server.reportHostKeyCondition?.('open');
            }
            throw new ManagedMachineNativeRefusal(error.code, undefined, undefined, undefined, error);
        }
        throw error;
    }
}

function hostedMachineHasFiniteRun(input: Readonly<{ retention: RetentionV1; machinePoolId?: string | null }>): boolean {
    // A Pool member remains available to the Pool between Runs. Its quiet policy still applies.
    return !input.machinePoolId && input.retention.kind !== 'until-delete';
}

async function acquireHostedSandbox(input: SandboxProvisionInput, { context, provisioner, invoke }: OpenedProvisioner,
    choices: SandboxProvisionInput['choices'] | ManagedMachinePresetPreparationExecutionV1['launch']['choices'], allowContinuation: boolean, execution?: ManagedMachinePresetPreparationExecutionV1) {
    const server = input.guest?.server;
    const deadline = input.brokerDeadlineAt === undefined ? {} : { deadlineAt: input.brokerDeadlineAt };
    const finiteRun = hostedMachineHasFiniteRun(input) ? { finiteRun: true as const } : {};
    const report = async (value: unknown, recovery?: { previous?: AcquireResultV1 }) => {
        const result = AcquireResultV1Schema.parse(value);
        if (recovery && result.kind === 'rejected' && result.code !== 'managed_not_found') {
            // Only the provider's exact not-found settles a submitted create. Any other refused read keeps its handle, if one was reported.
            if (recovery.previous) return recovery.previous;
            throw new PluginError({ code: result.code });
        }
        if (!sameStrictJsonValue(result, recovery?.previous)) await input.reportResult(result, ...(execution ? [execution] : []));
        return result;
    };
    const recoverByCorrelation = async (previous: AcquireResultV1 | undefined) => {
        if (!provisioner.reconciliation?.action || !input.requestId) throw new PluginError({ code: 'provider_unavailable' });
        return await report(await invoke(provisioner.reconciliation.action, { correlation: {
            managedId: input.managedId, requestId: input.requestId, launch: choices, ...deadline, ...finiteRun,
        } }), { previous });
    };
    const acquireAction = provisioner.actions?.acquire;
    if (!acquireAction) throw new PluginError({ code: 'provider_unavailable' });
    const acquire = async () => await report(await invoke(acquireAction,
        { managedId: input.managedId, launch: choices, ...deadline, ...finiteRun,
            ...(input.homeCompute ? { homeCompute: input.homeCompute } : {}),
            ...(server ? { bootstrapPublicKey: server.keys.active.login.publicKey, guestHostPublicKey: server.keys.active.host.publicKey } : {}) }));
    const retained = input.retainedResult;
    const recover = retained?.kind === 'unknown' || input.recoverUnreportedSubmission === true
        || (!retained && input.recoverUnreportedSubmission === 'lookup-only');
    let result = recover ? await recoverByCorrelation(retained) : retained ?? await acquire();
    while (result.kind === 'pending' || result.kind === 'unknown') {
        if (result.kind === 'unknown') {
            if (input.recoverUnreportedSubmission === 'lookup-only') throw new PluginError({ code: 'outcome_unknown' });
            // The provider may have created the resource, so a repeated acquire could create a second billable one. Only a
            // provider that continues the same acquire is asked again, or whoever stopped before the create waits for ever.
            const continues = allowContinuation && provisioner.reconciliation?.continueAcquire && result.recovery.reason === MANAGED_NATIVE_NO_MATCH_V1;
            await context.services.machineProvisioners.waitForNativeObservation();
            result = continues ? await acquire() : await recoverByCorrelation(result);
        } else {
            if (!provisioner.reconciliation?.action) throw new PluginError({ code: 'provider_unavailable' });
            await context.services.machineProvisioners.waitForNativeObservation();
            result = await report(await invoke(provisioner.reconciliation.action,
                { nativeOperation: result.nativeOperationRef.value }), { previous: result });
        }
    }
    if (result.kind === 'rejected') throw new ManagedMachineNativeRefusal(result.code);
    if (result.kind !== 'bound') throw new PluginError({ code: 'provider_unavailable' });
    return result;
}

/** Allocate from public launch choices without opening an executor or entering the guest. */
export async function allocateHostedSandbox(input: Omit<SandboxProvisionInput, 'guest' | 'brokerDeadlineAt'>) {
    return await acquireHostedSandbox(input, openManagedMachineProviderEffectHost(input), input.choices, false);
}

export async function runManagedMachineProviderSandboxProvision(input: SandboxProvisionInput): Promise<SandboxProvisionResult> {
    const { guest } = input;
    const server = guest?.server;
    const opened = openManagedMachineProviderEffectHost({ ...input, guestHostPrivateKey: server?.keys.active.host.privateKey });
    const { provisioner } = opened;
    const transport = provisioner.bootstrapTransport;
    if (!provisioner.actions?.acquire || (server ? transport : transport?.kind !== 'native')) {
        throw new PluginError({ code: 'provider_unavailable' });
    }
    // One choice per computer: a computer that already exists keeps the one it was made with.
    const execution = guest && (guest.preset.preparationExecution
        ?? (input.retainedResult ? undefined : await selectPreparedExecution(input, guest, opened)));
    const choices = execution?.launch.choices ?? input.choices;
    const result = await acquireHostedSandbox(input, opened, choices, guest !== undefined, execution);
    const parsedResource = StrictJsonValueSchema.safeParse(result.resource.value);
    if (!parsedResource.success || !isJsonObject(parsedResource.data)) {
        throw new PluginError({ code: 'provider_unavailable' });
    }
    const nativeResource = parsedResource.data;
    const remoteHomeDir = guest ? undefined : (await readPreparationGuest(input, opened))?.remoteHomeDir;
    const { nativeExecutor, service, close } = guest && server
        ? { ...await openHostedServerCli(input, guest, server, result.resource, execution), service: true as const }
        : guest
            ? { ...await openHostedGuestCli(input, guest, opened, nativeResource, execution), close: undefined }
            : { nativeExecutor: createNativeExecutor(opened.invoke, transport!.exec, nativeResource,
                args => [remoteHomeDir ? posix.join(remoteHomeDir, 'bin', 'happier') : 'happier', ...args]),
                service: undefined, close: undefined };
    try {
        const installation = await readGuestInstallation(nativeExecutor);
        return { nativeResource, installationMlDsa65PublicKey: decodeBase64(installation.installationMlDsa65Pk, 'base64url'), installation, nativeExecutor,
            ...(service ? { service } : {}),
            ...(close ? { close, metadata: {
                [MachineAdminAccessFieldV1.field]: resolveManagedMachineEnrollmentAdminAccessV1(MANAGED_SERVER_ENROLLMENT_IDENTITY_V1),
            } } : {}) };
    } catch (error) {
        await close?.();
        throw error;
    }
}

/** One hosted guest bootstrap for the Home-native and Broker-funded paths: register with the Home, then start Happier. */
export async function runHostedGuestBootstrap({ service, ...params }: Parameters<typeof runManagedBootstrapRegistration>[0] & Readonly<{ service?: boolean }>): Promise<void> {
    await runManagedBootstrapRegistration(params);
    await startEnrolledHostedGuest({ executor: params.executor, signal: params.signal, service });
}

export async function startEnrolledHostedGuest({ executor, signal, service }: Readonly<{
    executor: HappierJsonExecutor;
    signal?: AbortSignal;
    service?: boolean;
}>): Promise<void> {
    signal?.throwIfAborted();
    if (service) await createEnrollMachineFlowExecutorFromHappierJsonExecutor({ executor }).installDaemonService!();
    else await executor.runHappierJson(['daemon', 'start', '--json'], { signal, includeStdoutInError: false });
}
