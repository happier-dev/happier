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
import { normalizeConnectedAccountConfiguredBase } from '@/plugins/runtime/connectedAccounts/configuredOrigins';
import { readScmRequesterCredentials } from '../accountScope';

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
    envAllowedNamesByPluginId?: ResolvedExecutablePluginRuntimeRegistry['envAllowedNamesByPluginId'];
    managedDependencies?: Pick<StablePluginManagedDependenciesHost, 'resolveExecutable'>;
    resolveConnectedAccountPurposeBindingOwner?: () => (
        Pick<StablePluginConnectedAccountsOwner, 'materialize'>
        // Optional: a host that cannot list accounts recognizes no configured deployment, which
        // is exactly what an absent projection should mean.
        & Partial<Pick<StablePluginConnectedAccountsOwner, 'getBinding' | 'listAccounts'>>
        & Partial<Pick<ConnectedAccountPurposeBindingOwner, 'resolveCurrentSessionPurposeBindingSnapshot'>>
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

/**
 * The configured service bases of every Connected Account bound to each hosting provider's
 * `authService`, keyed by qualified provider id, together with what the owner could publish.
 *
 * This is the one projection that lets a self-managed deployment be recognized at all: a forge
 * without a product-owned hostname cannot be told from any other host by a remote URL alone.
 * The Connected Account owner remains the authority — this reads what it already published and
 * neither stores, re-spells, nor selects among deployments.
 *
 * The listing is asked for the whole authorized inventory the canonical metadata seam admits, so
 * no SCM-local ceiling can elide a deployment the owner would have published. That seam has no
 * cursor, so an elision it does report, and a listing that refuses outright, are both carried to
 * the registry rather than flattened into "nothing is configured".
 */
async function resolveScmHostingConfiguredDeployments(
    input: ScmHostingProviderRuntimeRegistryInput,
    signal: AbortSignal,
): Promise<ReadonlyMap<string, ScmHostingProviderConfiguredDeployments>> {
    signal.throwIfAborted();
    const deploymentsByProviderId = new Map<string, ScmHostingProviderConfiguredDeployments>();
    const owner = resolveHostingConnectedAccountsOwner(input);
    const sessionId = readHostedSessionScope()?.sessionId;
    if (!owner?.listAccounts) return deploymentsByProviderId;
    const listAccounts = owner.listAccounts.bind(owner);
    // Each provider has its own authorized metadata read. Waiting for an unrelated
    // deployment inventory must not serialize local repository discovery.
    await Promise.all((input.contributes.scmHostingProviders ?? []).map(async (provider) => {
        signal.throwIfAborted();
        if (!provider.pluginId) return;
        const providerId = `${provider.pluginId}/${provider.definition.id}`;
        const authorization = resolveProviderPurposeAuthorization(input, providerId);
        if (!authorization) return;
        try {
            const listed = await listAccounts({
                ...authorization,
                ...(sessionId ? { sessionId } : {}),
                signal,
            });
            signal.throwIfAborted();
            deploymentsByProviderId.set(providerId, Object.freeze({
                bases: Object.freeze([...new Set(listed.accounts.flatMap(
                    (account) => [...account.connectedAccountBases],
                ))]),
                status: listed.status,
            }));
        } catch (error) {
            signal.throwIfAborted();
            const [service] = authorization.serviceRefs;
            const requestId = readPluginErrorRequestIdV1(error);
            const recovery = isPluginError(error) && service !== undefined
                ? ScmRepositoryIdentificationFailureV1Schema.safeParse({
                    providerKind: provider.definition.kind,
                    // The published snapshot has one code for a purpose without a usable account.
                    code: readUnavailableBindingReason(error) === undefined ? error.code : 'plugin_host_access_resource_not_selected',
                    ...(requestId === undefined ? {} : { requestId }),
                    hostingSignIn: { service, purpose: authorization.purpose },
                })
                : undefined;
            // One provider's unavailable account listing must not fail the whole registry or let
            // another provider inherit its bases — and it must not be read as an empty inventory.
            deploymentsByProviderId.set(providerId, Object.freeze({
                bases: Object.freeze([]),
                status: 'unavailable',
                ...(recovery?.success ? { repositoryIdentificationFailure: recovery.data } : {}),
            }));
        }
    }));
    return deploymentsByProviderId;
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
            const providerId = readRecord(readRecord(actionInput).provider).id;
            const authorization = typeof providerId === 'string' ? resolveProviderPurposeAuthorization(input, providerId) : null;
            const owner = readScmRequesterCredentials() ? undefined : input.resolveConnectedAccountPurposeBindingOwner?.();
            const snapshot = authorization && owner?.resolveCurrentSessionPurposeBindingSnapshot
                ? await owner.resolveCurrentSessionPurposeBindingSnapshot({ authorizedPurposes: [authorization], signal }) : null;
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

export function createHostScmHostingProviderRuntimeServices(
    input: ScmHostingProviderRuntimeRegistryInput,
): Omit<ScmHostingProviderRuntimeServices, 'resolveScmHostingProviderRegistry'> & Readonly<{
    resolveScmHostingProviderRegistry(options?: Readonly<{ signal?: AbortSignal }>): Promise<ResolvedScmHostingProviderRegistry>;
}> {
    const resolveScmHostingProviderRegistry = async (
        options?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<ResolvedScmHostingProviderRegistry> => {
        const signal = options?.signal ?? new AbortController().signal;
        return createHostScmHostingProviderOperationRegistry(
            input,
            await resolveScmHostingConfiguredDeployments(input, signal),
            signal,
            services,
        );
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
        let deployment: ReturnType<typeof normalizeConnectedAccountConfiguredBase>;
        try {
            deployment = normalizeConnectedAccountConfiguredBase(request.provider.baseUrl);
        } catch { return null; }
        if (deployment.origin !== origin) return null;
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
        if (!selected) return null;
        if (selected.connectedAccountBases.length > 0) {
            const matches = selected.connectedAccountBases.some((base) => {
                try { return normalizeConnectedAccountConfiguredBase(base).base === deployment.base; }
                catch { return false; }
            });
            if (!matches) return null;
        } else if (deployment.base !== deployment.origin) {
            return null;
        }
        // Fixed-origin services may publish no configured base. Only a bare
        // origin can use that retained seam: the canonical account runtime still
        // validates origin, and expectedAccount pins its exact selected identity.
        return { kind: 'account' as const, account: binding.account };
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
            const sessionId = readHostedSessionScope()?.sessionId;
            const target = await resolveBoundHostingAccount(
                owner,
                authorization,
                requestSnapshot,
                origin,
                authority,
                signal,
                sessionId,
            );
            if (!target) return { kind: 'missing', reason: 'credential_unavailable' };
            // The executing OS user's native login is never another person's credential.
            if (target.kind === 'unbound' && (('boundAccountOnly' in requestSnapshot && requestSnapshot.boundAccountOnly) || readScmRequesterCredentials())) {
                return { kind: 'missing', reason: 'account_unbound' };
            }
            const nativeService = target.kind === 'unbound'
                ? authorization.serviceRefs.find((service) => (
                    (input.contributes.connectedAccountDescriptors ?? []).some((descriptor) => (
                        descriptor.pluginId === service.pluginId
                        && descriptor.definition.id === service.localId
                        && descriptor.definition.authentication.native !== undefined
                    ))
                ))
                : undefined;
            if (target.kind === 'unbound' && !nativeService) {
                return { kind: 'missing', reason: 'account_unbound' };
            }
            const result = await owner.materialize({
                ...authorization,
                ...(sessionId ? { sessionId } : {}),
                ...(target.kind === 'account' ? { expectedAccount: target.account } : { nativeService }),
                request: createScmConnectedAccountMaterializationRequest(origin),
                signal,
            });
            assertHostingAuthCurrent(authority, options?.signal);
            let resultSnapshot: ReturnType<typeof snapshotHttpHeadersMaterialization>;
            try {
                resultSnapshot = snapshotHttpHeadersMaterialization(result);
            } finally {
                assertHostingAuthCurrent(authority, options?.signal);
            }
            if (!resultSnapshot) {
                return { kind: 'missing', reason: 'unsupported_materialization' };
            }
            const token = readScmHostingBearerToken(resultSnapshot.headers);
            if (!token) return { kind: 'missing', reason: target.kind === 'unbound' ? 'account_unbound' : 'credential_unavailable' };
            return {
                kind: 'available',
                token,
                ...(target.kind === 'account' ? { account: target.account } : {}),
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
            const sessionId = readHostedSessionScope()?.sessionId;
            const target = await resolveBoundHostingAccount(
                owner,
                authorization,
                requestSnapshot,
                origin,
                authority,
                signal,
                sessionId,
            );
            if (target?.kind !== 'account') return { kind: 'missing', reason: target ? 'account_unbound' : 'credential_unavailable' };
            const result = await owner.materialize({
                ...authorization,
                ...(sessionId ? { sessionId } : {}),
                expectedAccount: target.account,
                request: createScmConnectedAccountMaterializationRequest(origin),
                signal,
            });
            assertHostingAuthCurrent(authority, options?.signal);
            let resultSnapshot: ReturnType<typeof snapshotHttpHeadersMaterialization>;
            try {
                resultSnapshot = snapshotHttpHeadersMaterialization(result);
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
