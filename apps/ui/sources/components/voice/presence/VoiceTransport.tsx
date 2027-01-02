import * as React from 'react';
import type { VoiceTransportProps } from '@happier-dev/plugin-ui';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { t } from '@/text';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import { VoiceReadAloudStop, VoiceReadAloudStopPill, type VoiceReadAloud } from './VoiceReadAloud';
import { isVoiceEndedByPerson } from './useVoicePresentedCall';

/**
 * How large the transport is drawn, by the container that hosts it.
 *
 * `pill` — the desktop top-bar capsule: bare glyphs, End in the danger ink.
 * `island` — the floating capsule: round wells, End tinted.
 * `touch` — the retained external-plugin tier; its hit area, not its drawing, reaches the touch floor.
 * `glance` — the Voice glance (Companion and popovers): labelled pills, with the turn's own controls.
 * `sheet` — the phone sheet: the labelled pills share the row's full width.
 */
export type VoiceTransportSize = VoiceTransportProps['size'] | 'glance' | 'sheet';

/** The turn's own controls, beside Mute and End where the transport is labelled. */
export type VoiceTransportTurn = Readonly<{
    canBargeIn: boolean;
    onBargeIn: () => unknown;
    canCancelTurn: boolean;
    onCancelTurn: () => unknown;
}>;

/** `recovery` is the recovery capsule: level with the wells (lab `.tb`), primary fill, round ends. */
const GEOMETRY: Readonly<Record<VoiceTransportProps['size'], Readonly<{ size: number; icon: number; gap: number; recovery: number; recoveryFont: number }>>> = {
    pill: { size: 24, icon: 15, gap: 2, recovery: 22, recoveryFont: 12 },
    island: { size: 32, icon: 16, gap: 6, recovery: 32, recoveryFont: 12.5 },
    touch: { size: 34, icon: 18, gap: 8, recovery: 34, recoveryFont: 13.5 },
};

const LABELLED_GEOMETRY = {
    glance: { button: 'small', icon: 14 },
    sheet: { button: 'normal', icon: 18 },
} as const;
/** A glance icon well matches the small pills' height, so the row stays level. */
const GLANCE_WELL_SIZE = 26;

/**
 * The transport rule (§4.1, VE-03), decided once for every size: Mute never ends and End never mutes.
 * An admitted recovery (Retry while reconnecting, Allow microphone, Set up) takes Mute's place and End
 * stays; a failed attempt that can no longer be ended offers its recovery and its dismissal. The person's
 * own End offers no dismissal: its container leaves by itself (lab ST).
 * A call waiting on the person's Send carries it too, even at the compact sizes, and so does the Stop of a
 * reply being said: short words spoken over a reply are often missed, a tap never is.
 */
function resolveVoiceTransportControls(voice: VoiceAttemptControlProjection) {
    const recovery = voice.recoveryAvailable && voice.recoveryLabel ? voice.recoveryLabel : null;
    if (!voice.canStop) {
        const dismiss = voice.canDismissFailedAttempt === true ? voice.onDismissFailedAttempt
            : voice.ended && !isVoiceEndedByPerson(voice) ? voice.onDismissEnded : undefined;
        return { recovery, mute: false, send: false, end: false, dismiss };
    }
    return { recovery, mute: recovery === null, send: recovery === null && voice.awaitingSend === true, end: true, dismiss: undefined };
}

/**
 * Mute · End — always two separate controls, drawn at the size of the container that hosts them.
 * Every fact and every handler is the canonical projection's; the transport decides only how to
 * draw them. The labelled sizes name the turn's own controls (Send, Interrupt, Cancel reply); the
 * compact ones show one Stop while Voice speaks.
 */
export const VoiceTransport = React.memo(function VoiceTransport(props: Readonly<{
    voice: VoiceAttemptControlProjection;
    size: VoiceTransportSize;
    /** Read-aloud: its own Stop leads, beside (never instead of) the call's controls, so stopping the reading never ends the call. */
    readAloud?: VoiceReadAloud;
    /** Labelled sizes: Interrupt and Cancel reply, from the surface model. */
    turn?: VoiceTransportTurn;
    /** The host's header menu carries Dismiss (the Companion section's ⋯), so the row keeps the remedies. */
    dismissInHostMenu?: boolean;
    /** The host column is narrower than three labelled controls (the Companion): End steps down to its well. */
    narrow?: boolean;
    testID?: string;
}>): React.ReactElement | null {
    const { voice, size } = props;
    const testID = props.testID ?? 'voice-transport';
    if (size === 'glance' || size === 'sheet') {
        return <VoiceTransportLabelled voice={voice} size={size} readAloud={props.readAloud} turn={props.turn} dismissInHostMenu={props.dismissInHostMenu} narrow={props.narrow} testID={testID} />;
    }
    const controls = resolveVoiceTransportControls(voice);
    const readAloudStop = props.readAloud && props.readAloud.phase !== 'idle' && size !== 'touch'
        ? <VoiceReadAloudStop readAloud={props.readAloud} size={size} testID={`${testID}-read-aloud-stop`} />
        : null;
    const geometry = GEOMETRY[size];
    const filled = size !== 'pill';

    const recovery = controls.recovery
        ? (
            <RoundButton
                testID={`${testID}-recover`}
                size="mini"
                capsuleHeight={geometry.recovery}
                textStyle={{ fontSize: geometry.recoveryFont, lineHeight: Math.round(geometry.recoveryFont * 1.3) }}
                // One label (Allow · Retry · Set up), drawn and announced alike.
                title={controls.recovery}
                onPress={voice.onRecover}
            />
        )
        : null;
    const dismiss = controls.dismiss ? (
        <IconButton
            testID={`${testID}-dismiss`}
            iconName="x"
            accessibilityLabel={t('voicePresence.dismiss')}
            tooltip={t('voicePresence.dismiss')}
            size={geometry.size}
            iconSize={geometry.icon}
            {...(filled ? { fill: 'neutral' as const } : { variant: 'plain' as const })}
            interactiveTargetGapPx={geometry.gap}
            onPress={controls.dismiss}
        />
    ) : null;
    if (!controls.end) {
        if (!readAloudStop && !recovery && !dismiss) return null;
        return <View testID={testID} style={[styles.row, { gap: geometry.gap }]}>{readAloudStop}{recovery}{dismiss}</View>;
    }

    const muteLabel = voice.muted ? t('voiceSurface.a11y.unmute') : t('voiceSurface.a11y.mute');
    const endLabel = t('voiceAssistant.endVoice');
    const onStopReply = voice.surfaceState !== 'speaking' ? undefined
        : voice.canBargeIn ? voice.onBargeIn : voice.canCancelTurn ? voice.onCancelTurn : undefined;
    const stopReply = onStopReply ? (
        <IconButton
            testID={`${testID}-stop-reply`}
            iconName="stop"
            accessibilityLabel={t('common.stop')}
            tooltip={t('common.stop')}
            size={geometry.size}
            iconSize={geometry.icon}
            {...(filled ? { fill: 'neutral' as const } : { variant: 'plain' as const })}
            interactiveTargetGapPx={geometry.gap}
            onPress={() => { void onStopReply(); }}
        />
    ) : null;
    const sendLabel = voice.commitInputLabel;
    const send = controls.send && sendLabel && voice.onCommitInput ? (
        // The composer's own Send: one filled arrow, nearest the words that ask for it.
        <IconButton
            testID={`${testID}-send`}
            iconName="arrow-up"
            accessibilityLabel={sendLabel}
            tooltip={sendLabel}
            size={geometry.size}
            iconSize={geometry.icon}
            fill="primary"
            interactiveTargetGapPx={geometry.gap}
            onPress={voice.onCommitInput}
        />
    ) : null;

    return (
        <View testID={testID} style={[styles.row, { gap: geometry.gap }]}>
            {readAloudStop}
            {stopReply}
            {recovery}
            {send}
            {controls.mute ? (
                <IconButton
                    testID={`${testID}-mute`}
                    iconName={voice.muted ? 'microphone-slash' : 'microphone'}
                    accessibilityLabel={muteLabel}
                    tooltip={muteLabel}
                    size={geometry.size}
                    iconSize={geometry.icon}
                    {...(filled ? { fill: 'neutral' as const } : { variant: 'plain' as const })}
                    selected={voice.muted}
                    // Stays in place while the call is still opening, so nothing shifts when it lands.
                    disabled={!voice.canMute}
                    interactiveTargetGapPx={geometry.gap}
                    onPress={voice.onToggleMute}
                />
            ) : null}
            <IconButton
                testID={`${testID}-end`}
                iconName="phone-hang-up"
                accessibilityLabel={endLabel}
                tooltip={endLabel}
                // While a recovery leads, End steps back to a quiet well (lab STp) so the one action
                // that fixes the call is the one that stands out.
                tone={recovery ? 'default' : 'danger'}
                size={geometry.size}
                iconSize={geometry.icon}
                {...(filled ? { fill: recovery ? 'neutral' as const : 'danger' as const } : { variant: 'plain' as const })}
                interactiveTargetGapPx={geometry.gap}
                onPress={voice.onToggle}
            />
        </View>
    );
});

type LabelledControl = Readonly<{ title: string; display?: 'secondary' | 'destructive' }>;

/** The order in which a labelled row without room for its words steps Mute and End down to their named wells. */
const WELL_ORDER = { glance: ['end', 'mute'], sheet: ['mute', 'end'] } as const;

/**
 * The labelled transport (glance and sheet): the same rule as labelled pills, plus Send for buffered
 * input and the turn's Interrupt or Cancel reply. In the glance Mute keeps its word longest (a muted call's
 * Unmute is its one way back); in a narrow host a third control steps End down to its danger well (the
 * island's glyph), so the row stays one line. On the sheet every control shares the row's full width.
 * A language whose words need more than the row takes the same wells: a word is never cut.
 */
const VoiceTransportLabelled = React.memo(function VoiceTransportLabelled(props: Readonly<{
    voice: VoiceAttemptControlProjection;
    size: 'glance' | 'sheet';
    readAloud?: VoiceReadAloud;
    turn?: VoiceTransportTurn;
    dismissInHostMenu?: boolean;
    narrow?: boolean;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const { voice, turn, testID } = props;
    const sheet = props.size === 'sheet';
    const { button, icon } = LABELLED_GEOMETRY[props.size];
    const controls = resolveVoiceTransportControls(voice);
    const reading = props.readAloud !== undefined && props.readAloud.phase !== 'idle';
    const hasSend = voice.canCommitInput === true && Boolean(voice.commitInputLabel) && Boolean(voice.onCommitInput);
    const alternateLabel = controls.recovery !== null && voice.onAlternateRecovery ? voice.alternateRecoveryLabel ?? null : null;
    // Every control the row draws with its word, by its test id.
    const labels: Readonly<Record<string, LabelledControl | null>> = {
        'read-aloud-stop': reading ? { title: t('common.stop'), display: 'secondary' } : null,
        recover: controls.recovery !== null ? { title: controls.recovery } : null,
        'recover-alternate': alternateLabel !== null ? { title: alternateLabel, display: 'secondary' } : null,
        mute: controls.mute ? { title: voice.muted ? t('voicePresence.unmute') : t('voicePresence.mute'), display: 'secondary' } : null,
        send: hasSend && voice.commitInputLabel ? { title: voice.commitInputLabel, ...(voice.awaitingSend ? {} : { display: 'secondary' as const }) } : null,
        interrupt: turn?.canBargeIn ? { title: t('voicePresence.interrupt'), display: 'secondary' } : null,
        'cancel-reply': turn?.canCancelTurn && !turn.canBargeIn ? { title: t('common.stop'), display: 'secondary' } : null,
        end: controls.end ? { title: t('voicePresence.end'), display: 'destructive' } : null,
        // Beside a recovery the glance's Dismiss is already its well.
        dismiss: controls.dismiss && (sheet || controls.recovery === null) ? { title: t('voicePresence.dismiss'), display: 'secondary' } : null,
    };
    const labelled = Object.entries(labels).flatMap(([key, label]) => label ? [{ key, ...label }] : []);
    const [room, setRoom] = React.useState<number | null>(null);
    const [wordWidths, setWordWidths] = React.useState<Readonly<Record<string, number>>>({});
    const gap = sheet ? theme.space.s8 : theme.space.s6;
    const wellSize = sheet ? HAPPIER_PAGE_METRICS.controlHeightPx : GLANCE_WELL_SIZE;
    // The sheet shares its row three-up; a fourth control (the reading's Stop beside Mute, Send and End)
    // steps Mute down to its named well so the others keep their words.
    const wells = new Set<string>();
    if (sheet && labelled.length > 3) wells.add('mute');
    if (!sheet && props.narrow === true && labelled.length > 2) wells.add('end');
    const worded = labelled.filter(({ key }) => !wells.has(key));
    const overflows = () => room !== null && labelled.reduce((sum, { key }) => sum + (wells.has(key) ? wellSize : wordWidths[key] ?? 0),
        Math.max(0, labelled.length - 1) * gap) > room;
    for (const key of WELL_ORDER[props.size]) if (labels[key] && overflows()) wells.add(key);
    // Equal shares of the sheet's row, each at least as wide as its own word.
    const controlStyle = (key: string) => sheet ? [styles.sheetControl, { minWidth: wordWidths[key] ?? 0 }] : undefined;
    const glyph = (name: IconName, color: string = theme.colors.text.secondary) => <Icon name={name} size={icon} color={color} />;
    const secondary = (key: string, title: string, iconName: IconName, onPress: () => unknown, accessibilityLabel?: string) => (
        <RoundButton
            testID={`${testID}-${key}`}
            display="secondary"
            size={button}
            style={controlStyle(key)}
            title={title}
            accessibilityLabel={accessibilityLabel}
            onPress={() => { void onPress(); }}
            leading={glyph(iconName)}
        />
    );
    const muteLabel = voice.muted ? t('voiceSurface.a11y.unmute') : t('voiceSurface.a11y.mute');

    const recovery = controls.recovery ? (
        <RoundButton
            testID={`${testID}-recover`}
            size={button}
            style={controlStyle('recover')}
            title={controls.recovery}
            onPress={voice.onRecover}
            leading={voice.recoveryIcon ? glyph(voice.recoveryIcon, theme.colors.button.primary.tint) : undefined}
        />
    ) : null;
    // The cause's second remedy sits beside the leading one, quieter (lab ST: Retry · Choose a machine).
    const alternate = alternateLabel && voice.onAlternateRecovery
        ? secondary('recover-alternate', alternateLabel, voice.alternateRecoveryIcon ?? 'gear', voice.onAlternateRecovery)
        : null;
    const mute = !controls.mute ? null : wells.has('mute') ? (
        // The same icon-only Mute the island and pill draw: a labelled well with a tooltip.
        <IconButton
            testID={`${testID}-mute`}
            iconName={voice.muted ? 'microphone-slash' : 'microphone'}
            accessibilityLabel={muteLabel}
            tooltip={muteLabel}
            size={wellSize}
            iconSize={icon}
            selected={voice.muted}
            disabled={!voice.canMute}
            onPress={voice.onToggleMute}
        />
    ) : (
        <RoundButton
            testID={`${testID}-mute`}
            display="secondary"
            size={button}
            style={controlStyle('mute')}
            disabled={!voice.canMute}
            title={voice.muted ? t('voicePresence.unmute') : t('voicePresence.mute')}
            accessibilityLabel={muteLabel}
            onPress={voice.onToggleMute}
            leading={glyph(voice.muted ? 'microphone-slash' : 'microphone')}
        />
    );
    // While the call is waiting on it, Send is the one filled control of the row.
    const send = hasSend && voice.commitInputLabel && voice.onCommitInput
        ? voice.awaitingSend ? (
            <RoundButton
                testID={`${testID}-send`}
                size={button}
                style={controlStyle('send')}
                title={voice.commitInputLabel}
                onPress={voice.onCommitInput}
                leading={glyph('arrow-up', theme.colors.button.primary.tint)}
            />
        ) : secondary('send', voice.commitInputLabel, 'arrow-up', voice.onCommitInput)
        : null;
    // Stop reading keeps the sheet's row three-up beside Mute and End.
    const readAloudStop = props.readAloud && props.readAloud.phase !== 'idle'
        ? <VoiceReadAloudStopPill readAloud={props.readAloud} size={button} iconSize={icon} style={controlStyle('read-aloud-stop')} testID={`${testID}-read-aloud-stop`} />
        : null;
    const interrupt = turn?.canBargeIn ? secondary('interrupt', t('voicePresence.interrupt'), 'hand', turn.onBargeIn) : null;
    // A reply can be cancelled without ending the call (thinking, or speaking without barge-in).
    const cancelReply = turn?.canCancelTurn && !turn.canBargeIn
        // It ends the reply and whatever Voice is doing in a shared window, so it is the one Stop.
        ? secondary('cancel-reply', t('common.stop'), 'stop', turn.onCancelTurn)
        : null;
    // In the glance End stands at the row's far edge, apart from Mute (lab `.vo-ctl .grow`); the sheet shares its width.
    const end = !controls.end ? null : wells.has('end') ? (
        <IconButton
            testID={`${testID}-end`}
            iconName="phone-hang-up"
            accessibilityLabel={t('voiceAssistant.endVoice')}
            tooltip={t('voicePresence.end')}
            tone="danger"
            fill="danger"
            size={wellSize}
            iconSize={icon}
            onPress={voice.onToggle}
        />
    ) : (
        <RoundButton
            testID={`${testID}-end`}
            display="destructive"
            size={button}
            style={controlStyle('end')}
            title={t('voicePresence.end')}
            accessibilityLabel={t('voiceAssistant.endVoice')}
            onPress={voice.onToggle}
            leading={<Icon name="phone-hang-up" size={icon} color={theme.colors.state.danger.foreground} weight="fill" />}
        />
    );
    // Beside a recovery (and its alternate) the glance's Dismiss is the quiet named well, so the remedies keep
    // one row (lab ST: Retry · Choose a machine); alone it keeps its word. In the Companion the section's ⋯
    // menu carries it, as it does after a clean end.
    const dismiss = !controls.dismiss || (props.dismissInHostMenu && controls.recovery !== null) ? null : !sheet && controls.recovery !== null ? (
        <IconButton
            testID={`${testID}-dismiss`}
            iconName="x"
            accessibilityLabel={t('voicePresence.dismiss')}
            tooltip={t('voicePresence.dismiss')}
            size={GLANCE_WELL_SIZE}
            iconSize={icon}
            onPress={controls.dismiss}
        />
    ) : secondary('dismiss', t('voicePresence.dismiss'), 'x', controls.dismiss);
    return (
        <View testID={testID} style={[styles.labelled, sheet ? styles.labelledSheet : null]} onLayout={(event: LayoutChangeEvent) => setRoom(event.nativeEvent.layout.width)}>
            {/* The same buttons at their words' own width: never seen, reached or read out. */}
            <View style={styles.wordsClip} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <View style={styles.wordsStage}>
                    {worded.map(({ key, title, display }) => (
                        <View key={key} onLayout={(event: LayoutChangeEvent) => {
                            // Layout reports whole pixels: a word needs one more than its measured width not to be cut.
                            const width = Math.ceil(event.nativeEvent.layout.width) + 1;
                            setWordWidths((current) => current[key] === width ? current : { ...current, [key]: width });
                        }}>
                            <RoundButton disabled size={button} display={display} title={title} leading={<View style={{ width: icon, height: icon }} />} />
                        </View>
                    ))}
                </View>
            </View>
            {readAloudStop}
            {recovery}
            {alternate}
            {mute}
            {send}
            {interrupt}
            {cancelReply}
            {end && !sheet ? <View style={styles.endEdge}>{end}</View> : end}
            {dismiss}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
    },
    // A narrow host steps End down so the usual row stays one line; an unusually long row still wraps rather than clipping.
    labelled: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    labelledSheet: { gap: theme.space.s8 },
    endEdge: { marginLeft: 'auto' },
    // Lab `.vo-sheet .vo-cb`: on the sheet the row's controls share its full width.
    sheetControl: { flex: 1 },
    wordsClip: { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'hidden', opacity: 0, pointerEvents: 'none' },
    wordsStage: { position: 'absolute', left: 0, top: 0, width: 10000, flexDirection: 'row', alignItems: 'flex-start' },
}));
