import * as React from 'react';
import { View } from 'react-native';
import Animated, { FadeOut } from 'react-native-reanimated';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import {
    useVoiceAttemptControl,
    VOICE_ATTEMPT_IDLE_TARGET_DEFAULT,
    type VoiceAttemptControlProjection,
} from '@/components/voice/attempt/useVoiceAttemptControl';
import { VoiceHoldButton } from '@/components/voice/attempt/VoiceHoldButton';
import { useVoiceTransportAvailability } from '@/components/voice/attempt/useVoiceTransportAvailability';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { withShortcut } from '@/keyboard/withShortcut';
import { t } from '@/text';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useHostActivelyFocused } from '@/utils/runtime/useHostActivelyViewed';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { VoiceGlancePopover } from './VoiceGlancePopover';
import { VoiceMark, VoiceMarkArt } from './VoiceMark';
import { VoiceStatusLine } from './VoiceStatusLine';
import { VoiceTransport } from './VoiceTransport';
import { VoiceTargetIdentity } from './VoiceTargetIdentity';
import { useVoiceReadAloud, VoiceReadAloudGlyph, VoiceReadAloudStatus, VoiceReadAloudStop, type VoiceReadAloud } from './VoiceReadAloud';
import { presentsVoiceCallStatus } from './resolveVoicePresenceCaption';
import { resolveVoicePresenceReadAloud } from './resolveVoicePresenceReadAloud';
import { registerVoiceGlancePresentation, revealVoiceCompanionSection, useCloseVoiceGlanceWithCall } from './voiceCompanionSectionReveal';
import { useVoicePresenceContainer } from './useVoicePresenceContainer';
import { useVoicePresentedCall, VOICE_PRESENCE_EXIT_MS } from './useVoicePresentedCall';

import { VoiceTopBarAnatomy, VOICE_TOP_BAR_PILL_HEIGHT as PILL_HEIGHT, VOICE_TOP_BAR_TARGET_MAX_WIDTH } from './voicePresenceAnatomy';
const MARK_SIZE = 20;
const executePresentationAction = createFrontDoorUiActionExecutor();
/** The pill's own room in the title strip, so its frame shrinks with it. */
const PILL_FRAME_STYLE = { maxWidth: '100%', minWidth: 0, flexShrink: 1 } as const;

/**
 * The resting mic's hit area inside the 40 px title strip: sideways it keeps the strip's own reach, 6 px
 * above it stops at the window edge, and 4 of the 6 px under it are its own — the right rail's first
 * action below takes the other 2 (half of its 4 px action gap).
 */
const REST_TARGET_EDGES_PX = { leading: 8, trailing: 8, top: 6, bottom: 4 } as const;

/**
 * Voice in the desktop top bar (§4.3, lab R/A/C).
 *
 * At rest it is a quiet dot microphone at the trailing end of the title strip: one tap (or the
 * Voice shortcut) starts the preferred idle scope there. Starting grows the same anchor into the live pill —
 * mark · status · cell · time · Mute · End. Tap the mark to start or end, hold it to talk when
 * enabled, or use the label to open the Voice section anchored under the pill.
 *
 * The node is reserved by the title strip's trailing slot, and every control in it is outside the
 * window drag region.
 */
export const VoiceTopBarPresence = React.memo(function VoiceTopBarPresence(props: Readonly<{
    voice: VoiceAttemptControlProjection;
    /** Read-aloud outside a conversation grows the rest mic into its own pill: what Voice is doing, and Stop. */
    readAloud?: VoiceReadAloud;
    testID?: string;
}>): React.ReactElement | null {
    const { readAloud } = props;
    const [open, setOpen] = React.useState(false);
    const voice = useVoicePresentedCall(props.voice, open);
    const reduced = useReducedMotionPreference();
    const testID = props.testID ?? 'voice-top-bar';
    const shortcutLabel = useKeyboardShortcutLabel('voice.toggle');
    const holdEnabled = useLocalSetting('voiceHoldToTalkEnabled');
    const isActivelyFocused = useHostActivelyFocused();
    // A hold from rest starts the call. The mark stays under the finger with the call's status
    // beside it, and only then grows into the pill.
    const [holding, setHolding] = React.useState(false);
    // A reading is presented with its Stop whatever the call can do next; only the call's own pill
    // and the rest mic depend on Voice being available here.
    const reading = resolveVoicePresenceReadAloud(voice, readAloud);
    // One Voice section for rest, call and reading: it stays open, with its words, when the mark grows into the pill.
    const anchorRef = React.useRef<View | null>(null);
    const available = voice.availability !== 'unavailable';
    React.useLayoutEffect(() => available ? registerVoiceGlancePresentation((expanded) => {
        if (!expanded || !revealVoiceCompanionSection()) setOpen(expanded);
    }) : undefined, [available]);
    const callPresented = presentsVoiceCallStatus(voice);
    const close = React.useCallback(() => {
        fireAndForget(executePresentationAction('ui.voice_global.glance.close', {}), { tag: 'VoiceTopBar.glance.close' });
    }, []);
    useCloseVoiceGlanceWithCall(callPresented, React.useCallback(() => setOpen(false), []));
    const section = <VoiceGlancePopover open={available && open} anchorRef={anchorRef} placement="bottom" onRequestClose={close} />;
    if (reading?.alone) {
        return <>
            <VoiceTopBarAnatomy anchorRef={anchorRef} testID={`${testID}-read-aloud`}
                mark={<View style={stylesheet.readAloudMark}><VoiceReadAloudGlyph size="pill" /></View>}
                label={<VoiceReadAloudStatus phase={reading.readAloud.phase} size="pill" />}
                showDivider
                transport={<VoiceReadAloudStop readAloud={reading.readAloud} size="pill" testID={`${testID}-read-aloud-stop`} />}
            />
            {section}
        </>;
    }
    if (!available) return null;
    if (holding || !callPresented) {
        const holdHint = holdEnabled && voice.canHoldToTalk && voice.surfaceState !== 'connecting' ? t('voicePresence.holdToTalkHint') : null;
        return <>
            <View ref={anchorRef} collapsable={false} style={[stylesheet.rest, holding ? stylesheet.restHeld : null]}>
                {/* It grows away from the strip's trailing end, so the mark stays where the finger is. */}
                {holding && voice.live ? <VoiceStatusLine voice={voice} size="pill" testID={`${testID}-hold-status`} /> : null}
                <VoiceHoldButton
                    testID={`${testID}-rest`}
                    accessibilityLabel={voice.primaryActionLabel ?? t('voicePresence.talkWithVoice')}
                    accessibilityHint={[voice.primaryActionHint, holdHint].filter(Boolean).join(' ') || undefined}
                    // Starts Voice, or — before Voice is set up — opens its setup; the tooltip says which.
                    tooltip={[voice.primaryAction === 'start'
                        ? withShortcut(t('voicePresence.talkWithVoice'), shortcutLabel)
                        : voice.primaryActionLabel ?? t('voicePresence.talkWithVoice'), holdHint].filter(Boolean).join('\n')}
                    tooltipPlacement="bottom"
                    variant="plain"
                    size={PILL_HEIGHT}
                    interactiveTargetEdgesPx={REST_TARGET_EDGES_PX}
                    onPress={() => { void voice.onPrimaryAction(); }}
                    beginHoldToTalk={holdEnabled && voice.canHoldToTalk ? voice.beginHoldToTalk : undefined}
                    isActivelyFocused={isActivelyFocused}
                    onHoldChange={setHolding}
                    icon={holding ? <VoiceMark voice={voice} size={MARK_SIZE} /> : <VoiceMarkArt pose="mic" size={MARK_SIZE} />}
                />
            </View>
            {section}
        </>;
    }
    return <>
        <Animated.View exiting={reduced ? undefined : FadeOut.duration(VOICE_PRESENCE_EXIT_MS)} style={PILL_FRAME_STYLE}>
            <VoiceTopBarPill
                voice={voice}
                readAloud={readAloud}
                testID={testID}
                anchorRef={anchorRef}
                open={open}
                beginHoldToTalk={holdEnabled && voice.canHoldToTalk ? voice.beginHoldToTalk : undefined}
                isActivelyFocused={isActivelyFocused}
            />
        </Animated.View>
        {section}
    </>;
});

const VoiceTopBarPill = React.memo(function VoiceTopBarPill(props: Readonly<{
    voice: VoiceAttemptControlProjection;
    readAloud?: VoiceReadAloud;
    testID: string;
    anchorRef: React.RefObject<View | null>;
    open: boolean;
    beginHoldToTalk?: VoiceAttemptControlProjection['beginHoldToTalk'];
    isActivelyFocused: boolean;
}>) {
    const styles = stylesheet;
    const { voice, open } = props;
    const reading = resolveVoicePresenceReadAloud(voice, props.readAloud);
    // The label shows the Voice section: in the Companion when it is beside the work, otherwise
    // anchored under the pill. The mark handles the call's primary action and hold.
    const toggleOpen = React.useCallback(() => {
        fireAndForget(executePresentationAction(open ? 'ui.voice_global.glance.close' : 'ui.voice_global.glance.open', {}),
            { tag: 'VoiceTopBar.glance' });
    }, [open]);
    return (
        <VoiceTopBarAnatomy anchorRef={props.anchorRef} testID={props.testID}
            mark={<VoiceHoldButton
                testID={`${props.testID}-mark`}
                accessibilityLabel={voice.primaryActionLabel ?? t('voiceAssistant.endVoice')}
                accessibilityHint={[
                    voice.primaryActionHint,
                    props.beginHoldToTalk ? t('voicePresence.holdToTalkHint') : null,
                ].filter(Boolean).join(' ') || undefined}
                onPress={voice.onPrimaryAction}
                beginHoldToTalk={props.beginHoldToTalk}
                isActivelyFocused={props.isActivelyFocused}
                variant="plain"
                size={PILL_HEIGHT}
                // The label sits flush beside the mark, so the mark's hit area reaches only above and below it.
                interactiveTargetGapPx={0}
                icon={<VoiceMark voice={voice} size={MARK_SIZE} />}
            />}
            label={<HappierPressable
                testID={`${props.testID}-label`}
                accessibilityRole="button"
                accessibilityLabel={t('voicePresence.containerA11y', { status: voice.statusLabel })}
                accessibilityHint={t('voicePresence.showConversation')}
                expanded={open}
                onPress={toggleOpen}
                style={({ pressed }) => [styles.label, pressed ? styles.labelPressed : null]}
            >
                <View style={styles.labelRow}>
                    {reading
                        ? <VoiceReadAloudStatus phase={reading.readAloud.phase} size="pill" testID={`${props.testID}-read-aloud-status`} />
                        : <VoiceStatusLine voice={voice} size="pill" />}
                    {/* The admitted target stays named through its clean ended moment; global has none.
                        Its name is bounded so a long Session title never pushes the tab strip aside (lab A). */}
                    {voice.targetSessionAddress ? (
                        <View style={styles.target}>
                            <VoiceTargetIdentity address={voice.targetSessionAddress} size="pill" testID={`${props.testID}-target`} />
                        </View>
                    ) : null}
                </View>
            </HappierPressable>}
            showDivider={voice.canStop && !voice.recoveryAvailable}
            // While the glance is open it carries a failed attempt's remedies (Retry · Choose a machine · ×) beside
            // their reason, so the pill does not offer a second Retry and Dismiss under the same pointer.
            transport={open && !reading && (voice.recoveryAvailable || voice.canDismissFailedAttempt === true)
                ? null
                : <VoiceTransport voice={voice} readAloud={props.readAloud} size="pill" testID={`${props.testID}-transport`} />}
        />
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    rest: { flexDirection: 'row', alignItems: 'center', minWidth: 0, flexShrink: 1, borderRadius: PILL_HEIGHT / 2 },
    // The live pill's own surface, with its label on the leading side of the mark.
    restHeld: { gap: theme.space.s2, paddingLeft: theme.space.s8, backgroundColor: theme.colors.surface.selected },
    label: {
        height: PILL_HEIGHT,
        borderRadius: PILL_HEIGHT / 2,
        justifyContent: 'center',
        minWidth: 0,
        flexShrink: 1,
    },
    labelPressed: { opacity: 0.7 },
    // Shrinks with the pill so the caption gives way before it can run under the transport.
    labelRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0, flexShrink: 1 },
    target: { maxWidth: VOICE_TOP_BAR_TARGET_MAX_WIDTH, minWidth: 0, flexShrink: 1 },
    // The glyph stands in the mark's square, so the word starts where the live pill's label does.
    readAloudMark: { width: PILL_HEIGHT, height: PILL_HEIGHT, alignItems: 'center', justifyContent: 'center' },
}));

/**
 * The title strip's trailing Voice node in Top bar mode: the preferred scope when idle, the running
 * attempt mirrored otherwise. Renders nothing when this device chose the Island or the Orb, or when
 * Voice is off and no admitted reading is active.
 */
export function VoiceTopBarPresenceMount(): React.ReactElement | null {
    const { showControls } = useVoiceTransportAvailability();
    const container = useVoicePresenceContainer();
    const readAloud = useVoiceReadAloud();
    if ((!showControls && readAloud.phase === 'idle') || container !== 'top_bar') return null;
    return <VoiceTopBarPresenceRuntime readAloud={readAloud} />;
}

function VoiceTopBarPresenceRuntime(props: Readonly<{ readAloud: VoiceReadAloud }>): React.ReactElement | null {
    const voice = useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_DEFAULT);
    return <VoiceTopBarPresence voice={voice} readAloud={props.readAloud} />;
}
