import { AsyncLocalStorage } from 'node:async_hooks';
import { readScmHostingBearerToken, readScmHostingBasicCredentials } from '@happier-dev/plugin-sdk/scm/hosting';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readUnavailableBindingReason, type ConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { resolveRegistryConnectedAccountActionPurposeAuthorizations } from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import { ConnectedAccountHttpHeadersRequestSchema } from '@happier-dev/protocol/connect/connected-account-purposes';
import { ScmHostingProviderRefSchema } from '@happier-dev/protocol/scm/pullRequests';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type {
    HostingProviderRuntimeServices as ScmHostingProviderRuntimeServices,
} from '@happier-dev/plugin-sdk/scm/hosting';
import { z } from 'zod/mini';
import {
    type ResolvedScmHostingProviderRegistry,
    type ScmHostingProviderConfiguredDeployments,
} from './registry';
import { createHostScmHostingProviderRegistry } from './hostRegistry';
import { createDaemonSpawnToolResolutionContext } from '@/daemon/spawnHooks';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createStableManagedExecutableResolver } from '@/plugins/runtime/invocation/services/managedExecutableResolver';
import {
    readHostedSessionScope,
    sessionProcessEnvironment,
} from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { StablePluginManagedDependenciesHost } from '@/plugins/runtime/invocation/services/managedDependencies';
import { isPluginError, PluginError, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { ScmRepositoryIdentificationFailureV1Schema } from '@happier-dev/protocol/scm/workingSnapshot';

import {
    deriveScmHostingProviderConnectedAccountPurposeAuthorization,
} from '@/daemon/connectedServices/purposeBindings/deriveRegistryConnectedAccountPurposeAuthorizations';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import type {
    ResolvedConnectedAccountDescriptorContribution,
    ResolvedScmHostingProviderContribution,
} from '@/plugins/projection/registry/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { clonePluginPlainData } from '@/plugins/runtime/plainData';
import { readHostingProviderExecutionAuthority, readScmHostingActionExecutor } from './executionAuthority';
import {
    matchesSelectedConnectedAccountDeployment,
    normalizeConnectedAccountConfiguredBase,
} from '@/plugins/runtime/connectedAccounts/configuredOrigins';
import { isScmRequesterAccountWithheld, readScmRequesterCredentials } from '../accountScope';

const githubAppCloneToken = new AsyncLocalStorage<Readonly<{ providerId: string; host: string; token: string }>>();

/** One controller-side clone only; the existing Git transport still owns target execution. */
export function runWithGitHubAppCloneToken<T>(input: Readonly<{ providerId: string; host: string; token: string }>, run: () => T): T {
    return githubAppCloneToken.run(input, run);
}

type ScmHostingProviderRuntimeRegistryInput = Readonly<{
    contributes: Readonly<{
        scmHostingProviders?: readonly ResolvedScmHostingProviderContribution[];
        connectedAccountDescriptors?: readonly ResolvedConnectedAccountDescriptorContribution[];
        systemTools?: ResolvedExecutablePluginRuntimeRegistry['contributes']['systemTools'];
        actionsById?: ResolvedExecutablePluginRuntimeRegistry['contributes']['actionsById'];
    }>;
    scmHostingProvidersById: ResolvedExecutablePluginRuntimeRegistry['scmHostingProvidersById'];
    ensureHostingProvidersActivated?: () => Promise<void>;
    envAllowedNamesByPluginId?: ResolvedExecutablePluginRuntimeRegistry['envAllowedNamesByPluginId'];
    managedDependencies?: Pick<StablePluginManagedDependenciesHost, 'resolveExecutable'>;
    resolveConnectedAccountPurposeBindingOwner?: () => (
        Pick<StablePluginConnectedAccountsOwner, 'materialize'>
        // Optional: a host that cannot list accounts recognizes no configured deployment, which
        // is exactly what an absent projection should mean.
        & Partial<Pick<StablePluginConnectedAccountsOwner, 'getBinding' | 'listAccounts' | 'listConfiguredAccounts' | 'materializeScmHostingAccount'>>
        & Partial<Pick<ConnectedAccountPurposeBindingOwner, 'prepareOperationSelection' | 'resolveCurrentSessionPurposeBindingSnapshot'>>
    ) | null;
}>;

type ScmHostingProviderRuntimeTokenMaterializationRequest = Parameters<
    NonNullable<ScmHostingProviderRuntimeServices['resolveScmHostingTokenMaterialization']>
>[0];

type ScmHostingProviderRuntimeBasicAuthMaterializationRequest = Parameters<
    NonNullable<ScmHostingProviderRuntimeServices['resolveScmHostingBasicAuthMaterialization']>
>[0];

type ScmHostingProviderRuntimeMaterializationRequest =
    | ScmHostingProviderRuntimeTokenMaterializationRequest
    | ScmHostingProviderRuntimeBasicAuthMaterializationRequest;

const ScmHostingProviderRuntimeMaterializationRequestBaseSchema = z.strictObject({
    providerId: z.string().check(z.minLength(1)),
    host: z.string().check(z.minLength(1)),
    provider: ScmHostingProviderRefSchema,
    profileId: z.optional(z.nullable(z.string())),
});

const ScmHostingProviderRuntimeMaterializationRequestSchema = z.discriminatedUnion('kind', [
    z.extend(ScmHostingProviderRuntimeMaterializationRequestBaseSchema, {
        kind: z.literal('scm_hosting_token'),
        boundAccountOnly: z.optional(z.literal(true)),
    }),
    z.extend(ScmHostingProviderRuntimeMaterializationRequestBaseSchema, {
        kind: z.literal('scm_hosting_basic_auth'),
    }),
]);

function invalidHostingMaterializationPlainData(label: string): Error {
    return new Error(`${label} must contain strict plain data`);
}

function snapshotHostingPlainData<T>(value: T, label: string): T {
    try {
        return clonePluginPlainData(value, {
            path: label,
            invalid: () => invalidHostingMaterializationPlainData(label),
        });
    } catch {
        throw invalidHostingMaterializationPlainData(label);
    }
}

function normalizeHostingMaterializationRequest(
    request: ScmHostingProviderRuntimeMaterializationRequest,
    expectedKind: ScmHostingProviderRuntimeMaterializationRequest['kind'],
): ScmHostingProviderRuntimeMaterializationRequest {
    const snapshot = snapshotHostingPlainData(
        request,
        'SCM hosting materialization request',
    );
    const parsed = ScmHostingProviderRuntimeMaterializationRequestSchema.safeParse(snapshot);
    if (!parsed.success || parsed.data.kind !== expectedKind) {
        throw invalidHostingMaterializationPlainData('SCM hosting materialization request');
    }
    return snapshot;
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
    return value !== null
        && typeof value === 'object'
        && !Array.isArray(value)
        && Object.values(value).every((entry) => typeof entry === 'string');
}

function snapshotHttpHeadersMaterialization(
    value: unknown,
): Readonly<{ kind: 'httpHeaders'; headers: Readonly<Record<string, string>> }> | null {
    const label = 'SCM hosting materialization result';
    const snapshot = snapshotHostingPlainData(value, label);
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        throw invalidHostingMaterializationPlainData(label);
    }
    const record = snapshot as Readonly<Record<string, unknown>>;
    if (record.kind !== 'httpHeaders') return null;
    const headers = record.headers;
    if (!isStringRecord(headers)) {
        throw invalidHostingMaterializationPlainData(label);
    }
    return Object.freeze({
        kind: 'httpHeaders',
        headers,
    });
}

function assertHostingOperationCurrent(signal?: AbortSignal): void {
    if (signal?.aborted) throw new Error('SCM hosting operation was aborted');
}

export function resolveProviderPurposeAuthorization(
    input: Pick<ScmHostingProviderRuntimeRegistryInput, 'contributes'>,
    providerId: string,
): ReturnType<typeof deriveScmHostingProviderConnectedAccountPurposeAuthorization> {
    const provider = (input.contributes.scmHostingProviders ?? []).find((candidate) => (
        candidate.pluginId
        && `${candidate.pluginId}/${candidate.definition.id}` === providerId
    ));
    if (!provider) return null;
    const authorization =
        deriveScmHostingProviderConnectedAccountPurposeAuthorization(provider);
    if (!authorization) return null;
    const [service] = authorization.serviceRefs;
    if (!service) return null;
    const descriptorExists = (input.contributes.connectedAccountDescriptors ?? []).some(
        (candidate) => (
            candidate.pluginId === service.pluginId
            && candidate.definition.id === service.localId
        ),
    );
    return descriptorExists ? authorization : null;
}

function resolveHttpsOrigin(host: string): string | null {
    const normalized = host.trim();
    if (!normalized) return null;
    try {
        const parsed = new URL(
            normalized.includes('://') ? normalized : `https://${normalized}`,
        );
        if (
            parsed.protocol !== 'https:'
            || parsed.username
            || parsed.password
            || parsed.pathname !== '/'
            || parsed.search
            || parsed.hash
        ) {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

function isGitlabHostingProvider(input: ScmHostingProviderRuntimeRegistryInput, id: string): boolean {
    return (input.contributes.scmHostingProviders ?? []).some(provider =>
        provider.definition.kind === 'gitlab' && id === `${provider.pluginId}/${provider.definition.id}`);
}

function readHostingDeployment(base: string): ReturnType<typeof normalizeConnectedAccountConfiguredBase> | null {
    try { return normalizeConnectedAccountConfiguredBase(base); }
    catch { return null; }
}

function createScmConnectedAccountMaterializationRequest(origin: string) {
    return ConnectedAccountHttpHeadersRequestSchema.parse({
        kind: 'httpHeaders',
        origin: origin,
        headerNames: ['authorization'],
    });
}

/** Another person's request reads only their own connected accounts (decided once at the SCM ingress). */
function resolveHostingConnectedAccountsOwner(input: ScmHostingProviderRuntimeRegistryInput) {
    const requester = readScmRequesterCredentials();
    return requester ? requester.connectedAccounts : input.resolveConnectedAccountPurposeBindingOwner?.() ?? null;
}

/** Selected bases include Session, Team and pool bindings. Configured bases only identify
 * deployments owned by this requester. The binding owner still decides authentication. */
function resolveScmHostingDeploymentReads(
    input: ScmHostingProviderRuntimeRegistryInput,
    signal: AbortSignal,
) {
    signal.throwIfAborted();
    const owner = resolveHostingConnectedAccountsOwner(input);
    const sessionId = readHostedSessionScope()?.sessionId;
    const providers = !owner?.listAccounts && !owner?.listConfiguredAccounts ? []
        : (input.contributes.scmHostingProviders ?? []).flatMap(provider => {
            if (!provider.pluginId) return [];
            const id = `${provider.pluginId}/${provider.definition.id}`;
            const authorization = resolveProviderPurposeAuthorization(input, id);
            return authorization ? [{ id, kind: provider.definition.kind, authorization }] : [];
        });

    const listAccounts = owner?.listAccounts?.bind(owner);
    const listConfiguredAccounts = owner?.listConfiguredAccounts?.bind(owner);
    const selected = Promise.allSettled(providers.map(async ({ authorization }) =>
        await listAccounts?.({ ...authorization, ...(sessionId ? { sessionId } : {}), signal })));
    return {
        async read(includeConfigured: boolean): Promise<ReadonlyMap<string, ScmHostingProviderConfiguredDeployments>> {
            const [selectedResults, configuredResults] = await Promise.all([
                selected,
                includeConfigured && listConfiguredAccounts
                    ? Promise.allSettled(providers.map(async ({ authorization }) =>
                        await listConfiguredAccounts({ serviceRefs: authorization.serviceRefs, signal })))
                    : [],
            ]);
            signal.throwIfAborted();

            return new Map(providers.map(({ id, kind, authorization }, index) => {
                const listed = selectedResults[index];
                const configured = configuredResults[index];
                const selectedAccounts = listed.status === 'fulfilled' ? listed.value : undefined;
                const inventory = configured?.status === 'fulfilled' ? configured.value : undefined;
                const selectedError = listed.status === 'rejected' && (
                    inventory?.status !== 'complete' || readUnavailableBindingReason(listed.reason) !== 'unselected'
                );
                const configuredError = configured?.status === 'rejected';
                const error: unknown = selectedError ? listed.reason : configuredError ? configured.reason : undefined;
                const status = selectedError || configuredError || inventory?.status === 'unavailable' ? 'unavailable'
                    : inventory?.status === 'truncated' || selectedAccounts?.status === 'truncated' ? 'truncated' : 'complete';
                const [service] = authorization.serviceRefs;
                const requestId = readPluginErrorRequestIdV1(error);
                const recovery = isPluginError(error) && service !== undefined
                    ? ScmRepositoryIdentificationFailureV1Schema.safeParse({
                        providerKind: kind,
                        code: readUnavailableBindingReason(error) === undefined ? error.code : 'plugin_host_access_resource_not_selected',
                        ...(requestId === undefined ? {} : { requestId }),
                        hostingSignIn: { service, purpose: authorization.purpose },
                    })
                    : undefined;

                return [id, Object.freeze({
                    bases: Object.freeze([...new Set([
                        ...(selectedAccounts?.accounts ?? []).flatMap(account => account.connectedAccountBases),
                        ...(inventory?.bases ?? []),
                    ])]),
                    status,
                    ...(recovery?.success ? { repositoryIdentificationFailure: recovery.data } : {}),
                })] as const;
            }));
        },
    };
}

function createHostScmHostingProviderOperationRegistry(
    input: ScmHostingProviderRuntimeRegistryInput,
    configuredDeploymentsByProviderId: ReadonlyMap<string, ScmHostingProviderConfiguredDeployments> | undefined,
    signal: AbortSignal,
    runtimeServices: ScmHostingProviderRuntimeServices,
): ResolvedScmHostingProviderRegistry {
    return createHostScmHostingProviderRegistry(input, {
        runtimeServices,
        async prepareHostingProviderOperation({ action, input: actionInput }) {
            const execute = readScmHostingActionExecutor();
            const provider = ScmHostingProviderRefSchema.safeParse(readRecord(actionInput).provider).data;
            const authorization = provider ? resolveProviderPurposeAuthorization(input, provider.id) : null;
            const deployment = action && execute && provider && isGitlabHostingProvider(input, provider.id)
                ? readHostingDeployment(provider.baseUrl) : null;
            const requester = readScmRequesterCredentials();
            const owner = requester
                ? deployment && !isScmRequesterAccountWithheld(requester.account) ? requester.connectedAccounts : null
                : input.resolveConnectedAccountPurposeBindingOwner?.();
            const snapshot = authorization && owner?.resolveCurrentSessionPurposeBindingSnapshot
                ? await owner.resolveCurrentSessionPurposeBindingSnapshot({ authorizedPurposes: [authorization], signal,
                    ...(deployment ? { unselectedDeploymentBase: deployment.base } : {}) }) : null;
            if (!action || !execute) {
                if (snapshot?.teamResourceSelections.length) {
                    throw new PluginError({ code: 'plugin_connected_account_team_resource_unavailable',
                        message: 'This SCM hosting operation has no admitted Team credential Action',
                        details: { reason: 'scm_hosting_operation_action_unavailable' } });
                }
                return undefined;
            }
            const actionPurposes = resolveRegistryConnectedAccountActionPurposeAuthorizations({
                registry: input.contributes, qualifiedActionId: buildQualifiedPluginContributionKey(action),
            });
            const matching = authorization && actionPurposes?.filter(candidate =>
                candidate.serviceRefs.length === authorization.serviceRefs.length
                && candidate.serviceRefs.every(service => authorization.serviceRefs.some(declared =>
                    service.pluginId === declared.pluginId && service.localId === declared.localId)));
            if (!authorization || !snapshot || !matching || matching.length !== 1) {
                throw new PluginError({ code: 'plugin_connected_account_team_resource_unavailable',
                    message: 'SCM hosting Action credential selection is unavailable' });
            }
            const purpose = matching[0]!.purpose;
            const teamResourceSelections = snapshot.teamResourceSelections.map(selection => ({
                purpose, teamId: selection.teamId, selection: selection.selection,
            }));
            // Team selection owns its subsequent Action admission; its legacy disclosed
            // account projection must not turn into an unrelated personal binding.
            const bindings = teamResourceSelections.length ? [] : snapshot.bindings.map(binding => ({ ...binding, purpose }));
            return async () => await execute(action, actionInput, { purposes: [purpose], purposeBindings: { v: 1, bindings,
                ...(teamResourceSelections.length ? { teamResourceSelections } : {}) } });
        },
        ...(configuredDeploymentsByProviderId
            ? { configuredDeploymentsByProviderId }
            : {}),
    });
}

type RegistryOptions = Parameters<NonNullable<ScmHostingProviderRuntimeServices['resolveScmHostingProviderRegistry']>>[0];

export function createHostScmHostingProviderRuntimeServices(
    input: ScmHostingProviderRuntimeRegistryInput,
): Omit<ScmHostingProviderRuntimeServices, 'resolveScmHostingProviderRegistry'> & Readonly<{
    resolveScmHostingProviderRegistry(options?: RegistryOptions): Promise<ResolvedScmHostingProviderRegistry>;
}> {
    const resolveScmHostingProviderRegistry = async (
        options?: RegistryOptions,
    ): Promise<ResolvedScmHostingProviderRegistry> => {
        const signal = options?.signal ?? new AbortController().signal;
        signal.throwIfAborted();
        if (input.ensureHostingProvidersActivated) {
            const activation = input.ensureHostingProvidersActivated();
            await new Promise<void>((resolveActivation, rejectActivation) => {
                const onAbort = () => rejectActivation(signal.reason ?? new Error('Aborted'));
                if (signal.aborted) {
                    void activation.catch(() => undefined);
                    onAbort();
                    return;
                }
                signal.addEventListener('abort', onAbort, { once: true });
                activation.then(
                    () => {
                        signal.removeEventListener('abort', onAbort);
                        resolveActivation();
                    },
                    (error) => {
                        signal.removeEventListener('abort', onAbort);
                        rejectActivation(error);
                    },
                );
            });
            signal.throwIfAborted();
        }
        const deploys = resolveScmHostingDeploymentReads(input, signal);
        const registry = async (includeConfigured: boolean) => createHostScmHostingProviderOperationRegistry(
            input, await deploys.read(includeConfigured), signal, services,
        );
        const statusRemotes = options?.statusRemotes;
        if (statusRemotes === undefined) return await registry(true);
        const selected = await registry(false);
        return statusRemotes.some(remote => selected.detectRemote(remote).kind === 'unknown')
            ? await registry(true)
            : selected;
    };
    const captureHostingAuthAuthority = (providerId: string) => {
        const authority = readHostingProviderExecutionAuthority();
        if (!authority) {
            throw new Error('SCM hosting authentication requires a provider-qualified invocation');
        }
        const qualifiedId = `${authority.pluginId}/${authority.contributionId}`;
        if (providerId !== qualifiedId) {
            throw new Error('SCM hosting authentication provider authority does not match the request');
        }
        return Object.freeze({ ...authority, qualifiedId });
    };
    const assertHostingAuthCurrent = (
        authority: ReturnType<typeof captureHostingAuthAuthority>,
        signal?: AbortSignal,
    ): void => {
        assertHostingOperationCurrent(signal);
        const current = input.scmHostingProvidersById.get(authority.qualifiedId);
        if (!current || current.occurrenceId !== authority.occurrenceId) {
            throw new Error('SCM hosting authentication generation is stale');
        }
    };
    async function resolveBoundHostingAccount(
        owner: NonNullable<ReturnType<NonNullable<ScmHostingProviderRuntimeRegistryInput['resolveConnectedAccountPurposeBindingOwner']>>>,
        authorization: NonNullable<ReturnType<typeof resolveProviderPurposeAuthorization>>,
        request: ScmHostingProviderRuntimeMaterializationRequest,
        origin: string,
        authority: ReturnType<typeof captureHostingAuthAuthority>,
        signal: AbortSignal,
        sessionId: string | undefined,
    ) {
        if (!owner.getBinding || !owner.listAccounts) return null;
        const deployment = readHostingDeployment(request.provider.baseUrl);
        if (!deployment || deployment.origin !== origin) return null;
        // Two independent reads of the same request's owner, in parallel; the inventory's
        // own failure matters only once a binding exists, as it did when it was read second.
        const ownerRequest = { ...authorization, ...(sessionId ? { sessionId } : {}), signal };
        const [binding, listing] = await Promise.all([owner.getBinding(ownerRequest),
            owner.listAccounts(ownerRequest).then(listed => ({ listed }), (error: unknown) => ({ error }))]);
        assertHostingAuthCurrent(authority, signal);
        if (!binding) return { kind: 'unbound' as const };
        if ('error' in listing) throw listing.error;
        const { listed } = listing;
        const selected = listed.accounts.find((account) => sameQualifiedConnectedAccountRef(account.account, binding.account));
        if (!selected || !matchesSelectedConnectedAccountDeployment(selected.connectedAccountBases, deployment)) return null;
        // Fixed-origin services may publish no configured base. Only a bare
        // origin can use that retained seam: the canonical account runtime still
        // validates origin, and expectedAccount pins its exact selected identity.
        return { kind: 'account' as const, account: binding.account };
    }
    async function materializeHostingAccount(
        owner: NonNullable<ReturnType<typeof resolveHostingConnectedAccountsOwner>>,
        authorization: NonNullable<ReturnType<typeof resolveProviderPurposeAuthorization>>,
        request: ScmHostingProviderRuntimeMaterializationRequest,
        origin: string,
        authority: ReturnType<typeof captureHostingAuthAuthority>,
        signal: AbortSignal,
    ) {
        const sessionId = readHostedSessionScope()?.sessionId;
        const scope = { ...authorization, ...(sessionId ? { sessionId } : {}), signal };
        const materializationRequest = createScmConnectedAccountMaterializationRequest(origin);
        if (owner.materializeScmHostingAccount
            && isGitlabHostingProvider(input, authority.qualifiedId)) {
            const deployment = readHostingDeployment(request.provider.baseUrl);
            if (!deployment || deployment.origin !== origin || request.provider.id !== authority.qualifiedId) {
                return { kind: 'unavailable' as const };
            }
            return owner.materializeScmHostingAccount({ ...scope, deployment, request: materializationRequest });
        }
        const target = await resolveBoundHostingAccount(owner, authorization, request, origin, authority, signal, sessionId);
        if (!target) return { kind: 'unavailable' as const };
        if (target.kind === 'account') return { kind: 'materialized' as const, account: target.account,
            materialization: await owner.materialize({ ...scope, expectedAccount: target.account, request: materializationRequest }) };
        // The executing OS user's native login is never another person's credential.
        const nativeService = request.kind === 'scm_hosting_token'
            && !('boundAccountOnly' in request && request.boundAccountOnly) && !readScmRequesterCredentials()
            ? authorization.serviceRefs.find(service => (input.contributes.connectedAccountDescriptors ?? []).some(descriptor =>
                descriptor.pluginId === service.pluginId && descriptor.definition.id === service.localId
                && descriptor.definition.authentication.native !== undefined))
            : undefined;
        if (!nativeService) return { kind: 'unbound' as const };
        return { kind: 'materialized' as const, account: undefined,
            materialization: await owner.materialize({ ...scope, nativeService, request: materializationRequest }) };
    }

    const services = {
        async resolveScmHostingTokenMaterialization(
            request: ScmHostingProviderRuntimeTokenMaterializationRequest,
            options,
        ) {
            const requestSnapshot = normalizeHostingMaterializationRequest(
                request,
                'scm_hosting_token',
            );
            const authority = captureHostingAuthAuthority(requestSnapshot.providerId);
            assertHostingAuthCurrent(authority, options?.signal);
            const authorization = resolveProviderPurposeAuthorization(
                input,
                requestSnapshot.providerId,
            );
            if (!authorization) return { kind: 'missing', reason: 'unsupported_provider' };
            const origin = resolveHttpsOrigin(requestSnapshot.host);
            if (!origin) return { kind: 'missing', reason: 'unsupported_host' };
            if (requestSnapshot.profileId?.trim()) {
                return { kind: 'missing', reason: 'credential_unavailable' };
            }
            if (readScmRequesterCredentials()?.publicRepositoryRead) {
                return { kind: 'missing', reason: 'account_unbound' };
            }
            const appClone = githubAppCloneToken.getStore();
            if (appClone && requestSnapshot.provider.kind === 'github'
                && requestSnapshot.providerId === appClone.providerId && requestSnapshot.host === appClone.host) {
                return { kind: 'available', token: appClone.token };
            }
            const owner = resolveHostingConnectedAccountsOwner(input);
            if (!owner) return { kind: 'missing', reason: 'credential_unavailable' };
            const signal = options?.signal ?? new AbortController().signal;
            const result = await materializeHostingAccount(owner, authorization, requestSnapshot, origin, authority, signal);
            assertHostingAuthCurrent(authority, options?.signal);
            if (result.kind !== 'materialized') {
                return { kind: 'missing', reason: result.kind === 'unbound' ? 'account_unbound' : 'credential_unavailable' };
            }
            let resultSnapshot: ReturnType<typeof snapshotHttpHeadersMaterialization>;
            try {
                resultSnapshot = snapshotHttpHeadersMaterialization(result.materialization);
            } finally {
                assertHostingAuthCurrent(authority, options?.signal);
            }
            if (!resultSnapshot) {
                return { kind: 'missing', reason: 'unsupported_materialization' };
            }
            const token = readScmHostingBearerToken(resultSnapshot.headers);
            if (!token) return { kind: 'missing', reason: result.account ? 'credential_unavailable' : 'account_unbound' };
            return {
                kind: 'available',
                token,
                ...(result.account ? { account: result.account } : {}),
            };
        },
        async resolveScmHostingBasicAuthMaterialization(
            request: ScmHostingProviderRuntimeBasicAuthMaterializationRequest,
            options,
        ) {
            const requestSnapshot = normalizeHostingMaterializationRequest(
                request,
                'scm_hosting_basic_auth',
            );
            const authority = captureHostingAuthAuthority(requestSnapshot.providerId);
            assertHostingAuthCurrent(authority, options?.signal);
            const authorization = resolveProviderPurposeAuthorization(
                input,
                requestSnapshot.providerId,
            );
            if (!authorization) return { kind: 'missing', reason: 'unsupported_provider' };
            const origin = resolveHttpsOrigin(requestSnapshot.host);
            if (!origin) return { kind: 'missing', reason: 'unsupported_host' };
            if (requestSnapshot.profileId?.trim()) {
                return { kind: 'missing', reason: 'credential_unavailable' };
            }
            const owner = resolveHostingConnectedAccountsOwner(input);
            if (!owner) return { kind: 'missing', reason: 'credential_unavailable' };
            const signal = options?.signal ?? new AbortController().signal;
            const result = await materializeHostingAccount(owner, authorization, requestSnapshot, origin, authority, signal);
            assertHostingAuthCurrent(authority, options?.signal);
            if (result.kind !== 'materialized') {
                return { kind: 'missing', reason: result.kind === 'unbound' ? 'account_unbound' : 'credential_unavailable' };
            }
            let resultSnapshot: ReturnType<typeof snapshotHttpHeadersMaterialization>;
            try {
                resultSnapshot = snapshotHttpHeadersMaterialization(result.materialization);
            } finally {
                assertHostingAuthCurrent(authority, options?.signal);
            }
            if (!resultSnapshot) {
                return { kind: 'missing', reason: 'unsupported_materialization' };
            }
            const credentials = readScmHostingBasicCredentials(resultSnapshot.headers);
            if (!credentials) {
                return { kind: 'missing', reason: 'credential_unavailable' };
            }
            return {
                kind: 'available',
                username: credentials.username,
                password: credentials.password,
            };
        },
        async executeCommand(request, options) {
                const authority = readHostingProviderExecutionAuthority();
                if (!authority) {
                    throw new Error('SCM hosting command execution requires a provider-qualified invocation');
                }
                const qualifiedId = `${authority.pluginId}/${authority.contributionId}`;
                const current = input.scmHostingProvidersById.get(qualifiedId);
                if (!current || current.occurrenceId !== authority.occurrenceId) {
                    throw new Error('SCM hosting command execution generation is stale');
                }
                if (options?.signal?.aborted) {
                    throw new Error('SCM hosting command execution was aborted');
                }
                // A provider CLI runs under the executing OS user's own login, never another person's account.
                if (readScmRequesterCredentials()) {
                    throw new PluginError({ code: 'credential_unavailable', message: 'Connect a hosting account to use this provider here' });
                }
                const signal = options?.signal ?? new AbortController().signal;
                const inheritedEnvironment = sessionProcessEnvironment();
                const systemToolContext = createDaemonSpawnToolResolutionContext({ processEnv: inheritedEnvironment, signal });
                const executableResolver = createStableManagedExecutableResolver({
                    systemTools: input.contributes.systemTools ?? [],
                    managedDependencies: input.managedDependencies ?? {
                        async resolveExecutable() {
                            throw new PluginError({
                                code: 'plugin_managed_dependency_unavailable',
                                message: 'Managed dependency execution is unavailable in the SCM hosting host',
                            });
                        },
                    },
                    async resolveSystemTool(request) {
                        const resolved = await systemToolContext.resolveSystemTool({
                            toolId: request.toolId,
                            lookupNames: request.executableNames,
                            reason: 'Execute the declared SCM hosting-provider command',
                        });
                        if (!resolved.ok) {
                            throw new PluginError({ code: 'plugin_system_tool_unavailable', message: 'System tool is unavailable' });
                        }
                        return { toolId: request.toolId, command: resolved.command, args: resolved.args };
                    },
                });
                const service = createStablePluginExecService({
                    inheritedEnvironment,
                    signal,
                    isOccurrenceCurrent: () => {
                        const latest = input.scmHostingProvidersById.get(qualifiedId);
                        return latest?.occurrenceId === authority.occurrenceId;
                    },
                    resolveExecutable: async (executable) => await executableResolver(executable, authority.pluginId),
                    async resolvePath() {
                        throw new PluginError({ code: 'plugin_exec_cwd_denied', message: 'SCM hosting commands do not accept plugin paths' });
                    },
                });
                const result = await service.run({
                    executable: request.executable,
                    args: request.args,
                    timeoutMs: request.timeoutMs,
                    ...(request.env ? { env: request.env } : {}),
                    maxStdoutBytes: request.maxStdoutBytes ?? 4 * 1024 * 1024,
                    maxStderrBytes: request.maxStderrBytes ?? 4 * 1024 * 1024,
                }, options);
                const observed = result.termination.observed;
                return Object.freeze({
                    ok: observed.kind === 'exit' && observed.exitCode === 0,
                    stdout: Buffer.from(result.stdout).toString('utf8'),
                    stderr: Buffer.from(result.stderr).toString('utf8'),
                    exitCode: observed.kind === 'exit' ? observed.exitCode : null,
                });
        },
        resolveScmHostingProviderRegistry,
    } satisfies ScmHostingProviderRuntimeServices;
    return Object.freeze(services);
}
