import * as React from 'react';
import { Platform, Pressable, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
    runOnJS,
    useAnimatedStyle,
    useSharedValue,
    withSpring,
    withTiming,
} from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { StoryDeckA11yAnnouncements } from '@/components/ui/storyDeck/StoryDeckA11yAnnouncements';
import { StoryDeckKeyboardShortcuts } from '@/components/ui/storyDeck/StoryDeckKeyboardShortcuts';
import {
    DRAG_DISMISS_FRACTION as DRAG_RELEASE_FRACTION,
    DRAG_VELOCITY_THRESHOLD,
} from '@/components/ui/storyDeck/StorySheetFrame';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

/**
 * A short stack of cards, one decision each: Keep or Let go.
 *
 * Generic on purpose: the cloud leaving batch (plan 04) and local history (plan 08) both feed it
 * items and decide what Keep and Let go do. The stack owns only the walk: which card is on top, the
 * motion, the keyboard and swipe input, and a card coming back when its Keep is refused.
 *
 * Decisions commit at once; the departing card is a separate, purely visual layer, so a new step
 * never waits for an animation and only one card is ever moving. It mounts the top card and the next
 * two; only the top two get a preview.
 *
 * The same walk has a list view: every item at once, each with its own Keep, and one press that
 * lets the undecided rest go. Both views read and write the one set of decisions, so switching
 * between them loses nothing. With `onOpen`, each card and row also opens the item itself, so a
 * person can look before deciding. The deck opens first; the two decision buttons stand below it,
 * one pair for whichever card is on top.
 */

export type KeepStackItem = Readonly<{
    id: string;
    title: string;
    subtitle?: string | null;
    meta?: string | null;
    /** The list row's date line ("Leaves 9 Dec"), wrapping when it says more; rows fall back to `meta`. */
    rowMeta?: string | null;
    /** This item's own Keep words (a source whose items keep for different lengths). */
    keepLabel?: string;
    /** The Agent that ran the session, drawn as its mark beside the title. */
    agentId?: string | null;
}>;

export type KeepStackKeepResult =
    | Readonly<{ ok: true }>
    | Readonly<{
        ok: false;
        message: string;
        action?: Readonly<{ label: string; onPress: () => void }>;
    }>;

export type KeepStackOutcome = Readonly<{
    kept: readonly KeepStackItem[];
    letGo: readonly KeepStackItem[];
}>;

/** The words for the two choices, for a source whose choices are not plain Keep and Let go. */
export type KeepStackLabels = Readonly<{
    keep: string;
    /** A row already kept. */
    kept: string;
    letGo: string;
    /** The list's finish button, deciding every undecided row the Let go way. */
    letRest: (count: number) => string;
}>;

export type KeepStackProps = Readonly<{
    items: readonly KeepStackItem[];
    onKeep: (item: KeepStackItem) => Promise<KeepStackKeepResult>;
    /** The cloud batch records this choice locally. Other sources can settle it asynchronously. */
    onLetGo?: (item: KeepStackItem) => Promise<KeepStackKeepResult> | void;
    /** Every card handled and every write settled. */
    onComplete: (outcome: KeepStackOutcome) => void;
    onDismiss?: () => void;
    renderPreview?: (item: KeepStackItem) => React.ReactNode;
    keepHint?: string;
    letGoHint?: string;
    /** Defaults to Keep / Kept / Let go. */
    labels?: KeepStackLabels;
    /** Opens the item itself (the session), so it can be checked before deciding. */
    onOpen?: (item: KeepStackItem) => void;
    /** Told how many cards are decided, so the sheet's head can draw its progress. */
    onProgress?: (decided: number) => void;
    testID?: string;
}>;

type KeepStackView = 'stack' | 'list';

type Decision = 'kept' | 'letGo';
type Refusal = Extract<KeepStackKeepResult, { ok: false }> & Readonly<{ itemId: string }>;
type Departing = Readonly<{ item: KeepStackItem; decision: Decision; fromX: number; seq: number }>;

const VISIBLE_CARDS = 3;
const PREVIEW_CARDS = 2;
const KEEP_TILT_DEG = 6;
const LET_GO_SINK_PX = 24;
/** The lab's depth: each card behind sits 12 lower, 5% smaller and fainter, so only an edge shows. */
const BEHIND_STEP_PX = 12;
const BEHIND_SCALE_STEP = 0.05;
const BEHIND_OPACITY = [1, 0.7, 0.4] as const;
/** A row is three lines; the list shows about five before it scrolls inside the sheet. */
const LIST_ROW_ESTIMATE_PX = 84;
const LIST_MAX_HEIGHT_PX = 400;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        gap: 16,
    },
    // Only the peek of the two cards behind (12 and 24 pt) below the front card.
    stack: {
        paddingBottom: BEHIND_STEP_PX * (VISIBLE_CARDS - 1),
    },
    card: {
        borderRadius: 16,
        padding: 16,
        gap: 10,
        minHeight: 176,
        backgroundColor: theme.colors.surface.base,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    // Cards behind and the one leaving take the top card's height from the stack, so the pile is one size.
    deckCard: {
        position: 'absolute',
        left: 0,
        right: 0,
        top: 0,
        bottom: BEHIND_STEP_PX * (VISIBLE_CARDS - 1),
    },
    topCard: {
        position: 'relative',
    },
    title: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    subtitle: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    meta: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    refusal: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
    },
    refusalText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    // The decision stands below the deck at the sheet's control height: one pair for the top card.
    actions: {
        flexDirection: 'row',
        gap: 10,
    },
    action: {
        flex: 1,
    },
    hint: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        textAlign: 'center',
    },
    // A quiet two-glyph switch, right-aligned above the cards: the walk stays the subject.
    viewToggle: {
        alignSelf: 'flex-end',
        width: 88,
    },
    headerRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
    },
    agentMark: {
        // The title's first line is 20 high; the mark centres on it.
        height: 20,
        justifyContent: 'center',
    },
    headerText: {
        flex: 1,
        gap: 2,
    },
    // Text-weight action: present on every card without competing with Keep and Let go.
    open: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        minHeight: 28,
        paddingHorizontal: 2,
    },
    openText: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.secondary,
    },
    pressed: {
        opacity: 0.6,
    },
    list: {
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
        overflow: 'hidden',
    },
    // Text and actions share a line while the text keeps a readable column; narrower (a phone sheet),
    // the actions move beneath the text instead of squeezing it.
    row: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 12,
        rowGap: 10,
        paddingHorizontal: 16,
        paddingVertical: 12,
    },
    rowDivider: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    rowText: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 200,
        gap: 2,
    },
    rowActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    // Keep as a pin chip: outlined until kept, then filled. 32 pt tall with slop to 44.
    keepChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        height: 32,
        paddingHorizontal: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    keepChipKept: {
        backgroundColor: theme.colors.text.primary,
        borderColor: theme.colors.text.primary,
    },
    keepChipText: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    keepChipTextKept: {
        color: theme.colors.surface.base,
    },
}));

/** Keep and Let go for the top card, with the keys that do the same. */
function DeckActions(props: Readonly<{
    keepLabel: string;
    letGoLabel: string;
    onKeep: () => void;
    onLetGo: () => void;
    keepHint?: string;
    letGoHint?: string;
}>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return (
        <View style={styles.actions}>
            <View style={styles.action}>
                <RoundButton
                    testID="keep-stack-let-go"
                    size="sheet"
                    display="secondary"
                    title={props.letGoLabel}
                    trailing={<KeyboardShortcutHint label="←" />}
                    accessibilityHint={props.letGoHint}
                    onPress={props.onLetGo}
                />
            </View>
            <View style={styles.action}>
                <RoundButton
                    testID="keep-stack-keep"
                    size="sheet"
                    title={props.keepLabel}
                    leading={<Icon name="push-pin" size={16} color={theme.colors.surface.base} />}
                    trailing={<KeyboardShortcutHint label="→" tone="onFill" />}
                    accessibilityHint={props.keepHint}
                    onPress={props.onKeep}
                />
            </View>
        </View>
    );
}

function OpenAction(props: Readonly<{ item: KeepStackItem; onOpen: (item: KeepStackItem) => void }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { item, onOpen } = props;
    return (
        <Pressable
            testID={`keep-stack-open-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel={t('keepOrLetGo.openA11y', { title: item.title })}
            hitSlop={8}
            onPress={() => onOpen(item)}
            style={({ pressed }) => [styles.open, pressed ? styles.pressed : null]}
        >
            <Text style={styles.openText}>{t('keepOrLetGo.open')}</Text>
            <Icon name="arrow-square-out" size={14} color={theme.colors.text.secondary} />
        </Pressable>
    );
}

function KeepChip(props: Readonly<{ item: KeepStackItem; kept: boolean; pending: boolean; keepLabel: string; keptLabel: string; onKeep: (item: KeepStackItem) => void }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { item, kept, pending, onKeep } = props;
    return (
        <Pressable
            testID={`keep-stack-row-keep-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel={props.keepLabel}
            accessibilityHint={item.title}
            accessibilityState={{ selected: kept, busy: pending, disabled: kept || pending }}
            disabled={kept || pending}
            hitSlop={6}
            onPress={() => onKeep(item)}
            style={({ pressed }) => [styles.keepChip, kept ? styles.keepChipKept : null, pressed ? styles.pressed : null]}
        >
            <Icon name={kept ? 'check' : 'push-pin'} size={14} color={kept ? theme.colors.surface.base : theme.colors.text.primary} />
            <Text style={[styles.keepChipText, kept ? styles.keepChipTextKept : null]}>
                {kept ? props.keptLabel : props.keepLabel}
            </Text>
        </Pressable>
    );
}

type KeepStackRowProps = Readonly<{
    item: KeepStackItem;
    first: boolean;
    kept: boolean;
    pending: boolean;
    refusal: Refusal | null;
    keepLabel: string;
    keptLabel: string;
    onOpen: ((item: KeepStackItem) => void) | null;
    onKeep: (item: KeepStackItem) => void;
}>;

/** One leaving item in the list view. Memoised: a decision re-renders only its own row. */
const KeepStackRow = React.memo(function KeepStackRow(props: KeepStackRowProps) {
    const styles = stylesheet;
    const { item } = props;
    const meta = item.rowMeta ?? item.meta;
    return (
        <View testID={`keep-stack-row-${item.id}`} style={[styles.row, props.first ? null : styles.rowDivider]}>
            <View style={styles.rowText}>
                <Text style={styles.title} numberOfLines={1}>{item.title}</Text>
                {item.subtitle ? <Text style={styles.subtitle} numberOfLines={1}>{item.subtitle}</Text> : null}
                {meta ? <Text style={styles.meta}>{meta}</Text> : null}
                {props.refusal ? (
                    <View style={styles.refusal} testID="keep-stack-refusal">
                        <Text style={styles.refusalText}>{props.refusal.message}</Text>
                        {props.refusal.action ? (
                            <RoundButton
                                size="small"
                                display="inverted"
                                title={props.refusal.action.label}
                                onPress={props.refusal.action.onPress}
                                testID="keep-stack-refusal-action"
                            />
                        ) : null}
                    </View>
                ) : null}
            </View>
            <View style={styles.rowActions}>
                {props.onOpen ? <OpenAction item={item} onOpen={props.onOpen} /> : null}
                <KeepChip item={item} kept={props.kept} pending={props.pending} keepLabel={props.keepLabel} keptLabel={props.keptLabel} onKeep={props.onKeep} />
            </View>
        </View>
    );
});

function KeepStackCardBody(props: Readonly<{
    item: KeepStackItem;
    preview: React.ReactNode;
    refusal: Refusal | null;
    /** The top card's Open action, a quiet link beside the title. */
    open?: React.ReactNode;
}>) {
    const styles = stylesheet;
    return (
        <>
            <View style={styles.headerRow}>
                {props.item.agentId ? (
                    <View style={styles.agentMark}>
                        <AgentIcon agentId={props.item.agentId} size={18} />
                    </View>
                ) : null}
                <View style={styles.headerText}>
                    <Text style={styles.title} numberOfLines={1}>{props.item.title}</Text>
                    {props.item.subtitle ? (
                        <Text style={styles.subtitle} numberOfLines={1}>{props.item.subtitle}</Text>
                    ) : null}
                </View>
                {props.open}
            </View>
            {props.preview}
            {props.item.meta ? <Text style={styles.meta}>{props.item.meta}</Text> : null}
            {props.refusal ? (
                <View style={styles.refusal} testID="keep-stack-refusal">
                    <Text style={styles.refusalText}>{props.refusal.message}</Text>
                    {props.refusal.action ? (
                        <RoundButton
                            size="small"
                            display="inverted"
                            title={props.refusal.action.label}
                            onPress={props.refusal.action.onPress}
                            testID="keep-stack-refusal-action"
                        />
                    ) : null}
                </View>
            ) : null}
        </>
    );
}

/** The top card: follows the finger on the UI thread and hands a committed swipe to the stack. */
const TopCard = React.memo(function TopCard(props: Readonly<{
    item: KeepStackItem;
    preview: React.ReactNode;
    refusal: Refusal | null;
    open: React.ReactNode;
    reducedMotion: boolean;
    onSwipe: (decision: Decision, fromX: number) => void;
}>) {
    const styles = stylesheet;
    const translateX = useSharedValue(0);
    const width = useSharedValue(1);
    const arrive = useSharedValue(props.reducedMotion ? 1 : 0.96);
    const onSwipeRef = React.useRef(props.onSwipe);
    onSwipeRef.current = props.onSwipe;
    const triggerSwipe = React.useCallback((decision: Decision, fromX: number) => {
        onSwipeRef.current(decision, fromX);
    }, []);

    React.useEffect(() => {
        arrive.value = withTiming(1, { duration: motionTokens.durationMs.base, easing: motionTokens.easing.standard });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        width.value = Math.max(1, event.nativeEvent.layout.width);
    }, [width]);

    const reducedMotion = props.reducedMotion;
    const pan = React.useMemo(() => Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-12, 12])
        .onUpdate((event) => {
            'worklet';
            translateX.value = event.translationX;
        })
        .onEnd((event) => {
            'worklet';
            const fast = Math.abs(event.velocityX) > DRAG_VELOCITY_THRESHOLD;
            const far = Math.abs(event.translationX) > width.value * DRAG_RELEASE_FRACTION;
            if (fast || far) {
                const towardKeep = fast ? event.velocityX > 0 : event.translationX > 0;
                runOnJS(triggerSwipe)(towardKeep ? 'kept' : 'letGo', event.translationX);
                return;
            }
            // Let go short of the threshold, the card springs home carrying the finger's speed.
            translateX.value = reducedMotion
                ? withTiming(0, { duration: motionTokens.durationMs.fast })
                : withSpring(0, { ...motionTokens.spring.travel, velocity: event.velocityX });
        }), [reducedMotion, translateX, triggerSwipe, width]);

    const animatedStyle = useAnimatedStyle(() => {
        const progress = translateX.value / width.value;
        return {
            transform: [
                { translateX: translateX.value },
                { rotate: `${reducedMotion ? 0 : progress * KEEP_TILT_DEG}deg` },
                { scale: arrive.value },
            ],
        };
    }, [arrive, reducedMotion, translateX, width]);

    return (
        <GestureDetector gesture={pan}>
            <Animated.View
                testID={`keep-stack-card-${props.item.id}`}
                onLayout={handleLayout}
                style={[styles.card, styles.topCard, animatedStyle]}
            >
                <KeepStackCardBody item={props.item} preview={props.preview} refusal={props.refusal} open={props.open} />
            </Animated.View>
        </GestureDetector>
    );
});

/** The card that was just decided, moving away. Purely visual; replaced by the next step at once. */
const DepartingCard = React.memo(function DepartingCard(props: Readonly<{ departing: Departing; preview: React.ReactNode; reducedMotion: boolean }>) {
    const styles = stylesheet;
    const { decision, fromX } = props.departing;
    const translateX = useSharedValue(fromX);
    const translateY = useSharedValue(0);
    const opacity = useSharedValue(1);

    React.useEffect(() => {
        const timing = { duration: motionTokens.durationMs.slow, easing: motionTokens.easing.standard };
        opacity.value = withTiming(0, props.reducedMotion ? { duration: motionTokens.durationMs.fast } : timing);
        if (props.reducedMotion) return;
        if (decision === 'kept') {
            translateX.value = withTiming(Math.max(fromX, 0) + 320, timing);
        } else {
            translateX.value = withTiming(Math.min(fromX, 0) - 96, timing);
            translateY.value = withTiming(LET_GO_SINK_PX, timing);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const reducedMotion = props.reducedMotion;
    const animatedStyle = useAnimatedStyle(() => ({
        opacity: opacity.value,
        transform: [
            { translateX: translateX.value },
            { translateY: translateY.value },
            { rotate: `${reducedMotion || decision !== 'kept' ? 0 : KEEP_TILT_DEG}deg` },
        ],
    }), [decision, opacity, reducedMotion, translateX, translateY]);

    return (
        <Animated.View pointerEvents="none" style={[styles.card, styles.deckCard, animatedStyle]}>
            <KeepStackCardBody item={props.departing.item} preview={props.preview} refusal={null} />
        </Animated.View>
    );
});

export function KeepStack(props: KeepStackProps) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const reducedMotion = useReducedMotionPreference();
    const { labels: labelsProp } = props;
    const labels = React.useMemo((): KeepStackLabels => labelsProp ?? {
        keep: t('keepOrLetGo.keep'),
        kept: t('keepOrLetGo.kept'),
        letGo: t('keepOrLetGo.letGo'),
        letRest: (count) => t('keepOrLetGo.letRestGo', { count }),
    }, [labelsProp]);
    // The deck first: one decision at a time, the walk plan 04 draws. The list is the same decisions
    // all at once, one switch away, for a person who wants every date and Keep in view.
    const [view, setView] = React.useState<KeepStackView>('stack');
    const [decisions, setDecisions] = React.useState<ReadonlyMap<string, Decision>>(() => new Map());
    const [pendingDecisions, setPendingDecisions] = React.useState<ReadonlySet<string>>(() => new Set());
    const [refusal, setRefusal] = React.useState<Refusal | null>(null);
    const [departing, setDeparting] = React.useState<Departing | null>(null);
    const departingSeqRef = React.useRef(0);
    const completedRef = React.useRef(false);
    const { items, onKeep, onLetGo, onComplete, onProgress, renderPreview, onOpen } = props;

    const remaining = React.useMemo(() => items.filter((item) => !decisions.has(item.id)), [decisions, items]);
    const top = remaining[0] ?? null;
    const visible = remaining.slice(0, VISIBLE_CARDS);

    // Preview elements are built once per card id while it is among the top two, so a re-render of
    // the stack (a refusal, a settled Keep) does not rebuild them.
    const [previewCacheRef] = React.useState(() => ({ current: new Map<string, React.ReactNode>() }));
    const previewFor = React.useCallback((item: KeepStackItem): React.ReactNode => {
        if (!renderPreview) return null;
        const cache = previewCacheRef.current;
        if (!cache.has(item.id)) cache.set(item.id, renderPreview(item));
        return cache.get(item.id) ?? null;
    }, [renderPreview]);

    const decideItem = React.useCallback((item: KeepStackItem, decision: Decision, departFromX: number | null) => {
        if (departFromX !== null) {
            departingSeqRef.current += 1;
            setDeparting({ item, decision, fromX: departFromX, seq: departingSeqRef.current });
        }
        setDecisions((current) => new Map(current).set(item.id, decision));
        setRefusal((current) => (current?.itemId === item.id ? null : current));
        const pending = decision === 'kept' ? onKeep(item) : onLetGo?.(item);
        if (!pending) return;
        setPendingDecisions((current) => new Set(current).add(item.id));
        void pending.then(
            (result) => result,
            (error: unknown): KeepStackKeepResult => ({
                ok: false,
                message: error instanceof Error && error.message ? error.message : t('errors.unknownError'),
            }),
        ).then((result) => {
            setPendingDecisions((current) => {
                const next = new Set(current);
                next.delete(item.id);
                return next;
            });
            if (result.ok) return;
            // A refused decision brings the item back undecided: the first card, or an open row.
            setDecisions((current) => {
                const next = new Map(current);
                next.delete(item.id);
                return next;
            });
            setRefusal({ ...result, itemId: item.id });
        });
    }, [onKeep, onLetGo]);

    const decide = React.useCallback((decision: Decision, fromX = 0) => {
        if (top) decideItem(top, decision, fromX);
    }, [decideItem, top]);
    const keep = React.useCallback(() => decide('kept'), [decide]);
    const letGo = React.useCallback(() => decide('letGo'), [decide]);
    const keepRow = React.useCallback((item: KeepStackItem) => decideItem(item, 'kept', null), [decideItem]);
    const letRestGo = React.useCallback(() => {
        for (const item of remaining) decideItem(item, 'letGo', null);
    }, [decideItem, remaining]);

    const open = React.useCallback((item: KeepStackItem) => onOpen?.(item), [onOpen]);
    const canOpen = Boolean(onOpen);

    const decided = items.length - remaining.length;
    React.useEffect(() => {
        onProgress?.(decided);
    }, [decided, onProgress]);

    React.useEffect(() => {
        if (completedRef.current || items.length === 0) return;
        if (remaining.length > 0 || pendingDecisions.size > 0) return;
        completedRef.current = true;
        onComplete({
            kept: items.filter((item) => decisions.get(item.id) === 'kept'),
            letGo: items.filter((item) => decisions.get(item.id) === 'letGo'),
        });
    }, [decisions, items, onComplete, pendingDecisions.size, remaining.length]);

    const viewTabs = React.useMemo((): ReadonlyArray<SegmentedTab<KeepStackView>> => [
        { id: 'stack', label: t('keepOrLetGo.viewCards'), icon: <Icon name="stack" size={16} color={theme.colors.text.primary} /> },
        { id: 'list', label: t('keepOrLetGo.viewList'), icon: <Icon name="list" size={16} color={theme.colors.text.primary} /> },
    ], [theme.colors.text.primary]);

    // Row inputs that change on a press; each memoised row re-renders only when its own slice did.
    const rowState = React.useMemo(
        () => ({ decisions, pendingDecisions, refusal }),
        [decisions, pendingDecisions, refusal],
    );
    const renderRow = React.useCallback(({ item, index }: { item: KeepStackItem; index: number }) => (
        <KeepStackRow
            item={item}
            first={index === 0}
            kept={rowState.decisions.get(item.id) === 'kept'}
            pending={rowState.pendingDecisions.has(item.id)}
            refusal={rowState.refusal?.itemId === item.id ? rowState.refusal : null}
            keepLabel={item.keepLabel ?? labels.keep}
            keptLabel={labels.kept}
            onOpen={canOpen ? open : null}
            onKeep={keepRow}
        />
    ), [canOpen, keepRow, labels.keep, labels.kept, open, rowState]);

    const toggle = items.length > 1 ? (
        <View style={styles.viewToggle}>
            <SegmentedTabBar compact tabs={viewTabs} activeTabId={view} onSelectTab={setView} testIDPrefix="keep-stack-view" />
        </View>
    ) : null;

    const listHeight = Math.min(items.length * LIST_ROW_ESTIMATE_PX, LIST_MAX_HEIGHT_PX);
    const listContainerStyle = React.useMemo(
        () => [styles.list, { height: listHeight }],
        [listHeight],
    );

    if (view === 'list') {
        return (
            <View style={styles.container} testID={props.testID}>
                {toggle}
                <View style={listContainerStyle} testID="keep-stack-list">
                    <VirtualizedList
                        data={items}
                        keyExtractor={keyOfItem}
                        renderItem={renderRow}
                        extraData={rowState}
                        estimatedItemSize={LIST_ROW_ESTIMATE_PX}
                    />
                </View>
                <RoundButton
                    testID="keep-stack-finish"
                    size="normal"
                    display="secondary"
                    title={remaining.length > 0 ? labels.letRest(remaining.length) : t('common.done')}
                    accessibilityHint={props.letGoHint}
                    onPress={letRestGo}
                    disabled={remaining.length === 0}
                />
            </View>
        );
    }

    const behind = visible.slice(1).reverse();
    return (
        <View style={styles.container} testID={props.testID}>
            <StoryDeckKeyboardShortcuts onAdvance={keep} onBack={letGo} onDismiss={props.onDismiss} />
            {top ? (
                <StoryDeckA11yAnnouncements
                    currentIndex={items.length - remaining.length}
                    totalCount={items.length}
                    currentTitleKey={top.title}
                />
            ) : null}
            {toggle}
            <View style={styles.stack}>
                {behind.map((item) => {
                    const depth = visible.indexOf(item);
                    return (
                        <View
                            key={item.id}
                            testID={`keep-stack-card-${item.id}`}
                            pointerEvents="none"
                            importantForAccessibility="no-hide-descendants"
                            accessibilityElementsHidden
                            style={[
                                styles.card,
                                styles.deckCard,
                                {
                                    opacity: BEHIND_OPACITY[depth] ?? BEHIND_OPACITY[BEHIND_OPACITY.length - 1],
                                    transform: [{ translateY: depth * BEHIND_STEP_PX }, { scale: 1 - depth * BEHIND_SCALE_STEP }],
                                },
                            ]}
                        >
                            <KeepStackCardBody
                                item={item}
                                preview={depth < PREVIEW_CARDS ? previewFor(item) : null}
                                refusal={null}
                            />
                        </View>
                    );
                })}
                {top ? (
                    <TopCard
                        key={top.id}
                        item={top}
                        preview={previewFor(top)}
                        refusal={refusal?.itemId === top.id ? refusal : null}
                        open={canOpen ? <OpenAction item={top} onOpen={open} /> : null}
                        reducedMotion={reducedMotion}
                        onSwipe={decide}
                    />
                ) : null}
                {departing ? (
                    <DepartingCard
                        key={departing.seq}
                        departing={departing}
                        preview={previewCacheRef.current.get(departing.item.id) ?? null}
                        reducedMotion={reducedMotion}
                    />
                ) : null}
            </View>
            {top ? (
                <DeckActions
                    keepLabel={top.keepLabel ?? labels.keep}
                    letGoLabel={labels.letGo}
                    onKeep={keep}
                    onLetGo={letGo}
                    keepHint={props.keepHint}
                    letGoHint={props.letGoHint}
                />
            ) : null}
            {Platform.OS !== 'web' ? <Text style={styles.hint}>{t('keepOrLetGo.swipeHint')}</Text> : null}
        </View>
    );
}

const keyOfItem = (item: KeepStackItem) => item.id;
