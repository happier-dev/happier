/**
 * Storage keys that code running before the app's runtime reads too (the launch shell's theme, `boot/launchShellTheme.web.ts`),
 * so they import nothing.
 */

/** MMKV's web adapter uses its unconfigured default id and a backslash separator. */
export function getPersistenceStorageWebKey(key: string): string {
    return `mmkv.default\\${key}`;
}

/** The device's local settings (`settingsPersistence.ts`). */
export const LOCAL_SETTINGS_STORAGE_KEY = 'local-settings';
