import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { FloatingChromeClearanceReservedContext, useReportPageBottomBar } from '@/components/ui/layout/useFloatingChromeClearance';
import { useKeyboardOpen } from '@/hooks/ui/useKeyboardHeight';
import { HorizontalScrollableRow } from '@/components/ui/scroll/HorizontalScrollableRow';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { Text } from '@/components/ui/text/Text';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Typography } from '@/constants/Typography';
import { CODE_EDITOR_BASE_FONT_SIZE, CODE_EDITOR_BASE_LINE_HEIGHT } from '../codeEditorFontMetrics';
import { HappierPressable, type HappierPressableProps } from '@happier-dev/plugin-ui/presentation';

export type EditorAccessoryBarProps = Readonly<{
    children: React.ReactNode;
    variant?: 'panel' | 'inline';
    keyboardSticky?: boolean;
    /** Panel only: keys that never scroll away, before the row (hide keyboard). */
    leading?: React.ReactNode;
    /** Panel only: the pinned end of the bar (Undo and the editor's Save stay in reach while the keys scroll). */
    trailing?: React.ReactNode;
    /** Panel only: a strip that rides the keyboard with the row, above it (parameter help). */
    above?: React.ReactNode;
    /** Panel only: the editor's quiet status line at the head of its foot. It stays when the keyboard takes the keys away. */
    status?: React.ReactNode;
    accessibilityLabel?: string;
    testID?: string;
}>;

/** The gap between keys: in the scrolling row and in each pinned group alike. */
const KEY_GAP = 6;
/** One key's drawn size; each line of the inline row is one key tall, so a host row that holds it reserves this height. */
export const EDITOR_ACCESSORY_KEY_SIZE = 34;
/** The panel row's own vertical room above and below its keys (the inline row has none: its lines are one key tall). */
const PANEL_ROOM_Y = 8;

type KeyReach = NonNullable<HappierPressableProps['hitReach']>;

/**
 * The bar declares the real gaps of its keys. Each key's hit area takes half of the gap to its neighbour so
 * neighbours meet and never overlap; the inline row's lines are one key tall, so its keys reach no further vertically.
 */
const PANEL_KEY_REACH: KeyReach = { left: KEY_GAP / 2, right: KEY_GAP / 2, top: PANEL_ROOM_Y, bottom: PANEL_ROOM_Y };
const INLINE_KEY_REACH: KeyReach = { left: KEY_GAP / 2, right: KEY_GAP / 2, top: 0, bottom: 0 };

const EditorAccessoryReachContext = React.createContext<KeyReach>(PANEL_KEY_REACH);
/** An inline row (a field's header toolbar) draws glyph keys; the keyboard panel keeps key tiles. */
const EditorAccessoryInlineContext = React.createContext(false);

/** Shared editor row chrome; native panels keep the existing keyboard-sticky owner. */
export function EditorAccessoryBar(props: EditorAccessoryBarProps) {
    const isInline = props.variant === 'inline';
    // Inline (a field's header), the keys wrap onto a second line rather than scroll past the slot's edge (lab
    // share-publish-draft: the Description toolbar wraps beside Rich / Raw), so every key stays in view.
    if (isInline) return <View testID={props.testID} accessibilityRole="toolbar" style={stylesheet.inlineRoot}>
        <EditorAccessoryInlineContext.Provider value={true}>
            <EditorAccessoryReachContext.Provider value={INLINE_KEY_REACH}>{props.children}</EditorAccessoryReachContext.Provider>
        </EditorAccessoryInlineContext.Provider>
    </View>;

    if (Platform.OS !== 'web' || props.keyboardSticky === false) return <KeyboardAwareEditorAccessoryPanel {...props} />;
    return <EditorAccessoryPanel {...props} />;
}

function KeyboardAwareEditorAccessoryPanel(props: EditorAccessoryBarProps) {
    const keyboardOpen = useKeyboardOpen();
    // With the keys away, the editor's status line keeps the foot and the chrome's room under it.
    if (Platform.OS !== 'web' && !keyboardOpen) return props.status ? <FloatingChromeClearedFrame>{props.status}</FloatingChromeClearedFrame> : null;
    return <EditorAccessoryPanel {...props} keyboardOpen={keyboardOpen} />;
}

function EditorAccessoryPanel(props: EditorAccessoryBarProps & Readonly<{ keyboardOpen?: boolean }>) {
    const { theme } = useUnistyles();
    const paintColor = useHappierMaterialColorResolver();
    // The panel row is in flow at the page's bottom and cannot step aside, so floating companions sit above it.
    const onSeatLayout = useReportPageBottomBar(true, 0);
    const clearanceReserved = React.useContext(FloatingChromeClearanceReservedContext);
    const content = <HorizontalScrollableRow
        testID={props.testID ? `${props.testID}:scroll` : undefined}
        contentTestID={props.testID ? `${props.testID}:scroll-content` : undefined}
        fadeColor={theme.colors.surface.inset}
        indicatorColor={theme.colors.text.secondary}
        contentStyle={stylesheet.scrollContent}
    >
        {props.children}
    </HorizontalScrollableRow>;

    // One topology whatever rides above the row: the strip comes and goes while typing, and the row's
    // scroll position and held keys must survive it.
    const backgroundColor = paintColor(theme.colors.surface.inset, 'transparent');
    const bar = <View testID={props.testID} accessibilityRole="toolbar" accessibilityLabel={props.accessibilityLabel}
        style={[stylesheet.bar, { backgroundColor }]}>
        {props.status ?? null}
        {props.above ?? null}
        <View style={stylesheet.pinnedBar}>
            {props.leading ? <View style={[stylesheet.pinned, stylesheet.pinnedLeading]}>{props.leading}</View> : null}
            <View style={stylesheet.scrollSlot}>{content}</View>
            {props.trailing ? <View style={[stylesheet.pinned, stylesheet.pinnedTrailing]}>{props.trailing}</View> : null}
        </View>
    </View>;
    const provided = <EditorAccessoryReachContext.Provider value={PANEL_KEY_REACH}>{bar}</EditorAccessoryReachContext.Provider>;
    const footer = <KeyboardStickyFooter enabled={props.keyboardSticky} onLayout={onSeatLayout} style={{ backgroundColor }}>{provided}</KeyboardStickyFooter>;
    // While the resized editor meets the keyboard, the chrome under it needs no room.
    return props.keyboardSticky === false
        ? <FloatingChromeClearanceReservedContext.Provider value={clearanceReserved || props.keyboardOpen === true}>{footer}</FloatingChromeClearanceReservedContext.Provider>
        : footer;
}

/**
 * Keys on a floating surface (the Markdown selection bubble): the inline row's glyph keys, in a row that
 * sizes to them and never scrolls.
 */
export function EditorAccessoryKeyRow(props: Readonly<{ children: React.ReactNode; accessibilityLabel?: string; testID?: string }>) {
    return <View testID={props.testID} accessibilityRole="toolbar" accessibilityLabel={props.accessibilityLabel} style={stylesheet.keyRow}>
        <EditorAccessoryInlineContext.Provider value={true}>
            <EditorAccessoryReachContext.Provider value={INLINE_KEY_REACH}>{props.children}</EditorAccessoryReachContext.Provider>
        </EditorAccessoryInlineContext.Provider>
    </View>;
}

export type EditorAccessoryChipProps = Readonly<{
    /** A glyph key; or `text` for a key that types or names itself (Tab, `(`, `{`). */
    icon?: IconName;
    text?: string;
    label: string;
    onPress: () => void;
    selected?: boolean;
    disabled?: boolean;
    badge?: string;
    testID?: string;
    /** Held, the key repeats (arrow keys, P4 §3.7); a tap still steps once. */
    repeat?: boolean;
}>;

/** A press callback, not an editor command owner: hosts bind their existing handle or Save action. */
export function EditorAccessoryChip(props: EditorAccessoryChipProps) {
    const { theme } = useUnistyles();
    const paintColor = useHappierMaterialColorResolver();
    const selected = props.selected === true;
    const foreground = selected ? theme.colors.state.active.foreground : theme.colors.text.secondary;
    const textForeground = selected ? theme.colors.state.active.textForeground : theme.colors.text.secondary;
    const repeatHandlers = useHeldKeyRepeat(props.repeat === true && !props.disabled, props.onPress);
    const hitReach = React.useContext(EditorAccessoryReachContext);
    // Inline, an idle key is the glyph alone (no tile); the active one keeps its selection fill and edge.
    const glyphOnly = React.useContext(EditorAccessoryInlineContext) && !selected;
    return <HappierPressable
        testID={props.testID}
        hitReach={hitReach}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        selected={props.selected}
        disabled={props.disabled}
        onPress={repeatHandlers?.onPress ?? props.onPress}
        onPressIn={repeatHandlers?.onPressIn}
        onPressOut={repeatHandlers?.onPressOut}
        style={({ pressed }) => [stylesheet.chip, props.text !== undefined ? stylesheet.textChip : null, props.disabled ? stylesheet.disabledChip : null, {
            backgroundColor: glyphOnly ? 'transparent' : paintColor(selected ? theme.colors.state.active.background : theme.colors.surface.base),
            borderColor: glyphOnly ? 'transparent' : selected ? theme.colors.state.active.border : theme.colors.border.default,
            opacity: pressed ? motionTokens.press.opacity : 1,
        }]}
    >
        {props.text !== undefined
            ? <Text style={[props.text.length <= 2 ? stylesheet.symbolKeyText : stylesheet.keyText, { color: textForeground }]} allowFontScaling={false}>{props.text}</Text>
            : props.icon ? <Icon name={props.icon} size={16} color={foreground} /> : null}
        {props.badge ? <Text style={[stylesheet.badge, { color: textForeground }]} allowFontScaling={false}>
            {props.badge}
        </Text> : null}
    </HappierPressable>;
}

/**
 * Press-in steps at once and starts the repeat; release stops it and swallows the release's own press.
 * A press with no press-in (keyboard, assistive activation) steps once.
 */
function useHeldKeyRepeat(enabled: boolean, onStep: () => void) {
    const stepRef = React.useRef(onStep);
    stepRef.current = onStep;
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const heldRef = React.useRef(false);
    const stop = React.useCallback(() => {
        if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null; }
    }, []);
    React.useEffect(() => stop, [stop]);
    return React.useMemo(() => enabled ? {
        onPressIn: () => {
            heldRef.current = true;
            stepRef.current();
            const tick = () => { stepRef.current(); timerRef.current = setTimeout(tick, motionTokens.gesture.keyRepeatIntervalMs); };
            stop();
            timerRef.current = setTimeout(tick, motionTokens.gesture.keyRepeatDelayMs);
        },
        onPressOut: stop,
        onPress: () => {
            if (heldRef.current) { heldRef.current = false; return; }
            stepRef.current();
        },
    } : null, [enabled, stop]);
}

// Mechanical extraction of the Markdown toolbar's existing geometry and paint.
// The phone-specific code-key inventory and composition are supplied by its host.
const stylesheet = StyleSheet.create((theme) => ({
    bar: {
        backgroundColor: theme.colors.surface.inset,
        borderTopWidth: Platform.select({ ios: 0.33, default: 1 }),
        borderTopColor: theme.colors.border.default,
    },
    scrollContent: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: KEY_GAP,
        paddingHorizontal: 12,
        paddingVertical: PANEL_ROOM_Y,
    },
    pinnedBar: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    scrollSlot: {
        flex: 1,
        minWidth: 0,
    },
    pinned: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: KEY_GAP,
        paddingVertical: PANEL_ROOM_Y,
    },
    pinnedLeading: {
        paddingLeft: 12,
        paddingRight: 6,
        borderRightWidth: StyleSheet.hairlineWidth,
        borderRightColor: theme.colors.border.default,
    },
    pinnedTrailing: {
        paddingLeft: 6,
        paddingRight: 12,
    },
    textChip: {
        width: undefined,
        minWidth: 34,
        paddingHorizontal: 10,
    },
    disabledChip: {
        opacity: 0.45,
    },
    // Word keys (Tab, Changes) read as labels; symbol keys use the editor's own code face and size.
    keyText: {
        ...Typography.variant('label'),
    },
    symbolKeyText: {
        ...Typography.mono(),
        fontSize: CODE_EDITOR_BASE_FONT_SIZE + 2,
        lineHeight: CODE_EDITOR_BASE_LINE_HEIGHT,
    },
    // As wide as its host slot; each line is one key tall, and keys past the slot's edge start the next line.
    inlineRoot: {
        minWidth: 0,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: KEY_GAP,
        rowGap: KEY_GAP,
    },
    keyRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: KEY_GAP,
    },
    chip: {
        width: EDITOR_ACCESSORY_KEY_SIZE,
        height: EDITOR_ACCESSORY_KEY_SIZE,
        borderRadius: 9,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
    },
    badge: {
        position: 'absolute',
        right: 4,
        bottom: 3,
        fontSize: 9,
        fontWeight: '700',
        lineHeight: 10,
    },
}));
