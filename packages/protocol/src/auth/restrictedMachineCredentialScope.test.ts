import { describe, expect, it } from 'vitest';

import { ACTION_INVOKE_ACTION_ID_V1 } from '../actions/invokeActionIdV1.js';
import { RESTRICTED_MACHINE_MESSAGE, RESTRICTED_MACHINE_REASON } from '../sessions/creation/requesterCustodyAccessV1.js';

import { isActionRefusedWithoutRequesterSignInV1, readRestrictedRequesterAccountRefusalV1, refuseAgentActionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1 } from './restrictedMachineCredentialScope.js';

describe('a person\'s sign-in on a Machine that runs their work without it', () => {
  it('refuses with the reason the app and CLI explain', () => {
    const refusal = readRestrictedRequesterAccountRefusalV1({ restrictedTarget: true, actionId: 'action.operations.get',
      accountId: 'member', custodianAccountId: 'owner' }, 'account_credentials');
    expect(refusal).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false });
    expect(refusal && isActionRefusedWithoutRequesterSignInV1(refusal)).toBe(true);
  });

  it.each([['Agent', refuseAgentActionWithoutRequesterSignInV1().error], ['CLI', SESSION_WITHOUT_REQUESTER_SIGN_IN_MESSAGE_V1]])(
    'tells the %s which setting limits the person there and who can change it', (_caller, message) => {
      expect(message).toMatch(/Account access.*Restricted.*owner.*Full/);
    });

  it('explains a contributed Machine Action refusal without changing Session refusals', () => {
    const machine = { actionId: ACTION_INVOKE_ACTION_ID_V1, contributedActionId: 'example.plugin/actions/inspect',
      restrictedTarget: true, machineId: 'shared', target: { kind: 'machine', machineId: 'shared' } } as const;
    const sessionActionOrigin = { v: 1, caller: { kind: 'session', sessionId: 'source', starterDepth: 1, turnDepth: 2 },
      sourceTurnId: 'turn', callerPermissionMode: 'safe-yolo', workspaceWrites: 'deny', requestId: 'original-request' } as const;
    const sessionActionSource = { machineId: 'source-machine', installationId: 'source-installation' };
    const refusal = readRestrictedRequesterAccountRefusalV1(machine, 'account_credentials');
    const sessionRefusal = readRestrictedRequesterAccountRefusalV1({ ...machine,
      target: { kind: 'session', sessionId: 'source' } }, 'account_credentials');
    expect(sessionRefusal && isActionRefusedWithoutRequesterSignInV1(sessionRefusal)).toBe(true);
    expect(refusal).toEqual({ ...sessionRefusal, error: RESTRICTED_MACHINE_MESSAGE, failureCause: {
      ...sessionRefusal?.failureCause, nativeErrorReason: RESTRICTED_MACHINE_REASON,
    } });
    expect(readRestrictedRequesterAccountRefusalV1({ ...machine, sessionActionOrigin, sessionActionSource }, 'account_credentials'))
      .toEqual(sessionRefusal);
    expect(readRestrictedRequesterAccountRefusalV1({ ...machine, restrictedTarget: undefined }, 'account_credentials')).toBeNull();
  });

  it('keeps the existing refusal when a scoped codec would bring Account credentials to a Full Machine', () => {
    const binding = { actionId: ACTION_INVOKE_ACTION_ID_V1, contributedActionId: 'example.plugin/actions/collect',
      telemetryCollectorCodec: true, machineId: 'shared', target: { kind: 'machine', machineId: 'shared' } } as const;
    const refusal = readRestrictedRequesterAccountRefusalV1(binding, 'account_credentials');
    expect(refusal && isActionRefusedWithoutRequesterSignInV1(refusal)).toBe(true);
    expect(refusal?.error).toBe('requester_account_material_unavailable');
    expect(readRestrictedRequesterAccountRefusalV1(binding, 'forwarded_context')).toBeNull();
  });

  const read = { restrictedTarget: true, requesterOperationRead: true, actionId: 'action.operations.get',
    accountId: 'member', custodianAccountId: 'owner' } as const;

  it('lets a person read their own operations with the one-use read codec, which carries no sign-in', () => {
    expect(readRestrictedRequesterAccountRefusalV1(read, 'forwarded_context')).toBeNull();
  });

  it('still refuses the same read when it would carry the person\'s sign-in', () => {
    const refusal = readRestrictedRequesterAccountRefusalV1(read, 'account_credentials');
    expect(refusal && isActionRefusedWithoutRequesterSignInV1(refusal)).toBe(true);
  });

  it('lets a person see which reviewers a Restricted computer offers before a Review without a Session, never with their sign-in', () => {
    const list = { restrictedTarget: true, authentication: { kind: 'account' }, accountEncryptionMode: 'plain',
      accountId: 'member', custodianAccountId: 'owner', actionId: 'review.engines.list',
      machineId: 'shared', target: { kind: 'machine', machineId: 'shared' } } as const;
    expect(readRestrictedRequesterAccountRefusalV1(list, 'forwarded_context')).toBeNull();
    expect(readRestrictedRequesterAccountRefusalV1({ ...list, accountEncryptionMode: 'e2ee' }, 'forwarded_context')).toBeNull();
    expect(readRestrictedRequesterAccountRefusalV1(list, 'account_credentials')).not.toBeNull();
    for (const refused of [{ ...list, target: { kind: 'machine', machineId: 'another' } } as const,
      { ...list, actionId: 'agents.models.list' }]) {
      expect(readRestrictedRequesterAccountRefusalV1(refused, 'forwarded_context')).not.toBeNull();
    }
  });

  const managed = (actionId: string, authority?: 'creator_recovery') => ({ restrictedTarget: true, authentication: { kind: 'account' },
    accountId: 'member', custodianAccountId: 'owner', actionId,
    managedAdmission: { actionId, ...(authority ? { authority } : {}) } }) as const;

  it.each([['action.operations.list'], ['action.operations.get'], ['machines.managed.inspect'], ['machines.managed.bootstrap.retry'],
    ['machines.managed.cancel', 'creator_recovery'], ['machines.managed.delete', 'creator_recovery']] as const)(
    'lets the creator of a managed computer send %s for it with the codec, never with their sign-in', (actionId, authority) => {
    const binding = managed(actionId, authority);
    expect(readRestrictedRequesterAccountRefusalV1(binding, 'forwarded_context')).toBeNull();
    expect(readRestrictedRequesterAccountRefusalV1(binding, 'account_credentials')).not.toBeNull();
    // Home named no managed computer of theirs.
    expect(readRestrictedRequesterAccountRefusalV1({ ...binding, managedAdmission: undefined }, 'forwarded_context')).not.toBeNull();
  });

  it.each(['machines.managed.exec', 'machines.managed.power.set', 'machines.managed.resize', 'machines.managed.credentials.install',
    'machines.managed.setup.skip', 'machines.managed.cancel', 'machines.managed.delete'])(
    'still refuses %s on another person\'s controller without Home\'s creator recovery', actionId => {
    expect(readRestrictedRequesterAccountRefusalV1(managed(actionId), 'forwarded_context')).not.toBeNull();
  });

  it('lets a Start the Home admitted travel with the codec, never with their sign-in, and no other change', () => {
    const control = (actionId: string, input: object) => ({ ...managed(actionId), managedAdmission: { actionId, input } });
    const power = (intent: string, when = 'now') => control('machines.managed.power.set', { homeId: 'home', managedId: 'one', when, intent });
    for (const intent of ['start', 'resume']) {
      expect(readRestrictedRequesterAccountRefusalV1(power(intent), 'forwarded_context')).toBeNull();
      expect(readRestrictedRequesterAccountRefusalV1(power(intent), 'account_credentials')).not.toBeNull();
      // Without the Home's admission, or with one for another Action, it stays here.
      expect(readRestrictedRequesterAccountRefusalV1({ ...power(intent), managedAdmission: undefined }, 'forwarded_context')).not.toBeNull();
      expect(readRestrictedRequesterAccountRefusalV1({ ...power(intent), actionId: 'machines.managed.resize' }, 'forwarded_context')).not.toBeNull();
    }
    for (const refused of [power('stop'), power('suspend'), power('delete'), power('start', 'after-idle'), control('machines.managed.resize', {}),
      control('machines.managed.archive', {}), control('machines.managed.delete', { when: 'now', intent: 'delete' })]) {
      expect(readRestrictedRequesterAccountRefusalV1(refused, 'forwarded_context')).not.toBeNull();
    }
  });

  it('lets a Session start set its Team key in at the provider, and the end of a Session remove it, never with a sign-in', () => {
    const id = 'machines.managed.credentials.install';
    const delivery = (input: object) => ({ ...managed(id), managedAdmission: { actionId: id, input: { sessionId: 'one', ...input } } });
    const nativeCredentialSpawnChild = { requestId: 'start', requestEnvelopeDigest: 'A'.repeat(43) };
    for (const allowed of [{ ...delivery({}), nativeCredentialSpawnChild }, delivery({ operation: 'release' })]) {
      expect(readRestrictedRequesterAccountRefusalV1(allowed, 'forwarded_context')).toBeNull();
      expect(readRestrictedRequesterAccountRefusalV1(allowed, 'account_credentials')).not.toBeNull();
      expect(readRestrictedRequesterAccountRefusalV1({ ...allowed, managedAdmission: undefined }, 'forwarded_context')).not.toBeNull();
    }
    for (const refused of [delivery({}), delivery({ operation: 'install' }), delivery({ executionRunId: 'run' })]) {
      expect(readRestrictedRequesterAccountRefusalV1(refused, 'forwarded_context')).not.toBeNull();
    }
  });

  it('still refuses a new computer on another person\'s Machine without the Preset\'s delegation', () => {
    expect(readRestrictedRequesterAccountRefusalV1(managed('machines.managed.acquire'), 'forwarded_context')).not.toBeNull();
  });

  it('lets a scoped start travel with its own codec', () => {
    expect(readRestrictedRequesterAccountRefusalV1({ restrictedSessionSpawnCodec: true, actionId: 'session.spawn_new' },
      'forwarded_context')).toBeNull();
  });
});
