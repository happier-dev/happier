import { describe, expect, it } from 'vitest';
import { executeTeamCredentialShareAction, type TeamCredentialShareRecordHost } from './teamCredentialShare.js';
import { createTeamCredentialShareStoreV1, readTeamCredentialShareStateV1, TeamCredentialSharesV1Schema } from '../../teams/credentials/shareRecordV1.js';
import { TeamCredentialCreateActionInputV1Schema } from '../../teams/credentials/actionsV1.js';
import { TeamCredentialResourceAudienceInputV1Schema, TeamCredentialUpdateActionInputV1Schema, type TeamCredentialResourceSummaryV1 } from '../../teams/credentials/resourceV1.js';

const service = { pluginId: 'happier.jira', localId: 'jira' };
const account = (accountId: string) => ({ v: 1 as const, kind: 'connected_account' as const,
  target: { kind: 'account' as const, account: { service, accountId } }, credentialIncarnation: 'sign-in' });
const pool = { v: 1 as const, kind: 'connected_pool' as const, target: { kind: 'group' as const, service, groupId: 'pool' }, poolIncarnation: 'pool' };

/** A Home and the sharer's record, with one shared list of what happened in which order. */
function world(options: Readonly<{ mode?: 'plain' | 'needs_key' | 'no_record'; home?: () => unknown; failWrite?: number }> = {}) {
  let value: unknown = null; let version = -1; let writes = 0;
  const events: string[] = [];
  const store = createTeamCredentialShareStoreV1({
    read: async () => ({ value: structuredClone(value), version }),
    compareAndSet: async next => {
      if (++writes === options.failWrite) throw new Error('offline');
      events.push('record'); value = structuredClone(next); return { success: true, version: ++version };
    },
  });
  const host: TeamCredentialShareRecordHost = options.mode ? { mode: options.mode } : { mode: 'e2ee', accountId: 'sharer', store };
  const sent: unknown[] = [];
  const callHome = async (input: unknown) => { events.push('home'); sent.push(input); return await options.home?.() ?? { resourceId: 'share', revision: 1 }; };
  const resource = { teamId: 'team', custodianAccountId: 'sharer', source: account('shared'),
    brokerPlacement: null, allMembersAllowedRoutes: null, groupGrants: [],
    deliveryPolicy: { preferredAllowedModes: ['brokered'] } } as unknown as TeamCredentialResourceSummaryV1;
  const common = { openRecord: async () => host, readResource: async () => resource, callHome };
  return { events, sent, resource, store, shares: () => value === null ? [] : TeamCredentialSharesV1Schema.parse(value).shares,
    create: (input: object = {}) => executeTeamCredentialShareAction({ ...common, kind: 'create', input: TeamCredentialCreateActionInputV1Schema.parse({
      teamId: 'team', resourceId: 'share', displayName: 'Jira', source: account('shared'), sessionUsePolicy: 'personal_allowed',
      brokerPlacement: null, requestPolicy: null, allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], usageLimits: [], ...input }) }),
    update: (input: object) => executeTeamCredentialShareAction({ ...common, kind: 'update',
      input: TeamCredentialUpdateActionInputV1Schema.parse({ resourceId: 'share', expectedRevision: 1, ...input }) }),
    audience: (input: object) => executeTeamCredentialShareAction({ ...common, kind: 'audience',
      input: TeamCredentialResourceAudienceInputV1Schema.parse({ resourceId: 'share', expectedRevision: 1,
        allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], ...input }) }),
    remove: () => executeTeamCredentialShareAction({ ...common, kind: 'delete', input: { resourceId: 'share', expectedRevision: 1 } }) };
}
const custodian = (source: object, routes: readonly string[]) => ({ replacement: { custodian: { source,
  deliveryPolicy: { preferredAllowedModes: routes }, brokerPlacement: null } } });

describe('recording a Team share', () => {
  it('records a share only after the Home accepted it', async () => {
    const w = world();
    await w.create();
    expect(w.events).toEqual(['home', 'record']);
    expect(w.sent[0]).not.toHaveProperty('share');
    expect(w.shares()).toMatchObject([{ resourceId: 'share', statement: { teamIds: ['team'] }, routes: ['brokered'], unencryptedRecipients: false }]);

    const refused = world({ home: () => ({ ok: false, errorCode: 'forbidden', error: 'forbidden' }) });
    await expect(refused.create()).resolves.toMatchObject({ errorCode: 'forbidden' });
    expect(refused.shares()).toEqual([]);
  });

  it.each([undefined, false, true])('explains unreadable Direct copies when the lender chooses %s', async unencryptedRecipients => {
    const w = world();
    const result = await w.create({ deliveryPolicy: { preferredAllowedModes: ['direct'] },
      ...(unencryptedRecipients === undefined ? {} : { share: { unencryptedRecipients } }) });
    expect(w.shares()).toMatchObject([{ routes: ['direct'], unencryptedRecipients: unencryptedRecipients === true }]);
    if (unencryptedRecipients) {
      expect(result).not.toHaveProperty('readableCopiesNotice');
    } else {
      expect(result).toHaveProperty('readableCopiesNotice', expect.stringMatching(/computer is online.*share\.unencryptedRecipients/));
    }
  });

  it('names the existing share when the Home accepted it but the record could not be saved', async () => {
    const w = world({ failWrite: 1 });
    await expect(w.create()).resolves.toMatchObject({ ok: false, errorCode: 'share_again_required',
      details: { resourceId: 'share', actionId: 'teams.credentials.update' } });
  });

  it('sends nothing from a device without the Account key, except ending a share', async () => {
    const w = world({ mode: 'needs_key' });
    await expect(w.create()).resolves.toMatchObject({ errorCode: 'share_requires_account_key' });
    await expect(w.update({ share: { unencryptedRecipients: true } })).resolves.toMatchObject({ errorCode: 'share_requires_account_key' });
    expect(w.events).toEqual([]);
    await w.update({ quotaVisible: false });
    await w.update({ ...custodian(account('shared'), ['brokered']) });
    await w.remove();
    expect(w.events).toEqual(['home', 'home', 'home']);
  });

  it('says a share still waits for the person when the Home carried it out alone', async () => {
    const w = world({ mode: 'no_record' });
    const waiting = { ok: false, errorCode: 'share_again_required', details: { resourceId: 'share', actionId: 'teams.credentials.update' } };
    await expect(w.create({ source: pool })).resolves.toMatchObject(waiting);
    await expect(w.update(custodian(account('shared'), ['brokered', 'direct']))).resolves.toMatchObject(waiting);
    await expect(w.update(custodian(account('other'), ['brokered']))).resolves.toMatchObject(waiting);
    await expect(w.update({ quotaVisible: false })).resolves.toEqual({ resourceId: 'share', revision: 1 });
    await expect(w.remove()).resolves.toEqual({ resourceId: 'share', revision: 1 });
    expect(w.events).toEqual(['home', 'home', 'home', 'home', 'home']);

    const refused = world({ mode: 'no_record', home: () => ({ ok: false, errorCode: 'forbidden', error: 'forbidden' }) });
    await expect(refused.create()).resolves.toMatchObject({ errorCode: 'forbidden' });
  });

  it('leaves a Plain Account as it works today', async () => {
    const w = world({ mode: 'plain' });
    await w.create({ source: pool });
    expect(w.events).toEqual(['home']);
  });

  it('records the pool accounts the person named', async () => {
    const w = world();
    await expect(w.create({ source: pool })).resolves.toMatchObject({ errorCode: 'share_pool_accounts_required' });
    expect(w.events).toEqual([]);
    await w.create({ source: pool, share: { poolAccountIds: ['one', 'two'] } });
    expect(w.shares()[0]?.source).toMatchObject({ kind: 'connected_pool', accountIds: ['one', 'two'] });
  });

  it('takes permission away before asking the Home and adds it after', async () => {
    const w = world();
    await w.create({ deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] }, share: { unencryptedRecipients: true } });
    w.events.length = 0;
    const failing = w.update({ ...custodian(account('shared'), ['direct', 'vendor-native']) });
    await failing;
    expect(w.events).toEqual(['record', 'home', 'record']);
    expect(w.shares()).toMatchObject([{ routes: ['direct', 'vendor-native'], unencryptedRecipients: true }]);
    w.events.length = 0;
    await w.remove();
    expect(w.events).toEqual(['record', 'home']);
    expect(w.shares()).toEqual([]);
  });

  const everyone = { allMembersAllowedRoutes: ['brokered'] };
  const mutation = { resourceId: 'share', revision: 1 };
  const audienceRepairs = [
    { title: 'A1 keeps later members through Disable, a paused rename and Enable', run: async () => {
      const w = world();
      await w.create(everyone);
      for (const replacement of [{ enabled: false }, { enabled: false, displayName: {
        content: { t: 'plain', v: 'Renamed' }, recipients: [] } }, { enabled: true }]) {
        await expect(w.update({ replacement })).resolves.toEqual(mutation);
        expect(w.shares()[0]?.alsoLaterMembers).toBe(true);
      }
    } },
    { title: 'A2 keeps later members when automation placeholders are sent', run: async () => {
      const w = world();
      await w.create(everyone);
      await expect(w.audience({ automationScope: { grant: { kind: 'team' }, allowed: true } })).resolves.toEqual(mutation);
      expect(w.shares()[0]?.alsoLaterMembers).toBe(true);
    } },
    { title: 'A3 repairs the record from the audience at the press', run: async () => {
      const w = world({ home: () => ({ ...mutation, ...everyone }) });
      w.resource.allMembersAllowedRoutes = ['brokered'];
      const refresh = custodian(account('shared'), ['brokered']);
      const share = { teamId: 'team' };
      await w.update({ ...refresh, share });
      expect(w.shares()[0]?.alsoLaterMembers).toBeUndefined();
      await w.update({ share, replacement: { ...refresh.replacement, ...everyone } });
      expect(w.shares()[0]?.alsoLaterMembers).toBe(true);
    } },
    { title: 'A4 sends another custodian’s hosted audience to the Home without an Account key', run: async () => {
      const w = world({ mode: 'needs_key' });
      w.resource.custodianAccountId = 'other-owner';
      await expect(w.audience(everyone)).resolves.toEqual(mutation);
      expect(w.events).toEqual(['home']);
    } },
    { title: 'A5 sends an unchanged machine share with an edited audience without an Account key', run: async () => {
      const w = world({ mode: 'needs_key' });
      w.resource.brokerPlacement = { kind: 'machine', machineId: 'workstation' };
      const refresh = custodian(account('shared'), ['brokered']);
      await expect(w.update({ replacement: { ...everyone, custodian: { ...refresh.replacement.custodian,
        brokerPlacement: w.resource.brokerPlacement } } })).resolves.toEqual(mutation);
      expect(w.events).toEqual(['home']);
    } },
    { title: 'A6 keeps an omitted broad route only when the record already has it', run: async () => {
      for (const allowed of [true, false]) {
        const w = world();
        await w.create(allowed ? everyone : {});
        w.resource.allMembersAllowedRoutes = ['brokered'];
        await expect(w.update({ replacement: { groupGrants: [] } })).resolves.toEqual(mutation);
        expect(w.shares()[0]?.alsoLaterMembers).toBe(allowed ? true : undefined);
      }
    } },
  ];
  it.each(audienceRepairs)('auditor audience $title', async ({ run }) => run());

  const refusal = (errorCode: string) => ({ ok: false, errorCode, error: errorCode });

  it.each([
    { code: 'resource_changed', restores: true },
    { code: 'outcome_unknown', restores: false },
  ])('restores a deleted share record only after a clear refusal ($code)', async ({ code, restores }) => {
    let rejectDelete = false;
    const w = world({ home: () => {
      if (!rejectDelete) return { resourceId: 'share', revision: 1 };
      expect(w.shares()).toEqual([]);
      return refusal(code);
    } });
    await w.create({ deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] } });
    const before = w.shares();
    rejectDelete = true;
    await expect(w.remove()).resolves.toEqual(refusal(code));
    expect(w.shares()).toEqual(restores ? before : []);
  });

  it('keeps the share record removed when the delete response is lost', async () => {
    let loseResponse = false;
    const w = world({ home: () => {
      if (loseResponse) throw new Error('socket hang up');
      return { resourceId: 'share', revision: 1 };
    } });
    await w.create();
    loseResponse = true;
    await expect(w.remove()).rejects.toThrow('socket hang up');
    expect(w.shares()).toEqual([]);
  });

  it.each(['not_found_or_not_visible', 'forbidden', 'resource_changed'])('keeps the old share working when the Home refuses a change with %s', async code => {
    let refuse = false;
    const w = world({ home: () => refuse ? refusal(code) : { resourceId: 'share', revision: 1 } });
    await w.create({ deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] } });
    const before = w.shares();
    refuse = true;
    w.events.length = 0;
    await expect(w.update({ ...custodian(account('other'), ['direct']) })).resolves.toMatchObject({ errorCode: code });
    expect(w.events).toEqual(['record', 'home', 'record']);
    expect(w.shares()).toEqual(before);
  });

  it.each([
    ['the answer is lost', () => refusal('outcome_unknown')],
    ['the connection breaks', () => { throw new Error('socket hang up'); }],
  ])('leaves only what both versions allow when %s', async (_name, lose) => {
    let lost = false;
    const w = world({ home: () => lost ? lose() : { resourceId: 'share', revision: 1 } });
    await w.create({ deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] } });
    lost = true;
    await Promise.resolve(w.update({ ...custodian(account('shared'), ['direct', 'vendor-native']) })).catch(() => undefined);
    expect(w.shares()).toMatchObject([{ routes: ['direct'] }]);
    await Promise.resolve(w.update({ ...custodian(account('other'), ['direct']) })).catch(() => undefined);
    expect(w.shares()).toEqual([]);
    // Neither the old nor the new account counts as shared until the person shares again.
    for (const source of [account('shared'), account('other')]) {
      expect(readTeamCredentialShareStateV1({ document: { v: 1, kind: 'team_credential_shares', shares: w.shares() }, teamId: 'team',
        resourceId: 'share', source, routes: ['direct'], poolAccountIds: [] })).toMatchObject({ kind: 'share_again' });
    }
  });

  it.each([true, false])('recovers Direct after a definite refusal only for an Account still in the current offer (%s)', async stillGranted => {
    let refused = false;
    const w = world({ home: () => refused ? refusal('resource_changed') : { resourceId: 'share', revision: 1 } });
    const accountGrants = [{ accountId: 'friend', allowedRoutes: ['brokered', 'direct'] }];
    const deliveryPolicy = { preferredAllowedModes: ['brokered', 'direct'] };
    await w.create({ teamId: null, accountGrants, deliveryPolicy });
    const before = w.shares();
    expect(before).toHaveLength(1);
    Object.assign(w.resource, { id: 'share', teamId: null, revision: 2, deliveryPolicy,
      accountGrants: stillGranted ? accountGrants : [{ accountId: 'another-friend', allowedRoutes: ['direct'] }] });
    refused = true;
    await expect(w.update({ replacement: { accountGrants: [{ accountId: 'friend', allowedRoutes: ['brokered'] }] } }))
      .resolves.toMatchObject({ errorCode: 'resource_changed' });
    expect(w.shares()).toEqual(stillGranted ? before : []);
  });

  it.each([true, false])('does not revive a share another device ended meanwhile (Home refuses: %s)', async refuses => {
    let duringHome: (() => Promise<void>) | undefined;
    const w = world({ home: async () => { await duringHome?.(); return refuses && duringHome ? refusal('resource_changed') : { resourceId: 'share', revision: 1 }; } });
    await w.create({ deliveryPolicy: { preferredAllowedModes: ['brokered', 'direct'] } });
    duringHome = async () => { await w.store.remove('share'); };
    await expect(w.update({ ...custodian(account('shared'), ['direct', 'vendor-native']) }))
      .resolves.toMatchObject({ errorCode: refuses ? 'resource_changed' : 'share_again_required' });
    expect(w.shares()).toEqual([]);
  });

  it('shares an existing share again with the source the person recorded', async () => {
    const w = world();
    await expect(w.update({ share: {} })).resolves.toMatchObject({ errorCode: 'share_again_required', details: { resourceId: 'share' } });
    const again = custodian(account('shared'), ['brokered']);
    await expect(w.update({ ...again, share: {} })).resolves.toMatchObject({ errorCode: 'share_again_required' });
    expect(w.events).toEqual([]);
    await w.update({ ...again, share: { teamId: 'team' } });
    expect(w.shares()).toMatchObject([{ resourceId: 'share', statement: { teamIds: ['team'] }, source: { account: { accountId: 'shared' } } }]);
  });

  it('records only the Team the person chose', async () => {
    const w = world();
    Object.assign(w.resource, { teamId: 'other-team' });
    await expect(w.update({ ...custodian(account('shared'), ['brokered']), share: { teamId: 'team' } }))
      .resolves.toMatchObject({ errorCode: 'resource_changed' });
    expect(w.events).toEqual([]);
  });

  it('keeps what an update leaves out', async () => {
    const w = world();
    await w.create({ source: pool, share: { poolAccountIds: ['one'], unencryptedRecipients: true } });
    await w.update({ share: { poolAccountIds: ['one', 'two'] } });
    expect(w.shares()).toMatchObject([{ unencryptedRecipients: true, routes: ['brokered'], source: { accountIds: ['one', 'two'] } }]);
  });

  it('does not end a share while its record cannot be changed, but lets a Team manager end it', async () => {
    const w = world({ failWrite: 2 });
    await w.create();
    await expect(w.remove()).resolves.toMatchObject({ errorCode: 'share_record_unavailable' });
    expect(w.events).toEqual(['home', 'record']);
    const manager = world({ failWrite: 2 });
    await manager.create();
    Object.assign(manager.resource, { custodianAccountId: 'somebody-else' });
    await manager.remove();
    expect(manager.events).toEqual(['home', 'record', 'home']);
  });
});
