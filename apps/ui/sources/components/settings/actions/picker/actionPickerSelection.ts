import type { ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';

import type { ActionPickerCatalog, ActionPickerItem } from './actionPickerCatalog';

/**
 * The Actions one draft names. A stored whole-family grant also covers Actions added to that family later; every
 * gesture in the picker adds the exact Actions shown today, so a family is only ever kept or removed here.
 */
export type ActionPickerSelection = Readonly<{
    families: readonly ActionIdFamilyV1[];
    ids: readonly string[];
    /** What the person chose for a selected Action here. One without a choice keeps the host's answer (`resolveMode`). */
    modes?: Readonly<Record<string, ActionPickerMode>>;
}>;

export type ActionPickerMode = 'ask_first' | 'allowed';

export function isCoveredByFamily(selection: ActionPickerSelection, item: ActionPickerItem): boolean {
    return item.family !== null && selection.families.includes(item.family);
}

/** Every selected id this client lists, family-covered ones included. */
export function resolveSelectedActionIds(selection: ActionPickerSelection, catalog: ActionPickerCatalog): ReadonlySet<string> {
    const selected = new Set(selection.ids);
    for (const family of selection.families) {
        for (const id of catalog.idsByFamily.get(family) ?? []) selected.add(id);
    }
    return selected;
}

export function toggleActionId(selection: ActionPickerSelection, id: string): ActionPickerSelection {
    return { ...selection, ids: selection.ids.includes(id) ? selection.ids.filter((entry) => entry !== id) : [...selection.ids, id] };
}

/** One gesture over several Actions. Those a kept family already covers stay with it. */
export function setActionIdsSelected(selection: ActionPickerSelection, items: readonly ActionPickerItem[], selected: boolean): ActionPickerSelection {
    const ids = new Set(selection.ids);
    for (const item of items) {
        if (isCoveredByFamily(selection, item)) continue;
        if (selected) ids.add(item.id); else ids.delete(item.id);
    }
    if (ids.size === selection.ids.length) return selection;
    return { ...selection, ids: [...ids] };
}

export function removeActionFamily(selection: ActionPickerSelection, family: ActionIdFamilyV1): ActionPickerSelection {
    return { ...selection, families: selection.families.filter((entry) => entry !== family) };
}
