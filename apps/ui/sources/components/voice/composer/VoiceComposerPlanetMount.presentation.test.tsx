import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { readReanimatedFrameCallbacks, resetReanimatedFrameCallbacks } from '@/dev/testkit/mocks/reanimated';
import { VoiceEnergyProvider } from '@/components/voice/light/useVoiceEnergy';
import { readLocalConversationVoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { getStorage } from '@/sync/domains/state/storage';
import { resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { voiceRuntimeLevelStore } from '@/voice/runtime/levels/voiceRuntimeLevelStore';
import { VoiceComposerPlanet } from './VoiceComposerPlanet';
import { VoiceComposerPlanetMount } from './VoiceComposerPlanetMount';

const initialStorageState = getStorage().getState();
const target = { kind: 'session', sessionAddress: { serverId: 'server-1', sessionId: 'session-1' } } as const;
let composerCommits = 0;

function scene(isPresented: boolean) {
    return <VoiceEnergyProvider state={{ luminosity: 0.62, energized: true, direction: 'inward' }}
        activation={{ providerReady: true, attemptActive: true, micCaptureActive: true }}>
        <React.Profiler id="retained-composer" onRender={() => { composerCommits += 1; }}>
            <VoiceComposerPlanetMount target={target} isPresented={isPresented} />
        </React.Profiler>
    </VoiceEnergyProvider>;
}

describe('VoiceComposerPlanetMount retained presentation', () => {
    beforeEach(() => {
        getStorage().setState(initialStorageState, true);
        resetVoiceSessionStoreForTests();
        resetReanimatedFrameCallbacks();
        composerCommits = 0;
        setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'session-1',
            status: 'connected', mode: 'listening', canStop: true, micMuted: false });
    });
    afterEach(() => {
        standardCleanup();
        getStorage().setState(initialStorageState, true);
        resetVoiceSessionStoreForTests();
    });

    it.each([
        { transcriptDelivery: 'composer', showsHint: true },
        { transcriptDelivery: 'send', showsHint: false },
    ] as const)('shows the unsupported Hold hint only for Local delivery to $transcriptDelivery', async ({ transcriptDelivery, showsHint }) => {
        getStorage().setState(state => {
            const voice = state.settings.voice;
            return {
                localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true },
                settings: { ...state.settings, voice: {
                    ...voice, providerId: 'local_conversation', providers: { ...voice.providers,
                        local_conversation: { schemaVersion: 1, config: {
                            ...readLocalConversationVoiceSettings(voice), conversationMode: 'direct_session', transcriptDelivery,
                        } },
                    },
                } },
            };
        });
        setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'session-1',
            status: 'connected', mode: 'transcribing', canStop: true, micMuted: false, canHoldToTalk: false });
        const screen = await renderScreen(scene(true));
        try {
            const planet = screen.findByType(VoiceComposerPlanet);
            expect(planet.props.tooltip.includes('\n')).toBe(showsHint);
            expect(planet.props.beginHoldToTalk).toBeUndefined();
            expect(planet.props.onPress).toBeTypeOf('function');
        } finally { await screen.unmount(); }
    });

    it('releases real energy demand while hidden and restores the current attempt when presented', async () => {
        const writer = voiceRuntimeLevelStore.open({ channel: 'input', sourceId: 'retained-composer-test' });
        const screen = await renderScreen(scene(true));
        try {
            act(() => { writer.write(1); });
            const frames = readReanimatedFrameCallbacks();
            expect(frames).toHaveLength(1);
            const frame = frames[0]!;
            expect(frame.handle.isActive).toBe(true);
            expect(screen.findByType(VoiceComposerPlanet).props.muted).toBe(false);

            await screen.update(scene(false));
            expect(screen.findByTestId('session-composer-voice')).toBeNull();
            expect(frame.handle.isActive).toBe(false);
            const commitsAfterHide = composerCommits;
            await act(async () => {
                setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'session-1',
                    status: 'connected', mode: 'listening', canStop: true, micMuted: true });
            });
            expect(screen.findByTestId('session-composer-voice')).toBeNull();
            expect(frame.handle.isActive).toBe(false);
            expect(composerCommits).toBe(commitsAfterHide);

            await screen.update(scene(true));
            expect(screen.findByTestId('session-composer-voice')).not.toBeNull();
            expect(screen.findByType(VoiceComposerPlanet).props.muted).toBe(true);
            expect(frame.handle.isActive).toBe(true);
        } finally {
            await screen.unmount();
            writer.close();
        }
    });

    it('skips composer planet commits on unrelated voice.visual edits when hold-to-talk is off', async () => {
        setVoiceSessionSnapshot({ adapterId: null, sessionId: null,
            status: 'disconnected', mode: 'idle', canStop: false, micMuted: false });
        const screen = await renderScreen(scene(true));
        try {
            const commitsBefore = composerCommits;
            for (let i = 0; i < 3; i += 1) {
                await act(async () => {
                    getStorage().setState((state) => ({
                        settings: {
                            ...state.settings,
                            voice: {
                                ...state.settings.voice,
                                visual: {
                                    ...state.settings.voice.visual,
                                    // Unrelated visual setting mutation must not re-render VoiceComposerPlanetRuntime.
                                    defaultAccess: state.settings.voice.visual?.defaultAccess === 'use' ? 'see' : 'use',
                                },
                            },
                        },
                    }));
                });
            }
            expect(composerCommits).toBe(commitsBefore);
        } finally {
            await screen.unmount();
        }
    });
});
