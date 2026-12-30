import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { acceptHostedVoiceProcessing } from '@happier-dev/protocol/voice/settings/providerSelection';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createOpenAiVoiceRuntimeEnvironment } from '@/dev/testkit/harness/openAiVoiceRuntime';
import { installVoiceWebRtcBrowserBoundary } from '@/dev/testkit/harness/voiceWebRtcHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { storage } from '@/sync/domains/state/storage';
import * as realtimeMicSession from '@/voice/runtime/mic/createRealtimeMicSession';
import { getVoiceAdapterRegistry } from '@/voice/session/voiceAdapterRegistry';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-audio', async () => (await import('@/dev/testkit/mocks/expoAudio')).expoAudioModuleMock());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/', params: {}, segments: [] }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' } });
});

it('starts cold OpenAI Realtime with an own key and no Voice computer', async () => {
    const environment = await createOpenAiVoiceRuntimeEnvironment({
        serverFeatures: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }),
    });
    try {
        const { AppShellPluginUiProjectionProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { VoiceSessionRuntimeHost } = await import('@/voice/session/VoiceSessionRuntimeHost');
        const { voiceSessionManager } = await import('@/voice/session/voiceSession');
        const voice = voiceSettingsParse(environment.persistedAccountSettings.voiceSettingsV1);
        await environment.configureVoice(acceptHostedVoiceProcessing({
            ...voice, executionMachine: { mode: 'fixed', machineId: 'offline-voice' },
        }));
        vi.stubGlobal('window', Object.freeze({ location: new URL('https://app.example/') }));
        vi.stubGlobal('document', Object.freeze({}));
        const browser = installVoiceWebRtcBrowserBoundary();
        try {
            vi.spyOn(realtimeMicSession, 'createRealtimeMicSession').mockImplementation(browser.createMicSession);
            storage.setState(current => ({
                settings: { ...current.settings, experiments: true,
                    featureToggles: { ...current.settings.featureToggles, voice: true } },
            }));
            const screen = await renderScreen(
                <InjectedAuthProvider credentials={environment.accountConnection.credentials}>
                    <MainAppTabStateProvider>
                        <AppPaneProvider>
                            <AppShellPluginUiProjectionProvider>
                                <VoiceSessionRuntimeHost />
                            </AppShellPluginUiProjectionProvider>
                        </AppPaneProvider>
                    </MainAppTabStateProvider>
                </InjectedAuthProvider>,
            );
            try {
                expect(getVoiceAdapterRegistry().get(environment.entry.providerId)).toBeNull();
                let starting!: Promise<void>;
                await act(async () => { starting = voiceSessionManager.toggle(null); });
                const first = await Promise.race([
                    browser.peerCreated().then(peer => peer.dataChannelCreated).then(() => 'transport'),
                    starting.then(() => voiceSessionManager.getSnapshot().errorMessage),
                ]);
                expect(first).toBe('transport');
                await act(async () => { browser.peer.channel.open(); await starting; });
                expect(voiceSessionManager.getSnapshot()).toMatchObject({ status: 'connected' });
            } finally {
                await act(async () => { await voiceSessionManager.stop(''); });
                await screen.unmount();
            }
        } finally {
            browser.restore();
        }
    } finally {
        await environment.dispose();
    }
});
