import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProviderActionExecuteV1 } from './executeProviderActionV1.js';
import { parseProviderActionRequestV1 } from './providerActionsV1.js';
import { DaemonProviderModelProjectionResponseV1Schema } from '../rpc/providers.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { RPC_ERROR_CODES } from '../rpc/errors.js';
import { createProviderErrorV1 } from './errors.js';
import { createActionExecutor } from '../actions/actionExecutor.js';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '../auth/restrictedMachineCredentialScope.js';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { ApprovalRequestV2Schema } from '../approvals/approvalRequestV1.js';

afterEach(() => vi.restoreAllMocks());

const agentTargetKey = 'agent:happier.agent.codex/codex';

it('explains why a Team resource cannot fill a managed Provider purpose slot', async () => {
  const execute = createActionExecutor({});
  const input = {
    action: 'update',
    machineId: 'machine-a',
    connectionId: 'gateway-a',
    expectedRevision: 1,
    deployment: { kind: 'managedLocal', purposeBindingDefaults: {
      upstream: { kind: 'team_resource', teamId: 'team-a',
        selection: { source: 'team_resource', resourceId: 'resource-a', deliveryMode: 'brokered' } },
    } },
  };
  const result = await execute.execute('providers.connections.update', input, {
    surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
    serverId: 'test-home', machineId: 'machine-a',
  });
  expect(result).toMatchObject({
    ok: false,
    errorCode: 'invalid_parameters',
    details: { issues: expect.arrayContaining([expect.objectContaining({
      code: 'managed_purpose_bindings_invalid',
      path: ['deployment', 'purposeBindingDefaults', 'upstream'],
      message: expect.stringContaining('owned'),
    })]) },
  });
});

it('refreshes an exact connection source through the existing refresh Action without requiring an Agent', async () => {
  const operand = { machineId: 'machine-a', connectionId: 'gateway-a', forceRefresh: true };
  const request = parseProviderActionRequestV1('providers.models.refresh', operand);
  expect(() => parseProviderActionRequestV1('providers.models.list', operand)).toThrow();
  const execute = createProviderActionExecuteV1({ assertCurrent() {},
    // Machine transport is the only replaced boundary; route, operands and result admission are real.
    rpc: async input => {
      expect(input.method).toBe(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION);
      expect(input.request.input).toEqual(operand);
      return { status: 'success', connectionId: 'gateway-a', connectionRevision: 1,
        manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent', models: [],
        sourceCatalogs: [{ purpose: 'upstream', catalogObserved: true, models: [] }] };
    }, setDefault: async () => ({ status: 'unchanged' }),
  });
  expect(await execute(request, {})).toMatchObject({ ok: true, result: { status: 'success',
    sourceCatalogs: [{ purpose: 'upstream', catalogObserved: true, models: [] }] } });
});

it.each([
  ['providers.models.refresh', { scope: 'account', connectionId: 'gateway-a', forceRefresh: true }, {
    status: 'success', connectionId: 'gateway-a', connectionRevision: 1,
    manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent', models: [],
    sourceCatalogs: [{ purpose: 'upstream', catalogObserved: true, models: [] }],
  }],
  ['providers.probe', { scope: 'account', connectionId: 'gateway-a' }, {
    status: 'success', models: [], requestFingerprint: `probe-request:v1:${'a'.repeat(43)}`,
  }],
  ['providers.binding.status', { scope: 'account', connectionId: 'gateway-a',
    agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gateway-model' }, {
    status: 'account_compatibility', compatibility: { status: 'experimental', selectedProtocol: 'openai-chat',
      reasons: ['compatibility_evidence_missing'], confirmationScope: { kind: 'connection' } },
  }],
] as const)('dispatches %s for the saved Account connection without Machine transport', async (actionId, input, reply) => {
  const execute = createProviderActionExecuteV1({
    assertCurrent() {},
    rpc: async () => { throw new Error('Account-scoped action must not call Machine transport'); },
    setDefault: async () => ({ status: 'unchanged' }),
    account: async request => {
      expect(request).toEqual({ actionId, input });
      return { ok: true, result: reply };
    },
  });
  const action = createActionExecutor({ providerActionExecute: execute });
  expect(await action.execute(actionId, input, { surface: 'ui', authority: 'present_user' }))
    .toMatchObject({ ok: true, result: reply });
});

describe('Session-addressed Provider binding status', () => {
  const launchBinding = {
    v: 1, connectionId: 'pc_work', contributionKey: null, connectionRevision: 3,
    protocol: 'openai-responses', materialization: 'engineConfig',
    compatibilityFingerprint: 'compatible', bindingSecurityFingerprint: 'previous-binding',
    displaySnapshot: { providerName: 'Provider', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom' },
  } as const;
  const metadata = { machineId: 'machine-a', providerBindingV1: launchBinding,
    modelSelectionIntentV1: { v: 1, updatedAt: 7, selection: { agentTargetKey, providerConnectionId: 'pc_work', modelId: 'model-a' } } };
  const { modelSelectionIntentV1: legacyIntent, ...sessionMetadata } = metadata;
  const metadataV2 = { ...sessionMetadata, modelSelectionIntentV2: { v: 2, updatedAt: legacyIntent.updatedAt,
    ref: { source: 'account_provider_connection', ...legacyIntent.selection } } };

  it.each([
    ['V1', 'changed', metadata],
    ['V2', 'changed', metadataV2],
    ['V2', 'current', metadataV2],
  ] as const)('pairs %s Session intent with the persisted launch binding when %s', async (_version, status, ownerMetadata) => {
    const requests: unknown[] = [];
    const execute = createProviderActionExecuteV1({ assertCurrent() {},
      readSessionMetadata: async () => ownerMetadata,
      rpc: async input => { requests.push(input.request.input); return status === 'changed'
        ? { status, nextBindingSecurityFingerprint: 'next-binding' } : { status }; },
      setDefault: async () => ({ status: 'unchanged' }),
    });
    const outcome = await execute(parseProviderActionRequestV1('providers.binding.status', {
      machineId: 'machine-a', sessionId: 'session-a',
    }), { surface: 'agent' });
    expect(requests).toEqual([{ machineId: 'machine-a', agentTargetKey,
      launchBinding, selection: { v: 1, updatedAt: 7, ref: metadata.modelSelectionIntentV1.selection } }]);
    expect(outcome).toEqual({ ok: true, result: status === 'changed'
      ? { status, nextBindingSecurityFingerprint: 'next-binding' } : { status } });
  });

  it('refuses to pair a native V2 selection using an older Provider intent', async () => {
    const execute = createProviderActionExecuteV1({ assertCurrent() {}, readSessionMetadata: async () => ({ ...metadata,
      modelSelectionIntentV2: { v: 2, updatedAt: 8, ref: { source: 'native', agentTargetKey, modelId: 'model-a' } },
    }), rpc: async () => { throw new Error('Native intent must never reach Provider RPC'); },
    setDefault: async () => ({ status: 'unchanged' }) });
    expect(await execute(parseProviderActionRequestV1('providers.binding.status', {
      machineId: 'machine-a', sessionId: 'session-a',
    }), {})).toMatchObject({ ok: false, errorCode: 'provider_binding_changed' });
  });

  it('refuses a different Session Machine before pairing instead of inventing another target', async () => {
    let paired = false;
    const execute = createProviderActionExecuteV1({ assertCurrent() {}, readSessionMetadata: async () => metadata,
      rpc: async () => { paired = true; return { status: 'current' }; },
      setDefault: async () => ({ status: 'unchanged' }),
    });
    expect(await execute(parseProviderActionRequestV1('providers.binding.status', {
      machineId: 'another-machine', sessionId: 'session-a',
    }), {})).toMatchObject({ ok: false, errorCode: 'session_target_unavailable' });
    expect(paired).toBe(false);
  });
});

describe('shared Provider Action recipient catalog admission', () => {
  it.each(['different-action', 'malformed', 'retired'] as const)('refuses a %s forwarded approval', async scenario => {
    const input = { machineId: 'hub', agentTargetKey, forceRefresh: true as const };
    const context = { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'test-home', machineId: 'hub', actionRequestId: 'refresh-request' } as const;
    const receiver = createActionExecutor({ approvalsCreate: async ({ request }) => {
      ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'refresh-approval' };
    } });
    const produced = await receiver.execute('providers.models.refresh', input, context);
    if (!produced.ok || typeof produced.result !== 'object' || !produced.result) throw new Error(`Expected pending producer: ${JSON.stringify(produced)}`);
    expect(produced.result).toMatchObject({ kind: 'approval_request_created', artifactId: 'refresh-approval', actionId: 'providers.models.refresh' });
    let current = true;
    const forward = createProviderActionExecuteV1({ assertCurrent() {
      if (!current) throw Object.assign(new Error('Account retired'), { code: 'scope-retired' });
    }, rpc: async () => {
      if (scenario === 'retired') current = false;
      return { ...produced.result, ...(scenario === 'different-action' ? { actionId: 'providers.probe' } : {}),
        ...(scenario === 'malformed' ? { artifactId: '' } : {}) };
    }, setDefault: async () => ({ status: 'unchanged' }),
    });
    const result = forward(parseProviderActionRequestV1('providers.models.refresh', input), context);
    if (scenario === 'retired') await expect(result).rejects.toMatchObject({ code: 'scope-retired' });
    else expect(await result).toMatchObject({ ok: false, errorCode: 'provider_rpc_response_invalid' });
  });

  it('routes usage refresh separately from model discovery and admits typed source refusals', async () => {
    const error = createProviderErrorV1('provider_endpoint_rate_limited', { connectionId: 'pc_1', machineId: 'machine-a' });
    const reply = { status: 'success', sources: [{ sourceId: 'credits', status: 'not_configured' },
      { sourceId: 'spend', status: 'error', error }] };
    const execute = createProviderActionExecuteV1({ assertCurrent() {},
      rpc: async ({ method }) => method === RPC_METHODS.DAEMON_PROVIDERS_USAGE_REFRESH ? reply
        : { status: 'success', models: [] },
      setDefault: async () => ({ status: 'unchanged' }),
    });
    expect(await execute(parseProviderActionRequestV1('providers.usage.refresh', {
      connectionId: 'pc_1', machineId: 'machine-a',
    }), {})).toEqual({ ok: true, result: reply });
  });
  it('refreshes Account-scoped usage through the Account host even when no Machine exists', async () => {
    const reply = { status: 'success', sources: [{ sourceId: 'credits', status: 'not_configured' }] };
    const execute = createProviderActionExecuteV1({
      assertCurrent() {},
      rpc: async () => { throw new Error('Account-scoped refresh must not call Machine transport'); },
      setDefault: async () => ({ status: 'unchanged' }),
      account: async request => {
        expect(request).toEqual({ actionId: 'providers.usage.refresh', input: { scope: 'account', connectionId: 'pc_work' } });
        return { ok: true, result: reply };
      },
    });
    const action = createActionExecutor({ providerActionExecute: execute });
    expect(await action.execute('providers.usage.refresh', {
      scope: 'account', connectionId: 'pc_work',
    }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true, result: reply });
  });
  it.each(['the asking device', 'a Machine answering for someone', 'nobody after a different request'])('hands the grant another person’s Machine resolved to %s', async place => {
    const machineGrant = { v: 1, connectionId: 'pc_1', machineId: 'machine-a', connectionSecurityFingerprint: 'connection',
      endpointSetFingerprint: 'endpoints', confirmedAt: 1 };
    const saved: unknown[] = [];
    const connection = { connectionId: 'pc_1', contributionKey: null, displayName: 'Mine', providerName: 'Mine', icon: null, role: 'named',
      displayNameMode: 'custom', sourceStatus: 'available', probeCapability: 'none', manualModelPolicy: 'allowed', compatibility: [],
      grants: { accountEnabled: false, enabledMachineIds: ['machine-a'] }, credential: null, endpoints: [],
      scope: 'machine', authorized: true, authorizationError: null, revision: 1,
      runtime: { health: 'not_checked', modelCount: null, checkedAt: null } };
    const execute = createProviderActionExecuteV1({ assertCurrent() {},
      rpc: async ({ request }) => ({ status: 'success', action: 'action' in request.input ? request.input.action : null, connection, machineGrant }),
      setDefault: async () => ({ status: 'unchanged' }),
      account: async (_request, _context, grant) => { saved.push(grant); return { ok: true, result: {} }; } });
    const saves = place === 'the asking device';
    const target = { scope: 'machine', machineId: 'machine-a', connectionId: 'pc_1' };
    const request = place === 'nobody after a different request'
      ? parseProviderActionRequestV1('providers.connections.secrets.bind', { ...target, action: 'bindSecret', credentialSlotId: 'key', savedSecretId: null })
      : parseProviderActionRequestV1('providers.connections.enabled.set', { ...target, action: 'setEnabled', enabled: true });
    const result = await execute(request, place === 'a Machine answering for someone' ? { externalActionExecutionAuthorization: {} as never } : {});
    expect(saved).toEqual(saves ? [machineGrant] : []);
    expect(result).toMatchObject({ ok: true, result: { status: 'success', connection: { connectionId: 'pc_1' } } });
    expect(JSON.stringify(result).includes('endpointSetFingerprint')).toBe(!saves);
  });
  it('admits each Team presentation batch once', async () => {
    // Observe both real entry points; neither validator implementation is replaced.
    const admissions = vi.spyOn(DaemonProviderModelProjectionResponseV1Schema, 'safeParse');
    const repeatedParses = vi.spyOn(DaemonProviderModelProjectionResponseV1Schema, 'parse');
    const execute = createProviderActionExecuteV1({
      assertCurrent: () => {},
      rpc: async () => ({ status: 'success', agentTargetKey, groups: [] }),
      setDefault: async () => ({ status: 'unchanged' }),
    });
    expect(await execute(parseProviderActionRequestV1('providers.models.projection', {
      machineId: 'machine-a', agentTargetKey, teamCredentialResources: [],
    }), {})).toMatchObject({ ok: true, result: { status: 'success', groups: [] } });
    expect(admissions).toHaveBeenCalledTimes(1);
    expect(repeatedParses).toHaveBeenCalledTimes(0);
  });

  it.each(['providers.models.projection', 'providers.models.refresh'] as const)(
    'preserves resource-owned Team projection without recipient catalog authority through %s', async actionId => {
      const execute = createProviderActionExecuteV1({
        assertCurrent: () => {},
        rpc: async () => ({ status: 'success', agentTargetKey, groups: [] }),
        setDefault: async () => ({ status: 'unchanged' }),
      });
      expect(await execute(parseProviderActionRequestV1(actionId, {
        machineId: 'machine-a', agentTargetKey, teamCredentialResources: [],
        ...(actionId === 'providers.models.refresh' ? { forceRefresh: true } : {}),
      }), {})).toMatchObject({ ok: true, result: { status: 'success', groups: [] } });
    },
  );

  it.each(['cancelled', 'retired'] as const)('does not disclose a projection %s during the Machine read', async scenario => {
    const controller = new AbortController();
    let current = true;
    const execute = createProviderActionExecuteV1({
      assertCurrent: context => {
        context.signal?.throwIfAborted();
        if (!current) throw Object.assign(new Error('Account retired'), { code: 'scope-retired' });
      },
      rpc: async () => {
        if (scenario === 'cancelled') controller.abort();
        else current = false;
        return { status: 'success', agentTargetKey, groups: [] };
      },
      setDefault: async () => ({ status: 'unchanged' }),
    });
    await expect(execute(parseProviderActionRequestV1('providers.models.projection', {
      machineId: 'machine-a', agentTargetKey, teamCredentialResources: [],
    }), { signal: controller.signal })).rejects.toMatchObject(scenario === 'cancelled'
      ? { name: 'AbortError' } : { code: 'scope-retired' });
  });
});

it.each([
  // Nothing can have changed when a question goes unanswered, so there is no change to review.
  ['providers.connections.describe', { machineId: 'machine-a', connectionId: 'pc_1' }, 'agent_timeout'],
  ['providers.connections.enabled.set', { scope: 'machine', machineId: 'machine-a', connectionId: 'pc_1', action: 'setEnabled', enabled: true },
    'provider_rpc_mutation_outcome_unknown'],
] as const)('says what a computer that goes to sleep during %s leaves open', async (actionId, input, code) => {
  const execute = createProviderActionExecuteV1({ assertCurrent() {},
    rpc: async () => ({ error: 'RPC target disconnected after request submission', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN }),
    setDefault: async () => ({ status: 'unchanged' }),
  });
  expect(await execute(parseProviderActionRequestV1(actionId, input), {})).toMatchObject({ ok: false, errorCode: code,
    details: { code, machineId: 'machine-a', connectionId: 'pc_1' } });
});

it('settles a daemon handler failure through the Provider failure owner instead of an invalid response', async () => {
  // The daemon RPC manager answers an unknown handler throw with its redacted message and typed
  // failure cause, without a transport code (seen live: describe threw a ReferenceError).
  const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: null, httpStatus: null };
  const execute = createProviderActionExecuteV1({ assertCurrent() {},
    rpc: async () => ({ error: 'registry is not defined', failureCause }),
    setDefault: async () => ({ status: 'unchanged' }),
  });
  const result = await execute(parseProviderActionRequestV1('providers.connections.describe', {
    machineId: 'machine-a', connectionId: 'pc_1',
  }), {});
  expect(result).toMatchObject({ ok: false, errorCode: 'agent_error', details: { failureCause, machineId: 'machine-a' } });
});

it.each([
  ['describe', 'providers.connections.describe', { machineId: 'machine-a' }, {}, true],
  ['enable in the App', 'providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true, machineId: 'machine-a', connectionId: 'pc_1' }, { enablesWithoutMachine: true }, true],
  ['enable in a terminal', 'providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true, machineId: 'machine-a', connectionId: 'pc_1' }, {}, false],
  ['test', 'providers.probe', { machineId: 'machine-a', connectionId: 'pc_1' }, { enablesWithoutMachine: true }, false],
] as const)('answers %s from the Account only where a Machine without the sign-in need not be asked', async (_name, actionId, input, host, answered) => {
  const refusal = refuseActionOnSessionWithoutRequesterSignInV1();
  const account = vi.fn(async () => ({ ok: true as const, result: 'from the Account' }));
  const execute = createProviderActionExecuteV1({ assertCurrent() {}, account, ...host,
    rpc: async () => { throw createActionExecuteFailureError(refusal); }, setDefault: async () => ({ status: 'unchanged' }) });
  expect(await execute(parseProviderActionRequestV1(actionId, input), {})).toMatchObject(answered ? { ok: true } : refusal);
});
