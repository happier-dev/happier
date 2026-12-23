import { getConfig } from '@expo/config';
import { AndroidConfig, IOSConfig, compileModsAsync, withAndroidManifest, withPlugins } from '@expo/config-plugins';
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEasBuildProfileEnv } from '../../../../../scripts/pipeline/expo/resolve-eas-build-profile-env.mjs';

import { BUNDLED_FONTS } from '@/constants/bundledFonts';
import { PUSH_NOTIFICATION_BUNDLED_SOUND_FILES } from '@happier-dev/protocol/push/pushNotificationActions';

const DEFAULT_EAS_PROJECT_ID = '2a550bd7-e4d2-4f59-ab47-dcb778775cee';
const DEFAULT_UPDATES_URL = `https://u.expo.dev/${DEFAULT_EAS_PROJECT_ID}`;
const CUSTOM_EAS_PROJECT_ID = '881612e7-931b-4e8f-a9f9-55a453a98dea';

function getUiDir(): string {
    return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

function readUiPackageJson(): any {
    return JSON.parse(readFileSync(join(getUiDir(), 'package.json'), 'utf8'));
}

function listFirstPartyExpoNativeModules(): string[] {
    const pkg = readUiPackageJson();
    const workspaceNativeModules = Object.keys(pkg?.dependencies ?? {})
        .filter((name) => name.startsWith('@happier-dev/'))
        .map((name) => name.split('/')[1])
        .filter((workspace): workspace is string => typeof workspace === 'string' && workspace.length > 0)
        .filter((workspace) =>
            existsSync(join(getUiDir(), '..', '..', 'packages', workspace, 'expo-module.config.json'))
        );
    const localNativeModules = readdirSync(join(getUiDir(), 'modules'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .filter((moduleName) => existsSync(join(getUiDir(), 'modules', moduleName, 'expo-module.config.json')));

    return [...workspaceNativeModules, ...localNativeModules].sort();
}

function clearDynamicConfigModuleCache(): void {
    const uiDir = getUiDir();
    const nodeRequire = createRequire(import.meta.url);
    const cacheTargets = [
        join(uiDir, 'app.config.js'),
        join(uiDir, 'appVariantConfig.cjs'),
        join(uiDir, 'app.local.js'),
        join(uiDir, 'sources', '__tests__', 'config', 'fixtures', 'app.local.fixture.cjs'),
    ];

    for (const target of cacheTargets) {
        try {
            const resolved = nodeRequire.resolve(target);
            delete nodeRequire.cache[resolved];
        } catch {
            // Ignore files that are absent in the current test setup.
        }
    }
}

function getPublicConfig() {
    clearDynamicConfigModuleCache();
    return getConfig(getUiDir(), { skipSDKVersionRequirement: true, isPublicConfig: true }).exp;
}

function getPluginOptions(exp: ReturnType<typeof getPublicConfig>, pluginName: string) {
    const pluginEntry = Array.isArray(exp.plugins)
        ? exp.plugins.find((entry) => Array.isArray(entry) && entry[0] === pluginName)
        : undefined;

    return Array.isArray(pluginEntry) ? pluginEntry[1] : undefined;
}

function getPluginName(plugin: unknown): string | undefined {
    if (typeof plugin === 'string') return plugin;
    if (Array.isArray(plugin) && typeof plugin[0] === 'string') return plugin[0];
    return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function hasRecognitionServiceQuery(value: unknown): boolean {
    if (!isRecord(value) || !Array.isArray(value.queries)) return false;

    return value.queries.some((query) => {
        if (!isRecord(query) || !Array.isArray(query.intent)) return false;

        return query.intent.some((intent) => {
            if (!isRecord(intent) || !Array.isArray(intent.action)) return false;

            return intent.action.some((action) => {
                if (!isRecord(action) || !isRecord(action.$)) return false;
                return action.$['android:name'] === 'android.speech.RecognitionService';
            });
        });
    });
}

function hasAndroidPermission(value: unknown, permission: string): boolean {
    if (!isRecord(value) || !Array.isArray(value['uses-permission'])) return false;

    return value['uses-permission'].some((entry) => (
        isRecord(entry)
        && isRecord(entry.$)
        && entry.$['android:name'] === permission
    ));
}

function findAndroidService(value: unknown, serviceName: string): Record<string, unknown> | undefined {
    if (!isRecord(value) || !Array.isArray(value.application)) return undefined;

    for (const application of value.application) {
        if (!isRecord(application) || !Array.isArray(application.service)) continue;
        const service = application.service.find((entry) => (
            isRecord(entry)
            && isRecord(entry.$)
            && entry.$['android:name'] === serviceName
        ));
        if (isRecord(service)) return service;
    }

    return undefined;
}

function countAndroidServices(value: unknown, serviceName: string): number {
    if (!isRecord(value) || !Array.isArray(value.application)) return 0;

    return value.application.reduce((count, application) => {
        if (!isRecord(application) || !Array.isArray(application.service)) return count;
        return count + application.service.filter((entry) => (
            isRecord(entry)
            && isRecord(entry.$)
            && entry.$['android:name'] === serviceName
        )).length;
    }, 0);
}

async function compileAndroidManifest(
    exp: ReturnType<typeof getPublicConfig>,
    plugins: Parameters<typeof withPlugins>[1],
) {
    const compiled = await compileModsAsync(
        withPlugins(
            {
                ...exp,
                _internal: {
                    ...exp._internal,
                    projectRoot: getUiDir(),
                },
            },
            plugins,
        ),
        {
            projectRoot: getUiDir(),
            platforms: ['android'],
            introspect: true,
            ignoreExistingNativeFiles: true,
        }
    );

    return compiled._internal?.modResults?.android?.manifest?.manifest;
}

function withCleanEnv<T>(fn: () => T, overrides: Record<string, string> = {}): T {
    const keys = new Set([
        'APP_ENV',
        'HAPPIER_APP_VARIANT_OVERRIDE',
        'EXPO_PUBLIC_EAS_PROJECT_ID',
        'EAS_PROJECT_ID',
        'EXPO_EAS_PROJECT_ID',
        'EXPO_UPDATES_URL',
        'EXPO_UPDATES_CHANNEL',
        'EXPO_APP_VERSION',
        'EXPO_APP_OWNER',
        'EXPO_APP_SLUG',
        'EXPO_APP_BUNDLE_ID',
        'EXPO_ANDROID_PACKAGE',
        'HAPPIER_EXPO_RUNTIME_VERSION',
        'HAPPIER_EXPO_RUNTIME_VERSION_POLICY',
        'EXPO_APP_LOCAL_CONFIG_PATH',
        'EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV',
        'EXPO_PUBLIC_IOS_BACKGROUND_AUDIO',
        'EXPO_IOS_BACKGROUND_AUDIO',
        'HAPPIER_ANDROID_USES_CLEARTEXT_TRAFFIC',
        'EXPO_PUBLIC_IOS_LIVE_ACTIVITIES_FREQUENT_UPDATES',
        'EXPO_IOS_LIVE_ACTIVITIES_FREQUENT_UPDATES',
        'EXPO_PUBLIC_IOS_LIVE_ACTIVITIES_PUSH_NOTIFICATIONS',
        'EXPO_IOS_LIVE_ACTIVITIES_PUSH_NOTIFICATIONS',
        'EXPO_PUBLIC_HAPPIER_IOS_APNS_ENVIRONMENT',
        'EXPO_IOS_APNS_ENVIRONMENT',
        'HAPPIER_EXPO_DEVCLIENT_LAUNCH_MODE',
        'HAPPIER_EXPO_DEVCLIENT_SILENT_LAUNCH',
        'HAPPIER_EXPO_DEVCLIENT_ADD_GENERATED_SCHEME',
        'HAPPIER_EXPO_USE_NATIVE_DEBUG',
        'EX_UPDATES_NATIVE_DEBUG',
        'EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON',
        'HAPPIER_SYNC_TUNING_JSON',
        'HAPPIER_TERMINAL_NATIVE_BUILD_EVIDENCE_ID',
        'HAPPIER_TERMINAL_NATIVE_SOURCE_STATE_SHA256',
        'HAPPIER_TERMINAL_NATIVE_DEPENDENCY_CLOSURE_SHA256',
        ...Object.keys(overrides),
    ]);

    const previous: Record<string, string | undefined> = {};
    for (const key of keys) {
        previous[key] = process.env[key];
        delete process.env[key];
    }
    try {
        Object.assign(process.env, overrides);
        return fn();
    } finally {
        for (const key of keys) {
            const value = previous[key];
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    }
}

function getNativeProfileConfig(profileId: string, {
    localOverrides,
    runtimePolicy,
    pipelineRuntimeVersion,
}: {
    localOverrides?: Record<string, unknown>;
    runtimePolicy?: string;
    pipelineRuntimeVersion?: string;
} = {}) {
    const uiDir = getUiDir();
    const env = resolveEasBuildProfileEnv({ easJsonPath: join(uiDir, 'eas.json'), profileId });
    if (runtimePolicy !== undefined) env.HAPPIER_EXPO_RUNTIME_VERSION_POLICY = runtimePolicy;
    if (pipelineRuntimeVersion !== undefined) env.HAPPIER_EXPO_RUNTIME_VERSION = pipelineRuntimeVersion;
    const evaluate = () => {
        clearDynamicConfigModuleCache();
        // Expo's public config intentionally filters out the native signing fields.
        return getConfig(uiDir, { skipSDKVersionRequirement: true, isPublicConfig: false }).exp;
    };

    if (!localOverrides) return withCleanEnv(evaluate, env);

    const directory = mkdtempSync(join(tmpdir(), 'happier-ota-config-'));
    const configPath = join(directory, 'app.local.cjs');
    try {
        writeFileSync(configPath, `module.exports = ${JSON.stringify({ expo: localOverrides })}`);
        return withCleanEnv(evaluate, { ...env, EXPO_APP_LOCAL_CONFIG_PATH: configPath });
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

function expectOfficialUpdateVerifier(
    exp: ReturnType<typeof getNativeProfileConfig>,
    channel: string,
    nativeId: string,
) {
    expect(exp.extra?.eas?.projectId).toBe(DEFAULT_EAS_PROJECT_ID);
    expect(exp.ios?.bundleIdentifier).toBe(nativeId);
    expect(exp.android?.package).toBe(nativeId);
    expect(exp.updates?.url).toBe(DEFAULT_UPDATES_URL);
    expect(exp.updates?.requestHeaders?.['expo-channel-name']).toBe(channel);
    expect(resolve(getUiDir(), exp.updates?.codeSigningCertificate ?? '')).toBe(join(getUiDir(), 'certs', 'updates.pem'));
    expect(exp.updates?.codeSigningMetadata).toEqual({ keyid: 'main', alg: 'rsa-v1_5-sha256' });

    const iosRuntime = exp.ios?.runtimeVersion ?? exp.runtimeVersion;
    const androidRuntime = exp.android?.runtimeVersion ?? exp.runtimeVersion;
    expect(iosRuntime).toEqual(expect.stringMatching(/\S/));
    expect(iosRuntime).not.toBe(readUiPackageJson().happierExpoRuntimeVersion);
    expect(androidRuntime).toBe(iosRuntime);
}

describe('app.config.js', () => {
    it('isolates alpha builds and updates from the 0.2 Expo runtimes', () => {
        const configs = ['alpha', 'dev', 'preview', 'production'].map((environment) => withCleanEnv(() => {
            process.env.APP_ENV = environment;
            return getPublicConfig();
        }));
        const [alpha, ...predecessorLanes] = configs;
        expect(alpha.ios?.bundleIdentifier).toBe('dev.happier.app.alpha');
        expect(alpha.android?.package).toBe('dev.happier.app.alpha');
        expect(alpha.scheme).toBe('happier-alpha');
        expect(alpha.updates?.requestHeaders?.['expo-channel-name']).toBe('alpha');
        expect(alpha.runtimeVersion).toBe(`${readUiPackageJson().happierExpoRuntimeVersion}-alpha`);
        expect(alpha.runtimeVersion).not.toBe('0.2.14-native');
        for (const lane of predecessorLanes) expect(alpha.runtimeVersion).not.toEqual(lane.runtimeVersion);

        const alphaWithLegacyOverrides = withCleanEnv(() => {
            process.env.APP_ENV = 'alpha';
            process.env.EXPO_UPDATES_CHANNEL = 'dev';
            process.env.HAPPIER_EXPO_RUNTIME_VERSION = '0.2.14-native';
            process.env.HAPPIER_EXPO_RUNTIME_VERSION_POLICY = 'fingerprint';
            return getPublicConfig();
        });
        expect(alphaWithLegacyOverrides.runtimeVersion).toBe(alpha.runtimeVersion);
        expect(alphaWithLegacyOverrides.updates?.requestHeaders?.['expo-channel-name']).toBe('alpha');
    });

    it('includes a default EAS project id so EAS can link dynamic configs', () => {
        const exp = withCleanEnv(() => getPublicConfig());

        expect(exp.extra?.eas?.projectId).toBe(DEFAULT_EAS_PROJECT_ID);
        expect(exp.updates?.url).toBe(DEFAULT_UPDATES_URL);
        expect(exp.extra?.app?.variant).toBe('development');
        expect(exp.extra?.app?.identityVariant).toBe('internaldev');
        expect(exp.owner).toBe('happier-dev');
        expect(exp.slug).toBe('happier');
        expect(exp.ios?.bundleIdentifier).toBe('dev.happier.app.dev.internal');
        expect(exp.android?.package).toBe('dev.happier.app.internaldev');
        expect(exp.scheme).toBe('happier-internaldev');
    });

    it('exposes variant under extra.app when APP_ENV is set', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'preview';
            return getPublicConfig();
        });

        expect(exp.extra?.app?.variant).toBe('preview');
        expect(exp.extra?.app?.identityVariant).toBe('preview');
    });

    it('embeds the exact terminal native build identity only as one complete validated tuple', () => {
        const digestA = 'a'.repeat(64);
        const digestB = 'b'.repeat(64);
        const exp = withCleanEnv(() => {
            process.env.HAPPIER_TERMINAL_NATIVE_BUILD_EVIDENCE_ID = 'term-build-1234567890abcdef';
            process.env.HAPPIER_TERMINAL_NATIVE_SOURCE_STATE_SHA256 = digestA;
            process.env.HAPPIER_TERMINAL_NATIVE_DEPENDENCY_CLOSURE_SHA256 = digestB;
            return getPublicConfig();
        });

        expect(exp.extra?.app?.terminalNativeEvidenceBuildIdentity).toEqual({
            buildEvidenceId: 'term-build-1234567890abcdef',
            sourceStateSha256: digestA,
            dependencyClosureSha256: digestB,
        });
    });

    it('rejects a partial terminal native evidence identity during app configuration', () => {
        expect(() => withCleanEnv(() => {
            process.env.HAPPIER_TERMINAL_NATIVE_BUILD_EVIDENCE_ID = 'term-build-1234567890abcdef';
            return getPublicConfig();
        })).toThrow(/SOURCE_STATE_SHA256/);
    });

    it('maps the publicdev environment to the public dev identity while keeping preview-like public behavior', () => {
        const { exp, featurePolicyEnv } = withCleanEnv(() => {
            process.env.APP_ENV = 'publicdev';
            const exp = getPublicConfig();
            return {
                exp,
                featurePolicyEnv: process.env.EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV,
            };
        });

        expect(exp.extra?.app?.variant).toBe('preview');
        expect(exp.extra?.app?.identityVariant).toBe('publicdev');
        expect(exp.name).toBe('Happier (dev)');
        expect(exp.ios?.bundleIdentifier).toBe('dev.happier.app.publicdev');
        expect(exp.android?.package).toBe('dev.happier.app.publicdev');
        expect(exp.scheme).toBe('happier-dev');
        expect(featurePolicyEnv).toBe('preview');
        expect(exp.updates?.requestHeaders?.['expo-channel-name']).toBe('dev');
    });

    it('does not use iOS bundle id overrides as Android package overrides', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_APP_BUNDLE_ID = 'com.happier.local.leeroy.dev';
            return getPublicConfig();
        });

        expect(exp.ios?.bundleIdentifier).toBe('com.happier.local.leeroy.dev');
        expect(exp.android?.package).toBe('dev.happier.app.internaldev');
    });

    it('uses explicit Android package overrides independently from iOS bundle id overrides', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_APP_BUNDLE_ID = 'com.happier.local.leeroy.dev';
            process.env.EXPO_ANDROID_PACKAGE = 'dev.happier.app.internaldev.devclient';
            return getPublicConfig();
        });

        expect(exp.ios?.bundleIdentifier).toBe('com.happier.local.leeroy.dev');
        expect(exp.android?.package).toBe('dev.happier.app.internaldev.devclient');
    });

    it('enables Android cleartext traffic by default through expo-build-properties so native manifests allow LAN/local HTTP relays', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        expect(getPluginOptions(exp, 'expo-build-properties')).toEqual(
            expect.objectContaining({
                android: expect.objectContaining({
                    usesCleartextTraffic: true,
                }),
            })
        );
    });

    it('enables enriched markdown native math dependencies', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        expect(getPluginOptions(exp, 'react-native-enriched-markdown')).toEqual({
            enableMath: true,
        });
    });

    it('keeps Android microphone permission enabled across native config plugins', () => {
        const exp = withCleanEnv(() => getPublicConfig());

        expect(exp.android?.permissions).toContain('android.permission.RECORD_AUDIO');
        expect(getPluginOptions(exp, 'expo-image-picker')).not.toEqual(
            expect.objectContaining({ microphonePermission: false })
        );
    });

    it('declares Android 11+ speech-recognition package visibility through the installed Expo plugin', async () => {
        const exp = withCleanEnv(() => getPublicConfig());
        const speechRecognitionPlugin = (exp.plugins ?? []).find(
            (plugin) => getPluginName(plugin) === 'expo-speech-recognition'
        );
        const speechRecognitionPluginName = getPluginName(speechRecognitionPlugin);

        expect(speechRecognitionPluginName).toBe('expo-speech-recognition');
        if (!speechRecognitionPluginName) return;

        const compiled = await compileModsAsync(
            withPlugins(
                {
                    ...exp,
                    _internal: {
                        ...exp._internal,
                        projectRoot: getUiDir(),
                    },
                },
                [speechRecognitionPluginName]
            ),
            {
                projectRoot: getUiDir(),
                platforms: ['android'],
                introspect: true,
                ignoreExistingNativeFiles: true,
            }
        );
        const androidManifest = compiled._internal?.modResults?.android?.manifest?.manifest;

        expect(hasRecognitionServiceQuery(androidManifest)).toBe(true);
    });

    it('registers the Android Voice foreground-service config plugin', () => {
        const exp = withCleanEnv(() => getPublicConfig());

        expect(getPluginName((exp.plugins ?? [])[0]))
            .toBe('./plugins/withAndroidVoiceForegroundService.js');
        expect((exp.plugins ?? []).filter(
            (plugin) => getPluginName(plugin) === './plugins/withAndroidVoiceForegroundService.js',
        )).toEqual(['./plugins/withAndroidVoiceForegroundService.js']);
    });

    it('declares the microphone foreground service through the Android config boundary', async () => {
        const exp = withCleanEnv(() => getPublicConfig());
        // Load the actual app-owned plugin directly: all platform manifest
        // changes are still exercised through Expo's Android mod compiler.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const voiceForegroundServicePlugin = require(
            join(getUiDir(), 'plugins', 'withAndroidVoiceForegroundService.js'),
        );
        const androidManifest = await compileAndroidManifest(exp, [voiceForegroundServicePlugin]);
        const service = findAndroidService(
            androidManifest,
            'dev.happier.audio.HappierVoiceAudioForegroundService',
        );

        expect(hasAndroidPermission(androidManifest, 'android.permission.FOREGROUND_SERVICE')).toBe(true);
        expect(hasAndroidPermission(
            androidManifest,
            'android.permission.FOREGROUND_SERVICE_MICROPHONE',
        )).toBe(true);
        expect(hasAndroidPermission(
            androidManifest,
            'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
        )).toBe(true);
        expect(service?.$).toEqual(expect.objectContaining({
            'android:exported': 'false',
            'android:foregroundServiceType': 'microphone|mediaPlayback',
        }));
    });

    it('keeps Android service declarations unique after repeated prebuild inputs', async () => {
        const exp = withCleanEnv(() => getPublicConfig());
        const upstreamAudioService =
            'com.swmansion.audioapi.system.MediaNotificationManager$AudioForegroundService';
        const seedRepeatedPrebuildService = (config: Parameters<typeof withAndroidManifest>[0]) => (
            withAndroidManifest(config, (manifestConfig) => {
                const applications = manifestConfig.modResults.manifest.application ?? [];
                manifestConfig.modResults.manifest.application = applications;
                if (applications.length === 0) applications.push({ $: { 'android:name': '.MainApplication' } });
                const services = applications[0].service ?? [];
                applications[0].service = services;
                services.push({
                    $: {
                        'android:name': upstreamAudioService,
                        'android:foregroundServiceType': 'mediaPlayback',
                    },
                });
                services.push({
                    $: {
                        'android:name': upstreamAudioService,
                        'android:foregroundServiceType': 'mediaPlayback',
                    },
                });
                return manifestConfig;
            })
        );
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const voiceForegroundServicePlugin = require(
            join(getUiDir(), 'plugins', 'withAndroidVoiceForegroundService.js'),
        );
        const androidManifest = await compileAndroidManifest(exp, [
            voiceForegroundServicePlugin,
            seedRepeatedPrebuildService,
        ]);

        expect(countAndroidServices(androidManifest, upstreamAudioService)).toBe(1);
        expect(countAndroidServices(
            androidManifest,
            'dev.happier.audio.HappierVoiceAudioForegroundService',
        )).toBe(1);
    });

    it('allows disabling Android cleartext traffic explicitly via env override', () => {
        const exp = withCleanEnv(() => {
            process.env.HAPPIER_ANDROID_USES_CLEARTEXT_TRAFFIC = 'false';
            return getPublicConfig();
        });
        expect(getPluginOptions(exp, 'expo-build-properties')).toEqual(
            expect.objectContaining({
                android: expect.objectContaining({
                    usesCleartextTraffic: false,
                }),
            })
        );
    });

    it('maps the internalpreview environment to the internal preview identity', () => {
        const { exp, featurePolicyEnv } = withCleanEnv(() => {
            process.env.APP_ENV = 'internalpreview';
            const exp = getPublicConfig();
            return {
                exp,
                featurePolicyEnv: process.env.EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV,
            };
        });

        expect(exp.extra?.app?.variant).toBe('preview');
        expect(exp.extra?.app?.identityVariant).toBe('internalpreview');
        expect(exp.name).toBe('Happier (internal preview)');
        expect(exp.ios?.bundleIdentifier).toBe('dev.happier.app.internalpreview');
        expect(exp.android?.package).toBe('dev.happier.app.internalpreview');
        expect(exp.scheme).toBe('happier-internalpreview');
        expect(featurePolicyEnv).toBe('preview');
        expect(exp.updates?.requestHeaders?.['expo-channel-name']).toBe('internalpreview');
    });

    it('allows overriding extra.app.variant without changing production identity config', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'production';
            process.env.HAPPIER_APP_VARIANT_OVERRIDE = 'preview';
            return getPublicConfig();
        });

        expect(exp.extra?.app?.variant).toBe('preview');
        // Production identity still enables universal links / app links.
        expect(exp.ios?.associatedDomains).toEqual([
            'applinks:cloud.happier.dev',
            'applinks:app.happier.dev',
        ]);
        const data = exp.android?.intentFilters?.[0]?.data;
        const dataItems = Array.isArray(data) ? data : data ? [data] : [];
        expect(dataItems.map((item) => item?.host)).toEqual([
            'cloud.happier.dev',
            'app.happier.dev',
        ]);
    });

    it('uses the ui package.json version for expo.version by default', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        // Avoid pinning a literal version; keep config tied to the package version.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pkg = require('../../../package.json');
        expect(exp.version).toBe(pkg.version);
    });

    it('defaults EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV based on the app variant', () => {
        const envValue = withCleanEnv(() => {
            process.env.APP_ENV = 'production';
            getPublicConfig();
            return process.env.EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV;
        });

        expect(envValue).toBe('production');
    });

    it('uses the configured native runtime train for the default development app', () => {
        expect(withCleanEnv(getPublicConfig).runtimeVersion).toBe(readUiPackageJson().happierExpoRuntimeVersion);
    });

    it.each([
        ['production', 'production', 'dev.happier.app'],
        ['production-apk', 'production', 'dev.happier.app'],
        ['production-preview', 'preview', 'dev.happier.app'],
        ['production-preview-apk', 'preview', 'dev.happier.app'],
        ['internalpreview', 'internalpreview', 'dev.happier.app.internalpreview'],
        ['internalpreview-apk', 'internalpreview', 'dev.happier.app.internalpreview'],
    ])('configures %s for signed %s updates on both native platforms', (profileId, channel, nativeId) => {
        expectOfficialUpdateVerifier(getNativeProfileConfig(profileId), channel, nativeId);
    });

    it('embeds the same verifier and signed runtime in the internalpreview iOS and Android update config', async () => {
        const baseRuntime = readUiPackageJson().happierExpoRuntimeVersion;
        const exp = getNativeProfileConfig('internalpreview', {
            localOverrides: {
                ios: { runtimeVersion: `${baseRuntime}-ios` },
                android: { runtimeVersion: `${baseRuntime}-android` },
            },
        });
        const uiDir = getUiDir();
        const certificate = readFileSync(join(uiDir, 'certs', 'updates.pem'), 'utf8');
        const metadata = { keyid: 'main', alg: 'rsa-v1_5-sha256' };
        const headers = { 'expo-channel-name': 'internalpreview' };

        const [plist, manifest, strings] = await Promise.all([
            IOSConfig.Updates.setUpdatesConfigAsync(uiDir, exp, {}),
            AndroidConfig.Updates.setUpdatesConfigAsync(uiDir, exp, {
                manifest: {
                    $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
                    queries: [],
                    application: [{ $: { 'android:name': '.MainApplication' } }],
                },
            }),
            AndroidConfig.Updates.applyRuntimeVersionFromConfigForProjectRootAsync(uiDir, exp, { resources: {} }),
        ]);

        const iosKeys = IOSConfig.Updates.Config;
        expect(plist[iosKeys.CODE_SIGNING_METADATA]).toEqual(metadata);
        expect(plist[iosKeys.CODE_SIGNING_CERTIFICATE]).toBe(certificate);
        expect(plist[iosKeys.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY]).toEqual(headers);
        expect(plist[iosKeys.RUNTIME_VERSION]).toBe(exp.runtimeVersion);
        expect(plist[iosKeys.RUNTIME_VERSION]).not.toBe(baseRuntime);

        const androidKeys = AndroidConfig.Updates.Config;
        const getMetadataValue = (key: string) => AndroidConfig.Manifest.getMainApplicationMetaDataValue(manifest, key);
        expect(JSON.parse(getMetadataValue(androidKeys.CODE_SIGNING_METADATA) ?? 'null')).toEqual(metadata);
        expect(getMetadataValue(androidKeys.CODE_SIGNING_CERTIFICATE)).toBe(certificate);
        expect(JSON.parse(getMetadataValue(androidKeys.UPDATES_CONFIGURATION_REQUEST_HEADERS_KEY) ?? 'null')).toEqual(headers);
        expect(getMetadataValue(androidKeys.RUNTIME_VERSION)).toBe('@string/expo_runtime_version');
        expect(strings.resources.string?.find((item) => item.$.name === 'expo_runtime_version')?._)
            .toBe(plist[iosKeys.RUNTIME_VERSION]);
    });

    it.each(['preview', 'preview-apk'])('leaves the retired standalone %s identity unsigned', (profileId) => {
        const exp = getNativeProfileConfig(profileId);
        expect(exp.ios?.bundleIdentifier).toBe('dev.happier.app.preview');
        expect(exp.android?.package).toBe('dev.happier.app.preview');
        expect(exp.updates?.requestHeaders?.['expo-channel-name']).toBe('preview');
        expect(exp.updates?.codeSigningCertificate).toBeUndefined();
        expect(exp.updates?.codeSigningMetadata).toBeUndefined();
    });

    it.each([
        ['production', 'fingerprint'],
        ['production-preview', 'appVersion'],
        ['internalpreview', 'fingerprint'],
    ])('keeps the fixed signed runtime for %s when %s is requested', (profileId, runtimePolicy) => {
        const baseline = getNativeProfileConfig(profileId);
        const overridden = getNativeProfileConfig(profileId, { runtimePolicy });
        // The current config diverts this runtime to a policy object.
        expect(overridden.ios?.runtimeVersion ?? overridden.runtimeVersion)
            .toBe(baseline.ios?.runtimeVersion ?? baseline.runtimeVersion);
        expect(overridden.android?.runtimeVersion ?? overridden.runtimeVersion)
            .toBe(baseline.android?.runtimeVersion ?? baseline.runtimeVersion);
        expect(overridden.updates?.codeSigningCertificate).toBe(baseline.updates?.codeSigningCertificate);
    });

    it.each([
        { variant: 'without local overrides', localOverrides: undefined },
        { variant: 'with local overrides', localOverrides: { updates: { fallbackToCacheTimeout: 321 } } },
    ])('uses the fixed signed runtime for pipeline input $variant', ({ localOverrides }) => {
        const profile = 'production-preview';
        const baseRuntime = readUiPackageJson().happierExpoRuntimeVersion;
        const legacyPipeline = getNativeProfileConfig(profile, {
            localOverrides,
            pipelineRuntimeVersion: baseRuntime,
        });

        if (localOverrides) {
            expect(legacyPipeline.updates?.fallbackToCacheTimeout).toBe(localOverrides.updates.fallbackToCacheTimeout);
        }
        expect(legacyPipeline.runtimeVersion).not.toBe(baseRuntime);

        const fixedRuntime = getNativeProfileConfig(profile, { localOverrides }).runtimeVersion;
        if (typeof fixedRuntime !== 'string') throw new Error('Expected a fixed signed runtime');
        const matchingPipeline = getNativeProfileConfig(profile, { localOverrides, pipelineRuntimeVersion: fixedRuntime });
        for (const exp of [legacyPipeline, matchingPipeline]) {
            expect(exp.runtimeVersion).toBe(fixedRuntime);
            expect(exp.ios?.runtimeVersion ?? exp.runtimeVersion).toBe(fixedRuntime);
            expect(exp.android?.runtimeVersion ?? exp.runtimeVersion).toBe(fixedRuntime);
        }
    });

    it('keeps signed compatibility after merging an official local override', () => {
        const previousRuntime = readUiPackageJson().happierExpoRuntimeVersion;
        const exp = getNativeProfileConfig('production-preview', {
            localOverrides: {
                runtimeVersion: previousRuntime,
                ios: { runtimeVersion: previousRuntime },
                android: { runtimeVersion: previousRuntime },
                updates: {
                    fallbackToCacheTimeout: 321,
                    codeSigningCertificate: './certs/fixture.pem',
                    codeSigningMetadata: { keyid: 'fixture', alg: 'rsa-v1_5-sha256' },
                },
            },
        });

        expectOfficialUpdateVerifier(exp, 'preview', 'dev.happier.app');
        expect(exp.updates?.fallbackToCacheTimeout).toBe(321);
    });

    it('keeps the custom verifier and runtime after a local override changes the update project', () => {
        const updates = {
            url: `https://u.expo.dev/${CUSTOM_EAS_PROJECT_ID}`,
            codeSigningCertificate: './certs/fixture.pem',
            codeSigningMetadata: { keyid: 'fixture', alg: 'rsa-v1_5-sha256' },
        };
        const exp = getNativeProfileConfig('production', {
            localOverrides: {
                extra: { eas: { projectId: CUSTOM_EAS_PROJECT_ID } },
                runtimeVersion: 'custom-root',
                ios: { runtimeVersion: 'custom-ios' },
                android: { runtimeVersion: 'custom-android' },
                updates,
            },
        });

        expect(exp.extra?.eas?.projectId).toBe(CUSTOM_EAS_PROJECT_ID);
        expect(exp.updates).toMatchObject(updates);
        expect(exp.runtimeVersion).toBe('custom-root');
        expect(exp.ios?.runtimeVersion).toBe('custom-ios');
        expect(exp.android?.runtimeVersion).toBe('custom-android');
    });

    it('keeps a custom Updates endpoint on the official project outside the signed runtime', () => {
        const url = 'https://updates.example.test/custom';
        const exp = getNativeProfileConfig('production', {
            runtimePolicy: 'appVersion',
            localOverrides: { updates: { url } },
        });
        expect(exp.extra?.eas?.projectId).toBe(DEFAULT_EAS_PROJECT_ID);
        expect(exp.updates?.url).toBe(url);
        expect(exp.updates?.codeSigningCertificate).toBeUndefined();
        expect(exp.runtimeVersion).toEqual({ policy: 'appVersion' });
    });

    it.each(['alpha', 'publicdev'])('leaves the %s signing configuration unchanged', (profileId) => {
        const exp = getNativeProfileConfig(profileId);
        expect(exp.updates?.codeSigningCertificate).toBeUndefined();
        expect(exp.updates?.codeSigningMetadata).toBeUndefined();
    });

    it('keeps Expo fingerprint runtime policy for the publicdev lane', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'publicdev';
            return getPublicConfig();
        });
        expect(exp.runtimeVersion).toEqual({ policy: 'fingerprint' });
    });

    it('bumps the non-publicdev runtime train when first-party Expo native modules are part of the shipped app surface', () => {
        const pkg = readUiPackageJson();
        const nativeModules = listFirstPartyExpoNativeModules();

        expect(nativeModules).toEqual(expect.arrayContaining([
            'audio-stream-native',
            'happier-crypto-worker',
            'happier-hardware-keyboard-shortcuts',
            'happier-live-activity-authorization',
            'sherpa-native',
        ]));
        expect(pkg.happierExpoRuntimeVersion).not.toBe('0.2.0-native');
        // These trains predate the compiled Android file-actions module.
        expect(pkg.happierExpoRuntimeVersion).not.toBe('0.2.1-native');
        expect(pkg.happierExpoRuntimeVersion).not.toBe('0.2.7-native');
        // This train was built with Unistyles 3.2.4 and Nitro Modules 0.35.6.
        expect(pkg.happierExpoRuntimeVersion).not.toBe('0.3.0-native');
    });

    it('allows forcing an Expo runtime policy for development diagnostics', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'production';
            process.env.EXPO_PUBLIC_EAS_PROJECT_ID = CUSTOM_EAS_PROJECT_ID;
            process.env.HAPPIER_EXPO_RUNTIME_VERSION_POLICY = 'appVersion';
            return getPublicConfig();
        });

        expect(exp.runtimeVersion).toEqual({ policy: 'appVersion' });
    });

    it('allows forcing an explicit Expo runtime version for maintenance OTA trains', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'preview';
            process.env.EXPO_PUBLIC_EAS_PROJECT_ID = CUSTOM_EAS_PROJECT_ID;
            process.env.HAPPIER_EXPO_RUNTIME_VERSION = '18';
            return getPublicConfig();
        });

        expect(exp.runtimeVersion).toBe('18');
    });

    it('does not set newArchEnabled because SDK 55+ always enables the new architecture', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        expect('newArchEnabled' in exp).toBe(false);
    });

    it('uses EXPO_PUBLIC_EAS_PROJECT_ID with highest precedence for updates linkage', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_PUBLIC_EAS_PROJECT_ID = 'public-project-id';
            process.env.EAS_PROJECT_ID = 'eas-project-id';
            process.env.EXPO_EAS_PROJECT_ID = 'expo-project-id';
            return getPublicConfig();
        });

        expect(exp.extra?.eas?.projectId).toBe('public-project-id');
        expect(exp.updates?.url).toBe('https://u.expo.dev/public-project-id');
    });

    it('forwards sync tuning JSON into extra.app for native release builds', () => {
        const tuningJson = JSON.stringify({
            syncPerformanceTelemetryEnabled: true,
            nativeCryptoWorkerMode: 'auto',
        });
        const exp = withCleanEnv(() => {
            process.env.EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON = tuningJson;
            return getPublicConfig();
        });

        expect(exp.extra?.app?.syncTuningJson).toBe(tuningJson);
    });

    it('uses EAS_PROJECT_ID when EXPO_PUBLIC_EAS_PROJECT_ID is unset', () => {
        const exp = withCleanEnv(() => {
            process.env.EAS_PROJECT_ID = 'eas-project-id';
            process.env.EXPO_EAS_PROJECT_ID = 'expo-project-id';
            return getPublicConfig();
        });

        expect(exp.extra?.eas?.projectId).toBe('eas-project-id');
        expect(exp.updates?.url).toBe('https://u.expo.dev/eas-project-id');
    });

    it('allows EXPO_UPDATES_URL override while keeping project id override intact', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_PUBLIC_EAS_PROJECT_ID = 'public-project-id';
            process.env.EXPO_UPDATES_URL = 'https://updates.example.test/custom';
            return getPublicConfig();
        });

        expect(exp.extra?.eas?.projectId).toBe('public-project-id');
        expect(exp.updates?.url).toBe('https://updates.example.test/custom');
    });

    it('allows owner and slug overrides for local variants', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_APP_OWNER = 'example-owner';
            process.env.EXPO_APP_SLUG = 'example-slug';
            return getPublicConfig();
        });

        expect(exp.owner).toBe('example-owner');
        expect(exp.slug).toBe('example-slug');
        expect(exp.extra?.eas?.projectId).toBe(DEFAULT_EAS_PROJECT_ID);
    });

    it.each([
        { appEnv: 'development', legacyOverride: undefined },
        { appEnv: 'preview', legacyOverride: undefined },
        { appEnv: 'preview', legacyOverride: 'false' },
    ])('enables iOS background audio for $appEnv (legacy override: $legacyOverride)', ({ appEnv, legacyOverride }) => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = appEnv;
            if (legacyOverride !== undefined) process.env.EXPO_PUBLIC_IOS_BACKGROUND_AUDIO = legacyOverride;
            return getPublicConfig();
        });

        expect(getPluginOptions(exp, 'react-native-audio-api')).toEqual(expect.objectContaining({ iosBackgroundMode: true }));
    });

    it('bundles Happier notification sounds through expo-notifications', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        const uiDir = getUiDir();

        const catalogSounds = Object.values(PUSH_NOTIFICATION_BUNDLED_SOUND_FILES)
            .map(({ expoSoundName }) => `./sources/assets/sounds/${expoSoundName}`)
            .sort();

        const plugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-notifications');
        expect(plugin).toEqual([
            'expo-notifications',
            expect.objectContaining({
                sounds: catalogSounds,
            }),
        ]);
        expect(plugin).toEqual([
            'expo-notifications',
            expect.objectContaining({
                enableBackgroundRemoteNotifications: true,
            }),
        ]);
        expect(exp.extra?.app?.iosBackgroundWakeNotificationsEnabled).toBe(true);
        for (const sound of catalogSounds) {
            expect(existsSync(join(uiDir, sound))).toBe(true);
        }
    });

    it('builds the default text faces into the Android App, so its first screen is measured in them', () => {
        const fonts = getPluginOptions(withCleanEnv(() => getPublicConfig()), 'expo-font')?.android?.fonts ?? [];

        // A built-in face takes its file name as its family.
        expect(fonts.map((font: string) => basename(font, '.ttf')).sort())
            .toEqual(Object.values(BUNDLED_FONTS.inter.faces).map(({ family }) => family).sort());
        for (const font of fonts) expect(existsSync(join(getUiDir(), font))).toBe(true);
    });

    it('does not enable OTA-native debug development-client launch overrides by default', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'development';
            return getPublicConfig();
        });

        const devClientPlugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-dev-client');
        expect(devClientPlugin).toBeUndefined();
        expect(exp.developmentClient?.silentLaunch).toBeUndefined();
        expect(exp.updates?.useNativeDebug).toBeUndefined();
    });

    it('enables OTA-native debug development-client behavior only when explicitly requested by env', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'development';
            process.env.HAPPIER_EXPO_DEVCLIENT_LAUNCH_MODE = 'most-recent';
            process.env.HAPPIER_EXPO_DEVCLIENT_SILENT_LAUNCH = 'true';
            process.env.HAPPIER_EXPO_USE_NATIVE_DEBUG = 'true';
            return getPublicConfig();
        });

        const devClientPlugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-dev-client');
        expect(devClientPlugin).toEqual(['expo-dev-client', expect.objectContaining({ launchMode: 'most-recent' })]);
        expect(exp.developmentClient?.silentLaunch).toBe(true);
        expect(exp.updates?.useNativeDebug).toBe(true);
    });

    it('can opt Expo dev-client out of generated exp slug URL schemes for local app isolation', () => {
        const exp = withCleanEnv(() => {
            process.env.APP_ENV = 'development';
            process.env.HAPPIER_EXPO_DEVCLIENT_ADD_GENERATED_SCHEME = '0';
            return getPublicConfig();
        });

        const devClientPlugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-dev-client');
        expect(devClientPlugin).toEqual(['expo-dev-client', expect.objectContaining({ addGeneratedScheme: false })]);
    });

    it('does not include unused optional native plugins in the default config', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        const pluginNames = (exp.plugins ?? []).map((entry: any) => (Array.isArray(entry) ? entry[0] : entry));

        expect(pluginNames).not.toContain('expo-location');
        expect(pluginNames).not.toContain('expo-calendar');
    });

    it('draws the widget gallery and the Live Activity natively from one shared set of Swift sources', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        const widgetPlugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-widgets');

        // The seven configurable kinds are native AppIntentConfiguration widgets (HappierWidgetGallery.swift), so
        // expo-widgets generates no StaticConfiguration widget; its bundle holds the one native entry.
        expect(widgetPlugin).toEqual([
            'expo-widgets',
            expect.objectContaining({
                widgets: [],
                liveActivity: expect.objectContaining({
                    widgetName: 'HappierWidgetExtension',
                    sourceFiles: [
                        './widgets/native/HappierActivityDesign.swift',
                        './widgets/native/HappierFocusLiveActivityView.swift',
                        './widgets/native/HappierActivityWidgets.swift',
                        './widgets/native/HappierWidgetTemplates.swift',
                        './widgets/native/HappierWidgetGallery.swift',
                    ],
                    svgAssets: expect.objectContaining({
                        'agent-mark-claude': '../../packages/plugins/claude/assets/agent-mark.svg',
                        'item-glyph-workflow': 'widgets/native/assets/item-glyph-workflow.svg',
                        'item-glyph-review': 'widgets/native/assets/item-glyph-review.svg',
                        'item-glyph-triage': 'widgets/native/assets/item-glyph-triage.svg',
                        'happier-mark': 'widgets/native/assets/happier-mark.svg',
                    }),
                }),
            }),
        ]);
    });

    it('maps the live-activity frequent-updates flag through the expo-widgets plugin config', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_IOS_LIVE_ACTIVITIES_FREQUENT_UPDATES = 'true';
            return getPublicConfig();
        });
        const widgetPlugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-widgets');

        expect(widgetPlugin).toEqual([
            'expo-widgets',
            expect.objectContaining({
                frequentUpdates: true,
            }),
        ]);
    });

    it('enables ActivityKit push notifications in the expo-widgets plugin config by default', () => {
        const exp = withCleanEnv(() => getPublicConfig());
        const widgetPlugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-widgets');

        expect(widgetPlugin).toEqual([
            'expo-widgets',
            expect.objectContaining({
                enablePushNotifications: true,
            }),
        ]);
        expect(exp.extra?.app?.iosLiveActivityPushNotificationsEnabled).toBe(true);
    });

    it('publishes disabled ActivityKit push support when the static widget push flag is disabled', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_IOS_LIVE_ACTIVITIES_PUSH_NOTIFICATIONS = 'false';
            return getPublicConfig();
        });
        const widgetPlugin = (exp.plugins ?? []).find((entry: any) => Array.isArray(entry) && entry[0] === 'expo-widgets');

        expect(widgetPlugin).toEqual([
            'expo-widgets',
            expect.objectContaining({
                enablePushNotifications: false,
            }),
        ]);
        expect(exp.extra?.app?.iosLiveActivityPushNotificationsEnabled).toBe(false);
    });

    it('publishes the APNs environment used for ActivityKit token registration', () => {
        const production = withCleanEnv(() => {
            process.env.APP_ENV = 'production';
            return getPublicConfig();
        });
        const preview = withCleanEnv(() => {
            process.env.APP_ENV = 'preview';
            return getPublicConfig();
        });

        expect(production.extra?.app?.happierLiveActivityApnsEnvironment).toBe('production');
        expect(preview.extra?.app?.happierLiveActivityApnsEnvironment).toBe('sandbox');
    });

    it('prefixes the widget extension bundle identifier with the active iOS app bundle identifier', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_APP_BUNDLE_ID = 'dev.happier.app.dev.next-dev.devclient';
            return getPublicConfig();
        });

        expect(getPluginOptions(exp, 'expo-widgets')).toEqual(
            expect.objectContaining({
                bundleIdentifier: 'dev.happier.app.dev.next-dev.devclient.ExpoWidgetsTarget',
            })
        );
    });

    it('includes iOS privacy purpose strings required by App Store static analysis', () => {
        const exp = withCleanEnv(() => getPublicConfig());

        expect(exp.ios?.infoPlist?.NSPhotoLibraryUsageDescription).toBeTruthy();
        expect(exp.ios?.infoPlist?.NSPhotoLibraryAddUsageDescription).toBeTruthy();
        expect(exp.ios?.infoPlist?.NSLocationWhenInUseUsageDescription).toBeTruthy();
    });

    it('applies app.local overrides when a local config file is provided', () => {
        const exp = withCleanEnv(() => {
            process.env.EXPO_APP_LOCAL_CONFIG_PATH = join(
                getUiDir(),
                'sources',
                '__tests__',
                'config',
                'fixtures',
                'app.local.fixture.cjs',
            );
            return getPublicConfig();
        });

        expect(exp.name).toBe('Happier (local override)');
        expect(exp.ios?.infoPlist?.NSPhotoLibraryUsageDescription).toBe(
            'Local override: access photos for sharing.',
        );
        expect(getPluginOptions(exp, 'react-native-audio-api')).toEqual(
            expect.objectContaining({ iosBackgroundMode: true }),
        );
        expect((exp.plugins ?? []).filter(
            (plugin) => getPluginName(plugin) === './plugins/withAndroidVoiceForegroundService.js',
        )).toEqual(['./plugins/withAndroidVoiceForegroundService.js']);
    });
});
