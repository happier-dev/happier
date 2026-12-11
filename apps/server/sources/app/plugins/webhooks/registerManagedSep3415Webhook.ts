import { AutomationEventTriggerDefinitionStoredPayloadV1Schema } from '@happier-dev/protocol/automations/automationEventV1';
import { openAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { buildSep3415EventSourceInstanceIdV1, McpSep3415AutomationEventSourceConfigV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';

import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { readAutomationTriggerDefinitionBinding, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from '@/app/automations/automationStoredContentRead';
import type { AutomationTriggerItem } from '@/app/automations/automationTypes';

import { Sep3415WebhookSetupError, setupSep3415WebhookSubscriptionV1 } from './sep3415WebhookIngress';

const StoredEventDefinition = createStoredReadSchema(AutomationEventTriggerDefinitionStoredPayloadV1Schema);

/** Reads the committed opt-in and target from the same saved definition admitted by Automation. */
export function readManagedSep3415WebhookRequest(trigger: AutomationTriggerItem) {
    if (trigger.eventPluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1 || !trigger.enabled || !trigger.definitionEnvelope) return null;
    const existingEndpointId = trigger.observationTransport === 'durablePush' ? trigger.webhookEndpointId : null;
    if (!existingEndpointId && trigger.observationTransport !== 'socket' && trigger.observationTransport !== 'checkpointedPull') return null;
    const binding = readAutomationTriggerDefinitionBinding({
        automationId: trigger.automationId, triggerId: trigger.id, triggerRevision: trigger.revision,
        triggerKind: trigger.kind, triggerEventPluginId: trigger.eventPluginId,
        triggerEventLocalId: trigger.eventLocalId, triggerSourceSelectorId: trigger.sourceSelectorId,
    });
    if (!binding) return null;
    // Home durablePush admission supports Plain Accounts. An encrypted definition stays opaque.
    const outer = validateAutomationTriggerDefinitionEnvelopeOuterForMode({ raw: trigger.definitionEnvelope, mode: 'plain', binding });
    if (outer.kind !== 'available') return null;
    const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding, envelope: outer.envelope });
    if (opened.kind !== 'available') return null;
    const definition = StoredEventDefinition.safeParse(opened.definition);
    if (!definition.success) return null;
    const source = McpSep3415AutomationEventSourceConfigV1Schema.safeParse(definition.data.sourceConfig);
    if (!source.success || (!existingEndpointId && source.data.delivery !== 'webhook')) return null;
    return { trigger, binding, envelope: outer.envelope, source: source.data, sourceInstanceId: definition.data.sourceInstanceId, existingEndpointId };
}

/** Dispatches the admitted subscription on the Machine declaring the MCP server config. */
export async function registerManagedSep3415Webhook(params: Readonly<{
    accountId: string;
    request: NonNullable<ReturnType<typeof readManagedSep3415WebhookRequest>>;
    publicBaseUrl: string | null;
    forward: ForwardManagedPluginWebhookOperation;
}>) {
    const { request: { trigger, binding, envelope, source, sourceInstanceId, existingEndpointId }, accountId, publicBaseUrl } = params;
    const { watcherMachineId, watcherMachineInstallationId, watcherMaterializationId } = trigger;
    const unavailable = (code: string) => ({ triggerId: binding.triggerId, result: { kind: 'unavailable', code } } as const);
    if (publicBaseUrl === null) return unavailable('mcp_webhook_home_unreachable');
    const target = watcherMachineId && watcherMachineInstallationId && watcherMaterializationId
        ? { machineId: watcherMachineId, installationId: watcherMachineInstallationId, materializationId: watcherMaterializationId }
        : undefined;
    if (!existingEndpointId && !target) return unavailable('target_unavailable');
    const inputArgs = source.input;
    if (sourceInstanceId !== buildSep3415EventSourceInstanceIdV1(source)) {
        return unavailable('mcp_webhook_source_identity_mismatch');
    }
    try {
        const { observation } = await setupSep3415WebhookSubscriptionV1({
            accountId, automationId: trigger.automationId, triggerId: trigger.id, triggerRevision: trigger.revision,
            serverId: source.serverId, eventName: source.eventName, inputArgs, publicBaseUrl,
            ...(existingEndpointId ? { existingEndpointId } : {}), ...(target ? { target } : {}),
            subscribe: async ({ endpointId, callbackUrl, signingSecret, target }) => {
                if (!target) throw new Sep3415WebhookSetupError('target_unavailable');
                const result = await params.forward({
                    target: { accountId, machineId: target.machineId, installationId: target.installationId },
                    operation: {
                        kind: 'subscribeSep3415', endpointId, operationId: `${endpointId}:subscribe`,
                        materializationId: target.materializationId, binding, storedDefinitionEnvelope: envelope,
                        publicUrl: callbackUrl, signingSecret,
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
