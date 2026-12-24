import { describe, expect, it } from 'vitest';
import { admitItemRecipientsV1, buildItemSharesKvKeyV1, createItemShareStoreV1, ItemSharesUnreadableError, type ItemSharesV1 } from './itemShareRecordV1.js';

const audience = (accountIds: string[] = [], teamIds: string[] = [], groupIds: string[] = []) => ({ accountIds, teamIds, groupIds });
const record = (items: ItemSharesV1['items']): ItemSharesV1 => ({ v: 1, kind: 'item_shares', itemKind: 'saved_secret', items });

/** One Account document that another device can change between a read and a write. */
function row(initial: unknown = null) {
  const state = { value: initial, version: initial === null ? -1 : 0, writes: 0, interrupt: undefined as (() => void) | undefined };
  return { state, transport: {
    read: async () => ({ value: structuredClone(state.value), version: state.version }),
    compareAndSet: async (value: unknown, version: number) => {
      const interrupt = state.interrupt; state.interrupt = undefined; interrupt?.();
      if (version !== state.version) return { success: false as const, value: structuredClone(state.value), version: state.version };
      state.writes++; state.value = structuredClone(value);
      return { success: true as const, version: ++state.version };
    },
  } };
}

describe('the record of shared items', () => {
  it('admits only whom the person chose for exactly this item', () => {
    const shares = record([{ id: 'one', audience: audience(['ada']) }, { id: 'team', audience: audience([], ['team']) },
      { id: 'group', audience: audience([], [], ['group']) }]);
    expect(admitItemRecipientsV1(shares, 'one')('ada')).toBe(true);
    expect(admitItemRecipientsV1(shares, 'one')('stranger')).toBe(false);
    expect(admitItemRecipientsV1(shares, 'unlisted')('ada')).toBe(false);
    expect(admitItemRecipientsV1(null, 'one')('ada')).toBe(false);
    // The Home owns the roster of a Team or Group the person chose.
    expect(admitItemRecipientsV1(shares, 'team')('member')).toBe(true);
    expect(admitItemRecipientsV1(shares, 'group')('member')).toBe(true);
  });

  it('keeps another device\'s change, writes nothing twice and drops an emptied item', async () => {
    const { state, transport } = row();
    const store = createItemShareStoreV1('saved_secret', transport);
    state.interrupt = () => { state.value = record([{ id: 'other', audience: audience(['bob']) }]); state.version = 4; };
    await store.set([{ id: 'one', audience: audience(['zoe', 'ada', 'ada']) }]);
    expect((await store.read()).items).toEqual([{ id: 'other', audience: audience(['bob']) }, { id: 'one', audience: audience(['ada', 'zoe']) }]);
    await store.set([{ id: 'one', audience: audience(['zoe', 'ada']) }]);
    expect(state.writes).toBe(1);
    await store.set([{ id: 'one', audience: audience() }]);
    expect((await store.read()).items.map(item => item.id)).toEqual(['other']);
  });

  it('leaves an item alone that changed since it was read', async () => {
    const { transport } = row(record([{ id: 'one', audience: audience(['ada']) }]));
    const store = createItemShareStoreV1('saved_secret', transport);
    const seen = await store.read();
    await store.set([{ id: 'one', audience: audience(['bob']) }]);
    await store.set([{ id: 'one', audience: audience(['zoe']) }], seen);
    expect((await store.read()).items).toEqual([{ id: 'one', audience: audience(['bob']) }]);
  });

  it('refuses a document of another domain or a newer shape instead of treating it as empty', async () => {
    for (const value of [{ v: 1, kind: 'team_credential_shares', shares: [] }, { ...record([]), v: 2 }, { ...record([]), extra: true }]) {
      const { state, transport } = row(value);
      await expect(createItemShareStoreV1('saved_secret', transport).set([{ id: 'one', audience: audience(['ada']) }]))
        .rejects.toBeInstanceOf(ItemSharesUnreadableError);
      expect(state.writes).toBe(0);
    }
  });

  it('is stored where an Account conversion and a new recovery key carry it along', () => {
    expect(buildItemSharesKvKeyV1('saved_secret')).toBe('workspace:item-shares:saved_secret:v1');
  });
});
