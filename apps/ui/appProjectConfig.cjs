// Dependency-free project identity shared by application and trusted store submission.
const EXPO_PROJECT_CONFIG = Object.freeze({
    owner: "happier-dev",
    slug: "happier",
    easProjectId: "2a550bd7-e4d2-4f59-ab47-dcb778775cee",
});

function getDefaultExpoUpdatesUrl(easProjectId = EXPO_PROJECT_CONFIG.easProjectId) {
    return `https://u.expo.dev/${easProjectId}`;
}

/** @param {Record<string, string | undefined>} env */
function resolveExpoUpdatesProject(env) {
    const easProjectId = (
        env.EXPO_PUBLIC_EAS_PROJECT_ID || env.EAS_PROJECT_ID || env.EXPO_EAS_PROJECT_ID || ''
    ).trim() || EXPO_PROJECT_CONFIG.easProjectId;
    const updatesUrl = (env.EXPO_UPDATES_URL || '').trim() || getDefaultExpoUpdatesUrl(easProjectId);
    return { easProjectId, updatesUrl };
}

module.exports = { EXPO_PROJECT_CONFIG, getDefaultExpoUpdatesUrl, resolveExpoUpdatesProject };
