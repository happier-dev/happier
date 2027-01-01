import * as React from 'react';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { t } from '@/text';
import { AGENT_INPUT_FIELD_ACCESSORY_EDGES_PX, AGENT_INPUT_QUIET_ICON_SIZE_PX } from './agentInputChromeStyles';
import type { VoiceDictationSnapshot } from '@/voice/dictation/VoiceDictationController';

/** The drawn circle; a finger reaches it through the button's hit area, not a larger slot. */
const DICTATION_VISUAL_SIZE = AGENT_INPUT_QUIET_ICON_SIZE_PX;

/**
 * Dictation, at the top-right corner of the text field (§2.3, VE-02).
 *
 * Dictation and conversational Voice are told apart by **placement and drawing**: this is the
 * monochrome line microphone that acts on the field — it appends editable words and never sends —
 * while Voice is the coloured dot microphone before Send that acts on the session.
 *
 * The composer owns the geometry: the 24pt slot of `AgentInputFieldAccessories` places the button, in the
 * field's corner or on an embedded line. The shared
 * `IconButton` draws it at that size and reaches the platform target (44pt, 48 on Android) through
 * its hit area — never web-inert `hitSlop`, because the desktop app IS the web bundle.
 */
export function AgentInputDictationButton(props: Readonly<{
    testID?: string;
    disabled?: boolean;
    cancelsListening?: boolean;
    status: VoiceDictationSnapshot['status'];
    onPress: () => void;
    onCancel?: () => void;
    onFocus?: () => void;
}>) {
    const listening = props.status === 'listening';
    const starting = props.status === 'starting';
    const transcribing = props.status === 'transcribing';
    const cancelable = transcribing && props.onCancel !== undefined;
    const label = transcribing
        ? t(cancelable ? 'common.cancel' : 'voiceAssistant.transcribing')
        : starting
            ? t('common.loading')
        : listening
            ? t(props.cancelsListening ? 'common.cancel' : 'voiceAssistant.endDictation')
            : t('voiceAssistant.startDictation');

    return (
        <IconButton
            testID={props.testID ?? 'agent-input-dictation'}
            // Chrome ink at rest (owner 11-10); full ink while listening, as the selected control.
            icon={<ChromeGlyph name={listening || cancelable ? 'microphone-slash' : 'microphone'} size={16} active={listening} />}
            accessibilityLabel={label}
            tooltip={props.status === 'idle' ? t('voicePresence.dictate') : label}
            tooltipPlacement="bottom"
            variant="plain"
            tone={listening ? 'primary' : 'default'}
            selected={listening}
            busy={starting}
            size={DICTATION_VISUAL_SIZE}
            interactiveTargetEdgesPx={AGENT_INPUT_FIELD_ACCESSORY_EDGES_PX}
            disabled={props.disabled === true || (transcribing && !cancelable)}
            onPress={cancelable ? props.onCancel : props.onPress}
            onFocusChange={(focused) => { if (focused) props.onFocus?.(); }}
        />
    );
}
