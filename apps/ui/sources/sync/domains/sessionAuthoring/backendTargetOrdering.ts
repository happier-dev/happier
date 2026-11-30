import { FavoriteBackendTargetKeysV1Schema } from './favoriteBackendTargets';

// Favorites and ordering share the same stable target-key validation and stable rank sort.
export { sortItemsByFavoriteTargetKey as sortItemsByBackendTargetKeyOrder } from './favoriteBackendTargets';
export const BackendOrderTargetKeysV1Schema = FavoriteBackendTargetKeysV1Schema;

/** Replace the moved subset's slots, retaining keys absent from this settings surface. */
export function mergeBackendTargetKeyOrder(orderKeys: readonly string[], reorderedKeys: readonly string[]): string[] {
    const existing = BackendOrderTargetKeysV1Schema.parse(orderKeys);
    const reordered = BackendOrderTargetKeysV1Schema.parse(reorderedKeys);
    const moved = new Set(reordered);
    let index = 0;
    const next = existing.map((key) => moved.has(key) ? reordered[index++]! : key);
    return [...next, ...reordered.slice(index)];
}
