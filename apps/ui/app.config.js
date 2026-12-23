const path = require('node:path');
const { existsSync, readdirSync } = require('node:fs');
const { createRequire } = require('node:module');

const appConfigRequire = createRequire(__filename);

function requireFromAppConfig(modulePath) {
    const resolvedPath = path.isAbsolute(modulePath)
        ? modulePath
        : path.resolve(__dirname, modulePath);
    return appConfigRequire(resolvedPath);
}

const { getAppEnvironmentConfig, resolveFixedExpoRuntime } = requireFromAppConfig('./appVariantConfig.cjs');
const { EXPO_PROJECT_CONFIG, resolveExpoUpdatesProject } = requireFromAppConfig('./appProjectConfig.cjs');
const { resolveWebVadAssetDirectory } = requireFromAppConfig('./tools/voice/webVadAssets.cjs');

const cloudBrokerPinJson = process.env.HAPPIER_CLOUD_BROKER_PIN_JSON;
const happierCloudBrokerPin = cloudBrokerPinJson ? JSON.parse(cloudBrokerPinJson) : undefined;

function normalizeVariantOverride(raw) {
    const value = String(raw ?? '').trim().toLowerCase();
    if (!value) return '';
    if (value === 'preview' || value.includes('preview')) return 'preview';
    if (value === 'development' || value === 'dev' || value.endsWith('dev') || value.includes('development')) return 'development';
    if (
        value === 'production' ||
        value === 'prod' ||
        value === 'stable' ||
        value.includes('production') ||
        value.includes('stable')
    ) {
        return 'production';
    }
    return '';
}

// Live Activity identity marks: one template asset per Agent plugin's canonical agent-mark.svg,
// keyed by the plugin (Agent) id the snapshot's identity.assetKey carries, plus the native surfaces'
// own templates in widgets/native/assets: the notch's glyph for each item kind (activityItemGlyphIcon.ts),
// keyed by the snapshot's item.glyph, and the one-bit Happier mark (packages/brand/glyph-mark.mjs).
function resolveLiveActivityAgentMarkAssets() {
    const pluginsDir = path.join(__dirname, '../../packages/plugins');
    const assets = {};
    for (const file of readdirSync(path.join(__dirname, 'widgets/native/assets'))) {
        if (file.endsWith('.svg')) {
            assets[file.slice(0, -'.svg'.length)] = `widgets/native/assets/${file}`;
        }
    }
    for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
        const markPath = path.join(pluginsDir, entry.name, 'assets', 'agent-mark.svg');
        if (entry.isDirectory() && existsSync(markPath)) {
            assets[`agent-mark-${entry.name}`] = path.relative(__dirname, markPath);
        }
    }
    return assets;
}

function readBoolEnv(name, defaultValue = false) {
    const raw = String(process.env[name] ?? '').trim().toLowerCase();
    if (!raw) return defaultValue;
    if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true;
    if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false;
    return defaultValue;
}

function readTerminalNativeEvidenceBuildIdentity() {
    const buildEvidenceId = String(process.env.HAPPIER_TERMINAL_NATIVE_BUILD_EVIDENCE_ID ?? '').trim();
    const sourceStateSha256 = String(process.env.HAPPIER_TERMINAL_NATIVE_SOURCE_STATE_SHA256 ?? '').trim().toLowerCase();
    const dependencyClosureSha256 = String(process.env.HAPPIER_TERMINAL_NATIVE_DEPENDENCY_CLOSURE_SHA256 ?? '').trim().toLowerCase();
    const values = [buildEvidenceId, sourceStateSha256, dependencyClosureSha256];
    if (values.every((value) => value.length === 0)) return null;
    if (!/^term-build-[A-Za-z0-9_-]{16,128}$/.test(buildEvidenceId)) {
        throw new Error('HAPPIER_TERMINAL_NATIVE_BUILD_EVIDENCE_ID must use term-build- plus 16-128 URL-safe characters');
    }
    if (!/^[a-f0-9]{64}$/.test(sourceStateSha256)) {
        throw new Error('HAPPIER_TERMINAL_NATIVE_SOURCE_STATE_SHA256 must be a lowercase SHA-256 digest');
    }
    if (!/^[a-f0-9]{64}$/.test(dependencyClosureSha256)) {
        throw new Error('HAPPIER_TERMINAL_NATIVE_DEPENDENCY_CLOSURE_SHA256 must be a lowercase SHA-256 digest');
    }
    return { buildEvidenceId, sourceStateSha256, dependencyClosureSha256 };
}

function resolveOptionalAppLocalConfigModule() {
    const explicitPath = (process.env.EXPO_APP_LOCAL_CONFIG_PATH || '').trim();
    const candidates = explicitPath ? [explicitPath] : ['./app.local.js'];

    for (const candidatePath of candidates) {
        try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const mod = requireFromAppConfig(candidatePath);
            return mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod;
        } catch (error) {
            if (explicitPath) {
                throw error;
            }
        }
    }

    return null;
}

const appLocalConfigModule = resolveOptionalAppLocalConfigModule();
if (appLocalConfigModule && typeof appLocalConfigModule === 'object') {
    const envOverrides = appLocalConfigModule.env;
    if (envOverrides && typeof envOverrides === 'object') {
        for (const [key, value] of Object.entries(envOverrides)) {
            if (typeof key === 'string') {
                process.env[key] = value == null ? '' : String(value);
            }
        }
    }
}

const DEFAULTS = {
    ...EXPO_PROJECT_CONFIG,
    linkHost: "cloud.happier.dev",
};

// Allow opt-in overrides for local dev tooling without changing upstream defaults.
const nameOverride = (process.env.EXPO_APP_NAME || process.env.HAPPY_STACKS_IOS_APP_NAME || '').trim();
const iosBundleIdOverride = (process.env.EXPO_APP_BUNDLE_ID || process.env.HAPPY_STACKS_IOS_BUNDLE_ID || '').trim();
const androidPackageOverride = (process.env.EXPO_ANDROID_PACKAGE || '').trim();
const ownerOverride = (process.env.EXPO_APP_OWNER || '').trim();
const slugOverride = (process.env.EXPO_APP_SLUG || '').trim();
const versionOverride = (process.env.EXPO_APP_VERSION || '').trim();
const appVariantOverride = normalizeVariantOverride(process.env.HAPPIER_APP_VARIANT_OVERRIDE);
const packageJson = (() => {
    try {
        return requireFromAppConfig('./package.json');
    } catch {
        return null;
    }
})();
const packageJsonVersion =
    packageJson && typeof packageJson.version === 'string'
        ? packageJson.version.trim()
        : '';
// Prepared publication can evaluate this trusted config for a different source checkout.
const manifestRuntimeVersion = process.env.HAPPIER_EXPO_OTA_SOURCE_MANIFEST_RUNTIME_VERSION
    ?? packageJson?.happierExpoRuntimeVersion;

const rawAppEnvironment = process.env.APP_ENV || 'development';
const appEnvironmentConfig = getAppEnvironmentConfig(rawAppEnvironment);
const terminalNativeEvidenceBuildIdentity = readTerminalNativeEvidenceBuildIdentity();

// Android size tuning (primarily for direct-download APKs).
// Prefer controlling these knobs from EAS build profile env so store builds (AAB) keep their defaults.
const androidEnableMinifyInReleaseBuilds = readBoolEnv('HAPPIER_ANDROID_ENABLE_MINIFY', false);
const androidEnableShrinkResourcesInReleaseBuilds = readBoolEnv('HAPPIER_ANDROID_ENABLE_SHRINK_RESOURCES', false);
const androidGradleJvmArgsOverride = String(process.env.HAPPIER_ANDROID_GRADLE_JVMARGS ?? '').trim();
const androidUsesCleartextTraffic = readBoolEnv('HAPPIER_ANDROID_USES_CLEARTEXT_TRAFFIC', true);
// Canonical owner of the generated native build properties. Every prebuild path derives
// ios/Podfile.properties.json and android/settings.gradle from this: `yarn prebuild`,
// `expo run:ios|android`, `hstack mobile`, and EAS (which prebuilds both: /ios/ and /android/
// are git-ignored).
//
// `buildReactNativeFromSource` is load-bearing on both platforms, not a preference: patches/
// edits React Native core sources. iOS: .mm (composer caret reveal + jiggle, ScrollView MVCP).
// Android: the idle frame-callback gates (JavaTimerManager, FabricEventDispatcher,
// FabricUIManager DISPATCH_UI, NativeAnimatedModule; facebook/react-native#58367). With
// prebuilt RNCore / the react-android AAR those patches apply to node_modules and are then
// silently discarded at compile time. Android from source needs the SDK's
// cmdline-tools (sdkmanager) and installs CMake 3.30.5 for Hermes. Android skips the source
// build only when withReactNativeAndroidArtifact.js finds a react-android AAR published for this
// exact patch (scripts/buildReactNativeAndroidArtifact.mjs). `deploymentTarget` stays at
// 16.4 because the ExpoGlassEffect pod refuses to build below it.
// Enforced by the verify-native-patch-compilation postinstall task.
const withReactNativeAndroidArtifact = require("./plugins/withReactNativeAndroidArtifact.js");
const reactNativeAndroidArtifact = withReactNativeAndroidArtifact.resolveReactNativeAndroidArtifact({ uiDir: __dirname });
const buildReactNativeAndroidFromSource = !reactNativeAndroidArtifact.available;
const expoBuildPropertiesPlugin = [
    "expo-build-properties",
    {
        android: {
            usesCleartextTraffic: androidUsesCleartextTraffic === true,
            buildReactNativeFromSource: buildReactNativeAndroidFromSource,
        },
        ios: {
            buildReactNativeFromSource: true,
            deploymentTarget: "16.4",
        },
    },
];
// The plugin also carries the release Gradle heap override (local EAS builds set it).
const shouldUseAndroidReleaseShrinkerPlugin =
    androidEnableMinifyInReleaseBuilds ||
    androidEnableShrinkResourcesInReleaseBuilds ||
    Boolean(androidGradleJvmArgsOverride);
const nativeSshTransportEnabled = readBoolEnv('HAPPIER_ENABLE_NATIVE_SSH', false);
const terminalNativeRendererEnabled = process.env.HAPPIER_ENABLE_TERMINAL_NATIVE === '1';
const excludedOptionalNativeModules = [
    ...(nativeSshTransportEnabled ? [] : ["@happier-dev/ssh-native"]),
    ...(terminalNativeRendererEnabled ? [] : ["@happier-dev/terminal-native"]),
];

const androidReleaseShrinkerPlugin = shouldUseAndroidReleaseShrinkerPlugin
    ? [
        require("./plugins/withAndroidReleaseShrinker.js"),
        {
            enableMinifyInReleaseBuilds: androidEnableMinifyInReleaseBuilds === true,
            enableShrinkResourcesInReleaseBuilds: androidEnableShrinkResourcesInReleaseBuilds === true,
            ...(androidGradleJvmArgsOverride ? { gradleJvmArgs: androidGradleJvmArgsOverride } : {}),
        },
    ]
    : null;
const appVariant = appEnvironmentConfig.logicalVariant;
const appIdentityVariant = appEnvironmentConfig.id;

// The one owner of which PostHog key a build sends to. Only production (store) builds use the shared
// EXPO_PUBLIC_POSTHOG_KEY; a dev or preview identity (internaldev, internalpreview, publicdev,
// preview) sends nowhere unless a key is set for that identity, e.g. EXPO_PUBLIC_POSTHOG_KEY_PREVIEW,
// so test builds never land in the production project.
function resolvePostHogKey(identityVariant) {
    const names = identityVariant === 'production'
        ? ['EXPO_PUBLIC_POSTHOG_KEY', 'EXPO_PUBLIC_POSTHOG_API_KEY']
        : [`EXPO_PUBLIC_POSTHOG_KEY_${String(identityVariant).toUpperCase()}`];
    for (const name of names) {
        const value = String(process.env[name] ?? '').trim();
        if (value) return value;
    }
    return undefined;
}

// If APP_ENV is unknown, fall back to development-safe defaults to avoid generating
// an invalid Expo config with undefined identifiers.
const name = nameOverride || appEnvironmentConfig.name;
const iosBundleId = iosBundleIdOverride || appEnvironmentConfig.iosBundleId;
const androidPackage = androidPackageOverride || appEnvironmentConfig.androidPackage;
const owner = ownerOverride || DEFAULTS.owner;
const slug = slugOverride || DEFAULTS.slug;

// IMPORTANT:
// Expo Updates uses a project-scoped UUID (EAS project id). EAS cannot write this automatically when
// using a dynamic config (app.config.js), so we ship a default and allow env overrides.
const { easProjectId, updatesUrl } = resolveExpoUpdatesProject(process.env);

const parseOptionalBoolean = (raw) => {
    const value = (raw ?? '').toString().trim().toLowerCase();
    if (!value) return null;
    if (value === '1' || value === 'true' || value === 'yes' || value === 'on') return true;
    if (value === '0' || value === 'false' || value === 'no' || value === 'off') return false;
    return null;
};

const explicitRuntimeVersion = String(process.env.HAPPIER_EXPO_RUNTIME_VERSION ?? '').trim();

function resolveDefaultExpoRuntimeVersion() {
    const overrideRaw = String(process.env.HAPPIER_EXPO_RUNTIME_VERSION_POLICY ?? '').trim().toLowerCase();
    const override =
        overrideRaw === 'fingerprint' ? 'fingerprint' :
        overrideRaw === 'appversion' || overrideRaw === 'app_version' || overrideRaw === 'app-version' ? 'appVersion' :
        '';

    if (override) {
        return { policy: override };
    }

    // publicdev is the only lane that should keep following fingerprint-based native compatibility.
    if (appIdentityVariant === 'publicdev') {
        return { policy: 'fingerprint' };
    }

    return resolveFixedExpoRuntime({ manifestRuntimeVersion }).runtimeVersion;
}

const devClientLaunchMode = (process.env.HAPPIER_EXPO_DEVCLIENT_LAUNCH_MODE || '').trim();
const devClientSilentLaunch = parseOptionalBoolean(process.env.HAPPIER_EXPO_DEVCLIENT_SILENT_LAUNCH);
const devClientAddGeneratedScheme = parseOptionalBoolean(process.env.HAPPIER_EXPO_DEVCLIENT_ADD_GENERATED_SCHEME);
const devClientPluginOptions = {
    ...(devClientLaunchMode ? { launchMode: devClientLaunchMode } : {}),
    ...(devClientAddGeneratedScheme !== null ? { addGeneratedScheme: devClientAddGeneratedScheme } : {}),
};
const updatesNativeDebugEnabled =
    parseOptionalBoolean(process.env.HAPPIER_EXPO_USE_NATIVE_DEBUG) ??
    parseOptionalBoolean(process.env.EX_UPDATES_NATIVE_DEBUG) ??
    null;

const alphaRuntimeVersion = appIdentityVariant === 'alpha'
    ? resolveFixedExpoRuntime({ manifestRuntimeVersion, appEnvironment: appIdentityVariant }).runtimeVersion
    : '';
const updatesChannel = alphaRuntimeVersion
    ? appEnvironmentConfig.updatesChannel
    : (process.env.EXPO_UPDATES_CHANNEL || '').trim() || appEnvironmentConfig.updatesChannel;
const updatesConfig = {
    url: updatesUrl,
    requestHeaders: {
        "expo-channel-name": updatesChannel
    },
    ...(updatesNativeDebugEnabled === true ? { useNativeDebug: true } : {})
};

const normalizeCiFlag = (raw) => {
    const value = String(raw ?? '').trim().toLowerCase();
    return value === '1' || value === 'true' || value === 'yes';
};

const isBuildContext =
    normalizeCiFlag(process.env.CI) ||
    normalizeCiFlag(process.env.EAS_BUILD);

const variantFeaturePolicyEnv = appEnvironmentConfig.featurePolicyEnv;
const buildFeaturePolicyEnv =
    updatesChannel === 'production' ? 'production' : updatesChannel === 'preview' ? 'preview' : '';
const resolvedFeaturePolicyEnv = variantFeaturePolicyEnv || (isBuildContext ? buildFeaturePolicyEnv : '');
if (!process.env.EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV && resolvedFeaturePolicyEnv) {
    process.env.EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV = resolvedFeaturePolicyEnv;
}

const linkHostOverride = (process.env.EXPO_APP_LINK_HOST || '').trim();
const linkHost = linkHostOverride || DEFAULTS.linkHost;
const hostedLinkHosts = linkHostOverride
    ? [linkHost]
    // app.happier.dev is the hosted web app's retired name; released 0.2 links still open through it.
    // Remove once 0.2 links are no longer supported.
    : [DEFAULTS.linkHost, 'app.happier.dev'];
const iosAssociatedDomainsRaw = (process.env.EXPO_IOS_ASSOCIATED_DOMAINS || '').trim();
const iosAssociatedDomains = iosAssociatedDomainsRaw
    ? iosAssociatedDomainsRaw.split(/[\s,]+/).map(v => v.trim()).filter(Boolean)
    : hostedLinkHosts.map(host => `applinks:${host}`);

// NOTE:
// The URL scheme is used for deep linking *and* by the Expo development client launcher flow.
// Keep the default stable for upstream users, but allow opt-in overrides for local dev variants
// (e.g. to avoid iOS scheme collisions between multiple installs).
const schemeOverride = (process.env.EXPO_APP_SCHEME || process.env.HAPPY_STACKS_MOBILE_SCHEME || '').trim();
const resolvedScheme = schemeOverride || appEnvironmentConfig.scheme;

const mergeDeep = (base, override) => {
    if (override == null) return base;
    if (Array.isArray(base) || Array.isArray(override)) return override;
    if (typeof base !== 'object' || typeof override !== 'object') return override;

    const next = { ...base };
    for (const [key, value] of Object.entries(override)) {
        if (value === undefined) continue;
        next[key] = Object.prototype.hasOwnProperty.call(base, key) ? mergeDeep(base[key], value) : value;
    }
    return next;
};

const withRequiredIosBackgroundAudio = (expoConfig) => {
    const plugins = Array.isArray(expoConfig.plugins) ? expoConfig.plugins : [];
    let found = false;
    const requiredPlugins = plugins.flatMap((plugin) => {
        const pluginName = Array.isArray(plugin) ? plugin[0] : plugin;
        if (pluginName !== 'react-native-audio-api') return [plugin];
        if (found) return [];
        found = true;
        const options = Array.isArray(plugin) && plugin[1] && typeof plugin[1] === 'object'
            ? plugin[1]
            : {};
        return [['react-native-audio-api', { ...options, iosBackgroundMode: true }]];
    });
    if (!found) {
        requiredPlugins.push(['react-native-audio-api', { iosBackgroundMode: true }]);
    }
    return { ...expoConfig, plugins: requiredPlugins };
};

const ANDROID_VOICE_FOREGROUND_SERVICE_PLUGIN = './plugins/withAndroidVoiceForegroundService.js';

const withRequiredAndroidVoiceForegroundService = (expoConfig) => {
    const plugins = Array.isArray(expoConfig.plugins) ? expoConfig.plugins : [];
    let requiredPlugin = ANDROID_VOICE_FOREGROUND_SERVICE_PLUGIN;
    const remainingPlugins = plugins.flatMap((plugin) => {
        const pluginName = Array.isArray(plugin) ? plugin[0] : plugin;
        if (pluginName !== ANDROID_VOICE_FOREGROUND_SERVICE_PLUGIN) return [plugin];
        requiredPlugin = plugin;
        return [];
    });
    // Expo Android mods execute in reverse registration order. Keep the exact
    // one invariant plugin first so it observes and canonicalizes the complete
    // manifest after every upstream plugin and repeated-prebuild input.
    return { ...expoConfig, plugins: [requiredPlugin, ...remainingPlugins] };
};
const iosLiveActivitiesFrequentUpdates =
    parseOptionalBoolean(
        process.env.EXPO_PUBLIC_IOS_LIVE_ACTIVITIES_FREQUENT_UPDATES
            ?? process.env.EXPO_IOS_LIVE_ACTIVITIES_FREQUENT_UPDATES
    ) ?? false;
const iosLiveActivitiesPushNotifications =
    parseOptionalBoolean(
        process.env.EXPO_PUBLIC_IOS_LIVE_ACTIVITIES_PUSH_NOTIFICATIONS
            ?? process.env.EXPO_IOS_LIVE_ACTIVITIES_PUSH_NOTIFICATIONS
    ) ?? true;

function resolveIosLiveActivityApnsEnvironment() {
    const configured = String(
        process.env.EXPO_PUBLIC_HAPPIER_IOS_APNS_ENVIRONMENT
            ?? process.env.EXPO_IOS_APNS_ENVIRONMENT
            ?? ''
    ).trim().toLowerCase();
    if (configured === 'production') return 'production';
    if (configured === 'sandbox') return 'sandbox';
    return appIdentityVariant === 'production' ? 'production' : 'sandbox';
}

const iosLiveActivityApnsEnvironment = resolveIosLiveActivityApnsEnvironment();
const syncTuningJson = (
    process.env.EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON ||
    process.env.HAPPIER_SYNC_TUNING_JSON ||
    ''
).trim();

// Native model packs (Sherpa-ONNX) are download-on-demand. Expo "public" env vars are embedded
// at bundle time, so we provide a dev-safe default mapping that can be overridden in EAS/env.
//
// Override points:
// - EXPO_PUBLIC_HAPPIER_MODEL_PACK_MANIFESTS (full JSON mapping)
// - EXPO_PUBLIC_HAPPIER_MODEL_PACKS_REPO + EXPO_PUBLIC_HAPPIER_MODEL_PACKS_TAG (convenience)
const defaultModelPacksRepo = (process.env.EXPO_PUBLIC_HAPPIER_MODEL_PACKS_REPO || 'happier-dev/happier-assets').trim();
const defaultModelPacksTag = (process.env.EXPO_PUBLIC_HAPPIER_MODEL_PACKS_TAG || 'model-packs').trim();
if (!process.env.EXPO_PUBLIC_HAPPIER_MODEL_PACK_MANIFESTS) {
    process.env.EXPO_PUBLIC_HAPPIER_MODEL_PACK_MANIFESTS = JSON.stringify({
        "kokoro-82m-v1.0-onnx-q8-wasm": `https://github.com/${defaultModelPacksRepo}/releases/download/${defaultModelPacksTag}/kokoro-82m-v1.0-onnx-q8-wasm__manifest.json`,
        "sherpa-onnx-streaming-zipformer-en-20M-2023-02-17": `https://github.com/${defaultModelPacksRepo}/releases/download/${defaultModelPacksTag}/sherpa-onnx-streaming-zipformer-en-20M-2023-02-17__manifest.json`
    });
}

const baseExpoConfig = {
        name,
        slug,
        version: versionOverride || packageJsonVersion || "0.1.0",
        runtimeVersion: alphaRuntimeVersion || explicitRuntimeVersion || resolveDefaultExpoRuntimeVersion(),
        orientation: "default",
        icon: "./sources/assets/images/icon.png",
        scheme: resolvedScheme,
        userInterfaceStyle: "automatic",
        notification: {
            icon: "./sources/assets/images/icon-notification.png",
            iosDisplayInForeground: true
        },
        ios: {
            supportsTablet: true,
            bundleIdentifier: iosBundleId,
            config: {
                usesNonExemptEncryption: false
            },
            infoPlist: {
                NSMicrophoneUsageDescription: "Allow $(PRODUCT_NAME) to access your microphone for voice conversations with AI.",
                // Required because we use on-device speech recognition (and some SDKs may reference it).
                // Apple requires a purpose string even if the code path is not exercised.
                NSSpeechRecognitionUsageDescription: "Allow $(PRODUCT_NAME) to convert your speech to text to enable voice conversations and transcription.",
                NSPhotoLibraryUsageDescription: "Allow $(PRODUCT_NAME) to access your photo library so you can pick and share photos with AI.",
                NSPhotoLibraryAddUsageDescription: "Allow $(PRODUCT_NAME) to save photos to your library when you choose to export or share.",
                NSLocationWhenInUseUsageDescription: "Allow $(PRODUCT_NAME) to access your location to improve AI responses and suggestions.",
                NSLocalNetworkUsageDescription: "Allow $(PRODUCT_NAME) to find and connect to local devices on your network.",
                NSBonjourServices: ["_http._tcp", "_https._tcp"],
                // Owner ruling (2026-10-16): users may connect to their own servers over plain HTTP
                // (LAN, Tailscale, self-hosted), matching Android's cleartext default. Do not add
                // NSAllowsLocalNetworking here: iOS 10+ ignores NSAllowsArbitraryLoads when it is present.
                NSAppTransportSecurity: {
                    NSAllowsArbitraryLoads: true,
                },
            },
            associatedDomains: appEnvironmentConfig.enableAssociatedDomains ? iosAssociatedDomains : []
        },
        android: {
            adaptiveIcon: {
                foregroundImage: "./sources/assets/images/icon-adaptive.png",
                // Keep this path resolvable in repo checkouts; true monochrome art can be swapped in later.
                monochromeImage: "./sources/assets/images/icon-adaptive.png",
                backgroundColor: "#18171C"
            },
            permissions: [
                "android.permission.RECORD_AUDIO",
                "android.permission.MODIFY_AUDIO_SETTINGS",
                "android.permission.ACCESS_NETWORK_STATE",
                "android.permission.POST_NOTIFICATIONS",
            ],
            blockedPermissions: [
                "android.permission.ACTIVITY_RECOGNITION"
            ],
            package: androidPackage,
            googleServicesFile: "./google-services.json",
            intentFilters: appEnvironmentConfig.enableAssociatedDomains ? [
                {
                    "action": "VIEW",
                    "autoVerify": true,
                    "data": hostedLinkHosts.map(host => ({
                        "scheme": "https",
                        "host": host,
                        "pathPrefix": "/"
                    })),
                    "category": ["BROWSABLE", "DEFAULT"]
                }
            ] : []
        },
        web: {
            bundler: "metro",
            output: "single",
            favicon: "./sources/assets/images/favicon.png"
        },
        plugins: [
            expoBuildPropertiesPlugin,
            ["./plugins/withAndroidNetworkSecurityConfig.js", expoBuildPropertiesPlugin[1].android],
            require("./plugins/withIosPodDeploymentTargetFloor.js"),
            "./plugins/withIosHomeCertificateSocketRocket.js",
            ["./plugins/withNativeModuleAutolinking.js", { excludedModules: excludedOptionalNativeModules }],
            ["./plugins/withIosRustFrameworks.js", { excludedModules: excludedOptionalNativeModules }],
            require("./plugins/withEinkCompatibility.js"),
            "./plugins/withAppIcons.js",
            require("./plugins/withAndroidReactNativeArchitectures.js"),
            ["./plugins/withReactNativeAndroidArtifact.js", reactNativeAndroidArtifact],
            require("./plugins/withAndroidRootBackToBackground.js"),
            require("./plugins/withAndroidLiveFontScale.js"),
            ...(terminalNativeRendererEnabled ? [[
                "./plugins/withTerminalNativeBuildInputs.js",
                { buildIdentity: terminalNativeEvidenceBuildIdentity },
            ]] : []),
            require("./modules/happier-hardware-keyboard-shortcuts/app.plugin.js"),
            "./plugins/withLibsodiumNativeBuild.js",
            require("./modules/happier-activity-notifications/app.plugin.js"),
            ...(androidReleaseShrinkerPlugin ? [androidReleaseShrinkerPlugin] : []),
            [
                "@sentry/react-native/expo",
                {
                    url: "https://sentry.io/",
                    project: "happier-ui",
                    organization: "happier-devs"
                }
            ],
            [
                "expo-router",
                {
                    root: "./sources/app",
                    // Expo owns production web chunks and route-module caching.
                    // Development keeps the existing single Metro graph policy.
                    asyncRoutes: { web: "production" }
                }
            ],
            ...(devClientLaunchMode ? [[
                "expo-dev-client",
                devClientPluginOptions
            ]] : devClientAddGeneratedScheme !== null ? [[
                "expo-dev-client",
                devClientPluginOptions
            ]] : []),
            "expo-updates",
            "expo-asset",
            "expo-localization",
            ["expo-local-authentication", { faceIDPermission: "Unlock to show your recovery key" }],
            [
                "expo-widgets",
                {
                    bundleIdentifier: `${iosBundleId}.ExpoWidgetsTarget`,
                    deploymentTarget: expoBuildPropertiesPlugin[1].ios.deploymentTarget,
                    frequentUpdates: iosLiveActivitiesFrequentUpdates,
                    enablePushNotifications: iosLiveActivitiesPushNotifications,
                    // The widget gallery (seven configurable kinds) and the Live Activity are drawn natively in
                    // SwiftUI. expo-widgets 55 generates only StaticConfiguration widgets, so it generates none here:
                    // `liveActivity.widgetName` names the one native bundle entry (HappierWidgetExtension in
                    // HappierWidgetGallery.swift, the Live Activity plus the gallery), and every Swift source (shared
                    // design first) goes in `liveActivity.sourceFiles`. Agent marks come from each Agent plugin's
                    // canonical agent-mark.svg.
                    widgets: [],
                    liveActivity: {
                        widgetName: "HappierWidgetExtension",
                        sourceFiles: [
                            "./widgets/native/HappierActivityDesign.swift",
                            "./widgets/native/HappierFocusLiveActivityView.swift",
                            "./widgets/native/HappierActivityWidgets.swift",
                            "./widgets/native/HappierWidgetTemplates.swift",
                            "./widgets/native/HappierWidgetGallery.swift",
                        ],
                        svgAssets: resolveLiveActivityAgentMarkAssets(),
                    },
                }
            ],
            "./plugins/withLiveActivityStrings.js",
            // The extension's accent is ink, so the configuration picker is not tinted system blue.
            "./plugins/withWidgetAccentColor.js",
            "expo-mail-composer",
            // Activity notifications own the Android rules, including the SecureStore exclusion.
            ["expo-secure-store", { configureAndroidBackup: false }],
            "expo-web-browser",
            "react-native-vision-camera",
            "@more-tech/react-native-libsodium",
            "@livekit/react-native-expo-plugin",
            "@config-plugins/react-native-webrtc",
            [
                "react-native-enriched-markdown",
                {
                    enableMath: true
                }
            ],
            [
                "expo-audio",
                {
                    microphonePermission: "Allow $(PRODUCT_NAME) to access your microphone for voice conversations."
                }
            ],
            "expo-speech-recognition",
            [
                "expo-camera",
                {
                    cameraPermission: "Allow $(PRODUCT_NAME) to access your camera to scan QR codes and share photos with AI.",
                    microphonePermission: "Allow $(PRODUCT_NAME) to access your microphone for voice conversations.",
                    recordAudioAndroid: true
                }
            ],
            [
                "expo-image-picker",
                {
                    photosPermission: "Allow $(PRODUCT_NAME) to access your photo library so you can attach images.",
                    cameraPermission: "Allow $(PRODUCT_NAME) to access your camera so you can attach photos."
                }
            ],
            [
                "expo-notifications",
                {
                    "enableBackgroundRemoteNotifications": true,
                    sounds: readdirSync(path.join(__dirname, 'sources/assets/sounds'))
                        .filter(name => /^happier_[a-z]+\.wav$/.test(name))
                        .sort()
                        .map(name => `./sources/assets/sounds/${name}`)
                }
            ],
            // Android keeps the size it measured for a text when a face loads later, so the default text faces are
            // built in and the first screen is measured in them.
            [
                "expo-font",
                {
                    android: {
                        fonts: readdirSync(path.join(__dirname, 'sources/assets/fonts'))
                            .filter(name => /^Inter-[A-Za-z]+\.ttf$/.test(name))
                            .sort()
                            .map(name => `./sources/assets/fonts/${name}`)
                    }
                }
            ],
            [
                'expo-splash-screen',
                {
                    // The Loading mark's Still frame on the theme's canvas: the app's first frame continues it in place.
                    imageWidth: 320,
                    ios: {
                        image: "./public/launch-planet-light.png",
                        backgroundColor: "#F5F5F5",
                        dark: {
                            image: "./public/launch-planet-dark.png",
                            backgroundColor: "#141212",
                        }
                    },
                    android: {
                        image: "./public/launch-planet-light.png",
                        backgroundColor: "#F5F5F5",
                        dark: {
                            image: "./public/launch-planet-dark.png",
                            backgroundColor: "#141212",
                        }
                    }
                }
            ]
        ],
        updates: updatesConfig,
        ...(devClientSilentLaunch === true ? { developmentClient: { silentLaunch: true } } : {}),
        experiments: {
            chunking: { mode: "granular" },
            typedRoutes: true
        },
        extra: {
            router: {
                root: "./sources/app"
            },
            eas: { projectId: easProjectId },
            app: {
                ...(happierCloudBrokerPin === undefined ? {} : { happierCloudBrokerPin }),
                voiceVadAssetDirectory: resolveWebVadAssetDirectory(),
                // `variant` is used by the JS app runtime for environment-specific guidance and lanes.
                // Keep the native identity (`APP_ENV`) separate so we can ship preview-lane behavior to
                // production bundle IDs without disabling production-only native configuration.
                variant: appVariantOverride || appVariant,
                identityVariant: appIdentityVariant,
                happierLiveActivityApnsEnvironment: iosLiveActivityApnsEnvironment,
                iosLiveActivityPushNotificationsEnabled: iosLiveActivitiesPushNotifications,
                iosBackgroundWakeNotificationsEnabled: true,
                ...(terminalNativeEvidenceBuildIdentity
                    ? { terminalNativeEvidenceBuildIdentity }
                    : {}),
                postHogKey: resolvePostHogKey(appIdentityVariant),
                revenueCatAppleKey: process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE,
                revenueCatGoogleKey: process.env.EXPO_PUBLIC_REVENUE_CAT_GOOGLE,
                ...(syncTuningJson ? { syncTuningJson } : {})
            }
        },
        owner
};

let localExpoOverrides = null;
if (typeof appLocalConfigModule === 'function') {
    localExpoOverrides = appLocalConfigModule({ variant: appVariant, baseConfig: { expo: baseExpoConfig } });
} else if (appLocalConfigModule && typeof appLocalConfigModule === 'object') {
    localExpoOverrides = appLocalConfigModule;
}
if (localExpoOverrides && typeof localExpoOverrides === 'object' && 'expo' in localExpoOverrides) {
    localExpoOverrides = localExpoOverrides.expo;
}

const mergedExpoConfig = localExpoOverrides && typeof localExpoOverrides === 'object'
    ? mergeDeep(baseExpoConfig, localExpoOverrides)
    : baseExpoConfig;

const fixedUpdates = alphaRuntimeVersion ? null : resolveFixedExpoRuntime({
    manifestRuntimeVersion,
    appEnvironment: appIdentityVariant,
    easProjectId: mergedExpoConfig.extra?.eas?.projectId,
    updatesUrl: mergedExpoConfig.updates?.url,
});

// Select the signed runtime and verifier from the effective project after local customization.
let pinnedRuntimeVersion = alphaRuntimeVersion;
if (fixedUpdates?.updatesSigning) {
    pinnedRuntimeVersion = fixedUpdates.runtimeVersion;
    mergedExpoConfig.updates = { ...mergedExpoConfig.updates, ...fixedUpdates.updatesSigning };
}

// The alpha channel remains pinned even when local configuration supplies request headers.
if (alphaRuntimeVersion && localExpoOverrides) {
    mergedExpoConfig.updates = mergeDeep(mergedExpoConfig.updates || {}, {
        requestHeaders: { "expo-channel-name": updatesChannel },
    });
}

if (pinnedRuntimeVersion) {
    mergedExpoConfig.runtimeVersion = pinnedRuntimeVersion;
    if (mergedExpoConfig.ios?.runtimeVersion !== undefined) {
        mergedExpoConfig.ios.runtimeVersion = pinnedRuntimeVersion;
    }
    if (mergedExpoConfig.android?.runtimeVersion !== undefined) {
        mergedExpoConfig.android.runtimeVersion = pinnedRuntimeVersion;
    }
}

export default {
    // Voice's platform-required iOS audio and Android foreground-service
    // declarations must survive every supported local plugin override.
    expo: withRequiredAndroidVoiceForegroundService(
        withRequiredIosBackgroundAudio(mergedExpoConfig),
    ),
};
