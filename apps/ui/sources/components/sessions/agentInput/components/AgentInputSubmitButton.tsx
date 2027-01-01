import { Image } from 'expo-image';
import * as React from 'react';
import { Platform, View } from 'react-native';
import Animated, { LinearTransition, ReduceMotion } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Shaker, type ShakeInstance } from '@/components/ui/feedback/Shaker';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import type { VoiceDictationSnapshot } from '@/voice/dictation/VoiceDictationController';
import { Icon } from '@/components/ui/icons/Icon';
import { DeferredAnchoredTooltip } from '@/components/ui/overlays/DeferredAnchoredTooltip';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { AgentInputSendIntentOptions, AgentInputSendMenuItem } from '../agentInputSendOptions';
import type { Theme } from '@/theme';

import { readArmedRouteContinuationLabel, resolveArmedSubmitPresentation, type ArmedRouteContinuation } from './agentContinuationSubmitPresentation';
import { AGENT_INPUT_SEND_LEADING_GAP_PX } from './agentInputChromeStyles';

/** The composer's Stop control, shared with the rail chip (`createAbortActionButton`). */
const STOP_TEST_ID = 'agent-input-abort';

/**
 * How far the submit control's hit area may reach above and below it. Stacked, Send sits above Voice
 * with a 1 to 2 px gap, so its reach below is 0 (Voice reaches that gap itself) and above it has the
 * composer's free space. The shape wrapper has to clip while it resizes, and a clip would eat that
 * reach, so the wrapper pads by exactly this amount and cancels it with equal negative margins: the
 * clip box is as tall as the reach, the layout is as tall as the control.
 */
const SUBMIT_HIT_REACH = { top: 6, bottom: 0, left: 0, right: 0 } as const;

/** The armed button's own box gives way to its clip so the label truncates (RoundButton's pressable is flexShrink 0). */
const ARMED_SUBMIT_SHRINKABLE_STYLE = { flexShrink: 1, minWidth: 0 } as const;
/** A named Send alone on its row (a phone) takes the row's width. */
const SUBMIT_FILLS_ROW_STYLE = { flexGrow: 1, flexShrink: 1, minWidth: 0 } as const;

const stylesheet = StyleSheet.create(() => ({
    shapeClip: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-start',
        overflow: 'hidden',
        // Gives way with the cluster so an armed label ellipsizes instead of overflowing
        // onto the chip rail; the circular send is fixed-width and never shrinks.
        flexShrink: 1,
        minWidth: 0,
        marginLeft: AGENT_INPUT_SEND_LEADING_GAP_PX,
        marginRight: 8,
        paddingTop: SUBMIT_HIT_REACH.top,
        paddingBottom: SUBMIT_HIT_REACH.bottom,
        marginTop: -SUBMIT_HIT_REACH.top,
        marginBottom: -SUBMIT_HIT_REACH.bottom,
    },
    // Filling its row, the button stands the same distance from both of the card's edges.
    shapeClipFillsRow: {
        flexGrow: 1,
        marginLeft: 8,
    },
}));

/**
 * A box that travels to its content's size instead of jumping to it.
 *
 * The send control has two shapes — a circular send, and the armed
 * "Continue with {Agent}" button that hugs its logo and label — and swapping
 * between them is a change of several pixels to nearly two hundred. Snapping
 * reads as a glitch; this travels, on the app's own standard curve, so the change
 * reads as the control becoming something else.
 *
 * The wrapper is plain content-sized layout, and the travel is a Reanimated
 * layout transition over it. It is deliberately NOT the obvious shape — measure
 * the content, then animate a `width`/`height` towards it — because that shape
 * contains a loop the browser hides:
 *
 *   the content is laid out inside the very box being animated, so a single-line
 *   label can only be as wide as the width the box currently has; each frame
 *   therefore measured a little wider, re-targeted the animation just ahead of
 *   where it had reached, and the target chased the value.
 *
 * Measured on iOS (iPhone 17 Pro, iOS 26.3, debug bundle) against the equivalent
 * remote-dev build: ~1.13s of visible steps instead of the intended ~0.27s — the
 * reported "very saccaded and slow". `flexShrink: 0` does not prevent it, and
 * neither does taking the content out of flow: `position: 'absolute'` still
 * measured 162 → 213 and climbing, one report per frame. Web never showed it,
 * because there a non-shrinking child with single-line text keeps its max-content
 * width, so the measurement was stable and the same code ran cleanly.
 *
 * A layout transition has no measurement to feed back: the wrapper is laid out at
 * its natural size once and Reanimated interpolates the frame. Measured the same
 * way afterwards: ~0.13s, monotonic.
 *
 * Under reduced motion the control still becomes the other shape — that is the
 * fact it carries — and only the travel is removed. `ReduceMotion.Never` keeps
 * that decision here rather than letting the library read the device setting a
 * second time and disagree with the app's own preference.
 */
function AgentInputSubmitShape(props: Readonly<{ fillsRow?: boolean; children: React.ReactNode }>) {
    const styles = stylesheet;
    const reducedMotion = useReducedMotionPreference();
    const layout = React.useMemo(() => {
        if (reducedMotion) return undefined;
        return LinearTransition
            .duration(reanimatedMotionTokens.durationMs.base)
            .easing(reanimatedMotionTokens.layoutEasing.standard)
            .reduceMotion(ReduceMotion.Never);
    }, [reducedMotion]);

    return (
        <Animated.View layout={layout} style={props.fillsRow ? [styles.shapeClip, styles.shapeClipFillsRow] : styles.shapeClip}>
            {props.children}
        </Animated.View>
    );
}

export const AgentInputSubmitButton = React.memo(function AgentInputSubmitButton(props: Readonly<{
    testID: string;
    /** Resolved appearance for static composer previews; live inputs use the current theme. */
    appearance?: Theme;
    sessionId?: string;
    submitAccessibilityLabel?: string;
    submitTooltipLabel?: string;
    submitDisabledReason?: string;
    submitLabel?: string;
    /** The composer gave a named Send its own row (a phone): it takes the row's width. */
    fillsRow?: boolean;
    disabled: boolean;
    isSending?: boolean;
    isStopping?: boolean;
    hasSendableContent: boolean;
    /**
     * The composer placed its one Stop on this button (`resolveComposerStopPlacement` → `trailing`).
     * The composer decides; the button only renders it, so the rail's stop chip and this button
     * can never both be Stop.
     */
    holdsStop?: boolean;
    /** Shakes the disc when a Stop from this button fails, as the rail chip does. */
    stopShakerRef?: React.Ref<ShakeInstance>;
    dictationPressHandler?: (() => void) | undefined;
    dictationAvailable?: boolean;
    dictationCancelsListening?: boolean;
    dictationStatus: VoiceDictationSnapshot['status'];
    /**
     * The Agent the in-session picker has armed, or null for an ordinary send.
     *
     * Pressing send with a target armed does not only send: it stops the current
     * runtime and continues this Session with that Agent. The control therefore
     * says so, at the moment of consequence.
     */
    armedContinuationTarget?: Readonly<{ agentId: string; label: string }> | null;
    /**
     * A route or model change for the running Agent, armed for the next message.
     * The prompt owner applies a model change; another source may require restart.
     */
    armedRouteContinuation?: ArmedRouteContinuation | null;
    /**
     * Cancels the armed route/model change (D15) and keeps the one the Session runs on. Shown beside
     * the send control for as long as a route is armed, whichever shape the control has.
     */
    onUnarmRoute?: (() => void) | null;
    unarmRoutePending?: boolean;
    /** Exact selected picker mark for an external/machine-qualified target. */
    armedContinuationIdentityMark?: React.ReactNode;
    onSend: (options?: AgentInputSendIntentOptions) => void;
    onPrimarySend?: () => void;
    sendMenuItems?: readonly AgentInputSendMenuItem[];
    onStop?: () => void;
}>) {
    const { theme: currentTheme } = useUnistyles();
    const theme = props.appearance ?? currentTheme;
    const dictationActive = props.dictationStatus !== 'idle';
    const hasSendIntent = props.hasSendableContent || props.armedContinuationTarget != null
        || (props.armedRouteContinuation != null && props.holdsStop !== true);
    const sendMenuAnchorRef = React.useRef<View>(null);
    const [sendMenuOpen, setSendMenuOpen] = React.useState(false);
    const sendMenuEnabled = props.hasSendableContent && !props.disabled && !props.isSending
        && !dictationActive && !props.armedContinuationTarget
        && (!props.armedRouteContinuation || props.armedRouteContinuation.modelLabel !== undefined)
        && Boolean(props.sendMenuItems?.length);
    const openSendMenu = () => {
        if (!sendMenuEnabled) return;
        hapticsLight();
        setSendMenuOpen(true);
    };
    React.useEffect(() => { setSendMenuOpen(false); }, [props.sessionId, sendMenuEnabled]);
    const dictationTranscribing = props.dictationStatus === 'transcribing';
    const dictationStarting = props.dictationStatus === 'starting';
    // In-flight Dictation keeps the button so it can be ended; the composer never places Stop here then.
    const showStopWhenEmpty = props.holdsStop === true && !dictationActive;
    const showDictation = Boolean(props.dictationPressHandler)
        && (dictationActive || (!hasSendIntent && !showStopWhenEmpty));
    const emptyArmedRoute = props.armedRouteContinuation != null
        && props.armedContinuationTarget == null && !props.hasSendableContent;
    const disabled = props.disabled || (showDictation && props.dictationAvailable === false)
        || ((!hasSendIntent || emptyArmedRoute) && !showDictation && !showStopWhenEmpty);
    const disabledReason = disabled
        ? props.submitDisabledReason ?? (emptyArmedRoute ? t('agentInput.model.applyTimingNextMessage') : undefined)
        : undefined;

    // The armed switch only reaches the button while the button is actually a
    // send. Dictation and Stop are other actions, and labelling either
    // "Continue with {Agent}" would promise something that press does not do.
    // An Agent handoff can continue without text. A route change needs its first
    // input. Active dictation keeps its stop action until it finishes.
    // The composer's engine chip reads the SAME armed target and only skips this
    // narrowing, so the two cannot name different Agents.
    const canonicalIdentityMark = React.isValidElement<Record<string, unknown>>(
        props.armedContinuationIdentityMark,
    ) ? props.armedContinuationIdentityMark : null;
    const armed = resolveArmedSubmitPresentation({
        armedContinuationTarget: props.armedContinuationTarget,
        armedRouteContinuation: props.armedRouteContinuation,
        otherActionHoldsSubmit: showDictation || showStopWhenEmpty,
        hasIdentityMark: canonicalIdentityMark !== null,
    });
    const armedContinuation = armed?.presentation ?? null;

    const submitPress = React.useCallback(() => {
        if (dictationTranscribing) return;
        hapticsLight();
        if (dictationActive && showDictation) {
            props.dictationPressHandler?.();
        } else if (hasSendIntent) {
            (props.onPrimarySend ?? props.onSend)();
        } else if (showDictation) {
            props.dictationPressHandler?.();
        } else if (showStopWhenEmpty) {
            props.onStop?.();
        }
    }, [
        dictationActive,
        dictationTranscribing,
        props.dictationPressHandler,
        hasSendIntent,
        props.onSend,
        props.onPrimarySend,
        props.onStop,
        showDictation,
        showStopWhenEmpty,
    ]);

    // An armed Agent wins over a route change (its transition carries its own model), so the route's
    // cancel shows only while the route is what the next message applies.
    const unarmRoute = props.armedRouteContinuation && !props.armedContinuationTarget && props.onUnarmRoute ? (
        <IconButton
            testID="agent-input-route-unarm"
            iconName="x"
            variant="plain"
            size={28}
            iconSize={14}
            accessibilityLabel={t('session.agentContinuation.routeUnarm', { source: readArmedRouteContinuationLabel(props.armedRouteContinuation) })}
            tooltip={t('session.agentContinuation.routeUnarm', { source: readArmedRouteContinuationLabel(props.armedRouteContinuation) })}
            tooltipPlacement="top"
            disabled={props.unarmRoutePending === true}
            onPress={props.onUnarmRoute}
        />
    ) : null;

    const armedSubmitStyle = props.fillsRow ? SUBMIT_FILLS_ROW_STYLE : ARMED_SUBMIT_SHRINKABLE_STYLE;
    let armedSubmit: React.ReactNode = null;
    if (armedContinuation || (props.submitLabel && !showDictation && !showStopWhenEmpty)) {
        const canonicalMark = armed?.kind === 'agent' && canonicalIdentityMark
            ? React.cloneElement(canonicalIdentityMark, {
                size: armed.presentation.markSize,
                testID: 'agent-input-continuation-submit-logo',
            })
            : undefined;
        const mark = canonicalMark ?? (armedContinuation?.markAgentId ? (
            // The same mark the Agent rail used to offer this target, at the
            // registry's own optical size and tinted by the button's token, so
            // it reads at the weight the reader just saw.
            <AgentIcon
                agentId={armedContinuation.markAgentId}
                size={armedContinuation.markSize}
                color={theme.colors.button.primary.tint}
            />
        ) : undefined);
        armedSubmit = (
            <AgentInputSubmitShape fillsRow={props.fillsRow}>
                {unarmRoute}
                <RoundButton
                    themeSurface={{ surface: 'composer', part: 'send' }}
                    testID={props.testID}
                    size="small"
                    // "Continue with [mark]". Pressing this does not only send — it
                    // continues the Session with another Agent — so the control says
                    // so on its face rather than only in a popover the reader has
                    // dismissed. The Agent's identity is carried once, by the mark
                    // standing where the sentence names it, which keeps the control
                    // from growing to the width of the longest name in the catalog.
                    title={props.submitLabel ?? armedContinuation?.label ?? ''}
                    // The full sentence, always in words: this press commits an Agent
                    // switch, and a glyph reads as nothing to a screen reader.
                    accessibilityLabel={props.submitLabel ?? armedContinuation?.accessibilityLabel}
                    style={armedSubmitStyle}
                    leading={armedContinuation?.markPlacement === 'leading' ? mark : undefined}
                    trailing={armedContinuation?.markPlacement === 'trailing' ? mark : undefined}
                    loading={props.isSending}
                    disabled={disabled}
                    disabledReason={disabledReason}
                    onPress={submitPress}
                    onLongPress={sendMenuEnabled ? openSendMenu : undefined}
                    accessibilityHint={sendMenuEnabled ? t('agentInput.sendOptions.hint') : undefined}
                    expanded={sendMenuEnabled ? sendMenuOpen : undefined}
                    accessibilityActions={sendMenuEnabled ? [{ name: 'longpress', label: t('agentInput.sendOptions.title') }] : undefined}
                    onAccessibilityAction={sendMenuEnabled ? (event) => {
                        if (event.nativeEvent.actionName === 'longpress') openSendMenu();
                    } : undefined}
                />
                {props.submitLabel && Platform.OS === 'web' && sendMenuEnabled ? (
                    <IconButton testID="agent-input-send-options" iconName="caret-down" variant="plain" size={28} iconSize={14}
                        accessibilityLabel={t('agentInput.sendOptions.title')} onPress={openSendMenu} />
                ) : null}
            </AgentInputSubmitShape>
        );
    }

    if (armedSubmit && !sendMenuEnabled) return armedSubmit;
    const tooltipLabel = disabledReason ?? (sendMenuEnabled
        ? (props.sendMenuItems ?? []).filter(item => item.options).map(item => item.shortcut ? `${item.title} (${item.shortcut})` : item.title).join('\n')
        : hasSendIntent ? props.submitTooltipLabel : undefined);

    return (
        <View
            ref={sendMenuAnchorRef}
            collapsable={false}
            style={armedSubmit ? armedSubmitStyle : undefined}
            {...(Platform.OS === 'web' && sendMenuEnabled ? {
                onContextMenu: (event: React.MouseEvent) => {
                    event.preventDefault();
                    openSendMenu();
                },
                onKeyDown: (event: React.KeyboardEvent) => {
                    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10') && !(event.altKey && event.key === 'ArrowDown')) return;
                    event.preventDefault();
                    event.stopPropagation();
                    openSendMenu();
                },
            } : {})}
        >
          {armedSubmit ?? <AgentInputSubmitShape>
        {unarmRoute}
        <Shaker ref={props.stopShakerRef}>
        <PrimaryCircleIconButton
            themeSurface={{ surface: 'composer', part: 'send' }}
            appearance={props.appearance}
            // The Stop keeps its one id wherever the composer places it (device flows tap it).
            testID={showStopWhenEmpty && !props.hasSendableContent && !showDictation ? STOP_TEST_ID : props.testID}
            active={!disabled && (props.hasSendableContent || props.isSending || showDictation || showStopWhenEmpty)}
            loading={props.isSending || dictationStarting || dictationTranscribing || (showStopWhenEmpty && props.isStopping)}
            disabled={disabled}
            disabledReason={disabledReason}
            preserveFocusOnPress={hasSendIntent}
            accessibilityLabel={
                dictationTranscribing
                    ? t('voiceAssistant.transcribing')
                    : dictationStarting && showDictation
                    ? t('common.loading')
                    : dictationActive && showDictation
                    ? t(props.dictationCancelsListening ? 'common.cancel' : 'voiceAssistant.endDictation')
                    : props.hasSendableContent
                    ? (props.submitAccessibilityLabel ?? (props.sessionId ? t('common.send') : t('newSession.title')))
                    : (
                        showDictation
                            ? t('voiceAssistant.startDictation')
                            : showStopWhenEmpty
                                ? t('agentInput.stopCodingTurn')
                            : (props.submitAccessibilityLabel ?? (props.sessionId ? t('common.send') : t('newSession.title')))
                    )
            }
            accessibilityHint={
                (!props.hasSendableContent && !showDictation && !showStopWhenEmpty)
                    ? t('session.inputPlaceholder')
                    : sendMenuEnabled ? t('agentInput.sendOptions.hint') : undefined
            }
            accessibilityState={{
                busy: dictationStarting || dictationTranscribing,
                disabled,
                ...(sendMenuEnabled ? { expanded: sendMenuOpen } : {}),
            }}
            hitReach={SUBMIT_HIT_REACH}
            onPress={submitPress}
                onLongPress={sendMenuEnabled ? openSendMenu : undefined}
            overlay={tooltipLabel ? ({ hovered, focused }) => (
                Platform.OS === 'web' && (hovered || focused) && !sendMenuOpen ? (
                    // Beneath the composer: above, it covered the permission and the other controls of a phone's rail.
                    <DeferredAnchoredTooltip hovered={hovered} focused={focused} activationKey={`${hovered}:${focused}`} anchorRef={sendMenuAnchorRef} placement="bottom"
                        label={tooltipLabel} />
                ) : null
            ) : undefined}
            accessibilityActions={sendMenuEnabled ? [{ name: 'longpress', label: t('agentInput.sendOptions.title') }] : undefined}
            onAccessibilityAction={sendMenuEnabled ? (event) => {
                if (event.nativeEvent.actionName === 'longpress') openSendMenu();
            } : undefined}
        >
            {(foreground: string) => props.dictationStatus === 'listening' && showDictation ? (
                <Icon name="stop-circle" size={20} color={foreground} />
            ) : props.hasSendableContent ? (
                <Icon name="arrow-up" size={16} color={foreground} />
            ) : showDictation ? (
                <Image
                    source={require('@/assets/images/icon-voice-white.png')}
                    style={{ width: 24, height: 24 }}
                    tintColor={foreground}
                />
            ) : showStopWhenEmpty ? (
                <Icon name="stop" size={16} weight="fill" color={foreground} />
            ) : (
                <Icon name="arrow-up" size={16} color={foreground} />
            )}
        </PrimaryCircleIconButton>
        </Shaker>
          </AgentInputSubmitShape>}
          {sendMenuOpen && sendMenuEnabled ? (
            <DropdownMenu
                open
                onOpenChange={setSendMenuOpen}
                popoverAnchorRef={sendMenuAnchorRef}
                placement="top"
                popoverAnchorAlign="end"
                matchTriggerWidth={false}
                closeOnSelect={false}
                items={(props.sendMenuItems ?? []).map((item) => ({
                    id: item.id,
                    shortcut: item.shortcut,
                    testID: `agent-input-send-option-${item.id}`,
                    title: item.title,
                    subtitle: item.subtitle,
                    disabled: item.options === undefined,
                }))}
                onSelect={(id) => {
                    const item = props.sendMenuItems?.find((candidate) => candidate.id === id);
                    if (!item?.options) return;
                    setSendMenuOpen(false);
                    props.onSend(item.options);
                }}
            />
          ) : null}
        </View>
    );
});
