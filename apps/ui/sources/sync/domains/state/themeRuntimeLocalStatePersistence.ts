import {
    DEFAULT_THEME_PROFILES_LOCAL_STATE,
    ThemeProfileDeviceSelectionSchema,
    readThemeProfileReferenceSelection,
    resolveThemeProfilesState,
} from '@/theme/profiles/themeProfilePersistence';
import type { ThemeProfilesLocalStateV1 } from '@/theme/profiles/themeProfileTypes';
import {
    THEME_SURFACE_FINISH_ROLES,
    type ThemeSurfaceFinish,
    type ThemeSurfaceFinishOverrides,
    type ThemeSurfaceFinishRole,
} from '@/theme/themeStyleScales';
import { getPersistenceStorage } from './persistenceStorage';
import { LOCAL_SETTINGS_STORAGE_KEY } from './persistenceStorageKeys';
import { migrateThemeProfileLegacyScopeFromSettings } from './themeProfileMigrationUiState';

export type ThemePreference = 'light' | 'dark' | 'adaptive';

export type ThemeRuntimeLocalState = Readonly<{
    themePreference: ThemePreference;
    themeProfiles: ThemeProfilesLocalStateV1;
    uiSurfaceFinish: ThemeSurfaceFinish;
    uiSurfaceFinishOverrides: ThemeSurfaceFinishOverrides;
}>;

function parseThemePreference(value: unknown): ThemePreference {
    return value === 'light' || value === 'dark' || value === 'adaptive' ? value : 'adaptive';
}

function parseSurfaceFinish(value: unknown): ThemeSurfaceFinish {
    return value === 'flat' || value === 'soft' ? value : 'soft';
}

function parseSurfaceFinishOverrides(value: unknown): ThemeSurfaceFinishOverrides {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const record = value as Record<string, unknown>;
    const overrides: Partial<Record<ThemeSurfaceFinishRole, ThemeSurfaceFinish>> = {};
    for (const role of THEME_SURFACE_FINISH_ROLES) {
        const candidate = record[role];
        if (candidate === 'flat' || candidate === 'soft') {
            overrides[role] = candidate;
        }
    }
    return overrides;
}

function readStoredLocalSettingsForThemeStartup(): Record<string, unknown> {
    try {
        const storage = getPersistenceStorage();
        const raw = storage.getString(LOCAL_SETTINGS_STORAGE_KEY);
        if (!raw) return {};
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return {};
        }
        let migrated: unknown = parsed;
        try {
            migrated = migrateThemeProfileLegacyScopeFromSettings(parsed);
            if (migrated !== parsed) {
                storage.set(LOCAL_SETTINGS_STORAGE_KEY, JSON.stringify(migrated));
            }
        } catch {
            // Preserve predecessor source scope until UI state storage admits the import.
        }
        return migrated && typeof migrated === 'object' && !Array.isArray(migrated)
            ? (migrated as Record<string, unknown>)
            : {};
    } catch (error) {
        console.error('Failed to parse local settings', error);
        return {};
    }
}

export function loadThemeRuntimeLocalState(): ThemeRuntimeLocalState {
    const stored = readStoredLocalSettingsForThemeStartup();
    const themeProfiles = resolveThemeProfilesState(
        [],
        DEFAULT_THEME_PROFILES_LOCAL_STATE,
        readThemeProfileReferenceSelection(ThemeProfileDeviceSelectionSchema.parse(stored.themeProfileSelection)),
    );

    return {
        themePreference: parseThemePreference(stored.themePreference),
        themeProfiles,
        uiSurfaceFinish: parseSurfaceFinish(stored.uiSurfaceFinish),
        uiSurfaceFinishOverrides: parseSurfaceFinishOverrides(stored.uiSurfaceFinishOverrides),
    };
}

export function loadThemePreference(): ThemePreference {
    return loadThemeRuntimeLocalState().themePreference;
}
