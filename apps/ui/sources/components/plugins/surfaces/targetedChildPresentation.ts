/**
 * What a mounted parent surface shows for one targeted child (`TargetedSurface`), decided once for the declarative and
 * the React/RNW paths:
 * - `mount`: the parent's targeted inventory is ready, so the child mounts through it.
 * - `pending`: the parent has a mounted target whose inventory is still being read, so the host draws its own loading
 *   state. The wait ends with the read: it becomes `mount` or, when the read fails, `fallback`.
 * - `fallback`: the child cannot be presented (an embedded mount has no inventory, there is no mounted target, or the
 *   read failed), so the caller's fallback shows.
 *
 * Delta check 37: a cold deep link showed the caller's "unavailable" fallback for a frame while the inventory was only
 * pending.
 */
export type TargetedChildPresentation = 'mount' | 'pending' | 'fallback';

export function resolveTargetedChildPresentation(
  input: Readonly<{
    /** The parent is itself an embedded (B) mount: V1 has one embedded level, so it has no inventory of its own. */
    embedded: boolean;
    /** The parent has a mounted target whose inventory the host reads. */
    inventoryRequired: boolean;
    /** The exact inventory for that target is in hand. */
    inventoryReady: boolean;
    /** The inventory read failed. */
    readFailed: boolean;
  }>,
): TargetedChildPresentation {
  if (input.embedded || !input.inventoryRequired) return 'fallback';
  if (input.inventoryReady) return 'mount';
  return input.readFailed ? 'fallback' : 'pending';
}
