import * as React from 'react';
import { isSessionModelRefSourceBound, type PersonalSessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { FavoriteModelRef } from '@happier-dev/protocol/providers/modelFavoritesV1';
import { sessionModelPickerValueFromRef, sessionModelSelectionKey } from './sessionModelSelectionKey';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { buildFavoriteBackendIdentity } from '@/sync/domains/models/favoriteModelBackendIdentity';
import { rememberFavoriteModelReasoningEffort, toggleFavoriteModelSelection } from '@/sync/domains/models/favoriteModelSelections';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useCurrentFavoriteModelSelectionsV1Mutable } from '@/sync/store/hooks';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { rememberFavoriteModelPresentation, useFavoriteModelPresentations } from '@/sync/domains/state/favoriteModelPresentationUiState';
import { findSessionModelProjectionRow } from './buildSessionModelPickerSections';
import { projectFavoriteModelEntries } from './favoriteModelEntries';
import { SessionModelPicker, type SessionModelPickerProps } from './SessionModelPicker';

/** Mount the Account favorite reader with the open Session picker. */
export function ExistingSessionModelPicker(props: SessionModelPickerProps & Readonly<{
    sessionAccountScope: ServerAccountScope | null;
    backend: ResolvedBackendCatalogEntry | null | undefined;
    canEditFavorites: boolean;
}>) {
    const { sessionAccountScope, backend, canEditFavorites, ...picker } = props;
    const { agentTargetKey, nativeModels, providerGroups } = picker;
    const [favorites, setFavorites] = useCurrentFavoriteModelSelectionsV1Mutable();
    const settingsScope = useAccountSettingsScope();
    const favoritePresentations = useFavoriteModelPresentations(settingsScope);
    const enabled = canEditFavorites && areServerAccountScopesEqual(settingsScope, sessionAccountScope);
    const backendIdentity = React.useMemo(() => backend?.backendTargetKey === agentTargetKey
        ? buildFavoriteBackendIdentity(backend)
        : { backendTargetKey: agentTargetKey }, [agentTargetKey, backend]);
    const entries = React.useMemo(() => enabled
        ? projectFavoriteModelEntries(favorites, backendIdentity, favoritePresentations)
        : undefined, [backendIdentity, enabled, favoritePresentations, favorites]);
    const toggleFavorite = React.useCallback((ref: FavoriteModelRef, reasoningEffort?: string, savedModelLabel?: string,
        connectedAccountBinding?: QualifiedConnectedAccountPurposeBindingV1) => {
        const key = sessionModelSelectionKey(sessionModelPickerValueFromRef(ref));
        const group = providerGroups.find(candidate => findSessionModelProjectionRow([candidate], key, connectedAccountBinding));
        const modelLabel = savedModelLabel ?? group?.rows.find(row => sessionModelSelectionKey(row.ref) === key)?.descriptor.name
            ?? (!isSessionModelRefSourceBound(ref)
                ? nativeModels.find(model => model.value === ref.modelId)?.label
                : undefined);
        const addedAtMs = Date.now();
        rememberFavoriteModelPresentation(settingsScope, {
            ref,
            catalogAgentId: backendIdentity.catalogAgentId,
            builtInAgentId: backendIdentity.builtInAgentId,
            configuredBackendId: backendIdentity.configuredBackendId,
            modelLabel,
            backendLabel: backend?.title,
            ...(group ? { providerDisplaySnapshot: {
                providerName: group.providerName,
                connectionName: group.connectionName,
                connectionRole: group.connectionRole,
                connectionDisplayNameMode: group.connectionDisplayNameMode,
            } } : {}),
            addedAtMs,
        });
        setFavorites(toggleFavoriteModelSelection({
            favorites,
            backend: backendIdentity,
            modelRef: ref,
            connectedAccountBinding,
            reasoningEffort,
            addedAtMs,
        }));
    }, [backend?.title, backendIdentity, favorites, nativeModels, providerGroups, setFavorites, settingsScope]);
    const rememberEffort = React.useCallback((ref: PersonalSessionModelRef, effort: string) => {
        const next = rememberFavoriteModelReasoningEffort(favorites, ref, effort);
        if (next) setFavorites(next);
    }, [favorites, setFavorites]);

    return <SessionModelPicker
        {...picker}
        favoriteEntries={entries}
        onSelectFavoriteModel={enabled ? picker.onSelectFavoriteModel : undefined}
        onToggleFavorite={enabled ? toggleFavorite : undefined}
        onUpdateFavoriteModelReasoningEffort={enabled ? rememberEffort : undefined}
    />;
}
