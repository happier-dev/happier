import type { FeedItem } from '../../domains/social/feedTypes';
import { loadSyncTuning } from '../../runtime/syncTuning';
import type { StoreGet, StoreSet } from './_shared';
import { areAccountSettingsJsonValuesEqual } from '../../domains/settings/accountSettingsStructuralEquality';

const FEED_ITEMS_MAX_ENTRIES = loadSyncTuning().feedItemsMaxEntries;

function parseFeedCursorCounter(cursor: string | null): number {
  return cursor ? parseInt(cursor.substring(2), 10) : Number.NaN;
}

function areFeedItemScalarsEqual(previous: FeedItem, next: FeedItem): boolean {
  return previous.id === next.id
    && previous.counter === next.counter
    && previous.createdAt === next.createdAt
    && previous.cursor === next.cursor
    && previous.repeatKey === next.repeatKey;
}

export type FeedDomain = {
  feedItems: FeedItem[];
  feedHead: string | null;
  feedTail: string | null;
  feedHasMore: boolean;
  feedLoaded: boolean;
  applyFeedItems: (items: FeedItem[]) => void;
  clearFeed: () => void;
};

export function createFeedDomain<S extends FeedDomain & { friendsLoaded: boolean }>({
  set,
}: {
  set: StoreSet<S>;
  get: StoreGet<S>;
}): FeedDomain {
  return {
    feedItems: [],
    feedHead: null,
    feedTail: null,
    feedHasMore: false,
    feedLoaded: false,
    applyFeedItems: (items) =>
      set((state) => {
        // Always mark feed as loaded even if empty
        if (items.length === 0) {
          return state.feedLoaded ? state : { ...state, feedLoaded: true };
        }

        // Fast path for single-item live pushes and unchanged echoes: avoid rebuilding
        // two full-inventory Maps and running an O(N log N) sort over FEED_ITEMS_MAX_ENTRIES.
        if (items.length === 1 && state.feedItems.length > 0) {
          const newItem = items[0]!;
          const currentItems = state.feedItems;
          let head = state.feedHead;
          let headCounter = parseFeedCursorCounter(head);
          if (!head || newItem.counter > headCounter) {
            head = newItem.cursor;
            headCounter = newItem.counter;
          }

          let existingIndex = -1;
          let repeatIndex = -1;
          for (let i = 0; i < currentItems.length; i += 1) {
            const existing = currentItems[i]!;
            if (existing.id === newItem.id) existingIndex = i;
            if (newItem.repeatKey && existing.repeatKey === newItem.repeatKey && existing.id !== newItem.id) {
              repeatIndex = i;
            }
          }

          if (existingIndex !== -1 && repeatIndex === -1) {
            const previous = currentItems[existingIndex]!;
            const bodyEqual = areAccountSettingsJsonValuesEqual(previous.body, newItem.body);
            if (bodyEqual && areFeedItemScalarsEqual(previous, newItem)) {
              if (head === state.feedHead && state.feedLoaded) return state;
              return { ...state, feedHead: head, feedLoaded: true };
            }
            if (previous.counter === newItem.counter) {
              const nextItems = currentItems.slice();
              nextItems[existingIndex] = bodyEqual ? { ...newItem, body: previous.body } : newItem;
              const tail = nextItems[nextItems.length - 1]!.cursor;
              return {
                ...state,
                feedItems: nextItems,
                feedHead: head,
                feedTail: tail,
                feedLoaded: true,
              };
            }
          } else if (existingIndex === -1 && repeatIndex === -1 && newItem.counter > currentItems[0]!.counter) {
            const nextItems = currentItems.length >= FEED_ITEMS_MAX_ENTRIES
              ? [newItem, ...currentItems.slice(0, FEED_ITEMS_MAX_ENTRIES - 1)]
              : [newItem, ...currentItems];
            const tail = nextItems[nextItems.length - 1]!.cursor;
            return {
              ...state,
              feedItems: nextItems,
              feedHead: head,
              feedTail: tail,
              feedLoaded: true,
            };
          }
        }

        // Create a map of existing items for quick lookup
        const existingMap = new Map<string, FeedItem>();
        const idByRepeatKey = new Map<string, string>();
        for (let i = 0; i < state.feedItems.length; i += 1) {
          const item = state.feedItems[i]!;
          existingMap.set(item.id, item);
          if (item.repeatKey) idByRepeatKey.set(item.repeatKey, item.id);
        }

        // Process new items
        let changed = false;
        let head = state.feedHead;
        let headCounter = parseFeedCursorCounter(head);
        let tail = state.feedTail;
        let tailCounter = parseFeedCursorCounter(tail);

        for (let i = 0; i < items.length; i += 1) {
          const newItem = items[i]!;
          // An echo of the same row is not a repeat-key replacement.
          if (newItem.repeatKey) {
            const repeatedId = idByRepeatKey.get(newItem.repeatKey);
            if (repeatedId && repeatedId !== newItem.id) {
              existingMap.delete(repeatedId);
              changed = true;
            }
          }

          const previous = existingMap.get(newItem.id);
          const bodyEqual = previous !== undefined && areAccountSettingsJsonValuesEqual(previous.body, newItem.body);
          if (!previous || !bodyEqual || !areFeedItemScalarsEqual(previous, newItem)) {
            if (previous?.repeatKey) idByRepeatKey.delete(previous.repeatKey);
            existingMap.set(newItem.id, previous && bodyEqual
              ? { ...newItem, body: previous.body }
              : newItem);
            changed = true;
          }
          if (newItem.repeatKey) idByRepeatKey.set(newItem.repeatKey, newItem.id);

          // Update head/tail cursors
          if (!head || newItem.counter > headCounter) {
            head = newItem.cursor;
            headCounter = newItem.counter;
          }
          if (!tail || newItem.counter < tailCounter) {
            tail = newItem.cursor;
            tailCounter = newItem.counter;
          }
        }

        // Sort by counter (desc - newest first)
        const updatedItems = changed
          ? [...existingMap.values()].sort((a, b) => b.counter - a.counter).slice(0, FEED_ITEMS_MAX_ENTRIES)
          : state.feedItems;
        const retainedItems = updatedItems.length === state.feedItems.length
          && updatedItems.every((item, index) => item === state.feedItems[index])
          ? state.feedItems
          : updatedItems;
        tail = retainedItems.length > 0
          ? retainedItems[retainedItems.length - 1]!.cursor
          : null;

        if (retainedItems === state.feedItems && head === state.feedHead && tail === state.feedTail && state.feedLoaded) {
          return state;
        }

        return {
          ...state,
          feedItems: retainedItems,
          feedHead: head,
          feedTail: tail,
          feedLoaded: true, // Mark as loaded after first fetch
        };
      }),
    clearFeed: () =>
      set((state) => {
        if (state.feedItems.length === 0 && state.feedHead === null && state.feedTail === null
          && !state.feedHasMore && !state.feedLoaded && !state.friendsLoaded) return state;
        return {
          ...state,
          feedItems: [],
          feedHead: null,
          feedTail: null,
          feedHasMore: false,
          feedLoaded: false, // Reset loading flag
          friendsLoaded: false, // Reset loading flag
        };
      }),
  };
}
