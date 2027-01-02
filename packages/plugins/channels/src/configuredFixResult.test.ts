import { SessionMessageSendResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/sessions';
import { expect, it } from 'vitest';

import { persistConfiguredFixResult, restoreConfiguredFixResult, SessionPullRequestConfiguredFixCustodySchema } from './configuredFixResult.js';

const cause = { phase: 'dispatch', errorClass: 'UnknownThrownValue', errorCode: null, httpStatus: 401,
  nativeErrorCode: 'provider_endpoint_unauthorized' };
const refused = { ...cause, connectedAccountTarget: { kind: 'account',
  account: { service: { pluginId: 'happier.claude', localId: 'claude-subscription' }, accountId: 'private-account' } } };
const held = (failureCause: object) => ({ status: 'held', code: 'session_input_target_unavailable', localId: 'fix-1', failureCause });
const fanout = (failureCause: object) => ({ kind: 'fanout', results: [
  { target: { serverId: 'home', sessionId: 'one' }, result: { ok: true, result: held(failureCause) } },
  { target: { serverId: 'home', sessionId: 'two' }, result: { ok: false, errorCode: 'target_unavailable', error: 'Unavailable', failureCause } },
] });

it.each([['one Session', held], ['several Sessions', fanout]] as const)(
  'keeps the refused account of the person who asked out of the stored Fix result for %s', (_name, result) => {
    const stored = persistConfiguredFixResult(SessionMessageSendResultV1ProtocolSchema.parse(result(refused)));
    expect(JSON.stringify(stored)).not.toContain('private-account');
    const wire = restoreConfiguredFixResult(stored);
    expect(wire).toEqual(SessionMessageSendResultV1ProtocolSchema.parse(result(cause)));
  });

it('does not publish the refused account as part of the stored shape', () => {
  expect(JSON.stringify(SessionPullRequestConfiguredFixCustodySchema.jsonSchema)).not.toContain('connectedAccountTarget');
});
