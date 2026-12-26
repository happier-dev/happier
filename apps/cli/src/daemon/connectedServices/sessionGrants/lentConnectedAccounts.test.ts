import { expect, it } from 'vitest';

import { RunOwnAgentV1Schema } from '@happier-dev/protocol/sessions/creation/restrictedStartAgentV1';
import type { WorkflowRunSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { TrackedSession } from '@/daemon/types';

import { createRunLentConnectedAccountsReader, createSessionLentConnectedAccountsReader, keepSignInsForSessionRuns, type LentConnectedAccounts } from './lentConnectedAccounts';

const serviceId = 'happier.voice.openai/openai';
const chosen = (binding: object) => ({ v: 2, bindingsByServiceId: { [serviceId]: binding } }) as Parameters<ReturnType<typeof createSessionLentConnectedAccountsReader>>[0];
const profile = (profileId: string) => chosen({ source: 'connected', selection: 'profile', profileId });
const work: LentConnectedAccounts = new Map([[serviceId, { account: { service: { pluginId: 'happier.voice.openai', localId: 'openai' }, accountId: 'work' },
  content: { kind: 'connectedService', authenticationModeId: 'api-key', credentialRevision: 'csr_abcdefghijklmnopqrstuv',
    payload: { v: 1, values: { token: 'lent-key' } } } }]]);

/** Another person's running Session on this Machine. `lent` is missing after a restart of this daemon. */
function guestSession(input: Readonly<{ mode: 'plain' | 'e2ee'; lent?: LentConnectedAccounts; brought?: TrackedSession['lentRunAccounts'] }>) {
  return createSessionLentConnectedAccountsReader({ trackingKey: 'pid:1' as never, startedBy: 'daemon', pid: 1, happySessionId: 'guest-session',
    ...(input.lent ? { lentConnectedAccounts: input.lent } : {}), ...(input.brought ? { lentRunAccounts: input.brought } : {}),
    scopedSessionRequester: { homeServerIdentityId: 'home', attribution: { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' },
      start: { v: 1, token: 'signed-start', binding: { actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: input.mode, accountId: 'guest', custodianAccountId: 'owner', serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
        requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43), restrictedTarget: true, target: { kind: 'machine', machineId: 'machine' },
        ...(input.mode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}) } } } });
}

it('answers with exactly the lent account that was asked for', () => {
  expect(guestSession({ mode: 'e2ee', lent: work })(profile('work'))).toEqual({ ok: true, accounts: work });
  expect(guestSession({ mode: 'e2ee', lent: work })({ v: 2, bindingsByServiceId: {} })).toEqual({ ok: true, accounts: new Map() });
});

it.each([
  ['an account that was not lent', profile('private'), '"private"'],
  ['an account pool', chosen({ source: 'connected', selection: 'group', groupId: 'everyone' }), '"everyone"'],
  ['a Team credential', chosen({ source: 'team_resource', resourceId: 'team-key', deliveryMode: 'brokered' }), '"team-key"'],
])('refuses %s by its name', (_label, asked, name) => {
  expect(guestSession({ mode: 'e2ee', lent: work })(asked))
    .toMatchObject({ ok: false, code: 'connected_account_not_lent', message: expect.stringContaining(name) });
});

it('does not call a Team credential unlent, which the Session itself may be working on', () => {
  const answer = guestSession({ mode: 'e2ee', lent: work })(chosen({ source: 'team_resource', resourceId: 'team-key', deliveryMode: 'direct',
    disclosedMember: { service: { pluginId: 'happier.voice.openai', localId: 'openai' }, accountId: 'member' } }));
  expect(answer).toMatchObject({ ok: false, message: expect.stringContaining('"team-key"') });
  expect(answer).toMatchObject({ message: expect.not.stringContaining("wasn't lent") });
});

it.each(['plain', 'e2ee'] as const)('after a restart asks to continue the Session of a %s guest only when an account is needed', mode => {
  expect(guestSession({ mode })(profile('work'))).toMatchObject({ ok: false, code: 'lent_accounts_session_restart_required' });
  expect(guestSession({ mode })({ v: 2, bindingsByServiceId: {} })).toEqual({ ok: true, accounts: new Map() });
});

it.each([['their Session was started with another', work], ['their Session lost its own with a restart', undefined]] as const)(
  'lets a Run in their Session use the account its start brought when %s', (_label, lent) => {
    const [{ account, content }] = [...work.values()] as [NonNullable<ReturnType<typeof work.get>>];
    const brought = { account: { ...account, accountId: 'default' }, content };
    const read = guestSession({ mode: 'e2ee', ...(lent ? { lent } : {}), brought: [brought] });
    expect(read(profile('default'))).toEqual({ ok: true, accounts: new Map([[serviceId, brought]]) });
    expect(read(profile('private'))).toMatchObject({ ok: false, code: lent ? 'connected_account_not_lent' : 'lent_accounts_session_restart_required' });
    expect(read(profile('work'))).toMatchObject({ ok: lent !== undefined });
  });

it('keeps what a Run start brought for that person’s own Session only, the newest of each account', () => {
  const [{ account, content }] = [...work.values()] as [NonNullable<ReturnType<typeof work.get>>];
  const mine = RunOwnAgentV1Schema.parse({ definition: { id: 'mine', name: 'mine', title: 'Mine', launch: { kind: 'command', command: '/guest/mine' }, env: {}, createdAt: 1, updatedAt: 1 },
    secretEnvironment: { KEY: 'key' } });
  const tracked = { trackingKey: 'pid:1' as never, startedBy: 'daemon', pid: 1, requesterWorkAttributionV1: { accountId: 'guest' } as never } as TrackedSession;
  keepSignInsForSessionRuns(tracked, 'somebody-else', { accounts: [{ account, content }], ownAgents: [mine] });
  keepSignInsForSessionRuns(null, 'guest', { accounts: [{ account, content }] });
  expect(tracked).not.toHaveProperty('lentRunAccounts');
  expect(tracked).not.toHaveProperty('lentRunOwnAgents');
  const signIns: WorkflowRunSignInsV1 = {
    defaultsByAgentTargetKey: {},
    accounts: [{ account, content }, { account: { ...account, accountId: 'gone' }, content: { refusal: 'access_only_expired' } }],
    ownAgents: [mine],
    startEnvironments: [{ selection: { profileId: 'chosen' }, values: { RUN_KEY: 'one-request-value' } }],
  };
  keepSignInsForSessionRuns(tracked, 'guest', signIns);
  expect(tracked.lentRunAccounts).toEqual([{ account, content }]);
  expect(tracked.lentRunOwnAgents).toEqual([mine]);
  expect(JSON.stringify(tracked)).not.toContain('one-request-value');
  const renewed = { ...content, credentialRevision: `csr_${'b'.repeat(22)}` } as typeof content;
  const other = { ...account, accountId: 'other' };
  keepSignInsForSessionRuns(tracked, 'guest', { accounts: [{ account: other, content }], ownAgents: [mine, { ...mine, definition: { ...mine.definition, id: 'second' } }] });
  keepSignInsForSessionRuns(tracked, 'guest', { accounts: [{ account, content: renewed }], ownAgents: [{ ...mine, secretEnvironment: { KEY: 'new-key' } }] });
  expect(tracked.lentRunAccounts).toEqual([{ account, content: renewed }, { account: other, content }]);
  expect(tracked.lentRunOwnAgents?.map(({ definition, secretEnvironment }) => [definition.id, secretEnvironment])).toEqual([['mine', { KEY: 'new-key' }], ['second', { KEY: 'key' }]]);
});

it('gives an encrypted person’s background Run the account its start lent, and none after a restart', () => {
  const [{ account, content }] = [...work.values()] as [NonNullable<ReturnType<typeof work.get>>];
  const lent = createRunLentConnectedAccountsReader({ defaultsByAgentTargetKey: {}, accounts: [{ account, content },
    { account: { ...account, accountId: 'expired' }, content: { refusal: 'access_only_expired' } }] });
  expect(lent(profile('work'))).toEqual({ ok: true, accounts: work });
  // An account that couldn't be lent, or one this computer's owner may have, never stands in.
  for (const name of ['expired', 'private']) expect(lent(profile(name))).toMatchObject({ ok: false, code: 'connected_account_not_lent', message: expect.stringContaining(`"${name}"`) });
  const restarted = createRunLentConnectedAccountsReader(undefined);
  expect(restarted(profile('work'))).toMatchObject({ ok: false, code: 'connected_account_not_lent', message: expect.stringContaining('Start a new Run') });
  expect(restarted({ v: 2, bindingsByServiceId: {} })).toEqual({ ok: true, accounts: new Map() });
});
