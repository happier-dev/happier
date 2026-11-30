import {
  createPersistentUiState,
  usePersistentUiStateValue,
} from './persistentUiState';

/** Where a comment on an item with an external side goes: the item's private Happier thread, or its source. */
export type ItemCommentAudience = 'internal' | 'external';

// Any other stored value reads as the default; this is a remembered choice, not a fact anything relies on.
const state = createPersistentUiState<ItemCommentAudience>(
  'item-comment-audience-v1',
  (value) => (value === 'internal' ? 'internal' : 'external'),
);

/**
 * The person's last choice for one item, on this device (per-item last-used state, never a setting). An item
 * nobody chose for yet starts on its source, as its comment box always has.
 */
export function useItemCommentAudience(key: string): ItemCommentAudience {
  return usePersistentUiStateValue(state, key) ?? 'external';
}

/** Written only when the person picks a side. */
export function writeItemCommentAudience(
  key: string,
  audience: ItemCommentAudience,
): void {
  state.set(key, audience);
}
