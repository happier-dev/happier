import { applySettings, settingsDefaults, settingsParse, type Settings } from '@/sync/domains/settings/settings';
import { readAccountAttentionDeliveryPolicy } from '@happier-dev/protocol/account/settings/accountSettings';
import { REMOTE_ALERT_ATTENTION_DELIVERY_EVENT_IDS } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { resolveAttentionDeliveryPreviewBehavior } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicyDecision';
import { areAccountSettingsJsonValuesEqual } from '@/sync/domains/settings/accountSettingsStructuralEquality';
import { areSnapshotProjectionsEquivalent } from './structuralSharing';
import { stripMigratedSessionOrganizationSettings } from '@/sync/domains/settings/parse/accountSettingsLegacyCleanup';
import {
    pickLocalOnlyAccountSettings,
    stripLocalOnlyAccountSettings,
} from '@/sync/domains/settings/localOnlyAccountSettings';
import {
    isServerIssuedIdentityId,
    migrateAccountSettingsServerIdentityKeys,
} from '@/sync/domains/settings/serverIdentityKeyMigration';
import {
    accountSettingsScopeKeySuffix,
    createAccountSettingsScope,
    areAccountSettingsScopesEqual,
    type AccountSettingsScope,
} from '@/sync/domains/settings/scope/accountSettingsScope';
import { hydrateAccountSettingsFromLocalPersistence } from '@/sync/domains/settings/accountSettingsNormalization';
import { assertNoUnsealedSettingsSecretValues } from '@/sync/encryption/secretSettings';

import { loadPendingSettings } from './persistence';
import { getPersistenceStorage } from './persistenceStorage';
import { loadSettings } from './settingsPersistence';
import { loadHomeViewState, migrateHomeViewStateFromSettings } from '@/sync/domains/server/serverProfiles';
import { stripServerSelectionSettingsProjection } from '@/sync/domains/server/selection/serverSelectionSettingsAdapter';
import { migrateNewSessionUiState, migrateNewSessionUiStateScope } from './newSessionTargetUiState';
import { migrateMachineAdministrationTargetPreferenceScope, migrateMachineAdministrationTargetPreferences } from './machineAdministrationUiState';
import { mayHoldFavoriteModelPresentation, migrateFavoriteModelPresentationsFromSettings } from './favoriteModelPresentationUiState';

import { publishAccountSettingsPersistenceMutation } from './accountSettingsPersistenceSubscriptions';
import { loadPendingAccountSettings, loadPendingAccountSettingsState, savePendingAccountSettings, pendingAccountSettingsKey, migratePendingThemeProfileInputToScope } from './pendingAccountSettingsPersistence';
export { loadPendingAccountSettings, loadPendingAccountSettingsState, savePendingAccountSettings, readPendingAccountSettingsPersistenceMutationToken, THEME_PROFILE_MIGRATION_PENDING_KEY } from './pendingAccountSettingsPersistence';
export { subscribePendingAccountSettingsPersistenceMutations } from './accountSettingsPersistenceSubscriptions';
export { subscribeAccountSettingsPersistenceMutations } from './accountSettingsPersistenceSubscriptions';

/**
 * Snapshot the canonical persisted bytes for one exact Account settings scope.
 * Enrollment uses this only as an in-process currentness token: persistence
 * remains the authority, and a restart always begins by reading current bytes.
 */
export function readAccountSettingsPersistenceMutationToken(scope: AccountSettingsScope): string | null {
    return getPersistenceStorage().getString(accountSettingsKey(scope)) ?? null;
}

// Startup themes use the same exact-scope cache written by the active store.
export function saveActiveAccountSettingsScope(scope: AccountSettingsScope | null): void {
    if (scope) getPersistenceStorage().set('active-account-settings-scope', JSON.stringify(scope));
    else getPersistenceStorage().delete('active-account-settings-scope');
}

export function loadActiveAccountSettingsScope(): AccountSettingsScope | null {
    const raw = getPersistenceStorage().getString('active-account-settings-scope');
    if (!raw) return null;
    try {
        const value: unknown = JSON.parse(raw);
        return isPlainRecord(value) ? createAccountSettingsScope(value.serverId, value.accountId) : null;
    } catch {
        console.error('Failed to parse active account settings scope');
        return null;
    }
}

function accountSettingsKey(scope: AccountSettingsScope): string {
    return `account-settings:v2:${accountSettingsScopeKeySuffix(scope)}`;
}


function legacyCachedAccountSettingsMigrationKey(
    scope: AccountSettingsScope,
    legacyScope: AccountSettingsScope,
): string {
    return `account-settings:legacy-cache-consumed:v1:${accountSettingsScopeKeySuffix(scope)}:${accountSettingsScopeKeySuffix(legacyScope)}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stableValueKey(value: unknown): string {
    if (!isPlainRecord(value)) return JSON.stringify(value);
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
        sorted[key] = value[key];
    }
    return JSON.stringify(sorted);
}

function mergeArrayValuesForScopeMigration(legacy: readonly unknown[], current: readonly unknown[]): unknown[] {
    const next: unknown[] = [];
    const seen = new Set<string>();
    for (const value of [...legacy, ...current]) {
        const key = stableValueKey(value);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(value);
    }
    return next;
}

function mergeValuesForScopeMigration(legacy: unknown, current: unknown, depth = 0): unknown {
    if (typeof current === 'undefined') return legacy;
    if (typeof legacy === 'undefined') return current;
    if (Array.isArray(legacy) && Array.isArray(current)) {
        return mergeArrayValuesForScopeMigration(legacy, current);
    }
    if (isPlainRecord(legacy) && isPlainRecord(current)) {
        const next: Record<string, unknown> = { ...legacy };
        for (const [key, value] of Object.entries(current)) {
            next[key] = mergeValuesForScopeMigration(legacy[key], value, depth + 1);
        }
        return next;
    }
    if (depth > 0 && typeof legacy === 'boolean' && typeof current === 'boolean') {
        return legacy || current;
    }
    return current;
}

function mergeSettingsForScopeMigration(
    legacy: Partial<Settings>,
    current: Partial<Settings>,
): Partial<Settings> {
    const legacyRecord = stripMigratedSessionOrganizationSettings(legacy as Record<string, unknown>);
    const currentRecord = stripMigratedSessionOrganizationSettings(current as Record<string, unknown>);
    const next: Record<string, unknown> = { ...legacyRecord };
    for (const [key, value] of Object.entries(currentRecord)) {
        if (
            (key === 'serverSelectionActiveTargetKind' || key === 'serverSelectionActiveTargetId')
            && (value === null || typeof value === 'undefined' || value === '')
        ) {
            continue;
        }
        next[key] = mergeValuesForScopeMigration(legacyRecord[key], value);
    }
    return next as Partial<Settings>;
}

const LEGACY_ACCOUNT_SCOPE_SESSION_PRESENTATION_SETTING_KEYS = [
    'serverSelectionGroups',
    'serverSelectionActiveTargetKind',
    'serverSelectionActiveTargetId',
] as const satisfies readonly (keyof Settings)[];

function pickSettingsKeys(settings: Settings, keys: readonly (keyof Settings)[]): Partial<Settings> {
    const picked: Partial<Settings> = {};
    const pickedRecord = picked as Record<string, unknown>;
    for (const key of keys) {
        pickedRecord[key] = settings[key];
    }
    return picked;
}

function pickNonDefaultLegacySessionPresentationSettings(settings: Settings): Partial<Settings> {
    const picked: Partial<Settings> = {};
    const pickedRecord = picked as Record<string, unknown>;
    for (const key of LEGACY_ACCOUNT_SCOPE_SESSION_PRESENTATION_SETTING_KEYS) {
        const value = settings[key];
        if (areAccountSettingsJsonValuesEqual(value, settingsDefaults[key])) continue;
        pickedRecord[key] = value;
    }
    return picked;
}

function pickLegacySettingsToPreserveDuringAccountScopeActivation(settings: Settings): Partial<Settings> {
    return {
        mobileWorkspaceExperienceV1: settings.mobileWorkspaceExperienceV1,
    };
}

function uniqueServerIds(ids: readonly string[]): string[] {
    const next: string[] = [];
    const seen = new Set<string>();
    for (const idRaw of ids) {
        const id = String(idRaw ?? '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        next.push(id);
    }
    return next;
}

function uniqueAccountSettingsScopes(scopes: readonly AccountSettingsScope[]): AccountSettingsScope[] {
    const next: AccountSettingsScope[] = [];
    const seen = new Set<string>();
    for (const scope of scopes) {
        const key = accountSettingsScopeKeySuffix(scope);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(scope);
    }
    return next;
}

function splitLocalOnlySettings(settings: Partial<Settings>): {
    localOnlySettings: Partial<Settings>;
    serverBackedSettings: Partial<Settings>;
} {
    const serverBackedSettings = stripMigratedSessionOrganizationSettings(
        stripLocalOnlyAccountSettings(settings) as Record<string, unknown>,
    ) as Partial<Settings>;
    const serverBackedRecord = serverBackedSettings as Record<string, unknown>;
    const localOnlySettings: Partial<Settings> = {};
    const localOnlyRecord = localOnlySettings as Record<string, unknown>;
    for (const [key, value] of Object.entries(settings as Record<string, unknown>)) {
        if (Object.prototype.hasOwnProperty.call(serverBackedRecord, key)) continue;
        localOnlyRecord[key] = value;
    }
    return { localOnlySettings, serverBackedSettings };
}

function hasLegacyNewSessionUiStateKey(raw: string): boolean {
    return raw.includes('lastUsedBackendTarget')
        || raw.includes('lastUsedAgent')
        || raw.includes('lastNewSessionAgentPickerViewV1')
        || raw.includes('newSessionOrdinaryEntryDraftId');
}

function hasLegacyMachineAdministrationTargetKey(raw: string): boolean {
    return raw.includes('machineAdministrationTargetsLocalV1');
}

function saveAccountSettingsEnvelope(
    scope: AccountSettingsScope,
    settings: Settings,
    version: number | null,
    durableElsewhere = false,
): void {
    assertNoUnsealedSettingsSecretValues(settings);
    persistAccountSettingsEnvelope(scope, settings, version, durableElsewhere);
}

function persistAccountSettingsEnvelope(
    scope: AccountSettingsScope,
    settings: Settings,
    version: number | null,
    durableElsewhere: boolean,
): void {
    const storage = getPersistenceStorage();
    const key = accountSettingsKey(scope);
    const previous = storage.getString(key);
    let previousEnvelope: unknown;
    let parsedPrevious = false;
    let migratedLegacyDevicePreferences = false;
    if (previous && (hasLegacyNewSessionUiStateKey(previous)
        || hasLegacyMachineAdministrationTargetKey(previous)
        || mayHoldFavoriteModelPresentation(previous))) {
        parsedPrevious = true;
        try { previousEnvelope = JSON.parse(previous); } catch {
            // A malformed cache has no admitted history to import.
        }
        if (isPlainRecord(previousEnvelope)) {
            // A refused import must leave its source intact, including when an
            // unrelated preference save arrives before the next startup/read.
            const migratedFavoritePresentations = migrateFavoriteModelPresentationsFromSettings(scope, previousEnvelope.settings);
            const migratedMachineTargets = migrateMachineAdministrationTargetPreferences(scope, migratedFavoritePresentations);
            migratedLegacyDevicePreferences = migratedMachineTargets !== previousEnvelope.settings;
            migrateNewSessionUiState(scope, migratedMachineTargets);
        }
    }
    const sanitizedSettings = stripMigratedSessionOrganizationSettings(
        migrateNewSessionUiState(scope, migrateMachineAdministrationTargetPreferences(scope,
            migrateFavoriteModelPresentationsFromSettings(scope, settings))) as Record<string, unknown>,
    ) as Settings;
    const persistedSettings = loadHomeViewState()
        ? stripServerSelectionSettingsProjection(sanitizedSettings)
        : sanitizedSettings;
    // Native notification extensions cannot run the application Settings parser.
    // Keep this derived presentation in the same atomic record as its sole source:
    // local edits also pass here before their Home settings-version CAS succeeds.
    const policy = readAccountAttentionDeliveryPolicy(persistedSettings);
    const nativeNotificationPreviews = {
        v: 1,
        events: Object.fromEntries(
            REMOTE_ALERT_ATTENTION_DELIVERY_EVENT_IDS.map((event) => [
                event,
                resolveAttentionDeliveryPreviewBehavior({ policy, event, channel: 'expo_push' }),
            ]),
        ),
    };
    const envelope = { settings: persistedSettings, version, nativeNotificationPreviews };
    const serialized = JSON.stringify(envelope);
    if (previous === serialized) return;
    if (previous) {
        if (!parsedPrevious) {
            try { previousEnvelope = JSON.parse(previous); } catch {
                // A malformed prior cache must be replaced by the current complete envelope.
            }
        }
        if (!migratedLegacyDevicePreferences && previousEnvelope !== undefined && areSnapshotProjectionsEquivalent(previousEnvelope, envelope)) return;
    }
    try {
        storage.set(key, serialized);
    } catch (cause) {
        if (durableElsewhere) return;
        throw new Error('Settings could not be saved on this device.', { cause });
    }
    // Exact-Home consumers also observe admission of synchronized policy, even
    // when its consumed preferences equal the unsynchronized envelope's values.
    const previousSettings = isPlainRecord(previousEnvelope) && isPlainRecord(previousEnvelope.settings)
        && (typeof previousEnvelope.version === 'number') === (version !== null)
        ? previousEnvelope.settings : undefined;
    publishAccountSettingsPersistenceMutation(scope, previousSettings, persistedSettings);
}

export function loadAccountSettings(scope: AccountSettingsScope): { settings: unknown; version: number | null } {
    const raw = getPersistenceStorage().getString(accountSettingsKey(scope));
    if (!raw) return { settings: {}, version: null };
    let parsed: { settings?: unknown; version?: unknown };
    try {
        parsed = JSON.parse(raw) as { settings?: unknown; version?: unknown };
    } catch {
        return { settings: {}, version: null };
    }
    try {
        const migrated = migrateNewSessionUiState(scope, migrateMachineAdministrationTargetPreferences(scope,
            migrateFavoriteModelPresentationsFromSettings(scope, parsed.settings)));
        if (migrated !== parsed.settings) {
            getPersistenceStorage().set(accountSettingsKey(scope), JSON.stringify({ ...parsed, settings: migrated }));
            parsed.settings = migrated;
        }
    } catch {
        console.warn('[machines] Retained target history could not be migrated; keeping its source.');
    }
    const hydratedSettings = hydrateAccountSettingsFromLocalPersistence(parsed.settings);
    const parsedSettings = isPlainRecord(hydratedSettings)
        ? stripMigratedSessionOrganizationSettings(hydratedSettings)
        : hydratedSettings;
    const globalHomeView = loadHomeViewState();
    const projectedSettings = globalHomeView && isPlainRecord(parsedSettings)
        ? {
            ...parsedSettings,
            serverSelectionGroups: globalHomeView.groups,
            serverSelectionActiveTargetKind: globalHomeView.activeTargetKind,
            serverSelectionActiveTargetId: globalHomeView.activeTargetId,
        }
        : parsedSettings;
    return {
        settings: projectedSettings,
        version: typeof parsed.version === 'number' ? parsed.version : null,
    };
}

export function readPersistedAccountSettingsForScope(scope: AccountSettingsScope, requireAccepted = false): Settings | null {
    const { settings, version } = loadAccountSettings(scope);
    return requireAccepted && version === null ? null : settingsParse(settings);
}

type ScopedAccountSettingsRead = Readonly<{
    scope: AccountSettingsScope;
    focusedScope: AccountSettingsScope | null | undefined;
    focusedSettings: Settings;
}>;

type AcceptedAccountSettingsRead = ScopedAccountSettingsRead & Readonly<{
    requireAccepted: true;
    focusedSettingsVersion: number | null;
}>;

export function readAccountSettingsForScope(params: AcceptedAccountSettingsRead): Settings | null;
export function readAccountSettingsForScope(params: ScopedAccountSettingsRead & { requireAccepted?: false }): Settings;
export function readAccountSettingsForScope(
    params: AcceptedAccountSettingsRead | (ScopedAccountSettingsRead & { requireAccepted?: false }),
): Settings | null {
    if (areAccountSettingsScopesEqual(params.focusedScope, params.scope)) {
        return params.requireAccepted && params.focusedSettingsVersion === null ? null : params.focusedSettings;
    }
    const settings = readPersistedAccountSettingsForScope(params.scope, params.requireAccepted);
    return params.requireAccepted ? settings : settings ?? settingsDefaults;
}

export function saveAccountSettings(scope: AccountSettingsScope, settings: Settings, version: number): void {
    saveAccountSettingsEnvelope(scope, settings, version);
}

/** The edit is durable in the pending journal or the Home has accepted the snapshot. */
export function cacheAccountSettings(scope: AccountSettingsScope, settings: Settings, version: number): void {
    saveAccountSettingsEnvelope(scope, settings, version, true);
}

export async function prepareAccountSettingsScopeForActivation(
    scope: AccountSettingsScope,
    legacyScopes: readonly AccountSettingsScope[] = [],
): Promise<void> {
    const storage = getPersistenceStorage();
    const scopedSettingsExists = typeof storage.getString(accountSettingsKey(scope)) === 'string';
    const legacySettingsExists = typeof storage.getString('settings') === 'string';
    const scopedPendingSettingsExists = typeof storage.getString(pendingAccountSettingsKey(scope)) === 'string';
    const legacyPendingSettingsExists = typeof storage.getString('pending-settings') === 'string';
    // A scoped cache can already exist when an older global cache still holds
    // an explicit Machine choice. Import that device value before retiring the
    // global alias; otherwise the later deletion would silently lose it.
    if (legacySettingsExists) {
        migrateMachineAdministrationTargetPreferences(scope,
            migrateFavoriteModelPresentationsFromSettings(scope, loadSettings().settings));
    }
    if (!scopedSettingsExists && legacySettingsExists) {
        const legacySettings = settingsParse(migrateNewSessionUiState(scope,
            migrateMachineAdministrationTargetPreferences(scope,
                migrateFavoriteModelPresentationsFromSettings(scope, loadSettings().settings))));
        migrateNewSessionUiStateScope(null, scope);
        const migratedSettings = applySettings(
            settingsDefaults,
            {
                ...pickLocalOnlyAccountSettings(legacySettings),
                ...pickLegacySettingsToPreserveDuringAccountScopeActivation(legacySettings),
            },
        );
        saveAccountSettingsEnvelope(scope, migratedSettings, null);
    }

    if (legacySettingsExists) {
        storage.delete('settings');
    }

    if (legacyPendingSettingsExists) migratePendingThemeProfileInputToScope(null, scope);

    if (!scopedPendingSettingsExists && legacyPendingSettingsExists) {
        const legacyPendingSettings = loadPendingSettings();
        if (Object.keys(legacyPendingSettings).length > 0) {
            savePendingAccountSettings(scope, legacyPendingSettings);
        }
    }

    if (legacyPendingSettingsExists) {
        storage.delete('pending-settings');
    }

    const legacyScopesForActivation = uniqueAccountSettingsScopes(legacyScopes);
    const legacyServerIdsForKeyMigration = uniqueServerIds(
        legacyScopesForActivation
            .map((legacyScope) => legacyScope.serverId)
            .filter((serverId) => serverId !== scope.serverId),
    );

    function migrateNestedServerIds<T extends Record<string, unknown>>(settings: T) {
        return migrateAccountSettingsServerIdentityKeys({
            settings,
            currentServerId: scope.serverId,
            legacyServerIds: legacyServerIdsForKeyMigration,
            rewriteUnknownServerIds: isServerIssuedIdentityId(scope.serverId),
        });
    }

    for (const legacyScope of legacyScopesForActivation) {
        if (legacyScope.serverId === scope.serverId && legacyScope.accountId === scope.accountId) continue;

        migratePendingThemeProfileInputToScope(legacyScope, scope);
        const legacyPendingState = loadPendingAccountSettingsState(legacyScope);
        const legacyPendingMigration = migrateNestedServerIds(legacyPendingState.settings as Record<string, unknown>);
        const {
            localOnlySettings: legacyPendingLocalOnlySettings,
            serverBackedSettings: legacyPending,
        } = splitLocalOnlySettings(legacyPendingMigration.settings as Partial<Settings>);
        if (Object.keys(legacyPending).length > 0) {
            const currentPending = loadPendingAccountSettings(scope);
            savePendingAccountSettings(scope, mergeSettingsForScopeMigration(legacyPending, currentPending));
            savePendingAccountSettings(legacyScope, {});
        }
        if (Object.keys(legacyPendingLocalOnlySettings).length > 0) {
            const current = loadAccountSettings(scope);
            const currentSettings = settingsParse(current.settings);
            const currentEnvelopeExists = typeof storage.getString(accountSettingsKey(scope)) === 'string';
            const currentLocalOnlySettings = currentEnvelopeExists
                ? pickLocalOnlyAccountSettings(currentSettings)
                : {};
            const mergedLocalOnlySettings = mergeSettingsForScopeMigration(
                legacyPendingLocalOnlySettings,
                currentLocalOnlySettings,
            );
            saveAccountSettingsEnvelope(scope, applySettings(currentSettings, mergedLocalOnlySettings), current.version);
            savePendingAccountSettings(legacyScope, {});
        }

        const legacyEnvelopeRaw = storage.getString(accountSettingsKey(legacyScope));
        const legacyCachedMigrationKey = legacyCachedAccountSettingsMigrationKey(scope, legacyScope);
        if (typeof legacyEnvelopeRaw !== 'string') continue;
        const legacyCachedSettingsAlreadyConsumed = storage.getString(legacyCachedMigrationKey) === '1';
        if (legacyCachedSettingsAlreadyConsumed) continue;

        const legacySettings = settingsParse(loadAccountSettings(legacyScope).settings);
        migrateNewSessionUiStateScope(legacyScope, scope);
        migrateMachineAdministrationTargetPreferenceScope(legacyScope, scope);
        const localOnlyMigration = migrateNestedServerIds(
            pickLocalOnlyAccountSettings(legacySettings) as Record<string, unknown>,
        );
        const localOnlySettings = localOnlyMigration.settings as Partial<Settings>;
        const legacySessionPresentationMigration = migrateNestedServerIds(
            pickNonDefaultLegacySessionPresentationSettings(legacySettings) as Record<string, unknown>,
        );
        const {
            serverBackedSettings: legacySessionPresentationSettings,
        } = splitLocalOnlySettings(legacySessionPresentationMigration.settings as Partial<Settings>);
        if (Object.keys(localOnlySettings).length === 0 && Object.keys(legacySessionPresentationSettings).length === 0) {
            storage.set(legacyCachedMigrationKey, '1');
            continue;
        }

        const current = loadAccountSettings(scope);
        const currentSettings = settingsParse(current.settings);
        const currentEnvelopeExists = typeof storage.getString(accountSettingsKey(scope)) === 'string';
        const currentLocalOnlySettings = currentEnvelopeExists
            ? pickLocalOnlyAccountSettings(currentSettings)
            : {};
        const mergedLocalOnlySettings = mergeSettingsForScopeMigration(localOnlySettings, currentLocalOnlySettings);
        const currentSessionPresentationSettings = pickSettingsKeys(
            currentSettings,
            Object.keys(legacySessionPresentationSettings) as (keyof Settings)[],
        );
        const mergedSessionPresentationSettings = mergeSettingsForScopeMigration(
            legacySessionPresentationSettings,
            currentSessionPresentationSettings,
        );
        const currentPending = loadPendingAccountSettings(scope);
        const mergedPendingSettings = mergeSettingsForScopeMigration(
            mergedSessionPresentationSettings,
            currentPending,
        );
        if (Object.keys(mergedSessionPresentationSettings).length > 0) {
            savePendingAccountSettings(scope, mergedPendingSettings);
        }

        const mergedSettings = applySettings(currentSettings, {
            ...mergedLocalOnlySettings,
            ...mergedPendingSettings,
        });
        saveAccountSettingsEnvelope(scope, mergedSettings, current.version);
        storage.set(legacyCachedMigrationKey, '1');
    }

    if (legacyServerIdsForKeyMigration.length > 0 || isServerIssuedIdentityId(scope.serverId)) {
        const currentPendingMigration = migrateNestedServerIds(loadPendingAccountSettings(scope) as Record<string, unknown>);
        if (currentPendingMigration.changed) {
            savePendingAccountSettings(scope, currentPendingMigration.settings as Partial<Settings>);
        }

        const currentEnvelopeExists = typeof storage.getString(accountSettingsKey(scope)) === 'string';
        if (currentEnvelopeExists) {
            const current = loadAccountSettings(scope);
            const currentSettings = settingsParse(current.settings);
            const currentSettingsMigration = migrateNestedServerIds(currentSettings as Record<string, unknown>);
            if (currentSettingsMigration.changed) {
                const migratedSettings = currentSettingsMigration.settings as Settings;
                saveAccountSettingsEnvelope(scope, migratedSettings, current.version);
            }
        }
    }

    // Seed device-global Home-view state from the currently focused scope exactly once,
    // after legacy/identity migrations have normalized the source values.
    if (!loadHomeViewState()) {
        const source = settingsParse(loadAccountSettings(scope).settings);
        await migrateHomeViewStateFromSettings(source as Record<string, unknown>);
    }
}
