import type { ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { resolveActionTitle } from '@/text/actionTitles';

import { ACTION_SETTINGS_CATEGORY_SUBGROUPS, ACTION_SETTINGS_FAMILY_ORDER, resolveActionSettingsPlacement, type ActionSettingsFamily } from '../actionSettingsFamily';
import { describeActionForSettings } from '../describeActionForSettings';

/** What running the Action does, from the Action itself. A sensitive read still reads. */
export type ActionPickerEffect = 'reads' | 'changes';

export type ActionPickerItem = Readonly<{
    id: string;
    title: string;
    description: string;
    effect: ActionPickerEffect;
    risky: boolean;
    category: ActionSettingsFamily;
    subgroup: string;
    /** The stored whole-family grant that covers it, when a selection holds one. */
    family: ActionIdFamilyV1 | null;
}>;

/** A category's items stand in subgroup order, so a subgroup's rows are always together. */
export type ActionPickerCategory = Readonly<{ category: ActionSettingsFamily; items: readonly ActionPickerItem[] }>;

/** One host's eligible Actions in Settings' categories and order. Built once per set of Actions, never per keystroke. */
export type ActionPickerCatalog = Readonly<{
    categories: readonly ActionPickerCategory[];
    byId: ReadonlyMap<string, ActionPickerItem>;
    idsByFamily: ReadonlyMap<ActionIdFamilyV1, readonly string[]>;
}>;

export function buildActionPickerCatalog(specs: readonly ActionSpec[]): ActionPickerCatalog {
    const itemsByCategory = new Map<ActionSettingsFamily, ActionPickerItem[]>();
    const byId = new Map<string, ActionPickerItem>();
    const idsByFamily = new Map<ActionIdFamilyV1, string[]>();
    for (const spec of specs) {
        const { category, subgroup, protocolFamily } = resolveActionSettingsPlacement(spec.id);
        const item: ActionPickerItem = {
            id: spec.id,
            title: resolveActionTitle(spec.id, spec),
            description: describeActionForSettings(spec),
            effect: spec.sideEffectClass === 'read' || spec.sideEffectClass === 'none' ? 'reads' : 'changes',
            risky: spec.safety === 'danger',
            category,
            subgroup,
            family: protocolFamily,
        };
        byId.set(item.id, item);
        const items = itemsByCategory.get(category);
        if (items) items.push(item); else itemsByCategory.set(category, [item]);
        if (protocolFamily) {
            const ids = idsByFamily.get(protocolFamily);
            if (ids) ids.push(item.id); else idsByFamily.set(protocolFamily, [item.id]);
        }
    }
    const categories = ACTION_SETTINGS_FAMILY_ORDER.flatMap<ActionPickerCategory>((category) => {
        const items = itemsByCategory.get(category);
        if (!items) return [];
        const order: readonly string[] = ACTION_SETTINGS_CATEGORY_SUBGROUPS[category];
        items.sort((left, right) => order.indexOf(left.subgroup) - order.indexOf(right.subgroup) || left.title.localeCompare(right.title));
        return [{ category, items }];
    });
    return Object.freeze({ categories, byId, idsByFamily });
}
