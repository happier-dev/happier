import Constants from 'expo-constants';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { z } from 'zod/mini';

import { readBrokerOAuthAppCallbackV1, readBrokerOAuthCallbackV1 } from '@happier-dev/protocol/broker/brokerOAuthCallbacksV1';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { DeploymentIdentifierV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { parseOptionalBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';
import { readConfiguredServerUrlEnv } from '@/sync/domains/server/readConfiguredServerUrlEnv';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { readWebRuntimeConfigString } from '@/sync/runtime/webRuntimeConfig';

const cloudBrokerWrappingPin = z.strictObject({
    v: z.literal(1),
    homeOrigin: z.url({ protocol: /^https$/u }),
    homeId: DeploymentIdentifierV1Schema,
    brokerId: DeploymentIdentifierV1Schema,
    wrappingKey: z.strictObject({
        keyId: DeploymentIdentifierV1Schema,
        publicKey: z.string().check(z.refine(value =>
            decodeCanonicalBase64UrlFixedLength(value, XWING_DRAFT11_PUBLIC_KEY_BYTES) !== null)),
    }),
    rentalReceiptPublicKey: z.optional(z.string().check(z.refine(value =>
        decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null))),
});

const installedBrokerOAuthPin = z.extend(cloudBrokerWrappingPin, {
    callbackUrl: z.string().check(z.refine(value => readBrokerOAuthCallbackV1(value) !== null)),
    appCallbackUrl: z.string().check(z.refine(value => readBrokerOAuthAppCallbackV1(value) !== null)),
    proofLifetimeMs: z.int().check(z.positive()),
});
const cloudBrokerPin = z.union([cloudBrokerWrappingPin, installedBrokerOAuthPin]);
export type InstalledBrokerOAuthPin = z.output<typeof installedBrokerOAuthPin>;

export function isInstalledBrokerOAuthPin(pin: AppConfig['happierCloudBrokerPin']): pin is InstalledBrokerOAuthPin {
    return pin !== undefined && 'proofLifetimeMs' in pin;
}

export interface AppConfig {
    happierCloudBrokerPin?: z.output<typeof cloudBrokerPin>;
    variant?: string;
    identityVariant?: string;
    cliNpmDistTag?: string;
    postHogKey?: string;
    postHogHost?: string;
    happierAnalyticsUrl?: string;
    happierAnalyticsKey?: string;
    revenueCatAppleKey?: string;
    revenueCatGoogleKey?: string;
    serverUrl?: string;
    enableDevPushTokenRegistration?: boolean;
    socketForceWebsocketOnly?: boolean;
    filesPreviewMaxBytes?: number;
}

const DEFAULT_FILES_PREVIEW_MAX_BYTES = 2_500_000;

function parseBooleanEnv(value: string | undefined): boolean | undefined {
    const parsed = parseOptionalBooleanEnv(value);
    return parsed === null ? undefined : parsed;
}

function parseOptionalPositiveIntEnv(value: string | undefined): number | undefined {
    const raw = String(value ?? '').trim();
    if (!raw) return undefined;
    const num = Number(raw);
    if (!Number.isFinite(num)) return undefined;
    const int = Math.floor(num);
    if (int <= 0) return undefined;
    return int;
}

function readConfiguredFilesPreviewMaxBytesEnv(): number | undefined {
    return (
        parseOptionalPositiveIntEnv(process.env.EXPO_PUBLIC_HAPPIER_FILES_PREVIEW_MAX_BYTES)
        ?? parseOptionalPositiveIntEnv(process.env.EXPO_PUBLIC_HAPPY_FILES_PREVIEW_MAX_BYTES)
        ?? parseOptionalPositiveIntEnv(process.env.EXPO_PUBLIC_FILES_PREVIEW_MAX_BYTES)
    );
}

/**
 * Loads app configuration from various manifest sources.
 * Looks for the "app" field in expoConfig.extra across different manifests
 * and merges them into a single configuration object.
 * 
 * Priority (later overrides earlier):
 * 1. ExponentConstants native module manifest (fetches embedded manifest)
 * 2. Constants.expoConfig
 */
export function loadAppConfig(): AppConfig {
    const config: Partial<AppConfig> = {};
    const brokerClient = readInstalledBrokerClient();
    let embeddedBrokerPin: unknown;

    try {
        // 1. Try ExponentConstants native module directly
        const ExponentConstants = requireOptionalNativeModule('ExponentConstants');
        if (ExponentConstants && ExponentConstants.manifest) {
            let exponentManifest = ExponentConstants.manifest;

            // On Android, manifest is passed as JSON string
            if (typeof exponentManifest === 'string') {
                try {
                    exponentManifest = JSON.parse(exponentManifest);
                } catch (e) {
                    console.warn('[loadAppConfig] Failed to parse ExponentConstants.manifest:', e);
                }
            }

            // Look for app config in various locations
            const appConfig = exponentManifest?.extra?.app;
            if (appConfig && typeof appConfig === 'object') {
                const { happierCloudBrokerPin, ...settings } = appConfig;
                Object.assign(config, settings);
                if (brokerClient === 'mobile') embeddedBrokerPin = happierCloudBrokerPin;
                if (__DEV__) console.log('[loadAppConfig] Loaded from ExponentConstants:', Object.keys(config));
            }
        }
    } catch (e) {
        console.warn('[loadAppConfig] Error accessing ExponentConstants:', e);
    }

    try {
        // 2. Try Constants.expoConfig
        if (Constants.expoConfig?.extra?.app) {
            const appConfig = Constants.expoConfig.extra.app;
            if (typeof appConfig === 'object') {
                // The Broker pin comes from the embedded app config. An update can replace ordinary settings.
                const { happierCloudBrokerPin: _ignoredPin, ...settings } = appConfig;
                Object.assign(config, settings);
                if (__DEV__) console.log('[loadAppConfig] Loaded from Constants.expoConfig:', Object.keys(config));
            }
        }
    } catch (e) {
        console.warn('[loadAppConfig] Error accessing Constants.expoConfig:', e);
    }

    if (brokerClient === 'desktop') {
        // Expo inlines this manifest into the exported bundle. Constants.expoConfig can
        // read an update manifest, so it cannot supply the packaged desktop pin.
        const manifest = process.env.APP_MANIFEST;
        if (manifest) {
            try {
                const embedded = JSON.parse(manifest) as { extra?: { app?: { happierCloudBrokerPin?: unknown } } } | null;
                embeddedBrokerPin = embedded?.extra?.app?.happierCloudBrokerPin;
            } catch (e) {
                console.warn('[loadAppConfig] Failed to parse embedded desktop manifest:', e);
            }
        }
    }

    if (embeddedBrokerPin !== undefined) {
        const pin = cloudBrokerPin.safeParse(embeddedBrokerPin);
        if (pin.success) config.happierCloudBrokerPin = pin.data;
    }

    // Override with EXPO_PUBLIC_* env vars if present at runtime and different
    // Why: Native config is baked at prebuild time, but EXPO_PUBLIC_* vars
    // are available at runtime via process.env. This allows devs to change
    // keys without rebuilding native code.
    if (process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE && config.revenueCatAppleKey !== process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE) {
        if (__DEV__) console.log('[loadAppConfig] Override revenueCatAppleKey from EXPO_PUBLIC_REVENUE_CAT_APPLE');
        config.revenueCatAppleKey = process.env.EXPO_PUBLIC_REVENUE_CAT_APPLE;
    }
    if (process.env.EXPO_PUBLIC_REVENUE_CAT_GOOGLE && config.revenueCatGoogleKey !== process.env.EXPO_PUBLIC_REVENUE_CAT_GOOGLE) {
        if (__DEV__) console.log('[loadAppConfig] Override revenueCatGoogleKey from EXPO_PUBLIC_REVENUE_CAT_GOOGLE');
        config.revenueCatGoogleKey = process.env.EXPO_PUBLIC_REVENUE_CAT_GOOGLE;
    }
    // The generic web image is configured at container start, so its operator's PostHog key wins over
    // the build-time one. The build-time key is the one app.config.js resolved for this build identity:
    // the shared EXPO_PUBLIC_POSTHOG_KEY is not read here, because a dev or preview bundle inlines it
    // too and would send to the production project.
    const posthogKeyFromRuntimeConfig = readWebRuntimeConfigString('posthogKey');
    if (posthogKeyFromRuntimeConfig && config.postHogKey !== posthogKeyFromRuntimeConfig) {
        if (__DEV__) console.log('[loadAppConfig] Override postHogKey from the web runtime config');
        config.postHogKey = posthogKeyFromRuntimeConfig;
    }
    const posthogHostFromEnv = readWebRuntimeConfigString('posthogHost') || process.env.EXPO_PUBLIC_POSTHOG_HOST;
    if (posthogHostFromEnv && config.postHogHost !== posthogHostFromEnv) {
        if (__DEV__) console.log('[loadAppConfig] Override postHogHost from the web runtime config or EXPO_PUBLIC_POSTHOG_HOST');
        config.postHogHost = posthogHostFromEnv;
    }
    const happierAnalyticsUrl = process.env.EXPO_PUBLIC_HAPPIER_ANALYTICS_URL?.trim();
    const happierAnalyticsKey = process.env.EXPO_PUBLIC_HAPPIER_ANALYTICS_KEY?.trim();
    if (happierAnalyticsUrl && happierAnalyticsKey) {
        config.happierAnalyticsUrl = happierAnalyticsUrl;
        config.happierAnalyticsKey = happierAnalyticsKey;
    }
    const configuredServerUrl = readConfiguredServerUrlEnv();
    if (configuredServerUrl && config.serverUrl !== configuredServerUrl) {
        if (__DEV__) console.log('[loadAppConfig] Override serverUrl from EXPO_PUBLIC_HAPPIER_SERVER_URL/EXPO_PUBLIC_HAPPY_SERVER_URL/EXPO_PUBLIC_SERVER_URL');
        config.serverUrl = configuredServerUrl;
    }

    const enableDevPushFromEnv = parseBooleanEnv(process.env.EXPO_PUBLIC_ENABLE_DEV_PUSH_TOKEN_REGISTRATION);
    if (enableDevPushFromEnv !== undefined && config.enableDevPushTokenRegistration !== enableDevPushFromEnv) {
        if (__DEV__) console.log('[loadAppConfig] Override enableDevPushTokenRegistration from EXPO_PUBLIC_ENABLE_DEV_PUSH_TOKEN_REGISTRATION');
        config.enableDevPushTokenRegistration = enableDevPushFromEnv;
    }

    const forceWebsocketFromEnv = parseBooleanEnv(process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET);
    if (forceWebsocketFromEnv !== undefined && config.socketForceWebsocketOnly !== forceWebsocketFromEnv) {
        if (__DEV__) console.log('[loadAppConfig] Override socketForceWebsocketOnly from EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET');
        config.socketForceWebsocketOnly = forceWebsocketFromEnv;
    }

    const filesPreviewMaxBytesFromEnv = readConfiguredFilesPreviewMaxBytesEnv();
    if (filesPreviewMaxBytesFromEnv !== undefined && config.filesPreviewMaxBytes !== filesPreviewMaxBytesFromEnv) {
        if (__DEV__) console.log('[loadAppConfig] Override filesPreviewMaxBytes from EXPO_PUBLIC_*_FILES_PREVIEW_MAX_BYTES');
        config.filesPreviewMaxBytes = filesPreviewMaxBytesFromEnv;
    }

    const filesPreviewMaxBytesValue = typeof config.filesPreviewMaxBytes === 'number' && Number.isFinite(config.filesPreviewMaxBytes)
        ? Math.floor(config.filesPreviewMaxBytes)
        : null;
    config.filesPreviewMaxBytes = filesPreviewMaxBytesValue && filesPreviewMaxBytesValue > 0
        ? filesPreviewMaxBytesValue
        : DEFAULT_FILES_PREVIEW_MAX_BYTES;

    return config as AppConfig;
}
