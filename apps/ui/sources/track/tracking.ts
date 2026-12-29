import { config } from '@/config';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import PostHog, { type PostHogOptions } from 'posthog-react-native';
import { Platform } from 'react-native';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';
import { getActiveServerUrl, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { loadStartupAccountPrivacyChoices } from '@/sync/domains/state/startupAccountSettings';
import { readCurrentAppVersion } from '@/sync/runtime/readCurrentAppRuntimeInfo';
import { desktopHostPlatform, isDesktopHost } from '@/utils/platform/desktopHost';
import { createHappierAnalyticsClient, HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS, isBrowserPrivacySignalBlocked } from './happierAnalyticsClient';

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

type TrackingProperties = NonNullable<Parameters<PostHog['capture']>[1]>;

type BeforeSendHook = Extract<NonNullable<PostHogOptions['before_send']>, (event: never) => unknown>;
type CaptureEvent = Parameters<BeforeSendHook>[0];
type AppProperties = Parameters<Extract<NonNullable<PostHogOptions['customAppProperties']>, (properties: never) => unknown>>[0];
type ClientSurface = 'desktop' | 'ios' | 'android' | 'web';

/** Which Happier client sends the event. PostHog's own `$device_type` cannot tell the desktop app from a browser. */
function resolveClientSurface(): ClientSurface {
    if (isDesktopHost()) return 'desktop';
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
 * sent in the same PostHog session is dropped (going back to `home` was most of all events). The
 * SDK still registers `$screen_name` for the session, so later events keep naming the current
 * screen. Screen views are counted, not attached to the person: the SDK's capture() sets
 * `$process_person_profile` itself after reading event properties (posthog-react-native 4.24.1,
 * @posthog/core 1.14.1), so only before_send, which runs after it, can decide it.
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

/**
 * Whether the active Account allows analytics. `pending` means this device does not know the
 * Account's settings yet (new device, cleared storage, signed out): calls are held in memory
 * and sent only once the settings owner reports the Account's choice.
 */
type TrackingConsent = 'pending' | 'allowed' | 'denied';

export type TrackingClient = Readonly<{
    /** The SDK instance, only for PostHogProvider context; never call it directly. */
    client: PostHog | null;
    /** `serverId` names the server the event belongs to; otherwise the active server is used. */
    capture(event: string, properties?: TrackingProperties, options?: Readonly<{ serverId?: string | null }>): void;
    screen(name: string, properties?: TrackingProperties): void;
    identify(distinctId: string, properties?: TrackingProperties): void;
    group(groupType: string, groupKey: string, properties?: TrackingProperties): void;
    /** Forget the person; the next Account's choice is unknown until its settings arrive. */
    reset(): void;
    flush(): Promise<void>;
    isConsentAllowed(): boolean;
    subscribeConsent(listener: () => void): () => void;
    /** The Account's analytics opt-out is known and allows analytics. */
    optIn(): void;
    /** The Account's analytics opt-out is known and set. */
    optOut(): void;
}>;

/** Coarse, id-free kind of the server an event belongs to, decided by the Happier Cloud identity owner. */
function resolveServerKind(serverId: string | null | undefined): 'cloud' | 'self_hosted' | null {
    try {
        const serverUrl = serverId ? getServerProfileById(serverId)?.serverUrl ?? '' : getActiveServerUrl();
        if (!serverUrl) return null;
        return isHappierCloudServerUrl(serverUrl) ? 'cloud' : 'self_hosted';
    } catch {
        return null;
    }
}

function withServerKind(properties: TrackingProperties | undefined, serverId?: string | null): TrackingProperties | undefined {
    const serverKind = resolveServerKind(serverId);
    return serverKind ? { ...properties, server_kind: serverKind } : properties;
}

function createTrackingClient(): TrackingClient | null {
    if (isBrowserPrivacySignalBlocked()) return null;
    const url = config.happierAnalyticsUrl?.trim();
    const key = config.happierAnalyticsKey?.trim();
    const happierConfig = url && key?.startsWith('pub_') ? { url, key } : null;
    const postHogKey = config.postHogKey?.trim();
    if (!happierConfig && !postHogKey) return null;

    const startupChoices = loadStartupAccountPrivacyChoices();
    let consent: TrackingConsent = startupChoices === null
        ? 'pending'
        : startupChoices.analyticsOptOut ? 'denied' : 'allowed';
    const postHog = !happierConfig && postHogKey ? new PostHog(postHogKey, {
        host: (config.postHogHost ?? POSTHOG_DEFAULT_HOST).trim() || POSTHOG_DEFAULT_HOST,
        defaultOptIn: consent === 'allowed',
        // The app uses no PostHog flags, surveys or remote config; these fetches would carry
        // the distinct id even for an opted-out Account.
        disableRemoteConfig: true,
        preloadFeatureFlags: false,
        disableSurveys: true,
        before_send: sendScreenViewsOncePerSessionPersonless,
        customAppProperties: withHappierAppProperties,
    }) : null;
    // identify(), group() and reset() ask for flags with the distinct id even while opted out, and
    // the SDK has no option against it (@posthog/core 1.14.1).
    if (postHog) postHog.reloadFeatureFlags = () => undefined;
    const clientSurface = happierConfig ? resolveClientSurface() : null;
    const nativePlatform = Platform.OS === 'ios' ? 'iOS' : Platform.OS === 'android' ? 'Android' : undefined;
    const selectedClient = postHog ?? (happierConfig && clientSurface ? createHappierAnalyticsClient({
        ...happierConfig,
        serviceName: `app-${clientSurface}`,
        metadata: {
            platform: clientSurface,
            os: (clientSurface === 'desktop' ? desktopHostPlatform() : nativePlatform) ?? undefined,
            appVersion: readCurrentAppVersion() ?? undefined,
        },
    }) : null);
    if (!selectedClient) return null;
    const client = selectedClient;
    const consentListeners = new Set<() => void>();
    const isConsentAllowed = () => consent === 'allowed';

    function publishConsentChange(previousConsent: TrackingConsent): void {
        if ((previousConsent === 'allowed') !== isConsentAllowed()) {
            consentListeners.forEach((listener) => listener());
        }
    }

    // Held calls of a pending device. Bounded by the session: they leave on the first decision.
    type Transport = typeof client;
    const held: Array<(transport: Transport) => void> = [];

    function run(call: (transport: Transport) => void): void {
        if (consent === 'allowed') call(client);
        else if (consent === 'pending' && (postHog || held.length < HAPPIER_ANALYTICS_MAX_BUFFERED_EVENTS)) held.push(call);
    }

    function decide(next: 'allowed' | 'denied'): void {
        const previousConsent = consent;
        consent = next;
        const calls = held.splice(0);
        if (next === 'allowed') {
            void client.optIn();
            for (const call of calls) call(client);
        } else {
            void client.optOut();
        }
        publishConsentChange(previousConsent);
    }

    if (consent === 'allowed') void client.optIn();
    else void client.optOut();

    const tracking: TrackingClient = {
        client: postHog,
        capture: (event, properties, options) => {
            if (consent === 'denied') return;
            const resolved = withServerKind(properties, options?.serverId);
            run((transport) => transport.capture(event, resolved));
        },
        screen: (name, properties) => {
            if (consent === 'denied') return;
            const resolved = withServerKind(properties);
            run((transport) => transport.screen(name, resolved));
        },
        identify: (distinctId, properties) => run((transport) => {
            // Every PostHog identify() is a billed $identify event. The SDK keeps the distinct id
            // across launches (reset() at logout clears it), so a launch does not identify a
            // person PostHog already has; properties are still sent.
            if (!properties && postHog?.getDistinctId() === distinctId) return;
            transport.identify(distinctId, properties);
        }),
        group: (groupType, groupKey, properties) => run((transport) => transport.group(groupType, groupKey, properties)),
        reset: () => {
            held.length = 0;
            const previousConsent = consent;
            consent = 'pending';
            client.reset();
            void client.optOut();
            publishConsentChange(previousConsent);
        },
        isConsentAllowed,
        subscribeConsent: (listener) => {
            consentListeners.add(listener);
            return () => consentListeners.delete(listener);
        },
        flush: () => consent === 'allowed' ? client.flush() : Promise.resolve(),
        optIn: () => decide('allowed'),
        optOut: () => decide('denied'),
    };
    // A launch count without the launch URL that PostHog's own lifecycle events carry.
    tracking.capture('app_opened');
    return tracking;
}

export const tracking = (!isEmbedWindowContext() && getFeatureBuildPolicyDecision(ANALYTICS_FEATURE_ID) !== 'deny')
    ? createTrackingClient()
    : null;
