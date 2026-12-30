export const ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION = 9;

/** Bring retained preferences to their current shape before a reader or writer uses them. */
export function migrateAccountSettingsFeaturePreferences(raw: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const inputVersion = typeof raw.schemaVersion === 'number'
        ? raw.schemaVersion
        : ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION;
    const next = { ...raw };

    // Fixed promotion boundaries: subsequent schema versions must preserve opt-outs.
    if (inputVersion < 9 && raw.featureToggles && typeof raw.featureToggles === 'object' && !Array.isArray(raw.featureToggles)) {
        // Released 0.2.0 stored its defaults as v6, before the file editor was one.
        const promoted = inputVersion < 7 ? ['files.markdownRichEditor', 'files.editor'] : ['files.markdownRichEditor'];
        const toggles = Object.entries(raw.featureToggles);
        const kept = toggles.filter(([key, value]) => value !== false || !promoted.includes(key));
        if (kept.length < toggles.length) next.featureToggles = Object.fromEntries(kept);
    }
    if (inputVersion < 7 && raw.filesDiffPresentationStyle === 'split') next.filesDiffPresentationStyle = 'unified';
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
