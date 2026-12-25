import { z } from 'zod/mini';
import {
    FavoriteModelPresentationV1Schema,
    FavoriteModelSelectionV1Schema,
    favoriteModelPresentation,
    favoriteModelRefIdentityKey,
    type FavoriteModelPresentationV1,
    type FavoriteModelRef,
    withoutFavoriteModelPresentation,
} from '@happier-dev/protocol/providers/modelFavoritesV1';

import {
    accountSettingsScopeKeySuffix,
    type AccountSettingsScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';

import { createPersistentUiState, UiStatePersistenceError, usePersistentUiStateValue } from './persistentUiState';

type FavoriteModelPresentations = Readonly<Record<string, FavoriteModelPresentationV1>>;

const FavoriteModelPresentationsSchema = z.record(z.string(), FavoriteModelPresentationV1Schema);
const EMPTY_PRESENTATIONS: FavoriteModelPresentations = {};
const presentations = createPersistentUiState('favorite-model-presentations-v1', value => (
    FavoriteModelPresentationsSchema.safeParse(value).data ?? EMPTY_PRESENTATIONS
));

function scopeKey(scope: AccountSettingsScope): string {
    return accountSettingsScopeKeySuffix(scope);
}

function hasOwnPresentation(presentations: FavoriteModelPresentations, identity: string): boolean {
    return Object.hasOwn(presentations, identity);
}

export function readFavoriteModelPresentation(
    scope: AccountSettingsScope | null | undefined,
    ref: FavoriteModelRef,
): FavoriteModelPresentationV1 | null {
    if (!scope) return null;
    return presentations.read(scopeKey(scope))?.[favoriteModelRefIdentityKey(ref)] ?? null;
}

export function readFavoriteModelPresentations(
    scope: AccountSettingsScope | null | undefined,
): FavoriteModelPresentations {
    return scope ? presentations.read(scopeKey(scope)) ?? EMPTY_PRESENTATIONS : EMPTY_PRESENTATIONS;
}

export function useFavoriteModelPresentations(
    scope: AccountSettingsScope | null | undefined,
): FavoriteModelPresentations {
    return usePersistentUiStateValue(presentations, scope ? scopeKey(scope) : null) ?? EMPTY_PRESENTATIONS;
}

/** What a picker knows about a favorite. A plugin Agent has no catalog identity, a Machine's own model no Provider name. */
type FavoriteModelPresentationFacts = Omit<FavoriteModelPresentationV1, 'catalogAgentId' | 'providerDisplaySnapshot'> & Readonly<{
    catalogAgentId?: FavoriteModelPresentationV1['catalogAgentId'] | null;
    providerDisplaySnapshot?: FavoriteModelPresentationV1['providerDisplaySnapshot'] | null;
}>;

/** Remember current presentation locally; the Account favorite Action remains its membership and effort owner. */
export function rememberFavoriteModelPresentation(
    scope: AccountSettingsScope | null | undefined,
    input: FavoriteModelPresentationFacts & Readonly<{ ref: FavoriteModelRef }>,
): void {
    if (!scope) return;
    const { ref, catalogAgentId, providerDisplaySnapshot, ...facts } = input;
    const presentation = FavoriteModelPresentationV1Schema.parse({
        ...facts,
        ...(catalogAgentId ? { catalogAgentId } : {}),
        ...(providerDisplaySnapshot ? { providerDisplaySnapshot } : {}),
    });
    if (Object.keys(presentation).length === 0) return;
    const key = scopeKey(scope);
    const identity = favoriteModelRefIdentityKey(ref);
    try {
        const previous = presentations.read(key) ?? EMPTY_PRESENTATIONS;
        presentations.set(key, { ...previous, [identity]: { ...previous[identity], ...presentation } });
    } catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[favorite-models] Favorite presentation could not be persisted.');
    }
}

/** `providerAgentId` is the predecessor's name for `catalogAgentId`. */
const PRESENTATION_JSON_KEYS = [...Object.keys(FavoriteModelPresentationV1Schema.shape), 'providerAgentId'].map(key => `"${key}":`);

/** Whether a serialized Settings record can still hold a predecessor's favorite presentation. Current favorites hold none. */
export function mayHoldFavoriteModelPresentation(serializedSettings: string): boolean {
    return serializedSettings.includes('"favoriteModelSelectionsV1":')
        && PRESENTATION_JSON_KEYS.some(key => serializedSettings.includes(key));
}

/**
 * A retained Settings predecessor is imported once into exact Home/Account
 * device state, then normalized to the live favorite contract. Unknown rows
 * remain byte-for-byte opaque to this migration.
 */
export function migrateFavoriteModelPresentationsFromSettings(
    scope: AccountSettingsScope,
    settings: unknown,
): unknown {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings;
    const record = settings as Readonly<Record<string, unknown>>;
    const rawFavorites = record.favoriteModelSelectionsV1;
    if (!Array.isArray(rawFavorites)) return settings;

    const key = scopeKey(scope);
    let current: FavoriteModelPresentations | undefined;
    let nextPresentations: FavoriteModelPresentations | undefined;
    let nextFavorites: unknown[] | null = null;

    for (let index = 0; index < rawFavorites.length; index += 1) {
        const decoded = FavoriteModelSelectionV1Schema.safeParse(rawFavorites[index]);
        if (!decoded.success) continue;
        const favorite = decoded.data;
        const presentation = favoriteModelPresentation(favorite);
        if (!presentation) continue;

        const identity = favoriteModelRefIdentityKey(favorite.selection.ref);
        current ??= presentations.readStrict(key, value => FavoriteModelPresentationsSchema.parse(value)) ?? EMPTY_PRESENTATIONS;
        nextPresentations ??= current;
        if (!hasOwnPresentation(nextPresentations, identity)) {
            nextPresentations = { ...nextPresentations, [identity]: presentation };
        }

        const normalized = withoutFavoriteModelPresentation(favorite);
        if (!nextFavorites) nextFavorites = [...rawFavorites];
        nextFavorites[index] = normalized;
    }

    if (nextPresentations && nextPresentations !== current) presentations.set(key, nextPresentations);
    if (!nextFavorites) return settings;
    return { ...record, favoriteModelSelectionsV1: nextFavorites };
}
