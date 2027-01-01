import Fastify from 'fastify';
import { expect, it } from 'vitest';

import { ExternalActionExecutionAuthorizationV1Schema, type ActionExecutorContext } from '@happier-dev/protocol';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import { createCliActionDeps } from './createCliActionDeps';
import { registerAccountHomeHttp } from './widgetApproval.testkit';

const serverId = 'check-home';
const actionId = WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID;
const caller = { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 } as const;
const automationId = 'automation';
const checkTriggerId = 'saved-schedule';

async function startHome(accountId: string) {
  const app = Fastify();
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const requests: { authorization: string | undefined; url: string }[] = [];
  const definition = AutomationDefinitionDetailSchema.parse({
    id: automationId, name: 'Activity check', description: null, targetType: null, existingSessionId: null,
    enabled: true, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
    hostedDataViewArtifactId: 'view-artifact',
    observationOnly: { kind: 'observationOnly', templateVersion: 1, brokerDelivery: {
      brokerId: 'broker', permission: { permissionId: '11111111-1111-4111-8111-111111111111', permissionDigest: Buffer.alloc(32, 1).toString('base64url') },
      input: { sealedOperand: { keyId: 'operand-key', ciphertext: 'YWJj' } },
    } },
    triggers: [{ id: checkTriggerId, kind: 'schedule', enabled: true, revision: 1, createdAt: 1, updatedAt: 1,
      nextRunAt: 2, triggerDefinitionEnvelope: null,
      schedule: { kind: 'interval', everyMs: 60000, scheduleExpr: null, timezone: null } }],
  });
  const machineDefinition = AutomationDefinitionDetailSchema.parse({
    ...definition, hostedDataViewArtifactId: undefined, observationOnly: undefined, executionPlacement: 'machine',
    executionRecipe: { v: 2, templateVersion: 1,
      workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, visibleTeamId: null } },
      visibleTeamId: null, triggerEvidence: null },
  });
  let automation = definition;
  registerAccountHomeHttp(app, { accountId, serverId });
  app.get('/v3/automations/:id', async (request, reply) => {
    requests.push({ authorization: request.headers.authorization, url: request.url });
    return request.headers.authorization === `Bearer ${token}` ? automation : reply.code(401).send();
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, url, requests, credentials: { token, encryption: null },
    setMachineAutomation: () => { automation = machineDefinition; } };
}

it('marks only the exact hosted Check now in a Session approval using the requester Account', async () => {
  const channel = await createRequesterCurrentnessSocketHarness();
  const [requester, installed] = await Promise.all([startHome('requester'), startHome('installed')]);
  let custody: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> = null;
  try {
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed', binding: {
      accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: serverId, machineId: 'check-machine',
      custodianAccountId: 'installed', installationId: 'installation', actionId, requestId: 'request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'check-machine' },
      sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'request' },
      sessionActionSource: { machineId: 'session-host', installationId: 'session-installation' },
    } });
    custody = await admitRequesterAccountActionContext({ authorization, credentials: requester.credentials,
      serverId, serverIdentityId: serverId, serverHttpBaseUrl: requester.url, isCurrent: async () => true });
    expect(custody).not.toBeNull();

    const deps = createCliActionDeps({ token: installed.credentials.token, credentials: installed.credentials,
      sessionId: caller.sessionId, mode: 'plain', ctx: null, serverId, serverHttpBaseUrl: installed.url });
    const input = { automationId, checkTriggerId };
    const defaultPreview = {
      actionId, actionArgs: input, summary: 'Check now',
    } satisfies Parameters<NonNullable<typeof deps.buildApprovalPreview>>[0]['defaultPreview'];
    const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', actionCaller: caller,
      runtimeAccountId: 'requester', externalActionExecutionAuthorization: custody!.authorization };
    const preview = (context: ActionExecutorContext, input: { automationId: string; checkTriggerId?: string }) =>
      deps.buildApprovalPreview!({ actionId, input, context, defaultPreview });

    expect(await preview(context, input)).toEqual({ ...defaultPreview, requesterAppHostedCheckNow: true });
    expect(requester.requests).toEqual([{
      authorization: `Bearer ${requester.credentials.token}`, url: `/v3/automations/${automationId}?hostedWorkflowSite=1`,
    }]);
    expect(await preview(context, { automationId, checkTriggerId: 'unsaved-schedule' })).toEqual(defaultPreview);
    expect(await preview(context, { automationId })).toEqual(defaultPreview);
    expect(await preview({ ...context, actionCaller: { kind: 'host' } }, input)).toEqual(defaultPreview);
    expect(await preview({ ...context, externalActionExecutionAuthorization: authorization }, input)).toEqual(defaultPreview);
    expect(await preview({ ...context, externalActionExecutionAuthorization: undefined }, input)).toEqual(defaultPreview);
    expect(requester.requests).toHaveLength(2);
    requester.setMachineAutomation();
    expect(await preview(context, input)).toEqual(defaultPreview);
    expect(requester.requests).toHaveLength(3);
    expect(installed.requests).toEqual([]);
  } finally {
    await custody?.dispose();
    await Promise.all([requester.app.close(), installed.app.close(), channel.close()]);
  }
});
