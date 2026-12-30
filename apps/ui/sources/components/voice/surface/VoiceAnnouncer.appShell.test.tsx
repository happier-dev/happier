import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { createSessionFixture, createSessionMessagesFixture, renderScreen } from '@/dev/testkit';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { VoiceEnergyProvider } from '@/components/voice/light/useVoiceEnergy';
import { VoiceComposerPlanetMount } from '@/components/voice/composer/VoiceComposerPlanetMount';
import { VoiceTopBarPresence } from '@/components/voice/presence/VoiceTopBarPresence';
import { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL, type VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { getStorage } from '@/sync/domains/state/storage';
import { beginVoiceSessionRuntimePreparation, getVoiceSessionSnapshot, setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import { useVoiceSessionSnapshot } from '@/voice/session/voiceSession';
import { VoiceSurfaceView } from '@/components/voice/surface/VoiceSurfaceView';
import type { VoiceSurfaceViewModel } from '@/components/voice/surface/useVoiceSurfaceModel';
import { t, tLoose } from '@/text';
import {
    beginVoiceDiagnosticsRevocationObligation,
    resetVoiceDiagnosticsRuntimeStatusForTests,
} from '@/voice/diagnostics/runtimeStatus';

import { VoiceAnnouncer, VOICE_ANNOUNCER_TEST_ID } from './VoiceAnnouncer';

/**
 * §5.4a / §10.4a case 3 — **exactly one** Voice live region, app-wide.
 *
 * Two `aria-live` nodes are two queues and two Android views are two events; they
 * do not coalesce. The title presence, Companion section and composer coexist,
 * so presentation-local regions would announce the same transition repeatedly.
 */

function noop(): void {}

function buildSurfaceModel(control: VoiceAttemptControlProjection, hostedLeaseWarningMinutes?: number): VoiceSurfaceViewModel {
    return {
        attemptControl: control,
        activityFeedEnabled: true,
        canBargeIn: false,
        canCancelTurn: false,
        canOpenConversation: false,
        controlsDisabled: false,
        controlsLoading: false,
        delegatedWork: null,
        expanded: true,
        hostedLeaseWarningMinutes,
        isMicCaptureActive: true,
        micStateLabel: 'Microphone active',
        mode: 'listening',
        muteLabel: 'Mute microphone',
        providerLabel: null,
        startStopLabel: 'End Voice',
        status: 'connected',
        subtitle: 'Target session: Dashboard auth',
        targetLabel: 'Dashboard auth',
        toggleActivityLabel: 'Toggle voice activity',
        transcriptEntries: [],
        variant: 'sidebar',
        visibleTranscriptEntries: [],
        onBargeIn: noop,
        onCancelTurn: noop,
        onOpenConversation: noop,
        onOpenDelegatedSession: noop,
        onToggleExpanded: noop,
    };
}

function MountedPresentations() {
    const control = useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_GLOBAL);
    const { hostedLeaseWarningMinutes } = useVoiceSessionSnapshot();
    return <>
        <VoiceSurfaceView model={buildSurfaceModel(control, hostedLeaseWarningMinutes)} />
        <VoiceTopBarPresence voice={control} />
        <VoiceComposerPlanetMount target={{ kind: 'session', sessionAddress: { serverId: 'server-1', sessionId: 'composer-session-1' } }} />
    </>;
}

const initialStorageState = getStorage().getState();
beforeEach(() => {
    getStorage().setState(initialStorageState, true);
    getStorage().setState((state) => ({ localSettings: { ...state.localSettings, petsEnabledOverride: 'disabled' } }));
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'voice-session-1', status: 'connected', mode: 'listening', canStop: true, micMuted: false });
});
afterEach(() => {
    getStorage().setState(initialStorageState, true);
    setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
});

describe('one Voice announcer for the whole app shell', () => {
    it('keeps retained global conversation messages unprojected while disconnected and follows them after connect', async () => {
        const owner = await import('@/voice/transcript/voiceTranscriptSelectors');
        const project = vi.spyOn(owner, 'selectVoiceTranscriptEntriesForConversationSession');
        const bindings = voiceSessionBindingStore.getState();
        const providerId = 'happier.voice.elevenlabs/realtime-elevenlabs';
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({
            features: { voice: { enabled: true } }, capabilities: {},
        }) } });
        getStorage().setState(state => ({ settings: { ...state.settings, experiments: true,
            featureToggles: { ...state.settings.featureToggles, voice: true },
            voice: voiceSettingsParse({ providerId, ui: { activityFeedEnabled: true } }),
        }, sessions: { ...state.sessions, 'retained-announcer': createSessionFixture({ id: 'retained-announcer', serverId: 'server-active' }) },
        sessionMessages: { ...state.sessionMessages, 'retained-announcer': createSessionMessagesFixture({
            messageIdsOldestFirst: ['hello'], messagesById: { hello: {
                kind: 'user-text', id: 'hello', localId: null, createdAt: 1, text: 'Retained transcript',
            } },
        }) } }));
        voiceSessionBindingStore.getState().bind({ adapterId: providerId, controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
            conversationSessionId: 'retained-announcer', conversationSessionAddress: { serverId: 'server-active', sessionId: 'retained-announcer' },
            transcriptMode: 'synthetic', targetSessionAddress: null, updatedAt: 1 });
        setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
        const screen = await renderScreen(<VoiceAnnouncer />);
        try {
            expect(project).toHaveBeenCalledTimes(0);
            for (let index = 0; index < 10; index += 1) {
                await act(async () => { getStorage().setState(state => {
                    const slice = state.sessionMessages['retained-announcer']!;
                    const message = { kind: 'user-text' as const, id: `idle-${index}`, localId: null,
                        createdAt: index + 2, text: `Idle turn ${index}` };
                    return { sessionMessages: { ...state.sessionMessages, 'retained-announcer': createSessionMessagesFixture({
                        messageIdsOldestFirst: [...slice.messageIdsOldestFirst, message.id],
                        messagesById: { ...slice.messagesById, [message.id]: message },
                    }) } };
                }); });
            }
            expect(project).toHaveBeenCalledTimes(0);
            await act(async () => { setVoiceSessionSnapshot({ adapterId: providerId, sessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                status: 'connected', mode: 'listening', canStop: true }); });
            expect(project.mock.calls.length).toBeGreaterThan(0);
            expect(screen.root.findAll(node => Array.isArray(node.props.transcriptEntries))
                .some(node => node.props.transcriptEntries.at(-1)?.text === 'Idle turn 9')).toBe(true);
        } finally {
            await screen.unmount(); project.mockRestore(); voiceSessionBindingStore.setState(bindings, true);
            resetServerFeaturesClientForTests();
        }
    });
    it('mounts no attempt control while disabled and disconnected and still announces an admitted attempt', async () => {
        const attempts = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const calls = vi.spyOn(attempts, 'useVoiceAttemptControl');
        setVoiceSessionSnapshot({ adapterId: null, sessionId: null, status: 'disconnected', mode: 'idle', canStop: false });
        getStorage().setState(state => ({ settings: { ...state.settings,
            featureToggles: { ...state.settings.featureToggles, voice: false } } }));
        const screen = await renderScreen(<VoiceAnnouncer />);
        try {
            for (let index = 0; index < 10; index += 1) {
                await act(async () => { getStorage().setState(state => ({ settings: { ...state.settings,
                    alwaysShowContextSize: !state.settings.alwaysShowContextSize } })); });
            }
            expect(calls).toHaveBeenCalledTimes(0);
            await act(async () => { setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'admitted',
                status: 'connected', mode: 'listening', canStop: true }); });
            expect(calls.mock.calls.length).toBeGreaterThan(0);
            expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)).toBeTruthy();
        } finally { await screen.unmount(); calls.mockRestore(); }
    });
    it('publishes exactly one live region with the Voice section, the top-bar presence and the composer all mounted', async () => {
        const screen = await renderScreen(
            <VoiceEnergyProvider
                state={{ luminosity: 0.5, energized: true, direction: 'inward' }}
                previewTimeMs={1_100}
            >
                <VoiceAnnouncer />
                <MountedPresentations />
            </VoiceEnergyProvider>,
        );

        // All three presentations really are on screen — otherwise "one region"
        // would be trivially true because nothing rendered.
        expect(screen.findByTestId('voice-glance')).toBeTruthy();
        expect(screen.findByTestId('voice-top-bar')).toBeTruthy();
        expect(screen.findByTestId('session-composer-voice')).toBeTruthy();

        const liveRegions = () => screen.tree.root.findAllByProps({ accessibilityLiveRegion: 'polite' });
        expect(liveRegions()).toHaveLength(1);
        expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)).toBeTruthy();
        await act(async () => setVoiceSessionSnapshot({ ...getVoiceSessionSnapshot(), hostedLeaseWarningMinutes: 2 }));
        expect(screen.findByTestId('voice-glance-quota-low')).toBeTruthy();
        expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)?.props.children?.props.children)
            .toBe(t('settingsVoice.pages.minutes.lowLeaseWarning', { minutes: 2 }));
        expect(liveRegions()).toHaveLength(1);

        await screen.unmount();
    });

    it('hands the claim owner a scope built from the account and the live attempt', async () => {
        /*
         * The scoped claim is only worth anything if the app actually supplies a
         * scope: a `VoiceAnnouncerSurface` left with a constant key is the same
         * module-global dedupe that swallowed the second account's announcements.
         * `useActiveServerAccountScope` is null in this harness (no signed-in
         * profile), so the account half falls back to `unscoped` while the attempt
         * half must still carry the mocked session.
         */
        const screen = await renderScreen(
            <VoiceEnergyProvider
                state={{ luminosity: 0.5, energized: true, direction: 'inward' }}
                previewTimeMs={1_100}
            >
                <VoiceAnnouncer />
            </VoiceEnergyProvider>,
        );

        const scopes = new Set(
            screen.tree.root
                .findAll((node) => typeof node.props?.announcementScopeKey === 'string')
                .map((node) => String(node.props.announcementScopeKey)),
        );
        expect([...scopes]).toEqual(['unscoped|voice-session-1']);

        await screen.unmount();
    });

    it('keeps a failed diagnostics shutdown out of every front Voice surface and the app announcer', async () => {
        resetVoiceDiagnosticsRuntimeStatusForTests();
        beginVoiceDiagnosticsRevocationObligation(
            { kind: 'machine_policy', machineId: 'voice-announcer-diagnostics' },
            'failed',
        );
        const screen = await renderScreen(
            <VoiceEnergyProvider
                state={{ luminosity: 0.5, energized: true, direction: 'inward' }}
                previewTimeMs={1_100}
            >
                <VoiceAnnouncer />
                <MountedPresentations />
            </VoiceEnergyProvider>,
        );

        try {
            expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)?.props.children?.props.children).toBe('');
            expect(screen.root.findAllByProps({
                accessibilityLabel: tLoose('settingsVoice.diagnostics.retryShutdown'),
            })).toHaveLength(0);
            expect(screen.getTextContent()).not.toContain(
                tLoose('settingsVoice.diagnostics.shutdownFailedIndicator'),
            );
        } finally {
            await screen.unmount();
            resetVoiceDiagnosticsRuntimeStatusForTests();
        }
    });

    it('announces the watched Run failing without Run details mounted', async (context) => {
        const scope = { serverId: 'home', accountId: 'watcher' };
        getStorage().setState({ profileScope: scope });
        const snapshot = { adapterId: 'local_conversation', sessionId: 'voice-watch', status: 'connecting', mode: 'idle', canStop: true } as const;
        const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
        const feature = await preparation.visualFeature;
        // The optional visual package is absent from builds without it; the run is then reported skipped.
        if (!feature?.available) { preparation.dispose(); context.skip(); return; }
        preparation.adopt({ ...snapshot, status: 'connected' });
        const screen = await renderScreen(<VoiceAnnouncer />);
        try {
            let finish!: (result: { status: 'finished'; runStatus: 'failed' }) => void;
            await act(async () => feature.runWatch.start('run-1', () => new Promise(resolve => { finish = resolve; })));
            await act(async () => finish({ status: 'finished', runStatus: 'failed' }));
            expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)?.props.children?.props.children)
                .toBe(tLoose('voicePresence.runWatch.failed'));
        } finally { await screen.unmount(); preparation.dispose(); }
    });

    it('keeps announcing the call if optional visual registration rejects', async (context) => {
        const visual = await import('../../../../../../packages/voice-visual/src/index.ts' as string).catch(() => null);
        if (!visual) { context.skip(); return; }
        const failure = new Error('Visual feature failed to register');
        const create = vi.spyOn(visual, 'createVoiceVisualFeature').mockImplementationOnce(() => { throw failure; });
        const scope = { serverId: 'home', accountId: 'watcher' };
        getStorage().setState({ profileScope: scope });
        const snapshot = { adapterId: 'local_conversation', sessionId: 'voice-watch-rejected',
            status: 'connecting', mode: 'idle', canStop: true } as const;
        const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
        const registration = preparation.visualFeature?.catch(error => error);
        preparation.adopt({ ...snapshot, status: 'connected', mode: 'listening' });
        const screen = await renderScreen(<VoiceAnnouncer />);
        try {
            expect(await registration).toBe(failure);
            await act(async () => { setVoiceSessionSnapshot({ ...getVoiceSessionSnapshot(), mode: 'speaking' }); });
            expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)?.props.children?.props.children)
                .toBe(tLoose('voiceAssistant.speaking'));
            expect(getVoiceSessionSnapshot().status).toBe('connected');
        } finally {
            await screen.unmount();
            preparation.dispose();
            create.mockRestore();
        }
    });

    it('announces attention on appearance without replacing or repeating the call phase', async () => {
        const session = createSessionFixture({ id: 'voice-session-1', active: true,
            activeAt: Date.now(), updatedAt: Date.now(), pendingPermissionRequestCount: 0,
            pendingUserActionRequestCount: 0, pendingRequestObservedAt: Date.now() });
        getStorage().setState(state => ({ sessions: { ...state.sessions, [session.id]: session } }));
        const screen = await renderScreen(<VoiceAnnouncer />);
        const announcement = () => screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)?.props.children?.props.children;
        const attention = (count: number) => getStorage().setState(state => ({ sessions: { ...state.sessions,
            [session.id]: { ...session, pendingPermissionRequestCount: count } } }));
        try {
            await act(async () => { attention(1); });
            expect(announcement()).toBe(tLoose('workStatus.buckets.needs_you'));
            await act(async () => { setVoiceSessionSnapshot({ ...getVoiceSessionSnapshot(), mode: 'speaking' }); });
            expect(announcement()).toBe(tLoose('voiceAssistant.speaking'));
            await act(async () => { attention(0); });
            expect(announcement()).toBe(tLoose('voiceAssistant.speaking'));
            await act(async () => { attention(1); });
            expect(announcement()).toBe(tLoose('workStatus.buckets.needs_you'));
            await act(async () => { setVoiceSessionSnapshot({ ...getVoiceSessionSnapshot(), mode: 'listening' }); });
            expect(announcement()).toBe(tLoose('voiceAssistant.listening'));
            expect(screen.tree.root.findAllByProps({ accessibilityLiveRegion: 'polite' })).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('projects microphone, mute, and recovery facts into the one app announcer', async () => {
        const screen = await renderScreen(
            <VoiceEnergyProvider
                state={{ luminosity: 0.5, energized: true, direction: 'inward' }}
                previewTimeMs={1_100}
            >
                <VoiceAnnouncer />
            </VoiceEnergyProvider>,
        );

        try {
            await act(async () => { setVoiceSessionSnapshot({ ...getVoiceSessionSnapshot(), micMuted: true }); });
            expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)?.props.children?.props.children)
                .toBe(tLoose('voiceSurface.a11y.microphoneMuted'));

            await act(async () => { setVoiceSessionSnapshot({ ...getVoiceSessionSnapshot(), status: 'error', mode: 'idle', canStop: false, errorRecoveryAction: 'retry', errorPresentation: 'error' }); });
            expect(screen.findByTestId(VOICE_ANNOUNCER_TEST_ID)?.props.children?.props.children)
                .toContain(tLoose('common.retry'));
            expect(screen.tree.root.findAllByProps({ accessibilityLiveRegion: 'polite' })).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    });
});

const SOURCES_ROOT = join(process.cwd(), 'sources');

function readSource(relativePath: string): string {
    return readFileSync(join(SOURCES_ROOT, relativePath), 'utf8');
}

/**
 * The announcer is only the app's announcer if the app mounts it, and *where* it
 * mounts is the whole decision: `AuthenticatedAppRuntimeMountsGate` returns null
 * for secondary realms and the terminal-connect route, so mounting inside it would
 * silence those surfaces. No runtime assertion in this package can see that, so the
 * mount site is pinned as source structure — the way `voiceEnergyAppMount.test.ts`
 * pins the energy provider.
 */
describe('Voice announcer app mount', () => {
    it('mounts once in the app layout', () => {
        const layout = readSource('app/(app)/_layout.tsx');
        expect(layout).toContain('VoiceAnnouncer');
        expect(layout).toMatch(/import\(['"][^'"]*\/VoiceAnnouncer['"]\)\.then\(\(module\) => module\.VoiceAnnouncer\)/);
        expect(layout.match(/<(?:Deferred)?VoiceAnnouncer\s*\/>/g)).toHaveLength(1);
    });

    it('mounts outside the authenticated runtime gate', () => {
        const runtimeMounts = readSource('components/appShell/runtime/AuthenticatedAppRuntimeMounts.tsx');
        expect(runtimeMounts).not.toContain('VoiceAnnouncer');
    });

    it('leaves no second announcer inside a presentation', () => {
        for (const presentation of [
            'components/voice/presence/VoiceGlance.tsx',
            'components/voice/presence/VoiceIsland.tsx',
            'components/voice/presence/VoiceTopBarPresence.tsx',
            'components/voice/presence/VoiceOrb.tsx',
            'components/voice/composer/VoiceComposerPlanet.tsx',
        ]) {
            expect(readSource(presentation)).not.toContain('accessibilityLiveRegion');
        }
    });
});
