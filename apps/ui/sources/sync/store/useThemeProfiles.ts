import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { ThemeLibraryEntry, ThemeProfileDocument, ThemeProfileMode, ThemeReference } from '@happier-dev/protocol/account/settings/themeProfiles';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { THEME_ARTIFACT_KIND } from '@happier-dev/protocol/account/settings/themeProfileArtifact';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { useArtifactBody, type ArtifactBodyState } from '@/components/artifacts/useArtifactBody';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { isArtifactInventoryLoaded, isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areAccountSettingsScopesEqual, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { getBuiltInThemeLibraryEntries, getBuiltInThemeProfileDocument } from '@/theme/profiles/builtInThemeProfiles';
import { projectThemeProfileArtifactSummary, readThemeProfileArtifactDocument, readThemeProfileArtifactHeader } from '@/theme/profiles/themeProfileArtifactProjection';
import { DEFAULT_THEME_PROFILES_LOCAL_STATE, readThemeProfileReferenceSelection } from '@/theme/profiles/themeProfilePersistence';
import { projectPluginThemeLibraryEntries, projectPluginThemeProfileDocument, projectThemeLibraryEntries } from '@/theme/profiles/themeProfilePresentation';
import { readPluginThemeList, type PluginThemeListItem } from '@/theme/profiles/pluginThemeCatalog';
import { usePluginThemeList } from '@/theme/profiles/usePluginThemeList';
import type { ThemeProfilesLocalStateV1 } from '@/theme/profiles/themeProfileTypes';

export const THEME_PROFILE_ARTIFACT_KINDS: readonly string[] = Object.freeze([THEME_ARTIFACT_KIND]);
const NO_ARTIFACT_KINDS: readonly string[] = Object.freeze([]);
const selectionScope = { settingsScope: true, localSettings: ['themeProfileSelection'] } satisfies StorageSubscriptionScope;
const inventoryStatusScope = { settingsScope: true, artifactsLoaded: true,
    artifactInventoryKindsLoaded: true, artifactInventoryKindsPartial: true } satisfies StorageSubscriptionScope;
const inventoryScope = { settingsScope: true, artifactThemeLibraryArtifacts: true } satisfies StorageSubscriptionScope;
const noSubscription = {} satisfies StorageSubscriptionScope;
const noSelectionSubscription = { localSettings: [] } satisfies StorageSubscriptionScope;
const noArtifactSubscription = { artifacts: [] } satisfies StorageSubscriptionScope;
const noStatus = Object.freeze({ loaded: false, complete: false });
const noEntries: readonly ThemeLibraryEntry[] = Object.freeze([]);

function pluginDocument(item: PluginThemeListItem): ThemeProfileDocument | null {
    return projectPluginThemeProfileDocument(item.theme, { kind: 'plugin', pluginId: item.pluginId,
        contributionId: item.contributionId });
}

function artifactLibraryEntries(rows: Readonly<Record<string, DecryptedArtifact>>, scope: AccountSettingsScope | null): readonly ThemeLibraryEntry[] {
    return scope ? Object.values(rows).flatMap(row => {
        const summary = projectThemeProfileArtifactSummary(row, scope);
        return summary ? [summary.entry] : [];
    }) : [];
}

function libraryEntries(rows: Readonly<Record<string, DecryptedArtifact>>, scope: AccountSettingsScope | null,
    plugins: readonly PluginThemeListItem[]): readonly ThemeLibraryEntry[] {
    return projectThemeLibraryEntries(artifactLibraryEntries(rows, scope), projectPluginThemeLibraryEntries(plugins), getBuiltInThemeLibraryEntries());
}

/** Selection controls consume tagged references without demanding any theme document. */
export function useThemeProfileReferenceSelection(enabled = true): Readonly<Record<ThemeProfileMode, ThemeReference | null>> {
    const selection = useStorage(state => state.localSettings.themeProfileSelection, enabled ? selectionScope : noSelectionSubscription);
    return React.useMemo(() => readThemeProfileReferenceSelection(selection), [selection]);
}

/** Settings reads expose the complete header library, separately from demanded editor bodies. */
export function readThemeLibrarySnapshot(expectedScope?: AccountSettingsScope | null): Readonly<{
    entries: readonly ThemeLibraryEntry[]; selection: Readonly<Record<ThemeProfileMode, ThemeReference | null>>;
}> | null {
    const state = getStorage().getState();
    if (!state.settingsScope || expectedScope !== undefined && !areAccountSettingsScopesEqual(expectedScope, state.settingsScope)
        || !isArtifactInventoryLoaded(state, THEME_PROFILE_ARTIFACT_KINDS)) return null;
    return { entries: libraryEntries(state.artifactThemeLibraryArtifacts, state.settingsScope, readPluginThemeList()),
        selection: readThemeProfileReferenceSelection(state.localSettings.themeProfileSelection) };
}

type ThemeLibraryInventory<Entry extends ThemeLibraryEntry = ThemeLibraryEntry> = Readonly<{
    entries: readonly Entry[]; loaded: boolean; failed: boolean; retry(): void;
}>;
const allEntries = (entries: readonly ThemeLibraryEntry[]) => entries;

/** Saved-theme consumers select private headers before rendering, without plugin or built-in demand. */
export function useThemeLibraryArtifactInventory(enabled?: boolean): ThemeLibraryInventory;
export function useThemeLibraryArtifactInventory<Entry extends ThemeLibraryEntry>(enabled: boolean,
    selectEntries: (entries: readonly ThemeLibraryEntry[]) => readonly Entry[]): ThemeLibraryInventory<Entry>;
export function useThemeLibraryArtifactInventory(enabled = true,
    selectEntries: (entries: readonly ThemeLibraryEntry[]) => readonly ThemeLibraryEntry[] = allEntries): ThemeLibraryInventory {
    const entries = useStorage(useShallow(state => enabled
        ? selectEntries(artifactLibraryEntries(state.artifactThemeLibraryArtifacts, state.settingsScope)) : noEntries), enabled ? inventoryScope : noSubscription);
    return { entries, ...useThemeArtifactInventoryRead(enabled) };
}

function useThemeArtifactInventoryRead(enabled: boolean) {
    const status = useStorage(useShallow(state => enabled ? { loaded: isArtifactInventoryReady(state, THEME_PROFILE_ARTIFACT_KINDS),
        complete: isArtifactInventoryLoaded(state, THEME_PROFILE_ARTIFACT_KINDS) } : noStatus), enabled ? inventoryStatusScope : noSubscription);
    const read = useArtifactInventoryRead(enabled && !status.loaded, enabled ? THEME_PROFILE_ARTIFACT_KINDS : NO_ARTIFACT_KINDS);
    return { loaded: status.loaded, failed: read.failed || status.loaded && !status.complete, retry: read.retry };
}

function pluginThemeReferenceKey(reference: ThemeReference | null): string {
    return reference?.kind === 'plugin'
        ? buildQualifiedPluginContributionKey({ pluginId: reference.pluginId, localId: reference.contributionId }) : '';
}

/** Appearance reads counts and selected names without projecting library miniatures. */
export function useThemeLibrarySummary(selection: Readonly<Record<ThemeProfileMode, ThemeReference | null>>) {
    useThemeArtifactInventoryRead(true);
    const light = selection.light;
    const dark = selection.dark;
    const saved = useStorage(useShallow(state => {
        let count = 0;
        let lightName: string | undefined;
        let darkName: string | undefined;
        if (state.settingsScope) {
            for (const row of Object.values(state.artifactThemeLibraryArtifacts)) {
                const header = readThemeProfileArtifactHeader(row, state.settingsScope);
                if (!header || header.themeSource.kind === 'built-in') continue;
                count++;
                if (light?.kind === 'artifact' && light.id === row.id) lightName = header.title;
                if (dark?.kind === 'artifact' && dark.id === row.id) darkName = header.title;
            }
        }
        return { count, lightName, darkName };
    }), inventoryScope);
    const lightKey = pluginThemeReferenceKey(light);
    const darkKey = pluginThemeReferenceKey(dark);
    const plugins = useAppShellPluginUiProjection(({ pluginUiProjection }) => {
        const themes = pluginUiProjection?.themesById;
        return {
            count: themes ? Object.keys(themes).length : 0,
            lightName: themes?.[lightKey]?.definition.theme.name,
            darkName: themes?.[darkKey]?.definition.theme.name,
        };
    });
    return { customCount: saved.count + plugins.count, lightName: saved.lightName ?? plugins.lightName, darkName: saved.darkName ?? plugins.darkName };
}

/** The library consumes private header inputs. Its CSS-heavy bodies stay on demand. */
export function useThemeLibraryInventory(enabled = true): ThemeLibraryInventory & Readonly<{ plugins: readonly PluginThemeListItem[] }> {
    const inventory = useThemeLibraryArtifactInventory(enabled);
    const plugins = usePluginThemeList(enabled);
    const entries = React.useMemo(() => enabled
        ? projectThemeLibraryEntries(inventory.entries, projectPluginThemeLibraryEntries(plugins), getBuiltInThemeLibraryEntries()) : noEntries,
        [enabled, inventory.entries, plugins]);
    return { ...inventory, entries, plugins };
}

export function useThemeLibraryEntries(enabled = true): readonly ThemeLibraryEntry[] {
    return useThemeLibraryInventory(enabled).entries;
}

/** A transcript result reads one retained header without acquiring the library or its bodies. */
export function useThemeLibraryEntry(reference: ThemeReference | null, enabled = true): ThemeLibraryEntry | null {
    const scope = useAccountSettingsScope();
    const id = reference?.kind === 'artifact' ? reference.id : '';
    const subscription = React.useMemo(() => ({ artifacts: [id] } satisfies StorageSubscriptionScope), [id]);
    const row = useStorage(React.useCallback(state => id ? state.artifacts[id] ?? null : null, [id]), enabled ? subscription : noArtifactSubscription);
    const plugin = usePluginThemeList(reference?.kind === 'plugin' ? reference : null, enabled);
    return React.useMemo(() => {
        if (reference?.kind === 'artifact') return row && scope ? projectThemeProfileArtifactSummary(row, scope)?.entry ?? null : null;
        if (reference?.kind === 'built-in') return getBuiltInThemeLibraryEntries().find(entry => entry.reference.kind === 'built-in'
            && entry.reference.presetId === reference.presetId) ?? null;
        return plugin ? projectPluginThemeLibraryEntries([plugin])[0] ?? null : null;
    }, [reference, row, scope, plugin]);
}

/** Editors, export and selected runtime consumers share Artifact's addressed loading lifecycle. */
export function useThemeProfileDocument(reference: ThemeReference | null, enabled = true, committedScope?: AccountSettingsScope | null): Readonly<{
    state: ArtifactBodyState; document: ThemeProfileDocument | null; revision?: ArtifactRevisionV1; failure?: unknown; retry(): void;
}> {
    const scope = useAccountSettingsScope();
    const id = reference?.kind === 'artifact' ? reference.id : '';
    const subscription = React.useMemo(() => ({ artifacts: [id] } satisfies StorageSubscriptionScope), [id]);
    const row = useStorage(React.useCallback(state => enabled && id ? state.artifacts[id] ?? null : null, [enabled, id]), enabled ? subscription : noSubscription);
    const read = useArtifactBody(enabled ? id : '', row, { readMissing: enabled && reference?.kind === 'artifact' });
    const plugin = usePluginThemeList(enabled && reference?.kind === 'plugin' ? reference : null, enabled, committedScope);
    const pluginProfile = React.useMemo(() => plugin ? pluginDocument(plugin) : null, [plugin]);
    const currentRow = read.result?.artifact ?? row;
    const opened = React.useMemo(() => {
        const record = currentRow && scope ? readThemeProfileArtifactDocument(currentRow, scope) : null;
        return record ? { document: record.document, revision: { headerVersion: record.headerVersion, bodyVersion: record.revision } } : null;
    }, [currentRow, scope]);
    const pluginId = reference?.kind === 'plugin' ? reference.pluginId : null;
    const contributionId = reference?.kind === 'plugin' ? reference.contributionId : null;
    const retained = React.useRef<Readonly<{ id: string; pluginId: string | null; contributionId: string | null;
        scope: AccountSettingsScope | null; document: ThemeProfileDocument; revision?: ArtifactRevisionV1 }> | null>(null);
    if (retained.current && (retained.current.id !== id || retained.current.pluginId !== pluginId
        || retained.current.contributionId !== contributionId || !areAccountSettingsScopesEqual(retained.current.scope, scope))) retained.current = null;
    const currentDocument = reference?.kind === 'plugin' ? pluginProfile : opened?.document;
    if (currentDocument) retained.current = { id, pluginId, contributionId, scope, document: currentDocument,
        ...(opened ? { revision: opened.revision } : {}) };
    if (enabled && (reference?.kind === 'plugin' ? !pluginProfile : read.state === 'missing' || read.state === 'ready' && !opened)) retained.current = null;
    if (reference?.kind === 'built-in') {
        const document = getBuiltInThemeProfileDocument(reference.presetId);
        return { state: document ? 'ready' : 'missing', document, retry: read.retry };
    }
    if (reference?.kind === 'plugin') {
        const document = pluginProfile ?? retained.current?.document ?? null;
        return { state: document ? 'ready' : 'missing', document, retry: read.retry };
    }
    if (reference?.kind !== 'artifact') return { state: 'missing', document: null, retry: read.retry };
    return { state: opened ? 'ready' : read.state === 'ready' ? 'missing' : read.state,
        document: retained.current?.document ?? null, revision: retained.current?.revision, failure: read.failure, retry: read.retry };
}

function selectedProfiles(documents: readonly (ThemeProfileDocument | null)[], references: readonly (ThemeReference | null)[]): ThemeProfilesLocalStateV1 {
    // This paint-only adapter keys profiles by the admitted reference namespace;
    // plugin-local document ids can coincide across contributions or with an Artifact.
    const [light, dark] = documents.map((document, index) => {
        const reference = references[index];
        return document && reference
            ? { ...document.profile, id: JSON.stringify(reference, Object.keys(reference).sort()) } : null;
    });
    const profiles = [light, dark].flatMap(profile => profile ? [profile] : []);
    return { activeProfileIds: { light: light?.id ?? null, dark: dark?.id ?? null },
        profiles: profiles.filter((profile, index) => profiles.findIndex(candidate => candidate.id === profile.id) === index) };
}

/** Runtime demands only the two selected documents; browsing uses the header hook above. */
export function useSelectedThemeProfiles(references: Readonly<Record<ThemeProfileMode, ThemeReference | null>>,
    scope: AccountSettingsScope | null): ThemeProfilesLocalStateV1 {
    const light = useThemeProfileDocument(references.light, true, scope).document;
    const dark = useThemeProfileDocument(references.dark, true, scope).document;
    return React.useMemo(() => selectedProfiles([light, dark], [references.light, references.dark]), [light, dark, references]);
}

/** Event-time reads never acquire bodies or disclose another Account's projection. */
export function readSelectedThemeProfiles(expectedScope?: AccountSettingsScope | null): ThemeProfilesLocalStateV1 {
    const state = getStorage().getState();
    if (expectedScope !== undefined && !areAccountSettingsScopesEqual(expectedScope, state.settingsScope)) {
        return DEFAULT_THEME_PROFILES_LOCAL_STATE;
    }
    const references = readThemeProfileReferenceSelection(state.localSettings.themeProfileSelection);
    const selectedReferences = [references.light, references.dark];
    return selectedProfiles(selectedReferences.map(reference => {
        if (reference?.kind === 'built-in') return getBuiltInThemeProfileDocument(reference.presetId);
        if (reference?.kind === 'plugin') {
            const projection = state.settingsScope && readCurrentAppShellPluginUiProjection({ scope: state.settingsScope, declarationsOnly: true });
            const entry = projection?.themesById[pluginThemeReferenceKey(reference)];
            return entry ? projectPluginThemeProfileDocument(entry.definition.theme, reference) : null;
        }
        if (reference?.kind !== 'artifact' || !state.settingsScope) return null;
        const row = state.artifacts[reference.id];
        return row ? readThemeProfileArtifactDocument(row, state.settingsScope)?.document ?? null : null;
    }), selectedReferences);
}
