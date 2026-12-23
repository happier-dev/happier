import { describe, expect, it } from 'vitest';

import { getActionSpec } from '../actionSpecs.js';
import type { ActionExecutorContext } from '../actionExecutor.js';
import type { ExternalActionExecutionAuthorizationV1 } from '../externalActionApi.js';
import { callerInputSchema } from './callerInput.js';

const start = {
  creationKey: 'member-start',
  executionTarget: { serverId: 'home', machineId: 'machine' },
  directory: { kind: 'path', path: '/repo' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
  memoryEnabled: false,
  observeSessionCommit: true,
};

/** The Home's signature for one Action, as ingress hands it to the executor after verifying it. */
function admitted(actionId: 'session.spawn_new' | 'session.stop'): ExternalActionExecutionAuthorizationV1 {
  return { v: 1, token: 'home-admitted-start', binding: {
    serverIdentityId: 'home', accountId: 'member', custodianAccountId: 'owner',
    authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'machine', installationId: 'installation',
    actionId, requestId: 'member-start', requestEnvelopeDigest: 'd'.repeat(43),
    target: { kind: 'machine', machineId: 'machine' },
  } };
}

describe('Session start input on the Machine CLI surface', () => {
  const spec = getActionSpec('session.spawn_new');

  it('admits the commit observer on a start the Home signed', () => {
    const ctx: ActionExecutorContext = { surface: 'cli', externalActionExecutionAuthorization: admitted('session.spawn_new') };
    const parsed = callerInputSchema(spec, ctx).safeParse(start);
    expect(parsed.success && parsed.data).toMatchObject({ observeSessionCommit: true });
  });

  it.each([
    { caller: 'the person typing it', ctx: { surface: 'cli' } satisfies ActionExecutorContext },
    { caller: 'a signature for another Action',
      ctx: { surface: 'cli', externalActionExecutionAuthorization: admitted('session.stop') } satisfies ActionExecutorContext },
  ])('refuses the commit observer from $caller', ({ ctx }) => {
    const parsed = callerInputSchema(spec, ctx).safeParse(start);
    expect(parsed.success ? [] : parsed.error.issues.map(issue => ({ code: issue.code, keys: 'keys' in issue ? issue.keys : undefined })))
      .toEqual([{ code: 'unrecognized_keys', keys: ['observeSessionCommit'] }]);
  });
});

describe('Session message input on the Voice surface', () => {
  const spec = getActionSpec('session.message.send');
  const message = { sessionId: 'session', message: 'Please run the tests.', messageMeta: { displayText: 'Please run the tests.' } };

  it("admits what the App attaches to the person's own spoken words", () => {
    expect(callerInputSchema(spec, { surface: 'voice' }).safeParse(message).success).toBe(true);
  });

  it.each(['mounted_client', 'named_only'] as const)('refuses the same field from the Voice model (%s)', voiceActionTransport => {
    const parsed = callerInputSchema(spec, { surface: 'voice', voiceActionTransport }).safeParse(message);
    expect(parsed.success).toBe(false);
  });
});
