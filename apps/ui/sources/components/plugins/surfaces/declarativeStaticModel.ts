import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { NormalizedPluginCollectionUiQueryDescriptorV1 } from '@happier-dev/protocol/plugins/data/collectionUiQueryWireV1';
import {
    PluginDeclarativeProjectedModelV1Schema,
    type PluginDeclarativeProjectedQualifiedReferenceV1,
} from '@happier-dev/protocol/plugins/contributions/ui/declarativeProjectedModelV1';
import type { PluginDeclarativeSettingsInventoryEntryV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDocument';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';

export type DeclarativeStaticRecord = Readonly<Record<string, unknown>>;

export type AdmittedDeclarativeAction = Readonly<{
    identity: PluginContributionIdentityV1;
    qualifiedId: string;
    enabled: boolean;
    title?: string;
    icon?: string;
}>;

export type AdmittedDeclarativeDestination = Readonly<{
    identity: PluginContributionIdentityV1;
    qualifiedId: string;
}>;

export type AdmittedDeclarativeSetting = Readonly<{
    inventory: PluginDeclarativeSettingsInventoryEntryV1;
    setting: DeclarativeStaticRecord;
}>;

export type AdmittedDeclarativeStaticModel = Readonly<{
    dragSources: ReadonlyMap<string, AdmittedDeclarativeDestination & Readonly<{ referenceSchema: PluginJsonSchemaV2 }>>;
    dropTargets: ReadonlyMap<string, AdmittedDeclarativeDestination>;
    model: DeclarativeStaticRecord;
    root: DeclarativeStaticRecord;
    occurrenceId?: string;
    qualifiedId: string;
    actions: ReadonlyMap<string, AdmittedDeclarativeAction>;
    destinations: ReadonlyMap<string, AdmittedDeclarativeDestination>;
    settingsById: ReadonlyMap<string, AdmittedDeclarativeSetting>;
    settingsByQualifiedId: ReadonlyMap<string, AdmittedDeclarativeSetting>;
    settings: readonly PluginDeclarativeSettingsInventoryEntryV1[];
    uiQueries: ReadonlyMap<string, NormalizedPluginCollectionUiQueryDescriptorV1>;
}>;

function record(value: unknown): DeclarativeStaticRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as DeclarativeStaticRecord
        : null;
}

export function declarativeCollectionUiQueryKey(collectionId: string, uiQueryId: string): string {
    return `${collectionId}\u0000${uiQueryId}`;
}

function admitParsedQualifiedReference(input: Readonly<{
    value: PluginDeclarativeProjectedQualifiedReferenceV1;
    pluginId?: string;
    occurrenceId?: string;
}>): AdmittedDeclarativeDestination | null {
    const { identity, qualifiedId, occurrenceId } = input.value;
    if (
        (input.pluginId !== undefined && identity.pluginId !== input.pluginId)
        || occurrenceId !== input.occurrenceId
        || qualifiedId !== buildQualifiedPluginContributionKey(identity)
    ) {
        return null;
    }
    return Object.freeze({ identity, qualifiedId });
}

const frozenAdmittedModelCache = new WeakMap<object, Map<string, AdmittedDeclarativeStaticModel | null>>();

function isDeepFrozenCandidate(model: unknown): model is object {
    if (!model || typeof model !== 'object' || Array.isArray(model) || !Object.isFrozen(model)) {
        return false;
    }
    const candidate = model as Record<string, unknown>;
    const inventory = candidate.declarativeInventory;
    const root = candidate.root;
    return inventory !== null
        && typeof inventory === 'object'
        && Object.isFrozen(inventory)
        && root !== null
        && typeof root === 'object'
        && Object.isFrozen(root);
}

/**
 * The one immutable UI admission view over the daemon's static declarative
 * projection. This is a value decoder, never a registry: callers retain no
 * authority outside the exact model/occurrenceId supplied here.
 */
export function admitDeclarativeStaticModel(input: Readonly<{
    model: unknown;
    expectedPluginId: string;
}>): AdmittedDeclarativeStaticModel | null {
    const cacheable = isDeepFrozenCandidate(input.model);
    if (cacheable) {
        const byPlugin = frozenAdmittedModelCache.get(input.model);
        if (byPlugin?.has(input.expectedPluginId)) {
            return byPlugin.get(input.expectedPluginId) ?? null;
        }
    }

    const remember = (result: AdmittedDeclarativeStaticModel | null): AdmittedDeclarativeStaticModel | null => {
        if (cacheable) {
            let byPlugin = frozenAdmittedModelCache.get(input.model);
            if (!byPlugin) {
                byPlugin = new Map<string, AdmittedDeclarativeStaticModel | null>();
                frozenAdmittedModelCache.set(input.model, byPlugin);
            }
            byPlugin.set(input.expectedPluginId, result);
        }
        return result;
    };

    // Structural admission belongs to the one strict Protocol-owned projected
    // model contract — the same schema the daemon wire enforces. This UI
    // admission keeps only the relational/currentness checks that own the
    // mounted plugin/occurrenceId/Settings lifetimes.
    const structural = PluginDeclarativeProjectedModelV1Schema.safeParse(input.model);
    if (!structural.success) return remember(null);
    const data = structural.data;
    const { identity, occurrenceId } = { identity: data.identity, occurrenceId: data.identity.occurrenceId };
    if (
        data.visible !== true
        || identity.pluginId !== input.expectedPluginId
        || identity.qualifiedId !== buildQualifiedPluginContributionKey(identity)
    ) {
        return remember(null);
    }

    const model = data as unknown as DeclarativeStaticRecord;
    const root = data.root as unknown as DeclarativeStaticRecord;
    const inventory = data.declarativeInventory;

    const dragSources = new Map<string, AdmittedDeclarativeDestination & Readonly<{ referenceSchema: PluginJsonSchemaV2 }>>();
    const dropTargets = new Map<string, AdmittedDeclarativeDestination>();
    for (const entry of inventory.dragSources ?? []) {
        const reference = admitParsedQualifiedReference({ value: entry, pluginId: input.expectedPluginId, occurrenceId });
        if (!reference || dragSources.has(reference.qualifiedId)) return remember(null);
        dragSources.set(reference.qualifiedId, Object.freeze({ ...reference, referenceSchema: entry.referenceSchema }));
    }
    for (const entry of inventory.dropTargets ?? []) {
        const reference = admitParsedQualifiedReference({ value: entry, pluginId: input.expectedPluginId, occurrenceId });
        if (!reference || dropTargets.has(reference.qualifiedId)) return remember(null);
        dropTargets.set(reference.qualifiedId, reference);
    }

    const actions = new Map<string, AdmittedDeclarativeAction>();
    const destinations = new Map<string, AdmittedDeclarativeDestination>();
    const settingsById = new Map<string, AdmittedDeclarativeSetting>();
    const settingsByQualifiedId = new Map<string, AdmittedDeclarativeSetting>();
    const settings: PluginDeclarativeSettingsInventoryEntryV1[] = [];
    const uiQueries = new Map<string, NormalizedPluginCollectionUiQueryDescriptorV1>();

    for (let i = 0; i < inventory.actions.length; i += 1) {
        const entry = inventory.actions[i]!;
        const reference = admitParsedQualifiedReference({ value: entry, pluginId: input.expectedPluginId, occurrenceId });
        if (!reference || actions.has(reference.qualifiedId)) return remember(null);
        actions.set(reference.qualifiedId, Object.freeze({
            ...reference,
            enabled: entry.enabled === true,
            ...(entry.title !== undefined ? { title: entry.title } : {}),
            ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
        }));
    }

    for (let i = 0; i < inventory.destinations.length; i += 1) {
        const entry = inventory.destinations[i]!;
        const reference = admitParsedQualifiedReference({ value: entry, occurrenceId });
        if (!reference || destinations.has(reference.qualifiedId)) return remember(null);
        destinations.set(reference.qualifiedId, reference);
    }

    for (let i = 0; i < inventory.settings.length; i += 1) {
        const entry = inventory.settings[i]!;
        const setting = entry.setting;
        const descriptor = setting.descriptor;
        if (
            entry.pluginId !== input.expectedPluginId
            || setting.id !== entry.id
            || setting.qualifiedId !== entry.qualifiedId
            || !sameStrictJsonValue(descriptor.schema, entry.schema)
            || (descriptor.secret === true) !== entry.secret
            || settingsById.has(entry.id)
            || settingsByQualifiedId.has(entry.qualifiedId)
        ) {
            return remember(null);
        }
        const inventoryEntry: PluginDeclarativeSettingsInventoryEntryV1 = {
            pluginId: entry.pluginId,
            id: entry.id,
            qualifiedId: entry.qualifiedId,
            schema: entry.schema,
            secret: entry.secret,
        };
        const admitted = Object.freeze({
            inventory: inventoryEntry,
            setting: setting as unknown as DeclarativeStaticRecord,
        });
        settings.push(inventoryEntry);
        settingsById.set(entry.id, admitted);
        settingsByQualifiedId.set(entry.qualifiedId, admitted);
    }

    for (let i = 0; i < inventory.uiQueries.length; i += 1) {
        const query = inventory.uiQueries[i]!;
        if (query.collection.pluginId !== input.expectedPluginId) return remember(null);
        const key = declarativeCollectionUiQueryKey(query.collection.collectionId, query.id);
        if (uiQueries.has(key)) return remember(null);
        uiQueries.set(key, query);
    }

    const pendingNodes: unknown[] = [data.root];
    while (pendingNodes.length > 0) {
        const node = record(pendingNodes.pop());
        if (!node) return remember(null);
        if (node.kind === 'dragSource' || node.kind === 'dropTarget') {
            const refValue = (node.kind === 'dragSource' ? node.source : node.target) as PluginDeclarativeProjectedQualifiedReferenceV1;
            const reference = admitParsedQualifiedReference({ value: refValue, pluginId: input.expectedPluginId, occurrenceId });
            if (!reference || !(node.kind === 'dragSource' ? dragSources : dropTargets).has(reference.qualifiedId)) return remember(null);
        }
        if (node.kind === 'field') {
            const nodeSetting = record(node.setting);
            const nodeSettingId = typeof nodeSetting?.id === 'string' && nodeSetting.id.length > 0 ? nodeSetting.id : null;
            const nodeSettingQualifiedId = typeof nodeSetting?.qualifiedId === 'string' && nodeSetting.qualifiedId.length > 0
                ? nodeSetting.qualifiedId
                : null;
            const admitted = nodeSettingQualifiedId
                ? settingsByQualifiedId.get(nodeSettingQualifiedId)
                : undefined;
            if (
                !nodeSetting
                || !nodeSettingId
                || !admitted
                || admitted.inventory.id !== nodeSettingId
                || (nodeSetting !== admitted.setting && !sameStrictJsonValue(nodeSetting, admitted.setting))
            ) {
                return remember(null);
            }
        }
        if (Array.isArray(node.children)) pendingNodes.push(...node.children);
        if (node.kind === 'targetedSurface' && Object.hasOwn(node, 'fallback')) {
            pendingNodes.push(node.fallback);
        }
    }

    return remember(Object.freeze({
        model,
        root,
        occurrenceId,
        qualifiedId: identity.qualifiedId,
        actions,
        destinations,
        settingsById,
        settingsByQualifiedId,
        settings: Object.freeze(settings),
        uiQueries,
        dragSources,
        dropTargets,
    }));
}
