import { ScmHostingOperationSchemasV1 } from '@happier-dev/protocol/scm/hostingProviderOperations';
import type { ScmHostingOperationActionsV1, ScmHostingOperationV1 } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { projectPluginActionFailureCode } from '@happier-dev/protocol/plugins/actions/invocation';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import type { ActionExecuteResult, JsonValue } from '@happier-dev/protocol';
import { ScmHostingProviderKindSchema } from '@happier-dev/protocol/scm/pullRequests';
import type { ScmHostingProviderContribution, ScmHostingProviderKind } from '@happier-dev/protocol';
import type {
    HostingProviderResolvedRemote,
    HostingProviderRegistryDiagnostic,
    HostingProviderPullRequestCheckoutCapability,
    HostingProviderPullRequestsCapability,
    HostingProviderRepositoryCloneCapability,
    HostingProviderRepositoryPublishingCapability,
    HostingProviderRoutingCapability,
    HostingProviderRuntimeServices,
    HostingProviderRuntimeRegistration as ScmHostingProviderRuntimeRegistration,
} from '@happier-dev/plugin-sdk/scm/hosting';
import { createGuardedRuntimeView } from '@/plugins/runtime/guardedRuntimeView';

import { runWithHostingProviderExecutionAuthority } from './executionAuthority';

export type ScmHostingProviderDescriptor = Readonly<Omit<ScmHostingProviderContribution, 'title'> & {
    pluginId?: string;
    displayName: string;
    urlSafety?: Readonly<{
        allowedSchemes: readonly string[];
        allowedBaseUrls: readonly string[];
        allowedOrigins: readonly string[];
    }>;
}>;

export type ScmHostingProviderRuntimeBinding = Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ScmHostingProviderRuntimeRegistration;
}>;

export function runWithScmHostingProviderBinding<T>(binding: ScmHostingProviderRuntimeBinding, run: () => T): T {
    return runWithHostingProviderExecutionAuthority({
        pluginId: binding.pluginId,
        occurrenceId: binding.occurrenceId,
        contributionId: binding.registration.id,
    }, run);
}

type ScmHostingProviderRegistryDiagnostic = HostingProviderRegistryDiagnostic;

type ResolvedScmHostingProvider = ScmHostingProviderDescriptor & Readonly<{
    runtime?: ScmHostingProviderRuntimeBinding;
    /**
     * The configured service bases owned by the Connected Accounts bound to this provider's
     * `authService`, as the Connected Account owner published them. A provider with no
     * product-owned hostname resolves its own remotes against these; the host supplies them so
     * no plugin has to keep a second deployment inventory.
     */
    connectedAccountBases?: readonly string[];
}>;

/**
 * What the Connected Account owner could publish about one hosting provider's configured
 * deployments. `complete` is the only status under which a missing base proves the deployment is
 * not configured: the owner's bounded metadata listing has no cursor and reports its own elision
 * as `truncated`, and a listing that could not be read at all is `unavailable`. Whatever bases did
 * arrive stay usable either way — an incomplete inventory narrows what can be recognized, never
 * what a recognized base means.
 */
export type ScmHostingProviderConfiguredDeployments = Readonly<{
    bases: readonly string[];
    status: 'complete' | 'truncated' | 'unavailable';
    repositoryIdentificationFailure?: HostingProviderRegistryDiagnostic['repositoryIdentificationFailure'];
}>;

type ScmHostingProviderRemoteDetectionInput = Readonly<{
    remoteName: string | null;
    remoteUrl: string;
}>;

type UnresolvedScmHostingProvider = Readonly<{
    id: 'unknown';
    kind: 'unknown';
    displayName: string;
    remoteName?: string | null;
    unsupportedReason: string;
}>;

type ScmHostingProviderResolvedRemote = Readonly<{
    id: string;
    kind: ScmHostingProviderKind;
    displayName: string;
    baseUrl: string;
    repositoryWebUrl?: string;
    nameWithOwner?: string;
    remoteName?: string;
    urlSafety: Readonly<{
        allowedSchemes: string[];
        allowedBaseUrls?: string[];
        allowedOrigins?: string[];
    }>;
}>;

type ScmHostingProviderRemoteDetectionResult =
    | Readonly<{
        kind: 'resolved';
        providerId: string;
        provider: ScmHostingProviderResolvedRemote;
    }>
    | Readonly<{
        kind: 'unknown';
        provider: UnresolvedScmHostingProvider;
    }>;

type ScmHostingProviderCompareUrlResult =
    | Readonly<{
        kind: 'resolved';
        url: string;
    }>
    | Readonly<{
        kind: 'unsupported';
        reason: 'unknown_provider' | 'adapter_unavailable' | 'unsupported_by_provider';
        provider: HostingProviderResolvedRemote | UnresolvedScmHostingProvider;
    }>;

export type ResolvedScmHostingProviderRegistry = Readonly<{
    providers: readonly ResolvedScmHostingProvider[];
    providersById: ReadonlyMap<string, ResolvedScmHostingProvider>;
    diagnostics: readonly ScmHostingProviderRegistryDiagnostic[];
    getProvider: (id: string) => ResolvedScmHostingProvider | undefined;
    getRouting: (id: string) => HostingProviderRoutingCapability | undefined;
    getPullRequests: (id: string) => HostingProviderPullRequestsCapability | undefined;
    getPullRequestCheckout: (id: string) => HostingProviderPullRequestCheckoutCapability | undefined;
    getRepositoryPublishing: (id: string) => HostingProviderRepositoryPublishingCapability | undefined;
    getRepositoryClone: (id: string) => HostingProviderRepositoryCloneCapability | undefined;
    listDeployments?: (input?: Readonly<{
        providerId?: string;
        providerKind?: string;
        remote?: ScmHostingProviderRemoteDetectionInput;
    }>) => readonly ScmHostingProviderResolvedRemote[];
    detectRemote: (input: ScmHostingProviderRemoteDetectionInput) => ScmHostingProviderRemoteDetectionResult;
    buildCompareUrl: (input: Readonly<{
        provider: HostingProviderResolvedRemote | UnresolvedScmHostingProvider;
        base: string;
        head: string;
    }>) => ScmHostingProviderCompareUrlResult;
}>;

function createMissingScmHostingProviderDescriptorDiagnostic(params: Readonly<{
    pluginId: string;
    providerId: string;
}>): ScmHostingProviderRegistryDiagnostic {
    return {
        code: 'scm_hosting_provider_registration_missing_descriptor',
        pluginId: params.pluginId,
        providerId: params.providerId,
        message: `Plugin '${params.pluginId}' registered SCM hosting provider '${params.providerId}' without a matching static descriptor`,
    };
}

function createScmHostingProviderPluginMismatchDiagnostic(params: Readonly<{
    descriptorPluginId: string;
    registrationPluginId: string;
    providerId: string;
}>): ScmHostingProviderRegistryDiagnostic {
    return {
        code: 'scm_hosting_provider_registration_plugin_mismatch',
        pluginId: params.registrationPluginId,
        providerId: params.providerId,
        message: `Plugin '${params.registrationPluginId}' registered SCM hosting provider '${params.providerId}' declared by plugin '${params.descriptorPluginId}'`,
    };
}

function createDuplicateScmHostingProviderDiagnostic(params: Readonly<{
    existingPluginId?: string;
    pluginId?: string;
    providerId: string;
}>): ScmHostingProviderRegistryDiagnostic {
    const pluginId = params.pluginId?.trim() || 'unknown';
    const existingPluginId = params.existingPluginId?.trim() || 'unknown';
    return {
        code: 'scm_hosting_provider_duplicate',
        pluginId,
        providerId: params.providerId,
        message: `Duplicate SCM hosting provider '${params.providerId}' from plugin '${pluginId}' conflicts with plugin '${existingPluginId}'`,
    };
}

function createIncompleteScmHostingProviderConfiguredDeploymentsDiagnostic(params: Readonly<{
    pluginId?: string;
    providerId: string;
    status: 'truncated' | 'unavailable';
    repositoryIdentificationFailure?: HostingProviderRegistryDiagnostic['repositoryIdentificationFailure'];
}>): ScmHostingProviderRegistryDiagnostic {
    const pluginId = params.pluginId?.trim() || 'unknown';
    return params.status === 'truncated'
        ? {
            code: 'scm_hosting_provider_configured_deployments_truncated',
            pluginId,
            providerId: params.providerId,
            message: `SCM hosting provider '${params.providerId}' from plugin '${pluginId}' read only part of its configured Connected Account deployments`,
        }
        : {
            code: 'scm_hosting_provider_configured_deployments_unavailable',
            pluginId,
            providerId: params.providerId,
            message: `SCM hosting provider '${params.providerId}' from plugin '${pluginId}' could not read its configured Connected Account deployments`,
            ...(params.repositoryIdentificationFailure === undefined ? {}
                : { repositoryIdentificationFailure: params.repositoryIdentificationFailure }),
        };
}

function readScmHostingProviderUrlSafety(
    provider: ScmHostingProviderDescriptor,
): NonNullable<ScmHostingProviderDescriptor['urlSafety']> {
    return Object.freeze({
        allowedSchemes: provider.urlSafety?.allowedSchemes?.length
            ? Object.freeze([...provider.urlSafety.allowedSchemes])
            : Object.freeze(['https:']),
        allowedBaseUrls: Object.freeze([...(provider.urlSafety?.allowedBaseUrls ?? [])]),
        allowedOrigins: Object.freeze([...(provider.urlSafety?.allowedOrigins ?? [])]),
    });
}

/** Host-only preparation captures the selected credential before any remote effect. */
export type PrepareScmHostingProviderOperation = (input: Readonly<{
    action?: Readonly<{ pluginId: string; localId: string }>;
    input: JsonValue;
}>) => Promise<(() => Promise<ActionExecuteResult>) | undefined>;

function bindRuntimeCapability<TCapability extends object>(
    binding: ScmHostingProviderRuntimeBinding,
    target: TCapability,
    operationActions?: ScmHostingOperationActionsV1,
    prepareOperation?: PrepareScmHostingProviderOperation,
    runtimeServices?: HostingProviderRuntimeServices,
): TCapability {
    const boundMethods = new Map<PropertyKey, Function>();
    // Registration already published a frozen, receiver-bound callback map.
    // This consumer adds only its execution-authority context at invocation;
    // rebuilding descriptors here would create a second runtime topology.
    return createGuardedRuntimeView({
        owner: target,
        guard: (value, property) => {
            if (typeof value !== 'function') return value;
            const method = value as (...args: readonly unknown[]) => unknown;
            const cached = boundMethods.get(property);
            if (cached) return cached;
            const bound = Object.freeze((...args: readonly unknown[]) => runWithScmHostingProviderBinding(
                binding,
                () => {
                    const invokeLocal = () => Reflect.apply(method, target, runtimeServices
                        ? [{ ...readRecord(args[0]), runtimeServices: readRecord(args[0]).runtimeServices ?? runtimeServices }, ...args.slice(1)]
                        : args);
                    const operation = prepareOperation && typeof property === 'string'
                        && Object.hasOwn(ScmHostingOperationSchemasV1, property) ? property as ScmHostingOperationV1 : null;
                    if (!operation || !prepareOperation) return invokeLocal();
                    const localId = operationActions?.[operation];
                    if (operationActions && !localId) throw Object.assign(new Error('SCM hosting Action is unavailable'), {
                        errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE, effectNotApplied: true,
                    });
                    const { runtimeServices: _services, signal: _signal, ...input } = readRecord(args[0]);
                    return (async () => {
                        const invoke = await prepareOperation({
                            ...(localId ? { action: { pluginId: binding.pluginId, localId } } : {}),
                            input: projectNativeJsonValueForTransport(input),
                        });
                        if (!invoke) return invokeLocal();
                        const result = await invoke();
                        if (result.ok) {
                            const parsed = ScmHostingOperationSchemasV1[operation].result.safeParse(result.result);
                            if (parsed.success) return parsed.data;
                            throw Object.assign(new Error(`SCM hosting ${operation} returned an invalid response`), {
                                errorCode: SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                            });
                        }
                        const details = readRecord(result.details);
                        const evidence = readRecord(details.details ?? details);
                        throw Object.assign(new PluginError({ code: result.errorCode, message: result.error,
                            ...(result.failureCause ? { failureCause: result.failureCause } : {}),
                        }, { cause: result }), {
                            errorCode: projectPluginActionFailureCode(result.errorCode),
                            ...(evidence.effectNotApplied === true ? { effectNotApplied: true } : {}),
                            ...(typeof evidence.retryNotBeforeMs === 'number' ? { retryNotBeforeMs: evidence.retryNotBeforeMs } : {}),
                            ...(evidence.remediation !== undefined ? { remediation: evidence.remediation } : {}),
                        });
                    })();
                },
            ));
            boundMethods.set(property, bound);
            return bound;
        },
    }) as TCapability;
}

function createUnknownProvider(
    remoteName: string | null,
    unsupportedReason: string,
): UnresolvedScmHostingProvider {
    return Object.freeze({
        id: 'unknown',
        kind: 'unknown',
        displayName: 'Unknown SCM hosting provider',
        ...(remoteName ? { remoteName } : {}),
        unsupportedReason,
    });
}

function isUnresolvedScmHostingProvider(
    provider: Readonly<{ id: string; kind: string }>,
): provider is UnresolvedScmHostingProvider {
    return provider.id === 'unknown' && provider.kind === 'unknown';
}

function normalizeUrlPath(pathname: string): string {
    const trimmed = pathname.replace(/\/+$/, '');
    return trimmed || '/';
}

function isUrlWithinBaseUrl(url: URL, baseUrl: URL): boolean {
    if (url.origin !== baseUrl.origin) {
        return false;
    }

    const basePath = normalizeUrlPath(baseUrl.pathname);
    if (basePath === '/') {
        return true;
    }

    const targetPath = normalizeUrlPath(url.pathname);
    return targetPath === basePath || targetPath.startsWith(`${basePath}/`);
}

function readDetectedProviderAllowedSchemes(descriptor: ResolvedScmHostingProvider): readonly string[] {
    if (descriptor.urlSafety?.allowedSchemes?.length) {
        return descriptor.urlSafety.allowedSchemes;
    }
    return ['https:'];
}

function parseUrlWithAllowedScheme(value: string, allowedSchemes: readonly string[]): URL | null {
    try {
        const url = new URL(value);
        return allowedSchemes.includes(url.protocol) ? url : null;
    } catch {
        return null;
    }
}

function isProviderBaseAllowedByDescriptor(
    providerBaseUrl: URL,
    descriptor: ResolvedScmHostingProvider,
): boolean {
    const allowedSchemes = readDetectedProviderAllowedSchemes(descriptor);
    const allowedBaseUrls = descriptor.urlSafety?.allowedBaseUrls ?? [];
    if (allowedBaseUrls.length > 0 && !allowedBaseUrls.some((value) => {
        const allowedBaseUrl = parseUrlWithAllowedScheme(value, allowedSchemes);
        return Boolean(
            allowedBaseUrl
            && !allowedBaseUrl.username
            && !allowedBaseUrl.password
            && !allowedBaseUrl.search
            && !allowedBaseUrl.hash
            && isUrlWithinBaseUrl(providerBaseUrl, allowedBaseUrl)
        );
    })) {
        return false;
    }

    const allowedOrigins = descriptor.urlSafety?.allowedOrigins ?? [];
    if (allowedOrigins.length > 0 && !allowedOrigins.some((value) => {
        const allowedOrigin = parseUrlWithAllowedScheme(value, allowedSchemes);
        return Boolean(
            allowedOrigin
            && !allowedOrigin.username
            && !allowedOrigin.password
            && !allowedOrigin.search
            && !allowedOrigin.hash
            && allowedOrigin.origin === providerBaseUrl.origin
        );
    })) {
        return false;
    }

    return true;
}

function resolveDetectedRepositoryWebUrl(
    detectedProvider: HostingProviderResolvedRemote,
    descriptor: ResolvedScmHostingProvider,
): string | undefined {
    if (!detectedProvider.repositoryWebUrl) {
        return undefined;
    }

    const allowedSchemes = readDetectedProviderAllowedSchemes(descriptor);
    const repositoryWebUrl = parseUrlWithAllowedScheme(detectedProvider.repositoryWebUrl, allowedSchemes);
    const providerBaseUrl = parseUrlWithAllowedScheme(detectedProvider.baseUrl, allowedSchemes);
    if (!repositoryWebUrl || !providerBaseUrl) {
        return undefined;
    }
    if (
        repositoryWebUrl.username
        || repositoryWebUrl.password
        || repositoryWebUrl.search
        || repositoryWebUrl.hash
    ) {
        return undefined;
    }
    if (!isUrlWithinBaseUrl(repositoryWebUrl, providerBaseUrl)) {
        return undefined;
    }

    return repositoryWebUrl.toString().replace(/\/+$/, '');
}

function normalizeDetectedProvider(
    provider: HostingProviderResolvedRemote,
    descriptor: ResolvedScmHostingProvider,
): ScmHostingProviderResolvedRemote | null {
    const allowedSchemes = readDetectedProviderAllowedSchemes(descriptor);
    const providerBaseUrl = parseUrlWithAllowedScheme(provider.baseUrl, allowedSchemes);
    if (
        !providerBaseUrl
        || providerBaseUrl.username
        || providerBaseUrl.password
        || providerBaseUrl.search
        || providerBaseUrl.hash
        || !isProviderBaseAllowedByDescriptor(providerBaseUrl, descriptor)
    ) {
        return null;
    }
    const repositoryWebUrl = resolveDetectedRepositoryWebUrl(provider, descriptor);
    const declaredKind = ScmHostingProviderKindSchema.safeParse(descriptor.kind);
    const canonicalKind = declaredKind.success ? declaredKind.data : 'custom';
    const normalizedBaseUrl = providerBaseUrl.toString().replace(/\/+$/, '');
    return Object.freeze({
        id: descriptor.id,
        kind: canonicalKind === 'custom' ? 'unknown' : canonicalKind,
        ...(canonicalKind === 'custom' ? { providerKind: 'custom' } : {}),
        displayName: descriptor.displayName,
        name: descriptor.displayName,
        baseUrl: normalizedBaseUrl,
        ...(repositoryWebUrl ? { repositoryWebUrl } : {}),
        ...(provider.nameWithOwner ? { nameWithOwner: provider.nameWithOwner } : {}),
        ...(provider.remoteName ? { remoteName: provider.remoteName } : {}),
        urlSafety: Object.freeze({
            allowedSchemes: [...allowedSchemes],
            allowedBaseUrls: [normalizedBaseUrl],
            allowedOrigins: [providerBaseUrl.origin],
        }),
    });
}

function resolveSafeCompareUrl(
    value: string,
    provider: ScmHostingProviderResolvedRemote,
    descriptor: ResolvedScmHostingProvider,
): string | null {
    const allowedSchemes = readDetectedProviderAllowedSchemes(descriptor);
    const compareUrl = parseUrlWithAllowedScheme(value, allowedSchemes);
    const providerBaseUrl = parseUrlWithAllowedScheme(provider.baseUrl, allowedSchemes);
    if (!compareUrl || !providerBaseUrl) return null;
    if (
        compareUrl.username
        || compareUrl.password
        || compareUrl.hash
        || providerBaseUrl.username
        || providerBaseUrl.password
        || providerBaseUrl.search
        || providerBaseUrl.hash
        || !isProviderBaseAllowedByDescriptor(providerBaseUrl, descriptor)
        || !isUrlWithinBaseUrl(compareUrl, providerBaseUrl)
    ) {
        return null;
    }
    const normalized = compareUrl.toString();
    const queryStart = normalized.indexOf('?');
    if (queryStart < 0) return normalized.replace(/\/+$/, '');
    return normalized.slice(0, queryStart).replace(/\/+$/, '') + normalized.slice(queryStart);
}

export function createScmHostingProviderRegistry(params: Readonly<{
    providers: readonly ScmHostingProviderDescriptor[];
    runtimeRegistrations?: readonly ScmHostingProviderRuntimeBinding[];
    prepareHostingProviderOperation?: PrepareScmHostingProviderOperation;
    runtimeServices?: HostingProviderRuntimeServices;
    /** Keyed by qualified provider id; see `ScmHostingProviderConfiguredDeployments`. */
    configuredDeploymentsByProviderId?: ReadonlyMap<string, ScmHostingProviderConfiguredDeployments>;
}>): ResolvedScmHostingProviderRegistry {
    const diagnostics: ScmHostingProviderRegistryDiagnostic[] = [];
    const providersById = new Map<string, ResolvedScmHostingProvider>();
    const runtimeByProviderId = new Map<string, ScmHostingProviderRuntimeBinding>();
    // A provider whose configured deployments could not be read whole makes "no provider
    // recognized this remote" unproven for every remote, so the unresolved result says so
    // instead of asserting that nothing is configured.
    let hasIncompleteConfiguredDeployments = false;

    const qualify = (pluginId: string | undefined, localId: string): string => (
        pluginId ? `${pluginId}/${localId}` : localId
    );

    for (const binding of params.runtimeRegistrations ?? []) {
        const qualifiedId = qualify(binding.pluginId, binding.registration.id);
        const existing = runtimeByProviderId.get(qualifiedId);
        if (existing) {
            diagnostics.push(createDuplicateScmHostingProviderDiagnostic({
                existingPluginId: existing.pluginId,
                pluginId: binding.pluginId,
                providerId: binding.registration.id,
            }));
            continue;
        }
        runtimeByProviderId.set(qualifiedId, binding);
    }

    for (const provider of params.providers) {
        const qualifiedId = qualify(provider.pluginId, provider.id);
        const existing = providersById.get(qualifiedId);
        if (existing) {
            diagnostics.push(createDuplicateScmHostingProviderDiagnostic({
                existingPluginId: existing.pluginId,
                pluginId: provider.pluginId,
                providerId: provider.id,
            }));
            continue;
        }
        const runtime = runtimeByProviderId.get(qualifiedId);
        if (runtime && provider.pluginId && provider.pluginId !== runtime.pluginId) {
            diagnostics.push(createScmHostingProviderPluginMismatchDiagnostic({
                descriptorPluginId: provider.pluginId,
                registrationPluginId: runtime.pluginId,
                providerId: provider.id,
            }));
            providersById.set(qualifiedId, Object.freeze({
                ...provider,
                id: qualifiedId,
                urlSafety: readScmHostingProviderUrlSafety(provider),
            }));
            continue;
        }

        const configuredDeployments = params.configuredDeploymentsByProviderId?.get(qualifiedId);
        if (configuredDeployments && configuredDeployments.status !== 'complete') {
            hasIncompleteConfiguredDeployments = true;
            diagnostics.push(createIncompleteScmHostingProviderConfiguredDeploymentsDiagnostic({
                pluginId: provider.pluginId,
                providerId: provider.id,
                status: configuredDeployments.status,
                repositoryIdentificationFailure: configuredDeployments.repositoryIdentificationFailure,
            }));
        }
        providersById.set(qualifiedId, Object.freeze({
            ...provider,
            id: qualifiedId,
            urlSafety: readScmHostingProviderUrlSafety(provider),
            ...(runtime ? { runtime } : {}),
            ...(configuredDeployments?.bases.length
                ? { connectedAccountBases: Object.freeze([...configuredDeployments.bases]) }
                : {}),
        }));
    }

    for (const binding of params.runtimeRegistrations ?? []) {
        if (!providersById.has(qualify(binding.pluginId, binding.registration.id))) {
            diagnostics.push(createMissingScmHostingProviderDescriptorDiagnostic({
                pluginId: binding.pluginId,
                providerId: binding.registration.id,
            }));
        }
    }

    const providers = Object.freeze([...providersById.values()].sort((left, right) => left.id.localeCompare(right.id)));

    function detectRemote(input: ScmHostingProviderRemoteDetectionInput): ScmHostingProviderRemoteDetectionResult {
        for (const provider of providers) {
            try {
                const routing = provider.runtime?.registration.adapter.routing;
                if (!routing) continue;
                const detected = routing.detectRemote({
                    ...input,
                    ...(provider.connectedAccountBases
                        ? { connectedAccountBases: provider.connectedAccountBases }
                        : {}),
                });
                if (!detected) continue;
                const normalized = normalizeDetectedProvider(detected, provider);
                if (!normalized) continue;
                return Object.freeze({
                    kind: 'resolved' as const,
                    providerId: provider.id,
                    provider: normalized,
                });
            } catch {
                // A single plugin-owned detector must not block unrelated providers.
                continue;
            }
        }
        return Object.freeze({
            kind: 'unknown' as const,
            provider: createUnknownProvider(
                input.remoteName,
                hasIncompleteConfiguredDeployments
                    ? 'configured_deployment_listing_incomplete'
                    : 'no_registered_provider_detected',
            ),
        });
    }

    return Object.freeze({
        providers,
        providersById: Object.freeze(providersById),
        diagnostics: Object.freeze(diagnostics),
        getProvider(id) {
            return providersById.get(id);
        },
        getRouting(id) {
            const runtime = providersById.get(id)?.runtime;
            const capability = runtime?.registration.adapter.routing;
            return runtime && capability ? bindRuntimeCapability(runtime, capability) : undefined;
        },
        getPullRequests(id) {
            const descriptor = providersById.get(id);
            const runtime = descriptor?.runtime;
            const capability = runtime?.registration.adapter.pullRequests;
            return runtime && capability ? bindRuntimeCapability(runtime, capability, descriptor?.operationActions, params.prepareHostingProviderOperation, params.runtimeServices) : undefined;
        },
        getPullRequestCheckout(id) {
            const descriptor = providersById.get(id);
            const runtime = descriptor?.runtime;
            const capability = runtime?.registration.adapter.pullRequestCheckout;
            return runtime && capability ? bindRuntimeCapability(runtime, capability, descriptor?.operationActions, params.prepareHostingProviderOperation, params.runtimeServices) : undefined;
        },
        getRepositoryPublishing(id) {
            const descriptor = providersById.get(id);
            const runtime = descriptor?.runtime;
            const capability = runtime?.registration.adapter.repositoryPublishing;
            return runtime && capability ? bindRuntimeCapability(runtime, capability, descriptor?.operationActions, params.prepareHostingProviderOperation, params.runtimeServices) : undefined;
        },
        getRepositoryClone(id) {
            const descriptor = providersById.get(id);
            const runtime = descriptor?.runtime;
            const capability = runtime?.registration.adapter.repositoryClone;
            return runtime && capability ? bindRuntimeCapability(runtime, capability, descriptor?.operationActions, params.prepareHostingProviderOperation, params.runtimeServices) : undefined;
        },
        listDeployments(input = {}) {
            const deployments = new Map<string, ScmHostingProviderResolvedRemote>();
            const detected = input.remote ? detectRemote(input.remote) : null;
            if (detected?.kind === 'resolved'
                && (!input.providerId || input.providerId === detected.provider.id)
                && (!input.providerKind || input.providerKind === detected.provider.kind)) {
                deployments.set(`${detected.provider.id}\n${detected.provider.baseUrl}`, detected.provider);
            }
            for (const provider of providers) {
                if (input.providerId && input.providerId !== provider.id) continue;
                if (input.providerKind && input.providerKind !== provider.kind) continue;
                try {
                    const routing = provider.runtime?.registration.adapter.routing;
                    for (const deployment of routing?.listDeployments?.({
                        ...(provider.connectedAccountBases ? { connectedAccountBases: provider.connectedAccountBases } : {}),
                    }) ?? []) {
                        const normalized = normalizeDetectedProvider(deployment, provider);
                        if (normalized) {
                            const key = `${normalized.id}\n${normalized.baseUrl}`;
                            if (!deployments.has(key)) deployments.set(key, normalized);
                        }
                    }
                } catch {
                    // Failed admission cannot supply a deployment, nor block another provider.
                }
            }
            return Object.freeze([...deployments.values()]);
        },
        detectRemote,
        buildCompareUrl(input) {
            const provider = input.provider;
            if (isUnresolvedScmHostingProvider(provider)) {
                return Object.freeze({
                    kind: 'unsupported' as const,
                    reason: 'unknown_provider' as const,
                    provider,
                });
            }
            const descriptor = providersById.get(provider.id);
            let routing: HostingProviderRoutingCapability | undefined;
            try {
                routing = descriptor?.runtime?.registration.adapter.routing;
            } catch {
                routing = undefined;
            }
            if (!descriptor || !routing) {
                return Object.freeze({
                    kind: 'unsupported' as const,
                    reason: 'adapter_unavailable' as const,
                    provider,
                });
            }
            const normalizedProvider = normalizeDetectedProvider(provider, descriptor);
            if (!normalizedProvider) {
                return Object.freeze({
                    kind: 'unsupported' as const,
                    reason: 'unsupported_by_provider' as const,
                    provider,
                });
            }
            let url: string | null;
            try {
                const candidate = routing.buildCompareUrl({
                    provider: normalizedProvider,
                    base: input.base,
                    head: input.head,
                    ...(descriptor.connectedAccountBases
                        ? { connectedAccountBases: descriptor.connectedAccountBases }
                        : {}),
                });
                url = candidate ? resolveSafeCompareUrl(candidate, normalizedProvider, descriptor) : null;
            } catch {
                url = null;
            }
            if (!url) {
                return Object.freeze({
                    kind: 'unsupported' as const,
                    reason: 'unsupported_by_provider' as const,
                    provider,
                });
            }
            return Object.freeze({
                kind: 'resolved' as const,
                url,
            });
        },
    });
}
