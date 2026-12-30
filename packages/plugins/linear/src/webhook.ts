import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { admitDurablePushPluginEventObservationForSourcesV1 } from '@happier-dev/plugin-sdk/events';
import { decodePluginWebhookActionRawBody, PluginWebhookActionInputSchema,
  type PluginWebhookActionResult } from '@happier-dev/plugin-sdk/webhooks';

import { LINEAR_ACTIONS, LINEAR_PLUGIN_ID } from './contracts.js';
import { LINEAR_AUTOMATION_EVENT_REF, LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION,
  LINEAR_AUTOMATION_WEBHOOK_ID, LinearAutomationSourceConfigSchema, LinearWebhookIssueSchema,
  normalizeLinearWebhookAutomationEvent, readLinearWebhookTriggerKind } from './automationEvents.js';
import { linearEntryRef } from './source.js';

const ignored = { kind: 'settled', disposition: 'ignored' } as const;
// The SDK's observation builder must produce evidence or exit before admission.
const offTeam = Symbol('offTeam');
type JsonRecord = Readonly<Record<string, unknown>>;
function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

/** Host-verified raw delivery; the Home signer and sender policy own authentication. */
export async function receiveLinearAutomationWebhook(raw: unknown,
  context: PluginInvocationContext): Promise<PluginWebhookActionResult> {
  const caller = context.caller;
  if (context.surface !== 'plugin' || caller?.kind !== 'host' || caller.domain !== 'ingress'
    || caller.originSurface !== 'webhook' || caller.contribution.id !== LINEAR_AUTOMATION_WEBHOOK_ID
    || caller.contribution.qualifiedId !== `${LINEAR_PLUGIN_ID}/${LINEAR_AUTOMATION_WEBHOOK_ID}`) {
    return { kind: 'deadLetter', code: 'linear_webhook_caller_invalid' };
  }
  const parsed = PluginWebhookActionInputSchema.safeParse(raw);
  if (!parsed.success) return { kind: 'deadLetter', code: 'linear_webhook_input_invalid' };
  const input = parsed.data;
  if (input.verified.verifier !== 'linear_hmac_sha256_v1'
    || input.endpoint.webhookContribution.pluginId !== LINEAR_PLUGIN_ID
    || input.endpoint.webhookContribution.localId !== LINEAR_AUTOMATION_WEBHOOK_ID
    || !input.endpoint.webhookEndpointId) return { kind: 'deadLetter', code: 'linear_webhook_input_invalid' };

  let body: JsonRecord | null;
  try { body = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decodePluginWebhookActionRawBody(input)))); }
  catch { return { kind: 'deadLetter', code: 'linear_webhook_payload_invalid' }; }
  if (!body || (body.type !== 'Issue' && body.type !== 'Comment')
    || body.type !== input.verified.eventType) return ignored;
  const eventKind = body.type === 'Issue' ? 'issueAssigned' : 'commentMentioned';
  const data = record(body.data);
  const issueId = body.type === 'Comment' ? data?.issueId : data?.id;
  if (typeof issueId !== 'string' || issueId.length === 0) return ignored;

  const configs = new Map<string, ReturnType<typeof LinearAutomationSourceConfigSchema.parse>>();
  try {
    const outcome = await admitDurablePushPluginEventObservationForSourcesV1({
      eventRef: LINEAR_AUTOMATION_EVENT_REF(eventKind),
      sourceInstanceIds: [input.endpoint.sourceInstanceId],
      sourceContractVersion: LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION,
      selectDefinition(definition) {
        const parsedConfig = LinearAutomationSourceConfigSchema.safeParse(definition.sourceConfig);
        if (!parsedConfig.success) return false;
        const config = parsedConfig.data;
        if (readLinearWebhookTriggerKind(body, config) !== eventKind) return false;
        configs.set(definition.triggerId, config);
        return true;
      },
      async buildObservation(definitions) {
        const config = configs.get(definitions[0]!.triggerId);
        if (!config) throw new Error('linear_webhook_source_unavailable');
        const issue = eventKind === 'commentMentioned'
          ? LinearWebhookIssueSchema.parse(await context.services.actions.execute({ pluginId: LINEAR_PLUGIN_ID,
            localId: LINEAR_ACTIONS.automationIssueRead }, { credentialRef: config.credentialRef, issueId },
          { signal: context.signal })) : undefined;
        const normalized = normalizeLinearWebhookAutomationEvent({ body, eventType: input.verified.eventType,
          config, issue });
        if (normalized === 'offTeam') throw offTeam;
        if (!normalized) throw new Error('linear_webhook_payload_invalid');
        return { occurrenceId: input.delivery.providerDeliveryId, occurredAt: normalized.occurredAt,
          observationReceivedAt: input.delivery.receivedAtMs, observedDelta: 0,
          payload: { issue: normalized.issue, actor: normalized.actor,
            ...(eventKind === 'issueAssigned'
              ? { reviewTarget: { entryRef: linearEntryRef(normalized.issue.id), assignment: true as const } } : {}),
            ...(normalized.commentBody ? { commentBody: normalized.commentBody } : {}) } };
      },
    }, context, input.endpoint.webhookEndpointId);
    return outcome.kind === 'unsettled'
      ? { kind: 'retry', code: outcome.failure?.code ?? 'linear_automation_unavailable' }
      : outcome.admissions?.length ? { kind: 'settled', disposition: 'accepted' } : ignored;
  } catch (error) {
    if (context.signal.aborted) throw error;
    return error === offTeam ? ignored : { kind: 'retry', code: 'linear_automation_unavailable' };
  }
}
