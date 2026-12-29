import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from './projection';

export const DECLARATION_MAP_KEYS = ['translationsByPluginId', 'sessionHeaderActionsById', 'sessionInfoSectionsById', 'searchProvidersById', 'mediaSourcesById',
    'hostedWebById', 'reactNativeBundlesById', 'surfacePlacementsById', 'openableContentViewersById', 'settingsGroupsById', 'settingsPagesById',
    'actionsById', 'voiceProvidersById', 'dragSourcesById', 'workItemsById', 'dropTargetsById',
    'atmospherePicturesById', 'themesById', 'soundsById', 'registrySourcesById', 'subjectKindsById', 'storeKindsById', 'backupDestinationsById', 'machineRecipesById', 'machineSetupPresetsById', 'notificationCategoriesById', 'skillsById', 'listExtensionsById', 'unknownEntriesById', 'inputTypesById',
    'composerControlsById', 'composerRegionsById', 'composerReferencesById'] as const;
export const UNION_MAP_KEYS = [...DECLARATION_MAP_KEYS, 'resourcesById', 'connectedAccountDescriptorsById', 'accountProviderParsersById', 'installedPackagesById'] as const;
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

const sliceCountByIndex = new WeakMap<PublishedProjectionPluginIndex, number>();

function createPublishedProjectionPluginIndex(
    slices: Record<string, PublishedPluginSlice>,
    sliceCount?: number,
): PublishedProjectionPluginIndex {
    const index: PublishedProjectionPluginIndex = Object.freeze({ slices: Object.freeze(slices) });
    if (sliceCount !== undefined) sliceCountByIndex.set(index, sliceCount);
    return index;
}

function readSliceCount(index: PublishedProjectionPluginIndex): number {
    const cached = sliceCountByIndex.get(index);
    if (cached !== undefined) return cached;
    const count = countOwnKeys(index.slices);
    sliceCountByIndex.set(index, count);
    return count;
}

/**
 * Attach the private publication proof directly onto a freshly constructed mutable model
 * and freeze it once (eliminating a redundant full-model clone + double Object.freeze).
 */
export function publishOwnedProjectionPluginIndex(
    owned: PluginUiProjectionModel,
    index: PublishedProjectionPluginIndex,
    installedDeclaration?: PluginUiProjectionModel,
): PluginUiProjectionModel {
    const proof: ProjectionIndexProof = Object.freeze({
        owner: owned,
        index,
        ...(installedDeclaration ? { installedDeclaration } : {}),
    });
    Object.defineProperty(owned, publishedProjectionPluginIndex, { value: proof });
    return Object.freeze(owned);
}

export function publishProjectionPluginIndex(model: PluginUiProjectionModel, index: PublishedProjectionPluginIndex,
    installedDeclaration?: PluginUiProjectionModel): PluginUiProjectionModel {
    const previous = readProjectionIndexProof(model);
    if (previous?.index === index && previous.installedDeclaration === installedDeclaration) return model;
    return publishOwnedProjectionPluginIndex({ ...model } as PluginUiProjectionModel, index, installedDeclaration);
}

const EMPTY_DECLARATION_ENTRIES: readonly unknown[] = Object.freeze([]);
const COLD_SLICE_MODEL_BASE = Object.freeze({
    ...EMPTY_PLUGIN_UI_PROJECTION,
    connectedAccountDescriptorsById: EMPTY_PLUGIN_UI_PROJECTION.connectedAccountDescriptorsById ?? EMPTY_UNION_FAMILY,
    accountProviderParsersById: EMPTY_PLUGIN_UI_PROJECTION.accountProviderParsersById ?? EMPTY_UNION_FAMILY,
});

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

function isNonBlankString(value: unknown): value is string {
    if (typeof value !== 'string' || value.length === 0) return false;
    if (value.charCodeAt(0) > 32 && value.charCodeAt(value.length - 1) > 32) return true;
    return value.trim().length > 0;
}

function entryPluginId(key: UnionMapKey, entryId: string, entry: unknown): string | null {
    if (key === 'installedPackagesById') return entryId;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !('pluginId' in entry)) return null;
    return isNonBlankString(entry.pluginId) ? entry.pluginId : null;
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

function hasOwnEntries(map: Readonly<Record<string, unknown>> | undefined): boolean {
    if (!map) return false;
    for (const key in map) {
        if (Object.hasOwn(map, key)) return true;
    }
    return false;
}

function countOwnKeys(map: Readonly<Record<string, unknown>>): number {
    let count = 0;
    for (const key in map) {
        if (Object.hasOwn(map, key)) count += 1;
    }
    return count;
}

function areFamilyMapsEqual(
    key: UnionMapKey,
    previousMap: Readonly<Record<string, unknown>> | undefined,
    nextMap: Readonly<Record<string, unknown>>,
    nextKeys: readonly string[],
): boolean {
    if (nextMap === previousMap) return true;
    if (!previousMap) return false;
    if (key === 'atmospherePicturesById') {
        const oldKeys = Object.keys(previousMap);
        if (nextKeys.length !== oldKeys.length) return false;
        for (let i = 0; i < nextKeys.length; i += 1) {
            const entryId = nextKeys[i]!;
            if (oldKeys[i] !== entryId || previousMap[entryId] !== nextMap[entryId]) return false;
        }
        return true;
    }
    let oldCount = 0;
    for (const entryId in previousMap) {
        if (!Object.hasOwn(previousMap, entryId)) continue;
        oldCount += 1;
        if (oldCount > nextKeys.length || !Object.hasOwn(nextMap, entryId) || previousMap[entryId] !== nextMap[entryId]) {
            return false;
        }
    }
    return oldCount === nextKeys.length;
}

function areFamilyMapsEqualDirect(
    key: UnionMapKey,
    previousMap: Readonly<Record<string, unknown>> | undefined,
    nextMap: Readonly<Record<string, unknown>>,
    nextCount: number,
): boolean {
    if (nextMap === previousMap) return true;
    if (!previousMap) return false;
    if (key === 'atmospherePicturesById') {
        const nextKeys = Object.keys(nextMap);
        return areFamilyMapsEqual(key, previousMap, nextMap, nextKeys);
    }
    let oldCount = 0;
    for (const entryId in previousMap) {
        if (!Object.hasOwn(previousMap, entryId)) continue;
        oldCount += 1;
        if (oldCount > nextCount || !Object.hasOwn(nextMap, entryId) || previousMap[entryId] !== nextMap[entryId]) {
            return false;
        }
    }
    return oldCount === nextCount;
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
    if (previousSlice && sliceModel === previousSlice.model) return previousSlice;
    const maps: Partial<Record<UnionMapKey, Readonly<Record<string, unknown>>>> = {};
    let changed = !previousSlice;
    let hasAnyEntry = false;
    let declarationChanged = !previousSlice;

    for (let i = 0; i < UNION_MAP_KEYS.length; i += 1) {
        const key = UNION_MAP_KEYS[i]!;
        const canonicalEmpty = EMPTY_PLUGIN_UI_PROJECTION[key] ?? EMPTY_UNION_FAMILY;
        const rawSource = sliceModel[key] as Readonly<Record<string, unknown>> | undefined;
        const previousMap = previousSlice?.model[key] as Readonly<Record<string, unknown>> | undefined;

        if (previousSlice && rawSource === previousMap) {
            if (!isCanonicalEmptyFamily(key, rawSource) && hasOwnEntries(rawSource)) {
                hasAnyEntry = true;
            }
            continue;
        }

        let matchedCount = 0;
        let hasForeignEntry = false;
        let filtered: Record<string, unknown> | undefined;
        const sourceFrozen = !isCanonicalEmptyFamily(key, rawSource) && Object.isFrozen(rawSource);
        if (!isCanonicalEmptyFamily(key, rawSource)) {
            for (const entryId in rawSource) {
                if (!Object.hasOwn(rawSource, entryId)) continue;
                const entry = rawSource[entryId];
                if (entryPluginId(key, entryId, entry) === pluginId) {
                    matchedCount += 1;
                    if (!sourceFrozen) {
                        if (!filtered) filtered = {};
                        if (entryId === '__proto__') {
                            Object.defineProperty(filtered, entryId, { value: entry, enumerable: true, configurable: true, writable: true });
                        } else {
                            filtered[entryId] = entry;
                        }
                    }
                } else {
                    hasForeignEntry = true;
                }
            }
        }

        if (matchedCount > 0) {
            hasAnyEntry = true;
            if (!hasForeignEntry && sourceFrozen) {
                if (!areFamilyMapsEqualDirect(key, previousMap, rawSource!, matchedCount)) {
                    maps[key] = rawSource!;
                    changed = true;
                    if (i < DECLARATION_MAP_KEYS.length) declarationChanged = true;
                }
            } else {
                if (!filtered) {
                    filtered = {};
                    for (const entryId in rawSource!) {
                        if (!Object.hasOwn(rawSource!, entryId)) continue;
                        const entry = rawSource![entryId];
                        if (entryPluginId(key, entryId, entry) !== pluginId) continue;
                        if (entryId === '__proto__') {
                            Object.defineProperty(filtered, entryId, { value: entry, enumerable: true, configurable: true, writable: true });
                        } else {
                            filtered[entryId] = entry;
                        }
                    }
                }
                if (!areFamilyMapsEqualDirect(key, previousMap, filtered, matchedCount)) {
                    maps[key] = Object.freeze(filtered);
                    changed = true;
                    if (i < DECLARATION_MAP_KEYS.length) declarationChanged = true;
                }
            }
        } else if (previousSlice && previousMap !== canonicalEmpty) {
            if (hasOwnEntries(previousMap)) {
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
        accountProviderParsersById: previousSlice?.model.accountProviderParsersById
            ?? EMPTY_PLUGIN_UI_PROJECTION.accountProviderParsersById ?? EMPTY_UNION_FAMILY,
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

const EMPTY_PLUGIN_FAMILY_GROUP: ReadonlyMap<string, Readonly<Record<string, unknown>>> = new Map();
const preparedIndexByModel = new WeakMap<PluginUiProjectionModel, PublishedProjectionPluginIndex>();
const declarationFamilyByPluginCache = new WeakMap<Readonly<Record<string, unknown>>, ReadonlyMap<string, Readonly<Record<string, unknown>>>>();
const installedPackagesByPluginCache = new WeakMap<Readonly<Record<string, unknown>>, ReadonlyMap<string, Readonly<Record<string, unknown>>>>();

function readFamilyGroupCache(key: UnionMapKey): WeakMap<Readonly<Record<string, unknown>>, ReadonlyMap<string, Readonly<Record<string, unknown>>>> {
    return key === 'installedPackagesById' ? installedPackagesByPluginCache : declarationFamilyByPluginCache;
}

function readGroupedFamilyEntries(
    key: UnionMapKey,
    sourceMap: Readonly<Record<string, unknown>> | undefined,
): Readonly<{ grouped: ReadonlyMap<string, Readonly<Record<string, unknown>>>; immutable: boolean }> {
    if (isCanonicalEmptyFamily(key, sourceMap)) {
        return { grouped: EMPTY_PLUGIN_FAMILY_GROUP, immutable: true };
    }
    const map = sourceMap!;
    const cache = readFamilyGroupCache(key);
    const mapFrozen = Object.isFrozen(map);
    if (mapFrozen) {
        const cached = cache.get(map);
        if (cached) return { grouped: cached, immutable: true };
    }
    const grouped = new Map<string, Record<string, unknown>>();
    // For installedPackagesById, entryPluginId returns the own property key (`entryId`) without reading
    // the entry object, so a frozen map alone guarantees immutable plugin grouping even when entry records
    // are plain objects (as produced by availability/reader.ts).
    const keyOnlyGrouping = key === 'installedPackagesById';
    let allEntriesImmutable = mapFrozen;
    for (const entryId in map) {
        if (!Object.hasOwn(map, entryId)) continue;
        const entry = map[entryId];
        if (!keyOnlyGrouping && allEntriesImmutable && entry !== null && typeof entry === 'object' && !Object.isFrozen(entry)) {
            allEntriesImmutable = false;
        }
        const id = entryPluginId(key, entryId, entry);
        if (!id) continue;
        let pluginMap = grouped.get(id);
        if (!pluginMap) {
            pluginMap = {};
            grouped.set(id, pluginMap);
        }
        // Ordinary assignment has the same descriptor on a fresh dictionary;
        // __proto__ alone needs an own data property instead of its legacy setter.
        if (entryId === '__proto__') Object.defineProperty(pluginMap, entryId, { value: entry, enumerable: true, configurable: true, writable: true });
        else pluginMap[entryId] = entry;
    }
    if (grouped.size === 0) {
        if (allEntriesImmutable) cache.set(map, EMPTY_PLUGIN_FAMILY_GROUP);
        return { grouped: EMPTY_PLUGIN_FAMILY_GROUP, immutable: allEntriesImmutable };
    }
    for (const pluginMap of grouped.values()) {
        Object.freeze(pluginMap);
    }
    if (allEntriesImmutable) {
        cache.set(map, grouped);
    }
    return { grouped, immutable: allEntriesImmutable };
}

function collectScopedFamilyEntries(
    key: UnionMapKey,
    sourceMap: Readonly<Record<string, unknown>>,
    targetPluginIds: ReadonlySet<string>,
    groups: Map<string, Partial<Record<UnionMapKey, Readonly<Record<string, unknown>>>>>,
): void {
    const cache = readFamilyGroupCache(key);
    if (Object.isFrozen(sourceMap)) {
        const cached = cache.get(sourceMap);
        if (cached) {
            for (const id of targetPluginIds) {
                const pluginMap = cached.get(id);
                if (pluginMap) groups.get(id)![key] = pluginMap;
            }
            return;
        }
    }
    const scoped = new Map<string, Record<string, unknown>>();
    if (key === 'installedPackagesById') {
        for (const id of targetPluginIds) {
            if (!Object.hasOwn(sourceMap, id)) continue;
            const entry = sourceMap[id];
            const pluginMap: Record<string, unknown> = {};
            if (id === '__proto__') Object.defineProperty(pluginMap, id, { value: entry, enumerable: true, configurable: true, writable: true });
            else pluginMap[id] = entry;
            groups.get(id)![key] = Object.freeze(pluginMap);
        }
        return;
    }
    for (const entryId in sourceMap) {
        if (!Object.hasOwn(sourceMap, entryId)) continue;
        const entry = sourceMap[entryId];
        const id = entryPluginId(key, entryId, entry);
        if (!id || !targetPluginIds.has(id)) continue;
        let pluginMap = scoped.get(id);
        if (!pluginMap) {
            pluginMap = {};
            scoped.set(id, pluginMap);
        }
        if (entryId === '__proto__') Object.defineProperty(pluginMap, entryId, { value: entry, enumerable: true, configurable: true, writable: true });
        else pluginMap[entryId] = entry;
    }
    for (const [id, pluginMap] of scoped) {
        groups.get(id)![key] = Object.freeze(pluginMap);
    }
}

function areSlicesStructurallyEqual(previousSlice: PublishedPluginSlice, candidateSlice: PublishedPluginSlice): boolean {
    if (previousSlice === candidateSlice) return true;
    const prevModel = previousSlice.model;
    const nextModel = candidateSlice.model;
    for (let i = 0; i < UNION_MAP_KEYS.length; i += 1) {
        const key = UNION_MAP_KEYS[i]!;
        const prevMap = (prevModel[key] ?? EMPTY_UNION_FAMILY) as Readonly<Record<string, unknown>>;
        const nextMap = (nextModel[key] ?? EMPTY_UNION_FAMILY) as Readonly<Record<string, unknown>>;
        if (prevMap === nextMap) continue;
        if (!areFamilyMapsEqualDirect(key, prevMap, nextMap, countOwnKeys(nextMap))) return false;
    }
    return true;
}

/** Index raw dictionary replacements once; stable families and plugin slices pass through. */
export function prepareProjectionPluginIndex(model: PluginUiProjectionModel, previous?: PublishedProjectionPluginIndex | null,
    previousModel?: PluginUiProjectionModel | null): PublishedProjectionPluginIndex {
    if (previous && previousModel === model) return previous;
    const published = readPublishedProjectionPluginIndex(model);
    if (!previous) {
        if (published) return published;
        const cached = preparedIndexByModel.get(model);
        if (cached) return cached;
    } else {
        const cached = published ?? preparedIndexByModel.get(model);
        if (cached) {
            if (cached === previous) return previous;
            const prevCount = readSliceCount(previous);
            let cachedCount = 0;
            let allRetained = true;
            const slices: Record<string, PublishedPluginSlice> = {};
            Object.setPrototypeOf(slices, null);
            for (const id in cached.slices) {
                cachedCount += 1;
                const nextSlice = cached.slices[id]!;
                const oldSlice = previous.slices[id];
                if (oldSlice === nextSlice || (oldSlice && areSlicesStructurallyEqual(oldSlice, nextSlice))) {
                    slices[id] = oldSlice;
                } else {
                    slices[id] = nextSlice;
                    allRetained = false;
                }
            }
            if (cachedCount !== prevCount) allRetained = false;
            return allRetained ? previous : createPublishedProjectionPluginIndex(slices, cachedCount);
        }
    }
    const changedFamilies: UnionMapKey[] = [];
    for (let i = 0; i < UNION_MAP_KEYS.length; i += 1) {
        const key = UNION_MAP_KEYS[i]!;
        // A prior raw model can precede its first index. It has no slices to reuse.
        if (!previous || !previousModel || model[key] !== previousModel[key]) changedFamilies.push(key);
    }
    if (previous && previousModel && changedFamilies.length === 0) return previous;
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
    const useScopedCollection = changedPluginIds !== null
        && previous !== null && previous !== undefined
        && changedPluginIds.size * 2 < readSliceCount(previous);
    const groups = new Map<string, Partial<Record<UnionMapKey, Readonly<Record<string, unknown>>>>>();
    if (changedPluginIds) {
        for (const id of changedPluginIds) groups.set(id, {});
    }
    let allFamiliesImmutable = Object.isFrozen(model) && changedFamilies.length === UNION_MAP_KEYS.length && !useScopedCollection;
    for (let i = 0; i < changedFamilies.length; i += 1) {
        const key = changedFamilies[i]!;
        const sourceMap = (model[key] ?? EMPTY_UNION_FAMILY) as Readonly<Record<string, unknown>>;
        if (isCanonicalEmptyFamily(key, sourceMap)) continue;
        if (useScopedCollection) {
            // Incremental update: collect only the changed plugin(s)' entries instead of grouping and
            // freezing dictionaries for all ~70 plugins only to discard the unchanged ones.
            collectScopedFamilyEntries(key, sourceMap, changedPluginIds!, groups);
            continue;
        }
        const { grouped, immutable } = readGroupedFamilyEntries(key, sourceMap);
        if (!immutable) allFamiliesImmutable = false;
        if (changedPluginIds) {
            for (const id of changedPluginIds) {
                const pluginMap = grouped.get(id);
                if (pluginMap) groups.get(id)![key] = pluginMap;
            }
        } else {
            for (const [id, pluginMap] of grouped) {
                let group = groups.get(id);
                if (!group) {
                    group = {};
                    groups.set(id, group);
                }
                group[key] = pluginMap;
            }
        }
    }
    const slices: Record<string, PublishedPluginSlice> = changedPluginIds && previous ? { ...previous.slices } : {};
    Object.setPrototypeOf(slices, null);
    for (const [id, group] of groups) {
        const old = previous?.slices[id];
        if (!old) {
            // Cold first-slice build: every supplied family in `group` is already grouped and frozen;
            // skip per-family Object.keys, areFamilyMapsEqual, duplicate maps copy, and .filter() arrays.
            const sliceModel = Object.freeze({ ...COLD_SLICE_MODEL_BASE, ...group }) as PluginUiProjectionModel;
            let entries: unknown[] | null = null;
            for (let i = 0; i < DECLARATION_MAP_KEYS.length; i += 1) {
                const map = group[DECLARATION_MAP_KEYS[i]!];
                if (!map) continue;
                for (const entryId in map) {
                    if (!Object.hasOwn(map, entryId)) continue;
                    (entries ??= []).push(map[entryId]);
                }
            }
            slices[id] = Object.freeze({
                model: sliceModel,
                entries: entries === null ? EMPTY_DECLARATION_ENTRIES : Object.freeze(entries),
            });
            continue;
        }
        const maps: Partial<Record<UnionMapKey, Readonly<Record<string, unknown>>>> = {};
        let changed = false;
        for (let i = 0; i < changedFamilies.length; i += 1) {
            const key = changedFamilies[i]!;
            const supplied = group[key];
            const map = supplied ?? (EMPTY_PLUGIN_UI_PROJECTION[key] ?? EMPTY_UNION_FAMILY);
            const previousMap = old.model[key] as Readonly<Record<string, unknown>> | undefined;
            if (map === previousMap) continue;
            const keys = supplied ? Object.keys(map) : [];
            if (!areFamilyMapsEqual(key, previousMap, map as Readonly<Record<string, unknown>>, keys)) {
                maps[key] = map;
                changed = true;
            }
        }
        if (!changed) {
            slices[id] = old;
            continue;
        }
        if (!UNION_MAP_KEYS.some(key => (maps[key] ?? old.model[key]) !== (EMPTY_PLUGIN_UI_PROJECTION[key] ?? EMPTY_UNION_FAMILY))) {
            delete slices[id];
            continue;
        }
        // Slices contain only plugin dictionaries. Global readiness/diagnostics
        // always come from the actual next root at the publication owner.
        const sliceModel = Object.freeze({ ...old.model,
            accountProviderParsersById: old.model.accountProviderParsersById
                ?? EMPTY_PLUGIN_UI_PROJECTION.accountProviderParsersById ?? EMPTY_UNION_FAMILY,
            connectedAccountDescriptorsById: old.model.connectedAccountDescriptorsById
                ?? EMPTY_PLUGIN_UI_PROJECTION.connectedAccountDescriptorsById ?? EMPTY_UNION_FAMILY, ...maps }) as PluginUiProjectionModel;
        // A replica changes its installation facts while sharing the declaration vector.
        const previousEntries = old.entries;
        if (previousEntries && !DECLARATION_MAP_KEYS.some(key => maps[key] !== undefined)) {
            slices[id] = Object.freeze({ model: sliceModel, entries: previousEntries });
            continue;
        }
        const entries = collectDeclarationEntries(sliceModel, DECLARATION_MAP_KEYS);
        const retained = previousEntries && previousEntries.length === entries.length && entries.every((entry, index) => entry === previousEntries[index])
            ? previousEntries : (entries.length === 0 ? EMPTY_DECLARATION_ENTRIES : Object.freeze(entries));
        slices[id] = Object.freeze({ model: sliceModel, entries: retained });
    }
    let result: PublishedProjectionPluginIndex;
    if (previous) {
        const prevCount = readSliceCount(previous);
        let nextCount = 0;
        let sameAll = true;
        for (const id in slices) {
            nextCount += 1;
            if (sameAll && slices[id] !== previous.slices[id]) sameAll = false;
        }
        result = sameAll && nextCount === prevCount
            ? previous : createPublishedProjectionPluginIndex(slices, nextCount);
    } else {
        result = createPublishedProjectionPluginIndex(slices);
    }
    if (Object.isFrozen(model) && (allFamiliesImmutable || UNION_MAP_KEYS.every(key => {
        const map = model[key] as Readonly<Record<string, unknown>> | undefined;
        return isCanonicalEmptyFamily(key, map) || (Object.isFrozen(map) && readFamilyGroupCache(key).has(map!));
    }))) {
        preparedIndexByModel.set(model, result);
    }
    return result;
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
