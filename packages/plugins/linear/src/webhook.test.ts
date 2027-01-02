import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { readLinearWebhookIssue } from './automationActions.js';
import { LINEAR_AUTOMATION_EVENT_REF } from './automationEvents.js';
import { LINEAR_ACTIONS, LINEAR_PLUGIN_ID, LINEAR_SOURCE_ID } from './contracts.js';
import { account, host } from './fixtures.test-support.js';
import { receiveLinearAutomationWebhook } from './webhook.js';

const webhookId = 'automation/linear-events-v1';
const endpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
const teamId = '72b2a2dc-6f4f-4423-9d34-24b5bd10634a';
const otherTeam = { id: '00e0d49c-c00a-4ad0-8d55-972524835c42', name: 'Support', key: 'SUP' };
const actorId = 'b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba';
const assigneeId = 'aacdca22-6266-4c0a-ab3c-8fa70a26765c';
const issue = { id: '539068e2-ae88-4d09-bd75-22eb4a59612f', identifier: 'LIN-1778',
  title: 'Fix webhook handling', url: 'https://linear.app/acme/issue/LIN-1778/fix-webhook-handling',
  team: { id: teamId, name: 'Engineering', key: 'LIN' } };
const sourceConfig = { v: 1, teamId, teamName: 'Engineering', teamKey: 'LIN', credentialRef: account,
  mentionHandle: '@happier', webhookRoutingPolicy: { kind: 'linearActorAllowListV1', allowedSenderIds: [actorId] } };
const occurrenceId = '6f1d4c4e-2a7b-4a51-9f3e-7f4a0a5b9c11';

function delivery(eventType: string, change: { action: string; data: object; updatedFrom?: object }) {
  const rawBody = Buffer.from(JSON.stringify({ type: eventType, ...change,
    actor: { id: actorId, type: 'user', name: 'Ana' }, webhookTimestamp: 1_786_000_000_000 }));
  return { v: 1 as const,
    endpoint: { webhookContribution: { pluginId: LINEAR_PLUGIN_ID, localId: webhookId }, sourceInstanceId: 'linear-source', webhookEndpointId: endpointId },
    delivery: { deliveryId: 'delivery-1', attempt: 1, replay: 0, receivedAtMs: 1_786_000_000_001, providerDeliveryId: occurrenceId },
    request: { contentType: 'application/json', headers: [{ name: 'linear-event' as const, value: eventType }],
      rawBodyBytes: rawBody.byteLength, rawBodyBase64: rawBody.toString('base64') },
    verified: { verifier: 'linear_hmac_sha256_v1' as const, eventType },
  };
}

function comment(body = 'Please ask @Happier to review.') {
  return delivery('Comment', { action: 'create',
    data: { id: '77217de3-fb52-4dad-bb9a-b356beb93de8', issueId: issue.id, body } });
}

function assignment(owningTeamId: string) {
  return delivery('Issue', { action: 'update',
    data: { id: issue.id, identifier: issue.identifier, title: issue.title, url: issue.url,
      teamId: owningTeamId, assigneeId },
    updatedFrom: { assigneeId: null } });
}

function webhookHost(kind: 'commentMentioned' | 'issueAssigned', returnedIssue: unknown = issue,
  admission: object = { kind: 'admitted', runId: 'run-1', checkpointSafe: true }) {
  const eventRef = LINEAR_AUTOMATION_EVENT_REF(kind);
  const provider = host(({ operationName, variables }) => {
    expect(operationName).toBe('LinearAutomationIssue');
    expect(variables).toEqual({ id: issue.id });
    return { issue: returnedIssue };
  });
  const admissions: unknown[] = [];
  const execute = vi.fn(async (action: unknown, input: unknown): Promise<unknown> => {
    if (action === 'automation.event.sources.list') return { kind: 'page', revision: '1', nextCursor: null,
      definitions: [{ automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'linear-trigger',
        triggerRevision: 1, sourceSelectorId: '3f5b6d0e-1c4a-4d2b-9f77-2a0c4e6b8d91', eventRef,
        sourceInstanceId: 'linear-source', sourceContractVersion: 1,
        sourceConfig: kind === 'issueAssigned' ? { ...sourceConfig, assigneeId } : sourceConfig,
        observationTransport: { kind: 'durablePush', webhookEndpointId: endpointId,
          endpointMaterializationRef: { pluginId: LINEAR_PLUGIN_ID, machineId: 'machine-1', materializationId: 'linear-1' },
          observationStartsAt: 0 }, filter: null, maximumObservationAgeMs: null }] };
    if (action === 'automation.event.source.status.report') return {};
    if (action === 'automation.event.admit') {
      admissions.push(input);
      return { results: [admission] };
    }
    if (typeof action === 'object' && action !== null && 'localId' in action && action.localId === LINEAR_ACTIONS.automationIssueRead) {
      return readLinearWebhookIssue(input, provider.context);
    }
    throw new Error('unexpected Action');
  });
  const context = { surface: 'plugin', caller: { kind: 'host', domain: 'ingress', originSurface: 'webhook',
    contribution: { id: webhookId, qualifiedId: `${LINEAR_PLUGIN_ID}/${webhookId}` } },
    signal: provider.context.signal, services: { ...provider.context.services, actions: { execute } },
  } as unknown as PluginInvocationContext;
  return { context, eventRef, admissions, request: provider.request };
}

describe('Linear webhook Automation Action', () => {
  it('admits a matching mention with issue context and ignores a different phrase', async () => {
    const { context, eventRef, admissions, request } = webhookHost('commentMentioned');
    const body = 'Please ask @Happier to review.';
    expect(await receiveLinearAutomationWebhook(comment(body), context))
      .toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(admissions).toMatchObject([{ eventRef, occurrenceId,
      payload: { issue: { identifier: 'LIN-1778', title: issue.title, url: issue.url, team: issue.team },
        actor: { id: actorId, name: 'Ana' }, commentBody: body,
        reviewTarget: { entryRef: {
          source: { pluginId: LINEAR_PLUGIN_ID, localId: LINEAR_SOURCE_ID },
          kindId: 'issue', collisionScope: 'linear', entryId: issue.id,
        } } } }]);
    expect(admissions[0]).not.toHaveProperty('payload.reviewTarget.assignment');
    expect(request).toHaveBeenCalledTimes(1);
    admissions.length = 0;
    request.mockClear();
    expect(await receiveLinearAutomationWebhook(comment('Please ask @happierness.'), context))
      .toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(admissions).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  // Linear Developers → Webhooks, “Data change events payload”, and Linear’s
  // Receive and Filter Webhooks guide, “Issue Payload Fields” (labelIds).
  it.each([
    ['a title update', 'issueAssigned', delivery('Issue', { action: 'update',
      data: { ...issue, teamId, assigneeId }, updatedFrom: { title: 'Previous title' } })],
    ['an ordinary comment', 'commentMentioned', comment('Please review this.')],
    ['a label change', 'issueAssigned', delivery('Issue', { action: 'update',
      data: { ...issue, teamId, assigneeId, labelIds: ['00e0d49c-c00a-4ad0-8d55-972524835c42'] },
      updatedFrom: { labelIds: [] } })],
    ['a project update without an issue', 'issueAssigned', delivery('Project', { action: 'update',
      data: { id: '00e0d49c-c00a-4ad0-8d55-972524835c42', name: 'Planning' },
      updatedFrom: { name: 'Previous name' } })],
  ] as const)('starts no Automation for %s', async (_name, kind, event) => {
    const { context, admissions, request } = webhookHost(kind);
    expect(await receiveLinearAutomationWebhook(event, context)).toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(admissions).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it('settles an off-team mention after one issue read with no admission', async () => {
    const { context, admissions, request } = webhookHost('commentMentioned', { ...issue, team: otherTeam });
    expect(await receiveLinearAutomationWebhook(comment(), context)).toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(admissions).toEqual([]);
  });

  it.each(['unavailable', 'wrong issue'] as const)('retries a mention when its issue read is %s', async (failure) => {
    const { context, admissions, request } = webhookHost('commentMentioned',
      { ...issue, id: '4bf55ad5-f4a7-4e4f-807c-8313a799f771', team: otherTeam });
    if (failure === 'unavailable') {
      request.mockResolvedValueOnce({ status: 503, finalUrl: 'https://api.linear.app/graphql',
        headers: {}, body: new Uint8Array() });
    }
    expect(await receiveLinearAutomationWebhook(comment(), context)).toMatchObject({ kind: 'retry' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(admissions).toEqual([]);
  });

  it('admits a matching reassignment from its signed delivery without an issue read', async () => {
    const { context, eventRef, admissions, request } = webhookHost('issueAssigned');
    expect(await receiveLinearAutomationWebhook(assignment(teamId), context)).toEqual({ kind: 'settled', disposition: 'accepted' });
    expect(admissions).toMatchObject([{ eventRef, occurrenceId, payload: {
      issue, actor: { id: actorId, name: 'Ana' },
      reviewTarget: { assignment: true, entryRef: {
        source: { pluginId: LINEAR_PLUGIN_ID, localId: LINEAR_SOURCE_ID },
        kindId: 'issue', collisionScope: 'linear', entryId: issue.id,
      } },
    } }]);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ['noEnabledAssignment', 'settled'],
    ['temporarilyUnavailable', 'retry'],
  ] as const)('repeats a delivery only when its Workflow can start later (%s)', async (reason, kind) => {
    const { context, admissions } = webhookHost('issueAssigned', issue, { kind: 'blocked', reason, checkpointSafe: false });
    expect(await receiveLinearAutomationWebhook(assignment(teamId), context)).toMatchObject({ kind });
    expect(admissions).toHaveLength(1);
  });

  it('settles an off-team reassignment with no issue read or admission', async () => {
    const { context, admissions, request } = webhookHost('issueAssigned');
    expect(await receiveLinearAutomationWebhook(assignment(otherTeam.id), context)).toEqual({ kind: 'settled', disposition: 'ignored' });
    expect(admissions).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });
});
