import { AutomationEventTriggerDefinitionStoredPayloadV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { buildSep3415EventSourceInstanceIdV1, McpSep3415AutomationEventSourceConfigV1Schema, readSep3415ManagedWebhookSourceV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import type { AutomationTriggerDefinition } from '@happier-dev/protocol/automations/automationTriggerDefinition';

import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { readAutomationTriggerDefinitionBinding, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from '@/app/automations/automationStoredContentRead';
import type { AutomationTriggerItem } from '@/app/automations/automationTypes';

import { Sep3415WebhookSetupError, setupSep3415WebhookSubscriptionV1 } from './sep3415WebhookIngress';

const StoredEventDefinition = createStoredReadSchema(AutomationEventTriggerDefinitionStoredPayloadV1Schema);

/** Reads the authored delivery choice before a watcher can be saved. */
export function requestsManagedSep3415Webhook(trigger: AutomationTriggerDefinition | undefined): boolean {
    if (trigger?.kind !== 'pluginEvent' || trigger.eventRef.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1) return false;
    if (trigger.observationTransport.kind === 'durablePush') return true;
    if (!('sourceConfig' in trigger)) return 'managedSep3415Webhook' in trigger && trigger.managedSep3415Webhook !== undefined;
    return readSep3415ManagedWebhookSourceV1(trigger.eventRef, trigger.sourceConfig) !== null;
}

export const sep3415RegistrationTriggerSelect = {
    id: true, automationId: true, enabled: true, definitionEnvelope: true, observationTransport: true,
    webhookEndpointId: true, revision: true, kind: true, eventPluginId: true, eventLocalId: true,
    sourceSelectorId: true, watcherMachineId: true, watcherMachineInstallationId: true, watcherMaterializationId: true,
} as const;

/** Reads the committed opt-in and target from the same saved definition admitted by Automation. */
export function readManagedSep3415WebhookRequest(trigger: Pick<AutomationTriggerItem, keyof typeof sep3415RegistrationTriggerSelect>, mode: 'plain' | 'e2ee') {
    if (trigger.eventPluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1 || !trigger.enabled || !trigger.definitionEnvelope) return null;
    const existingEndpointId = trigger.observationTransport === 'durablePush' ? trigger.webhookEndpointId : null;
    if (!existingEndpointId && trigger.observationTransport !== 'socket' && trigger.observationTransport !== 'checkpointedPull') return null;
    const binding = readAutomationTriggerDefinitionBinding({
        automationId: trigger.automationId, triggerId: trigger.id, triggerRevision: trigger.revision,
        triggerKind: trigger.kind, triggerEventPluginId: trigger.eventPluginId,
        triggerEventLocalId: trigger.eventLocalId, triggerSourceSelectorId: trigger.sourceSelectorId,
    });
    if (!binding) return null;
    const outer = validateAutomationTriggerDefinitionEnvelopeOuterForMode({ raw: trigger.definitionEnvelope, mode, binding });
    if (outer.kind !== 'available') return null;
    if (mode === 'e2ee') {
        return existingEndpointId ? { trigger, binding, envelope: outer.envelope, existingEndpointId, mode } as const : null;
    }
    const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding, envelope: outer.envelope });
    if (opened.kind !== 'available') return null;
    const definition = StoredEventDefinition.safeParse(opened.definition);
    if (!definition.success) return null;
    const source = McpSep3415AutomationEventSourceConfigV1Schema.safeParse(definition.data.sourceConfig);
    if (!source.success || (!existingEndpointId && source.data.delivery !== 'webhook')) return null;
    return { trigger, binding, envelope: outer.envelope, source: source.data, sourceInstanceId: definition.data.sourceInstanceId, existingEndpointId, mode } as const;
}

/** The server decides; a day keeps renewal traffic small and outlasts missed maintenance passes. */
const REQUESTED_SUBSCRIPTION_LIFETIME_MS = 24 * 60 * 60_000;

/** Dispatches the admitted subscription on the Machine declaring the MCP server config. */
export async function registerManagedSep3415Webhook(params: Readonly<{
    accountId: string;
    request: NonNullable<ReturnType<typeof readManagedSep3415WebhookRequest>>;
    publicBaseUrl: string | null;
    forward: ForwardManagedPluginWebhookOperation;
}>) {
    const { request, accountId, publicBaseUrl } = params;
    const { trigger, binding, envelope, existingEndpointId } = request;
    const { watcherMachineId, watcherMachineInstallationId, watcherMaterializationId } = trigger;
    const unavailable = (code: string) => ({ triggerId: binding.triggerId, result: { kind: 'unavailable', code } } as const);
    if (publicBaseUrl === null) return unavailable('mcp_webhook_home_unreachable');
    const target = watcherMachineId && watcherMachineInstallationId && watcherMaterializationId
        ? { machineId: watcherMachineId, installationId: watcherMachineInstallationId, materializationId: watcherMaterializationId }
        : undefined;
    if (!existingEndpointId && !target) return unavailable('target_unavailable');
    if (request.mode === 'plain' && request.sourceInstanceId !== buildSep3415EventSourceInstanceIdV1(request.source)) {
        return unavailable('mcp_webhook_source_identity_mismatch');
    }
    try {
        const { observation } = await setupSep3415WebhookSubscriptionV1({
            accountId, automationId: trigger.automationId, triggerId: trigger.id, triggerRevision: trigger.revision,
            ...(request.mode === 'e2ee'
                ? { mode: request.mode, existingEndpointId: request.existingEndpointId }
                : { serverId: request.source.serverId, eventName: request.source.eventName, inputArgs: request.source.input,
                    ...(existingEndpointId ? { existingEndpointId } : {}) }),
            publicBaseUrl, ttlMs: REQUESTED_SUBSCRIPTION_LIFETIME_MS, ...(target ? { target } : {}),
            subscribe: async ({ endpointId, operationId, callbackUrl, signingSecret, target, sourceInstanceId, ttlMs, cursor }:
                Parameters<Extract<Parameters<typeof setupSep3415WebhookSubscriptionV1>[0], { mode: 'e2ee' }>['subscribe']>[0]) => {
                if (!target) throw new Sep3415WebhookSetupError('target_unavailable');
                const result = await params.forward({
                    target: { accountId, machineId: target.machineId, installationId: target.installationId },
                    operation: {
                        kind: 'subscribeSep3415', endpointId, operationId,
                        materializationId: target.materializationId, binding, storedDefinitionEnvelope: envelope,
                        publicUrl: callbackUrl, ...(signingSecret ? { signingSecret } : {}), ttlMs, ...(cursor !== undefined ? { cursor } : {}), ...(request.mode === 'e2ee' ? { sourceInstanceId } : {}),
                    },
                });
                if (result.kind === 'unavailable') throw new Sep3415WebhookSetupError(result.code);
                if (result.kind !== 'subscribedSep3415') throw new Sep3415WebhookSetupError('mcp_webhook_subscription_invalid');
                return result;
            },
        });
        return { triggerId: binding.triggerId, result: { kind: 'webhook' }, observation } as const;
    } catch (error) {
        return unavailable(error instanceof Sep3415WebhookSetupError ? error.code : 'mcp_webhook_setup_failed');
    }
}
