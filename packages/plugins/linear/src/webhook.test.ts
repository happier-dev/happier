import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { receiveLinearAutomationWebhook } from './webhook.js';

const pluginId = 'happier.linear';
const webhookId = 'automation/linear-events-v1';
const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
const teamId = '72b2a2dc-6f4f-4423-9d34-24b5bd10634a';
const actorId = 'b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba';
const issue = { id: '539068e2-ae88-4d09-bd75-22eb4a59612f', identifier: 'LIN-1778',
  title: 'Fix webhook handling', url: 'https://linear.app/acme/issue/LIN-1778/fix-webhook-handling',
  team: { id: teamId, name: 'Engineering', key: 'LIN' } };
const credentialRef = { service: { pluginId, localId: 'linear-account' }, accountId: 'linear-account' };
const sourceConfig = { v: 1, teamId, teamName: 'Engineering', teamKey: 'LIN', credentialRef,
  mentionHandle: '@happier', webhookRoutingPolicy: { kind: 'linearActorAllowListV1', allowedSenderIds: [actorId] } };
const eventRef = { pluginId, localId: 'automation/comment-mentioned-v1' };

function delivery(commentBody: string) {
  const rawBody = Buffer.from(JSON.stringify({ type: 'Comment', action: 'create',
    actor: { id: actorId, type: 'user', name: 'Ana' }, webhookTimestamp: 1_786_000_000_000,
    data: { id: '77217de3-fb52-4dad-bb9a-b356beb93de8', issueId: issue.id, body: commentBody } }));
  return { v: 1 as const,
    endpoint: { webhookContribution: { pluginId, localId: webhookId }, sourceInstanceId: 'linear-source', webhookEndpointId: endpointId },
    delivery: { deliveryId: 'delivery-1', attempt: 1, replay: 0, receivedAtMs: 1_786_000_000_001,
      providerDeliveryId: '6f1d4c4e-2a7b-4a51-9f3e-7f4a0a5b9c11' },
    request: { contentType: 'application/json', headers: [{ name: 'linear-event' as const, value: 'Comment' }],
      rawBodyBytes: rawBody.byteLength, rawBodyBase64: rawBody.toString('base64') },
    verified: { verifier: 'linear_hmac_sha256_v1' as const, eventType: 'Comment' },
  };
}

describe('Linear webhook Automation Action', () => {
  it('admits a matching mention with issue context and ignores a different phrase', async () => {
    const admissions: unknown[] = [];
    const execute = vi.fn(async (action: unknown, input: unknown) => {
      if (action === 'automation.event.sources.list') return { kind: 'page', revision: '1', nextCursor: null,
        definitions: [{ automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'linear-trigger',
          triggerRevision: 1, sourceSelectorId: '3f5b6d0e-1c4a-4d2b-9f77-2a0c4e6b8d91', eventRef,
          sourceInstanceId: 'linear-source', sourceContractVersion: 1, sourceConfig,
          observationTransport: { kind: 'durablePush', webhookEndpointId: endpointId,
            endpointMaterializationRef: { pluginId, machineId: 'machine-1', materializationId: 'linear-1' },
            observationStartsAt: 0 }, filter: null, maximumObservationAgeMs: null }] };
      if (action === 'automation.event.source.status.report') return {};
      if (action === 'automation.event.admit') { admissions.push(input); return { results: [{ kind: 'admitted',
        runId: 'run-1', checkpointSafe: true }] }; }
      if (typeof action === 'object' && action !== null && 'localId' in action && action.localId === 'linear/automation-issue-read') return issue;
      throw new Error('unexpected Action');
    });
    const context = { surface: 'plugin', caller: { kind: 'host', domain: 'ingress', originSurface: 'webhook',
      contribution: { id: webhookId, qualifiedId: `${pluginId}/${webhookId}` } },
      signal: new AbortController().signal, services: { actions: { execute } },
    } as unknown as PluginInvocationContext;
    expect(await receiveLinearAutomationWebhook(delivery('Please ask @Happier to review.'), context))
      .toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(admissions).toMatchObject([{ eventRef, occurrenceId: '6f1d4c4e-2a7b-4a51-9f3e-7f4a0a5b9c11',
      payload: { issue: { identifier: 'LIN-1778', title: issue.title, url: issue.url, team: issue.team },
        actor: { id: actorId, name: 'Ana' }, commentBody: 'Please ask @Happier to review.' } }]);
    admissions.length = 0;
    expect(await receiveLinearAutomationWebhook(delivery('Please ask @happierness.'), context))
      .toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(admissions).toEqual([]);
  });
});
