import * as React from 'react';
import { act } from 'react-test-renderer';
import { Animated } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { publishSharedVoiceSayState, setSharedVoiceSaySource } from '@/voice/backends/tts/localVoiceSayStore';

await initializeRealAppRuntimeForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { JumpAttentionRing, TranscriptJumpAttention, TRANSCRIPT_JUMP_HIGHLIGHT_TEST_ID } =
    await import('./TranscriptJumpHighlightOverlay');
const { applyTranscriptJumpHighlightForJumpResult, clearTranscriptJumpHighlight, TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS } =
    await import('./transcriptJumpHighlightStore');

const sessionAddress = { serverId: 'home-a', sessionId: 'session-a' };
const routeMessageId = 'local:message-a';

function renderRow() {
    return renderScreen(
        <TranscriptJumpAttention radius={12} sessionAddress={sessionAddress} routeMessageId={routeMessageId}>
            {null}
        </TranscriptJumpAttention>,
    );
}

async function landJump() {
    await act(async () => {
        applyTranscriptJumpHighlightForJumpResult(sessionAddress, {
            status: 'scrolled',
            target: { kind: 'route-message-id', routeMessageId },
        });
    });
}

async function advanceThroughCue() {
    await act(async () => {
        vi.advanceTimersToNextFrame();
        vi.advanceTimersByTime(TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS);
    });
}

describe('transcript jump landing cue', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        setReducedMotionPreferenceOverride(false);
    });

    afterEach(async () => {
        standardCleanup();
        await act(async () => {
            clearTranscriptJumpHighlight();
            publishSharedVoiceSayState('idle');
            setReducedMotionPreferenceOverride(null);
        });
        storage.setState(storage.getInitialState(), true);
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it.each([
        { preset: 'off', systemReducedMotion: false, animates: false },
        { preset: 'subtle', systemReducedMotion: false, animates: true },
        { preset: 'full', systemReducedMotion: false, animates: true },
        { preset: 'full', systemReducedMotion: true, animates: false },
    ] as const)('shows and expires the cue with $preset and system reduced motion $systemReducedMotion', async ({
        preset, systemReducedMotion, animates,
    }) => {
        storage.getState().applySettingsLocal({ transcriptMotionPreset: preset });
        setReducedMotionPreferenceOverride(systemReducedMotion);
        const timing = vi.spyOn(Animated, 'timing');
        const screen = await renderRow();

        await landJump();

        expect(screen.findHostByTestId(TRANSCRIPT_JUMP_HIGHLIGHT_TEST_ID)).toBeTruthy();
        expect(timing.mock.calls.length > 0).toBe(animates);

        await advanceThroughCue();
        expect(screen.findHostByTestId(TRANSCRIPT_JUMP_HIGHLIGHT_TEST_ID)).toBeNull();
    });

    it('does not show an expired jump cue after read-aloud stops on the landing row', async () => {
        const screen = await renderRow();
        await act(async () => {
            setSharedVoiceSaySource({ sessionAddress, routeMessageId });
            publishSharedVoiceSayState('speaking');
        });
        await landJump();

        expect(screen.findHostByTestId('transcript-read-aloud-highlight')).toBeTruthy();
        expect(screen.findHostByTestId(TRANSCRIPT_JUMP_HIGHLIGHT_TEST_ID)).toBeNull();

        await advanceThroughCue();
        expect(screen.findHostByTestId('transcript-read-aloud-highlight')).toBeTruthy();

        await act(async () => publishSharedVoiceSayState('idle'));
        expect(screen.findHostByTestId('transcript-read-aloud-highlight')).toBeNull();
        expect(screen.findHostByTestId(TRANSCRIPT_JUMP_HIGHLIGHT_TEST_ID)).toBeNull();
    });

    it('still animates the shared session-list cue when only transcript motion is off', async () => {
        storage.getState().applySettingsLocal({ transcriptMotionPreset: 'off' });
        const timing = vi.spyOn(Animated, 'timing');
        const screen = await renderScreen(
            <JumpAttentionRing token={1} style={null} testID="session-list-cue" onPainted={() => {}} />,
        );

        expect(screen.findHostByTestId('session-list-cue')).toBeTruthy();
        expect(timing).toHaveBeenCalled();
    });
});
