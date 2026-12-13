import { beforeEach, describe, expect, it, vi } from 'vitest';

// PostHog is the third-party SDK boundary; the fake records what our consent owner asks of it.
const posthog = vi.hoisted(() => ({
    options: null as Record<string, unknown> | null,
    calls: [] as Array<[string, ...unknown[]]>,
    // What the SDK persists on the device across launches.
    persistedDistinctId: null as string | null,
}));

vi.mock('posthog-react-native', () => ({
    default: class PostHogFake {
        constructor(_apiKey: string, options: Record<string, unknown>) {
            posthog.options = options;
        }
        optIn() { posthog.calls.push(['optIn']); }
        optOut() { posthog.calls.push(['optOut']); }
        identify(...args: unknown[]) {
            posthog.calls.push(['identify', ...args]);
            posthog.persistedDistinctId = args[0] as string;
        }
        getDistinctId() { return posthog.persistedDistinctId ?? 'generated-anonymous-id'; }
        register(...args: unknown[]) { posthog.calls.push(['register', ...args]); }
        reset(...args: unknown[]) {
            posthog.calls.push(['reset', ...args]);
            posthog.persistedDistinctId = null;
        }
        capture(...args: unknown[]) { posthog.calls.push(['capture', ...args]); }
    },
}));

// expo-constants is the platform boundary that carries the app version this bundle was built as.
vi.mock('expo-constants', () => ({
    default: {
        statusBarHeight: 0,
        expoConfig: { version: '1.2.3', extra: {} },
        manifest: null,
        manifest2: null,
    },
}));

vi.mock('@/config', () => ({
    config: { postHogKey: 'ph_test_key' },
}));

function callsNamed(name: string) {
    return posthog.calls.filter(([method]) => method === name);
}

async function loadWithActiveServer(serverUrl: string) {
    const servers = await import('@/sync/domains/server/serverProfiles');
    const profile = servers.upsertServerProfile({ serverUrl, name: 'Active', source: 'manual' });
    servers.setActiveServerId(profile.id, { scope: 'device' });
    const track = await import('./index');
    return { servers, track };
}

describe('analytics consent owner', () => {
    beforeEach(() => {
        vi.resetModules();
        posthog.options = null;
        posthog.calls = [];
        posthog.persistedDistinctId = null;
    });

    it('starts PostHog opted out, without lifecycle events (they carry the launch URL) or flag/config fetches', async () => {
        await import('./tracking');
        // Every launch starts opted out, even when a previous launch had opted in.
        expect(posthog.calls).toEqual([['optOut']]);
        expect(posthog.options).toEqual(expect.objectContaining({
            captureAppLifecycleEvents: false,
            defaultOptIn: false,
            preloadFeatureFlags: false,
            disableRemoteConfig: true,
        }));
    });

    it('labels every event with the app version and which client sent it', async () => {
        await import('./tracking');
        const customAppProperties = posthog.options?.customAppProperties as (props: Record<string, unknown>) => Record<string, unknown>;

        // The SDK reads the version from expo-application, which has none on web and desktop.
        expect(customAppProperties({ $device_type: 'Desktop', $app_version: null })).toEqual({
            $device_type: 'Desktop',
            $app_version: '1.2.3',
            client_surface: 'web',
        });
        expect(customAppProperties({ $app_version: '9.9.9' })).toEqual(expect.objectContaining({ $app_version: '9.9.9' }));
    });

    it('sends each screen once per PostHog session', async () => {
        await import('./tracking');
        const beforeSend = posthog.options?.before_send as (event: { event: string; properties: Record<string, unknown> }) => unknown;
        const screen = (name: string, sessionId: string) => beforeSend({
            event: '$screen',
            properties: { $screen_name: name, $session_id: sessionId },
        });

        expect(screen('home', 'session-1')).toBeTruthy();
        expect(screen('session/:id', 'session-1')).toBeTruthy();
        expect(screen('home', 'session-1')).toBeNull();
        expect(screen('session/:id', 'session-1')).toBeNull();
        expect(screen('home', 'session-2')).toBeTruthy();
        // A capture the SDK could not attach to a session is still sent.
        expect(screen('home', '')).toBeTruthy();
        expect(screen('home', '')).toBeTruthy();
    });

    it('sends $screen events without person processing, and leaves every other event to the SDK', async () => {
        await import('./tracking');
        const beforeSend = posthog.options?.before_send as (event: { event: string; properties: Record<string, unknown> }) => unknown;

        expect(beforeSend({ event: '$screen', properties: { $screen_name: 'settings', $process_person_profile: true } })).toEqual({
            event: '$screen',
            properties: { $screen_name: 'settings', $process_person_profile: false },
        });
        const other = { event: 'message_sent', properties: { $process_person_profile: true } };
        expect(beforeSend(other)).toEqual(other);
    });

    it('does not identify or register anything before the analytics setting is applied', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');

        expect(callsNamed('identify')).toEqual([]);
        expect(callsNamed('register')).toEqual([]);
        expect(track.getTrackingAnonymousUserId()).toBeNull();
    });

    it('opts in, identifies and registers server_kind=cloud once analytics is allowed on Happier Cloud', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.applyAnalyticsOptOut(false);

        expect(callsNamed('optIn')).toHaveLength(1);
        expect(callsNamed('identify')).toEqual([['identify', 'anon-1', { name: 'anon-1' }]]);
        expect(callsNamed('register')).toEqual([['register', { server_kind: 'cloud' }]]);
        expect(track.getTrackingAnonymousUserId()).toBe('anon-1');
    });

    it('registers server_kind=self_hosted for any other server and never the URL', async () => {
        const { track } = await loadWithActiveServer('https://relay.example.test:8443');
        track.applyAnalyticsOptOut(false);

        expect(callsNamed('register')).toEqual([['register', { server_kind: 'self_hosted' }]]);
        expect(JSON.stringify(posthog.calls)).not.toContain('relay.example.test');
    });

    it('re-registers server_kind when the active server changes while allowed', async () => {
        const { servers, track } = await loadWithActiveServer('https://api.happier.dev');
        track.applyAnalyticsOptOut(false);
        const other = servers.upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Other', source: 'manual' });
        servers.setActiveServerId(other.id, { scope: 'device' });

        expect(callsNamed('register').at(-1)).toEqual(['register', { server_kind: 'self_hosted' }]);
    });

    it('registers and identifies nothing while opted out, including after a server change', async () => {
        const { servers, track } = await loadWithActiveServer('https://api.happier.dev');
        posthog.calls = [];
        track.initializeTracking('anon-1');
        track.applyAnalyticsOptOut(true);
        const other = servers.upsertServerProfile({ serverUrl: 'https://relay.example.test', name: 'Other', source: 'manual' });
        servers.setActiveServerId(other.id, { scope: 'device' });

        expect(callsNamed('optOut')).toHaveLength(1);
        expect(callsNamed('optIn')).toEqual([]);
        expect(callsNamed('identify')).toEqual([]);
        expect(callsNamed('register')).toEqual([]);
        expect(track.getTrackingAnonymousUserId()).toBeNull();
    });

    it('does not identify again on a later launch when PostHog already has this person', async () => {
        const first = await loadWithActiveServer('https://api.happier.dev');
        first.track.initializeTracking('anon-1');
        first.track.applyAnalyticsOptOut(false);

        vi.resetModules();
        posthog.calls = [];
        const second = await loadWithActiveServer('https://api.happier.dev');
        second.track.initializeTracking('anon-1');
        second.track.applyAnalyticsOptOut(false);

        expect(callsNamed('identify')).toEqual([]);
        expect(second.track.getTrackingAnonymousUserId()).toBe('anon-1');
    });

    it('sends app_opened once per launch, only once analytics is allowed', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        expect(callsNamed('capture')).toEqual([]);

        track.applyAnalyticsOptOut(false);
        track.applyAnalyticsOptOut(true);
        track.applyAnalyticsOptOut(false);

        expect(callsNamed('capture')).toEqual([['capture', 'app_opened']]);
    });

    it('sends no app_opened when the setting turns analytics off', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.applyAnalyticsOptOut(true);

        expect(callsNamed('capture')).toEqual([]);
    });

    it('identifies once per allowed anon id, not on every repeated settings apply', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.applyAnalyticsOptOut(false);
        track.applyAnalyticsOptOut(false);

        expect(callsNamed('identify')).toHaveLength(1);
    });

    it('returns to the opted-out state after logout until the setting is applied again', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.applyAnalyticsOptOut(false);
        track.trackLogout();
        posthog.calls = [];
        track.initializeTracking('anon-2');

        expect(callsNamed('identify')).toEqual([]);
        expect(callsNamed('register')).toEqual([]);
        track.applyAnalyticsOptOut(false);
        expect(callsNamed('identify')).toEqual([['identify', 'anon-2', { name: 'anon-2' }]]);
    });

    it('forgets which person and group properties were sent when logout resets PostHog', async () => {
        const persistence = await import('@/sync/domains/state/persistence');
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.applyAnalyticsOptOut(false);
        persistence.saveAnalyticsPropertiesSent('person', { subject: 'anon-1', fullSentAtMs: 1, properties: { a: 1 } });
        persistence.saveAnalyticsPropertiesSent('device_user', { subject: 'anon-1:d', fullSentAtMs: 1, properties: { b: 2 } });

        track.trackLogout();

        expect(persistence.loadAnalyticsPropertiesSent('person')).toBeNull();
        expect(persistence.loadAnalyticsPropertiesSent('device_user')).toBeNull();
    });
});

describe('account events around consent', () => {
    beforeEach(() => {
        vi.resetModules();
        posthog.calls = [];
        posthog.persistedDistinctId = null;
    });

    it('holds account_created until the setting is applied, then sends it once after identify', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.trackAccountCreated();
        expect(callsNamed('capture')).toEqual([]);

        track.applyAnalyticsOptOut(false);
        track.applyAnalyticsOptOut(false);

        expect(posthog.calls.filter(([m]) => m === 'identify' || m === 'capture')).toEqual([
            ['identify', 'anon-1', { name: 'anon-1' }],
            ['capture', 'app_opened'],
            ['capture', 'account_created'],
        ]);
    });

    it('drops a held account event when the setting turns analytics off', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.trackAccountRestored();
        track.applyAnalyticsOptOut(true);
        track.applyAnalyticsOptOut(false);

        expect(callsNamed('capture')).toEqual([]);
    });

    it('opts out when another account signs in, until that account\'s setting is applied', async () => {
        const { track } = await loadWithActiveServer('https://api.happier.dev');
        track.initializeTracking('anon-1');
        track.applyAnalyticsOptOut(false);
        posthog.calls = [];

        track.initializeTracking('anon-2');

        expect(callsNamed('optOut')).toHaveLength(1);
        expect(callsNamed('identify')).toEqual([]);
        expect(track.getTrackingAnonymousUserId()).toBeNull();
        track.applyAnalyticsOptOut(false);
        expect(callsNamed('identify')).toEqual([['identify', 'anon-2', { name: 'anon-2' }]]);
    });
});

describe('voice session events', () => {
    beforeEach(() => {
        vi.resetModules();
        posthog.calls = [];
    });

    it('carry the voice provider only: no session id and no error text', async () => {
        const track = await import('./index');
        track.trackVoiceSessionToggled('realtime');
        track.trackVoiceSessionError('realtime');

        expect(callsNamed('capture')).toEqual([
            ['capture', 'voice_session_toggled', { providerId: 'realtime' }],
            ['capture', 'voice_session_error', { providerId: 'realtime' }],
        ]);
    });
});
