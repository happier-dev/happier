import { describe, expect, it } from 'vitest';
import type { AgentSessionSendResult } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol';

import { buildTrustedHostSessionInputAdmissionV1, SESSION_INPUT_AUTHORITY_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import type { ExecutionRunHostRuntime, ExecutionRunNativeInputContext } from './executionRunHostRuntime';
import type { ExecutionRunState } from './executionRunTypes';
import { composeExecutionRunWorkerUpdate, deriveExecutionRunWorkerUpdateLocalId } from './executionRunWorkerUpdate';
import { createRetainedExecutionRunInputDelivery } from './pending/retainedExecutionRunInputDelivery';
import { dispatchExecutionRunInput } from './takeExecutionRunInput';

const admitted = (admittedPermissionCeiling: SessionInputCausalPermissionAuthorityV1['admittedPermissionCeiling']) =>
  ({ kind: 'admittedSessionInputV1', admittedPermissionCeiling } as const);
const guest = { requestRef: 'guest-input', requester: { serverId: 'home', accountId: 'guest' },
  persona: { serverId: 'home', sessionId: 'lead' }, origin: null };

it.each([
  ['a finished child Run’s report', deriveExecutionRunWorkerUpdateLocalId('end'), 'child-chat'],
  ['the Run’s own first instructions', 'first', 'own-chat'],
  ['the host’s next input', 'next', 'own-chat'],
  ['anybody else’s message that names the same producer', 'someone-else', undefined],
])('takes %s with the outside source its work came from', async (_input, localId, sourceRef) => {
  const base = { callId: 'call', sidechainId: 'side', sessionId: 'lead', depth: 0, intent: 'delegate',
    backendTarget: { kind: 'builtInAgent', agentId: 'acme' }, backendId: 'acme', instructions: 'Work', permissionMode: 'read_only',
    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', status: 'running', startedAtMs: 1 } as const;
  const outside = (sourceRef: string, admittedPermissionCeiling: 'read-only' | 'default') => ({ ...admitted(admittedPermissionCeiling), sourceAuthority: { kind: 'mediatedExternal',
    mediatorPluginId: 'acme.voice', sourceRef, sourceRevisionOrEpoch: '1', admittedPermissionCeiling, remoteApprovalMaxScope: 'request' } } as const);
  const runs = new Map<string, ExecutionRunState>([
    ['parent', { ...base, runId: 'parent', launch: { workPermissionAuthority: outside('own-chat', 'default') } }],
    ['child', { ...base, runId: 'child', parentRunId: 'parent', status: 'succeeded', terminalOccurrenceId: 'end',
      launch: { workPermissionAuthority: outside('child-chat', 'default') } }],
  ]);
  const contexts: unknown[] = [];
  // The Agent's own process is the boundary.
  const backend = { deliverInput: async (_id: string, _input: unknown, context: unknown) => { contexts.push(context); return { status: 'admitted' }; } };
  const { delivery } = createRetainedExecutionRunInputDelivery({ runId: 'parent', runs, authorizeProviderEffect: async () => ({ ok: true }),
    controller: { kind: 'backend', backend, runtimeId: 'native', cancelled: false, turnInFlight: false,
      initialHostInput: 'first', pendingHostInput: 'next' } as unknown as ExecutionRunBackendController });
  const { request } = buildTrustedHostSessionInputAdmissionV1(null, undefined, 'read-only');
  expect(await delivery.deliver({ role: 'user', content: { type: 'text', text: 'Go on' }, localId,
    authorAccountId: null, inputAdmissionReceipt: null, pendingProviderAction: 'send',
    meta: { [SESSION_INPUT_AUTHORITY_META_KEY]: { ...request, permission: { ...request.permission, admittedPermissionCeiling: 'read-only' } } } }, new AbortController().signal))
    .toEqual({ status: 'admitted' });
  const expected = sourceRef ? outside(sourceRef, 'read-only') : admitted('read-only');
  expect(contexts).toEqual([{ localId, causalPermissionAuthority: expected }]);
  expect(runs.get('parent')?.launch?.workPermissionAuthority).toEqual(expected);
});

describe('what a finished Run lets its Session do', () => {
  const finishedAfter = async (context?: ExecutionRunNativeInputContext, outcome: AgentSessionSendResult['status'] = 'admitted') => {
    const runs = new Map<string, ExecutionRunState>([['run', {
      runId: 'run', callId: 'call', sidechainId: 'side', sessionId: 'lead', depth: 0, intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'acme' }, backendId: 'acme', instructions: 'Review', permissionMode: 'read_only',
      retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', notifyParentOnCompletion: true,
      status: 'running', startedAtMs: 1, launch: { workPermissionAuthority: admitted('yolo') },
    }]]);
    const checkpointed: Array<ExecutionRunState['launch']> = [];
    // The Agent's own process and the retained record are the boundaries.
    const backend = { deliverInput: async () => {
      if (outcome === 'rejected') expect(checkpointed).toMatchObject([{ workPermissionAuthority: context?.causalPermissionAuthority }]);
      return { status: outcome };
    } } as unknown as ExecutionRunHostRuntime;
    const result = await dispatchExecutionRunInput({
      runs, runId: 'run', backend, runtimeId: 'native', operation: 'deliverInput', input: { text: 'Go on' }, context,
      ...(outcome === 'rejected' ? { checkpointInputWork: async () => { checkpointed.push(runs.get('run')?.launch); } } : {}),
    });
    expect(result.status).toBe(outcome);
    if (outcome === 'rejected') expect(checkpointed).toMatchObject([
      { workPermissionAuthority: context?.causalPermissionAuthority }, { workPermissionAuthority: admitted('yolo') },
    ]);
    return composeExecutionRunWorkerUpdate({ ...runs.get('run')!, status: 'succeeded', finishedAtMs: 2 }, 'end')?.causalPermissionAuthority;
  };

  it.each([
    ['the turn that sent the latest input', { causalPermissionAuthority: admitted('default') }, 'admitted', admitted('default')],
    ['the Run itself when a named person wrote to it outside a turn', { actionRequestAttributionV1: guest }, 'admitted', admitted('read-only')],
    ['the Run itself when an API token wrote to it', undefined, 'admitted', admitted('read-only')],
    ['the turn that started it when the Agent refused the input', { causalPermissionAuthority: admitted('default') }, 'rejected', admitted('yolo')],
  ] as const)('is at most what %s may do', async (_who, context, outcome, expected) => {
    expect(await finishedAfter(context, outcome)).toEqual(expected);
  });
});

it('keeps a sender’s limits with the request they came with, until another request is taken', async () => {
  const runs = new Map<string, ExecutionRunState>([['run', { runId: 'run', callId: 'call', sidechainId: 'side', sessionId: 'lead', depth: 0,
    intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'acme' }, backendId: 'acme', instructions: 'Work', permissionMode: 'read_only',
    retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1 }]]);
  const limitedAfter = async (context: ExecutionRunNativeInputContext | undefined, status: AgentSessionSendResult['status'] = 'admitted', checkpoint = false) => {
    // The Agent's own process is the boundary.
    await dispatchExecutionRunInput({ runs, runId: 'run', backend: { deliverInput: async () => ({ status }) } as unknown as ExecutionRunHostRuntime,
      runtimeId: 'native', operation: 'deliverInput', input: { text: 'Go on' }, context,
      ...(checkpoint ? { checkpointInputWork: async () => {} } : {}) });
    return runs.get('run')?.launch?.workLimitedBySender;
  };
  const token = { ...guest, requestRef: 'token-input' };
  const limits = { permissionModes: ['read-only'] } as const;
  expect(await limitedAfter({ actionRequestAttributionV1: guest })).toBeUndefined();
  expect(await limitedAfter({ actionRequestAttributionV1: token, senderLimits: { permissionModes: null } })).toBeUndefined();
  expect(await limitedAfter({ actionRequestAttributionV1: token, senderLimits: { permissionModes: [...limits.permissionModes] } }, 'rejected', true)).toBeUndefined();
  expect(await limitedAfter({ senderLimits: { permissionModes: [...limits.permissionModes] } })).toBe(true);
  expect(await limitedAfter(undefined)).toBe(true);
  expect(await limitedAfter({ actionRequestAttributionV1: token, senderLimits: { permissionModes: [...limits.permissionModes] } })).toBe(true);
  expect(await limitedAfter({ actionRequestAttributionV1: token })).toBe(true);
  expect(await limitedAfter({ actionRequestAttributionV1: guest }, 'rejected', true)).toBe(true);
  expect(await limitedAfter({ actionRequestAttributionV1: guest })).toBeUndefined();
});
