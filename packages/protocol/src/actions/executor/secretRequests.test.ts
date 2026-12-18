import { describe, expect, it } from 'vitest';

import { createActionExecutor } from '../actionExecutor.js';
import { getActionSpec, PLUGIN_ACTION_INPUT_SCHEMAS } from '../actionSpecs.js';
import { resolveActionCatalogSurfaceProjection } from '../actionCatalog.js';
import { SECRET_REQUEST_ACTION_ID_V1 as actionId } from '../actionIds.js';
import { projectActionObservationInput } from './approvalResults.js';
import type { ApprovalRequest } from '../../approvals/approvalRequestV1.js';

const request = { purpose: 'Read an authorized test value', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };

describe('Session command secret requests', () => {
  it('advertises only the value-free request to agent and MCP callers', () => {
    const spec = getActionSpec(actionId);
    for (const surface of ['agent', 'mcp'] as const) {
      const { inputSchema } = resolveActionCatalogSurfaceProjection(spec, surface);
      expect(inputSchema.safeParse(request).success).toBe(true);
      expect(inputSchema.safeParse({ ...request, value: 'public-input-canary' }).success).toBe(false);
    }
  });

  it('refuses a request without a live Session and never records a supplied value', async () => {
    const requests: ApprovalRequest[] = [];
    const executor = createActionExecutor({ approvalsCreate: async ({ request }) => {
      requests.push(request);
      return { artifactId: 'approval' };
    } });
    const result = await executor.execute(actionId, request, { surface: 'agent', authority: 'account_automation' });
    expect(result).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    const withValue = await executor.execute(actionId, { ...request, value: 'public-input-canary' },
      { surface: 'agent', authority: 'account_automation' });
    expect(withValue).toMatchObject({ ok: false, errorCode: 'confidential_choice_required' });
    expect(requests).toEqual([]);
  });

  it('lets a plugin requester open a value-free approval against its live Session', async () => {
    const requests: ApprovalRequest[] = [];
    const executor = createActionExecutor({
      approvalsCreate: async ({ request: approval }) => {
        requests.push(approval);
        return { artifactId: 'approval' };
      },
      approvalsUpdate: async () => { throw new Error('Unexpected approval update while the Session is live'); },
      resolveSessionSecretRequestTarget: ({ sessionId, accountId }) => sessionId === 'live-session' && accountId === 'requester'
        ? { machineId: 'machine', instanceKey: 'instance', onUnavailable: async () => true,
          deliver: async () => { throw new Error('Public input cannot deliver a secret'); } }
        : null,
    });
    const schema = PLUGIN_ACTION_INPUT_SCHEMAS[actionId];
    const context = {
      surface: 'plugin', authority: 'account_automation', runtimeAccountId: 'requester', serverId: 'home',
      serverIdentityId: 'stable-home', defaultSessionId: 'live-session', defaultSessionMachineId: 'machine',
      actionRequestId: 'plugin-request',
      actionCaller: {
        kind: 'plugin', pluginId: 'example.requests', contributionLocalId: 'panel',
        sourceCustody: { kind: 'development', registeredRootId: 'requests-root' },
      },
    } as const;
    const result = await executor.execute(actionId, schema.parse(request), context);
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created', artifactId: 'approval' },
    });
    expect(requests).toMatchObject([{ actionArgs: request, status: 'open', approval: { flow: 'deferred' } }]);

    const withValue = { ...request, value: 'public-input-canary' };
    expect(projectActionObservationInput(actionId, withValue)).toEqual(request);
    expect(schema.safeParse(withValue).success).toBe(false);
    expect(await executor.execute(actionId, withValue, context)).toMatchObject({ ok: false, errorCode: 'confidential_choice_required' });
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain(withValue.value);
  });
});
