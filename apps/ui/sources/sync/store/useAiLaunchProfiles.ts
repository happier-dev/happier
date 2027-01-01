import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStorage } from '@/sync/domains/state/storageStore';
import { projectAiLaunchProfileForLegacyUi, readUiProfileCatalogSnapshot, readUiVisibleProfileCatalogSnapshot,
    readUiEnabledProfileCatalogEntry, readUiSelectedProfileCatalogProfile } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { loadAuthoringMemoryProjection } from '@/sync/domains/state/authoringMemoryPersistence';
import { usePersistedAccountSettingsValues } from './settingsReadHooks';
import { useProfileCatalog, useProfileCatalogSelection } from './useProfileCatalog';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import type { ProfileCatalogSnapshot } from './settings/profileCatalogSnapshot';

const NO_PROFILE_SELECTION = Object.freeze({ selectedProfile: null, retainedProfile: null });
const PROFILE_SELECTION_SETTINGS = ['favoriteProfiles', 'profileEnabledById'] as const;
const SETTINGS_SCOPE_SUBSCRIPTION = Object.freeze({ settingsScope: true as const });
const EMPTY_SCOPE_SUBSCRIPTION = Object.freeze({});
const ARTIFACTS_SCOPE_SUBSCRIPTION = Object.freeze({ artifacts: true as const });
const PROFILE_EVIDENCE_SCOPE = Object.freeze({
    settings: PROFILE_SELECTION_SETTINGS,
    settingsScope: true as const,
    authoringMemory: Object.freeze(['lastUsedProfile'] as const),
});

/** Profile consumers subscribe only to the existing Artifact store's profile documents. */
export function useLaunchProfileArtifacts() {
    return useStorage(useShallow((state) => Object.fromEntries(Object.entries(state.artifacts)
        .filter(([, artifact]) => artifact.header?.kind === 'launch-profile.v1'))), ARTIFACTS_SCOPE_SUBSCRIPTION);
}

export function useAiLaunchProfiles(enabled = true) {
    const scope = useStorage(
        useShallow((state) => enabled ? state.settingsScope : null),
        enabled ? SETTINGS_SCOPE_SUBSCRIPTION : EMPTY_SCOPE_SUBSCRIPTION,
    );
    return useHomeAiLaunchProfiles(scope);
}

export function useAiLaunchProfilesForLegacyUi(enabled = true) {
    const profiles = useAiLaunchProfiles(enabled);
    return React.useMemo(() => profiles.map(projectAiLaunchProfileForLegacyUi), [profiles]);
}

/**
 * The legacy-shaped profiles with whether the Account's profile read has not answered yet. A reader
 * that offers "no profiles" must tell an empty answer from a read still on its way (a cold open).
 */
export function useAiLaunchProfilesWithReadState(enabled = true) {
    const scope = useStorage(
        useShallow((state) => enabled ? state.settingsScope : null),
        enabled ? SETTINGS_SCOPE_SUBSCRIPTION : EMPTY_SCOPE_SUBSCRIPTION,
    );
    const catalog = useHomeAiLaunchProfileCatalog(scope);
    const profiles = React.useMemo(() => catalog.profiles.map(projectAiLaunchProfileForLegacyUi), [catalog.profiles]);
    return { profiles, loading: catalog.status === 'loading' && profiles.length === 0, unavailableReason: catalog.unavailableReason };
}

/** A Session preset's name for people, or null while its Home's catalog does not hold it. */
export function readSessionPresetName(snapshot: ProfileCatalogSnapshot | null, presetId: string): string | null {
    return readBuiltInSessionPreset(presetId)?.name ?? readSavedSessionPreset(snapshot, presetId)?.name ?? null;
}

/** A Preset somebody saved, as it is now. Null for one of Happier's own and for one this Account can't read. */
export function readSavedSessionPreset(snapshot: ProfileCatalogSnapshot | null, presetId: string) {
    if (!snapshot || readBuiltInSessionPreset(presetId)) return null;
    return readUiProfileCatalogSnapshot({ catalog: { status: 'loading' }, data: snapshot.data, artifactsById: snapshot.artifactsById,
        source: snapshot.source, legacyProfiles: snapshot.legacyProfiles }).profiles.find(row => row.id === presetId) ?? null;
}

/** Background-Home readers use the same captured mode-aware store, never the focused Account's rows. */
export function useHomeAiLaunchProfiles(scope: AccountSettingsScope | null) {
    const [data, artifactsById, source, legacyProfiles] = useProfileCatalogSelection(scope, useShallow((snapshot: ProfileCatalogSnapshot | null) =>
        [snapshot?.data, snapshot?.artifactsById, snapshot?.source, snapshot?.legacyProfiles] as const));
    return React.useMemo(() => readUiProfileCatalogSnapshot({ catalog: { status: 'loading' }, data,
        artifactsById: artifactsById ?? new Map(), source, legacyProfiles }).profiles,
    [data, artifactsById, source, legacyProfiles]);
}

/** The same profile projection, with its owner's coverage retained for inherited Context readers. */
export function useHomeAiLaunchProfileCatalog(
    scope: AccountSettingsScope | null,
    selectedProfileId?: string | null,
    enabled = true,
): Readonly<{
    profiles: ReturnType<typeof readUiProfileCatalogSnapshot>['profiles'];
    selectedProfile: ReturnType<typeof readUiSelectedProfileCatalogProfile>;
    /** Display evidence from complete retained rows during a reread or a temporary outage. */
    retainedProfile: ReturnType<typeof readUiEnabledProfileCatalogEntry>;
    /** The catalog can keep showing the current Account's last readable Profile. */
    canRetainProfile: boolean;
    status: 'loading' | 'ready' | 'partial' | 'unavailable';
    unavailableReason?: Extract<ProfileCatalogSnapshotV1, { status: 'unavailable' }>['reason'];
    source: 'destination' | 'legacy' | null;
    stale: boolean;
    /** Complete readable rows, including retained answers while their owner refreshes. */
    hasCompleteData: boolean;
}> {
    const snapshot = useProfileCatalog(scope, { enabled, readsAuthoringPreferences: Boolean(selectedProfileId) });
    const rows = snapshot?.data;
    const artifactsById = snapshot?.artifactsById;
    const source = snapshot?.source;
    const legacyProfiles = snapshot?.legacyProfiles;
    // Management lists keep their raw-row subscription. Only an addressed selection needs preference evidence.
    const evidenceScope = selectedProfileId ? scope : null;
    const liveEvidence = useStorage(useShallow(state => evidenceScope && areAccountSettingsScopesEqual(state.settingsScope, evidenceScope)
        ? [state.settings.favoriteProfiles, state.settings.profileEnabledById, state.authoringMemory.lastUsedProfile] as const : null),
        evidenceScope ? PROFILE_EVIDENCE_SCOPE : EMPTY_SCOPE_SUBSCRIPTION);
    const persistedEvidence = usePersistedAccountSettingsValues(liveEvidence === null ? evidenceScope : null, PROFILE_SELECTION_SETTINGS);
    const projection = React.useMemo(() => readUiProfileCatalogSnapshot({ catalog: { status: 'loading' },
        data: rows, artifactsById: artifactsById ?? new Map(), source, legacyProfiles }),
    [rows, artifactsById, source, legacyProfiles]);
    const profiles = projection.profiles;
    const status = !scope ? 'unavailable' as const : snapshot?.catalog.status ?? 'loading';
    const unavailableReason = snapshot?.catalog.status === 'unavailable' ? snapshot.catalog.reason : undefined;
    const canRetainProfile = status === 'loading' || unavailableReason === 'unreachable';
    const hasCompleteData = snapshot?.dataComplete === true && projection.unreadableCount === 0;
    const stale = snapshot?.stale ?? true;
    const selection = React.useMemo(() => {
        if (!evidenceScope || !snapshot || !hasCompleteData) return NO_PROFILE_SELECTION;
        const settings = liveEvidence ? { favoriteProfiles: liveEvidence[0], profileEnabledById: liveEvidence[1] }
            : persistedEvidence;
        if (!settings) return NO_PROFILE_SELECTION;
        const memory = { lastUsedProfile: liveEvidence ? liveEvidence[2] : loadAuthoringMemoryProjection(evidenceScope)?.lastUsedProfile ?? null };
        const visible = readUiVisibleProfileCatalogSnapshot(snapshot, settings, memory, canRetainProfile);
        return canRetainProfile
            ? { selectedProfile: null, retainedProfile: readUiEnabledProfileCatalogEntry(visible, settings, selectedProfileId) }
            : { selectedProfile: readUiSelectedProfileCatalogProfile(visible, settings, selectedProfileId), retainedProfile: null };
    }, [snapshot, evidenceScope?.serverId, evidenceScope?.accountId, liveEvidence, persistedEvidence, hasCompleteData, selectedProfileId, canRetainProfile]);
    return React.useMemo(() => ({ profiles, ...selection, canRetainProfile, status, unavailableReason, source: source ?? null, stale, hasCompleteData }),
        [profiles, selection, canRetainProfile, status, unavailableReason, source, stale, hasCompleteData]);
}
