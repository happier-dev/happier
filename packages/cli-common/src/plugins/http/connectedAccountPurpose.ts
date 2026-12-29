import type { HttpRequest } from './contracts.js';
import { isPluginError, PluginError } from '../errors.js';
import type { ConnectedAccountMaterialization } from '../../connectedAccounts/establishedRuntimeTypes.js';
import type { ConnectedAccountMaterializationRequest } from '@happier-dev/protocol/connect/connected-account-purposes';
import type { JsonValue as StrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { cloneStrictPluginJsonValue } from '@happier-dev/protocol/plugins/contributions/strictJsonValue';
import { CredentialRequestRedirectError } from '../../homeTarget/credentialRequestRedirectPolicy.js';
import { createProviderRedactionLease, redactPluginHttpResponse } from './redaction.js';
import { readCredentialRedactionValues } from './credentialRedactionValues.js';
import { mergeAbortSignals, raceWithAbort, type PluginHttpInvocationSeed, type PluginHttpServiceBinding, type StablePluginHttpPurposeHost, type PluginHttpPurposeInjection } from './service.js';

type FailureAuthorPayloadModule = typeof import('@happier-dev/protocol/plugins/actions/failureAuthorPayload');
type ActionExecutionResultModule = typeof import('@happier-dev/protocol/actions/actionExecutionResult');
type ConnectedAccountPurposesModule = typeof import('@happier-dev/protocol/connect/connected-account-purposes');

let failureAuthorPayloadModulePromise: Promise<FailureAuthorPayloadModule> | undefined;
function loadFailureAuthorPayload(): Promise<FailureAuthorPayloadModule> {
    return (failureAuthorPayloadModulePromise ??= import('@happier-dev/protocol/plugins/actions/failureAuthorPayload').catch(error => {
        failureAuthorPayloadModulePromise = undefined;
        throw error;
    }));
}

let actionExecutionResultModulePromise: Promise<ActionExecutionResultModule> | undefined;
function loadActionExecutionResult(): Promise<ActionExecutionResultModule> {
    return (actionExecutionResultModulePromise ??= import('@happier-dev/protocol/actions/actionExecutionResult').catch(error => {
        actionExecutionResultModulePromise = undefined;
        throw error;
    }));
}

let connectedAccountPurposesModulePromise: Promise<ConnectedAccountPurposesModule> | undefined;
function loadConnectedAccountPurposes(): Promise<ConnectedAccountPurposesModule> {
    return (connectedAccountPurposesModulePromise ??= import('@happier-dev/protocol/connect/connected-account-purposes').catch(error => {
        connectedAccountPurposesModulePromise = undefined;
        throw error;
    }));
}

function refused(): never {
    throw new PluginError({ code: 'plugin_connected_account_binding_out_of_scope',
        message: 'The request does not match the admitted credential purpose' });
}

/** Credential issuance scope, shared by purpose and mediated-operation HTTP. */
export function hasExactPluginHttpCredentialScope(input: Readonly<{
    url: string; method: string; issued: Readonly<{ origin: string; method: string }>;
}>): boolean {
    try { return new URL(input.url).origin === input.issued.origin && input.method === input.issued.method; }
    catch { return false; }
}

/** A hosted deployment adapter spends only the bearer issued for its provider and purpose. */
export function bindHostedDeploymentBearer(input: HttpRequest, scope: Readonly<{ origin: string; purpose: string }>,
    bearer: string): Omit<HttpRequest, 'credentialBinding'> {
    const { credentialBinding, ...request } = input;
    if (credentialBinding?.kind !== 'connectedAccountPurpose' || credentialBinding.purpose !== scope.purpose
        || credentialBinding.origin !== scope.origin || credentialBinding.headerNames.length !== 1
        || credentialBinding.headerNames[0] !== 'authorization' || request.redirect !== 'error'
        || !hasExactPluginHttpCredentialScope({ url: request.url, method: request.method ?? '', issued: credentialBinding })) {
        throw new PluginError({ code: 'deployment_access_denied', retryable: false });
    }
    return { ...request, headers: { ...request.headers, authorization: `Bearer ${bearer}` } };
}

function readStructuredNativeRefusal(body: Uint8Array) {
    let envelope: unknown;
    try { envelope = JSON.parse(new TextDecoder().decode(body)); }
    catch { return undefined; }
    if (typeof envelope !== 'object' || envelope === null || !('success' in envelope) || envelope.success !== false
        || !('errors' in envelope) || !Array.isArray(envelope.errors)) return undefined;
    const refusal: unknown = envelope.errors[0];
    if (typeof refusal !== 'object' || refusal === null || !('code' in refusal)
        || (typeof refusal.code !== 'number' && typeof refusal.code !== 'string')) return undefined;
    return {
        code: String(refusal.code),
        message: 'message' in refusal && typeof refusal.message === 'string' ? refusal.message : undefined,
    };
}

function rejectedCredential(nativeErrorCode?: string, providerMessage?: string): PluginError {
    return new PluginError({
        code: 'credential_unavailable',
        details: { httpStatus: 401, ...(providerMessage === undefined ? {} : { providerMessage }) },
        failureCause: {
            phase: 'connected_account.http.execute',
            errorClass: 'HttpStatusError',
            errorCode: 'credential_unavailable',
            httpStatus: 401,
            ...(nativeErrorCode === undefined ? {} : { nativeErrorCode }),
        },
    });
}

/** Both physical hosts spend their existing admitted purpose service here. */
export function createConnectedAccountHttpPurposeHost<
    Seed extends PluginHttpInvocationSeed, Binding extends PluginHttpServiceBinding,
>(params: Readonly<{
    bind(input: Readonly<{ seed: Seed; serviceBinding: Binding; purpose: string }>): Readonly<{
        materialize(
            purpose: string,
            request: ConnectedAccountMaterializationRequest,
            options: Readonly<{ signal: AbortSignal }>,
        ): Promise<ConnectedAccountMaterialization>;
    }>;
    captureSubject?(binding: Binding): string | undefined;
    sanitizeFailure?(error: unknown, entered: boolean, containsSensitiveValue: (value: string) => boolean,
        publicFailure: PluginError): never;
}>): StablePluginHttpPurposeHost<Seed, Binding> {
    type RequestContext = Parameters<StablePluginHttpPurposeHost<Seed, Binding>['request']>[0];
    const sanitizeFailure = async (error: unknown, entered: boolean,
        containsSensitiveValue: (value: string) => boolean): Promise<never> => {
        if (error instanceof CredentialRequestRedirectError) throw error;
        const pluginFailure = isPluginError(error) ? error : undefined;
        const code = pluginFailure && !containsSensitiveValue(pluginFailure.code)
            ? pluginFailure.code : entered ? 'outcome_unknown' : 'credential_unavailable';
        let projectedData: StrictJsonValue | undefined;
        if (pluginFailure && code === pluginFailure.code) {
            try { projectedData = cloneStrictPluginJsonValue(pluginFailure.data, 'value') as StrictJsonValue; }
            catch { projectedData = undefined; }
        }
        const authored = projectedData === undefined
            ? Promise.resolve({} as Readonly<{ details?: StrictJsonValue; remediation?: PluginError['remediation'] }>)
            : loadFailureAuthorPayload().then(({ readPluginActionFailureAuthorPayload }) =>
                readPluginActionFailureAuthorPayload(projectedData));
        const rawFailureCause = pluginFailure?.data.failureCause === undefined
            ? Promise.resolve(undefined)
            : loadActionExecutionResult().then(({ readActionFailureCauseV1 }) =>
                readActionFailureCauseV1(pluginFailure.data.failureCause));
        const [resolvedAuthored, resolvedFailureCause] = await Promise.all([authored, rawFailureCause]);
        // Credential registration includes JSON-escaped values. Admit each public
        // field independently; private diagnostics and raw Error causes stay local.
        const safeField = <T>(value: T | undefined): T | undefined => value === undefined
            || containsSensitiveValue(JSON.stringify(value)) ? undefined : value;
        const message = pluginFailure && code === pluginFailure.code && pluginFailure.data.message !== undefined
            && !containsSensitiveValue(pluginFailure.data.message) ? pluginFailure.data.message : undefined;
        const details = safeField(resolvedAuthored.details);
        const remediation = safeField(resolvedAuthored.remediation);
        let failureCause = resolvedFailureCause;
        if (failureCause && 'nativeErrorCode' in failureCause && failureCause.nativeErrorCode !== undefined
            && containsSensitiveValue(failureCause.nativeErrorCode)) {
            const { nativeErrorCode: _nativeErrorCode, ...safeCause } = failureCause;
            failureCause = safeCause;
        }
        const publicFailure = new PluginError({ code,
            ...(message === undefined ? {} : { message }),
            ...(pluginFailure && code === pluginFailure.code ? { retryable: pluginFailure.retryable } : {}),
            ...(details === undefined ? {} : { details }),
            ...(remediation === undefined ? {} : { remediation }),
            ...(failureCause === undefined ? {} : { failureCause }),
        });
        if (params.sanitizeFailure) return params.sanitizeFailure(error, entered, containsSensitiveValue, publicFailure);
        throw publicFailure;
    };
    // A finite invocation spends the binding admitted by its first acquisition.
    // The incumbent refresh owner requires a current revisioned snapshot and a
    // write-back lease; it cannot refresh this capture after unlink. Expiry is
    // therefore visible and retryable at the next invocation, never a reselection.
    type HttpMaterial = Required<Pick<Extract<ConnectedAccountMaterialization, { kind: 'httpHeaders' }>, 'headers' | 'facts'>>;
    const captures = new WeakMap<Seed, Map<string, Promise<HttpMaterial>>>();
    const prepare = async (input: Omit<RequestContext, 'request' | 'execute'> & Readonly<{
        request: Pick<RequestContext['request'], 'url' | 'method' | 'headers' | 'credentialBinding'>;
    }>) => {
        const binding = input.request.credentialBinding;
        if (binding?.kind !== 'connectedAccountPurpose') return null;
        const { ConnectedAccountHttpHeadersRequestSchema } = await loadConnectedAccountPurposes();
        const materialization = ConnectedAccountHttpHeadersRequestSchema.safeParse({ kind: 'httpHeaders',
            origin: binding.origin, headerNames: binding.headerNames });
        if (!materialization.success) return refused();
        // This is the credential's issuance boundary, not a plugin network fence.
        if (!hasExactPluginHttpCredentialScope({ url: input.request.url, method: input.request.method ?? 'GET',
            issued: { origin: materialization.data.origin, method: binding.method } })
            || Object.keys(input.request.headers ?? {}).some(name =>
            materialization.data.headerNames.some(issued => issued.toLowerCase() === name.toLowerCase()))) return refused();
        const service = params.bind({ seed: input.seed, serviceBinding: input.serviceBinding, purpose: binding.purpose });
        let invocation = captures.get(input.seed);
        if (!invocation) { invocation = new Map(); captures.set(input.seed, invocation); }
        const key = JSON.stringify([params.captureSubject?.(input.serviceBinding) ?? null, binding.purpose,
            materialization.data.origin, [...materialization.data.headerNames].map(name => name.toLowerCase()).sort()]);
        let capture = invocation.get(key);
        if (!capture) {
            capture = (async () => {
                const material = await service.materialize(binding.purpose, materialization.data, { signal: input.seed.signal });
                if (material.kind !== 'httpHeaders') return refused();
                return {
                    headers: Object.freeze({ ...material.headers }),
                    facts: Object.freeze({ ...material.facts }),
                };
            })();
            // Cancellation can refuse a fragment before it awaits this capture.
            // Observe failures now; later fragments still await the original promise.
            void capture.catch(() => undefined);
            invocation.set(key, capture);
        }
        const admitted = capture;
        return { origin: materialization.data.origin, async materialize() {
                input.seed.signal.throwIfAborted();
                input.signal?.throwIfAborted();
                const cancellation = mergeAbortSignals([input.seed.signal, input.signal]);
                let material: HttpMaterial;
                try { material = await raceWithAbort(admitted, cancellation.signal); }
                finally { cancellation.dispose(); }
                input.signal?.throwIfAborted();
                const lease = createProviderRedactionLease({ values: Object.values(material.headers)
                    .flatMap(authorizationValue => readCredentialRedactionValues({ authorizationValue })) });
                const injection: PluginHttpPurposeInjection = { headers: material.headers,
                    secretHeaderNames: Object.keys(material.headers),
                    redact: lease.redact, createStreamingSanitizer: lease.createStreamingSanitizer };
                return { lease, injection, facts: material.facts };
            },
        };
    };
    return {
        async request(input) {
            const admission = await prepare(input);
            if (!admission) return await input.execute();
            const prepared = await admission.materialize();
            let entered = false;
            try {
                entered = true;
                const response = await input.execute(prepared.injection);
                if (response.status === 401) {
                    const native = readStructuredNativeRefusal(response.body);
                    throw rejectedCredential(native?.code,
                        native?.message === undefined ? undefined : prepared.lease.redact(native.message));
                }
                return redactPluginHttpResponse(response, prepared.lease.redact);
            } catch (error) { return await sanitizeFailure(error, entered, prepared.lease.containsSensitiveValue); }
            finally { prepared.lease.close(); }
        },
        async requestStream(input) {
            const admission = await prepare(input);
            if (!admission) return input.resolvePath ? refused() : await input.execute();
            let prepared: Awaited<ReturnType<typeof admission.materialize>> | undefined;
            let response: Awaited<ReturnType<typeof input.execute>> | undefined;
            let entered = false;
            let disposed = false;
            const dispose = async () => {
                if (disposed) return;
                disposed = true;
                try { await response?.dispose(); } finally { prepared?.lease.close(); }
            };
            try {
                const material = await admission.materialize();
                prepared = material;
                let resolvedUrl: string | undefined;
                if (input.resolvePath) {
                    const path = input.resolvePath(material.facts);
                    if (typeof path !== 'string' || !/^\/(?![/\\])/u.test(path)) return refused();
                    const target = new URL(path, admission.origin);
                    if (target.hash || target.username || target.password || !hasExactPluginHttpCredentialScope({
                        url: target.href, method: input.request.method ?? 'GET',
                        issued: { origin: admission.origin, method: 'GET' },
                    })) return refused();
                    resolvedUrl = target.href;
                }
                entered = true;
                response = await input.execute(material.injection, resolvedUrl);
                if (response.status === 401) throw rejectedCredential();
                const retained = response;
                return { ...response, finalUrl: material.lease.redact(response.finalUrl),
                    headers: Object.fromEntries(Object.entries(response.headers).map(([name, value]) =>
                        [material.lease.redact(name), material.lease.redact(value)])),
                    chunks: { async *[Symbol.asyncIterator]() {
                        try { for await (const chunk of retained.chunks) yield chunk; }
                        finally { await dispose(); }
                    } }, dispose };
            } catch (error) {
                try {
                    input.seed.signal.throwIfAborted();
                    input.signal?.throwIfAborted();
                    return await sanitizeFailure(error, entered, value => prepared?.lease.containsSensitiveValue(value) ?? false);
                } finally { await dispose(); }
            }
        },
    };
}
