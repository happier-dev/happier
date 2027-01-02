import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import { renderScreen, waitForTestEvent, type RenderScreenResult } from '@/dev/testkit';
import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

// The device platform is the boundary (a native Popover mounts in-tree); the shell mount, attempt
// projection, glance presentation and the glance itself stay real.
installPopoverCommonModuleMocks({
  reactNative: async () => {
    const { createReactNativeNativeMock } =
      await import('@/dev/testkit/mocks/reactNative');
    const viewport = { width: 1024, height: 768 };
    return createReactNativeNativeMock(
      { platformOS: 'ios' },
      {
        useWindowDimensions: () => viewport,
        Dimensions: { get: () => ({ ...viewport, scale: 1, fontScale: 1 }) },
      },
    );
  },
});

const { getStorage } = await import('@/sync/domains/state/storage');
const { voiceSettingsParse } =
  await import('@/sync/domains/settings/voiceSettings');
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } =
  await import('@/sync/api/capabilities/serverFeaturesClient');
const { registerVoiceAdapters } =
  await import('@/voice/session/voiceAdapterRegistry');
const { createLocalConversationVoiceAdapter } =
  await import('@/voice/adapters/localConversation/localConversationAdapter');
const { resetVoiceSessionStoreForTests, recordVoiceSessionEndReason, setVoiceSessionSnapshot } =
  await import('@/voice/session/voiceSessionStore');
const { SessionCockpitChromeRegistryProvider } =
  await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { PluginSurfaceFocusEligibilityProvider } =
  await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { setVoiceGlanceOpen, reportVoiceCompanionSectionOnScreen } = await import('./voiceCompanionSectionReveal');
const { VoicePresenceAppShellMount } =
  await import('./VoicePresenceAppShellMount');

const chromeRegistry = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const keyboard = await import('@/hooks/ui/useKeyboardHeight');
const pet = await import('@/components/pets/source/useSelectedPetPackage');
const native = await import('react-native');
const storageHooks = await import('@/sync/domains/state/storage');

const initialStorage = getStorage().getState();
let screen: RenderScreenResult | null = null;

describe('the open glance and its container', () => {
  beforeEach(() => {
    resetVoiceSessionStoreForTests();
    resetServerFeaturesClientForTests();
    primeServerFeaturesSnapshot({
      snapshot: {
        status: 'ready',
        features: FeaturesResponseSchema.parse({
          features: { voice: { enabled: true } },
          capabilities: {},
        }),
      },
    });
    registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
    setVoiceSessionSnapshot({
      adapterId: 'local_conversation',
      sessionId: 'voice-shell',
      status: 'connected',
      mode: 'listening',
      canStop: true,
    });
  });
  afterEach(async () => {
    await screen?.unmount();
    screen = null;
    getStorage().setState(initialStorage, true);
    registerVoiceAdapters([]);
    resetVoiceSessionStoreForTests();
    resetServerFeaturesClientForTests();
    vi.restoreAllMocks();
  });

  it('rests above the system bar when the shell around it already reserves that bar', async () => {
    const platform = native.Platform.OS;
    native.Platform.OS = 'web';
    try {
      const { AppShellSafeAreaProvider } = await import('@/components/ui/layout/useChromeSafeAreaInsets');
      getStorage().setState(state => ({
        settings: {
          ...state.settings, experiments: true,
          featureToggles: { ...state.settings.featureToggles, voice: true, 'voice.agent': true },
          voice: voiceSettingsParse({ providerId: 'local_conversation' }),
        },
        localSettings: { ...state.localSettings, voicePresenceContainer: 'orb' },
      }));
      const restingTop = async (windowInsets: Readonly<{ top: number; bottom: number; left: number; right: number }> | null) => {
        screen = await renderScreen(<SessionCockpitChromeRegistryProvider><AppShellSafeAreaProvider windowInsets={windowInsets}>
          <VoicePresenceAppShellMount /></AppShellSafeAreaProvider></SessionCockpitChromeRegistryProvider>);
        await act(async () => {
          screen!.findByTestId('voice-presence-float-host')!.props.onLayout({ nativeEvent: { layout: { width: 1024, height: 768 } } });
        });
        const [, , { transform }] = screen.findByTestId('voice-presence-float-body')!.props.style;
        await screen.unmount();
        screen = null;
        return transform.find((step: object) => 'translateY' in step).translateY;
      };
      // The float is portalled over the whole window, outside the shell's own padding.
      const plain = await restingTop(null);
      expect(await restingTop({ top: 24, bottom: 60, left: 0, right: 0 })).toBe(plain - 60);
    } finally {
      native.Platform.OS = platform;
    }
  });

  it.each(['island', 'orb'] as const)('removes the yielded web %s controls from keyboard navigation until Glance closes', async (container) => {
    const platform = native.Platform.OS;
    native.Platform.OS = 'web';
    try {
      getStorage().setState(state => ({
        settings: {
          ...state.settings, experiments: true,
          featureToggles: { ...state.settings.featureToggles, voice: true, 'voice.agent': true },
          voice: voiceSettingsParse({ providerId: 'local_conversation' }),
        },
        localSettings: { ...state.localSettings, voicePresenceContainer: container },
      }));
      screen = await renderScreen(<SessionCockpitChromeRegistryProvider><VoicePresenceAppShellMount /></SessionCockpitChromeRegistryProvider>);
      await act(async () => {
        screen!.findByTestId('voice-presence-float-host')!.props.onLayout({ nativeEvent: { layout: { width: 1024, height: 768 } } });
      });
      const body = screen.findByTestId('voice-presence-float-body')!;
      const frame = body.props.style[0];
      await act(async () => {
        body.props.onLayout({ nativeEvent: { layout: { width: frame.width, height: frame.height } } });
      });
      const capsule = () => screen!.findHostByTestId('voice-presence-capsule')!;
      expect(capsule().findAll(node => node.props.accessibilityRole === 'button').length).toBeGreaterThan(0);
      expect(capsule().props.inert).toBeUndefined();
      await act(async () => { setVoiceGlanceOpen(true); });
      expect(capsule().props.inert).toBe(true);
      await act(async () => { setVoiceGlanceOpen(false); });
      expect(capsule().props.inert).toBeUndefined();
    } finally {
      native.Platform.OS = platform;
    }
  });

  it.each(['island', 'orb'] as const)('keeps End on the %s when Voice becomes unavailable', async (container) => {
    getStorage().setState(state => ({
      settings: { ...state.settings, voice: voiceSettingsParse({ providerId: 'local_conversation' }) },
      localSettings: { ...state.localSettings, voicePresenceContainer: container },
    }));
    screen = await renderScreen(<SessionCockpitChromeRegistryProvider><VoicePresenceAppShellMount /></SessionCockpitChromeRegistryProvider>);
    expect(screen.findByTestId('voice-presence-app-shell-root')).not.toBeNull();
    await act(async () => {
      primeServerFeaturesSnapshot({ snapshot: {
        status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { voice: { enabled: false } }, capabilities: {} }),
      } });
    });
    expect(screen.findByTestId('voice-presence-app-shell-root')).not.toBeNull();
    await act(async () => { expect(setVoiceGlanceOpen(true)).toBe(true); });
    await act(async () => {
      setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
    });
    expect(screen.findByTestId('voice-presence-app-shell-root')).toBeNull();
  });

  it('takes the Island away shortly after a clean End, and not while its Glance is open', async () => {
    getStorage().setState(state => ({
      settings: {
        ...state.settings, experiments: true,
        featureToggles: { ...state.settings.featureToggles, voice: true, 'voice.agent': true },
        voice: voiceSettingsParse({ providerId: 'local_conversation' }),
      },
      localSettings: { ...state.localSettings, voicePresenceContainer: 'island' },
    }));
    screen = await renderScreen(<SessionCockpitChromeRegistryProvider><VoicePresenceAppShellMount /></SessionCockpitChromeRegistryProvider>);
    const root = () => screen!.findByTestId('voice-presence-app-shell-root');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await act(async () => { setVoiceGlanceOpen(true); });
      await act(async () => {
        recordVoiceSessionEndReason('local_conversation', 'voice-shell', { kind: 'stopped' });
        setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
      });
      await act(async () => { vi.advanceTimersByTime(10_000); });
      expect(root()).not.toBeNull();
      await act(async () => { setVoiceGlanceOpen(false); });
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(root()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens the Orb Glance at rest and does not carry a closed one into the next call', async () => {
    resetVoiceSessionStoreForTests();
    getStorage().setState(state => ({
      settings: {
        ...state.settings, experiments: true,
        featureToggles: { ...state.settings.featureToggles, voice: true, 'voice.agent': true },
        voice: voiceSettingsParse({ providerId: 'local_conversation' }),
      },
      localSettings: { ...state.localSettings, voicePresenceContainer: 'orb' },
    }));
    const platform = native.Platform.OS;
    native.Platform.OS = 'web';
    try {
      screen = await renderScreen(<SessionCockpitChromeRegistryProvider><VoicePresenceAppShellMount /></SessionCockpitChromeRegistryProvider>);
      await act(async () => {
        screen!.findByTestId('voice-presence-float-host')!.props.onLayout({ nativeEvent: { layout: { width: 1024, height: 768 } } });
      });
      await act(async () => { expect(setVoiceGlanceOpen(true)).toBe(true); });
      await vi.waitFor(() => expect(screen!.findByTestId('voice-glance-popover')).not.toBeNull());
      await act(async () => { expect(setVoiceGlanceOpen(false)).toBe(true); });
      expect(screen.findByTestId('voice-glance-popover')).toBeNull();
      await act(async () => {
        setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'voice-shell', status: 'connected', mode: 'listening', canStop: true });
      });
      expect(screen.findByTestId('voice-glance-popover')).toBeNull();
    } finally {
      native.Platform.OS = platform;
    }
  });

  it('mounts zero geometry, pet and keyboard readers while the Island is idle, then mounts current placement on connection', async () => {
    getStorage().setState(state => ({
      settings: { ...state.settings, experiments: true, featureToggles: { ...state.settings.featureToggles, voice: true, 'voice.agent': true }, voice: voiceSettingsParse({ providerId: 'local_conversation' }) },
      localSettings: { ...state.localSettings, voicePresenceContainer: 'island' },
    }));
    resetVoiceSessionStoreForTests();
    const idleSnapshot = { adapterId: 'local_conversation', sessionId: null, status: 'disconnected' as const, mode: 'idle' as const, canStop: false };
    setVoiceSessionSnapshot(idleSnapshot);
    // Pass-through spies measure live reader work without replacing any internal logic.
    const readers = [
      vi.spyOn(chromeRegistry, 'useSessionCockpitBottomChromeHeight'),
      vi.spyOn(chromeRegistry, 'useSessionCockpitComposerChromeHeight'),
      vi.spyOn(chromeRegistry, 'useSessionCockpitComposerChromeTop'),
      vi.spyOn(chromeRegistry, 'useSessionCockpitComposerChromeRightInset'),
      vi.spyOn(chromeRegistry, 'useSessionCockpitPetRect'),
      vi.spyOn(chromeRegistry, 'useSessionCockpitActionRailRect'),
      vi.spyOn(keyboard, 'useKeyboardHeight'),
      vi.spyOn(native, 'useWindowDimensions'),
    ];
    const petReader = vi.spyOn(pet, 'useSelectedPetPackage');
    const localSettings = vi.spyOn(storageHooks, 'useLocalSetting');
    screen = await renderScreen(<SessionCockpitChromeRegistryProvider><VoicePresenceAppShellMount /></SessionCockpitChromeRegistryProvider>);
    for (let index = 0; index < 20; index++) {
      await act(async () => { setVoiceSessionSnapshot({ ...idleSnapshot, mode: index % 2 === 0 ? 'thinking' : 'idle' }); });
    }
    expect(screen.findByTestId('voice-presence-app-shell-root')).toBeNull();
    for (const reader of readers) expect(reader).toHaveBeenCalledTimes(0);
    expect(localSettings.mock.calls.filter(([key]) => key === 'petsCompanionSizeScale')).toHaveLength(0);
    expect(petReader).toHaveBeenCalledTimes(0);
    await act(async () => { setVoiceSessionSnapshot({ ...idleSnapshot, sessionId: 'voice-shell', status: 'connected', mode: 'listening', canStop: true }); });
    expect(screen.findByTestId('voice-presence-app-shell-root')).not.toBeNull();
    for (const reader of readers) expect(reader.mock.calls.length).toBeGreaterThan(0);
    // VU-08: an iOS Island never consumes the desktop companion's pet band.
    expect(localSettings.mock.calls.filter(([key]) => key === 'petsCompanionSizeScale')).toHaveLength(0);
    expect(petReader).toHaveBeenCalledTimes(0);
    await act(async () => { resetVoiceSessionStoreForTests(); });
    for (const reader of readers) reader.mockClear();
    localSettings.mockClear();
    for (let index = 0; index < 20; index++) {
      await act(async () => { setVoiceSessionSnapshot({ ...idleSnapshot, mode: index % 2 === 0 ? 'thinking' : 'idle' }); });
    }
    for (const reader of readers) expect(reader).toHaveBeenCalledTimes(0);
    expect(localSettings.mock.calls.filter(([key]) => key === 'petsCompanionSizeScale')).toHaveLength(0);
  });

  it.each(['island', 'orb'] as const)(
    "lets the open glance take the %s's place, so the call's state and requests show once",
    async (container) => {
      getStorage().setState((state) => ({
        settings: {
          ...state.settings,
          experiments: true,
          featureToggles: {
            ...state.settings.featureToggles,
            voice: true,
            'voice.agent': true,
          },
          voice: voiceSettingsParse({
            providerId: 'local_conversation',
            providers: {
              local_conversation: {
                schemaVersion: 1,
                config: { conversationMode: 'agent' },
              },
            },
          }),
        },
        localSettings: {
          ...state.localSettings,
          voicePresenceContainer: container,
        },
      }));
      screen = await renderScreen(
        <SessionCockpitChromeRegistryProvider>
          <VoicePresenceAppShellMount />
        </SessionCockpitChromeRegistryProvider>,
      );
      // The float places its container once the host and the container report their measured size.
      await act(async () => {
        screen!.findByTestId('voice-presence-float-host')!.props.onLayout({ nativeEvent: { layout: { width: 1024, height: 768 } } });
      });
      const frame = screen.findByTestId('voice-presence-float-body')!.props.style;
      await act(async () => {
        screen!.findByTestId('voice-presence-float-body')!.props.onLayout({ nativeEvent: { layout: { width: frame.width, height: frame.height } } });
      });
      const capsule = () => screen!.findHostByTestId('voice-presence-capsule')!;
      const yielded = () => {
        const style = [capsule().props.style]
          .flat(Infinity)
          .filter(Boolean) as Array<{ opacity?: number }>;
        return (
          style.some((entry) => entry.opacity === 0) &&
          capsule().props['aria-hidden'] === true
        );
      };
      expect(yielded()).toBe(false);
      await act(async () => {
        setVoiceGlanceOpen(true);
        await import('./VoiceGlance');
      });
      // The container stays mounted (the glance anchors to it and returns focus there) but is not drawn twice.
      await waitForTestEvent(screen.subscribe,
        () => expect(screen!.findHostByTestId('voice-glance-popover')).not.toBeNull());
      expect(yielded()).toBe(true);
      if (container === 'island') {
        let hideSection: (() => void) | undefined;
        try {
          await act(async () => { hideSection = reportVoiceCompanionSectionOnScreen(); });
          expect(screen.findByTestId('voice-presence-app-shell-root')).toBeNull();
        } finally {
          await act(async () => { hideSection?.(); });
        }
        expect(screen.findByTestId('voice-glance-popover')).not.toBeNull();
        // The newly presented geometry child measures its host before drawing the capsule.
        await act(async () => {
          screen!.findByTestId('voice-presence-float-host')!.props.onLayout({ nativeEvent: { layout: { width: 1024, height: 768 } } });
        });
        const restoredFrame = screen.findByTestId('voice-presence-float-body')!.props.style[0];
        await act(async () => {
          screen!.findByTestId('voice-presence-float-body')!.props.onLayout({ nativeEvent: { layout: { width: restoredFrame.width, height: restoredFrame.height } } });
        });
        expect(yielded()).toBe(true);
      }
      await act(async () => {
        setVoiceGlanceOpen(false);
      });
      expect(yielded()).toBe(false);
    },
  );

  it.each(['island', 'orb'] as const)('pauses layout presentation eligibility on the occluded %s capsule while VoiceGlancePopover is open', async (container) => {
    getStorage().setState(state => ({
      settings: {
        ...state.settings,
        experiments: true,
        voice: voiceSettingsParse({
          ...state.settings.voice,
          providerId: 'local_conversation',
          ui: {
            ...state.settings.voice.ui,
            surfaceLocation: 'auto',
          },
        }),
      },
      localSettings: {
        ...state.localSettings,
        voicePresenceContainer: container,
      },
    }));
    screen = await renderScreen(
      <SessionCockpitChromeRegistryProvider>
        <VoicePresenceAppShellMount />
      </SessionCockpitChromeRegistryProvider>,
    );
    await act(async () => {
      screen!.findByTestId('voice-presence-float-host')!.props.onLayout({ nativeEvent: { layout: { width: 1024, height: 768 } } });
    });
    const frame = screen.findByTestId('voice-presence-float-body')!.props.style;
    await act(async () => {
      screen!.findByTestId('voice-presence-float-body')!.props.onLayout({ nativeEvent: { layout: { width: frame.width, height: frame.height } } });
    });
    const capsule = screen.findHostByTestId('voice-presence-capsule')!;
    const eligibilityNodes = () => capsule.findAll((node) => node.type === PluginSurfaceFocusEligibilityProvider);
    expect(eligibilityNodes().length).toBeGreaterThan(0);
    expect(eligibilityNodes()[0]!.props.presentationActive).toBe(true);

    await act(async () => {
      setVoiceGlanceOpen(true);
      await import('./VoiceGlance');
    });
    await waitForTestEvent(screen.subscribe,
      () => expect(screen!.findHostByTestId('voice-glance-popover')).not.toBeNull());
    expect(eligibilityNodes()[0]!.props.presentationActive).toBe(false);

    await act(async () => {
      setVoiceGlanceOpen(false);
    });
    expect(eligibilityNodes()[0]!.props.presentationActive).toBe(true);
  });
});
