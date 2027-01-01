import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { buildSep3415EventSourceInstanceIdV1, McpSep3415AutomationEventSourceConfigV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { buildMcpEventContributionLocalId } from '@/mcp/events/projectMcpEventsToAutomationCatalog';
import type { MachineMcpEventConnector } from '@/mcp/events/connectMachineMcpEventServer';
import { isRemoteMcpRequestAuthFailure, RemoteMcpAuthenticationRequiredError } from '@/mcp/bridges/remoteMcpAuthenticationFailure';
import { logger } from '@/ui/logger';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc';
import { AutomationEventTriggerDefinitionStoredPayloadV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import {
    MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1,
    type ManagedPluginWebhookRequestV1,
    type ManagedPluginWebhookResultV1,
} from '@happier-dev/protocol/plugins/webhooks/managedRepositoryWebhookRpcV1';
import {
    readManagedGithubRepositoryEventV1,
} from '@happier-dev/protocol/automations/event-setup-result';

import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import {
    isAvailableE2eeAutomationAccountEncryptionV1,
    resolveAutomationWorkerAccountEncryption,
} from '@/plugins/runtime/automations/automationAccountCurrentness';
import { acquireExecutableAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import type { StoredCredentials } from '@/persistence';

const unavailable = { kind: 'unavailable', code: 'target_unavailable' } as const;

/** Only the admitted Home socket can reach this handler, including on an E2EE Account. */
export function registerManagedRepositoryHookFromHome(input: Readonly<{
    rpc: RpcHandlerRegistrar;
    readCredentials(): Promise<StoredCredentials | null>;
    connectMcpEventServer?: MachineMcpEventConnector;
    awaitMcpEventSourcesReady?: () => Promise<void>;
}>) {
    input.rpc.registerHandler<ManagedPluginWebhookRequestV1, ManagedPluginWebhookResultV1>(
        MANAGED_PLUGIN_WEBHOOK_DAEMON_RPC_METHOD_V1,
        async (request, context) => {
            if (context?.authorization?.kind !== SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.MANAGED_PLUGIN_WEBHOOK_SERVER_ORIGIN) return unavailable;
            const { signal } = context;
            const { binding, storedDefinitionEnvelope } = request;
            if (binding.triggerKind !== 'pluginEvent') return unavailable;
            try {
                const credentials = await input.readCredentials();
                if (!credentials) return unavailable;
                const encryption = await resolveAutomationWorkerAccountEncryption({ token: credentials.token, credentials, signal });
                if (encryption.kind !== 'available') return unavailable;
                const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: encryption.witness.mode,
                    binding,
                    envelope: storedDefinitionEnvelope,
                    ...(request.kind === 'subscribeSep3415'
                        ? { sep3415WebhookSigningSecretFor: 'machineSubscribe' as const } : {}),
                    ...(isAvailableE2eeAutomationAccountEncryptionV1(encryption)
                        ? { material: encryption.material.material } : {}),
                });
                if (opened.kind !== 'available') return unavailable;
                const definition = createStoredReadSchema(AutomationEventTriggerDefinitionStoredPayloadV1Schema).safeParse(opened.definition);
                if (!definition.success) return unavailable;
                if (request.kind === 'subscribeSep3415' || request.kind === 'unsubscribeSep3415') {
                    const config = McpSep3415AutomationEventSourceConfigV1Schema.safeParse(definition.data.sourceConfig);
                    if (!config.success
                        || binding.eventRef.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1
                        || binding.eventRef.localId !== buildMcpEventContributionLocalId(config.data.serverId, config.data.eventName)
                        || definition.data.sourceInstanceId !== buildSep3415EventSourceInstanceIdV1(config.data)
                        || !input.connectMcpEventServer) return unavailable;
                    const encrypted = encryption.witness.mode === 'e2ee';
                    if ((encrypted || request.kind === 'unsubscribeSep3415') && request.sourceInstanceId !== definition.data.sourceInstanceId) {
                        return { kind: 'unavailable', code: 'mcp_webhook_source_identity_mismatch' };
                    }
                    const privateSigningSecret = encrypted ? definition.data.sep3415WebhookSigningSecret : undefined;
                    const signingSecret = privateSigningSecret ?? (request.kind === 'subscribeSep3415' ? request.signingSecret : undefined);
                    if (request.kind === 'subscribeSep3415' && !signingSecret) return unavailable;
                    if (input.awaitMcpEventSourcesReady) await raceWithAbort(input.awaitMcpEventSourcesReady(), signal);
                    const lease = await acquireExecutableAuthoritativePluginRuntimeRegistryLease({ signal });
                    try {
                        const declaration = lease.registry.contributes.automationEligibleEvents?.find(({ event }) =>
                            event.identity.pluginId === binding.eventRef.pluginId && event.identity.localId === binding.eventRef.localId
                            && event.automation.source.supportedObservationTransports.includes('durablePush'));
                        if (!declaration || !lease.registry.resolveCurrentPluginMaterializationRef) return unavailable;
                        if (!lease.registry.resolveCurrentPluginMaterializationRef(binding.eventRef.pluginId)) {
                            await lease.registry.activateContributionsOnDemand([{ pluginId: binding.eventRef.pluginId,
                                family: 'actions', localId: declaration.setupAction.identity.localId }]);
                        }
                        const materialization = lease.registry.resolveCurrentPluginMaterializationRef(binding.eventRef.pluginId);
                        if (materialization?.machineId !== context.authorization.machineId
                            || materialization.materializationId !== request.materializationId) return unavailable;
                        const connection = await input.connectMcpEventServer(config.data.serverId, signal);
                        if (!connection) return unavailable;
                        try {
                            const callback = {
                                name: config.data.eventName,
                                ...(config.data.input ? { arguments: config.data.input } : {}),
                                callbackUrl: request.publicUrl,
                            };
                            if (request.kind === 'unsubscribeSep3415') {
                                if (!connection.transport.unsubscribeWebhook) return unavailable;
                                await connection.transport.unsubscribeWebhook(callback, signal);
                                return { kind: 'removed' };
                            }
                            if (!signingSecret) return unavailable;
                            const subscription = await connection.transport.subscribeWebhook?.({
                                ...callback,
                                signingSecret,
                                cursor: request.cursor,
                                ttlMs: request.ttlMs,
                            }, signal);
                            const homeRenewal = encrypted ? undefined : connection.homeRenewalFor(callback.name, callback.arguments);
                            return subscription ? { kind: 'subscribedSep3415',
                                subscription: typeof homeRenewal === 'object' ? { ...subscription, homeRenewal } : subscription,
                                requiresMachineOnlySecret: encrypted || connection.requiresMachineOnlySecret,
                                ...(typeof homeRenewal === 'string' ? { homeRenewalUrl: homeRenewal } : {}) } : unavailable;
                        } finally {
                            await connection.close().catch(() => logger.debug('MCP webhook connection cleanup failed'));
                        }
                    } finally {
                        await lease.release().catch(() => logger.debug('MCP webhook execution cleanup failed'));
                    }
                }
                const event = readManagedGithubRepositoryEventV1(binding.eventRef);
                if (!event || (request.kind === 'subscribePullRequests' || request.kind === 'unsubscribePullRequests')
                    && event !== 'pull_request') return unavailable;
                const { readGithubManagedRepositoryHookSource } = await import('@happier-dev/plugins-scm-github/managed-repository-webhook');
                signal.throwIfAborted();
                const source = readGithubManagedRepositoryHookSource(definition.data.sourceInstanceId, definition.data.sourceConfig);
                if (!source || source.repositoryId !== request.repositoryId) return unavailable;
                const lease = await acquireExecutableAuthoritativePluginRuntimeRegistryLease({ signal });
                try {
                    return await lease.registry.targetActionInvocations.writeManagedGithubRepositoryHook({
                        request, source, event, machineId: context.authorization.machineId, signal,
                    });
                } finally {
                    await lease.release();
                }
            } catch (error) {
                // Errors from the writer may have seen verifier bytes. Only typed statuses return.
                if (request.kind === 'subscribeSep3415' || request.kind === 'unsubscribeSep3415') {
                    if (isRemoteMcpRequestAuthFailure(error)) return { kind: 'unavailable', code: error.code };
                    if (error instanceof RemoteMcpAuthenticationRequiredError) return { kind: 'unavailable', code: 'mcp_sign_in_required' };
                    // The MCP client is loaded by the connection that failed, never by daemon start.
                    const sdk = await import('@/mcp/sdk/client').catch(() => null);
                    if (!sdk) return unavailable;
                    if (error instanceof sdk.UnauthorizedError || error instanceof sdk.SdkHttpError && error.status === 401) {
                        return { kind: 'unavailable', code: 'mcp_sign_in_required' };
                    }
                    if (error instanceof sdk.SdkHttpError && error.status === 403) {
                        return { kind: 'unavailable', code: 'mcp_webhook_subscription_forbidden' };
                    }
                }
                return unavailable;
            }
        },
    );
}
