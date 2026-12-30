import { readThemeProfileLegacyAccountScope, writeThemeProfileLegacyAccountScope } from '@/sync/domains/state/themeProfileMigrationUiState';
import type { PushTokensRemoteAlertProjectionV2 } from '@happier-dev/protocol/push/pushTokenRegistration';
import type { MachineDisplayRenderable } from '../../domains/machines/machineDisplayRenderable';
import type { SessionListRenderableSession } from '../../domains/session/listing/sessionListRenderable';
import type { Machine, Session } from '../../domains/state/storageTypes';
import type { SessionListIndexItem } from '../../domains/sessionList/sessionListIndex';
import { applyLocalSettings, type LocalSettings } from '../../domains/settings/localSettings';
import { applySettings, markFastDefaultSettingsSnapshot, isFastDefaultSettingsSnapshot, projectRuntimeAccountSettings, settingsDefaults, type Settings } from '../../domains/settings/settings';
import {
    prepareAccountSettingsScopeForActivation,
    resolveAccountSettings,
    saveResolvedAccountSettings,
    saveActiveAccountSettingsScope,
} from '../../domains/state/accountSettingsPersistence';
import {
    areAccountSettingsScopesEqual,
    type AccountSettingsScope,
} from '../../domains/settings/scope/accountSettingsScope';
import { areAccountSettingsJsonValuesEqual } from '../../domains/settings/accountSettingsStructuralEquality';
import { reconcileSettingsReferences } from '../../domains/settings/reconcileSettingsReferences';
import {
    prepareAccountProfileScopeForActivation,
} from '../../domains/state/accountProfilePersistence';
import { cacheAcceptedSettings, loadLocalSettings, saveLocalSettings, saveLocalSettingsDelta, saveSettings, subscribeLocalSettingsChanges } from '../../domains/state/settingsPersistence';
import { loadStartupAccountSettings } from '../../domains/state/startupAccountSettings';
import { getActiveServerSnapshot } from '../../domains/server/serverRuntime';
import type { ConcurrentSessionListCacheByServerId } from '../../domains/session/listing/concurrentSessionListCache';
import {
    buildActiveServerSessionListIndex,
    buildMachineDisplaysByIdFromMachineList,
    buildSessionListIndexWithServerScope,
} from '../sessionListIndex/buildSessionListIndexWithServerScope';
import { resolveSessionListIndexSettingsImpact } from './settingsSessionListIndexImpact';
import { tracking } from '@/track';
import { applyCrashReportsOptOut } from '@/utils/system/sentry';
import { emitLocalSettingChangedEvents } from '@/track/settingsAnalytics/emitSettingChangedEvent';
import type { SettingsAnalyticsSource } from '@/track/settingsAnalytics/types';
import { areTranslationsReadyForSettings, getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings } from '@/text/i18n';
import { loadHomeViewState } from '@/sync/domains/server/serverProfiles';
import { normalizeServerSelectionGroupsForSettings } from '@/sync/domains/server/selection/serverSelectionSettingsAdapter';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';

import type { StoreGet, StoreSet } from './_shared';
import { projectSavedSecretReferenceSettings } from './settingsSavedSecretReferences';
import { readOrdinarySessionListRowsForServer } from './sessionListIndexFinalization';

function reconcileLocalSettingsReferences(previous: LocalSettings, next: LocalSettings): LocalSettings {
    if (previous === next) return previous;
    const previousRecord = previous as Record<string, unknown>;
    const nextRecord = next as Record<string, unknown>;
    const nextKeys = Object.keys(nextRecord);
    const previousKeys = Object.keys(previousRecord);
    const changedKeys: string[] = [];
    const reconciledRecord: Record<string, unknown> = {};
    for (let i = 0; i < nextKeys.length; i += 1) {
        const key = nextKeys[i]!;
        const hasPrev = Object.prototype.hasOwnProperty.call(previousRecord, key);
        const nextVal = nextRecord[key];
        if (hasPrev && (Object.is(previousRecord[key], nextVal) || areAccountSettingsJsonValuesEqual(previousRecord[key], nextVal))) {
            reconciledRecord[key] = previousRecord[key];
        } else {
            reconciledRecord[key] = nextVal;
            changedKeys.push(key);
        }
    }
    if (previousKeys.length !== nextKeys.length || changedKeys.length > 0) {
        for (let i = 0; i < previousKeys.length; i += 1) {
            const prevKey = previousKeys[i]!;
            if (!Object.prototype.hasOwnProperty.call(nextRecord, prevKey)) {
                changedKeys.push(prevKey);
            }
        }
    }
    if (changedKeys.length === 0) return previous;
    return markChangedStorageKeys(reconciledRecord as LocalSettings, previous, changedKeys);
}

function safeSetPreferredLanguageFromSettings(preferredLanguage: unknown): void {
    try {
        setPreferredLanguageFromSettings(preferredLanguage);
    } catch {
        // In Vitest/Vite SSR, circular module initialization can surface as TDZ errors on imports.
        // Preferred-language sync is best-effort and should never crash store initialization.
    }
}

export type SettingsDomain = {
    settings: Settings;
    /** Raw census inputs, published only when a reference-bearing Settings root changes. */
    savedSecretReferenceSettings: Readonly<Record<string, unknown>>;
    settingsVersion: number | null;
    settingsScope: AccountSettingsScope | null;
    /** Server-produced status for the accepted Settings version; never persisted as a preference. */
    settingsRemoteAlertPolicyStatus: PushTokensRemoteAlertProjectionV2['accountRemoteAlerts']['status'] | null;
    localSettings: LocalSettings;
    /** `pendingSettings`: this App's changes still waiting for the Home; without it, those kept on this device. */
    applySettingsLocal: (delta: Partial<Settings>, pendingOnDevice?: boolean, pendingSettings?: Partial<Settings>) => void;
    applySettings: (settings: Settings, version: number, remoteAlertPolicyStatus?: PushTokensRemoteAlertProjectionV2['accountRemoteAlerts']['status']) => void;
    activateSettingsScope: (scope: AccountSettingsScope, legacyScopes?: readonly AccountSettingsScope[]) => Promise<void>;
    clearSettingsScope: () => void;
    /** Returns false if this device could not store them. */
    applySettingsForScope: (scope: AccountSettingsScope, settings: Settings, version: number, remoteAlertPolicyStatus?: PushTokensRemoteAlertProjectionV2['accountRemoteAlerts']['status'], pendingSettings?: Partial<Settings>) => boolean;
    /**
     * `persist: false` applies a runtime-only value (the embed's text scale): the store changes, the
     * device's saved local settings and their change events do not.
     */
    applyLocalSettings: (delta: Partial<LocalSettings>, options?: { source?: SettingsAnalyticsSource; persist?: boolean }) => void;
};

type SettingsDomainDependencies = Readonly<{
    sessions: Record<string, Session>;
    machines: Record<string, Machine>;
    machineDisplayById: Record<string, MachineDisplayRenderable>;
    machineListByServerId: Record<string, Machine[] | null>;
    sessionListRowsByServerId: Readonly<Record<string, Readonly<Record<string, SessionListRenderableSession>>>>;
    ordinarySessionListMembershipByServerId?: Readonly<Record<string, readonly string[] | undefined>>;
    sessionListIndexByServerId: Readonly<Record<string, SessionListIndexItem[] | null | undefined>>;
    concurrentSessionListCacheByServerId: ConcurrentSessionListCacheByServerId;
    getProjectForSession?: (sessionId: string) => { key?: { machineId?: string | null; rootPath?: string | null } | null } | null;
}>;

type SettingsDomainState = SettingsDomain & SettingsDomainDependencies;

function rebuildSessionListIndexesForSettingsChange(
    state: SettingsDomainState,
    nextSettings: Settings,
): Readonly<Record<string, SessionListIndexItem[] | null | undefined>> {
    const activeServerId = String(getActiveServerSnapshot().serverId ?? '').trim();
    let nextSessionListIndexByServerId = state.sessionListIndexByServerId ?? {};

    if (activeServerId) {
        const previousActiveIndex = nextSessionListIndexByServerId[activeServerId] ?? null;
        const nextActiveIndex = buildActiveServerSessionListIndex({
            sessions: readOrdinarySessionListRowsForServer(state, activeServerId),
            sessionRecords: state.sessions,
            machines: state.machineDisplayById,
            machineRecords: state.machines,
            layoutV1: nextSettings.sessionListLayoutV1,
            getProjectForSession: state.getProjectForSession,
            previousIndex: previousActiveIndex,
        });
        if (nextSessionListIndexByServerId[activeServerId] !== nextActiveIndex) {
            nextSessionListIndexByServerId = { ...nextSessionListIndexByServerId, [activeServerId]: nextActiveIndex };
        }
    }

    let didUpdateConcurrent = false;
    const concurrentUpdates: Record<string, SessionListIndexItem[] | null> = {};
    for (const serverId in state.ordinarySessionListMembershipByServerId ?? {}) {
        if (serverId === activeServerId) continue;
        const entry = state.concurrentSessionListCacheByServerId?.[serverId];
        const nextIndex = buildSessionListIndexWithServerScope({
            sessions: readOrdinarySessionListRowsForServer(state, serverId),
            machines: buildMachineDisplaysByIdFromMachineList(state.machineListByServerId?.[serverId]),
            layoutV1: nextSettings.sessionListLayoutV1,
            serverScope: {
                serverId,
                serverName: entry?.serverName ?? undefined,
            },
            previousIndex: nextSessionListIndexByServerId[serverId] ?? null,
        });
        if (nextIndex === nextSessionListIndexByServerId[serverId]) continue;
        concurrentUpdates[serverId] = nextIndex;
        didUpdateConcurrent = true;
    }

    if (!didUpdateConcurrent) {
        return nextSessionListIndexByServerId;
    }

    return { ...nextSessionListIndexByServerId, ...concurrentUpdates };
}

function buildSettingsProjectionState<S extends SettingsDomain & SettingsDomainDependencies>(
    state: S,
    incomingSettings: Settings,
    nextVersion: number | null,
    nextScope: AccountSettingsScope | null,
    remoteAlertPolicyStatus?: PushTokensRemoteAlertProjectionV2['accountRemoteAlerts']['status'],
): S {
    // Single seam for every settings writer. A server echo re-parses the whole settings document,
    // so every object/array-valued key arrives as a fresh reference even when nothing changed;
    // `useSettings`/`useSetting` subscribe shallowly and would re-render app-wide on that echo.
    // Content always wins — a key is reused only when structurally deep-equal to the previous one.
    const homeViewState = loadHomeViewState();
    const projectedSettings = homeViewState
        ? {
            ...incomingSettings,
            serverSelectionGroups: normalizeServerSelectionGroupsForSettings(homeViewState.groups),
            serverSelectionActiveTargetKind: homeViewState.activeTargetKind,
            serverSelectionActiveTargetId: homeViewState.activeTargetId,
        }
        : incomingSettings;
    const nextSettings = reconcileSettingsReferences(state.settings, projectedSettings);

    const shouldRebuildSessionListIndex = resolveSessionListIndexSettingsImpact(
        state.settings,
        nextSettings,
    );
    const nextSessionListIndexByServerId = shouldRebuildSessionListIndex
        ? rebuildSessionListIndexesForSettingsChange(state, nextSettings)
        : (state.sessionListIndexByServerId ?? {});

    const settingsScope = state.settingsScope === nextScope || areAccountSettingsScopesEqual(state.settingsScope, nextScope)
        ? state.settingsScope : nextScope;
    const nextRemoteAlertPolicyStatus = remoteAlertPolicyStatus
        ?? (settingsScope === state.settingsScope && nextVersion === state.settingsVersion
            ? state.settingsRemoteAlertPolicyStatus : null);
    if (nextSettings === state.settings && nextVersion === state.settingsVersion && settingsScope === state.settingsScope
        && nextRemoteAlertPolicyStatus === state.settingsRemoteAlertPolicyStatus
        && nextSessionListIndexByServerId === state.sessionListIndexByServerId) return state;

    return {
        ...state,
        settings: nextSettings,
        savedSecretReferenceSettings: projectSavedSecretReferenceSettings(nextSettings, state.settings, state.savedSecretReferenceSettings),
        settingsVersion: nextVersion,
        settingsScope,
        settingsRemoteAlertPolicyStatus: nextRemoteAlertPolicyStatus,
        sessionListIndexByServerId: nextSessionListIndexByServerId,
    };
}

export function createSettingsDomain<S extends SettingsDomain & SettingsDomainDependencies>({
    set,
    get,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): SettingsDomain {
    // The realm's singleton store observes external writes before taking its initial snapshot.
    subscribeLocalSettingsChanges(delta => get().applyLocalSettings(delta, { persist: false }));
    const { settings: parsedSettings } = loadStartupAccountSettings();
    const homeViewState = loadHomeViewState();
    const settings = homeViewState
        ? (() => {
            if (isFastDefaultSettingsSnapshot(parsedSettings)) {
                const overlaid = Object.defineProperties(
                    {},
                    {
                        ...Object.getOwnPropertyDescriptors(parsedSettings),
                        serverSelectionGroups: {
                            value: normalizeServerSelectionGroupsForSettings(homeViewState.groups),
                            enumerable: true,
                            writable: true,
                            configurable: true,
                        },
                        serverSelectionActiveTargetKind: {
                            value: homeViewState.activeTargetKind,
                            enumerable: true,
                            writable: true,
                            configurable: true,
                        },
                        serverSelectionActiveTargetId: {
                            value: homeViewState.activeTargetId,
                            enumerable: true,
                            writable: true,
                            configurable: true,
                        },
                    },
                ) as Settings;
                return markFastDefaultSettingsSnapshot(overlaid);
            }
            return projectRuntimeAccountSettings({
                ...parsedSettings,
                serverSelectionGroups: normalizeServerSelectionGroupsForSettings(homeViewState.groups),
                serverSelectionActiveTargetKind: homeViewState.activeTargetKind,
                serverSelectionActiveTargetId: homeViewState.activeTargetId,
            });
        })()
        : parsedSettings;
    safeSetPreferredLanguageFromSettings(settings.preferredLanguage);
    const localSettings = loadLocalSettings();
    /** The document the Home accepted, below the settings shown with the changes still waiting. */
    const acceptedBelow = new WeakMap<Settings, Settings>();

    function projectSettings(state: S, incoming: Settings, nextVersion: number | null, nextScope: AccountSettingsScope | null,
        remoteAlertPolicyStatus?: PushTokensRemoteAlertProjectionV2['accountRemoteAlerts']['status']): S {
        const projected = buildSettingsProjectionState(state, incoming, nextVersion, nextScope, remoteAlertPolicyStatus);
        if (projected.settingsScope && projected.settingsVersion !== null) {
            const previousChoiceKnown = state.settingsScope === projected.settingsScope && state.settingsVersion !== null;
            if (projected.settings.analyticsOptOut && (!previousChoiceKnown || !state.settings.analyticsOptOut)) {
                tracking?.optOut();
            }
            if (!previousChoiceKnown || state.settings.crashReportsOptOut !== projected.settings.crashReportsOptOut) {
                applyCrashReportsOptOut(projected.settings.crashReportsOptOut);
            }
        }
        const selected = projected.settings.preferredLanguage;
        safeSetPreferredLanguageFromSettings(selected);
        if (!areTranslationsReadyForSettings(selected)) {
            void preloadTranslationsForSettings(selected).then(() => {
                set((current) => {
                    // A server echo, local edit or Account switch may supersede this request.
                    if (current.settings.preferredLanguage !== selected) return current;
                    const previousLanguage = getPreferredLanguage();
                    setPreferredLanguageFromSettings(selected);
                    if (getPreferredLanguage() === previousLanguage) return current;
                    // Activation and the existing settings subscription notification are atomic.
                    const settings = projectRuntimeAccountSettings({ ...current.settings });
                    acceptedBelow.set(settings, acceptedBelow.get(current.settings) ?? current.settings);
                    return { ...current, settings };
                });
            }).catch((error: unknown) => {
                console.error('Failed to load preferred language; keeping the current locale:', error);
            });
        }
        return projected;
    }

    /** Every change of an Account's settings: computed afresh from the newest accepted document and what still waits. */
    function settle(state: S, scope: AccountSettingsScope, event: Omit<Parameters<typeof resolveAccountSettings>[1], 'held'>,
        durableElsewhere = false, remoteAlertPolicyStatus?: PushTokensRemoteAlertProjectionV2['accountRemoteAlerts']['status']): { state: S; stored: boolean } {
        const isActiveScope = areAccountSettingsScopesEqual(state.settingsScope, scope);
        const resolved = resolveAccountSettings(scope, { ...event, ...(isActiveScope
            ? { held: { settings: acceptedBelow.get(state.settings) ?? state.settings, version: state.settingsVersion } } : {}) });
        const stored = saveResolvedAccountSettings(scope, resolved, durableElsewhere);
        if (!isActiveScope) return { state, stored };
        const projected = projectSettings(state, resolved.settings, resolved.version, scope,
            resolved.tookIncoming ? remoteAlertPolicyStatus : undefined);
        if (resolved.version !== null && !resolved.settings.analyticsOptOut
            && (event.incoming || resolved.version !== state.settingsVersion || event.local?.analyticsOptOut === false)) {
            tracking?.optIn();
        }
        acceptedBelow.set(projected.settings, resolved.accepted);
        return { state: projected, stored };
    }

    return {
        settings,
        savedSecretReferenceSettings: projectSavedSecretReferenceSettings(settings),
        settingsVersion: null,
        settingsScope: null,
        settingsRemoteAlertPolicyStatus: null,
        localSettings,
        applySettingsLocal: (delta, pendingOnDevice, pendingSettings) =>
            set((state) => {
                if (state.settingsScope) {
                    return settle(state, state.settingsScope, { local: delta, waiting: pendingSettings }, pendingOnDevice).state;
                }
                const newSettings = reconcileSettingsReferences(state.settings, applySettings(state.settings, delta));
                if (newSettings === state.settings) return state;
                saveSettings(newSettings, state.settingsVersion ?? 0);
                return projectSettings(state, newSettings, state.settingsVersion, null);
            }),
        applySettings: (nextSettings, nextVersion, remoteAlertPolicyStatus) => {
            const { settingsScope, applySettingsForScope } = get();
            if (settingsScope) {
                applySettingsForScope(settingsScope, nextSettings, nextVersion, remoteAlertPolicyStatus);
                return;
            }
            set((state) => {
                if (state.settingsVersion === nextVersion && remoteAlertPolicyStatus !== undefined) {
                    return projectSettings(state, state.settings, nextVersion, null, remoteAlertPolicyStatus);
                }
                if (state.settingsVersion == null || state.settingsVersion < nextVersion) {
                    cacheAcceptedSettings(nextSettings, nextVersion);
                    return projectSettings(state, nextSettings, nextVersion, null, remoteAlertPolicyStatus);
                }
                return state;
            });
        },
        activateSettingsScope: async (scope, legacyScopes = []) => {
            await prepareAccountSettingsScopeForActivation(scope, legacyScopes);
            prepareAccountProfileScopeForActivation(scope, legacyScopes);
            set((state) => {
                const { settings, accepted, version } = resolveAccountSettings(scope, {});
                if (legacyScopes.some(legacyScope => areAccountSettingsScopesEqual(
                    readThemeProfileLegacyAccountScope(), legacyScope,
                ))) writeThemeProfileLegacyAccountScope(scope);
                saveActiveAccountSettingsScope(scope);
                const projected = projectSettings(state, settings, version, scope);
                acceptedBelow.set(projected.settings, accepted);
                return projected;
            });
        },
        clearSettingsScope: () =>
            set((state) => {
                saveActiveAccountSettingsScope(null);
                return projectSettings(state, settingsDefaults, null, null);
            }),
        applySettingsForScope: (scope, settings, version, remoteAlertPolicyStatus, pendingSettings) => {
            let stored = false;
            set((state) => {
                const settled = settle(state, scope, { incoming: { settings, version }, waiting: pendingSettings }, true, remoteAlertPolicyStatus);
                stored = settled.stored;
                return settled.state;
            });
            return stored;
        },
        applyLocalSettings: (delta, options) =>
            set((state) => {
                const previousLocalSettings = state.localSettings;
                const persistedChange = options?.persist !== false ? saveLocalSettingsDelta(delta) : null;
                const incomingLocalSettings = persistedChange?.nextSettings ?? applyLocalSettings(state.localSettings, delta);
                if (persistedChange && persistedChange.nextSettings !== persistedChange.previousSettings) {
                    emitLocalSettingChangedEvents({
                        previousSettings: persistedChange.previousSettings,
                        nextSettings: persistedChange.nextSettings,
                        source: options?.source,
                    });
                }
                const updatedLocalSettings = reconcileLocalSettingsReferences(previousLocalSettings, incomingLocalSettings);
                if (updatedLocalSettings === previousLocalSettings) {
                    return state;
                }
                return {
                    ...state,
                    localSettings: updatedLocalSettings,
                };
            }),
    };
}
