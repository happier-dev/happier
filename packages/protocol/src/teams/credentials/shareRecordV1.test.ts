import { describe, expect, it } from 'vitest';
import {
  admitTeamCredentialShareV1,
  createTeamCredentialShareStoreV1,
  readTeamCredentialShareStateV1,
  projectTeamCredentialShareSourceV1,
  teamCredentialShareNamesAccountV1,
  type TeamCredentialShareEntryV1,
} from './shareRecordV1.js';
import { TeamCredentialSourceBindingV1Schema } from './sourceBindingV1.js';

const service = { pluginId: 'happier.jira', localId: 'jira' };
const account = (accountId: string, providerPurpose?: string) => TeamCredentialSourceBindingV1Schema.parse({
  v: 1, kind: 'connected_account', target: { kind: 'account', account: { service, accountId } }, credentialIncarnation: 'sign-in-1',
  ...(providerPurpose ? { providerPurpose: { consumer: { pluginId: 'happier.jira', localId: 'models' }, purpose: providerPurpose } } : {}),
});
const pool = TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'connected_pool',
  target: { kind: 'group', service, groupId: 'pool' }, poolIncarnation: 'pool-1' });
const connection = (credentialSlotId = 'apiKey') => TeamCredentialSourceBindingV1Schema.parse({ v: 1, kind: 'provider_connection',
  connectionId: 'pc_shared', connectionSecurityFingerprint: 'connection-security:v1:a', credentialSlotId });

function entry(overrides: Partial<TeamCredentialShareEntryV1> = {}): TeamCredentialShareEntryV1 {
  return { statement: { v: 1, teamIds: ['team'] }, resourceId: 'share', source: projectTeamCredentialShareSourceV1(account('shared')),
    routes: ['brokered'], unencryptedRecipients: false, ...overrides };
}
const document = (...shares: TeamCredentialShareEntryV1[]) => ({ v: 1 as const, kind: 'team_credential_shares' as const, shares });
const request = { teamId: 'team', resourceId: 'share', source: account('shared'), route: 'brokered' as const };

describe('Team credential share admission', () => {
  it('admits exactly what the person shared', () => {
    expect(admitTeamCredentialShareV1(document(entry()), request)).toMatchObject({ ok: true, share: { resourceId: 'share' } });
  });

  it.each([
    ['a share nobody made', { resourceId: 'other' }, 'not_shared'],
    ['another Team', { teamId: 'other-team' }, 'not_shared'],
    ['another account', { source: account('private') }, 'source_not_shared'],
    ['a wider purpose', { source: account('shared', 'models') }, 'source_not_shared'],
    ['a pool instead of the account', { source: pool }, 'source_not_shared'],
    ['direct delivery', { route: 'direct' as const }, 'route_not_shared'],
    ['managed Machine delivery', { route: 'vendor-native' as const }, 'route_not_shared'],
  ])('refuses %s', (_name, change, reason) => {
    expect(admitTeamCredentialShareV1(document(entry()), { ...request, ...change })).toEqual({ ok: false, reason });
  });

  it('answers for the share itself when no route is named', () => {
    const share = document(entry({ routes: ['direct'] }));
    expect(admitTeamCredentialShareV1(share, { ...request, route: null })).toMatchObject({ ok: true });
    expect(admitTeamCredentialShareV1(share, { ...request, route: null, teamId: 'other-team' })).toEqual({ ok: false, reason: 'not_shared' });
  });

  it('refuses a models-only share for the whole account', () => {
    const share = entry({ source: projectTeamCredentialShareSourceV1(account('shared', 'models')) });
    expect(admitTeamCredentialShareV1(document(share), request)).toEqual({ ok: false, reason: 'source_not_shared' });
  });

  it('refuses another key slot of the shared Provider connection', () => {
    const share = entry({ source: projectTeamCredentialShareSourceV1(connection()) });
    expect(admitTeamCredentialShareV1(document(share), { ...request, source: connection() })).toMatchObject({ ok: true });
    expect(admitTeamCredentialShareV1(document(share), { ...request, source: connection('admin') }))
      .toEqual({ ok: false, reason: 'source_not_shared' });
  });

  it('covers only the pool accounts the person shared', () => {
    const share = entry({ source: projectTeamCredentialShareSourceV1(pool, ['one', 'two']) });
    const admitted = admitTeamCredentialShareV1(document(share), { ...request, source: pool });
    if (!admitted.ok) throw new Error(admitted.reason);
    expect(teamCredentialShareNamesAccountV1(admitted.share, { service, accountId: 'two' })).toBe(true);
    expect(teamCredentialShareNamesAccountV1(admitted.share, { service, accountId: 'added-later' })).toBe(false);
    expect(teamCredentialShareNamesAccountV1(admitted.share, { service: { ...service, localId: 'other' }, accountId: 'two' })).toBe(false);
  });
});

/** The Account KV boundary: one versioned row with compare-and-set. */
function row(initial: unknown = null) {
  let value = initial;
  let version = initial === null ? -1 : 0;
  return {
    current: () => value,
    transport: {
      read: async () => ({ value: structuredClone(value), version }),
      compareAndSet: async (next: unknown, expected: number) => {
        if (expected !== version) return { success: false as const, value: structuredClone(value), version };
        value = structuredClone(next);
        return { success: true as const, version: ++version };
      },
    },
  };
}

describe('Team credential share store', () => {
  it('keeps both shares when two devices write at once', async () => {
    const stored = row();
    const devices = [createTeamCredentialShareStoreV1(stored.transport), createTeamCredentialShareStoreV1(stored.transport)];
    await Promise.all([devices[0]!.put(entry()), devices[1]!.put(entry({ resourceId: 'second' }))]);
    expect((await devices[0]!.read()).shares.map(share => share.resourceId).sort()).toEqual(['second', 'share']);
  });

  it('keeps another device’s new share while one ends', async () => {
    const stored = row(document(entry()));
    const devices = [createTeamCredentialShareStoreV1(stored.transport), createTeamCredentialShareStoreV1(stored.transport)];
    await Promise.all([devices[0]!.remove('share'), devices[1]!.put(entry({ resourceId: 'second' }))]);
    expect((await devices[0]!.read()).shares.map(share => share.resourceId)).toEqual(['second']);
  });

  it('refuses a row of another kind instead of replacing it', async () => {
    const stored = row({ v: 1, suppressions: [] });
    const store = createTeamCredentialShareStoreV1(stored.transport);
    await expect(store.read()).rejects.toMatchObject({ code: 'team_credential_shares_unreadable' });
    await expect(store.put(entry())).rejects.toMatchObject({ code: 'team_credential_shares_unreadable' });
    expect(stored.current()).toEqual({ v: 1, suppressions: [] });
  });
});

describe('what the sharer sees', () => {
  const state = (shares: TeamCredentialShareEntryV1[] | null, input: Partial<Parameters<typeof readTeamCredentialShareStateV1>[0]> = {}) =>
    readTeamCredentialShareStateV1({ document: shares && document(...shares), teamId: 'team', resourceId: 'share', source: account('shared'),
      routes: ['brokered'], poolAccountIds: [], ...input });

  it('asks to share again whenever its use would be refused', () => {
    expect(state([entry()])).toEqual({ kind: 'shared', recorded: { routes: ['brokered'], unencryptedRecipients: false } });
    expect(state([])).toEqual({ kind: 'share_again', usable: false, recorded: null, newPoolAccountIds: [] });
    expect(state([], { routes: ['direct'] }).kind).toBe('share_again');
    expect(state([entry()], { routes: ['brokered', 'direct'] }).kind).toBe('share_again');
    expect(state([entry()], { source: account('replaced') }).kind).toBe('share_again');
    expect(state(null)).toEqual({ kind: 'shared', recorded: null });
  });

  it('names the accounts added to a pool since it was shared, usable while a shared one is left', () => {
    const share = entry({ source: projectTeamCredentialShareSourceV1(pool, ['one']) });
    expect(state([share], { source: pool, poolAccountIds: ['one'] }).kind).toBe('shared');
    expect(state([share], { source: pool, poolAccountIds: ['one', 'two'] })).toMatchObject({ kind: 'share_again', usable: true, newPoolAccountIds: ['two'] });
    expect(state([share], { source: pool, routes: ['direct'], poolAccountIds: ['one', 'two'] })).toMatchObject({ usable: false, newPoolAccountIds: ['two'] });
    expect(state([share], { source: pool, poolAccountIds: ['two'] })).toMatchObject({ usable: false, newPoolAccountIds: ['two'] });
  });
});
