import { expect, it } from 'vitest';
import { ExternalActionWorkflowOriginV1Schema } from './externalActionApi.js';

it('keeps the signed Session leaf caller and accepted requester facts closed', () => {
  const origin = { runId: 'run', requestId: 'child', sessionLeaf: {
    invocationId: 'invocation', caller: { kind: 'session', sessionId: 'leaf', starterDepth: 1, turnDepth: 2 },
    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' }, workspaceWrites: 'deny',
    actionRequestAttributionV1: { requestRef: 'request', requester: { serverId: 'home', accountId: 'requester' },
      persona: { serverId: 'home', sessionId: 'original' }, origin: null },
  } };
  expect(ExternalActionWorkflowOriginV1Schema.parse(origin)).toEqual(origin);
  for (const sessionLeaf of [{ ...origin.sessionLeaf, caller: { kind: 'host' } },
    { ...origin.sessionLeaf, invocationId: '' }, { ...origin.sessionLeaf, authority: 'present_user' }]) {
    expect(ExternalActionWorkflowOriginV1Schema.safeParse({ ...origin, sessionLeaf }).success).toBe(false);
  }
});

it('carries only the invocation identity in a fresh Session start leaf', () => {
  const origin = { runId: 'run', requestId: 'creation-key', sessionStartLeaf: { invocationId: 'invocation' } };
  expect(ExternalActionWorkflowOriginV1Schema.parse(origin)).toEqual(origin);
  expect(ExternalActionWorkflowOriginV1Schema.safeParse({ ...origin, sessionStartLeaf: { invocationId: '' } }).success).toBe(false);
  expect(ExternalActionWorkflowOriginV1Schema.safeParse({ ...origin,
    sessionStartLeaf: { invocationId: 'invocation', directory: '/repo' } }).success).toBe(false);
});
