import { describe, expect, it } from 'vitest';
import { admitItemRecipientsV1, admitSharedFolderRecipientsV1, buildItemSharesKvKeyV1, createItemShareStoreV1, editItemShareV1, isItemSharedWithTeamV1, ItemSharesUnreadableError, nameShownItemRecipientsV1, restoreItemSharesV1, type ItemSharesV1 } from './itemShareRecordV1.js';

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

  it('admits through the folder an item was placed in and the folders above it, and through nothing else', () => {
    const shares: ItemSharesV1 = { ...record([{ id: 'placed', folderId: 'child', audience: audience(['ada']) }, { id: 'own', audience: audience(['ada']) },
      { id: 'lost', folderId: 'gone', audience: audience() }]), itemKind: 'artifact', folders: [
      { id: 'child', parentId: 'parent', audience: audience(['bob']) }, { id: 'parent', parentId: 'child', audience: audience(['zoe']) }] };
    const placed = admitItemRecipientsV1(shares, 'placed');
    expect(['ada', 'bob', 'zoe', 'stranger'].filter(placed)).toEqual(['ada', 'bob', 'zoe']);
    expect(['ada', 'bob', 'zoe'].filter(admitItemRecipientsV1(shares, 'own'))).toEqual(['ada']);
    expect(['ada', 'bob'].filter(admitItemRecipientsV1(shares, 'lost'))).toEqual([]);
    expect(['ada', 'bob', 'zoe'].filter(admitSharedFolderRecipientsV1(shares, 'parent'))).toEqual(['bob', 'zoe']);
    expect(admitSharedFolderRecipientsV1(null, 'parent')('zoe')).toBe(false);
  });

  it('tells which Team an item is shared with, for itself or through a folder, but no Team from a Group', () => {
    const shares: ItemSharesV1 = { ...record([{ id: 'own', audience: audience([], ['team-a']) }, { id: 'placed', folderId: 'child', audience: audience(['ada']) },
      { id: 'group', audience: audience([], [], ['team-a']) }]), itemKind: 'artifact', folders: [
      { id: 'child', parentId: 'parent', audience: audience() }, { id: 'parent', audience: audience([], ['team-b']) }] };
    const teams = (id: string) => ['team-a', 'team-b'].filter(teamId => isItemSharedWithTeamV1(shares, id, teamId));
    expect([teams('own'), teams('placed'), teams('group'), teams('unlisted')]).toEqual([['team-a'], ['team-b'], [], []]);
    expect(isItemSharedWithTeamV1(null, 'own', 'team-a')).toBe(false);
  });

  it('admits the people a placement showed, and forgets them when the item leaves the folder', () => {
    const shares: ItemSharesV1 = { ...record([{ id: 'placed', folderId: 'child', audience: audience(['ada']) }]), itemKind: 'artifact',
      folders: [{ id: 'child', parentId: 'hidden', shown: ['zoe'], audience: audience(['bob']) }] };
    // Only somebody no other entry names is listed.
    const named = nameShownItemRecipientsV1(shares, 'placed', ['ada', 'bob', 'zoe', 'yan', 'yan']);
    expect(named.items).toEqual([{ id: 'placed', folderId: 'child', shown: ['yan'], audience: audience(['ada']) }]);
    expect(['ada', 'bob', 'zoe', 'yan', 'later'].filter(admitItemRecipientsV1(named, 'placed'))).toEqual(['ada', 'bob', 'zoe', 'yan']);
    // The folder's own list belongs to the folder, not to the people one item's placement showed.
    expect(['bob', 'zoe', 'yan'].filter(admitSharedFolderRecipientsV1(named, 'child'))).toEqual(['bob', 'zoe']);
    const left = editItemShareV1(named, 'placed', ({ folderId: _left, ...entry }) => entry);
    expect(left.items).toEqual([{ id: 'placed', audience: audience(['ada']) }]);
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

  it('puts back what it removed, but leaves an item alone that another device changed since', () => {
    const previous = record([{ id: 'one', audience: audience(['ada']) }, { id: 'two', audience: audience(['ada']) }]);
    const edited = record([{ id: 'two', audience: audience(['zoe']) }]);
    const current = record([{ id: 'two', audience: audience(['bob']) }]);
    expect(restoreItemSharesV1(current, previous, edited).items).toEqual([{ id: 'two', audience: audience(['bob']) }, { id: 'one', audience: audience(['ada']) }]);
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
