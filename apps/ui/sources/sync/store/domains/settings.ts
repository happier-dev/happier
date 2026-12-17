import { Platform } from 'react-native';

import type { Machine, Session } from '../../domains/state/storageTypes';
import type { SessionListViewItem } from '../../domains/session/listing/sessionListViewData';
import type { SessionListRenderableSession } from '../../domains/session/listing/sessionListRenderable';
import type { MachineDisplayRenderable } from '../../domains/machines/machineDisplayRenderable';
import { applyLocalSettings, type LocalSettings } from '../../domains/settings/localSettings';
import { applySettings, settingsDefaults, settingsParse, type Settings } from '../../domains/settings/settings';
import { reconcileSettingsReferences } from '../../domains/settings/reconcileSettingsReferences';
import { LOCAL_NOTIFICATION_SETTING_KEYS } from '../../domains/settings/registry/local/localSettingDefinitions';
import {
    loadAccountSettings,
    loadActiveAccountSettingsScope,
    prepareAccountSettingsScopeForActivation,
    saveAccountSettings,
    saveActiveAccountSettingsScope,
} from '../../domains/state/accountSettingsPersistence';
import {
    areAccountSettingsScopesEqual,
    type AccountSettingsScope,
} from '../../domains/settings/scope/accountSettingsScope';
import { prepareAccountProfileScopeForActivation } from '../../domains/state/accountProfilePersistence';
import {
    loadLocalSettings,
    loadSettings,
    saveLocalSettings,
    saveSettings,
    subscribeToBrowserLocalSettingsChanges,
} from '../../domains/state/persistence';
import { buildSessionListViewDataForCachedServer, buildSessionListViewDataForRenderableState } from './sessionListRenderableCommit';
import {
    getActiveServerIdForSessionListCache,
    setActiveServerSessionListCache,
    setServerSessionListCache,
} from '../sessionListCache';
import { areServerProfileIdentifiersEquivalent } from '../../domains/server/serverProfiles';
import { emitLocalSettingChangedEvents } from '@/track/settingsAnalytics/emitSettingChangedEvent';
import type { SettingsAnalyticsSource } from '@/track/settingsAnalytics/types';
import { setPreferredLanguageFromSettings } from '@/text/i18n';
import { isTauriDesktop } from '@/utils/platform/tauri';

import type { StoreGet, StoreSet } from './_shared';

function safeSetPreferredLanguageFromSettings(preferredLanguage: unknown): void {
    try {
        setPreferredLanguageFromSettings(preferredLanguage as any);
    } catch {
        // In Vitest/Vite SSR, circular module initialization can surface as TDZ errors on imports.
        // Preferred-language sync is best-effort and should never crash store initialization.
    }
}

export type SettingsDomain = {
    settings: Settings;
    settingsVersion: number | null;
    settingsScope: AccountSettingsScope | null;
    localSettings: LocalSettings;
    applySettingsLocal: (delta: Partial<Settings>) => void;
    applySettings: (settings: Settings, version: number) => void;
    replaceSettings: (settings: Settings, version: number) => void;
    activateSettingsScope: (scope: AccountSettingsScope, legacyScopes?: readonly AccountSettingsScope[]) => void;
    clearSettingsScope: () => void;
    applySettingsForScope: (scope: AccountSettingsScope, settings: Settings, version: number) => void;
    replaceSettingsForScope: (scope: AccountSettingsScope, settings: Settings, version: number) => void;
    applyLocalSettings: (delta: Partial<LocalSettings>, options?: { source?: SettingsAnalyticsSource }) => void;
};

type SettingsDomainDependencies = Readonly<{
    sessions: Record<string, Session>;
    sessionListRenderables: Record<string, SessionListRenderableSession>;
    machines: Record<string, Machine>;
    machineDisplayById: Record<string, MachineDisplayRenderable>;
    machineListByServerId?: Record<string, Machine[] | null>;
    getProjectForSession?: (sessionId: string) => { key?: { machineId?: string | null; path?: string | null } | null } | null;
    sessionListViewData: SessionListViewItem[] | null;
    sessionListViewDataByServerId: Record<string, SessionListViewItem[] | null>;
}>;

function shouldRebuildSessionListViewData(previous: Settings, next: Settings): boolean {
    return next.groupInactiveSessionsByProject !== previous.groupInactiveSessionsByProject ||
        next.sessionListGroupGitWorktreesV1 !== previous.sessionListGroupGitWorktreesV1 ||
        next.sessionListActiveGroupingV1 !== previous.sessionListActiveGroupingV1 ||
        next.sessionListInactiveGroupingV1 !== previous.sessionListInactiveGroupingV1 ||
        next.sessionListSectionModeV1 !== previous.sessionListSectionModeV1 ||
        next.sessionListAttentionPromotionModeV1 !== previous.sessionListAttentionPromotionModeV1 ||
        next.sessionListWorkingPlacementModeV1 !== previous.sessionListWorkingPlacementModeV1 ||
        next.sessionListBackgroundWorkAttentionModeV1 !== previous.sessionListBackgroundWorkAttentionModeV1 ||
        next.sessionListSeparateBackgroundWork !== previous.sessionListSeparateBackgroundWork ||
        next.sessionListAttentionStandingDefaultV1 !== previous.sessionListAttentionStandingDefaultV1 ||
        next.workspacePathDisplayModeV1 !== previous.workspacePathDisplayModeV1;
}

function buildSettingsProjectionState<S extends SettingsDomain & SettingsDomainDependencies>(
    state: S,
    incomingSettings: Settings,
    nextVersion: number | null,
    nextScope: AccountSettingsScope | null,
): S {
    // Reuse the previous references for structurally unchanged keys so a server settings echo,
    // which re-parses and re-seals the whole record, does not invalidate every settings subscriber.
    const nextSettings = reconcileSettingsReferences(state.settings, incomingSettings);

    safeSetPreferredLanguageFromSettings(nextSettings.preferredLanguage);

    const shouldRebuildSessionListViewDataValue = shouldRebuildSessionListViewData(state.settings, nextSettings);
    const nextState = { ...state, settings: nextSettings };
    const sessionListViewData = shouldRebuildSessionListViewDataValue
        ? buildSessionListViewDataForRenderableState(nextState)
        : state.sessionListViewData;

    let sessionListViewDataByServerId = state.sessionListViewDataByServerId;
    if (shouldRebuildSessionListViewDataValue) {
        const activeServerId = getActiveServerIdForSessionListCache();
        sessionListViewDataByServerId = setActiveServerSessionListCache(sessionListViewDataByServerId, sessionListViewData);
        for (const [serverId, cachedRows] of Object.entries(state.sessionListViewDataByServerId)) {
            if (!cachedRows || areServerProfileIdentifiersEquivalent(serverId, activeServerId)) continue;
            // Warm inactive Home rows retain the session facts needed to regroup locally.
            // Reuse those facts so a preference change does not wait for another network snapshot.
            const rows = buildSessionListViewDataForCachedServer(nextState, serverId);
            sessionListViewDataByServerId = setServerSessionListCache(sessionListViewDataByServerId, serverId, rows);
        }
    }

    return {
        ...state,
        settings: nextSettings,
        settingsVersion: nextVersion,
        settingsScope: nextScope,
        sessionListViewData,
        sessionListViewDataByServerId,
    };
}

function loadParsedAccountSettings(scope: AccountSettingsScope): { settings: Settings; version: number | null } {
    const loaded = loadAccountSettings(scope);
    return {
        settings: settingsParse(loaded.settings),
        version: loaded.version,
    };
}

function shouldAcceptScopedSettings(scope: AccountSettingsScope, nextVersion: number): boolean {
    const loaded = loadAccountSettings(scope);
    return loaded.version == null || loaded.version < nextVersion;
}

function readLocalSettingsForUpdate(current: LocalSettings): LocalSettings {
    // A peer may have saved a preference before this tab receives its storage event.
    return Platform.OS === 'web' && !isTauriDesktop() ? loadLocalSettings() : current;
}

function persistLocalSettingsUpdate(previous: LocalSettings, delta: Partial<LocalSettings>): LocalSettings {
    const next = applyLocalSettings(previous, delta);
    saveLocalSettings(next);
    return next;
}

export function createSettingsDomain<S extends SettingsDomain & SettingsDomainDependencies>({
    set,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): SettingsDomain {
    const settingsScope = loadActiveAccountSettingsScope();
    const { settings: rawSettings, version } = settingsScope ? loadAccountSettings(settingsScope) : loadSettings();
    const settings = settingsParse(rawSettings);
    safeSetPreferredLanguageFromSettings(settings.preferredLanguage);
    const localSettings = loadLocalSettings();
    if (!isTauriDesktop()) {
        subscribeToBrowserLocalSettingsChanges(() => {
            const saved = loadLocalSettings();
            set((state) => {
                const previous = state.localSettings;
                const changedKeys = LOCAL_NOTIFICATION_SETTING_KEYS.filter((key) => previous[key] !== saved[key]);
                if (changedKeys.length === 0) return state;

                const localSettings = { ...previous };
                for (const key of changedKeys) {
                    Object.assign(localSettings, { [key]: saved[key] });
                }
                return { ...state, localSettings };
            });
        });
    }

    return {
        settings,
        settingsVersion: version,
        settingsScope,
        localSettings,
        applySettingsLocal: (delta) =>
            set((state) => {
                const newSettings = applySettings(state.settings, delta);
                if (state.settingsScope) {
                    saveAccountSettings(state.settingsScope, newSettings, state.settingsVersion ?? 0);
                } else {
                    saveSettings(newSettings, state.settingsVersion ?? 0);
                }

                return buildSettingsProjectionState(state, newSettings, state.settingsVersion, state.settingsScope);
            }),
        applySettings: (nextSettings, nextVersion) =>
            set((state) => {
                if (state.settingsScope) {
                    if (state.settingsVersion == null || state.settingsVersion < nextVersion) {
                        saveAccountSettings(state.settingsScope, nextSettings, nextVersion);
                        return buildSettingsProjectionState(state, nextSettings, nextVersion, state.settingsScope);
                    }
                    return state;
                }
                if (state.settingsVersion == null || state.settingsVersion < nextVersion) {
                    saveSettings(nextSettings, nextVersion);
                    return buildSettingsProjectionState(state, nextSettings, nextVersion, null);
                }
                return state;
            }),
        replaceSettings: (nextSettings, nextVersion) =>
            set((state) => {
                if (state.settingsScope) {
                    saveAccountSettings(state.settingsScope, nextSettings, nextVersion);
                    return buildSettingsProjectionState(state, nextSettings, nextVersion, state.settingsScope);
                }
                saveSettings(nextSettings, nextVersion);
                return buildSettingsProjectionState(state, nextSettings, nextVersion, null);
            }),
        activateSettingsScope: (scope, legacyScopes = []) =>
            set((state) => {
                prepareAccountSettingsScopeForActivation(scope, legacyScopes);
                prepareAccountProfileScopeForActivation(scope, legacyScopes);
                const loaded = loadParsedAccountSettings(scope);
                let localSettings = state.localSettings;
                if (legacyScopes.length > 0) {
                    const previous = readLocalSettingsForUpdate(state.localSettings);
                    if (legacyScopes.some((legacyScope) => areAccountSettingsScopesEqual(
                        previous.themeProfileLegacyAccountScope, legacyScope,
                    ))) {
                        localSettings = reconcileSettingsReferences(
                            state.localSettings,
                            persistLocalSettingsUpdate(previous, { themeProfileLegacyAccountScope: scope }),
                        );
                    }
                }
                saveActiveAccountSettingsScope(scope);
                return {
                    ...buildSettingsProjectionState(state, loaded.settings, loaded.version, scope),
                    localSettings,
                };
            }),
        clearSettingsScope: () => {
            saveActiveAccountSettingsScope(null);
            set((state) => buildSettingsProjectionState(state, { ...settingsDefaults }, null, null));
        },
        applySettingsForScope: (scope, nextSettings, nextVersion) =>
            set((state) => {
                if (!shouldAcceptScopedSettings(scope, nextVersion)) {
                    return state;
                }
                saveAccountSettings(scope, nextSettings, nextVersion);
                if (!areAccountSettingsScopesEqual(state.settingsScope, scope)) {
                    return state;
                }
                return buildSettingsProjectionState(state, nextSettings, nextVersion, scope);
            }),
        replaceSettingsForScope: (scope, nextSettings, nextVersion) =>
            set((state) => {
                saveAccountSettings(scope, nextSettings, nextVersion);
                if (!areAccountSettingsScopesEqual(state.settingsScope, scope)) {
                    return state;
                }
                return buildSettingsProjectionState(state, nextSettings, nextVersion, scope);
            }),
        applyLocalSettings: (delta, options) =>
            set((state) => {
                const previousLocalSettings = readLocalSettingsForUpdate(state.localSettings);
                const updatedLocalSettings = persistLocalSettingsUpdate(previousLocalSettings, delta);
                emitLocalSettingChangedEvents({
                    previousSettings: previousLocalSettings,
                    nextSettings: updatedLocalSettings,
                    source: options?.source,
                });
                const localSettings = reconcileSettingsReferences(state.localSettings, updatedLocalSettings);
                return localSettings === state.localSettings ? state : { ...state, localSettings };
            }),
    };
}
