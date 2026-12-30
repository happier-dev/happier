import React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// posthog-react-native is the vendor boundary: record what reaches the SDK.
const posthog = vi.hoisted(() => ({
  constructed: [] as Array<Record<string, unknown> | undefined>,
  calls: [] as Array<[string, ...unknown[]]>,
  // What the SDK persists on the device across launches.
  persistedDistinctId: null as string | null,
}));

vi.mock('posthog-react-native', () => ({
  default: class PostHogMock {
    constructor(_apiKey: string, options?: Record<string, unknown>) {
      posthog.constructed.push(options);
    }
    capture(...args: unknown[]) {
      posthog.calls.push(['capture', ...args]);
    }
    screen(...args: unknown[]) {
      posthog.calls.push(['screen', ...args]);
    }
    identify(...args: unknown[]) {
      posthog.calls.push(['identify', ...args]);
      posthog.persistedDistinctId = args[0] as string;
      this.reloadFeatureFlags();
    }
    // The SDK posts the distinct id for flags here, also while opted out (@posthog/core 1.14.1).
    reloadFeatureFlags() {
      posthog.calls.push(['flags']);
    }
    getDistinctId() {
      return posthog.persistedDistinctId ?? 'generated-anonymous-id';
    }
    group(...args: unknown[]) {
      posthog.calls.push(['group', ...args]);
    }
    reset() {
      posthog.calls.push(['reset']);
      posthog.persistedDistinctId = null;
      this.reloadFeatureFlags();
    }
    async flush() {
      posthog.calls.push(['flush']);
    }
    async optIn() {
      posthog.calls.push(['optIn']);
    }
    async optOut() {
      posthog.calls.push(['optOut']);
    }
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
  config: {
    postHogKey: 'ph_test_key',
    postHogHost: 'https://example.posthog.test',
  },
}));

const sentEvents = () =>
  posthog.calls.filter(
    ([method]) =>
      method === 'capture' ||
      method === 'screen' ||
      method === 'identify' ||
      method === 'group',
  );

async function importTracking() {
  const mod = await import('./tracking');
  if (!mod.tracking) throw new Error('expected tracking to be enabled');
  return mod.tracking;
}

async function persistAcknowledgedAccountSettings(
  settings: Record<string, unknown>,
) {
  const { saveActiveAccountSettingsScope, saveAccountSettings } =
    await import('@/sync/domains/state/accountSettingsPersistence');
  const { settingsParse } = await import('@/sync/domains/settings/settings');
  const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
  const scope = { serverId: getActiveServerSnapshot().serverId, accountId: 'acct_consent' };
  saveActiveAccountSettingsScope(scope);
  saveAccountSettings(scope, settingsParse(settings), 3);
}

describe('tracking consent', () => {
  beforeEach(async () => {
    vi.resetModules();
    posthog.constructed.length = 0;
    posthog.calls.length = 0;
    posthog.persistedDistinctId = null;
    process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = '';
    const { getPersistenceStorage } =
      await import('@/sync/domains/state/persistenceStorage');
    getPersistenceStorage().clearAll();
  });

  it('sends screen views personless and leaves other events as the SDK built them', async () => {
    await importTracking();

    // The SDK's capture() sets $process_person_profile itself after the event properties, so
    // only its before_send hook, which runs last, can decide it for $screen.
    const beforeSend = (posthog.constructed[0] ?? {}).before_send as (
      event: { event: string; properties: Record<string, unknown> },
    ) => { event: string; properties: Record<string, unknown> } | null;
    expect(
      beforeSend({ event: '$screen', properties: { $screen_name: 'home', $process_person_profile: true } }),
    ).toEqual({ event: '$screen', properties: { $screen_name: 'home', $process_person_profile: false } });
    const appOpened = { event: 'app_opened', properties: { $process_person_profile: true } };
    expect(beforeSend(appOpened)).toBe(appOpened);
  });

  it('sends each screen once per PostHog session', async () => {
    await importTracking();
    const beforeSend = (posthog.constructed[0] ?? {}).before_send as (
      event: { event: string; properties: Record<string, unknown> },
    ) => unknown;
    const screen = (name: string, sessionId: string) =>
      beforeSend({ event: '$screen', properties: { $screen_name: name, $session_id: sessionId } });

    expect(screen('home', 'session-1')).toBeTruthy();
    expect(screen('session', 'session-1')).toBeTruthy();
    expect(screen('home', 'session-1')).toBeNull();
    expect(screen('session', 'session-1')).toBeNull();
    expect(screen('home', 'session-2')).toBeTruthy();
    // A capture the SDK could not attach to a session is still sent.
    expect(screen('home', '')).toBeTruthy();
    expect(screen('home', '')).toBeTruthy();
  });

  it('labels every event with the app version and which client sent it', async () => {
    await importTracking();
    const customAppProperties = (posthog.constructed[0] ?? {}).customAppProperties as (
      props: Record<string, unknown>,
    ) => Record<string, unknown>;

    // The SDK reads the version from expo-application, which has none on web and desktop.
    expect(customAppProperties({ $device_type: 'Desktop', $app_version: null })).toEqual({
      $device_type: 'Desktop',
      $app_version: '1.2.3',
      client_surface: 'web',
    });
    expect(customAppProperties({ $app_version: '9.9.9' })).toEqual(expect.objectContaining({ $app_version: '9.9.9' }));
  });

  it('does not identify again on a later launch when PostHog already has this person', async () => {
    await persistAcknowledgedAccountSettings({ analyticsOptOut: false });
    const first = await importTracking();
    first.optIn();
    first.identify('anon-1');

    vi.resetModules();
    posthog.calls.length = 0;
    const second = await importTracking();
    second.optIn();
    second.identify('anon-1');
    second.identify('anon-1', { acct_setting__sessionListDensity: 'cozy' });

    expect(posthog.calls.filter(([method]) => method === 'identify')).toEqual([
      ['identify', 'anon-1', { acct_setting__sessionListDensity: 'cozy' }],
    ]);
  });

  it('never asks PostHog for lifecycle events, remote config, flags or surveys', async () => {
    await importTracking();

    expect(posthog.constructed).toHaveLength(1);
    const options = posthog.constructed[0] ?? {};
    expect(options.captureAppLifecycleEvents).not.toBe(true);
    expect(options).toEqual(
      expect.objectContaining({
        disableRemoteConfig: true,
        preloadFeatureFlags: false,
        disableSurveys: true,
      }),
    );
  });

  it('holds events on a device that does not know the Account settings yet, then sends them once allowed', async () => {
    const tracking = await importTracking();

    tracking.capture('account_created');
    tracking.identify('anon-1', { acct_setting__analyticsOptOut: false });
    expect(sentEvents()).toEqual([]);

    tracking.optIn();

    expect(sentEvents().map(([method, name]) => [method, name])).toEqual([
      ['capture', 'app_opened'],
      ['capture', 'account_created'],
      ['identify', 'anon-1'],
    ]);
  });

  it('drops held events and sends nothing further once the Account is opted out', async () => {
    const tracking = await importTracking();

    tracking.capture('account_restored');
    tracking.optOut();
    tracking.capture('message_sent');
    tracking.screen('/settings');
    tracking.identify('anon-1', { acct_setting__sessionListDensity: 'cozy' });
    tracking.group('device_user', 'anon-1:device', {
      local_setting__themePreference: 'dark',
    });

    expect(sentEvents()).toEqual([]);
  });

  it('releases held events when the Home confirms the Account allows analytics', async () => {
    await persistAcknowledgedAccountSettings({ analyticsOptOut: false });
    const tracking = await importTracking();

    tracking.capture('message_sent');
    expect(sentEvents()).toEqual([]);
    tracking.optIn();

    expect(sentEvents().map(([, name]) => name)).toEqual([
      'app_opened',
      'message_sent',
    ]);
  });

  it('sends the first full person and device snapshots only after the Account opts in', async () => {
    await importTracking();
    const { initializeTracking } = await import('./index');
    const { SettingsAnalyticsRuntime } = await import('./settingsAnalytics/SettingsAnalyticsRuntime');
    const { renderScreen } = await import('@/dev/testkit');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverProfiles');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');

    await storage.getState().activateSettingsScope({
      serverId: getActiveServerSnapshot().serverId,
      accountId: 'acct_consent',
    });
    storage.getState().applySettings({
      ...settingsDefaults, analyticsOptOut: true, sessionListIdentityDisplay: 'avatar',
    }, 1);
    initializeTracking('anon-1');
    storage.getState().applyLocalSettings({ themePreference: 'dark' }, { persist: false });
    const screen = await renderScreen(React.createElement(SettingsAnalyticsRuntime));
    const snapshots = () => sentEvents().filter(([method, , properties]) =>
      method === 'group' || (method === 'identify' && properties !== undefined));
    try {
      expect(sentEvents()).toEqual([]);
      await act(async () => {
        storage.getState().applySettingsLocal({ analyticsOptOut: false });
      });
      expect(snapshots()).toEqual([
        ['identify', 'anon-1', expect.objectContaining({
          acct_setting__analyticsOptOut: false, acct_setting__sessionListIdentityDisplay: 'avatar',
        })],
        ['group', 'device_user', expect.stringMatching(/^anon-1:/), expect.objectContaining({
          local_setting__themePreference: 'dark',
        })],
      ]);

      const beforeOptOut = sentEvents().length;
      await act(async () => {
        storage.getState().applySettingsLocal({ analyticsOptOut: true, sessionListIdentityDisplay: 'none' });
        storage.getState().applyLocalSettings({ themePreference: 'light' }, { persist: false });
      });
      expect(sentEvents()).toHaveLength(beforeOptOut);
      await act(async () => {
        storage.getState().applySettingsLocal({ analyticsOptOut: false });
      });
      expect(snapshots().slice(2)).toEqual([
        ['identify', 'anon-1', expect.objectContaining({ acct_setting__sessionListIdentityDisplay: 'none' })],
        ['group', 'device_user', expect.stringMatching(/^anon-1:/), expect.objectContaining({
          local_setting__themePreference: 'light',
        })],
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('sends nothing at startup when the known Account settings opt out', async () => {
    await persistAcknowledgedAccountSettings({ analyticsOptOut: true });
    const tracking = await importTracking();

    tracking.capture('message_sent');
    tracking.identify('anon-1', {});

    expect(sentEvents()).toEqual([]);
  });

  it('starts each browser tab with the choice of its own Home, not of the Home used last', async () => {
    const tab = new Map<string, string>();
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => void tab.set(key, value),
      removeItem: (key: string) => void tab.delete(key),
    });
    try {
      const { setActiveServerId, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
      const { saveAccountSettings, saveActiveAccountSettingsScope } = await import('@/sync/domains/state/accountSettingsPersistence');
      const { settingsParse } = await import('@/sync/domains/settings/settings');
      const homes = [
        await upsertServerProfile({ serverUrl: 'https://private.example.test', name: 'private' }),
        await upsertServerProfile({ serverUrl: 'https://open.example.test', name: 'open' }),
      ];
      const scopes = homes.map((home) => ({ serverId: home.id, accountId: `account-${home.id}` }));
      saveAccountSettings(scopes[0]!, settingsParse({ analyticsOptOut: true, crashReportsOptOut: true, showLineNumbers: false }), 3);
      saveAccountSettings(scopes[1]!, settingsParse({ showLineNumbers: true }), 3);
      saveActiveAccountSettingsScope(scopes[1]!); // The other tab, with the open Home, was used last.
      const { loadStartupAccountPrivacyChoices, loadStartupAccountSettings } = await import('@/sync/domains/state/startupAccountSettings');

      await setActiveServerId(homes[0]!.id, { scope: 'tab' });
      (await importTracking()).capture('private_tab');
      expect(sentEvents()).toEqual([]);
      expect(loadStartupAccountPrivacyChoices()).toBeNull();
      expect(loadStartupAccountSettings().scope).toBeNull();

      await setActiveServerId(homes[1]!.id, { scope: 'tab' });
      expect(loadStartupAccountPrivacyChoices()).toEqual({ analyticsOptOut: false, crashReportsOptOut: false });
      expect(loadStartupAccountSettings().scope).toEqual(scopes[1]);

      // A link names its Home before the tab has changed to it.
      vi.stubGlobal('window', { location: { href: `https://app.example.test/?serverId=${homes[0]!.id}`, origin: 'https://app.example.test' } });
      expect(loadStartupAccountPrivacyChoices()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns to holding after logout until the next Account settings are known', async () => {
    await persistAcknowledgedAccountSettings({ analyticsOptOut: false });
    const tracking = await importTracking();

    tracking.optIn();
    tracking.reset();
    tracking.capture('account_restored');

    expect(sentEvents().map(([, name]) => name)).toEqual(['app_opened']);
    tracking.optOut();
    expect(sentEvents().map(([, name]) => name)).toEqual(['app_opened']);
  });

  it('asks for no feature flags when the App changes from a Home that allows analytics to one that refuses', async () => {
    await persistAcknowledgedAccountSettings({ analyticsOptOut: false });
    const tracking = await importTracking();
    tracking.optIn();
    tracking.identify('anon-1');

    tracking.reset();
    tracking.optOut();

    expect(posthog.calls.map(([method]) => method)).toContain('reset');
    expect(posthog.calls.filter(([method]) => method === 'flags')).toEqual([]);
  });

  describe('server_kind', () => {
    async function activateServer(serverUrl: string) {
      const { upsertServerProfile, setActiveServerId } =
        await import('@/sync/domains/server/serverProfiles');
      const profile = await upsertServerProfile({ serverUrl });
      await setActiveServerId(profile.id);
      return profile;
    }

    function capturedProperties(event: string) {
      return posthog.calls.find(
        ([method, name]) => method === 'capture' && name === event,
      )?.[2] as Record<string, unknown> | undefined;
    }

    it('marks events on the Happier Cloud server as cloud', async () => {
      await activateServer('https://api.happier.dev');
      const tracking = await importTracking();
      tracking.optIn();

      tracking.capture('message_sent');

      expect(capturedProperties('message_sent')).toEqual({
        server_kind: 'cloud',
      });
    });

    it('marks events on any other server as self_hosted without its URL', async () => {
      await activateServer('https://happier.example.internal');
      const tracking = await importTracking();
      tracking.optIn();

      tracking.capture('message_sent', { kind: 'x' });
      tracking.screen('/settings');

      expect(capturedProperties('message_sent')).toEqual({
        kind: 'x',
        server_kind: 'self_hosted',
      });
      const screen = posthog.calls.find(([method]) => method === 'screen');
      expect(screen?.[2]).toEqual({ server_kind: 'self_hosted' });
      expect(JSON.stringify(posthog.calls)).not.toContain('example.internal');
    });

    it('uses the server an event belongs to over the active server', async () => {
      const cloud = await activateServer('https://api.happier.dev');
      const selfHosted = await activateServer(
        'https://happier.example.internal',
      );
      const tracking = await importTracking();
      tracking.optIn();

      tracking.capture(
        'scm_status_sync_failed',
        { errorCode: 'COMMAND_FAILED' },
        { serverId: cloud.id },
      );

      expect(selfHosted.id).not.toBe(cloud.id);
      expect(capturedProperties('scm_status_sync_failed')).toEqual({
        errorCode: 'COMMAND_FAILED',
        server_kind: 'cloud',
      });
    });

    it('attaches nothing while analytics is opted out', async () => {
      await activateServer('https://api.happier.dev');
      const tracking = await importTracking();
      tracking.optOut();

      tracking.capture('message_sent');

      expect(sentEvents()).toEqual([]);
    });
  });

  it('disables PostHog analytics when browser Global Privacy Control is set, even if Account settings allow analytics', async () => {
    await persistAcknowledgedAccountSettings({ analyticsOptOut: false });
    const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { globalPrivacyControl: true },
    });
    try {
      const mod = await import('./tracking');
      expect(mod.tracking).toBeNull();
      expect(posthog.constructed).toEqual([]);
      expect(sentEvents()).toEqual([]);
    } finally {
      if (previousNavigator) {
        Object.defineProperty(globalThis, 'navigator', previousNavigator);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });
});
