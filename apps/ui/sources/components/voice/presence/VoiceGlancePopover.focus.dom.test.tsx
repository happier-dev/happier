/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }));
installPopoverCommonModuleMocks({
    reactNative: async () => ({
        ...(await vi.importActual<typeof import('react-native-web')>('react-native-web')),
        useWindowDimensions: () => viewport,
        Dimensions: { get: () => viewport, addEventListener: () => ({ remove() {} }) },
    }),
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: () => '/' }).module);

const { getStorage } = await import('@/sync/domains/state/storage');
const { voiceSettingsParse } = await import('@/sync/domains/settings/voiceSettings');
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { registerVoiceAdapters } = await import('@/voice/session/voiceAdapterRegistry');
const { createLocalConversationVoiceAdapter } = await import('@/voice/adapters/localConversation/localConversationAdapter');
const { resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('@/voice/session/voiceSessionStore');
const { SessionCockpitChromeRegistryProvider } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { setVoiceGlanceOpen } = await import('./voiceCompanionSectionReveal');
const { VoicePresenceAppShellMount } = await import('./VoicePresenceAppShellMount');

it('returns keyboard focus to the Glance opener after its container yields focus', async () => {
    const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    const initialStorage = getStorage().getState();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const id = (name: string) => document.querySelector<HTMLElement>(`[data-testid="${name}"]`);
    // jsdom provides keyboard focus but no measured boxes or layout observations.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return this === id('voice-presence-float-host')
            ? new DOMRect(0, 0, viewport.width, viewport.height)
            : new DOMRect(100, 200, 320, 52);
    });
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.getBoundingClientRect().width;
    });
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.getBoundingClientRect().height;
    });
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
            queueMicrotask(() => this.callback([{ target } as ResizeObserverEntry], this));
        }
        unobserve() {}
        disconnect() {}
    });
    try {
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({
            features: { voice: { enabled: true } }, capabilities: {},
        }) } });
        registerVoiceAdapters([createLocalConversationVoiceAdapter()]);
        setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'voice-focus', status: 'connected', mode: 'listening', canStop: true });
        getStorage().setState(state => ({
            settings: {
                ...state.settings, experiments: true,
                featureToggles: { ...state.settings.featureToggles, voice: true, 'voice.agent': true },
                voice: voiceSettingsParse({ providerId: 'local_conversation' }),
            },
            localSettings: { ...state.localSettings, voicePresenceContainer: 'island' },
        }));
        await act(async () => root.render(<SessionCockpitChromeRegistryProvider><VoicePresenceAppShellMount /></SessionCockpitChromeRegistryProvider>));
        await vi.waitFor(() => expect(id('voice-island-body')).not.toBeNull());
        const opener = id('voice-island-body')!;
        await act(async () => {
            opener.focus();
            expect(document.activeElement).toBe(opener);
            expect(setVoiceGlanceOpen(true)).toBe(true);
            // Browsers can drop focus when the floating capsule becomes inert.
            opener.blur();
        });
        expect(id('voice-presence-capsule')?.hasAttribute('inert')).toBe(true);
        await vi.waitFor(() => expect(id('voice-glance-popover-settings')).not.toBeNull());
        await act(async () => {
            const settings = id('voice-glance-popover-settings')!;
            settings.focus();
            expect(document.activeElement).toBe(settings);
            expect(setVoiceGlanceOpen(false)).toBe(true);
        });
        expect(id('voice-presence-capsule')?.hasAttribute('inert')).toBe(false);
        await vi.waitFor(() => expect(document.activeElement).toBe(opener));
    } finally {
        await act(async () => root.unmount());
        host.remove();
        height.mockRestore();
        width.mockRestore();
        rect.mockRestore();
        vi.unstubAllGlobals();
        getStorage().setState(initialStorage, true);
        resetVoiceSessionStoreForTests();
        registerVoiceAdapters([]);
        resetServerFeaturesClientForTests();
        actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousAct;
    }
});
