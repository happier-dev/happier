import type { ActionIdFamilyV1 } from '@happier-dev/protocol/actions/actionIds';
import { pluginActionIsInternalStep } from '@happier-dev/protocol/plugins/actions/internalStep';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { findActionSpec, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { resolveCredentialActionChoiceV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { mayRequirePresentUserForSomeInputsV1 } from '@happier-dev/protocol/actions/presentUserApprovalAuthority';

import { projectPluginActionSideEffectClass } from '@happier-dev/protocol/plugins/actions/readOnly';

import { resolveActionDescription, resolveActionTitle } from '@/text/actionTitles';

import { ACTION_SETTINGS_CATEGORY_SUBGROUPS, ACTION_SETTINGS_FAMILY_ORDER, resolveActionSettingsPlacement, type ActionSettingsFamily } from '../actionSettingsFamily';
import { buildActionSettingsSearchText, type ActionSettingsContributedAction, type ActionSettingsEntry } from '../buildActionSettingsEntries';
import { groupActionSettingsEntriesByFamily } from '../groupActionSettingsEntriesByFamily';
import type { TranslationKey } from '@/text';

/** What running the Action does, from the Action itself. A sensitive read still reads. */
export type ActionPickerEffect = 'reads' | 'changes';

export type ActionPickerItem = Readonly<{
    id: string;
    title: string;
    description: string | null;
    effect: ActionPickerEffect;
    risky: boolean;
    category: ActionPickerCategoryId;
    subgroup: string;
    /** Only the person can run it, in Happier: listed to say so, never counted or chosen. */
    personOnly?: true;
    /** Choosable, but some of its uses (by input) only the person can run in Happier. */
    someUsesInHappier?: true;
    /** The stored whole-family grant that covers it, when a selection holds one. */
    family: ActionIdFamilyV1 | null;
    /** Settings → Actions' own search text for it (id, name, description, callers), matched word by word. */
    keywords?: string;
}>;

/** Settings' categories, then one per plugin on the Machine the host chose. */
export type ActionPickerCategoryId = ActionSettingsFamily | `plugin:${string}`;

/** A category's items stand in subgroup order, so a subgroup's rows are always together. */
export type ActionPickerCategory = Readonly<{
    category: ActionPickerCategoryId;
    /** A plugin's own name; Settings' categories are translated. */
    title?: string;
    /** The installed plugin behind a plugin category, for its mark. */
    pluginId?: string;
    /**
     * Sections the Settings owner splits a category into (Resources · reading / changing), keyed by the items' subgroup:
     * each draws its own heading and description, and may end with links to Actions of other categories.
     */
    parts?: Readonly<Record<string, ActionPickerCategoryPart>>;
    items: readonly ActionPickerItem[];
}>;

export type ActionPickerCategoryPart = Readonly<{
    titleKey: TranslationKey;
    descriptionKey?: TranslationKey;
    relatedIds?: readonly string[];
    relatedSubtitleKey?: TranslationKey;
}>;

/** One host's eligible Actions in Settings' categories and order. Built once per set of Actions, never per keystroke. */
export type ActionPickerCatalog = Readonly<{
    categories: readonly ActionPickerCategory[];
    byId: ReadonlyMap<string, ActionPickerItem>;
    idsByFamily: ReadonlyMap<ActionIdFamilyV1, readonly string[]>;
}>;

/**
 * The host passes the Actions its callers can reach; whether each can be chosen is the credential admission owner's
 * answer (`resolveCredentialActionChoiceV1`), the same for a key, an assistant and a profile. Person-only ones stand after
 * the others in their category, to say so. A credential host (`credential`) also leaves out what every key holds by other
 * means; a profile decides for Sessions and Workflows too, where nothing else holds them. `keep` lists Actions the draft
 * already names, which stay choosable so they can be taken out.
 */
export function buildActionPickerCatalog(specs: readonly ActionSpec[], plugins: readonly ActionPickerCategory[] = [],
    options: Readonly<{ keep?: ReadonlySet<string>; credential?: boolean }> = {}): ActionPickerCatalog {
    const keep = options.keep ?? new Set<string>();
    const credential = options.credential ?? true;
    const itemsByCategory = new Map<ActionSettingsFamily, ActionPickerItem[]>();
    for (const spec of specs) {
        const choice = resolveCredentialActionChoiceV1(spec);
        if (choice === 'implicit' && credential && !keep.has(spec.id)) continue;
        const { category, subgroup, protocolFamily } = resolveActionSettingsPlacement(spec.id);
        const item: ActionPickerItem = {
            ...describeEffect(spec, undefined),
            id: spec.id, title: resolveActionTitle(spec.id, spec), description: resolveActionDescription(spec), category, subgroup, family: protocolFamily,
            ...(choice === 'person_only' && !keep.has(spec.id) ? { personOnly: true as const }
                : mayRequirePresentUserForSomeInputsV1(spec) ? { someUsesInHappier: true as const } : {}),
        };
        push(itemsByCategory, category, item);
    }
    const categories = ACTION_SETTINGS_FAMILY_ORDER.flatMap<ActionPickerCategory>((category) => {
        const items = itemsByCategory.get(category);
        return items ? [{ category, items: sortCategoryItems(category, items) }] : [];
    });
    return indexCatalog([...categories, ...plugins]);
}

/**
 * Settings → Actions on the Account (`manage`): every row the Account page lists (built-in, the chosen Machine's plugin
 * Actions and resource permissions, and settings kept for Actions this app no longer lists), grouped by the Settings
 * owner (`groupActionSettingsEntriesByFamily`), its split sections and related links included. Nothing is chosen here,
 * so no Action is person-only or held by other means. A search also finds a row by where it can be called.
 */
export function buildActionPickerManageCatalog(entries: readonly ActionSettingsEntry[], contributed: readonly ActionSettingsContributedAction[],
    pluginTitles: ReadonlyMap<string, string>, translate: (key: TranslationKey) => string): ActionPickerCatalog {
    // A resource permission has no declaration of its own effect, so it reads as a change.
    const declared = new Map(contributed.flatMap((action) => action.resource ? []
        : [[formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.localId }) as string, action] as const]));
    const sections = groupActionSettingsEntriesByFamily(entries, pluginTitles);
    const sectionsPerFamily = new Map<ActionSettingsFamily, number>();
    for (const section of sections) {
        if (section.pluginId === undefined) sectionsPerFamily.set(section.family, (sectionsPerFamily.get(section.family) ?? 0) + 1);
    }
    const categories: ActionPickerCategory[] = [];
    for (const section of sections) {
        const { pluginId } = section;
        const category: ActionPickerCategoryId = pluginId !== undefined ? `plugin:${pluginId}` : section.family;
        const split = pluginId === undefined && (sectionsPerFamily.get(section.family) ?? 0) > 1;
        const items = section.entries.map((entry): ActionPickerItem => {
            const placement = resolveActionSettingsPlacement(entry.actionId);
            return {
                ...describeEffect(entry.kind === 'host' ? findActionSpec(entry.actionId) : undefined, declared.get(entry.actionId)?.contributedAction),
                id: entry.actionId, title: entry.title, description: entry.description, category,
                subgroup: split ? section.key : pluginId !== undefined ? '' : placement.subgroup, family: placement.protocolFamily,
                keywords: buildActionSettingsSearchText({ actionId: entry.actionId, title: entry.title, description: entry.description,
                    targetDefinitions: entry.targets.map((target) => target.definition), translate }),
            };
        });
        const part = split ? { [section.key]: { titleKey: section.titleKey, ...(section.descriptionKey ? { descriptionKey: section.descriptionKey } : {}),
            ...(section.relatedActionIds ? { relatedIds: section.relatedActionIds, relatedSubtitleKey: section.relatedSubtitleKey } : {}) } } : null;
        const previous = categories.at(-1);
        if (split && previous?.category === category) {
            categories[categories.length - 1] = { ...previous, items: [...previous.items, ...items], parts: { ...previous.parts, ...part } };
        } else {
            categories.push({
                category, items: split || pluginId !== undefined ? items : sortCategoryItems(section.family, items),
                ...(pluginId !== undefined ? { title: section.title ?? pluginId, pluginId } : {}), ...(part ? { parts: part } : {}),
            });
        }
    }
    return indexCatalog(categories);
}

/** The chosen Machine's plugin Actions, one category per plugin. Only an Action its plugin declares read-only reads. */
export function buildActionPickerPluginCategories(
    actions: readonly ActionSettingsContributedAction[],
    pluginTitles: ReadonlyMap<string, string>,
): readonly ActionPickerCategory[] {
    const byPlugin = new Map<string, ActionPickerItem[]>();
    for (const action of actions) {
        if (action.resource || pluginActionIsInternalStep(action.surfaces)) continue;
        push(byPlugin, action.pluginId, {
            ...describeEffect(undefined, action.contributedAction),
            id: formatQualifiedPluginActionId({ pluginId: action.pluginId, localId: action.localId }),
            title: action.title, description: action.description,
            category: `plugin:${action.pluginId}`, subgroup: '', family: null,
        });
    }
    return [...byPlugin].map(([pluginId, items]): ActionPickerCategory => ({
        category: `plugin:${pluginId}`, title: pluginTitles.get(pluginId) ?? pluginId, pluginId,
        items: items.sort((left, right) => left.title.localeCompare(right.title)),
    })).sort((left, right) => left.title!.localeCompare(right.title!));
}

const isReadSideEffect = (value: ActionSpec['sideEffectClass'] | undefined) => value === 'read' || value === 'none';

/** What an Action does and whether it is risky: from its spec, else the same side-effect class discovery and Read only read for a plugin's. */
function describeEffect(spec: ActionSpec | undefined, declaration: ActionSettingsContributedAction['contributedAction'] | undefined):
    Pick<ActionPickerItem, 'effect' | 'risky'> {
    return {
        effect: isReadSideEffect(spec ? spec.sideEffectClass : projectPluginActionSideEffectClass(declaration ?? {})) ? 'reads' : 'changes',
        risky: spec ? spec.safety === 'danger' : declaration?.dangerLevel === 'destructive',
    };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
    const list = map.get(key);
    if (list) list.push(value); else map.set(key, [value]);
}

/** A category's rows in Settings' subgroup order, person-only ones after the others, otherwise in the order they came. */
function sortCategoryItems(category: ActionSettingsFamily, items: readonly ActionPickerItem[]): ActionPickerItem[] {
    const order: readonly string[] = ACTION_SETTINGS_CATEGORY_SUBGROUPS[category];
    return [...items].sort((left, right) => Number(left.personOnly === true) - Number(right.personOnly === true)
        || order.indexOf(left.subgroup) - order.indexOf(right.subgroup) || left.title.localeCompare(right.title));
}

/** The one index every catalog keeps: items by id, and the ids each whole family covers (person-only ones never). */
function indexCatalog(categories: readonly ActionPickerCategory[]): ActionPickerCatalog {
    const byId = new Map<string, ActionPickerItem>();
    const idsByFamily = new Map<ActionIdFamilyV1, string[]>();
    for (const group of categories) {
        for (const item of group.items) {
            byId.set(item.id, item);
            if (item.family && !item.personOnly && !group.category.startsWith('plugin:')) push(idsByFamily, item.family, item.id);
        }
    }
    return Object.freeze({ categories, byId, idsByFamily });
}
