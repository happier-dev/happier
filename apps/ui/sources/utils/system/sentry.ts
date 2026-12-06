import { createElement, useRef, type ComponentType } from 'react';
import { Platform } from 'react-native';
import type * as SentrySdk from '@sentry/react-native';
import Constants from 'expo-constants';
import * as Application from 'expo-application';
import { parseOptionalBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import { config } from '@/config';
import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';
import { readWebRuntimeConfigString } from '@/sync/runtime/webRuntimeConfig';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { loadStartupAccountPrivacyChoices } from '@/sync/domains/state/startupAccountSettings';
import { redactSentryTelemetry } from '@/utils/system/sentryTelemetryRedaction';

declare global {
    // eslint-disable-next-line no-var
    var __HAPPIER_SENTRY_INIT__: boolean | undefined;
    // eslint-disable-next-line no-var
    var __HAPPIER_CRASH_REPORTS_OPTOUT__: boolean | undefined;
}

type SentryModule = typeof SentrySdk;

const CRASH_REPORTS_FEATURE_ID = 'app.crashReports' as const satisfies FeatureId;
const IOS_REPLAY_DEFAULT_DISABLED_MAJOR_VERSION = 26;
let cachedReplayIntegration: any | null = null;
let loadedSentryModule: SentryModule | null = null;
let sentryLoadPromise: Promise<SentryModule | null> | null = null;
let sentryInitPromise: Promise<SentryModule | null> | null = null;
let sentrySessionEpoch = 0;

function loadSentrySdk(): Promise<SentryModule | null> {
    if (loadedSentryModule) return Promise.resolve(loadedSentryModule);
    if (!sentryLoadPromise) {
        sentryLoadPromise = import('@sentry/react-native')
            .then((mod) => {
                loadedSentryModule = mod;
                return mod;
            })
            .catch(() => {
                sentryLoadPromise = null;
                return null;
            });
    }
    return sentryLoadPromise;
}

function parseBooleanEnv(raw: string | undefined, defaultValue: boolean): boolean {
    const parsed = parseOptionalBooleanEnv(raw);
    return parsed === null ? defaultValue : parsed;
}

function parseRateEnv(raw: string | undefined, defaultValue: number): number {
    const parsed = Number.parseFloat(String(raw ?? '').trim());
    const value = Number.isFinite(parsed) ? parsed : defaultValue;
    return Math.max(0, Math.min(1, value));
}

// IMPORTANT: Expo only inlines EXPO_PUBLIC_* variables when accessed via dot notation.
const STATIC_SENTRY_DSN = process.env.EXPO_PUBLIC_SENTRY_DSN;
const STATIC_SENTRY_DSN_TAURI = process.env.EXPO_PUBLIC_SENTRY_DSN_TAURI;
const STATIC_SENTRY_SEND_DEFAULT_PII = process.env.EXPO_PUBLIC_SENTRY_SEND_DEFAULT_PII;
const STATIC_SENTRY_ENABLE_LOGS = process.env.EXPO_PUBLIC_SENTRY_ENABLE_LOGS;
const STATIC_SENTRY_ENABLE_REPLAY = process.env.EXPO_PUBLIC_SENTRY_ENABLE_REPLAY;
const STATIC_SENTRY_ALLOW_REPLAY_ON_IOS_26 = process.env.EXPO_PUBLIC_SENTRY_ALLOW_REPLAY_ON_IOS_26;
const STATIC_SENTRY_ENABLE_SPOTLIGHT = process.env.EXPO_PUBLIC_SENTRY_ENABLE_SPOTLIGHT;
const STATIC_SENTRY_REPLAYS_SESSION_SAMPLE_RATE = process.env.EXPO_PUBLIC_SENTRY_REPLAYS_SESSION_SAMPLE_RATE;
const STATIC_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE = process.env.EXPO_PUBLIC_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE;
const STATIC_SENTRY_ENVIRONMENT = process.env.EXPO_PUBLIC_SENTRY_ENVIRONMENT;
const STATIC_SENTRY_RELEASE = process.env.EXPO_PUBLIC_SENTRY_RELEASE;

function parseRuntimeMajorVersion(version: unknown): number | null {
    if (typeof version === 'number') {
        return Number.isFinite(version) ? Math.trunc(version) : null;
    }
    if (typeof version !== 'string') return null;
    const match = /^(\d+)/.exec(version.trim());
    if (!match) return null;
    const parsed = Number.parseInt(match[1] ?? '', 10);
    return Number.isFinite(parsed) ? parsed : null;
}

function isIosReplayDefaultDisabledRuntime(): boolean {
    if (Platform.OS !== 'ios') return false;
    const majorVersion = parseRuntimeMajorVersion(Platform.Version);
    return majorVersion !== null && majorVersion >= IOS_REPLAY_DEFAULT_DISABLED_MAJOR_VERSION;
}

function resolveReplayEnabled(): boolean {
    if (!parseBooleanEnv(STATIC_SENTRY_ENABLE_REPLAY, false)) return false;
    if (!isIosReplayDefaultDisabledRuntime()) return true;
    return parseBooleanEnv(STATIC_SENTRY_ALLOW_REPLAY_ON_IOS_26, false);
}

/** The Account's crash-report choice, or null while this device does not know its settings yet. */
function resolveCrashReportsOptOut(): boolean | null {
    if (typeof globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__ === 'boolean') {
        return globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__;
    }
    const startupChoices = loadStartupAccountPrivacyChoices();
    // Unknown stays uncached: the settings owner decides through applyCrashReportsOptOut.
    if (!startupChoices) return null;
    globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__ = startupChoices.crashReportsOptOut;
    return startupChoices.crashReportsOptOut;
}

function resolveSentryEnv() {
    // The generic web image reads its DSN at container start; build-time values remain the fallback.
    const baseDsn = readWebRuntimeConfigString('sentryDsn') || (STATIC_SENTRY_DSN ?? '').trim();
    const tauriDsn = (STATIC_SENTRY_DSN_TAURI ?? '').trim();
    // Which desktop shell is hosting the app is decided by the canonical seam owner, never by
    // sniffing the bridge globals here: the Electron target installs a Tauri-shaped bridge, so a
    // local sniff would file its crashes under the Tauri project.
    const dsn = desktopHostKind() === 'tauri' && tauriDsn ? tauriDsn : baseDsn;
    if (!dsn) return null;

    const variant = typeof config.variant === 'string' ? config.variant.trim() : '';
    const inferredEnvironment = variant || undefined;

    const sendDefaultPii = parseBooleanEnv(STATIC_SENTRY_SEND_DEFAULT_PII, false);
    const enableLogs = parseBooleanEnv(STATIC_SENTRY_ENABLE_LOGS, false);
    const enableReplay = resolveReplayEnabled();
    const spotlight = parseBooleanEnv(STATIC_SENTRY_ENABLE_SPOTLIGHT, false);

    const replaysSessionSampleRate = parseRateEnv(STATIC_SENTRY_REPLAYS_SESSION_SAMPLE_RATE, 0.1);
    const replaysOnErrorSampleRate = parseRateEnv(STATIC_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE, 1);

    const environment = readWebRuntimeConfigString('sentryEnvironment') || (STATIC_SENTRY_ENVIRONMENT ?? '').trim() || inferredEnvironment;
    const release = (STATIC_SENTRY_RELEASE ?? '').trim() || undefined;

    return {
        dsn,
        sendDefaultPii,
        enableLogs,
        enableReplay,
        spotlight,
        replaysSessionSampleRate,
        replaysOnErrorSampleRate,
        environment,
        release,
    };
}

function readStringValue(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function readBooleanValue(value: unknown): boolean | undefined {
    return typeof value === 'boolean' ? value : undefined;
}

function readRuntimeContext(): Record<string, string | boolean> {
    const constants = Constants as unknown as Record<string, unknown>;
    const expoConfig = (
        constants.expoConfig && typeof constants.expoConfig === 'object' && !Array.isArray(constants.expoConfig)
            ? constants.expoConfig
            : {}
    ) as Record<string, unknown>;
    const identityVariant = readStringValue((config as { identityVariant?: unknown }).identityVariant);

    return {
        ...(readStringValue(config.variant) ? { variant: readStringValue(config.variant)! } : {}),
        ...(identityVariant ? { identityVariant } : {}),
        ...(readStringValue(Application.applicationId) ? { applicationId: readStringValue(Application.applicationId)! } : {}),
        ...(readStringValue(Application.nativeApplicationVersion)
            ? { nativeApplicationVersion: readStringValue(Application.nativeApplicationVersion)! }
            : {}),
        ...(readStringValue(Application.nativeBuildVersion) ? { nativeBuildVersion: readStringValue(Application.nativeBuildVersion)! } : {}),
        ...(readStringValue(constants.appOwnership) ? { appOwnership: readStringValue(constants.appOwnership)! } : {}),
        ...(readStringValue(constants.executionEnvironment)
            ? { executionEnvironment: readStringValue(constants.executionEnvironment)! }
            : {}),
        ...(readBooleanValue(constants.isDevice) !== undefined ? { isDevice: readBooleanValue(constants.isDevice)! } : {}),
        ...(readBooleanValue(constants.debugMode) !== undefined ? { debugMode: readBooleanValue(constants.debugMode)! } : {}),
        ...(readStringValue(expoConfig.version) ? { expoVersion: readStringValue(expoConfig.version)! } : {}),
        ...(readStringValue(expoConfig.runtimeVersion) ? { runtimeVersion: readStringValue(expoConfig.runtimeVersion)! } : {}),
        ...(readStringValue(expoConfig.sdkVersion) ? { sdkVersion: readStringValue(expoConfig.sdkVersion)! } : {}),
        platform: Platform.OS,
        platformVersion: String(Platform.Version),
    };
}

function setSentryTag(sdk: SentryModule, key: string, value: unknown): void {
    const tagValue = readStringValue(value);
    if (!tagValue) return;
    try {
        sdk.setTag(key, tagValue);
    } catch {
        // ignore reporting failures
    }
}

function applySentryRuntimeContext(sdk: SentryModule): void {
    const context = readRuntimeContext();

    setSentryTag(sdk, 'happier.variant', context.variant);
    setSentryTag(sdk, 'happier.identity_variant', context.identityVariant);
    setSentryTag(sdk, 'happier.app_ownership', context.appOwnership);
    setSentryTag(sdk, 'happier.execution_environment', context.executionEnvironment);
    setSentryTag(sdk, 'happier.platform', context.platform);
    setSentryTag(sdk, 'happier.native_build', context.nativeBuildVersion);

    try {
        sdk.setContext('happier.runtime', context);
    } catch {
        // ignore reporting failures
    }
}

function resolveEnabledSentryConfig() {
    if (getFeatureBuildPolicyDecision(CRASH_REPORTS_FEATURE_ID) === 'deny') return null;
    if (resolveCrashReportsOptOut() !== false) return null;
    return resolveSentryEnv();
}

function initializeSentryWithSdk(
    sdk: SentryModule,
    resolved: NonNullable<ReturnType<typeof resolveSentryEnv>>,
): void {
    cachedReplayIntegration = null;
    const replayIntegration =
        resolved.enableReplay
            ? (() => {
                  try {
                      const integration = sdk.mobileReplayIntegration();
                      cachedReplayIntegration = integration;
                      return integration;
                  } catch {
                      cachedReplayIntegration = null;
                      return null;
                  }
              })()
            : null;

    sdk.init({
        dsn: resolved.dsn,
        ...(resolved.environment ? { environment: resolved.environment } : null),
        ...(resolved.release ? { release: resolved.release } : null),
        sendDefaultPii: resolved.sendDefaultPii,
        enableLogs: resolved.enableLogs,
        beforeSend: redactSentryTelemetry,
        beforeSendTransaction: redactSentryTelemetry,
        beforeBreadcrumb: redactSentryTelemetry,
        ...(resolved.enableLogs ? { beforeSendLog: redactSentryTelemetry } : null),
        ...(resolved.enableReplay
            ? {
                  replaysSessionSampleRate: resolved.replaysSessionSampleRate,
                  replaysOnErrorSampleRate: resolved.replaysOnErrorSampleRate,
                  integrations: replayIntegration ? [replayIntegration] : [],
              }
            : null),
        spotlight: __DEV__ && resolved.spotlight,
    });
    applySentryRuntimeContext(sdk);

    if (cachedReplayIntegration && typeof cachedReplayIntegration.startBuffering === 'function') {
        // Prefer privacy-preserving buffered mode when sessions aren't sampled.
        if (resolved.replaysSessionSampleRate <= 0 && resolved.replaysOnErrorSampleRate > 0) {
            try {
                cachedReplayIntegration.startBuffering();
            } catch {
                // ignore
            }
        }
    }
}

function ensureSentryInitialized(): Promise<SentryModule | null> {
    if (globalThis.__HAPPIER_SENTRY_INIT__) {
        if (sentryInitPromise) return sentryInitPromise;
        return loadSentrySdk();
    }
    const resolved = resolveEnabledSentryConfig();
    if (!resolved) return Promise.resolve(null);

    globalThis.__HAPPIER_SENTRY_INIT__ = true;
    const epoch = sentrySessionEpoch;

    if (loadedSentryModule) {
        initializeSentryWithSdk(loadedSentryModule, resolved);
        const ready = Promise.resolve(loadedSentryModule);
        sentryInitPromise = ready;
        return ready;
    }

    const initPromise = loadSentrySdk().then((sdk) => {
        if (
            !sdk
            || epoch !== sentrySessionEpoch
            || !globalThis.__HAPPIER_SENTRY_INIT__
            || resolveCrashReportsOptOut() !== false
        ) {
            if (!sdk && epoch === sentrySessionEpoch) {
                // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
                delete globalThis.__HAPPIER_SENTRY_INIT__;
                if (sentryInitPromise === initPromise) sentryInitPromise = null;
            }
            return null;
        }
        initializeSentryWithSdk(sdk, resolved);
        return sdk;
    });
    sentryInitPromise = initPromise;
    return initPromise;
}

function closeLoadedSentryIfInitialized(): void {
    sentrySessionEpoch += 1;
    sentryInitPromise = null;
    cachedReplayIntegration = null;
    if (globalThis.__HAPPIER_SENTRY_INIT__) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete globalThis.__HAPPIER_SENTRY_INIT__;
        if (loadedSentryModule && typeof loadedSentryModule.close === 'function') {
            void loadedSentryModule.close().catch(() => {});
        }
    }
}

export function initializeSentryOnce(): void {
    void ensureSentryInitialized();
}

export function applyCrashReportsOptOut(optOut: boolean): void {
    globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__ = Boolean(optOut);

    if (optOut) {
        closeLoadedSentryIfInitialized();
        return;
    }

    initializeSentryOnce();
}

export function resetCrashReportsOnLogout(): void {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__;
    closeLoadedSentryIfInitialized();
}

export function wrapWithSentryIfEnabled<T extends ComponentType<any>>(Component: T): T {
    if (!resolveEnabledSentryConfig()) return Component;

    // Ensure init happens before wrap to avoid Sentry "App Start Span" warnings.
    const initPromise = ensureSentryInitialized();
    if (loadedSentryModule && typeof loadedSentryModule.wrap === 'function') {
        return loadedSentryModule.wrap(Component) as unknown as T;
    }

    let wrappedComponent: ComponentType<any> | null = null;
    void initPromise.then((sdk) => {
        if (sdk && typeof sdk.wrap === 'function') {
            wrappedComponent = sdk.wrap(Component);
        }
    });

    const SentryDeferredWrapper = ((props: Record<string, unknown>) => {
        // Lock the mounted component type on first render so an async SDK load
        // never swaps component types and remounts the root subtree.
        const mountedComponentRef = useRef<ComponentType<any> | null>(null);
        if (mountedComponentRef.current === null) {
            mountedComponentRef.current = wrappedComponent ?? Component;
        }
        return createElement(mountedComponentRef.current, props);
    }) as unknown as T;

    return SentryDeferredWrapper;
}

export function captureExceptionIfEnabled(
    error: unknown,
    context?: Readonly<{
        tags?: Record<string, string>;
        extra?: Record<string, unknown>;
    }>,
): void {
    if (!resolveEnabledSentryConfig()) return;

    const epoch = sentrySessionEpoch;
    const initPromise = ensureSentryInitialized();
    if (loadedSentryModule && globalThis.__HAPPIER_SENTRY_INIT__) {
        try {
            loadedSentryModule.captureException(error, context);
        } catch {
            // ignore reporting failures
        }
        return;
    }

    void initPromise.then((sdk) => {
        if (!sdk || epoch !== sentrySessionEpoch || resolveCrashReportsOptOut() !== false) return;
        try {
            sdk.captureException(error, context);
        } catch {
            // ignore reporting failures
        }
    });
}

export function addBreadcrumbIfEnabled(breadcrumb: Parameters<typeof SentrySdk.addBreadcrumb>[0]): void {
    if (!resolveEnabledSentryConfig()) return;

    const epoch = sentrySessionEpoch;
    const initPromise = ensureSentryInitialized();
    if (loadedSentryModule && globalThis.__HAPPIER_SENTRY_INIT__) {
        try {
            loadedSentryModule.addBreadcrumb(breadcrumb);
        } catch {
            // ignore reporting failures
        }
        return;
    }

    void initPromise.then((sdk) => {
        if (!sdk || epoch !== sentrySessionEpoch || resolveCrashReportsOptOut() !== false) return;
        try {
            sdk.addBreadcrumb(breadcrumb);
        } catch {
            // ignore reporting failures
        }
    });
}
