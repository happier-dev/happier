import { describe, expect, it } from 'vitest';
import { getActionSpec, listActionSpecsForSurface } from '@happier-dev/protocol/actions/actionSpecs';

import { buildApiTokenGrantActionCatalog, readApiTokenGrantActionCatalog } from '../../apiTokens/grant/apiTokenGrantCatalog';
import { actionPicker as englishActionPicker } from '@/text/translations/features/actionPicker.en';
import { ACTION_SETTINGS_CATEGORY_SUBGROUPS, resolveActionSettingsPlacement } from '../actionSettingsFamily';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import type { ActionSettingsContributedAction } from '../buildActionSettingsEntries';
import { resolveCredentialActionChoiceV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { buildApprovalProfilePickerCatalog, readOnlyProfileActionIds } from '../profile/addApprovalProfileActions';
import { buildActionPickerCatalog, buildActionPickerManageCatalog, buildActionPickerPluginCategories } from './actionPickerCatalog';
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
        const eligible = new Set([...catalog.byId.values()].filter((item) => !item.personOnly).map((item) => item.id));
        expect(eligible.has('approval.request.decide')).toBe(false);
        const personOnly = listActionSpecsForSurface('api').find((spec) => spec.requiredAuthority === 'present_user' && !eligible.has(spec.id));
        expect(personOnly).toBeTruthy();
        expect(catalog.byId.get(personOnly!.id)?.personOnly).toBe(true);
        expect(eligible.has('session.list')).toBe(true);
    });

    it('shows authored presentation copy and omits the subtitle when only tool copy exists', () => {
        const spec = getActionSpec('artifact.folders.list');
        const withDistinctDescriptions = buildActionPickerCatalog([{
            ...spec,
            description: 'List folders and their identifiers.',
            inputHints: { description: 'Find folders for an Action call.', fields: [] },
        }]);
        expect(withDistinctDescriptions.byId.get(spec.id)?.description).toBeNull();
        const command = getActionSpec('machines.command.run');
        expect(buildActionPickerCatalog([command]).byId.get(command.id)?.description).toBeTruthy();
    });
});

describe('one rule for what can be chosen', () => {
    it('a key and a profile agree on a person-only Action and an ordinary one, and the profile can still take out one it names', () => {
        const key = readApiTokenGrantActionCatalog();
        const profile = buildApprovalProfilePickerCatalog({ id: 'p', name: 'P', unlistedDefault: 'off' }, [], new Map());
        const personOnly = listActionSpecsForSurface('api').find((spec) => resolveCredentialActionChoiceV1(spec) === 'person_only'
            && Object.entries(spec.surfaces).some(([surface, on]) => on && surface !== 'ui' && surface !== 'api'))!;
        expect(personOnly).toBeTruthy();
        for (const catalog of [key, profile]) {
            expect(catalog.byId.get(personOnly.id)?.personOnly).toBe(true);
            expect(catalog.byId.get('session.list')?.personOnly).toBeUndefined();
        }
        expect(key.byId.has('approval.request.decide')).toBe(false);
        const named = buildApprovalProfilePickerCatalog({ id: 'p', name: 'P', unlistedDefault: 'off', actions: { [personOnly.id]: {} } }, [], new Map());
        expect(named.byId.get(personOnly.id)?.personOnly).toBeUndefined();
    });

    it('keeps an Action that needs the person only for some inputs choosable, and says so', () => {
        const message = readApiTokenGrantActionCatalog().byId.get('session.message.send');
        expect(message?.personOnly).toBeUndefined();
        expect(message?.someUsesInHappier).toBe(true);
        expect(readApiTokenGrantActionCatalog().byId.get('session.list')?.someUsesInHappier).toBeUndefined();
    });

    it('never offers a reaction to a key: the admission owner keeps them to the person’s own press', () => {
        for (const id of ['discussion.reaction.mutate', 'session.message.reaction.mutate']) {
            const item = readApiTokenGrantActionCatalog().byId.get(id);
            expect(item === undefined || item.personOnly === true, id).toBe(true);
        }
    });

    it('leaves discovery and approval answers to a key’s other means, but lets a profile name them', () => {
        const profile = buildApprovalProfilePickerCatalog({ id: 'p', name: 'P', unlistedDefault: 'off' }, [], new Map());
        expect(readApiTokenGrantActionCatalog().byId.has('session.permission.respond')).toBe(false);
        expect(profile.byId.get('session.permission.respond')?.personOnly).toBeUndefined();
        expect(profile.byId.has('session.permission.respond')).toBe(true);
        expect(readOnlyProfileActionIds()).toContain('action.spec.search');
    });

    it('labels a plugin Action Reads only when its declaration says it only reads, as discovery and Read only do', () => {
        const action = (contributedAction: ActionSettingsContributedAction['contributedAction']): ActionSettingsContributedAction => ({
            pluginId: 'acme.tools', localId: 'thing', title: 'Thing', description: null, icon: null, surfaces: ['mcp'], contributedAction });
        const effect = (contributedAction: ActionSettingsContributedAction['contributedAction']) =>
            buildActionPickerPluginCategories([action(contributedAction)], new Map())[0]!.items[0]!.effect;
        expect(effect({ dangerLevel: 'safe', readOnly: true })).toBe('reads');
        expect(effect({ dangerLevel: 'safe', readOnly: { op: 'eq', path: 'mode', value: 'read' } })).toBe('changes');
        expect(effect({ dangerLevel: 'writesLocal' })).toBe('changes');
    });
});

describe('the Account page’s list', () => {
    it('lists every Settings row, a person-only Action included, in Settings’ categories, and nothing is held back', async () => {
        const { buildActionSettingsEntries } = await import('../buildActionSettingsEntries');
        const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
        const entries = buildActionSettingsEntries({ query: '', settings: normalizeActionsSettingsV1({ v: 1 }),
            availability: { executionRunsEnabled: true, memorySearchEnabled: true, voiceEnabled: true, sessionHandoffEnabled: true, voiceShareDeviceInventory: true },
            translate: (key: string) => key });
        const catalog = buildActionPickerManageCatalog(entries, [], new Map(), (key) => key);
        const expectedIds = entries.map((entry) => entry.actionId);
        const listedIds = catalog.categories.flatMap((group) => group.items.map((item) => item.id));
        expect(new Set(listedIds)).toEqual(new Set(expectedIds));
        expect(listedIds.filter((id, index) => listedIds.indexOf(id) !== index)).toEqual([]);
        const personOnly = entries.find((entry) => entry.kind === 'host' && resolveCredentialActionChoiceV1(getActionSpec(entry.actionId as never)) === 'person_only')!;
        expect(catalog.byId.get(personOnly.actionId)?.personOnly).toBeUndefined();
        for (const [id, item] of catalog.byId) expect(item.category).toBe(resolveActionSettingsPlacement(id as never).category);
        // The Settings owner's split sections stay, each with its own heading, and the changing one keeps its related Actions.
        const resources = catalog.categories.find((group) => group.category === 'resources')!;
        expect(Object.values(resources.parts ?? {}).map((part) => part.titleKey)).toEqual([
            'settingsActions.families.resources.reading.title', 'settingsActions.families.resources.changing.title']);
        expect(Object.values(resources.parts!).flatMap((part) => part.relatedIds ?? [])).toEqual(['session.stop', 'scm.worktree.remove']);
    });
});

describe('an Action added to a group later', () => {
    it('is selected by a stored whole group, and by nothing else', () => {
        const specs = listActionSpecsForSurface('api');
        const full = buildActionPickerCatalog(specs);
        const [family, ids] = [...full.idsByFamily].find(([, members]) => members.length > 1)!;
        const later = ids.at(-1)!;
        // The catalog as an older app built it, before that Action existed.
        const before = buildActionPickerCatalog(specs.filter((spec) => spec.id !== later));
        const stored = { families: [family], ids: [ids[0]!] };
        expect(resolveSelectedActionIds(stored, before).has(later)).toBe(false);
        expect(resolveSelectedActionIds(stored, full).has(later)).toBe(true);
        expect(resolveSelectedActionIds({ families: [], ids: [ids[0]!] }, full).has(later)).toBe(false);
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

describe('plugin Actions in a catalog', () => {
    const action = (localId: string, extra: Partial<ActionSettingsContributedAction> = {}): ActionSettingsContributedAction => ({
        pluginId: 'acme.linear', localId, title: localId, description: null, icon: null, surfaces: ['mcp'], ...extra });

    it('stand under their plugin, and read only where the plugin says so', () => {
        const [linear] = buildActionPickerPluginCategories([
            action('list', { contributedAction: { dangerLevel: 'safe', readOnly: true } }),
            action('create', { contributedAction: { dangerLevel: 'writesRemote' } }),
            action('wipe', { contributedAction: { dangerLevel: 'destructive' } }),
            action('logo', { resource: true }),
        ], new Map([['acme.linear', 'Linear']]));
        expect(linear!.title).toBe('Linear');
        expect(linear!.items.map(({ effect, risky, title }) => [title, effect, risky])).toEqual([
            ['create', 'changes', false], ['list', 'reads', false], ['wipe', 'changes', true]]);
        expect(parseQualifiedPluginActionId(linear!.items[0]!.id)).toEqual({ pluginId: 'acme.linear', localId: 'create' });
    });

    it('offers plugin Actions only to the API key or assistant audience that can call them', () => {
        const actions = [action('assistant-list'), action('api-list', { surfaces: ['api'] }), action('panel', { surfaces: ['ui'] })];
        const api = buildApiTokenGrantActionCatalog(actions, new Map(), 'api');
        const mcp = buildApiTokenGrantActionCatalog(actions, new Map(), 'mcp');
        expect(api.categories.find(({ category }) => category === 'plugin:acme.linear')?.items.map(({ title }) => title))
            .toEqual(['api-list']);
        expect(mcp.categories.find(({ category }) => category === 'plugin:acme.linear')?.items.map(({ title }) => title))
            .toEqual(['assistant-list']);
    });
});
