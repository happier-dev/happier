import { openNativeAgentSessionUntilAbort } from '@happier-dev/agent-session-host';
import { createNativeAgentSessionPublications } from '@happier-dev/agent-session-host/nativeAgentSessionPublications';
import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentSessionInputFilesService, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import type { activateHomeCloudAgent } from '@/app/session/cloud/homeCloudAgentCatalog';
import { createHomeCloudInvocationServices, type HomeCloudInvocation } from '@/app/session/cloud/homeCloudInvocationServices';
import { bindHomeCloudSessionServices, createCloudNativeRuntimeContext } from '@/app/session/cloud/openHomeCloudNativeSession';
import { warn } from '@/utils/logging/log';

import type { createBrokerEntryRenewal, HostedBrokerCredentialLifecycle } from './privateBrokerEntryRenewal';
import type { BrokerEntryRow } from './privateBrokerStore';

type CloudAgent = NonNullable<Awaited<ReturnType<typeof activateHomeCloudAgent>>>;
type CloudOpen = Extract<AgentSessionOpenRequest, { kind: 'create' | 'resume' }>;

export function reportBrokerCloudCleanupFailure() {
    warn({ module: 'private-deployment-broker' }, 'Cloud Session publication or cleanup failed');
}

type BrokerCloudInvocationInput = Readonly<{
    agent: CloudAgent;
    sessionId?: string;
    signal: AbortSignal;
    accountId: string;
    operationId: string;
    row: BrokerEntryRow;
    materialize: ReturnType<typeof createBrokerEntryRenewal>;
    http: NonNullable<Parameters<typeof createHomeCloudInvocationServices>[0]['httpAdapter']>;
}>;

export function bindPrivateBrokerCloudInvocation(params: BrokerCloudInvocationInput) {
    const { agent, sessionId, signal, http } = params;
    const plugin = { id: agent.identity.pluginId, version: agent.identity.pluginVersion };
    const contribution = { id: agent.localId, qualifiedId: buildQualifiedPluginContributionKey({
        pluginId: plugin.id, localId: agent.localId,
    }) };
    const services = createHomeCloudInvocationServices({
        plugin, contribution, occurrenceId: sessionId ?? params.operationId, signal, httpAdapter: http,
        logSink: { write() { /* Broker logs carry no plugin-controlled text. */ } },
    });
    const startRequester = {
        accountId: params.accountId, requestId: params.operationId,
        authentication: { authority: 'present_user' as const, authenticationEvidence: undefined, env: process.env },
    };
    const invocation = (row: BrokerEntryRow): HomeCloudInvocation => ({
        requester: startRequester, signal,
        async materialize(purpose, operand, options) {
            const { ref, authenticationModeId, settings } = row.scope;
            if (purpose !== agent.cloudPurpose.purpose || !('service' in ref)
                || (options.expectedAccount && !sameQualifiedConnectedAccountRef(ref, options.expectedAccount))) {
                throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
            }
            const buildContext = (input: Parameters<HostedBrokerCredentialLifecycle['materialize']>[0]): ConnectedAccountReadContext => {
                const readSecret = async (values: Parameters<HostedBrokerCredentialLifecycle['materialize']>[0]['credentialValues'], fieldId: string,
                    requested?: Readonly<{ signal?: AbortSignal }>) => {
                    (requested?.signal ?? input.signal).throwIfAborted();
                    const value = Object.hasOwn(values, fieldId) ? values[fieldId] : undefined;
                    if (value) options.registerSecret(value);
                    return value ?? null;
                };
                const unavailable = createUnavailablePluginServices({ bindings: { logger: services.services.logger } });
                return {
                    plugin,
                    contribution: { id: ref.service.localId, qualifiedId: buildQualifiedPluginContributionKey(ref.service) },
                    surface: 'agent', invokedAtMs: Date.now(), signal: input.signal,
                    requestId: services.readInvocation()?.requestId ?? params.operationId, requesterAccount: { accountId: params.accountId },
                    ...(sessionId ? { session: { id: sessionId } } : {}), authority: startRequester.authentication.authority,
                    account: ref,
                    configuration: {
                        target: { kind: 'account', account: ref, modeId: authenticationModeId },
                        revision: row.entry_digest, values: settings,
                        getSecret: (fieldId, requested) => readSecret(input.configurationValues, fieldId, requested),
                    },
                    credentials: { get: (fieldId, requested) => readSecret(input.credentialValues, fieldId, requested) },
                    services: { ...unavailable, http: { ...unavailable.http, ...input.http } },
                };
            };
            const material = await params.materialize(row, {
                async materialize(input) {
                    const value = await agent.credential.materialize(operand, buildContext(input), { signal: input.signal });
                    if (value.kind === 'httpHeaders') {
                        for (const header of Object.values(value.headers)) options.registerSecret(header);
                    }
                    return value;
                },
                refresh(input) {
                    return agent.credential.refresh({
                        ...buildContext(input),
                        operation: { operationId: services.readInvocation()?.requestId ?? params.operationId, configurationRevision: row.entry_digest },
                        stagedCredentials: input.stagedCredentials,
                    }, { signal: input.signal });
                },
            }, services.readInvocation()?.requestId ?? params.operationId, options.signal);
            if (!material.ok) throw new PluginError({ code: material.errorCode, effectAttempted: false });
            return material.grant;
        },
    });
    const run = <T>(
        effect: () => T | Promise<T>, signal = params.signal, requestId = params.operationId, row = params.row,
        readVerifiedImage?: AgentSessionInputFilesService['readVerifiedImage'],
    ) => services.run({ ...invocation(row), requester: { ...startRequester, requestId }, signal }, effect, undefined, readVerifiedImage);
    return { services, run };
}

export async function openPrivateBrokerCloudRuntime(params: Omit<BrokerCloudInvocationInput, 'sessionId'> & Readonly<{ request: CloudOpen }>) {
    const { agent, request, signal } = params;
    const { services, run } = bindPrivateBrokerCloudInvocation({ ...params, sessionId: request.sessionId });
    const publications = createNativeAgentSessionPublications({
        session: null, signal, isCurrent: () => !signal.aborted,
        supportsInFlightSteer: agent.capabilities.sessions.delivery.includes('steer'),
    });
    const context = createCloudNativeRuntimeContext(agent, request.sessionId, signal, services,
        bindHomeCloudSessionServices({
            async publishSessionEvent() {
                throw new PluginError({ code: 'plugin_host_service_unavailable', effectAttempted: false });
            },
        }, { isEnabled: () => false }, publications, undefined, services.inputFiles));
    try {
        const runtime = await run(() => openNativeAgentSessionUntilAbort(() => agent.sessions.open(request, context), signal));
        return {
            runtime, run, modesSource: publications.modesSource,
            protect: services.protectProviderObservation,
            async close() {
                publications.dispose();
                await Promise.resolve().then(() => runtime.dispose('runtime_recovery')).catch(reportBrokerCloudCleanupFailure);
                await agent.dispose().catch(reportBrokerCloudCleanupFailure);
            },
        };
    } catch (error) {
        publications.dispose();
        await agent.dispose().catch(reportBrokerCloudCleanupFailure);
        throw error;
    }
}
