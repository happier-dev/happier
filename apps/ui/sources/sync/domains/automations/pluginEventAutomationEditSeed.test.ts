import { AutomationPluginEventDefinitionTriggerSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { formatPluginWebhookEndpointIdV1 } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { expect, it } from 'vitest';

import { pluginEventAutomationEditSeedFromCurrentInput, pluginEventAutomationEditSeedFromDraftInput } from './pluginEventAutomationEditSeed';

it('reopens a hosted push draft with its Home endpoint and no Machine materialization', () => {
    const webhookEndpointId = formatPluginWebhookEndpointIdV1(new Uint8Array(16));
    const sourceInstanceId = 'repository-push-source';
    const value = {
        ...AutomationPluginEventDefinitionTriggerSchema.parse({
            kind: 'pluginEvent',
            eventRef: { pluginId: 'happier.scm.forge.gitlab', localId: 'automation/repository-pushed-v1' },
            sourceInstanceId, sourceContractVersion: 1, sourceConfig: { repositoryId: '867' },
            displayLabel: 'GitLab repository', filter: null, maximumObservationAgeMs: null,
            observationTransport: {
                kind: 'durablePush', webhookEndpointId, webhookRoutingSourceInstanceId: sourceInstanceId,
            },
        }),
        enabled: true,
    };
    const draft = pluginEventAutomationEditSeedFromDraftInput({ automationId: 'automation-a', triggerId: 'trigger-a', value });
    const reopened = pluginEventAutomationEditSeedFromCurrentInput(draft, value);

    expect(reopened.observation).toStrictEqual({
        kind: 'durablePush', webhookEndpointId, webhookRoutingSourceInstanceId: sourceInstanceId,
    });
});
