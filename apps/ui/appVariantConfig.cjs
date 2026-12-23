const path = require('node:path');
const { EXPO_PROJECT_CONFIG, getDefaultExpoUpdatesUrl } = require('./appProjectConfig.cjs');

// Keep this module dependency-free so it can run in GitHub Actions before `pnpm install`.
// We load the canonical release ring catalog from the checked-in CJS entrypoint.
const releaseRings = require(path.resolve(__dirname, '..', '..', 'packages', 'release-runtime', 'releaseRings.cjs'));
const { getReleaseRingCatalogEntry, normalizeReleaseRingId } = releaseRings;

function resolveLogicalVariantFromRing(ring) {
    if (ring.expoAppEnv === 'production') return 'production';
    if (ring.expoAppEnv === 'development') return 'development';
    return 'preview';
}

function buildRingBackedConfig(ringId, overrides) {
    const ring = getReleaseRingCatalogEntry(ringId);
    return {
        id: ringId,
        logicalVariant: resolveLogicalVariantFromRing(ring),
        name: overrides.name,
        iosBundleId: overrides.iosBundleId,
        androidPackage: overrides.androidPackage,
        scheme: ring.appScheme,
        updatesChannel: ring.expoUpdatesChannel,
        featurePolicyEnv: ring.embeddedPolicyEnv,
        enableAssociatedDomains: overrides.enableAssociatedDomains,
    };
}

function buildProductionConfig(overrides) {
    const ring = getReleaseRingCatalogEntry('stable');
    return {
        id: 'production',
        logicalVariant: 'production',
        name: overrides.name,
        iosBundleId: overrides.iosBundleId,
        androidPackage: overrides.androidPackage,
        scheme: ring.appScheme,
        updatesChannel: ring.expoUpdatesChannel,
        featurePolicyEnv: ring.embeddedPolicyEnv,
        enableAssociatedDomains: overrides.enableAssociatedDomains,
    };
}

/**
 * @param {{ manifestRuntimeVersion: unknown, appEnvironment?: string, easProjectId?: string, updatesUrl?: string, requestedOtaRuntimeVersion?: string }} target
 */
function resolveFixedExpoRuntime({ manifestRuntimeVersion, appEnvironment, easProjectId, updatesUrl, requestedOtaRuntimeVersion }) {
    const appId = normalizeAppEnvironmentId(appEnvironment);
    const isAlpha = appId === 'alpha';
    const version = typeof manifestRuntimeVersion === 'string' ? manifestRuntimeVersion.trim() : '';
    if (!version) throw new Error('apps/ui/package.json must define happierExpoRuntimeVersion');

    const usesSignedUpdates = (appId === 'production' || appId === 'internalpreview')
        && easProjectId === EXPO_PROJECT_CONFIG.easProjectId
        && updatesUrl === getDefaultExpoUpdatesUrl();
    // Keep the new certificate's runtime separate from builds that embedded no verifier.
    const suffix = isAlpha ? '-alpha' : usesSignedUpdates ? '-ota-v1' : '';
    const runtimeVersion = `${version}${suffix}`;

    if (requestedOtaRuntimeVersion && requestedOtaRuntimeVersion !== runtimeVersion) {
        if (isAlpha) throw new Error('Alpha OTA must use the alpha runtime version from the app config.');
        if (usesSignedUpdates) {
            throw Object.assign(new Error(
                `Signed OTA must target runtime ${runtimeVersion} (requested ${requestedOtaRuntimeVersion}).`,
            ), { code: 'EXPO_SIGNED_RUNTIME_MISMATCH' });
        }
    }

    const updatesSigning = usesSignedUpdates ? {
        codeSigningCertificate: './certs/updates.pem',
        codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
    } : null;
    return { runtimeVersion, updatesSigning };
}

const alphaBundleId = getReleaseRingCatalogEntry('alpha').appBundleId;

const APP_ENVIRONMENT_CONFIGS = {
    internaldev: buildRingBackedConfig('internaldev', {
        name: 'Happier (internal dev)',
        iosBundleId: 'dev.happier.app.dev.internal',
        androidPackage: 'dev.happier.app.internaldev',
        enableAssociatedDomains: false,
    }),
    internalpreview: buildRingBackedConfig('internalpreview', {
        name: 'Happier (internal preview)',
        iosBundleId: 'dev.happier.app.internalpreview',
        androidPackage: 'dev.happier.app.internalpreview',
        enableAssociatedDomains: false,
    }),
    publicdev: buildRingBackedConfig('publicdev', {
        name: 'Happier (dev)',
        iosBundleId: 'dev.happier.app.publicdev',
        androidPackage: 'dev.happier.app.publicdev',
        enableAssociatedDomains: false,
    }),
    preview: buildRingBackedConfig('preview', {
        name: 'Happier (preview)',
        iosBundleId: 'dev.happier.app.preview',
        androidPackage: 'dev.happier.app.preview',
        enableAssociatedDomains: false,
    }),
    alpha: buildRingBackedConfig('alpha', {
        name: 'Happier (alpha)',
        iosBundleId: alphaBundleId,
        androidPackage: alphaBundleId,
        enableAssociatedDomains: false,
    }),
    production: buildProductionConfig({
        name: 'Happier',
        iosBundleId: 'dev.happier.app',
        androidPackage: 'dev.happier.app',
        enableAssociatedDomains: true,
    }),
};

function normalizeAppEnvironmentId(raw) {
    const value = String(raw ?? '').trim().toLowerCase();
    if (!value) return '';
    if (Object.prototype.hasOwnProperty.call(APP_ENVIRONMENT_CONFIGS, value)) {
        return value;
    }

    const ring = normalizeReleaseRingId(value);
    if (!ring) return '';
    return ring === 'stable' ? 'production' : ring;
}

function getAppEnvironmentConfig(raw) {
    const normalized = normalizeAppEnvironmentId(raw) || 'internaldev';
    return APP_ENVIRONMENT_CONFIGS[normalized];
}

module.exports = {
    APP_ENVIRONMENT_CONFIGS,
    getAppEnvironmentConfig,
    normalizeAppEnvironmentId,
    resolveFixedExpoRuntime,
};
