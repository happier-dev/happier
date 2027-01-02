import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, type RenderScreenResult } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import type { ComputerActionResultV1 } from '@happier-dev/protocol/computer/v1';
import { t } from '@/text';
import { resolveVoiceAttemptControl } from '@/components/voice/attempt/resolveVoiceAttemptControl';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import type { VoiceSurfaceViewModel } from '@/components/voice/surface/useVoiceSurfaceModel';

import { VoiceGlance } from './VoiceGlance';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { useVoiceSurfaceConversationState } from '@/components/voice/surface/useVoiceSurfaceConversationState';
import { voiceSessionBindingStore } from '@/voice/binding/voiceConversationBindingStore';
import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';
import { setFocusedSessionId } from '@/sync/domains/session/sessionSurfaceVisibility';
import { getRegisteredVoiceVisualFeature, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';

const R115_CONVERSATION = 'r115-conversation';
// RUN115 restart136: committed pairs captured in final115-brief/transcript-ids.json.
const R115_TURNS = [
    'WHAT ARE THE DAYS OF THE WEEK',
    'The days of the week are Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, and Sunday.',
    'WHAT IS TOO PLUS TOO',
    'Two plus two is four.',
    'NAME ONE PRIMARY COLOR ONE',
    'Red.',
];
const R115_MESSAGES: NormalizedMessage[] = R115_TURNS.map((text, index) => ({
    id: `r115-${index}`, localId: `r115-local-${index}`, isSidechain: false,
    createdAt: 1794348168520 + index * 10_000, seq: index + 1,
    ...(index % 2 === 0
        ? { role: 'user' as const, content: { type: 'text' as const, text } }
        : { role: 'agent' as const, content: [{ type: 'text' as const, text, uuid: `r115-${index}`, parentUUID: null }] }),
}));

function StoredVoiceGlance(props: Readonly<{ presentation: 'companion' | 'popover' | 'sheet' }>) {
    const conversation = useVoiceSurfaceConversationState({
        providerId: 'local_conversation', activeControlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
        surfaceSessionId: null, transcriptEnabled: true, voiceSettings: {},
    });
    return <VoiceGlance presentation={props.presentation} model={surface(attempt(), {
        transcriptEntries: conversation.transcriptEntries,
        visibleTranscriptEntries: conversation.visibleTranscriptEntries,
    })} />;
}

/**
 * The Voice section (Companion, popovers, sheet) renders the canonical surface model: Mute, the
 * barge-in Interrupt and End reach their own handlers, recovery replaces Mute only when offered,
 * and delegated work stays on its own channel instead of becoming the section's caption.
 */

function attempt(overrides: Partial<{ reconnecting: boolean }> = {}): VoiceAttemptControlProjection {
    const surfaceState = overrides.reconnecting ? 'reconnecting' as const : 'speaking' as const;
    const control = resolveVoiceAttemptControl({
        surfaceState,
        tone: overrides.reconnecting ? 'pending' : 'active',
        status: 'connected',
        sessionId: 'voice-1',
        canStop: true,
        muted: false,
        capturing: true,
        startAdmitted: true,
        hasRecovery: overrides.reconnecting === true,
    });
    return {
        ...control,
        statusWord: 'Speaking',
        statusLabel: 'Speaking',
        elapsedStartedAt: null,
        canHoldToTalk: false,
        beginHoldToTalk: () => null,
        openConversationSessionAddress: null,
        canOpenConversation: false,
        primaryActionLabel: 'End Voice',
        primaryActionHint: null,
        recoveryLabel: control.recoveryAvailable ? 'Retry' : null,
        recoveryIcon: control.recoveryAvailable ? 'arrow-clockwise' as const : null,
        micStateLabel: 'Microphone active',
        captionLabel: '',
        onPrimaryAction: vi.fn(),
        onToggle: vi.fn(),
        onToggleMute: vi.fn(),
        onRecover: vi.fn(),
        openConversationSessionId: null,
        onOpenConversation: vi.fn(),
    };
}

function surface(voice: VoiceAttemptControlProjection, overrides: Partial<VoiceSurfaceViewModel> = {}): VoiceSurfaceViewModel {
    return {
        attemptControl: voice,
        activityFeedEnabled: true,
        canBargeIn: true,
        canCancelTurn: false,
        canOpenConversation: false,
        controlsDisabled: false,
        controlsLoading: false,
        delegatedWork: null,
        expanded: true,
        isMicCaptureActive: true,
        micStateLabel: 'Microphone active',
        mode: 'speaking',
        muteLabel: 'Mute microphone',
        providerLabel: 'OpenAI Realtime',
        startStopLabel: 'End Voice',
        status: 'connected',
        subtitle: null,
        targetLabel: null,
        toggleActivityLabel: 'Toggle voice activity',
        transcriptEntries: [],
        variant: 'sidebar',
        visibleTranscriptEntries: [],
        onBargeIn: vi.fn(),
        onCancelTurn: vi.fn(),
        onOpenConversation: vi.fn(),
        onOpenDelegatedSession: vi.fn(),
        onToggleExpanded: vi.fn(),
        ...overrides,
    };
}

let screen: RenderScreenResult | null = null;
afterEach(async () => {
    setScreenSharingPrivacyActive(false);
    await screen?.unmount();
    screen = null;
    vi.useRealTimers();
});

describe('VoiceGlance', () => {
    it.for([
        { presentation: 'companion', canUseBrowserTools: false },
        { presentation: 'companion', canUseBrowserTools: true },
        { presentation: 'popover', canUseBrowserTools: true },
        { presentation: 'sheet', canUseBrowserTools: true },
    ] as const)('shows and stops a Computer share in $presentation (Browser tools: $canUseBrowserTools)', async ({ presentation, canUseBrowserTools }, { skip }) => {
        const profileScope = storage.getState().profileScope;
        const scope = { serverId: 'visual-home', accountId: 'visual-person' };
        const attemptSnapshot = {
            adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true,
        } as const;
        storage.setState({ profileScope: scope });
        setVoiceSessionSnapshot(attemptSnapshot, null, { accountScope: scope, conversationScope: null });
        try {
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) return skip();
            const card = (state: Partial<VoiceSurfaceViewModel>) => <VoiceGlance presentation={presentation} model={surface({
                ...attempt(), canUseBrowserTools, serviceTitle: 'Voice service',
            }, { providerLabel: canUseBrowserTools ? null : 'Voice service', ...state })} />;
            screen = await renderScreen(card({ mode: 'listening', canBargeIn: false }));
            const sharingSays = () => {
                const trigger = screen!.findHostByTestId('voice-sharing-trigger');
                return trigger && screen!.getTextContent(trigger);
            };
            await vi.waitFor(() => expect(sharingSays()).toContain(t('settingsVoice.visual.none')));
            const reviewShare = () => feature.reviewComputerShare({
                source: { machineId: 'machine', provider: 'cua', target: { kind: 'display', displayId: 'display' } },
                access: 'use', processingDestination: 'Voice', title: 'Stock Ledger',
            }, {
                sourceId: 'shared-display', signal: new AbortController().signal,
                accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            });
            await act(async () => { await reviewShare().share(); });
            expect(screen.findByTestId('voice-glance-computer-shared')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Stock Ledger');
            expect(screen.getTextContent()).toContain(t('settingsVoice.visual.use'));
            const share = feature.readComputerShare()!;
            const { createComputerWatchStream } = await import('@/components/computer/ComputerScreenStreamScope');
            const relay = createComputerWatchStream({
                scope: { serverId: scope.serverId, machineId: share.source.machineId,
                    source: { kind: 'machine-person', personId: scope.accountId } },
                serverId: scope.serverId, machineId: share.source.machineId, sourceId: share.sourceId, machineName: 'Machine',
            });
            const stopFrames = vi.fn();
            let pending: Promise<string | null> | undefined;
            await act(async () => { pending = feature.regionWatch.start(share, () => stopFrames, relay); });
            expect(feature.regionWatch.read(share)).toBeNull();
            await screen.pressByTestIdAsync('voice-glance-computer-stop-watch');
            await expect(pending).resolves.toBe('tool_cancelled');
            expect(stopFrames).toHaveBeenCalledOnce();
            expect(feature.readComputerShare()).toBe(share);
            expect(screen.findByTestId('voice-glance-computer-stop-watch')).toBeNull();
            // Nothing runs, so there is nothing to stop but the sharing.
            expect(screen.findByTestId('voice-glance-computer-stop-work')).toBeNull();
            // While Voice works there is one Stop: the reply's own, or the card's where a service can't cancel a reply.
            await screen.update(card({ mode: 'thinking', canBargeIn: false, canCancelTurn: true }));
            expect(screen.findByTestId('voice-glance-transport-cancel-reply')).not.toBeNull();
            expect(screen.findByTestId('voice-glance-computer-stop-work')).toBeNull();
            await screen.update(card({ mode: 'thinking', canBargeIn: false }));
            expect(sharingSays()).toContain(t('voicePresence.browser.changeShare'));
            // The web View reports any bare string inside it, an empty one included, as an unexpected text node.
            expect(screen.findAll(node => String(node.type) === 'View' && [node.props.children].flat().some(child => typeof child === 'string'))).toEqual([]);
            // A Machine may report an interruption without naming what it was working in.
            expect(screen.findByTestId('voice-glance-computer-stop-work')).not.toBeNull();
            await act(async () => feature.publishComputerControlResult(share, { ok: true, value: {
                status: 'interrupted', completion: 'known', sourceId: share.sourceId, target: share.source.target,
            } }));
            // A step that ended early is no takeover.
            expect(screen.getTextContent()).toContain(t('voicePresence.viewing'));
            expect(screen.findByTestId('voice-glance-computer-hand-back')).toBeNull();
            const paused = t('computerUse.strip.pausedDetail', { target: t('computerUse.presentation.tabFallback') });
            const announcement = screen.findByTestId('voice-computer-share-announcement')!;
            expect(announcement.findAll(node => node.props.children === paused)).toHaveLength(0);
            expect(announcement.findAll(node => node.props.children === t('computerUse.request.shared', { target: 'Stock Ledger' })).length)
                .toBeGreaterThan(0);
            expect(screen.findAll(node => node.props.variant === 'meta' && node.props.children === paused)).toHaveLength(0);
            const answers = (value: ComputerActionResultV1) => act(async () => feature.publishComputerControlResult(share, { ok: true, value }));
            const identity = { sourceId: share.sourceId, target: share.source.target };
            await answers({ ...identity, status: 'dispatched' });
            expect(screen.getTextContent()).toContain(t('voicePresence.controlling'));
            // Controlling ends with the answer, and an earlier turn's step doesn't bring it back.
            await screen.update(card({ mode: 'listening', canBargeIn: false }));
            expect(screen.getTextContent()).not.toContain(t('voicePresence.controlling'));
            await act(async () => feature.browserWork.startTurn());
            await screen.update(card({ mode: 'thinking', canBargeIn: false }));
            expect(screen.getTextContent()).not.toContain(t('voicePresence.controlling'));
            await act(async () => feature.publishComputerControlResult(share, { ok: false, code: 'permission_denied' }));
            expect(screen.findAll(node => node.props.variant === 'meta' && node.props.children === t('errors.permissionDenied')).length).toBeGreaterThan(0);
            await act(async () => feature.publishComputerControlResult(share, { ok: true, value: {
                status: 'interrupted', completion: 'unknown', sourceId: share.sourceId, target: share.source.target,
            } }));
            expect(screen.findAll(node => node.props.variant === 'meta' && node.props.children === t('computerUse.presentation.inputUnknown')).length).toBeGreaterThan(0);
            await act(async () => feature.publishComputerControlResult(share, { ok: true, value: {
                status: 'target_selection_required',
                approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: true },
            } }));
            expect(screen.findAll(node => node.props.variant === 'meta' && node.props.children === t('computerUse.request.choose')).length).toBeGreaterThan(0);
            // The person may have given the window back on another device, so Stop stays while it is shared for use.
            expect(screen.findByTestId('voice-glance-computer-stop-work')).not.toBeNull();
            await screen.pressByTestIdAsync('voice-glance-computer-stop');
            expect(feature.readComputerShare()).toBeNull();
            expect(screen.findByTestId('voice-glance-computer-stop')).toBeNull();
            expect(sharingSays()).toContain(t('settingsVoice.visual.none'));
            expect(screen.findByTestId('voice-computer-window-closed')).toBeNull();
            await act(async () => { await reviewShare().share(); });
            await act(async () => feature.retireComputerShare(feature.readComputerShare()!, 'target_not_found'));
            expect(screen.getTextContent(screen.findHostByTestId('voice-computer-window-closed')!)).toBe(t('computerUse.picker.closed'));
        } finally {
            await screen?.unmount();
            screen = null;
            resetVoiceSessionStoreForTests();
            storage.setState({ profileScope });
        }
    });

    describe('Global Voice hold', () => {
        const previousSettings = storage.getState().localSettings;
        afterEach(async () => {
            await act(async () => {
                resetVoiceSessionStoreForTests();
                storage.setState({ localSettings: previousSettings });
            });
        });

        it.each(['toggle', 'release', 'end', 'unmount'] as const)('settles its held input on %s', async (outcome) => {
            storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: true } }));
            const held = { ready: Promise.resolve(true), release: vi.fn(async () => {}), cancel: vi.fn(async () => {}) };
            const begin = vi.fn(() => held);
            const end = vi.fn();
            const card = (canHoldToTalk: boolean) => <VoiceGlance presentation="companion" model={surface({
                ...attempt(), canHoldToTalk, beginHoldToTalk: begin, onToggle: end,
            })} />;
            screen = await renderScreen(card(true));
            if (outcome === 'toggle') {
                screen.pressByTestId('voice-glance-hold');
                expect(end).toHaveBeenCalledOnce();
                expect(begin).not.toHaveBeenCalled();
                return;
            }
            const finger = { identifier: 1, pageX: 16, pageY: 16 };
            await act(async () => screen!.findByTestId('voice-glance-hold')!.props.onLongPress({ nativeEvent: { ...finger, touches: [finger], changedTouches: [finger] } }));
            expect(begin).toHaveBeenCalledOnce();
            if (outcome === 'release') {
                await screen.update(<VoiceGlance presentation="companion" model={surface({
                    ...attempt(), surfaceState: 'connecting', canHoldToTalk: true, beginHoldToTalk: begin, onToggle: end,
                })} />);
                expect(screen.findByTestId('voice-glance-hold')!.props.accessibilityHint).toBeUndefined();
                await act(async () => screen!.findByTestId('voice-glance-hold-gesture')!.props.onTouchEnd({ nativeEvent: { ...finger, touches: [], changedTouches: [finger] } }));
            }
            else if (outcome === 'end') await screen.update(card(false));
            else {
                await screen.unmount();
                screen = null;
            }
            expect(held.release).toHaveBeenCalledTimes(outcome === 'release' ? 1 : 0);
            expect(held.cancel).toHaveBeenCalledTimes(outcome === 'release' ? 0 : 1);
            expect(end).not.toHaveBeenCalled();
        });

        it('keeps the existing Glance controls when the device has Hold disabled', async () => {
            storage.setState(state => ({ localSettings: { ...state.localSettings, voiceHoldToTalkEnabled: false } }));
            setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true });
            await getRegisteredVoiceVisualFeature();
            screen = await renderScreen(<VoiceGlance presentation="sheet" model={surface({ ...attempt(), canHoldToTalk: true })} />);
            expect(screen.findByTestId('voice-glance-hold')).toBeNull();
            expect(screen.findByTestId('voice-glance-transport-end')).not.toBeNull();
        });
    });
    it.each(['companion', 'popover', 'sheet'] as const)('shows the latest committed R115 turns in owner order across %s lifetimes', async (presentation) => {
        const previousStorage = storage.getState();
        const previousBindings = voiceSessionBindingStore.getState();
        try {
            storage.setState({
                sessions: { [R115_CONVERSATION]: createSessionFixture({ id: R115_CONVERSATION, serverId: 'server-active' }) },
                sessionMessages: {},
            });
            voiceSessionBindingStore.getState().bind({
                adapterId: 'local_conversation', controlSessionId: VOICE_AGENT_GLOBAL_SESSION_ID,
                conversationSessionId: R115_CONVERSATION,
                conversationSessionAddress: { serverId: 'server-active', sessionId: R115_CONVERSATION },
                transcriptMode: 'native_session', targetSessionAddress: { serverId: 'server-active', sessionId: 's1' }, updatedAt: 1,
            });
            storage.getState().applyMessages(R115_CONVERSATION, R115_MESSAGES);
            const expectLatest = () => {
                const text = screen!.getTextContent();
                for (const older of R115_TURNS.slice(0, 3)) expect(text).not.toContain(older);
                const latest = R115_TURNS.slice(-3);
                for (const turn of latest) expect(text).toContain(turn);
                expect(text.indexOf(latest[0]!)).toBeLessThan(text.indexOf(latest[1]!));
                expect(text.indexOf(latest[1]!)).toBeLessThan(text.indexOf(latest[2]!));
            };
            screen = await renderScreen(<StoredVoiceGlance presentation={presentation} />);
            expectLatest(); // cold mount of the live-captured six-turn shape
            await screen.unmount();
            screen = null;
            storage.setState({ sessionMessages: {} });
            screen = await renderScreen(<StoredVoiceGlance presentation={presentation} />);
            await act(async () => {
                storage.getState().applyMessages(R115_CONVERSATION, R115_MESSAGES.slice(0, 4));
            });
            await act(async () => {
                storage.getState().applyMessages(R115_CONVERSATION, [R115_MESSAGES[5]!]);
            });
            await act(async () => {
                storage.getState().applyMessages(R115_CONVERSATION, [R115_MESSAGES[4]!]);
            });
            expectLatest(); // mounted late hydration must use event order
            await screen.unmount();
            screen = await renderScreen(<StoredVoiceGlance presentation={presentation} />);
            expectLatest(); // reopening retains the same owner projection
        } finally {
            await screen?.unmount();
            screen = null;
            storage.setState(previousStorage, true);
            voiceSessionBindingStore.setState(previousBindings, true);
        }
    });

    it('keeps the full failure caption readable and selectable', async () => {
        const detail = 'The selected speech provider could not start. Check the account key and its restrictions before trying again.';
        const voice = {
            ...attempt(),
            ...resolveVoiceAttemptControl({ surfaceState: 'error', tone: 'error', status: 'error',
                sessionId: 'voice-1', canStop: false, muted: false, capturing: false,
                startAdmitted: true, hasRecovery: true }),
            captionLabel: detail,
        };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="companion" />);
        expect(screen.getTextContent()).toContain(detail);
        expect(screen.findAllByProps({ children: detail }).some(node =>
            node.props.selectable === true && node.props.numberOfLines === undefined,
        )).toBe(true);
    });

    it('says "Ending" once', async () => {
        const word = t('voiceAssistant.ending');
        const voice = {
            ...attempt(),
            ...resolveVoiceAttemptControl({ surfaceState: 'ending', tone: 'pending', status: 'connected',
                sessionId: 'voice-1', canStop: false, muted: false, capturing: false, startAdmitted: true, hasRecovery: false }),
            statusWord: word, statusLabel: word,
        };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover" />);
        expect(screen.getTextContent().split(word)).toHaveLength(2);
    });

    it.each(['connecting', 'permission_required', 'error'] as const)('does not show a running-call clock in the %s header', async (surfaceState) => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(200_000);
        const control = resolveVoiceAttemptControl({
            surfaceState, tone: surfaceState === 'connecting' ? 'pending' : 'error',
            status: surfaceState === 'connecting' ? 'connecting' : 'error',
            sessionId: 'voice-1', canStop: surfaceState !== 'error', muted: false,
            capturing: false, startAdmitted: true, hasRecovery: surfaceState !== 'connecting',
        });
        const voice = { ...attempt(), ...control, elapsedStartedAt: 80_000 };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="companion" />);
        expect(vi.getTimerCount()).toBe(0);
        expect(screen.getTextContent()).not.toContain('2:00');
    });

    it('leaves the call\'s clock to the pill it opened from, and keeps it where no pill shows', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
        vi.setSystemTime(200_000);
        const voice = { ...attempt(), elapsedStartedAt: 80_000 };
        for (const [presentation, shown] of [['popover', false], ['sheet', true], ['companion', true]] as const) {
            screen = await renderScreen(<VoiceGlance model={surface(voice)} presentation={presentation} />);
            expect([presentation, screen.getTextContent().includes('2:00')]).toEqual([presentation, shown]);
            await screen.unmount();
            screen = null;
        }
    });

    describe('Speaks from', () => {
        const prepared = { serverId: 'home-a', sessionId: 'captain' };
        const speaksFrom = (name: string) => t('sessionVoice.speaksFrom', { name });
        const withCaptain = () => storage.getState().applySessions([createSessionFixture({
            id: 'captain', serverId: 'home-a',
            metadata: { path: '/w', host: 'h', summary: { text: 'Release captain', updatedAt: 1 } },
        })]);
        const bound = (preparedInstructionsFor: typeof prepared | null) => ({
            ...attempt(), targetSessionAddress: prepared, preparedInstructionsFor,
        });

        it('says whose instructions the call speaks from once they were prepared for this attempt', async () => {
            withCaptain();
            screen = await renderScreen(<VoiceGlance model={surface(bound(prepared))} presentation="companion" />);
            expect(screen.getTextContent()).toContain(speaksFrom('Release captain'));
            expect(screen.findHostByTestId('voice-glance-speaks-from')).toBeTruthy();
        });

        it('says nothing before preparation succeeded (or once the attempt is superseded), in global mode, or when the Session cannot be named', async () => {
            withCaptain();
            screen = await renderScreen(<VoiceGlance model={surface(bound(null))} presentation="companion" />);
            expect(screen.findHostByTestId('voice-glance-speaks-from')).toBeNull();
            await screen.unmount();
            screen = await renderScreen(<VoiceGlance model={surface(attempt())} presentation="companion" />);
            expect(screen.findHostByTestId('voice-glance-speaks-from')).toBeNull();
            await screen.unmount();
            screen = await renderScreen(<VoiceGlance
                model={surface({ ...bound(prepared), preparedInstructionsFor: { serverId: 'home-a', sessionId: 'unknown-session' } })}
                presentation="companion" />);
            expect(screen.findHostByTestId('voice-glance-speaks-from')).toBeNull();
        });
    });

    it('titles the call "Voice" on the target Session\'s own page and names the target elsewhere', async () => {
        storage.getState().applySessions([createSessionFixture({
            id: 'captain', serverId: 'home-a',
            metadata: { path: '/w', host: 'h', summary: { text: 'Release captain', updatedAt: 1 } },
        })]);
        const voice = { ...attempt(), targetSessionAddress: { serverId: 'home-a', sessionId: 'captain' } };
        screen = await renderScreen(<VoiceGlance model={surface(voice)} presentation="companion" />);
        expect(screen.getTextContent()).toContain(t('sessionVoice.talkingTo', { name: 'Release captain' }));
        await screen.unmount();
        await act(async () => { setFocusedSessionId('captain', 'home-a'); });
        try {
            screen = await renderScreen(<VoiceGlance model={surface(voice)} presentation="companion" />);
            expect(screen.getTextContent()).not.toContain(t('sessionVoice.talkingTo', { name: 'Release captain' }));
            expect(screen.getTextContent()).toContain(t('voicePresence.title'));
        } finally {
            await act(async () => { setFocusedSessionId(null); });
        }
    });

    it.each(['companion', 'popover', 'sheet'] as const)('says Voice is reading aloud during a call and stops only the reading in the %s', async (presentation) => {
        const voice = attempt();
        const stop = vi.fn();
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation={presentation}
            readAloud={{ phase: 'speaking', stop }} />);
        expect(screen.getTextContent()).toContain(t('voicePresence.readAloud.speaking'));
        const readingStop = screen.findByTestId('voice-glance-transport-read-aloud-stop')!;
        expect(readingStop.props.accessibilityLabel).toBe(t('voicePresence.readAloud.stop'));
        screen.pressByTestId('voice-glance-transport-read-aloud-stop');
        expect(stop).toHaveBeenCalledTimes(1);
        expect(voice.onToggle).not.toHaveBeenCalled();
        expect(voice.onPrimaryAction).not.toHaveBeenCalled();
        screen.pressByTestId('voice-glance-transport-end');
        expect(voice.onToggle).toHaveBeenCalledTimes(1);
    });

    it('keeps a retained failure acknowledgeable beside the reading Stop', async () => {
        const voice = {
            ...attempt(),
            ...resolveVoiceAttemptControl({ surfaceState: 'error', tone: 'error', status: 'disconnected',
                sessionId: 'voice-1', canStop: false, muted: false, capturing: false,
                startAdmitted: true, hasRecovery: false, canDismissFailedAttempt: true }),
            onDismissFailedAttempt: vi.fn(),
        };
        const stop = vi.fn();
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover"
            readAloud={{ phase: 'preparing', stop }} />);
        expect(screen.getTextContent()).toContain(t('voicePresence.readAloud.preparing'));
        screen.pressByTestId('voice-glance-transport-read-aloud-stop');
        expect(stop).toHaveBeenCalledTimes(1);
        screen.pressByTestId('voice-glance-transport-dismiss');
        expect(voice.onDismissFailedAttempt).toHaveBeenCalledTimes(1);
    });

    it('routes Mute, Interrupt and End to three different handlers', async () => {
        const voice = attempt();
        const model = surface(voice);
        screen = await renderScreen(<VoiceGlance model={model} presentation="companion" />);

        screen.pressByTestId('voice-glance-transport-mute');
        expect(voice.onToggleMute).toHaveBeenCalledTimes(1);
        screen.pressByTestId('voice-glance-transport-interrupt');
        expect(model.onBargeIn).toHaveBeenCalledTimes(1);
        screen.pressByTestId('voice-glance-transport-end');
        expect(voice.onToggle).toHaveBeenCalledTimes(1);
        expect(voice.onToggleMute).toHaveBeenCalledTimes(1);
    });

    it('names Mute (and Unmute, the muted call\'s one way back) at the Companion\'s width', async () => {
        const voice = attempt();
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="companion" />);
        expect(screen.getTextContent()).toContain(t('voicePresence.mute'));
        expect(screen.getTextContent()).toContain(t('voicePresence.end'));
        screen.pressByTestId('voice-glance-transport-mute');
        expect(voice.onToggleMute).toHaveBeenCalledTimes(1);
    });

    it('keeps Unmute · Send now · End on one row in the Companion: End steps down to its well, the popover keeps its word', async () => {
        const muted = { ...attempt(), muted: true, canCommitInput: true, commitInputLabel: 'Send now', onCommitInput: vi.fn() };
        screen = await renderScreen(<VoiceGlance model={surface(muted, { canBargeIn: false })} presentation="companion" />);
        expect(screen.getTextContent()).toContain(t('voicePresence.unmute'));
        expect(screen.getTextContent()).toContain('Send now');
        expect(screen.getTextContent()).not.toContain(t('voicePresence.end'));
        expect(screen.findByTestId('voice-glance-transport-end')?.props.accessibilityLabel).toBe(t('voiceAssistant.endVoice'));
        screen.pressByTestId('voice-glance-transport-end');
        expect(muted.onToggle).toHaveBeenCalledTimes(1);
        expect(screen.getTextContent()).not.toMatch(/voicePresence\./);
        await screen.unmount();
        screen = await renderScreen(<VoiceGlance model={surface(muted, { canBargeIn: false })} presentation="popover" />);
        expect(screen.getTextContent()).toContain(t('voicePresence.end'));
    });

    it('keeps the phone sheet to one readable row when the reading Stop joins Mute, Send and End', async () => {
        const voice = { ...attempt(), canCommitInput: true, awaitingSend: true, commitInputLabel: 'Send', onCommitInput: vi.fn() };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="sheet"
            readAloud={{ phase: 'speaking', stop: vi.fn() }} />);
        // Four controls: Mute steps down to its named well so Stop, Send and End keep their words.
        expect(screen.getTextContent()).not.toContain(t('voicePresence.mute'));
        expect(screen.findByTestId('voice-glance-transport-mute')?.props.accessibilityLabel).toBeTruthy();
        screen.pressByTestId('voice-glance-transport-mute');
        expect(voice.onToggleMute).toHaveBeenCalledTimes(1);
        await screen.unmount();
        // Three controls keep the labelled Mute.
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="sheet" />);
        expect(screen.getTextContent()).toContain(t('voicePresence.mute'));
    });

    it('offers the admitted recovery in Mute’s place while End stays reachable', async () => {
        const voice = attempt({ reconnecting: true });
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover" />);

        expect(screen.findByTestId('voice-glance-transport-mute')).toBeNull();
        screen.pressByTestId('voice-glance-transport-recover');
        expect(voice.onRecover).toHaveBeenCalledTimes(1);
        screen.pressByTestId('voice-glance-transport-end');
        expect(voice.onToggle).toHaveBeenCalledTimes(1);
    });

    it.each(['popover', 'sheet'] as const)('offers a failed attempt its recovery and its dismissal in %s, as the transport does everywhere', async (presentation) => {
        const failed = resolveVoiceAttemptControl({ surfaceState: 'error', tone: 'error', status: 'error',
            sessionId: 'voice-1', canStop: false, muted: false, capturing: false, startAdmitted: true, hasRecovery: true });
        const voice = { ...attempt(), ...failed, recoveryLabel: 'Retry', canDismissFailedAttempt: true, onDismissFailedAttempt: vi.fn() };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation={presentation} />);
        expect(screen.findByTestId('voice-glance-transport-end')).toBeNull();
        screen.pressByTestId('voice-glance-transport-recover');
        expect(voice.onRecover).toHaveBeenCalledTimes(1);
        screen.pressByTestId('voice-glance-transport-dismiss');
        expect(voice.onDismissFailedAttempt).toHaveBeenCalledTimes(1);
    });

    it('keeps a failed start\'s remedies on one row: the Companion\'s menu carries Dismiss, a popover draws its named well', async () => {
        const failed = resolveVoiceAttemptControl({ surfaceState: 'error', tone: 'error', status: 'error',
            sessionId: 'voice-1', canStop: false, muted: false, capturing: false, startAdmitted: true, hasRecovery: true });
        const voice = { ...attempt(), ...failed, recoveryLabel: 'Retry', alternateRecoveryLabel: 'Choose a machine', onAlternateRecovery: vi.fn(),
            canDismissFailedAttempt: true, onDismissFailedAttempt: vi.fn() };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="companion" />);
        expect(screen.getTextContent()).toContain('Choose a machine');
        expect(screen.findByTestId('voice-glance-transport-dismiss')).toBeNull();
        await screen.unmount();
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover" />);
        expect(screen.getTextContent()).not.toContain(t('voicePresence.dismiss'));
        expect(screen.findByTestId('voice-glance-transport-dismiss')?.props.accessibilityLabel).toBe(t('voicePresence.dismiss'));
        screen.pressByTestId('voice-glance-transport-dismiss');
        expect(voice.onDismissFailedAttempt).toHaveBeenCalledTimes(1);
    });

    it('keeps the stopped attempt when switching to your own stack cannot save the account setting', async () => {
        const { applyVoiceConversationsMode } = await import('@happier-dev/protocol/voice/settings/providerSelection');
        const { createDefaultVoiceProviderRegistry } = await import('@/voice/registry/defaultRegistry');
        const { voiceSettingsDefaults } = await import('@/sync/domains/settings/voiceSettings');
        const registry = createDefaultVoiceProviderRegistry();
        const hosted = applyVoiceConversationsMode(voiceSettingsDefaults, registry, 'hosted');
        if (!hosted) throw new Error('expected the Happier Voice conversation mode');
        const previous = storage.getState().settings;
        storage.setState({ settings: { ...previous, voice: hosted } });
        try {
            const failed = resolveVoiceAttemptControl({ surfaceState: 'error', tone: 'error', status: 'error',
                sessionId: 'voice-1', canStop: false, muted: false, capturing: false, startAdmitted: true, hasRecovery: false });
            const voice = { ...attempt(), ...failed, quotaRecovery: 'stopped' as const, recoveryLabel: null, recoveryIcon: null,
                canDismissFailedAttempt: true, onDismissFailedAttempt: vi.fn() };
            screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover" />);
            expect(screen.findByTestId('voice-glance-quota-stop')).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('settingsVoice.pages.minutes.usedUpTitle'));
            expect(screen.getTextContent()).toContain(t('settingsVoice.pages.minutes.usedUpBodyShort'));
            // Dismiss is the corner's named ×, never a worded button competing with the remedies.
            expect(screen.findByTestId('voice-glance-transport-dismiss')?.props.accessibilityLabel).toBe(t('voicePresence.dismiss'));
            expect(screen.getTextContent()).not.toContain(t('voicePresence.dismiss'));

            await act(async () => { screen!.pressByTestId('voice-glance-switch-own-stack'); });
            expect(voice.onDismissFailedAttempt).not.toHaveBeenCalled();
            expect(screen.findByTestId('voice-glance-switch-own-stack')).not.toBeNull();
        } finally {
            storage.setState({ settings: previous });
        }
    });

    it.each(['companion', 'popover', 'sheet'] as const)('submits admitted buffered input separately from Mute and End in %s', async (presentation) => {
        const voice = { ...attempt(), canCommitInput: true, commitInputLabel: t('common.send'), onCommitInput: vi.fn(), muted: true };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation={presentation} />);
        screen.pressByTestId('voice-glance-transport-send');
        expect(voice.onCommitInput).toHaveBeenCalledTimes(1);
        expect(voice.onToggleMute).not.toHaveBeenCalled();
        expect(voice.onToggle).not.toHaveBeenCalled();
        await screen.unmount();
        screen = await renderScreen(<VoiceGlance model={surface({ ...voice, canCommitInput: false }, { canBargeIn: false })} presentation={presentation} />);
        expect(screen.findByTestId('voice-glance-transport-send')).toBeNull();
    });

    it('keeps delegated work on its own line rather than as the status caption', async () => {
        const voice = attempt();
        screen = await renderScreen(<VoiceGlance
            model={surface(voice, { delegatedWork: { sessionId: 'session-2', serverId: null, statusText: 'Codex is running yarn test relay', thinking: true } })}
            presentation="companion"
        />);

        expect(screen.findByTestId('voice-glance-handoff')).toBeTruthy();
        // The agent's status appears once — on its own line — never as the call's caption.
        expect(screen.getTextContent().split('Codex is running yarn test relay')).toHaveLength(2);
        expect(screen.getTextContent()).toContain(t('voicePresence.captions.speaking'));
        // The row names the work and says what it is doing in the shared working word (lab A).
        const row = screen.findByTestId('voice-glance-handoff');
        expect(row?.props.accessibilityLabel).toBe(`Codex is running yarn test relay, ${t('voiceSurface.delegatedWorking')}`);
    });

    it('masks the incidental delegated Session name during sharing', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 'private-delegate', serverId: 'home-a',
            metadata: { ...createSessionFixture().metadata!, name: 'Confidential delegated work' } });
        storage.setState({ sessions: { [session.id]: session }, settings: { ...previous.settings,
            sessionListHiddenTagIdsWhileRecording: { 'home-a': ['private'] } },
            sessionOrganizationTagAssignmentsBySessionKey: {
                [buildSessionOrganizationSessionKey('home-a', session.id)]: { sessionId: session.id, tagIds: ['private'] },
            } });
        try {
            screen = await renderScreen(<VoiceGlance model={surface(attempt(), {
                delegatedWork: { sessionId: session.id, serverId: 'home-a', statusText: 'Working', thinking: true },
            })} presentation="companion" />);
            expect(screen.getTextContent()).toContain('Confidential delegated work');
            await act(async () => setScreenSharingPrivacyActive(true));
            expect(screen.getTextContent()).not.toContain('Confidential delegated work');
        } finally { storage.setState(previous, true); }
    });

    it('turns into "Voice ended" after a clean End: back to the conversation, or talk again', async () => {
        const idle = resolveVoiceAttemptControl({
            surfaceState: 'idle', tone: 'neutral', status: 'disconnected', sessionId: null, canStop: false,
            muted: false, capturing: false, startAdmitted: true, hasRecovery: false,
        });
        const voice: VoiceAttemptControlProjection = {
            ...attempt(),
            ...idle,
            statusWord: 'Voice ended',
            canOpenConversation: true,
            ended: { sessionId: 'voice-1', adapterId: 'local_direct', startedAt: 1_000, endedAt: 253_000, reason: { kind: 'stopped' as const }, conversationSessionAddress: null, targetSessionAddress: null, transcriptMode: null, accountScope: null, conversationScope: null },
        };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="companion" />);

        expect(screen.findByTestId('voice-glance-transport-end')).toBeNull();
        expect(screen.getTextContent()).toContain('4:12');
        screen.pressByTestId('voice-glance-open-conversation');
        expect(voice.onOpenConversation).toHaveBeenCalledTimes(1);
        screen.pressByTestId('voice-glance-start-again');
        expect(voice.onPrimaryAction).toHaveBeenCalledTimes(1);
    });

    it('drops "Open the conversation" on that conversation\'s own page, keeping the way to talk again', async () => {
        const idle = resolveVoiceAttemptControl({
            surfaceState: 'idle', tone: 'neutral', status: 'disconnected', sessionId: null, canStop: false,
            muted: false, capturing: false, startAdmitted: true, hasRecovery: false,
        });
        const conversation = { serverId: 'home-a', sessionId: 'voice-23' };
        const voice: VoiceAttemptControlProjection = {
            ...attempt(), ...idle, statusWord: 'Voice ended', canOpenConversation: true,
            openConversationSessionAddress: conversation,
            ended: { sessionId: 'voice-1', adapterId: 'local_direct', startedAt: 1_000, endedAt: 253_000, reason: { kind: 'stopped' as const }, conversationSessionAddress: conversation, targetSessionAddress: null, transcriptMode: null, accountScope: null, conversationScope: null },
        };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover" />);
        expect(screen.findByTestId('voice-glance-open-conversation')).not.toBeNull();
        await screen.unmount();
        await act(async () => { setFocusedSessionId(conversation.sessionId, conversation.serverId); });
        try {
            screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover" />);
            expect(screen.findByTestId('voice-glance-open-conversation')).toBeNull();
            screen.pressByTestId('voice-glance-start-again');
            expect(voice.onPrimaryAction).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => { setFocusedSessionId(null); });
        }
    });

    it.each(['companion', 'popover', 'sheet'] as const)('keeps a reading that outlives a clean End presented with its own Stop in the %s', async (presentation) => {
        const idle = resolveVoiceAttemptControl({
            surfaceState: 'idle', tone: 'neutral', status: 'disconnected', sessionId: null, canStop: false,
            muted: false, capturing: false, startAdmitted: true, hasRecovery: false,
        });
        const voice: VoiceAttemptControlProjection = {
            ...attempt(), ...idle, statusWord: 'Voice ended', canOpenConversation: true,
            ended: { sessionId: 'voice-1', adapterId: 'local_direct', startedAt: 1_000, endedAt: 253_000, reason: { kind: 'stopped' as const }, conversationSessionAddress: null, targetSessionAddress: null, transcriptMode: null, accountScope: null, conversationScope: null },
        };
        const stop = vi.fn();
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation={presentation}
            readAloud={{ phase: 'speaking', stop }} />);

        expect(screen.getTextContent()).toContain(t('voicePresence.readAloud.speaking'));
        expect(screen.getTextContent()).not.toContain('Voice ended');
        expect(screen.getTextContent()).toContain('4:12');
        const readingStop = screen.findByTestId('voice-glance-read-aloud-stop')!;
        expect(readingStop.props.accessibilityLabel).toBe(t('voicePresence.readAloud.stop'));
        // While it reads, the row offers its Stop beside the way back; starting again waits (the mark still starts).
        expect(screen.findByTestId('voice-glance-start-again')).toBeNull();
        screen.pressByTestId('voice-glance-read-aloud-stop');
        expect(stop).toHaveBeenCalledTimes(1);
        expect(voice.onPrimaryAction).not.toHaveBeenCalled();
        screen.pressByTestId('voice-glance-open-conversation');
        expect(voice.onOpenConversation).toHaveBeenCalledTimes(1);
    });

    it('names every ended action: Continue and New are words, New keeps its full accessible name', async () => {
        const idle = resolveVoiceAttemptControl({
            surfaceState: 'idle', tone: 'neutral', status: 'disconnected', sessionId: null, canStop: false,
            muted: false, capturing: false, startAdmitted: true, hasRecovery: false,
        });
        const voice: VoiceAttemptControlProjection = {
            ...attempt(), ...idle, statusWord: 'Voice ended', canOpenConversation: true, onNewConversation: vi.fn(),
            ended: { sessionId: 'voice-1', adapterId: 'local_direct', startedAt: 1_000, endedAt: 253_000, reason: { kind: 'stopped' as const }, conversationSessionAddress: null, targetSessionAddress: null, transcriptMode: null, accountScope: null, conversationScope: null },
        };
        screen = await renderScreen(<VoiceGlance model={surface(voice, { canBargeIn: false })} presentation="popover" />);

        expect(screen.findByTestId('voice-glance-new-conversation')?.props.accessibilityLabel).toBe(t('voicePresence.newConversation'));
        expect(screen.getTextContent()).toContain(t('voicePresence.continueConversation'));
        // Starting fresh is the quiet one, but still a word (a bare "+" said nothing); a narrow row wraps.
        expect(screen.getTextContent()).toContain(t('voicePresence.newConversationShort'));
        screen.pressByTestId('voice-glance-new-conversation');
        expect(voice.onNewConversation).toHaveBeenCalledTimes(1);
        expect(voice.onPrimaryAction).not.toHaveBeenCalled();
    });
});


describe('VoiceNeedsYouHint subscription', () => {
    it('shows the available answer options for the current call', async () => {
        const previous = storage.getState();
        const address = { serverId: getActiveServerSnapshot().serverId, sessionId: 'voice-glance-question' };
        const voice = { ...attempt(), statusCell: 'needs_you' as const, pendingRequestSessionAddress: address };
        const glanceFor = (call: VoiceAttemptControlProjection) => <VoiceGlance presentation="companion" model={surface(call)} />;
        const setVoiceSettings = (canApproveRequests: boolean, sharePermissionRequests: boolean) => {
            storage.setState(state => ({ settings: { ...state.settings, voice: { ...state.settings.voice,
                canApproveRequests, privacy: { ...state.settings.voice.privacy, sharePermissionRequests },
            } } }));
        };
        try {
            setVoiceSettings(true, false);
            storage.getState().applySessions([createSessionFixture({
                id: address.sessionId, serverId: address.serverId, active: true,
                pendingPermissionRequestCount: 1, pendingRequestObservedAt: 1,
                agentState: { requests: { request: { tool: 'Bash', arguments: { command: 'git status' }, createdAt: 1 } } },
            })]);
            const page = screen = await renderScreen(glanceFor(voice));
            const hint = () => page.getTextContent(page.findHostByTestId('voice-glance-needs-you-hint')!);
            expect(hint()).toBe(t('voicePresence.needsYouHint.tap'));
            expect(page.findHostByTestId('permission-prompt-card')).not.toBeNull();

            await act(async () => { setVoiceSettings(true, true); });
            expect(hint()).toBe(t('voicePresence.needsYouHint.spoken'));
            await page.update(glanceFor({ ...voice, muted: true }));
            expect(hint()).toBe(t('voicePresence.needsYouHint.tap'));
            await page.update(glanceFor({ ...voice, live: false }));
            expect(hint()).toBe(t('voicePresence.needsYouHint.tap'));
            await page.update(glanceFor(voice));
            await act(async () => { setVoiceSettings(false, true); });
            expect(hint()).toBe(t('voicePresence.needsYouHint.tap'));
        } finally {
            await screen?.unmount();
            screen = null;
            storage.setState(previous);
        }
    });

    it('does not render again for an unrelated visual preference while mounted', async () => {
        const previous = storage.getState().settings;
        let commits = 0;
        try {
            screen = await renderScreen(<React.Profiler id="approval-hint" onRender={() => { commits += 1; }}>
                <VoiceGlance presentation="companion" model={surface({
                    ...attempt(), statusCell: 'needs_you',
                    pendingRequestSessionAddress: { serverId: 'home', sessionId: 'request' },
                })} />
            </React.Profiler>);
            const before = commits;
            await act(async () => {
                storage.setState(state => ({ settings: { ...state.settings, voice: { ...state.settings.voice,
                    visual: { ...state.settings.voice.visual, summonShare: 'whole_display' as const },
                } } }));
            });
            expect(commits).toBe(before);
        } finally {
            storage.setState({ settings: previous });
        }
    });
});

describe('Global Voice Computer summon', () => {
    it.each([
        ['active_browser_tab', 'browser'], ['front_window', 'window'], ['whole_display', 'display'], ['none', null],
    ] as const)('opens Show Happier once for %s, on this device’s own preference', async (summonShare, opened) => {
        const previous = storage.getState();
        const scope = { serverId: 'visual-home', accountId: `visual-person-${summonShare}` };
        const { writeVoiceVisualDeviceChoice } = await import('@/sync/domains/settings/voiceSettings');
        const cards: unknown[] = [];
        const unregister = Modal.registerProvider({
            isRoot: true,
            showModal(config) {
                if (config.type === 'custom') cards.push(config.props);
                return `card-${cards.length}`;
            },
            hideModal() {}, hideAllModals() {}, updateCustomModalProps() {},
        });
        try {
            expect(writeVoiceVisualDeviceChoice(scope, 'summonShare', summonShare)).toBe(true);
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                settings: { ...state.settings, voice: { ...state.settings.voice,
                    visual: { ...state.settings.voice.visual, summonShare: summonShare === 'whole_display' ? 'none' : 'whole_display' },
                } },
            }));
            setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'voice-1', status: 'connected', mode: 'idle', canStop: true },
                null, { accountScope: scope, conversationScope: null });
            const feature = await getRegisteredVoiceVisualFeature();
            if (!feature?.available) return;
            const card = <VoiceGlance presentation="companion" model={surface({
                ...attempt(), canUseBrowserTools: true, serviceTitle: 'Voice service',
            })} />;
            const summoned = opened ? [expect.objectContaining({ initialTab: opened, processor: 'Voice service' })] : [];
            screen = await renderScreen(card);
            await vi.waitFor(() => expect(screen!.findByTestId('voice-sharing-trigger')).not.toBeNull());
            expect(cards).toEqual(summoned);
            // The same call shown in another place doesn't ask again.
            await screen.unmount();
            screen = await renderScreen(card);
            await vi.waitFor(() => expect(screen!.findByTestId('voice-sharing-trigger')).not.toBeNull());
            expect(cards).toEqual(summoned);
            await screen.pressByTestIdAsync('voice-sharing-trigger');
            expect(cards).toHaveLength(summoned.length + 1);
        } finally {
            await screen?.unmount();
            screen = null;
            unregister();
            resetVoiceSessionStoreForTests();
            storage.setState({ settings: previous.settings, profileScope: previous.profileScope, settingsScope: previous.settingsScope });
        }
    });
});
