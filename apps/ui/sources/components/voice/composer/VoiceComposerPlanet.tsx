import * as React from 'react';

import { VoiceHoldButton } from '@/components/voice/attempt/VoiceHoldButton';
import { AGENT_INPUT_SEND_LEADING_GAP_PX } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { VoiceMarkArt, type VoiceMarkEvent, type VoiceMarkPose } from '@/components/voice/presence/VoiceMark';
import type { VoiceHeldInput } from '@/voice/runtime/controller/VoiceConversationController';

/**
 * The composer's Voice control is drawn at 32pt, the submit button's peer (§2.3); its press frame
 * is the platform's 44/48pt target. The mark inside is the 26pt tier, which keeps the microphone
 * legible beside Send while the planet's atmosphere has room to breathe inside the slot.
 */
export const VOICE_COMPOSER_PLANET_SLOT = 32;
const VOICE_COMPOSER_MARK_SIZE = 26;
/** The trailing row's gap to Send; the press frame grows into half of it on each side. */
const VOICE_COMPOSER_ROW_GAP = AGENT_INPUT_SEND_LEADING_GAP_PX;

/**
 * Voice, in the composer's trailing action slot — immediately before Send (VE-02).
 *
 * At rest it is the line waveform glyph in the composer's icon tint; tapping starts Voice and it
 * flows into the live dot planet; tapping again ends it and the dots regather into the glyph. Dictation is a different control (the monochrome line
 * mic inside the field), so the two never share a glyph.
 *
 * **A pure leaf.** Every fact it draws arrives as a primitive prop and every press leaves through
 * `onPress`, so it can live inside a composer that re-renders on each keystroke at no cost:
 * `React.memo` over primitives plus one caller-stable handler (§16.2). Callers must pass a **stable**
 * `onPress`.
 */
export const VoiceComposerPlanet = React.memo(function VoiceComposerPlanet(props: Readonly<{
    testID?: string;
    markSize?: number;
    /** The attempt's mark pose: the microphone at rest, a planet pose while live. */
    pose: VoiceMarkPose;
    /** The microphone is muted for the running conversation. */
    muted: boolean;
    /** The attempt's one-shot mark event (a stable reference from the projection). */
    markEvent?: VoiceMarkEvent | null;
    /** Localized by the caller: the composer leaf owns no copy. */
    accessibilityLabel: string;
    accessibilityHint?: string;
    /** Hover/focus help on pointer platforms, e.g. "Talk with Voice ⌥⌘V". */
    tooltip?: string;
    tooltipContent?: React.ReactNode;
    disabled?: boolean;
    isActivelyFocused?: boolean;
    onPress: () => void;
    /** Omitted until the device preference opts in; the owner may decline admission. */
    beginHoldToTalk?: () => VoiceHeldInput | null;
}>) {
    const testID = props.testID ?? 'session-composer-voice';
    return (
        <VoiceHoldButton
            testID={testID}
            accessibilityLabel={props.accessibilityLabel}
            accessibilityHint={props.accessibilityHint}
            tooltip={props.tooltip}
            tooltipContent={props.tooltipContent}
            tooltipPlacement="top"
            variant="plain"
            size={props.markSize ?? VOICE_COMPOSER_PLANET_SLOT}
            interactiveTargetGapPx={VOICE_COMPOSER_ROW_GAP}
            // Stacked above Send the two sit 2 px apart: each hit area reaches 1 px of it, never over the other.
            interactiveTargetVerticalGapPx={2}
            disabled={props.disabled}
            onPress={props.onPress}
            isActivelyFocused={props.isActivelyFocused}
            beginHoldToTalk={props.beginHoldToTalk}
            icon={<VoiceMarkArt pose={props.pose} event={props.markEvent} muted={props.muted} size={props.markSize ?? VOICE_COMPOSER_MARK_SIZE} />}
        />
    );
});
