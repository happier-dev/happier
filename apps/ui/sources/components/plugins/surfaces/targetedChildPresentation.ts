/**
 * What a mounted parent surface shows for one targeted child (`TargetedSurface`), decided once for the declarative and
 * the React/RNW paths. It carries the inventory it mounts with, so each path only picks its own fallback value and
 * re-derives nothing (round-10 P3 #3):
 * - `mount`: the parent's targeted inventory is ready; the child mounts through `inventory`.
 * - `pending`: the parent has a mounted target whose inventory is still being read, so the host draws its own loading
 *   state. The wait ends with the read: it becomes `mount` or, when the read fails, `fallback`.
 * - `fallback`: the child cannot be presented (an embedded mount has no inventory, there is no mounted target, or the
 *   read failed), so the caller's fallback shows.
 *
 * Delta check 37: a cold deep link showed the caller's "unavailable" fallback for a frame while the inventory was only
 * pending.
 */
export type TargetedChildPresentation<TInventory> =
    | Readonly<{ kind: 'mount'; inventory: TInventory }>
    | Readonly<{ kind: 'pending' }>
    | Readonly<{ kind: 'fallback' }>;

const PENDING = Object.freeze({ kind: 'pending' as const });
const FALLBACK = Object.freeze({ kind: 'fallback' as const });

export function resolveTargetedChildPresentation<TInventory>(input: Readonly<{
    /** The parent is itself an embedded (B) mount: V1 has one embedded level, so it has no inventory of its own. */
    embedded: boolean;
    /** The parent has a mounted target whose inventory the host reads. */
    inventoryRequired: boolean;
    /** That target's exact inventory, once it is in hand. */
    inventory: TInventory | null;
    /** The inventory read failed. */
    readFailed: boolean;
}>): TargetedChildPresentation<TInventory> {
    if (input.embedded || !input.inventoryRequired) return FALLBACK;
    if (input.inventory !== null) return Object.freeze({ kind: 'mount' as const, inventory: input.inventory });
    return input.readFailed ? FALLBACK : PENDING;
}
