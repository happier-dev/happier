import { resolveThemeSurfaceAddress, resolveThemeSurfaceState } from '@happier-dev/plugin-ui/presentation';
import { themeSurfaceDataSet } from '@happier-dev/plugin-sdk/ui/theme-surfaces';
import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import type { SurfaceAddress } from '@happier-dev/plugin-sdk/ui/theme-surfaces';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, HAPPIER_PAGE_METRICS, HAPPIER_TYPE_SCALE, HappierPressable, happierHoverPaintTransitionStyle, happierRaisedEdgeStyle, type HappierPressableProps, type HappierTypeRole } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_BUTTON_METRICS } from '@happier-dev/plugin-ui/presentation/controlMetrics';
import { HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import * as React from 'react';
import { Platform, StyleProp, TextStyle, View, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { Typography } from '@/constants/Typography';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/ui/text/Text';
import { combinedWebGradientStyle, GradientSurface } from '@/components/ui/surfaces/GradientSurface';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { IconsBesideLabel } from '@/components/ui/icons/IconsBesideLabel';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { resolveAndroidTranslucentUnlift, resolveThemeControlEdge, resolveThemeGloss, resolveThemeSurfaceFinish } from '@/components/ui/surfaces/themeRaisedEdge';
import { HappierSurfaceGradientLayer, happierSurfaceGradientWebStyle } from '@happier-dev/plugin-ui/presentation';
import { usePressFeedback } from '@/components/ui/interactions/usePressFeedback';
import { type HappierHitReach } from '@happier-dev/plugin-ui/environment';
import { happierMaterialGradient, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';
import { readSurfaceStyleProperty } from '@/components/ui/surfaces/surfaceStyle';
import { fixedThemePaint } from '@/theme/profiles/themePaint';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { resolveRoundButtonPaint, type RoundButtonDisplay } from './roundButtonPaint';
export { resolveRoundButtonPaint, type RoundButtonDisplay } from './roundButtonPaint';
import { GlassBackedInkContext, glassThemeInkWebStyle, useGlassOwnFillOnPicture } from '@/components/ui/glass/glassBackedInk';
import type { KeyboardCommandId } from '@/keyboard/types';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { withShortcut } from '@/keyboard/withShortcut';
import { HeldKeyboardCommandHint } from '@/components/ui/keyboard/KeyHint';
import { DeferredAnchoredTooltip } from '@/components/ui/overlays/DeferredAnchoredTooltip';
import { useDeclareItemCompactAccessory } from '@/components/ui/lists/itemCompactAccessory';


/**
 * Size says where a button stands; `display` says how much it matters. `normal` is the page control height: every
 * page header action (`PageHeader` scopes it, so they pass no `size`) and every dialog or form action. `small` is inside
 * the content: a row, a card, a section, a rail. `large` is a hero call to action. `mini` is the inline action inside a
 * compact capsule (a live call's Retry), not a call to action. `sheet` is a phone flow sheet's footer action: the
 * `normal` words at the 44 px touch height, full width (deploy-flow-final f-*-390); only that footer scopes it.
 * `answer` and `answerTouch` are the answers under a card a person goes through one by one: blocks as tall as a finger
 * needs, rounder than a control because they belong to the card above them; only that row scopes them.
 */
export type RoundButtonSize = 'large' | 'normal' | 'small' | 'mini' | 'sheet' | 'answer' | 'answerTouch' | 'hero';
const RoundButtonDefaultSizeContext = React.createContext<Readonly<{
    size: RoundButtonSize;
    presentation: 'contextual' | 'uniform' | 'inline';
    hitReach?: HappierHitReach;
    /** The group's height wins over a member's own `size` (a flow footer's actions stand at one height). */
    fixed?: boolean;
}>>({ size: 'large', presentation: 'contextual' });

export function RoundButtonSizeScope(props: Readonly<{
    size: RoundButtonSize;
    /**
     * `uniform` gives an action group one geometry across primary, secondary and destructive fills. `inline` does the
     * same at the inline action's label and padding: a primary among a page's inline actions reads as one of them.
     */
    presentation?: 'contextual' | 'uniform' | 'inline';
    /**
     * How far the group's hit areas may reach past their drawn pills: a group inside a pressable row keeps
     * to the row's gaps (`{ top: 0, bottom: 0 }`). A nested scope keeps the enclosing group's bound.
     */
    hitReach?: HappierHitReach;
    /**
     * The group owns its members' height: a member's own `size` and a nested scope's size yield to it (a flow sheet's
     * footer actions stand at the one control height, deploy-flow-final `.btn`). A phone footer's `sheet` still wins.
     */
    fixed?: boolean;
    children: React.ReactNode;
}>) {
    const enclosing = React.useContext(RoundButtonDefaultSizeContext);
    const hitReach = props.hitReach ?? enclosing.hitReach;
    // A phone footer owns its drawn touch height, including inside a consumer's nested default scope.
    const size = enclosing.size === 'sheet' || enclosing.fixed === true ? enclosing.size : props.size;
    const fixed = enclosing.fixed === true || props.fixed === true;
    const value = React.useMemo(() => ({ size, presentation: props.presentation ?? 'contextual', hitReach, fixed }), [size, props.presentation, hitReach, fixed]);
    return <RoundButtonDefaultSizeContext.Provider value={value}>{props.children}</RoundButtonDefaultSizeContext.Provider>;
}
/**
 * Each tier's words are a role of the one type scale; the tiers differ by role and by the pill's
 * geometry. `large` (a hero call to action: onboarding, story decks) reads `heading` in a taller pill
 * rather than a display-size label; `normal` is every dialog and form action and reads `label`, the
 * role a WebAlert action also uses, so all dialog actions are one family. `pad` is the native lift
 * measured against each platform's line box; web centres the role's line box as it is.
 */
const sizes: { [key in RoundButtonSize]: { role: HappierTypeRole, pad: number } } = {
    large: { role: 'heading', pad: Platform.select({ ios: 0, android: -1, default: 0 }) },
    normal: { role: 'label', pad: Platform.select({ ios: 1, android: -2, default: 0 }) },
    sheet: { role: 'label', pad: Platform.select({ ios: 1, android: -2, default: 0 }) },
    answer: { role: 'label', pad: Platform.select({ ios: 1, android: -2, default: 0 }) },
    answerTouch: { role: 'heading', pad: Platform.select({ ios: 0, android: -1, default: 0 }) },
    // The one way on of a question's sheet (mcp-connect r2 `.wide`), the same height in a card and in a phone's footer.
    hero: { role: 'lead', pad: 0 },
    small: { role: 'body', pad: Platform.select({ ios: -1, android: -1, default: 0 }) },
    mini: { role: 'meta', pad: 0 },
}
/**
 * The drawn height of the sizes that follow the page control metrics, the same two the plugin-ui button
 * draws (`resolveHappierButtonChrome`), so the two owners of a button's size cannot drift. `large` and
 * `mini` are padding-designed; a touch target is never drawn, the pressable's hit area reaches it.
 */
const DRAWN_HEIGHT_PX: { [key in RoundButtonSize]?: number } = {
    normal: HAPPIER_PAGE_METRICS.controlHeightPx,
    small: HAPPIER_PAGE_METRICS.smallControlHeightPx,
    sheet: HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE,
    answer: HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE,
    answerTouch: 52,
    hero: 56,
};
/** A contextual inline action (bordered, beside a label) never reads larger than `body`. */
function resolveRoundButtonTextRole(role: HappierTypeRole, compactInline: boolean): HappierTypeRole {
    return compactInline && HAPPIER_TYPE_SCALE[role].fontSize > HAPPIER_TYPE_SCALE.body.fontSize ? 'body' : role;
}

/**
 * `default` is the filled primary action. `secondary` is the bordered inline action a configuration
 * row or page header carries (it matches the page field trigger). `destructive` is the same inline
 * action for an irreversible operation. `inverted` is a bare text button. `quietDestructive` is the bare
 * text button in the danger ink: a leave or remove action beside the view's primary one (Turn off · Done).
 * `ghost` is the quiet way back beside a primary (a flow sheet footer's Back or Cancel): the button's box and padding
 * with no fill or edge, its words in the secondary ink (deploy-flow-final `.btn.ghost`).
 * `plain` is the plugin Button's `plain`, for a host button standing among them: its exact box, no fill or edge, the
 * primary ink and no hover of its own.
 */

const LABEL_INK_ROOM = (theme: Readonly<{ space: Readonly<{ s2: number }> }>) => theme.space.s2;

const stylesheet = StyleSheet.create((theme) => ({
    reasonAnchor: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        pointerEvents: 'none',
    },
    pill: {
        // Native Yoga's stretch-flex-basis compatibility otherwise consumes the parent's height.
        justifyContent: 'center',
        borderWidth: 1,
        // A control: the `md` step of the one radius base.
        borderRadius: theme.borderRadius.md,
        overflow: 'hidden',
    },
    // Bare words have no fill to round off, and their ink room reaches past the pill (`contentContainerQuietText`).
    pillQuietText: { overflow: 'visible' },
    joinedEnd: { borderTopEndRadius: 0, borderBottomEndRadius: 0 },
    joinedStart: { borderTopStartRadius: 0, borderBottomStartRadius: 0 },
    loadingContainer: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    contentContainer: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: theme.space.s16,
        paddingEnd: theme.space.s16 - LABEL_INK_ROOM(theme),
        paddingVertical: theme.space.s8,
        borderRadius: 9999,
    },
    // A hero call to action: the same `md` pill, taller, so it leads by presence rather than type size.
    contentContainerLarge: {
        paddingVertical: theme.space.s10,
    },
    // An inline row or header action: it sits beside a label, so it is shorter than a call to action
    // (`body` words in the 32 control height).
    contentContainerSecondary: {
        paddingHorizontal: theme.space.s12,
        paddingEnd: theme.space.s12 - LABEL_INK_ROOM(theme),
        paddingVertical: theme.space.s6,
    },
    // `normal` and `small` draw at the page control heights (see `DRAWN_HEIGHT_PX`); their label is centred
    // in that height, and a wrapped label still grows the pill.
    contentContainerNormal: {
        paddingHorizontal: theme.space.s14,
        paddingEnd: theme.space.s14 - LABEL_INK_ROOM(theme),
        paddingVertical: theme.space.s4,
    },
    contentContainerSmall: {
        paddingHorizontal: theme.space.s10,
        paddingEnd: theme.space.s10 - LABEL_INK_ROOM(theme),
        paddingVertical: 0,
    },
    // The smallest inline action; inside a capsule it shares the capsule's height band instead.
    contentContainerMini: {
        paddingHorizontal: theme.space.s12,
        paddingEnd: theme.space.s12 - LABEL_INK_ROOM(theme),
        paddingVertical: theme.space.s4,
    },
    contentContainerInCapsule: {
        paddingVertical: 0,
    },
    // A bare text button (a link, quiet danger text) has no pill to fill, so its words stand on the content
    // edge; the hit area still reaches the touch target around them.
    contentContainerQuietText: {
        paddingHorizontal: 0,
        paddingEnd: 0,
        marginEnd: -LABEL_INK_ROOM(theme),
    },
    // The plugin Button's own inset (`resolveHappierButtonChrome`), less the pill's one-pixel border.
    contentContainerPlain: {
        paddingHorizontal: theme.space.s16 + HAPPIER_BUTTON_METRICS.edgeWidthPx - 1,
        paddingEnd: theme.space.s16 + HAPPIER_BUTTON_METRICS.edgeWidthPx - 1 - LABEL_INK_ROOM(theme),
        paddingVertical: HAPPIER_BUTTON_METRICS.paddingVerticalPx,
    },
    contentContainerPlainSmall: {
        paddingHorizontal: theme.space.s12 + HAPPIER_BUTTON_METRICS.edgeWidthPx - 1,
        paddingEnd: theme.space.s12 + HAPPIER_BUTTON_METRICS.edgeWidthPx - 1 - LABEL_INK_ROOM(theme),
        paddingVertical: 0,
    },
    // Applied only when a mark is present, so a title-only button keeps the exact
    // single-child layout it has always had.
    contentContainerWithMark: {
        flexDirection: 'row',
        // The seam between the words and the mark. The mark stands in for a word,
        // so this reads as the space between two words rather than as the wider
        // icon-to-label gutter a toolbar button would use.
        gap: theme.space.s4,
    },
    // The row already centres this slot on the label's own band, so the mark
    // needs no nudge of its own. Measured on an iPhone 17 Pro (iOS 26.3) against
    // the cap midline of the words beside it: 0.03pt with the slot centred as-is,
    // against 0.31pt once the label's legacy `size.pad` lift is mirrored onto the
    // mark — mirroring it double-counts a nudge the text has already spent.
    heldMark: {
        opacity: 0,
    },
    markSlot: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    // Centres a fixed-height capsule inside a caller's taller box (a header action's own target).
    capsuleBox: {
        justifyContent: 'center',
    },
    // A one-line label clips at its own box, and its last glyph's ink (a "t" under the role's negative tracking) can
    // reach past its advance: the label keeps that room after its words and the pill gives it back from its own end
    // padding, so the pill and the words stay where they were and the label is never cut ("Open receip|t", R9 D5).
    text: {
        includeFontPadding: false,
        paddingEnd: LABEL_INK_ROOM(theme),
    },
}));

/**
 * What the pill stands on: the primary fill's gloss, the bordered actions' raised edge, nothing for a
 * bare text button. A pressed, focused or disabled pill sits flat, like every other raised control.
 */
function resolveRoundButtonEdge(
    theme: Parameters<typeof resolveThemeGloss>[0],
    display: RoundButtonDisplay,
    state: Readonly<{ pressed: boolean; focused: boolean; disabled: boolean }>,
) {
    if (display === 'default') return resolveThemeGloss(theme, state);
    if (display === 'secondary') return resolveThemeControlEdge(theme, 'strong', state);
    if (display === 'destructive') return resolveThemeControlEdge(theme, 'danger', state);
    return null;
}

type RoundButtonStyle = Exclude<HappierPressableProps['style'], (state: never) => unknown>;

/** The mark size a busy spinner takes the place of (the quiet inline actions draw their glyph at 14). */
const BUSY_MARK_SIZE = 14;

const TRANSPARENT_LAYOUT_BOX = { backgroundColor: 'transparent' } as const;

export const RoundButton = React.memo((props: {
    size?: RoundButtonSize,
    display?: RoundButtonDisplay,
    title?: any,
    /**
     * How much of the title the pill may show.
     *
     * Ordinary buttons stay on their single line. `2` is the bounded opt-in for a
     * label that occasionally runs long, and `'complete'` is the mode a
     * consequence-bearing label uses: it wraps to as many lines as its words need,
     * because a destructive action truncated to "Mirror workspace and allow
     * destination-only files to be…" asks for consent to a sentence the reader
     * cannot finish — and translations and large text sizes are exactly where that
     * happens.
     */
    titleNumberOfLines?: 1 | 2 | 'complete',
    /**
     * A mark drawn before the title, inside the same fill.
     *
     * The button still hugs its content — the mark widens it rather than sitting in
     * a fixed box — so a logo-and-label button is this primitive with one more
     * child, not a second pill implementation beside it.
     */
    leading?: React.ReactNode,
    /**
     * The same mark, drawn after the title instead.
     *
     * Which side a mark belongs on is a property of the sentence, not of the
     * button: "Continue with {Agent}" closes with the Agent while "{Agent} で続ける"
     * opens with it. Both slots exist so the caller can put the mark where its
     * words put it, rather than the button imposing an order on every language.
     */
    trailing?: React.ReactNode,
    /**
     * Draws the visible pill at exactly this height with fully round ends — a capsule's inline
     * action standing level with the round wells beside it. Under a finger the pressable's hit area
     * reaches the touch target past it, so a 34pt pill keeps its 44pt target without growing.
     */
    capsuleHeight?: number,
    style?: RoundButtonStyle,
    themeSurface?: SurfaceAddress,
    textStyle?: StyleProp<TextStyle>,
    disabled?: boolean,
    loading?: boolean,
    /**
     * The button's width does not follow its words (a flow's full-width action), so while it works it keeps its words
     * ("Adding…") with the activity beside them, instead of the spinner covering them at the same width.
     */
    busyKeepsTitle?: boolean,
    testID?: string,
    nativeID?: string,
    shortcutCommandId?: KeyboardCommandId,
    accessibilityLabel?: string,
    /**
     * Why the button is in the state it is in — most usefully, why a disabled one
     * cannot be pressed. The name says what the press does; the hint says what is
     * missing, and without it a disabled pill reads to a screen reader as an
     * action with no explanation.
     */
    accessibilityHint?: string,
    /**
     * Why a disabled button cannot be pressed, said at the button: its accessibility hint, and a tooltip on hover,
     * keyboard focus or a touch press (the press shows the reason instead of acting). Ignored while enabled.
     */
    disabledReason?: string,
    /** Exposes the canonical focus handle to recovery surfaces without a raw Pressable ref. */
    controlRef?: HappierPressableProps['controlRef'],
    /** Disclosure state for buttons that reveal inline detail. */
    expanded?: boolean,
    /** A two-state toggle (Like, Follow): announced as pressed while on. */
    selected?: boolean,
    /** Bounds the hit area's reach past the pill (a button inside a pressable row keeps to its own gaps). */
    hitReach?: HappierHitReach,
    /**
     * The side this pill shares with a sibling in a split button (Deploy | ⌄): that side is drawn square so the two
     * read as one control. Logical, so it follows the reading direction.
     */
    joinedEdge?: 'start' | 'end',
    preserveFocusOnPress?: HappierPressableProps['preserveFocusOnPress'],
    onPress?: HappierPressableProps['onPress'],
    onLongPress?: HappierPressableProps['onLongPress'],
    accessibilityActions?: HappierPressableProps['accessibilityActions'],
    onAccessibilityAction?: HappierPressableProps['onAccessibilityAction'],
    action?: (event?: Parameters<HappierPressableProps['onPress']>[0]) => Promise<unknown>
}) => {
    const { theme } = useUnistyles();
    const scopedSizing = React.useContext(RoundButtonDefaultSizeContext);
    // As a row's adaptive control a button is a compact action: it keeps the row's right edge while it fits.
    useDeclareItemCompactAccessory('action');
    const styles = stylesheet;
    // The primary's fill reaches through its transparent border: clipping to padding loses
    // a pixel on each edge (30/42 ink in a 32/44 box, machine-pick and Deploy labs).
    const clipToPaddingBox = !theme.dark && (props.display ?? 'default') !== 'default';
    /**
     * `onPress` wins and stays synchronous, exactly as before: only the `action`
     * prop opts into the pending lifecycle. Returning the action's promise is
     * what hands that lifecycle to the shared owner — this component used to run
     * its own `setLoading` around the same await, with no guard against a second
     * press landing in the same tick.
     */
    const doAction = React.useCallback((event?: Parameters<HappierPressableProps['onPress']>[0]) => {
        if (props.onPress) {
            props.onPress(event);
            return undefined;
        }
        return props.action?.(event);
    }, [props.onPress, props.action]);
    const paintColor = useHappierMaterialColorResolver();
    const secondaryFill = paintColor(theme.colors.edge.fill);

    const pressFeedback = usePressFeedback();
    const shortcut = useKeyboardShortcutLabel(props.shortcutCommandId);
    const shortcutTitle = props.accessibilityLabel ?? (typeof props.title === 'string' ? props.title : undefined);
    const shortcutTooltip = shortcut && shortcutTitle ? withShortcut(shortcutTitle, shortcut) : undefined;
    const heldHintCommandId = Platform.OS === 'web' ? props.shortcutCommandId : undefined;
    // A disabled button with a reason stays reachable: a pointer gets it on hover, the keyboard on focus, and a finger,
    // which can only press, on a press. Leaving or blurring the button puts it away again.
    const hasDisabledReason = props.disabled === true && Boolean(props.disabledReason);
    const [reasonRevealed, setReasonRevealed] = React.useState(false);
    const reasonAnchorRef = React.useRef<View | null>(null);
    const revealReason = React.useCallback(() => setReasonRevealed(true), []);
    const hideReasonWhenLeft = React.useCallback((active: boolean) => { if (!active) setReasonRevealed(false); }, []);
    React.useEffect(() => { if (!hasDisabledReason) setReasonRevealed(false); }, [hasDisabledReason]);
    // A caller fill (for example a destructive tone) belongs to the pill that moves,
    // not to the static layout box behind it.
    const callerBackgroundColor = readSurfaceStyleProperty(props.style, 'backgroundColor');
    const resolvedSize = props.size !== 'hero' && (scopedSizing.size === 'sheet' || scopedSizing.fixed === true) ? scopedSizing.size : props.size ?? scopedSizing.size;
    const size = sizes[resolvedSize];
    const pillRadius = resolvedSize === 'hero' ? theme.borderRadius.xl : resolvedSize === 'answer' ? theme.borderRadius.lg + theme.space.s2
        : resolvedSize === 'answerTouch' ? theme.borderRadius.xl + theme.space.s2 : theme.borderRadius.md;
    // Contextual inline actions keep their compact presentation. A uniform action group owns one
    // geometry regardless of fill. Phone sheet footers own their touch height; elsewhere an explicit
    // size still overrides the group's default size.
    const compactInlineDisplay = scopedSizing.presentation === 'inline'
        || (scopedSizing.presentation !== 'uniform' && (props.display === 'secondary' || props.display === 'destructive'));
    const textTypography = Typography.variant(resolveRoundButtonTextRole(size.role, compactInlineDisplay), 'semiBold');
    // The pill draws at its design size under every pointer. Under a finger the shared Pressable reaches
    // the touch target with its hit area (native hitSlop, the web's invisible frame), never by growing
    // the button (DESIGN.md → touch targets are hit areas).
    // A disabled primary is still the primary: its own fill and words, receded into the page
    // (unified-work lab `.uwr-dis`), so the one action of a view stays recognisable while it waits
    // for its reason. Laid over the page as solid colours, it never shows floating material through.
    // A button that is working is not unavailable: while it is busy it keeps its own fill (Adding…).
    const declaredDisabledPrimary = props.disabled === true && (props.display ?? 'default') === 'default';
    const secondaryFillPaint = fixedThemePaint(secondaryFill);
    const resolveDisplay = (busy: boolean) => {
        const disabledPrimary = declaredDisabledPrimary && !busy;
        const paint = resolveRoundButtonPaint(theme, {
            display: props.display, disabled: props.disabled === true && !busy,
            secondaryFill: secondaryFillPaint,
        });
        return {
            disabledPrimary,
            backgroundColor: paint.background.color,
            textColor: paint.foreground.color,
            borderColor: paint.border.color,
            gradient: paint.gradient,
        };
    };
    const restingDisplay = resolveDisplay(props.loading === true);
    // Words alone answer a pointer with an underline, like every text link; every other display answers with its paint.
    const bareText = props.display === 'inverted' || props.display === 'quietDestructive';
    const pillBackgroundColor = callerBackgroundColor ?? restingDisplay.backgroundColor;
    // A pill with its own fill on the Wallpaper picture keeps the theme's ink for its label and mark.
    const ownFillOnPicture = useGlassOwnFillOnPicture(pillBackgroundColor !== 'transparent');
    const inkScope = React.useContext(GlassBackedInkContext);
    const paintRole = (props.display ?? 'default') === 'default' || callerBackgroundColor !== undefined ? 'solidControl' : 'surface';
    // A button with a mark and words keeps its words while it works: the spinner takes the mark's place.
    // A words-only or mark-only button has nothing to trade, so its spinner covers it at the same width, unless its
    // width does not follow its words (`busyKeepsTitle`): then the spinner stands before them.
    const hasTitle = props.title != null && props.title !== '';
    const busyTradesMark = props.leading != null && hasTitle;
    const busyKeepsWords = busyTradesMark || (props.busyKeepsTitle === true && hasTitle);
    const titleLines = props.titleNumberOfLines ?? 1;
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const themeSurface = props.themeSurface ?? { surface: 'button', part: 'root' } as const;
    const disabledReason = props.disabled === true && props.disabledReason ? props.disabledReason : undefined;
    const tooltip = disabledReason ?? shortcutTooltip;
    // `undefined` is React Native's "as many lines as it takes"; `0` is not portable
    // across the platforms this primitive renders on.
    const titleNumberOfLines = titleLines === 'complete' ? undefined : titleLines;
    // The pressable keeps the caller's layout and the hit area; the visible
    // pill is the animated frame inside it, so the tactile press moves the
    // whole fill rather than only its label.
    // Declared-disabled dims; merely pending does not. A button that fades
    // the moment it is pressed reads as unavailable rather than working.
    const boxStyle = (opacity: number) => [
        { opacity },
        props.capsuleHeight !== undefined ? styles.capsuleBox : null,
        props.style,
        TRANSPARENT_LAYOUT_BOX,
        // The ring belongs to the pill inside the hit area.
        HAPPIER_FOCUS_RING_DELEGATED_STYLE,
    ];
    return (
        <HappierPressable
            testID={props.testID}
            nativeID={props.nativeID}
            accessibilityLabel={props.accessibilityLabel}
            accessibilityHint={disabledReason ?? props.accessibilityHint}
            onDisabledPress={disabledReason ? revealReason : undefined}
            onHoverChange={disabledReason ? hideReasonWhenLeft : undefined}
            onFocusChange={disabledReason ? hideReasonWhenLeft : undefined}
            overlay={tooltip || heldHintCommandId ? (state) => (
                <>
                    {heldHintCommandId ? <HeldKeyboardCommandHint commandId={heldHintCommandId} testID={props.testID ? `${props.testID}-key-hint` : undefined} /> : null}
                    {tooltip && (reasonRevealed || state.hovered || state.focused) ? (
                        <>
                            <View ref={reasonAnchorRef} style={styles.reasonAnchor} />
                            <DeferredAnchoredTooltip hovered={state.hovered} focused={state.focused} immediate={reasonRevealed} activationKey={`${state.hovered}:${state.focused}:${reasonRevealed}`} anchorRef={reasonAnchorRef}
                                label={tooltip} testID={props.testID ? `${props.testID}-tooltip` : undefined} />
                        </>
                    ) : null}
                </>
            ) : undefined}
            controlRef={props.controlRef}
            expanded={props.expanded}
            selected={props.selected}
            disabled={props.disabled}
            busy={props.loading}
            hitReach={props.hitReach ?? scopedSizing.hitReach}
            style={props.disabled && !declaredDisabledPrimary ? ({ busy }) => boxStyle(busy ? 1 : 0.35) : boxStyle(1)}
            onPressIn={pressFeedback.onPressIn}
            onPressOut={pressFeedback.onPressOut}
            preserveFocusOnPress={props.preserveFocusOnPress}
            onPress={doAction}
            onLongPress={props.onLongPress}
            accessibilityActions={props.accessibilityActions}
            onAccessibilityAction={props.onAccessibilityAction}
        >
            {(state) => {
                const surfaceAddress = resolveThemeSurfaceAddress(themeSurface, state);
                const display = resolveDisplay(state.busy);
                const textColor = (props.display ?? 'default') === 'default' && !display.disabledPrimary ? paintColor(display.textColor, theme.colors.text.primary, 'solidControl') : display.textColor;
                const statePillBackgroundColor = callerBackgroundColor ?? display.backgroundColor;
                // The spinner stands before the words of a button that keeps them and has no mark to trade.
                const busyMark = state.busy && busyKeepsWords && !props.leading;
                const buttonState = resolveThemeSurfaceState('button', state);
                const rootSurfaceStyle = themeSurfaceStyles.surface(surfaceOverridesEnabled ? surfaceAddress : undefined);
                const labelSurfaceStyle = themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'button', part: 'label', state: buttonState } : undefined);
                const iconSurfaceStyle = themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'button', part: 'icon', state: buttonState } : undefined);
                // Hover is a web pointer's: the shared pressable never reports it for a finger or on native.
                const pointerOver = state.hovered && !state.disabled;
                const paint = resolveRoundButtonPaint(theme, { display: props.display, disabled: props.disabled === true && !state.busy, secondaryFill: secondaryFillPaint, hovered: pointerOver });
                const hoverPaint = pointerOver ? paint : null;
                // A caller's own fill stays the caller's.
                const pillFill = callerBackgroundColor ?? hoverPaint?.background.color ?? statePillBackgroundColor;
                const pillGradient = hoverPaint?.gradient ?? display.gradient;
                // The shared hover timing: in at once under the pointer, out over the hover fade, for the fill and for the ink.
                const hoverTransition = Platform.OS === 'web' ? happierHoverPaintTransitionStyle(pointerOver || state.pressed, readReducedMotionPreference()) as ViewStyle | undefined : undefined;
                const resolvedPillBackgroundColor = typeof pillFill === 'string' ? paintColor(pillFill, undefined, paintRole) : pillFill;
                return <Animated.View
                    {...{ dataSet: surfaceAddress }}
                    style={[
                        styles.pill,
                        bareText && pillFill === 'transparent' ? styles.pillQuietText : null,
                        {
                            backgroundColor: resolvedPillBackgroundColor,
                            borderColor: display.borderColor,
                        },
                        props.capsuleHeight !== undefined
                            ? { height: props.capsuleHeight, borderRadius: props.capsuleHeight / 2 }
                            : { minHeight: DRAWN_HEIGHT_PX[resolvedSize], borderRadius: pillRadius },
                        props.joinedEdge === 'end' ? styles.joinedEnd : props.joinedEdge === 'start' ? styles.joinedStart : null,
                        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
                        happierRaisedEdgeStyle(resolveRoundButtonEdge(theme, props.display ?? 'default', { pressed: state.pressed, focused: state.focused, disabled: state.disabled })),
                        resolveAndroidTranslucentUnlift(resolvedPillBackgroundColor),
                        hoverTransition,
                        Platform.OS === 'web' && pillGradient ? combinedWebGradientStyle(
                            happierMaterialGradient(pillGradient, color => paintColor(color, undefined, 'solidControl')),
                            resolveThemeSurfaceFinish(theme, 'primaryButton', { pressed: state.pressed, focused: state.focused, disabled: state.disabled }),
                            clipToPaddingBox,
                        ) : null,
                        Platform.OS === 'web' && !pillGradient ? happierSurfaceGradientWebStyle(resolveThemeSurfaceFinish(theme, (props.display ?? 'default') === 'default' ? 'primaryButton' : 'secondaryButton', { pressed: state.pressed, focused: state.focused, disabled: state.disabled || props.display === 'inverted' || props.display === 'quietDestructive' || props.display === 'ghost' || props.display === 'plain' }), clipToPaddingBox) : null,
                        ownFillOnPicture && Platform.OS === 'web' ? glassThemeInkWebStyle(theme.colors.text) as ViewStyle : null,
                        pressFeedback.animatedStyle,
                        rootSurfaceStyle,
                    ]}
                >
                    <GlassBackedInkContext.Provider value={ownFillOnPicture ? null : inkScope}>
                    {/* The fill's gloss belongs to the pill, not to its content: when a touch floor or a
                        caller's layout makes the pill taller than its label, a gloss sized by the
                        content would draw a second, smaller pill inside the fill. */}
                    {pillGradient && Platform.OS !== 'web' ? (
                        <GradientSurface
                            themeSurface={surfaceAddress}
                            fallbackColor={paintColor(hoverPaint?.background.color ?? display.backgroundColor, undefined, 'solidControl')}
                            gradient={happierMaterialGradient(pillGradient, color => paintColor(color, undefined, 'solidControl'))}
                            overlay={resolveThemeSurfaceFinish(theme, 'primaryButton', { pressed: state.pressed, focused: state.focused, disabled: state.disabled })}
                            clipToPaddingBox={clipToPaddingBox}
                            borderRadius={pillRadius}
                            style={StyleSheet.absoluteFill}
                        />
                    ) : null}
                    {!pillGradient ? <HappierSurfaceGradientLayer overrideBackgroundColor={readSurfaceStyleProperty(rootSurfaceStyle, 'backgroundColor')} gradient={resolveThemeSurfaceFinish(theme, (props.display ?? 'default') === 'default' ? 'primaryButton' : 'secondaryButton', { pressed: state.pressed, focused: state.focused, disabled: state.disabled || props.display === 'inverted' || props.display === 'quietDestructive' || props.display === 'ghost' || props.display === 'plain' })} borderRadius={props.capsuleHeight !== undefined ? props.capsuleHeight / 2 : pillRadius} /> : null}
                    {/* A translucent ink over the fill, mounted so it can fade out: a material plane replaces an opaque inner fill with its own, so a
                        hover painted by swapping that fill would not show on glass, while an authored ink passes through. */}
                    {paint.hoverWash ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: pointerOver ? paintColor(paint.hoverWash.color) : 'transparent' }, hoverTransition]} /> : null}
                    <View
                        style={[
                            styles.contentContainer,
                            props.leading || props.trailing || busyMark ? styles.contentContainerWithMark : null,
                            resolvedSize === 'large' ? styles.contentContainerLarge : null,
                            resolvedSize === 'normal' || resolvedSize === 'sheet' ? styles.contentContainerNormal : null,
                            compactInlineDisplay ? styles.contentContainerSecondary : null,
                            resolvedSize === 'small' || resolvedSize === 'answer' || resolvedSize === 'answerTouch' ? styles.contentContainerSmall : null,
                            props.size === 'mini' ? styles.contentContainerMini : null,
                            props.capsuleHeight !== undefined ? styles.contentContainerInCapsule : null,
                            props.display === 'quietDestructive' || props.display === 'inverted' ? styles.contentContainerQuietText : null,
                            props.display === 'plain' ? resolvedSize === 'small' ? styles.contentContainerPlainSmall : styles.contentContainerPlain : null,
                        ]}
                    >
                        {state.busy && !busyKeepsWords && (
                            <View style={styles.loadingContainer}>
                                <ActivitySpinner color={textColor} size='small' />
                            </View>
                        )}
                        {busyMark ? (
                            <View style={styles.markSlot}>
                                <ActivitySpinner color={textColor} size={iconMatchedSpinnerSize(BUSY_MARK_SIZE)} />
                            </View>
                        ) : null}
                        {props.leading ? (
                            <View {...{ dataSet: themeSurfaceDataSet('button', 'icon', buttonState) }} style={[styles.markSlot, { opacity: state.busy && !busyKeepsWords ? 0 : 1 }, iconSurfaceStyle]}>
                                {state.busy && busyTradesMark
                                    // The mark keeps its room under the spinner, so the button keeps its width.
                                    ? <><View style={styles.heldMark}><IconsBesideLabel>{props.leading}</IconsBesideLabel></View>
                                        <View style={styles.loadingContainer}><ActivitySpinner color={textColor} size={iconMatchedSpinnerSize(BUSY_MARK_SIZE)} /></View></>
                                    // A mark beside the label grows with its text; an untitled button's icon keeps its size.
                                    : hasTitle ? <IconsBesideLabel>{props.leading}</IconsBesideLabel> : props.leading}
                            </View>
                        ) : null}
                        <Text
                            {...{ dataSet: themeSurfaceDataSet('button', 'label', buttonState) }}
                            style={[
                                textTypography,
                                styles.text,
                                {
                                    marginTop: size.pad,
                                    opacity: state.busy && !busyKeepsWords ? 0 : 1,
                                    color: textColor,
                                },
                                // A wrapped label is a paragraph inside a centred pill, so
                                // its second line centres under the first rather than
                                // hanging off the leading edge. Single-line buttons are
                                // already centred by the container and are unaffected.
                                titleLines === 1 ? null : { textAlign: 'center' as const, maxWidth: '100%' as const },
                                pointerOver && bareText ? { textDecorationLine: 'underline' as const } : null,
                                props.textStyle,
                                labelSurfaceStyle
                            ]}
                            numberOfLines={titleNumberOfLines}
                        >
                            {props.title}
                        </Text>
                        {props.trailing ? (
                            <View {...{ dataSet: themeSurfaceDataSet('button', 'icon', buttonState) }} style={[styles.markSlot, { opacity: state.busy && !busyKeepsWords ? 0 : 1 }, iconSurfaceStyle]}>
                                {hasTitle ? <IconsBesideLabel>{props.trailing}</IconsBesideLabel> : props.trailing}
                            </View>
                        ) : null}
                    </View>
                    </GlassBackedInkContext.Provider>
                </Animated.View>;
            }}
        </HappierPressable>
    )
});
