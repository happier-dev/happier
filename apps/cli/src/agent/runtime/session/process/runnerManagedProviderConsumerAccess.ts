import { randomBytes } from 'node:crypto';

import type { ProviderCredentialTransportV1 } from '@happier-dev/protocol';
import { AgentProviderBindingMaterializationV1Schema } from '@happier-dev/protocol/providers/materialization/v1';
import { isPluginError, PluginError } from '@happier-dev/cli-common/plugins/errors';
import { projectActionFailureCauseV1, readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import {
    classifyManagedProviderRequestOutage,
    proveManagedProviderRequestBinding,
    managedProviderRequestOutages,
    type ManagedProviderRequestOutageReport,
} from '@/plugins/runtime/invocation/services/managedProviderRequestOutage';
import { logger } from '@/ui/logger';
import { openPinnedHttpStream } from '@/network/pinnedHttp';
import { resolveUrlConnectionIdentity } from '@/network/urlConnectionIdentity';
import { startManagedProviderConsumerApplication } from '@/providers/broker/managedProviderConsumerApplication';
import { readProviderLimitFailure } from '@/providers/broker/providerLimitFailure';
import { connectedAccountPoolUsageLimitResponse } from '@/providers/broker/connectedAccountPoolUsageLimitResponse';
import type { SessionBrokerApplicationEvidence } from '@/providers/broker/sessionBrokerApplicationEvidence';
import { renderProviderProbeCredential } from '@/providers/spawn/runtimeCredential';
import { RunnerDaemonSharedGatewayHttpBindingV1Schema, type RunnerDaemonSharedGatewayHttpBindingV1 } from './agentRuntimeDaemonPluginServicesProtocol';
import { createRunnerManagedProviderBindingLaunchEnvironmentTransformer } from './runnerManagedProviderBindingMaterialization';
import type { ProviderBrokerRequestHandler } from '@/providers/broker/providerBrokerRequestHandler';
import type { ManagedServiceRequest } from '@happier-dev/plugin-sdk/managed-services';
import type { ExecutionRunManagedProviderSourceOpener } from '@/agent/runtime/bridges/executionRun/runtime/managedProvider';
import type { RunnerManagedProviderRunServices } from './agentRuntimeDaemonServiceAuthorityClient';
import { createProviderErrorV1, ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { ProviderBrokerApplicationFailureError, readTrustedProviderBrokerApplicationResponseFailure } from '@/providers/broker/providerBrokerApplicationFailure';
import { createManagedProviderAuthorityError } from '@/daemon/agentRuntime/managedProviderAuthorityError';
import { classifyNativeAgentSessionEffectBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';

function proveRunnerManagedProviderBinding(binding: RunnerDaemonSharedGatewayHttpBindingV1): string {
    return proveManagedProviderRequestBinding(Object.keys(binding.headers).length ? binding.headers : { endpoint: binding.endpointUrl });
}

const terminalManagedProviderRefusals = [
    'managed_provider_authorization_changed',
    'plugin_services_managed_provider_authority_unavailable',
    'managed_provider_runtime_unavailable',
] as const;

/** Private attached Run source transport; the daemon reconstructs authority
 * from the full original proof, never from this disposable cleanup handle. */
export function createRunnerManagedProviderRunSourceOpener(input: Readonly<{
    services: RunnerManagedProviderRunServices;
    isOwnerCurrent(): Promise<boolean>;
}>): ExecutionRunManagedProviderSourceOpener {
    return async request => {
        const consumer = request.request.consumer;
        const occurrence = request.request.executionRunOccurrenceId;
        if (consumer.kind !== 'execution_run' || !occurrence || !await input.isOwnerCurrent()
            || request.signal.aborted || !await request.isCurrent()) return null;
        const proof = { executionRunId: consumer.executionRunId, executionRunOccurrenceId: occurrence,
            agentId: request.agentId, modelId: request.modelId, runtimeBindingBasis: request.runtimeBindingBasis,
            expectedAccountSettingsScopeKey: request.expectedAccountSettingsScopeKey };
        let binding = await input.services.openBinding({ ...proof, signal: request.signal });
        let bindingLost = false;
        let recovery: Promise<void> | null = null;
        let retired = false;
        const resources = createProviderLaunchResourceScope();
        resources.register(async () => {
            await recovery?.catch(() => undefined);
            await input.services.closeBinding({ bindingId: binding.bindingId });
        });
        const cleanup = async () => {
            retired = true;
            await resources.release();
        };
        const isCurrent = (signal?: AbortSignal) => !retired && !request.signal.aborted && !signal?.aborted;
        const authorizationChanged = () => createProviderErrorV1('provider_authorization_changed', { connectionId: proof.runtimeBindingBasis.connectionId });
        const readAccess = async ({ signal }: Readonly<{ signal: AbortSignal }>) => {
            if (!isCurrent(signal)) throw authorizationChanged();
            if (bindingLost) {
                recovery ??= (async () => {
                    if (!await input.isOwnerCurrent() || !await request.isCurrent() || !isCurrent(signal)) throw authorizationChanged();
                    binding = await input.services.readBinding({ ...proof, bindingId: binding.bindingId,
                        signal: AbortSignal.any([signal, request.signal]) });
                    bindingLost = false;
                })().finally(() => { recovery = null; });
                await recovery;
            }
            signal.throwIfAborted();
            if (!isCurrent()) throw authorizationChanged();
            return { endpointUrl: binding.endpointUrl, headers: binding.headers };
        };
        const forward = createRunnerManagedProviderHttpBindingRequest(readAccess, async ({ bindingProof, reason }) => {
            // A later request can recover the same Run proof. This exchange has
            // already failed and never issues a second inference request.
            if (reason === 'plugin_managed_server_connection_lost' && bindingProof === proveRunnerManagedProviderBinding(binding)) {
                bindingLost = true;
            }
            return false;
        });
        return { access: {
            endpointUrl: template => template === proof.runtimeBindingBasis.endpoint.endpointTemplateId ? binding.endpointUrl : null,
            request: async requestInput => {
                const result = await forward(requestInput);
                if (!result.ok) throw new ProviderBrokerApplicationFailureError(result);
                return result.response;
            },
        },
        revalidate: async signal => {
            try { return isCurrent(signal) && await input.isOwnerCurrent() && isCurrent(signal); }
            catch { (signal ?? request.signal).throwIfAborted(); return false; }
        },
        retire: cleanup, cleanup };
    };
}

/** One pinned HTTP effect after a fresh private access read; never retries or
 * replays Agent requests. Shared Session and Run listeners consume this owner. */
export function createRunnerManagedProviderHttpBindingRequest(
    readAccess: (options: Readonly<{ signal: AbortSignal }>) => Promise<RunnerDaemonSharedGatewayHttpBindingV1>,
    reportOutage?: (report: ManagedProviderRequestOutageReport) => Promise<boolean>,
    connectedAccountProtocol?: string,
): (request: ManagedServiceRequest) => ReturnType<ProviderBrokerRequestHandler> {
    return async request => {
        const signal = request.signal ?? new AbortController().signal;
        try {
            const access = RunnerDaemonSharedGatewayHttpBindingV1Schema.parse(await readAccess({ signal }));
            signal.throwIfAborted();
            const origin = new URL(access.endpointUrl);
            const url = new URL(request.pathAndQuery, origin.origin);
            if (url.origin !== origin.origin) return { ok: false, reasonCode: 'route_not_allowed' };
            const observeFailure = async (error: unknown) => {
                const reason = classifyManagedProviderRequestOutage(error, signal.aborted);
                if (!reason) return undefined;
                const marked = await reportOutage?.({
                    bindingProof: proveRunnerManagedProviderBinding(access), reason,
                }).catch(() => false);
                // The daemon observes a keyless child's terminal state directly.
                // Preserve the request's typed loss without accepting an uncredentialed report.
                const keylessLoss = reason === 'plugin_managed_server_connection_lost' && Object.keys(access.headers).length === 0;
                if (marked) return new PluginError({ code: reason, message: 'Managed Provider request ended before the child responded' });
                if (keylessLoss) return new PluginError({ code: reason, message: 'Managed Provider request lost its connection to the child' });
                return undefined;
            };
            const response = await openPinnedHttpStream({ url: url.toString(),
                validatedAddresses: [resolveUrlConnectionIdentity(origin.hostname).hostname],
                method: request.method, ...(request.body ? { body: request.body } : {}),
                headers: { ...request.headers, ...access.headers }, signal }).catch(async error => {
                    throw await observeFailure(error) ?? error;
                });
            let cancelled = false;
            const cancelResponse = () => { if (!cancelled) { cancelled = true; response.cancel(); } };
            const body = new ReadableStream<Uint8Array>({
                async pull(controller) {
                    try { const bytes = await response.read(); if (bytes === null) controller.close(); else controller.enqueue(bytes); }
                    catch (error) {
                        if (cancelled && !signal.aborted) return;
                        cancelResponse();
                        controller.error(await observeFailure(error) ?? error);
                    }
                },
                cancel: cancelResponse,
            });
            // Private daemon output is filtered; local shared CPX gateway output
            // comes from its bound-purpose SDK, which drops upstream headers.
            const failure = await readTrustedProviderBrokerApplicationResponseFailure(response.status, response.headers,
                () => new Response(body).json());
            if (failure) { cancelResponse(); return failure; }
            return { ok: true, response: { ok: true, status: response.status, statusText: '',
                headers: Object.fromEntries(Object.entries(response.headers).filter((entry): entry is [string, string] => entry[1] !== undefined)),
                body,
            } };
        } catch (error) {
            const pluginError = isPluginError(error) ? error : undefined;
            const details = pluginError?.details;
            if (connectedAccountProtocol !== undefined && details && typeof details === 'object') {
                const refusal = ProviderErrorV1Schema.safeParse(Reflect.get(details, 'providerError')).data;
                if (refusal?.usageLimitResetAtMs !== undefined) {
                    return { ok: true, response: connectedAccountPoolUsageLimitResponse(connectedAccountProtocol, refusal.usageLimitResetAtMs) };
                }
            }
            const cause: unknown = details && typeof details === 'object' && !Array.isArray(details) ? Reflect.get(details, 'cause') : undefined;
            const causeCode = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
            const declaredCause = pluginError?.data.failureCause;
            const terminalCode = terminalManagedProviderRefusals.find(code =>
                code === causeCode || code === declaredCause?.errorCode || code === pluginError?.code);
            const authorityUnavailable = classifyNativeAgentSessionEffectBoundaryError(error) === 'authority_unavailable_before_effect';
            const failureCause = authorityUnavailable
                ? projectActionFailureCauseV1(error, 'agent_runtime.authority_read', { allowUnknownErrorCode: true })
                : declaredCause || managedProviderRequestOutages.some(code => code === pluginError?.code)
                    ? projectActionFailureCauseV1(error)
                    : terminalCode ? { ...projectActionFailureCauseV1(error), errorCode: terminalCode } : undefined;
            // Startup can wrap a typed authority refusal in a runtime-start
            // failure. The broker still presents the original refusal to the Agent.
            const refusal = ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(causeCode).data
                ?? ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(declaredCause?.errorCode).data
                ?? ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(pluginError?.code).data;
            const scopeRefusal = failureCause?.phase === 'session.connected_account_grant';
            const reasonCode = scopeRefusal || terminalCode && (!refusal || refusal === 'broker_unavailable')
                ? 'resource_unavailable' : refusal ?? 'broker_unavailable';
            return { ok: false, reasonCode, ...(failureCause ? { failureCause } : {}) };
        }
    };
}

/** The runner retains delivery access only. Every upstream projection is freshly admitted by its daemon. */
export async function createRunnerManagedProviderConsumerAccess(input: Readonly<{
    signal: AbortSignal;
    credentialTransport: ProviderCredentialTransportV1 | null;
    connectedAccountProtocol?: string;
    beginRequest?: SessionBrokerApplicationEvidence['beginManagedGatewayRequest'];
    reportOutage?(report: ManagedProviderRequestOutageReport): Promise<boolean>;
    readAccess(options?: Readonly<{ signal?: AbortSignal }>): Promise<RunnerDaemonSharedGatewayHttpBindingV1>;
    materialize(input: Readonly<{ endpointUrl: string; credentialPlaceholder: string | null }>): Promise<unknown>;
}>) {
    const transport = input.credentialTransport;
    if (transport && transport.destination.kind !== 'httpHeader') {
        throw createManagedProviderAuthorityError('runner_consumer_access', 'credential_transport');
    }
    input.signal.throwIfAborted();
    const initial = RunnerDaemonSharedGatewayHttpBindingV1Schema.parse(await input.readAccess({ signal: input.signal }));
    const placeholder = transport ? `happier_consumer_${randomBytes(32).toString('hex')}` : null;
    const forward = createRunnerManagedProviderHttpBindingRequest(options => input.readAccess(options),
        transport ? input.reportOutage : undefined, input.connectedAccountProtocol);
    const consumer = await startManagedProviderConsumerApplication({
        signal: input.signal, endpointUrl: initial.endpointUrl, credentialTransport: transport,
        request: async request => {
            const record = input.beginRequest?.();
            const result = await forward(request);
            if (!result.ok) {
                record?.(result.reasonCode === 'broker_unavailable' || result.reasonCode === 'resource_unavailable'
                    ? { kind: 'managed_gateway', refusal: { code: result.reasonCode, actionCause: result.failureCause } }
                    : null);
                return result;
            }
            const { response } = result;
            let refusal: Buffer<ArrayBuffer> | undefined;
            const failure = record && await readProviderLimitFailure({ status: response.status, headers: response.headers,
                readBody: async () => {
                    const reader = response.body?.getReader();
                    const chunks: Uint8Array[] = [];
                    for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) chunks.push(part.value);
                    refusal = Buffer.concat(chunks);
                    return new TextDecoder().decode(refusal);
                } });
            record?.(failure ? { kind: 'provider_limit', limit: failure.evidence } : null);
            return refusal ? { ok: true, response: { ...response, body: new Response(refusal).body } } : result;
        },
    });
    try {
        input.signal.throwIfAborted();
        const materialization = await input.materialize({ endpointUrl: consumer.endpointUrl, credentialPlaceholder: placeholder });
        input.signal.throwIfAborted();
        if (placeholder === null || transport === null) return Object.freeze({
            materialization: AgentProviderBindingMaterializationV1Schema.parse(materialization),
            redactionValues: [],
            transformLaunchEnvironment(environment: Readonly<Record<string, string>>) {
                if (!consumer.isCurrent()) throw createManagedProviderAuthorityError('runner_consumer_access');
                return environment;
            },
            cleanup: consumer.cleanup,
        });
        if (consumer.credential === null) throw createManagedProviderAuthorityError('runner_consumer_access', 'credential_transport');
        const renderedPlaceholder = renderProviderProbeCredential(placeholder, transport).value;
        const transformed = createRunnerManagedProviderBindingLaunchEnvironmentTransformer({
            materialization, placeholder, credential: consumer.credential,
            // Raw transports still use the canonical raw marker slot. A distinct
            // rendered variant lets the transformer fence both representations.
            renderedPlaceholder: renderedPlaceholder === placeholder ? `Bearer ${placeholder}` : renderedPlaceholder,
            renderedCredential: consumer.renderedCredential === consumer.credential ? `Bearer ${consumer.credential}` : consumer.renderedCredential,
            isCurrent: consumer.isCurrent,
        });
        return Object.freeze({
            materialization: transformed.materialization,
            redactionValues: transformed.redactionValues,
            transformLaunchEnvironment: transformed.transform,
            cleanup: consumer.cleanup,
        });
    } catch (error) {
        await consumer.cleanup().catch(cleanupError => {
            logger.warnLocalFile('[agent-session] Runner Provider consumer cleanup failed', readUnexpectedActionErrorDiagnosticV1(cleanupError));
        });
        throw error;
    }
}
