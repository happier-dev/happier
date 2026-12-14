import { config } from '@/config';
import PostHog, { type PostHogOptions } from 'posthog-react-native';
import { Platform } from 'react-native';
import type { FeatureId } from '@happier-dev/protocol';
import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';
import { readCurrentAppVersion } from '@/sync/runtime/readCurrentAppRuntimeInfo';
import { isTauriDesktop } from '@/utils/platform/tauri';

const ANALYTICS_FEATURE_ID = 'app.analytics' as const satisfies FeatureId;

/**
 * Ingest region, as a compile-time constant rather than an environment variable.
 *
 * PostHog Cloud US and EU are SEPARATE deployments: a project key issued in one
 * region is not valid in the other, and posting to the wrong host loses the
 * event without an error anyone sees. Our project (129992) is EU.
 *
 * This used to default to `https://us.i.posthog.com`, and app.config.js sets
 * `postHogKey` but never `postHogHost` — so unless EXPO_PUBLIC_POSTHOG_HOST was
 * exported into the build, every event from the app went to the wrong continent
 * and was dropped. `EXPO_PUBLIC_POSTHOG_HOST` still overrides this for a fork or
 * a self-hosted PostHog; the difference is that forgetting it is no longer a
 * silent data loss. apps/website/src/analytics/config.ts pins its region the
 * same way, for the same reason.
 */
const POSTHOG_DEFAULT_HOST = 'https://eu.i.posthog.com';

type BeforeSendHook = Extract<NonNullable<PostHogOptions['before_send']>, (event: never) => unknown>;
type CaptureEvent = Parameters<BeforeSendHook>[0];
type AppProperties = Parameters<Extract<NonNullable<PostHogOptions['customAppProperties']>, (properties: never) => unknown>>[0];

/** Which Happier client sends the event. PostHog's own `$device_type` cannot tell the desktop app from a browser. */
type ClientSurface = 'desktop' | 'ios' | 'android' | 'web';

function resolveClientSurface(): ClientSurface {
    if (isTauriDesktop()) return 'desktop';
    if (Platform.OS === 'ios' || Platform.OS === 'android') return Platform.OS;
    return 'web';
}

/**
 * The SDK reads `$app_version` from expo-application, which has none on web and in the desktop
 * app, so their events could not be broken down by release.
 */
function withHappierAppProperties(properties: AppProperties): AppProperties & Readonly<{ client_surface: ClientSurface }> {
    return {
        ...properties,
        $app_version: properties.$app_version ?? readCurrentAppVersion() ?? undefined,
        client_surface: resolveClientSurface(),
    };
}

// The screens already sent in the current PostHog session.
let screenViewsSession: Readonly<{ sessionId: string; screens: Set<string> }> | null = null;

/**
 * `$screen` counts which screens a session reaches, not every visit: a repeat of a screen already
 * sent in the same PostHog session is dropped (going back to `home` from each Session was most of
 * all events). The SDK still registers `$screen_name` for the session, so later events keep naming
 * the current screen. Screen views are counted, not attached to the person: the SDK's capture()
 * sets `$process_person_profile` itself after reading event properties, so it can only be
 * overridden here, in the before_send hook that runs after it (and only for an opted-in client).
 */
function sendScreenViewsOncePerSessionPersonless(event: CaptureEvent): CaptureEvent | null {
    if (!event || event.event !== '$screen') return event;
    const sessionId = typeof event.properties?.$session_id === 'string' ? event.properties.$session_id : '';
    const screenName = typeof event.properties?.$screen_name === 'string' ? event.properties.$screen_name : '';
    if (sessionId && screenName) {
        if (screenViewsSession?.sessionId !== sessionId) screenViewsSession = { sessionId, screens: new Set() };
        if (screenViewsSession.screens.has(screenName)) return null;
        screenViewsSession.screens.add(screenName);
    }
    return { ...event, properties: { ...event.properties, $process_person_profile: false } };
}

function createTrackingClient(apiKey: string): PostHog {
    const client = new PostHog(apiKey, {
        host: (config.postHogHost ?? POSTHOG_DEFAULT_HOST).trim() || POSTHOG_DEFAULT_HOST,
        // Lifecycle events are off: `Application Opened` carries the launch URL, which can hold a
        // pairing secret, a share token or a self-hosted server address.
        captureAppLifecycleEvents: false,
        // Nothing is sent until the account's analytics setting is applied (applyAnalyticsOptOut).
        defaultOptIn: false,
        // The app reads no PostHog feature flags or remote config; do not fetch them at startup.
        // (This SDK version still reloads flags on identify, group changes and reset.)
        preloadFeatureFlags: false,
        disableRemoteConfig: true,
        before_send: sendScreenViewsOncePerSessionPersonless,
        customAppProperties: withHappierAppProperties,
    });
    // A previous launch may have opted in; start every launch opted out until the setting is applied.
    client.optOut();
    return client;
}

export const tracking = (config.postHogKey && getFeatureBuildPolicyDecision(ANALYTICS_FEATURE_ID) !== 'deny')
    ? createTrackingClient(config.postHogKey)
    : null;
