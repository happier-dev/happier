export function migrateAccountFeatureToggles(featureToggles: unknown): Record<string, boolean> {
    const map = featureToggles && typeof featureToggles === 'object' && !Array.isArray(featureToggles)
        ? { ...(featureToggles as Record<string, unknown>) }
        : {};

    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(map)) {
        if (typeof value === 'boolean') {
            next[key] = value;
        }
    }

    const legacyFriendsToggle = next['inbox.friends'];
    if (typeof legacyFriendsToggle === 'boolean' && typeof next['social.friends'] !== 'boolean') {
        next['social.friends'] = legacyFriendsToggle;
    }
    delete next['inbox.friends'];

    return next;
}
