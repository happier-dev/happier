import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';

import { RoundButton, type RoundButtonDisplay } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text, TextInput } from '@/components/ui/text/Text';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { setDesktopActivityOverlayKeyboardWanted } from '../../runtime/desktopActivityOverlayBridge';
import { useDesktopActivityOverlayCardActionState } from './DesktopActivityOverlayCardActionState';
import { DesktopActivityOverlayChip } from '../DesktopActivityOverlayChip';
import {
    createDesktopActivityOverlayFocusRingStyle,
    createDesktopActivityOverlayInteriorSurfaceStyle,
} from '../DesktopActivityOverlayChrome';
import type { DesktopActivityOverlayPressableInteractionState } from '../DesktopActivityOverlayPressableInteractionState';
import {
    isDesktopActivityOverlayDismissKey,
    readDesktopActivityOverlayEventKey,
    type DesktopActivityOverlayKeyEvent,
} from '../desktopActivityOverlayKeyboard';
import type { DesktopActivityOverlayVisualModeForTestID as DesktopActivityOverlayVisualMode } from '../shared/desktopActivityOverlaySelectors';
import type { DesktopActivityOverlayActionDescriptor, DesktopActivityOverlayActionHandler } from '../shared/desktopActivityOverlayUiModel';
import { readDesktopActivityOverlayActionFailureReason } from '../shared/readDesktopActivityOverlayActionFailureReason';
import {
    resolveDesktopActivityOverlayCardActionInstanceTestID,
    resolveDesktopActivityOverlayCardActionKindTestID,
} from '../shared/desktopActivityOverlaySelectors.mjs';

/**
 * The shared button variants on the tinted ask (owner ruling 13: every choice must read as a button):
 * the one primary action is the filled button, and every other choice, Deny and the quiet Always allow
 * alike, is the bordered one at full ink (a dimmed label read as disabled). The quiet choice leads the
 * row, so the decision still ends on the primary.
 */
function resolveActionDisplay(tone: DesktopActivityOverlayActionDescriptor['tone'], quietPrimary: boolean): RoundButtonDisplay {
    return tone === 'primary' && !quietPrimary ? 'default' : 'secondary';
}

/** The island's controls are pills at the small control height, one family with the choice chips. */
const ACTION_CAPSULE_HEIGHT = PAGE_LIST_METRICS.smallControlHeightPx;

/** Reading order ends on the decision: quiet text, then the alternatives, then the one primary (lab `.nt-acts`). */
function rankActionTone(tone: DesktopActivityOverlayActionDescriptor['tone']): number {
    return tone === 'quiet' ? 0 : tone === 'primary' ? 2 : 1;
}

/** Hands the shared button's focus handle to the island's initial-focus ref (the route only calls `focus()`). */
function bindInitialFocusRef(ref: React.Ref<View> | undefined, node: { focus: () => void } | null): void {
    const target = node as unknown as View | null;
    if (typeof ref === 'function') ref(target);
    else if (ref) (ref as React.MutableRefObject<View | null>).current = target;
}

/**
 * A card's actions. A permission's `decision` reads quiet text, then the alternatives, then the one
 * primary, at the card's trailing edge (lab `.nt-acts`). A question's `choices` are equal answers:
 * compact chips that wrap from the leading edge in the asker's order, with a free answer ("Other")
 * that opens its own field only when chosen.
 */
export function DesktopActivityOverlayCardActions(props: Readonly<{
    visualMode: DesktopActivityOverlayVisualMode;
    cardId: string;
    stateKey: string;
    actions: readonly DesktopActivityOverlayActionDescriptor[];
    layout?: 'decision' | 'choices';
    /** Another ask leads the open list: the primary stands bordered, so one filled button remains in view. */
    quietPrimary?: boolean;
    inlineQuestionText?: string | null;
    initialFocusActionId?: string | null;
    initialFocusRef?: React.Ref<View>;
    onAction?: DesktopActivityOverlayActionHandler;
    onDismissKey?: () => void;
}>): React.ReactElement | null {
    // Keep the choices until the addressed action succeeds; failures remain retryable in place.
    const { state, update } = useDesktopActivityOverlayCardActionState(props.stateKey);
    const { answer, failure, sending } = state;
    const answerWith = React.useCallback(async (action: DesktopActivityOverlayActionDescriptor, label: string) => {
        // From the press the ask no longer waits on the person: the wait stops and the other choices step back.
        update({ failure: null, sending: { actionId: action.id, atMs: Date.now() } });
        const outcome = await props.onAction?.(action);
        if (outcome?.ok) update({ answer: { label, choiceKind: action.choiceKind ?? null }, failure: null });
        else update({ sending: null, ...(outcome ? { failure: { action, label, errorCode: outcome.errorCode } } : {}) });
    }, [props.onAction, update]);
    if (props.actions.length === 0) {
        return null;
    }
    if (answer !== null) {
        // The choices give way to the check with one short fade (reduced motion: at once).
        return (
            <WordCrossFade wordKey="answered">
                <DesktopActivityOverlayAnswered cardId={props.cardId} label={answer.label} choiceKind={answer.choiceKind} />
            </WordCrossFade>
        );
    }
    const controls = props.layout === 'choices' ? (
        <DesktopActivityOverlayChoiceActions {...props} state={state} update={update} onAnswer={answerWith} />
    ) : (
        <View style={styles.decision}>
            {[...props.actions].sort((left, right) => rankActionTone(left.tone) - rankActionTone(right.tone)).map((action) => (
                <View
                    key={action.id}
                    testID={resolveDesktopActivityOverlayCardActionKindTestID(action.id)}
                    // While one choice sends, the others step back (the island collapses its row to "Allowing…").
                    style={[styles.actionItem, sending && sending.actionId !== action.id ? styles.disabled : null]}
                >
                    <RoundButton
                        size="small"
                        capsuleHeight={ACTION_CAPSULE_HEIGHT}
                        display={resolveActionDisplay(action.tone, props.quietPrimary === true)}
                        title={action.label}
                        accessibilityLabel={action.accessibilityLabel ?? action.label}
                        testID={resolveDesktopActivityOverlayCardActionInstanceTestID(props.cardId, action.id)}
                        controlRef={action.id === props.initialFocusActionId && props.initialFocusRef
                            ? (node) => bindInitialFocusRef(props.initialFocusRef, node)
                            : undefined}
                        // The shared pending lifecycle: the pressed choice shows the system spinner while it sends.
                        action={() => answerWith(action, action.label)}
                    />
                </View>
            ))}
        </View>
    );
    return (
        <WordCrossFade wordKey="choices">
            {controls}
            {failure ? (
                <SurfaceFreshnessLine
                    tone="warning"
                    reason={readDesktopActivityOverlayActionFailureReason(failure.errorCode, t('errors.operationFailed'))}
                    action={{ label: t('common.retry'), testID: `desktop-activity-overlay-card-retry-${props.cardId}`,
                        onPress: () => void answerWith(failure.action, failure.label) }}
                />
            ) : null}
        </WordCrossFade>
    );
}

/**
 * What was answered, where the choices stood, in ink (Quiet forms keep glyphs ink): a permission says its outcome as
 * the island does ("Allowed once", "Always allowed here", "Denied"), with a cross for a refusal so the glyph never
 * says the opposite of the words. Any other answer keeps its own words beside a check.
 */
function DesktopActivityOverlayAnswered(props: Readonly<{
    cardId: string;
    label: string;
    choiceKind: DesktopActivityOverlayActionDescriptor['choiceKind'] | null;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const refused = props.choiceKind === 'deny' || props.choiceKind === 'stop';
    const words = refused ? t('settingsNotifications.activitySurfaces.items.outcomeDenied')
        : props.choiceKind === 'approve' ? t('settingsNotifications.activitySurfaces.items.outcomeAllowedOnce')
            : props.choiceKind === 'approve_for_session' ? t('settingsNotifications.activitySurfaces.items.outcomeAlwaysAllowed')
                : props.label;
    const testID = `desktop-activity-overlay-card-answered-${props.cardId}`;
    return (
        <View testID={testID} style={styles.answered}>
            <Icon testID={`${testID}-glyph`} name={refused ? 'x' : 'check'} size={ANSWERED_GLYPH_SIZE} color={theme.colors.text.primary} />
            <Text variant="body" numberOfLines={1} style={styles.answeredText}>{words}</Text>
        </View>
    );
}

function DesktopActivityOverlayChoiceActions(props: React.ComponentProps<typeof DesktopActivityOverlayCardActions> & Readonly<{
    state: ReturnType<typeof useDesktopActivityOverlayCardActionState>['state'];
    update: ReturnType<typeof useDesktopActivityOverlayCardActionState>['update'];
    onAnswer: (action: DesktopActivityOverlayActionDescriptor, label: string) => void;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { freeAnswerOpen, freeAnswer } = props.state;
    const freeAnswerRef = React.useRef(freeAnswer);
    const freeAction = props.actions.find((action) => action.inputKind === 'inline_text') ?? null;
    const questionText = props.inlineQuestionText?.trim() ?? '';
    const canSendFreeAnswer = freeAnswer.trim().length > 0 && questionText.length > 0;
    const sendFreeAnswer = () => {
        const answer = freeAnswerRef.current.trim();
        if (!freeAction || !answer || !questionText) return;
        props.onAnswer({
            ...freeAction,
            data: { ...(freeAction.data ?? {}), answers: [{ question: questionText, answer }] },
        }, answer);
    };

    return (
        <View style={styles.choices}>
            <View style={styles.choiceRow}>
                {props.actions.map((action) => (
                    <View
                        key={action.id}
                        testID={resolveDesktopActivityOverlayCardActionKindTestID(action.id)}
                        style={styles.choiceItem}
                    >
                        <DesktopActivityOverlayChip
                            role="choice"
                            label={action.label}
                            accessibilityLabel={action.accessibilityLabel ?? action.label}
                            testID={resolveDesktopActivityOverlayCardActionInstanceTestID(props.cardId, action.id)}
                            controlRef={action.id === props.initialFocusActionId && props.initialFocusRef
                                ? (node) => bindInitialFocusRef(props.initialFocusRef, node as { focus: () => void } | null)
                                : undefined}
                            onPress={() => {
                                if (action.inputKind === 'inline_text') {
                                    // Opening the field is going to type: the island takes the keyboard for it.
                                    if (!freeAnswerOpen) fireAndForget(setDesktopActivityOverlayKeyboardWanted(true), { tag: 'DesktopActivityOverlayCardActions.keyboard' });
                                    props.update({ freeAnswerOpen: !freeAnswerOpen });
                                } else props.onAnswer(action, action.label);
                            }}
                        />
                    </View>
                ))}
            </View>
            {freeAction && freeAnswerOpen ? (
                <View style={styles.freeAnswer}>
                    <TextInput
                        testID={`desktop-activity-overlay-question-other-input-${props.cardId}`}
                        accessibilityLabel={freeAction.label}
                        autoFocus
                        placeholder={t('tools.askUserQuestion.otherPlaceholder')}
                        value={freeAnswer}
                        onChangeText={(value) => {
                            freeAnswerRef.current = value;
                            props.update({ freeAnswer: value });
                        }}
                        onSubmitEditing={sendFreeAnswer}
                        returnKeyType="send"
                        // react-native-web's TextInput owns key propagation, so Escape cannot reach the
                        // expanded shell. Forward an empty answer to the route's dismissal owner; keep a
                        // typed one in place.
                        onKeyPress={(event: DesktopActivityOverlayKeyEvent) => {
                            if (!isDesktopActivityOverlayDismissKey(readDesktopActivityOverlayEventKey(event))) return;
                            if (freeAnswerRef.current.trim()) return;
                            props.onDismissKey?.();
                        }}
                        placeholderTextColor={theme.colors.text.tertiary}
                        style={[
                            styles.freeAnswerInput,
                            createDesktopActivityOverlayInteriorSurfaceStyle(theme, {
                                visualMode: props.visualMode,
                                kind: 'field',
                            }),
                        ]}
                    />
                    <Pressable
                        testID={`desktop-activity-overlay-question-other-send-${props.cardId}`}
                        accessibilityRole="button"
                        accessibilityLabel={t('tools.askUserQuestion.submit')}
                        disabled={!canSendFreeAnswer}
                        onPress={sendFreeAnswer}
                        style={(state) => [
                            createDesktopActivityOverlayInteriorSurfaceStyle(theme, { visualMode: props.visualMode, kind: 'badge' }),
                            styles.freeAnswerSend,
                            !canSendFreeAnswer ? styles.disabled : null,
                            createDesktopActivityOverlayFocusRingStyle(theme, (state as DesktopActivityOverlayPressableInteractionState).focused),
                        ]}
                    >
                        <Icon name="arrow-up" size={FREE_ANSWER_SEND_GLYPH_SIZE} color={theme.colors.text.primary} />
                    </Pressable>
                </View>
            ) : null}
        </View>
    );
}

/** The send glyph at the quiet inline-icon size, as in the quick reply field. */
const FREE_ANSWER_SEND_GLYPH_SIZE = 14;
/** The answered check, at the same quiet inline-icon size. */
const ANSWERED_GLYPH_SIZE = 14;

const styles = StyleSheet.create((theme) => ({
    // Compact actions at the card's trailing edge, each as wide as its words.
    decision: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        justifyContent: 'flex-end',
        gap: theme.space.s4,
    },
    actionItem: {
        flexShrink: 0,
    },
    choices: {
        gap: theme.space.s6,
    },
    // Answers wrap from the leading edge, under the question they answer.
    choiceRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'flex-start',
        gap: theme.space.s4,
    },
    choiceItem: {
        maxWidth: '100%',
    },
    freeAnswer: {
        position: 'relative',
    },
    freeAnswerInput: {
        ...Typography.variant('body'),
        color: theme.colors.text.primary,
        width: '100%',
        minWidth: 0,
        minHeight: theme.space.s32,
        paddingLeft: theme.space.s12,
        paddingRight: theme.space.s40,
        paddingVertical: theme.space.s6,
    },
    freeAnswerSend: {
        position: 'absolute',
        right: theme.space.s4,
        top: theme.space.s4,
        width: theme.space.s24,
        height: theme.space.s24,
        borderRadius: theme.space.s12,
        alignItems: 'center',
        justifyContent: 'center',
    },
    disabled: {
        opacity: 0.45,
    },
    answered: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        minHeight: PAGE_LIST_METRICS.smallControlHeightPx,
    },
    answeredText: {
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
}));
