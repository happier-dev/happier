import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from './projection';

export const DECLARATION_MAP_KEYS = ['translationsByPluginId', 'sessionHeaderActionsById', 'searchProvidersById', 'mediaSourcesById',
    'hostedWebById', 'reactNativeBundlesById', 'surfacePlacementsById', 'openableContentViewersById', 'settingsGroupsById', 'settingsPagesById',
    'actionsById', 'voiceProvidersById', 'dragSourcesById', 'workItemsById', 'dropTargetsById',
    'atmospherePicturesById', 'themesById', 'soundsById', 'registrySourcesById', 'subjectKindsById', 'storeKindsById', 'backupDestinationsById', 'machineRecipesById', 'machineSetupPresetsById', 'notificationCategoriesById', 'skillsById', 'listExtensionsById', 'unknownEntriesById', 'inputTypesById',
    'composerControlsById', 'composerRegionsById', 'composerReferencesById'] as const;
export const UNION_MAP_KEYS = [...DECLARATION_MAP_KEYS, 'resourcesById', 'connectedAccountDescriptorsById', 'installedPackagesById'] as const;
export type UnionMapKey = typeof UNION_MAP_KEYS[number];
/** Typed fallback for the optional connected-account family; canonical frozen families win. */
const EMPTY_UNION_FAMILY: Readonly<Record<string, never>> = Object.freeze({});

export type PublishedPluginSlice = Readonly<{ model: PluginUiProjectionModel; entries: readonly unknown[] }>;
export type PublishedProjectionPluginIndex = Readonly<{ slices: Readonly<Record<string, PublishedPluginSlice>> }>;
const publishedProjectionPluginIndex = Symbol('pluginUiPublishedPluginIndex');
type ProjectionIndexProof = Readonly<{
    owner: PluginUiProjectionModel;
    index: PublishedProjectionPluginIndex;
    installedDeclaration?: PluginUiProjectionModel;
}>;

function readProjectionIndexProof(model: PluginUiProjectionModel | null): ProjectionIndexProof | null {
    const proof: unknown = model ? Object.getOwnPropertyDescriptor(model, publishedProjectionPluginIndex)?.value : null;
    // Only this publication owner creates the private immutable index. Copying
    // its descriptor to another snapshot must not turn that snapshot into proof.
    return proof && typeof proof === 'object' && !Array.isArray(proof) && 'owner' in proof && proof.owner === model && 'index' in proof
        ? proof as ProjectionIndexProof : null;
}

export function readPublishedProjectionPluginIndex(model: PluginUiProjectionModel | null): PublishedProjectionPluginIndex | null {
    return readProjectionIndexProof(model)?.index ?? null;
}

export function readPublishedInstalledProjectionDeclaration(model: PluginUiProjectionModel): PluginUiProjectionModel | undefined {
    return readProjectionIndexProof(model)?.installedDeclaration;
}

export function publishProjectionPluginIndex(model: PluginUiProjectionModel, index: PublishedProjectionPluginIndex,
    installedDeclaration?: PluginUiProjectionModel): PluginUiProjectionModel {
    const previous = readProjectionIndexProof(model);
    if (previous?.index === index && previous.installedDeclaration === installedDeclaration) return model;
    const owned = { ...model };
    const proof: ProjectionIndexProof = Object.freeze({ owner: owned, index,
        ...(installedDeclaration ? { installedDeclaration } : {}) });
    Object.defineProperty(owned, publishedProjectionPluginIndex, { value: proof });
    return Object.freeze(owned);
}

const EMPTY_DECLARATION_ENTRIES: readonly unknown[] = Object.freeze([]);

/** Attach exact packages to a projection whose other families already have a declaration index. */
export function publishProjectionWithInstalledPackages(model: PluginUiProjectionModel, declarationIndex: PublishedProjectionPluginIndex,
    installedDeclaration?: PluginUiProjectionModel): PluginUiProjectionModel {
    const packages = model.installedPackagesById;
    const ids = Object.keys(packages);
    if (ids.length === 0) return publishProjectionPluginIndex(model, declarationIndex, installedDeclaration);
    const slices = { ...declarationIndex.slices };
    Object.setPrototypeOf(slices, null);
    for (const id of ids) {
        const declaration = slices[id];
        const installedPackagesById = ids.length === 1 ? packages : Object.freeze({ [id]: packages[id]! });
        slices[id] = Object.freeze({
            model: Object.freeze({ ...(declaration?.model ?? EMPTY_PLUGIN_UI_PROJECTION), installedPackagesById }),
            entries: declaration?.entries ?? EMPTY_DECLARATION_ENTRIES,
        });
    }
    return publishProjectionPluginIndex(model, Object.freeze({ slices: Object.freeze(slices) }), installedDeclaration);
}

function entryPluginId(key: UnionMapKey, entryId: string, entry: unknown): string | null {
    if (key === 'installedPackagesById') return entryId;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !('pluginId' in entry)) return null;
    return typeof entry.pluginId === 'string' && entry.pluginId.trim().length > 0 ? entry.pluginId : null;
}

function isCanonicalEmptyFamily(key: UnionMapKey, map: Readonly<Record<string, unknown>> | undefined): boolean {
    return !map || map === EMPTY_PLUGIN_UI_PROJECTION[key] || map === EMPTY_UNION_FAMILY;
}

function collectDeclarationEntries(
    sliceModel: PluginUiProjectionModel,
    families: readonly (typeof DECLARATION_MAP_KEYS[number])[],
): unknown[] {
    const entries: unknown[] = [];
    for (let i = 0; i < families.length; i += 1) {
        const key = families[i]!;
        const map = sliceModel[key] as Readonly<Record<string, unknown>> | undefined;
        if (isCanonicalEmptyFamily(key, map)) continue;
        for (const entryId in map) {
            if (!Object.hasOwn(map, entryId)) continue;
            entries.push(map[entryId]);
        }
    }
    return entries;
}

function areFamilyMapsEqual(
    key: UnionMapKey,
    previousMap: Readonly<Record<string, unknown>> | undefined,
    nextMap: Readonly<Record<string, unknown>>,
    nextKeys: readonly string[],
): boolean {
    if (nextMap === previousMap) return true;
    if (!previousMap) return false;
    const oldKeys = Object.keys(previousMap);
    if (nextKeys.length !== oldKeys.length) return false;
    for (let i = 0; i < nextKeys.length; i += 1) {
        const entryId = nextKeys[i]!;
        if (!Object.hasOwn(previousMap, entryId) || previousMap[entryId] !== nextMap[entryId]) return false;
        if (key === 'atmospherePicturesById' && oldKeys[i] !== entryId) return false;
    }
    return true;
}

/**
 * Prepare a single plugin's published slice directly from its scoped slice model without
 * scanning sibling plugins in `previous.slices` or allocating a throwaway full index.
 */
export function prepareSinglePluginSlice(
    pluginId: string,
    sliceModel: PluginUiProjectionModel,
    previousSlice?: PublishedPluginSlice,
): PublishedPluginSlice | undefined {
    const maps: Partial<Record<UnionMapKey, Readonly<Record<string, unknown>>>> = {};
    let changed = !previousSlice;
    let hasAnyEntry = false;
    let declarationChanged = !previousSlice;

    for (let i = 0; i < UNION_MAP_KEYS.length; i += 1) {
        const key = UNION_MAP_KEYS[i]!;
        const canonicalEmpty = EMPTY_PLUGIN_UI_PROJECTION[key] ?? EMPTY_UNION_FAMILY;
        const rawSource = sliceModel[key] as Readonly<Record<string, unknown>> | undefined;
        const previousMap = previousSlice?.model[key] as Readonly<Record<string, unknown>> | undefined;

        let filtered: Record<string, unknown> | undefined;
        let filteredKeys: string[] | undefined;
        if (!isCanonicalEmptyFamily(key, rawSource)) {
            for (const entryId in rawSource) {
                if (!Object.hasOwn(rawSource, entryId)) continue;
                const entry = rawSource[entryId];
                if (entryPluginId(key, entryId, entry) !== pluginId) continue;
                if (!filtered) {
                    filtered = {};
                    filteredKeys = [];
                }
                if (entryId === '__proto__') {
                    Object.defineProperty(filtered, entryId, { value: entry, enumerable: true, configurable: true, writable: true });
                } else {
                    filtered[entryId] = entry;
                }
                filteredKeys!.push(entryId);
            }
        }

        if (filtered) {
            hasAnyEntry = true;
            if (!areFamilyMapsEqual(key, previousMap, filtered, filteredKeys!)) {
                maps[key] = Object.freeze(filtered);
                changed = true;
                if (i < DECLARATION_MAP_KEYS.length) declarationChanged = true;
            }
        } else if (previousSlice && previousMap !== canonicalEmpty) {
            if (previousMap && Object.keys(previousMap).length > 0) {
                maps[key] = canonicalEmpty;
                changed = true;
                if (i < DECLARATION_MAP_KEYS.length) declarationChanged = true;
            }
        }
    }

    if (!hasAnyEntry) return undefined;
    if (previousSlice && !changed) return previousSlice;

    const nextSliceModel = Object.freeze({
        ...(previousSlice?.model ?? EMPTY_PLUGIN_UI_PROJECTION),
        connectedAccountDescriptorsById: previousSlice?.model.connectedAccountDescriptorsById
            ?? EMPTY_PLUGIN_UI_PROJECTION.connectedAccountDescriptorsById ?? EMPTY_UNION_FAMILY,
        ...maps,
    }) as PluginUiProjectionModel;

    const previousEntries = previousSlice?.entries;
    if (previousEntries && !declarationChanged) {
        return Object.freeze({ model: nextSliceModel, entries: previousEntries });
    }
    const entries = collectDeclarationEntries(nextSliceModel, DECLARATION_MAP_KEYS);
    const retained = previousEntries && previousEntries.length === entries.length
        && entries.every((entry, index) => entry === previousEntries[index])
        ? previousEntries : (entries.length === 0 ? EMPTY_DECLARATION_ENTRIES : Object.freeze(entries));
    return Object.freeze({ model: nextSliceModel, entries: retained });
}

/** Index raw dictionary replacements once; stable families and plugin slices pass through. */
export function prepareProjectionPluginIndex(model: PluginUiProjectionModel, previous?: PublishedProjectionPluginIndex | null,
    previousModel?: PluginUiProjectionModel | null): PublishedProjectionPluginIndex {
    const changedFamilies: UnionMapKey[] = [];
    for (let i = 0; i < UNION_MAP_KEYS.length; i += 1) {
        const key = UNION_MAP_KEYS[i]!;
        if (!previousModel || model[key] !== previousModel[key]) changedFamilies.push(key);
    }
    const changedPluginIds = previous && previousModel ? new Set<string>() : null;
    if (changedPluginIds && previousModel) {
        for (let i = 0; i < changedFamilies.length; i += 1) {
            const key = changedFamilies[i]!;
            const before = (previousModel[key] ?? EMPTY_UNION_FAMILY) as Readonly<Record<string, unknown>>;
            const after = (model[key] ?? EMPTY_UNION_FAMILY) as Readonly<Record<string, unknown>>;
            if (!isCanonicalEmptyFamily(key, after)) {
                for (const id in after) {
                    if (!Object.hasOwn(after, id)) continue;
                    const entry = after[id];
                    // Picture insertion order is part of this family's public value.
                    // Its per-plugin order is reconciled below, even for equal rows.
                    if (key !== 'atmospherePicturesById' && Object.hasOwn(before, id) && before[id] === entry) continue;
                    const pluginId = entryPluginId(key, id, entry);
                    if (pluginId) changedPluginIds.add(pluginId);
                    const oldPluginId = entryPluginId(key, id, before[id]);
                    if (oldPluginId) changedPluginIds.add(oldPluginId);
                }
            }
            if (!isCanonicalEmptyFamily(key, before)) {
                for (const id in before) {
                    if (!Object.hasOwn(before, id) || Object.hasOwn(after, id)) continue;
                    const pluginId = entryPluginId(key, id, before[id]);
                    if (pluginId) changedPluginIds.add(pluginId);
                }
            }
        }
        if (changedPluginIds.size === 0) return previous!;
    }
    const groups = new Map<string, Partial<Record<UnionMapKey, Record<string, unknown>>>>();
    if (changedPluginIds) {
        for (const id of changedPluginIds) groups.set(id, {});
    }
    for (let i = 0; i < changedFamilies.length; i += 1) {
        const key = changedFamilies[i]!;
        const sourceMap = (model[key] ?? EMPTY_UNION_FAMILY) as Readonly<Record<string, unknown>>;
        if (isCanonicalEmptyFamily(key, sourceMap)) continue;
        for (const entryId in sourceMap) {
            if (!Object.hasOwn(sourceMap, entryId)) continue;
            const entry = sourceMap[entryId];
            const id = entryPluginId(key, entryId, entry);
            if (!id || (changedPluginIds && !changedPluginIds.has(id))) continue;
            let group = groups.get(id);
            if (!group) {
                group = {};
                groups.set(id, group);
            }
            let map = group[key];
            if (!map) {
                map = {};
                group[key] = map;
            }
            // Ordinary assignment has the same descriptor on a fresh dictionary;
            // __proto__ alone needs an own data property instead of its legacy setter.
            if (entryId === '__proto__') Object.defineProperty(map, entryId, { value: entry, enumerable: true, configurable: true, writable: true });
            else map[entryId] = entry;
        }
    }
    const slices: Record<string, PublishedPluginSlice> = changedPluginIds && previous ? { ...previous.slices } : {};
    Object.setPrototypeOf(slices, null);
    for (const [id, group] of groups) {
        const old = previous?.slices[id];
        const maps: Partial<Record<UnionMapKey, Readonly<Record<string, unknown>>>> = {};
        let changed = !old;
        // A first slice inherits every absent family from the canonical empty
        // model. Only supplied families need comparison or a fresh dictionary.
        const families = old ? changedFamilies : Object.keys(group) as UnionMapKey[];
        for (let i = 0; i < families.length; i += 1) {
            const key = families[i]!;
            const supplied = group[key];
            const map = supplied ?? (EMPTY_PLUGIN_UI_PROJECTION[key] ?? EMPTY_UNION_FAMILY);
            const previousMap = old?.model[key] as Readonly<Record<string, unknown>> | undefined;
            if (map === previousMap) continue;
            const keys = supplied ? Object.keys(map) : [];
            if (!areFamilyMapsEqual(key, previousMap, map as Readonly<Record<string, unknown>>, keys)) {
                maps[key] = supplied ? Object.freeze(map) : map;
                changed = true;
            }
        }
        if (old && !changed) {
            slices[id] = old;
            continue;
        }
        if (old && !UNION_MAP_KEYS.some(key => (maps[key] ?? old.model[key]) !== (EMPTY_PLUGIN_UI_PROJECTION[key] ?? EMPTY_UNION_FAMILY))) {
            delete slices[id];
            continue;
        }
        // Slices contain only plugin dictionaries. Global readiness/diagnostics
        // always come from the actual next root at the publication owner.
        const sliceModel = Object.freeze({ ...(old?.model ?? EMPTY_PLUGIN_UI_PROJECTION),
            connectedAccountDescriptorsById: old?.model.connectedAccountDescriptorsById
                ?? EMPTY_PLUGIN_UI_PROJECTION.connectedAccountDescriptorsById ?? EMPTY_UNION_FAMILY, ...maps }) as PluginUiProjectionModel;
        // A replica changes its installation facts while sharing the declaration vector.
        const previousEntries = old?.entries;
        if (previousEntries && !DECLARATION_MAP_KEYS.some(key => maps[key] !== undefined)) {
            slices[id] = Object.freeze({ model: sliceModel, entries: previousEntries });
            continue;
        }
        const entries = collectDeclarationEntries(
            sliceModel,
            old ? DECLARATION_MAP_KEYS : DECLARATION_MAP_KEYS.filter(key => group[key] !== undefined),
        );
        const retained = previousEntries && previousEntries.length === entries.length && entries.every((entry, index) => entry === previousEntries[index])
            ? previousEntries : (entries.length === 0 ? EMPTY_DECLARATION_ENTRIES : Object.freeze(entries));
        slices[id] = Object.freeze({ model: sliceModel, entries: retained });
    }
    if (previous) {
        const ids = Object.keys(slices);
        if (ids.length === Object.keys(previous.slices).length && ids.every(id => slices[id] === previous.slices[id])) return previous;
    }
    return Object.freeze({ slices: Object.freeze(slices) });
}

const singleModelSliceKeys = new WeakMap<PluginUiProjectionModel, ReadonlyMap<UnionMapKey, ReadonlySet<string>>>();

export function pluginSliceKeys(models: readonly (PluginUiProjectionModel | undefined | null)[]): ReadonlyMap<UnionMapKey, ReadonlySet<string>> {
    if (models.length === 1 && models[0]) {
        const cached = singleModelSliceKeys.get(models[0]);
        if (cached) return cached;
        const keys = new Map<UnionMapKey, ReadonlySet<string>>();
        const model = models[0];
        for (let i = 0; i < UNION_MAP_KEYS.length; i += 1) {
            const key = UNION_MAP_KEYS[i]!;
            const map = model[key] as Readonly<Record<string, unknown>> | undefined;
            if (isCanonicalEmptyFamily(key, map)) continue;
            const ids = Object.keys(map!);
            if (ids.length > 0) keys.set(key, new Set(ids));
        }
        singleModelSliceKeys.set(model, keys);
        return keys;
    }
    const keys = new Map<UnionMapKey, ReadonlySet<string>>();
    for (let i = 0; i < UNION_MAP_KEYS.length; i += 1) {
        const key = UNION_MAP_KEYS[i]!;
        let set: Set<string> | undefined;
        for (let j = 0; j < models.length; j += 1) {
            const map = models[j]?.[key] as Readonly<Record<string, unknown>> | undefined;
            if (isCanonicalEmptyFamily(key, map)) continue;
            for (const id in map) {
                if (!Object.hasOwn(map, id)) continue;
                if (!set) set = new Set<string>();
                set.add(id);
            }
        }
        if (set && set.size > 0) keys.set(key, set);
    }
    return keys;
}
