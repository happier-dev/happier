import { z } from 'zod/mini';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ProviderConnectionDisplaySnapshotV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import type { ProviderBoundModelRef, SessionModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import {
    createFavoriteModelSelection,
    favoriteModelRefIdentityKey,
    FavoriteModelRefSchema,
    FavoriteModelSelectionV1Schema,
    isFavoriteModelRefSelectable,
    type FavoriteModelPresentationV1,
    type FavoriteModelRef,
} from '@happier-dev/protocol/providers/modelFavoritesV1';

import type { ModelOption, PreflightModelList } from '@/sync/domains/models/modelOptions';

export { isFavoriteModelRefSelectable, FavoriteModelSelectionV1Schema, StoredFavoriteModelSelectionV1Schema } from '@happier-dev/protocol/providers/modelFavoritesV1';

export type FavoriteModelSelectionV1 = z.infer<typeof FavoriteModelSelectionV1Schema>;
export type FavoriteProviderDisplaySnapshot = ProviderConnectionDisplaySnapshotV1;

export function getFavoriteModelRef(selection: FavoriteModelSelectionV1): FavoriteModelRef {
    return selection.selection.ref;
}

export function getConnectedAccountFavoriteModels(favorites: readonly FavoriteModelSelectionV1[], agentTargetKey: string | null) {
    return favorites.flatMap(({ selection: { ref }, connectedAccountBinding }) => (
        'source' in ref && ref.source === 'connected_account' && ref.agentTargetKey === agentTargetKey && connectedAccountBinding
            ? [{ ref, binding: connectedAccountBinding }]
            : []
    ));
}

/** The saved Provider connection projection accepts V1 tuples. */
export function getV1FavoriteModelRefs(favorites: readonly FavoriteModelSelectionV1[]): ProviderBoundModelRef[] {
    return favorites.flatMap(({ selection }) => selection.v === 1 ? [selection.ref] : []);
}

export type FavoriteModelBackendIdentity = Readonly<{
    backendTargetKey: string;
    catalogAgentId?: string | null;
    builtInAgentId?: string | null;
    configuredBackendId?: string | null;
}>;

export type FavoriteModelAvailabilityMode = 'dynamic' | 'static-only';

export type AvailableFavoriteModel = Readonly<{
    modelSelection: SessionModelSelectionV1;
    reasoningEffort?: FavoriteModelSelectionV1['reasoningEffort'];
    modelId: string;
    modelLabel: string;
    modelDescription: string;
    backendLabel?: string;
}>;

export type FavoriteModelAvailability = Readonly<Omit<AvailableFavoriteModel, 'modelSelection'>>;

function normalizeOptionalString(value: string | null | undefined): string | null {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    return trimmed.length > 0 ? trimmed : null;
}

export function normalizeFavoriteModelId(value: string | null | undefined): string {
    return normalizeOptionalString(value) ?? '';
}

export function isFavoriteModelSelectableId(value: string | null | undefined): boolean {
    const modelId = normalizeFavoriteModelId(value);
    return modelId.length > 0 && modelId !== 'default';
}

export function favoriteModelSelectionMatchesBackend(
    selection: FavoriteModelSelectionV1,
    backend: FavoriteModelBackendIdentity,
): boolean {
    const selectionTargetKey = normalizeOptionalString(getFavoriteModelRef(selection).agentTargetKey);
    const backendTargetKey = normalizeOptionalString(backend.backendTargetKey);
    if (selectionTargetKey && backendTargetKey) {
        return selectionTargetKey === backendTargetKey;
    }

    const selectionBuiltInAgentId = normalizeOptionalString(selection.builtInAgentId);
    const backendBuiltInAgentId = normalizeOptionalString(backend.builtInAgentId);
    if (selectionBuiltInAgentId && backendBuiltInAgentId && selectionBuiltInAgentId === backendBuiltInAgentId) {
        return true;
    }

    const selectionConfiguredBackendId = normalizeOptionalString(selection.configuredBackendId);
    const backendConfiguredBackendId = normalizeOptionalString(backend.configuredBackendId);
    return Boolean(
        selectionConfiguredBackendId
        && backendConfiguredBackendId
        && selectionConfiguredBackendId === backendConfiguredBackendId,
    );
}

function addModelOptionAvailability(
    out: Map<string, FavoriteModelAvailability>,
    option: ModelOption,
): void {
    const modelId = normalizeFavoriteModelId(option.value);
    if (!isFavoriteModelSelectableId(modelId) || out.has(modelId)) return;
    out.set(modelId, {
        modelId,
        modelLabel: option.label || modelId,
        modelDescription: option.description ?? '',
    });
    const extendedContextModelId = normalizeFavoriteModelId(option.extendedContextModelId);
    if (isFavoriteModelSelectableId(extendedContextModelId) && !out.has(extendedContextModelId)) {
        out.set(extendedContextModelId, {
            modelId: extendedContextModelId,
            modelLabel: option.label || modelId,
            modelDescription: option.description ?? '',
        });
    }
}

export function buildFavoriteModelAvailabilityById(params: Readonly<{
    mode: FavoriteModelAvailabilityMode;
    modelOptions: readonly ModelOption[];
    preflightModels: PreflightModelList | null | undefined;
}>): ReadonlyMap<string, FavoriteModelAvailability> {
    const out = new Map<string, FavoriteModelAvailability>();

    if (params.mode === 'static-only') {
        for (const option of params.modelOptions) {
            addModelOptionAvailability(out, option);
        }
        return out;
    }

    for (const model of params.preflightModels?.availableModels ?? []) {
        const modelId = normalizeFavoriteModelId(model.id);
        if (!isFavoriteModelSelectableId(modelId) || out.has(modelId)) continue;
        out.set(modelId, {
            modelId,
            modelLabel: model.name || modelId,
            modelDescription: model.description ?? '',
        });
        const extendedContextModelId = normalizeFavoriteModelId(model.extendedContextModelId);
        if (isFavoriteModelSelectableId(extendedContextModelId) && !out.has(extendedContextModelId)) {
            out.set(extendedContextModelId, {
                modelId: extendedContextModelId,
                modelLabel: model.name || modelId,
                modelDescription: model.description ?? '',
            });
        }
    }

    for (const option of params.modelOptions) {
        addModelOptionAvailability(out, option);
    }

    return out;
}

export function resolveAvailableFavoriteModelsForBackend(params: Readonly<{
    favorites: readonly FavoriteModelSelectionV1[];
    backend: FavoriteModelBackendIdentity;
    availabilityById: ReadonlyMap<string, FavoriteModelAvailability>;
    providerAvailabilityByRefKey?: ReadonlyMap<string, FavoriteModelAvailability>;
    backendLabel?: string | null;
    presentations?: Readonly<Record<string, FavoriteModelPresentationV1>>;
}>): readonly AvailableFavoriteModel[] {
    const out: AvailableFavoriteModel[] = [];
    const seen = new Set<string>();

    for (const favorite of params.favorites) {
        if (!favoriteModelSelectionMatchesBackend(favorite, params.backend)) continue;
        if (favorite.selection.v !== 1) continue;
        const modelRef = favorite.selection.ref;
        const modelId = normalizeFavoriteModelId(modelRef.modelId);
        if (!isFavoriteModelRefSelectable(modelRef)) continue;
        const identityKey = favoriteModelRefIdentityKey(modelRef);
        if (seen.has(identityKey)) continue;

        const available = modelRef.providerConnectionId === null
            ? params.availabilityById.get(modelId)
            : params.providerAvailabilityByRefKey?.get(identityKey);
        if (!available) continue;
        const presentation = params.presentations?.[identityKey];
        seen.add(identityKey);
        out.push({
            modelSelection: favorite.selection,
            ...(favorite.reasoningEffort === undefined ? {} : { reasoningEffort: favorite.reasoningEffort }),
            modelId,
            modelLabel: available.modelLabel || presentation?.modelLabel || favorite.modelLabel || modelId,
            modelDescription: available.modelDescription,
            backendLabel: params.backendLabel ?? presentation?.backendLabel ?? favorite.backendLabel,
        });
    }

    return out;
}

export function rememberFavoriteModelReasoningEffort(
    favorites: readonly FavoriteModelSelectionV1[],
    ref: FavoriteModelRef,
    reasoningEffort: string,
): FavoriteModelSelectionV1[] | null {
    const identity = favoriteModelRefIdentityKey(ref);
    const target = favorites.find(favorite => favoriteModelRefIdentityKey(getFavoriteModelRef(favorite)) === identity);
    if (!target || target.reasoningEffort === reasoningEffort) return null;
    return favorites.map(favorite => favorite === target ? { ...favorite, reasoningEffort } : favorite);
}

export function toggleFavoriteModelSelection(params: Readonly<{
    favorites: readonly FavoriteModelSelectionV1[];
    backend: FavoriteModelBackendIdentity;
    modelRef: FavoriteModelRef;
    connectedAccountBinding?: FavoriteModelSelectionV1['connectedAccountBinding'];
    reasoningEffort?: FavoriteModelSelectionV1['reasoningEffort'];
    addedAtMs?: number;
}>): FavoriteModelSelectionV1[] {
    const modelRef = FavoriteModelRefSchema.parse(params.modelRef);
    if (modelRef.agentTargetKey !== params.backend.backendTargetKey) {
        throw new Error('Favorite model selection target mismatch');
    }
    if (!isFavoriteModelRefSelectable(modelRef)) return [...params.favorites];

    const identity = favoriteModelRefIdentityKey(modelRef);
    const withoutExisting = params.favorites.filter(favorite => (
        favoriteModelRefIdentityKey(getFavoriteModelRef(favorite)) !== identity
    ));
    const existing = params.favorites.find(favorite => favoriteModelRefIdentityKey(getFavoriteModelRef(favorite)) === identity);
    if (existing && (!params.connectedAccountBinding
        || sameStrictJsonValue(existing.connectedAccountBinding, params.connectedAccountBinding))) return withoutExisting;

    const reasoningEffort = normalizeOptionalString(params.reasoningEffort);

    return [
        ...withoutExisting,
        FavoriteModelSelectionV1Schema.parse({
            selection: createFavoriteModelSelection(modelRef,
                typeof params.addedAtMs === 'number' && Number.isFinite(params.addedAtMs)
                    ? Math.max(0, Math.trunc(params.addedAtMs))
                    : Date.now()),
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...(params.connectedAccountBinding ? { connectedAccountBinding: params.connectedAccountBinding } : {}),
        }),
    ];
}
