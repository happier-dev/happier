export const ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION = 9;

/** Bring retained preferences to their current shape before a reader or writer uses them. */
export function migrateAccountSettingsFeaturePreferences(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const inputVersion = typeof raw.schemaVersion === 'number'
        ? raw.schemaVersion
        : ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION;
    const next = { ...raw };

    // Fixed promotion boundary: subsequent schema versions must preserve opt-outs.
    if (inputVersion < 9 && raw.featureToggles && typeof raw.featureToggles === 'object' && !Array.isArray(raw.featureToggles)) {
        const toggles = raw.featureToggles as Record<string, unknown>;
        if (toggles['files.markdownRichEditor'] === false) {
            const migrated = { ...toggles };
            delete migrated['files.markdownRichEditor'];
            next.featureToggles = migrated;
        }
    }
    // The unreleased boolean only carried an opt-out. An explicit layout wins.
    if (!Object.hasOwn(raw, 'botFacesLayout') && raw.homeBotFacesEnabled === false) {
        next.botFacesLayout = 'off';
    }
    delete next.homeBotFacesEnabled;
    if (inputVersion < ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION) {
        next.schemaVersion = ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION;
    }
    return next;
}
