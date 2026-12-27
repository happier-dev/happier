import { settingsDefaults, settingsParse, type Settings } from '../settings/settings';
import type { AccountSettingsScope } from '../settings/scope/accountSettingsScope';
import { areServerProfileIdentifiersEquivalent, getActiveServerSnapshot } from '../server/serverProfiles';
import { readWebDestinationServerIdFromLocation } from '../server/url/webServerUrlOverride';
import { loadAccountSettings, loadActiveAccountSettingsScope } from './accountSettingsPersistence';
import { migrateNewSessionUiState } from './newSessionTargetUiState';
import { loadSettings } from './settingsPersistence';

/**
 * The Account last active on this device. Browser tabs share it but choose their Home themselves,
 * so for a tab with another Home it is unknown here.
 */
function loadStartupAccountScope(): AccountSettingsScope | null {
    const scope = loadActiveAccountSettingsScope();
    const homeId = readWebDestinationServerIdFromLocation() ?? getActiveServerSnapshot().serverId;
    return scope && areServerProfileIdentifiersEquivalent(scope.serverId, homeId) ? scope : null;
}

/** Display-only startup values. Account activation still owns scope and acknowledged version. */
export function loadStartupAccountSettings(): Readonly<{ scope: AccountSettingsScope | null; settings: Settings }> {
    let scope: AccountSettingsScope | null = null;
    try {
        scope = loadStartupAccountScope();
        const raw = scope ? loadAccountSettings(scope).settings : migrateNewSessionUiState(null, loadSettings().settings);
        return { scope, settings: settingsParse(raw) };
    } catch (error) {
        console.error('Failed to read account settings for startup', error);
        return { scope, settings: settingsDefaults };
    }
}

/**
 * The active Account's privacy choices as this device last acknowledged them, or null while
 * they are not known here yet (no active Account, or no settings version read from its Home).
 * Telemetry stays off until this is known, so a new device never reports with default-on settings.
 */
export function loadStartupAccountPrivacyChoices(): Readonly<{ analyticsOptOut: boolean; crashReportsOptOut: boolean }> | null {
    try {
        const scope = loadStartupAccountScope();
        if (!scope) return null;
        const loaded = loadAccountSettings(scope);
        if (loaded.version === null) return null;
        const raw = loaded.settings && typeof loaded.settings === 'object' && !Array.isArray(loaded.settings)
            ? loaded.settings as Record<string, unknown>
            : null;
        return {
            analyticsOptOut: typeof raw?.analyticsOptOut === 'boolean' ? raw.analyticsOptOut : false,
            crashReportsOptOut: typeof raw?.crashReportsOptOut === 'boolean' ? raw.crashReportsOptOut : false,
        };
    } catch (error) {
        console.error('Failed to read account privacy choices for startup', error);
        return null;
    }
}
