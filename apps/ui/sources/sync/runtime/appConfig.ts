import Constants from 'expo-constants';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

import { parseOptionalBooleanEnv } from '@happier-dev/protocol';
import { readConfiguredServerUrlEnv } from '@/sync/domains/server/readConfiguredServerUrlEnv';
import { readWebRuntimeConfigString } from '@/sync/runtime/webRuntimeConfig';

export interface AppConfig {
    variant?: string;
    identityVariant?: string;
    cliNpmDistTag?: string;
    postHogKey?: string;
    postHogHost?: string;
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
                Object.assign(config, appConfig);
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
                Object.assign(config, appConfig);
                if (__DEV__) console.log('[loadAppConfig] Loaded from Constants.expoConfig:', Object.keys(config));
            }
        }
    } catch (e) {
        console.warn('[loadAppConfig] Error accessing Constants.expoConfig:', e);
    }

    // Android default for socket transports. Long-polling socket.io handshakes are silently
    // killed when the OS freezes a backgrounded app, and the RN/okhttp layer delivers no error
    // event for them, which can wedge Socket.IO's Manager mid-handshake (every later connect
    // becomes a no-op and times out). Websocket connections surface close/error events and skip
    // the long-polling handshake churn entirely, so Android defaults to websocket-only.
    // An explicit manifest value (`extra.app.socketForceWebsocketOnly`) and the
    // EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET override below still win over this default.
    if (config.socketForceWebsocketOnly === undefined && Platform.OS === 'android') {
        config.socketForceWebsocketOnly = true;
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
    // The hosted web image is generic, so its operator supplies PostHog at container start; that
    // value wins over the build-time one. The build-time key is the one app.config.js resolved for
    // this build identity: the shared EXPO_PUBLIC_POSTHOG_KEY is not read here, because a dev or
    // preview bundle inlines it too and would send to the production project.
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
