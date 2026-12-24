import { describe, expect, it } from 'vitest';
import { executeItemShareActionV1, type ItemShareRecordHost } from './itemShares.js';
import { createItemShareStoreV1, type ItemShareAudienceV1 } from '../../teams/itemShareRecordV1.js';

const audience = (accountIds: string[] = [], teamIds: string[] = []): ItemShareAudienceV1 => ({ accountIds, teamIds, groupIds: [] });
const refusal = (errorCode: string) => ({ ok: false, errorCode, error: errorCode });

/** A Home and the sharer's record, with one shared list of what happened in which order. */
function world(options: Readonly<{ recorded?: ItemShareAudienceV1; mode?: 'plain' | 'needs_key'; home?: () => unknown; failRead?: true; damaged?: true; failWrite?: number }> = {}) {
  let value: unknown = options.recorded ? { v: 1, kind: 'item_shares', itemKind: 'saved_secret', items: [{ id: 'secret', audience: options.recorded }] } : options.damaged ? { damaged: true } : null;
  let version = 0; let writes = 0;
  const events: string[] = [];
  const store = createItemShareStoreV1('saved_secret', {
    read: async () => { if (options.failRead) throw new Error('offline'); return { value: structuredClone(value), version }; },
    compareAndSet: async next => {
      if (++writes === options.failWrite) throw new Error('offline');
      events.push('record'); value = structuredClone(next); return { success: true, version: ++version };
    },
  });
  const host: ItemShareRecordHost = options.mode ? { mode: options.mode } : { mode: 'e2ee', store };
  const callHome = async () => { events.push('home'); return await options.home?.() ?? { resourceId: 'secret', revision: 2 }; };
  return { events, create: (next: ItemShareAudienceV1) => executeItemShareActionV1({ actionId: 'secrets.shared.create', openRecord: async () => host, callHome,
      input: { resourceId: 'secret', displayName: 'Key', kind: 'token', encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'value' } },
        accountGrants: next.accountIds, teamGrants: next.teamIds, groupGrants: next.groupIds } }),
    recorded: async () => (await store.read()).items.find(item => item.id === 'secret')?.audience ?? null,
    grant: (next: ItemShareAudienceV1, more: object = {}) => executeItemShareActionV1({ actionId: 'secrets.shared.grants.set', openRecord: async () => host,
      input: { resourceId: 'secret', expectedRevision: 1, accountGrants: next.accountIds, teamGrants: next.teamIds, groupGrants: next.groupIds, ...more }, callHome }) };
}

describe('recording whom an item is shared with', () => {
  it('removes a person before and adds one after the Home answered', async () => {
    const added = world();
    await added.grant(audience(['ada']));
    expect(added.events).toEqual(['home', 'record']);
    expect(await added.recorded()).toEqual(audience(['ada']));

    const removed = world({ recorded: audience(['ada', 'bob']) });
    await removed.grant(audience(['ada']));
    expect(removed.events).toEqual(['record', 'home']);
    expect(await removed.recorded()).toEqual(audience(['ada']));
  });

  it('restores the record after a refusal and keeps the narrower one while the outcome is unknown', async () => {
    const refused = world({ recorded: audience(['ada', 'bob']), home: () => refusal('forbidden') });
    await expect(refused.grant(audience(['ada', 'zoe']))).resolves.toMatchObject({ errorCode: 'forbidden' });
    expect(await refused.recorded()).toEqual(audience(['ada', 'bob']));

    const unknown = world({ recorded: audience(['ada', 'bob']), home: () => refusal('outcome_unknown') });
    await expect(unknown.grant(audience(['ada', 'zoe']))).resolves.toMatchObject({ errorCode: 'outcome_unknown' });
    expect(await unknown.recorded()).toEqual(audience(['ada']));
  });

  it('changes nothing when the record can\'t be read, and keeps the share when only its record fails', async () => {
    const unread = world({ failRead: true });
    await expect(unread.grant(audience(['ada']))).resolves.toMatchObject({ ok: false, errorCode: 'share_record_unavailable' });
    expect(unread.events).toEqual([]);

    const unwritten = world({ failWrite: 1 });
    await expect(unwritten.grant(audience(['ada']))).resolves.toEqual({ resourceId: 'secret', revision: 2 });
    expect(await unwritten.recorded()).toBeNull();
  });

  it('records a Home-managed secret an encrypted Account shares', async () => {
    const w = world();
    await w.create(audience(['ada']));
    expect(await w.recorded()).toEqual(audience(['ada']));
  });

  it('ends a share, but adds nobody, while the record is damaged', async () => {
    const w = world({ damaged: true });
    await expect(w.grant(audience(['ada']))).resolves.toMatchObject({ errorCode: 'share_record_unavailable' });
    expect(w.events).toEqual([]);
    await expect(w.grant(audience())).resolves.toEqual({ resourceId: 'secret', revision: 2 });
    expect(w.events).toEqual(['home']);
  });

  it('shares without a record for a Plain Account and on a device without the key', async () => {
    for (const mode of ['plain', 'needs_key'] as const) {
      const w = world({ mode });
      await expect(w.grant(audience(['ada']))).resolves.toEqual({ resourceId: 'secret', revision: 2 });
      expect(w.events).toEqual(['home']);
    }
  });

  it('leaves the audience alone when only automation use changes', async () => {
    const w = world({ recorded: audience(['ada']) });
    await w.grant(audience(), { automationScope: { grant: { kind: 'account', accountId: 'ada' }, allowed: true } });
    expect(w.events).toEqual(['home']);
    expect(await w.recorded()).toEqual(audience(['ada']));
  });
});
