import { describe, expect, it } from 'vitest';
import { getActionSpec, listActionSpecsForSurface } from '@happier-dev/protocol/actions/actionSpecs';

import { readApiTokenGrantActionCatalog } from '../../apiTokens/grant/apiTokenGrantCatalog';
import { actionPicker as englishActionPicker } from '@/text/translations/features/actionPicker.en';
import { ACTION_SETTINGS_CATEGORY_SUBGROUPS, resolveActionSettingsPlacement } from '../actionSettingsFamily';
import { buildActionPickerCatalog } from './actionPickerCatalog';
import { removeActionFamily, resolveSelectedActionIds, setActionIdsSelected, toggleActionId } from './actionPickerSelection';

describe('the token grant host of the Action picker', () => {
    const catalog = readApiTokenGrantActionCatalog();

    it('lists each eligible Action once, in the category Settings puts it in', () => {
        const listed = catalog.categories.flatMap((group) => group.items.map((item) => [item.id, group.category] as const));
        expect(new Set(listed.map(([id]) => id)).size).toBe(listed.length);
        expect(listed.length).toBe(catalog.byId.size);
        for (const [id, category] of listed) expect(resolveActionSettingsPlacement(id as never).category).toBe(category);
    });

    it('names every smaller heading it can draw', () => {
        const titles = englishActionPicker.actionPicker.subgroups as Readonly<Record<string, Readonly<Record<string, string>>>>;
        for (const [category, subgroups] of Object.entries(ACTION_SETTINGS_CATEGORY_SUBGROUPS)) {
            if (subgroups.length < 2) continue;
            for (const subgroup of subgroups) expect(titles[category]?.[subgroup], `${category}.${subgroup}`).toBeTruthy();
        }
    });

    it('never offers a decision or a person-only Action: the token could not use it', () => {
        const eligible = new Set(catalog.byId.keys());
        expect(eligible.has('approval.request.decide')).toBe(false);
        const personOnly = listActionSpecsForSurface('api').find((spec) => spec.requiredAuthority === 'present_user' && !eligible.has(spec.id));
        expect(personOnly).toBeTruthy();
        expect(eligible.has('session.list')).toBe(true);
    });

    it('shows the person-facing description, and the title where an Action has no text', () => {
        const spec = getActionSpec('artifact.folders.list');
        const personDescription = 'Browse your library folders.';
        const withDistinctDescriptions = buildActionPickerCatalog([{
            ...spec,
            description: 'List folders and their identifiers.',
            inputHints: { description: personDescription, fields: [] },
        }]);
        expect(withDistinctDescriptions.byId.get(spec.id)?.description).toBe(personDescription);
        const { description: _description, inputHints: _inputHints, ...withoutCopy } = getActionSpec('secrets.list');
        expect(buildActionPickerCatalog([withoutCopy]).byId.get('secrets.list')?.description).toBe(withoutCopy.title);
    });
});

describe('a picker selection', () => {
    const catalog = readApiTokenGrantActionCatalog();
    const [family, familyIds] = [...catalog.idsByFamily].find(([, ids]) => ids.length > 2)!;
    const other = [...catalog.byId.values()].find((item) => item.family !== family)!;

    it('keeps a stored whole family through every other gesture', () => {
        const items = [...familyIds.map((id) => catalog.byId.get(id)!), other];
        const added = setActionIdsSelected({ families: [family], ids: [] }, items, true);
        expect(added).toEqual({ families: [family], ids: [other.id] });
        expect(resolveSelectedActionIds(added, catalog)).toEqual(new Set([...familyIds, other.id]));
        expect(setActionIdsSelected(added, items, false)).toEqual({ families: [family], ids: [] });
        expect(removeActionFamily(added, family)).toEqual({ families: [], ids: [other.id] });
    });

    it('returns the same draft when a gesture changes nothing, so nothing is written or redrawn', () => {
        const selection = toggleActionId({ families: [], ids: [] }, other.id);
        expect(setActionIdsSelected(selection, [other], true)).toBe(selection);
    });
});
