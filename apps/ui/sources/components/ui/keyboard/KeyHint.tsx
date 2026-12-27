import * as React from 'react';
import { useHardwareKeyboard } from '@/components/ui/selectionList/useHardwareKeyboard';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveHappierPointerPlatform } from '@happier-dev/plugin-ui/presentation';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { parseThemeColor } from '@/theme/parseThemeColor';
import { formatKeybindingCondensed, formatKeybindingInline, formatKeycapLabel, splitKeybindingLabel, useKeyboardShortcutHintsShown, useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { shadowLevelStyle } from '@/shadowElevation';
import { resolveThemeSurfaceChromeStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { resolveThemeRaisedEdge } from '@/components/ui/surfaces/themeRaisedEdge';
import { surfaceUsesRim } from '@/components/ui/surfaces/surfaceEdgeTreatment';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import type { KeyboardCommandId } from '@/keyboard/types';
import { HelpTextSideContext } from '@/components/ui/overlays/helpTextSide';
import { POPOVER_Z_INDEX } from '@/components/ui/overlays/overlayLayers';
import { requireReactDOM } from '@/utils/web/reactDomCjs';

export type KeyHintProps = Readonly<{
    label: string;
    enabled?: boolean;
    /**
     * `attention`: a key on an attention pill — borderless, in its themed ink and well.
     * `onFill`: a key on a filled action, using the surface ink.
     * `menu`: quiet trailing text alongside a menu command.
     * Default `neutral`: a bordered keycap.
     */
    tone?: 'neutral' | 'attention' | 'onFill' | 'menu';
    testID?: string;
    style?: StyleProp<ViewStyle>;
}>;

const KEYCAP_RADIUS_PX = 4;
/** The gap between a badge and the neighbour it moves beside. */
const HELD_HINT_STACK_GAP_PX = 2;

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        minWidth: 22,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: theme.space.s6,
        paddingVertical: theme.space.s2,
        borderRadius: KEYCAP_RADIUS_PX,
        borderWidth: 1,
        borderColor: theme.colors.border.strong,
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    label: {
        ...Typography.variant('micro', 'regular'),
        ...Typography.mono(),
        ...Typography.tabular(),
        color: theme.colors.text.secondary,
    },
    attentionContainer: {
        minWidth: 16,
        paddingHorizontal: 3,
        paddingVertical: 1,
        borderRadius: 5,
        borderWidth: 0,
        backgroundColor: theme.colors.state.attention.background,
    },
    attentionLabel: {
        ...Typography.variant('micro', 'regular'),
        ...Typography.mono(),
        ...Typography.tabular(),
        color: theme.colors.state.attention.textForeground,
    },
    onFillLabel: { color: theme.colors.surface.base },
    menuLabel: {
        ...Typography.variant('meta', 'regular'),
        ...Typography.tabular(),
        color: theme.colors.text.tertiary,
    },
}));

/**
 * A well of the label's own ink over the fill (not an opaque surface), so the key reads on any fill in
 * either theme: light keys on the light-labelled fill, dark keys on the dark-labelled one. Derived from
 * the resolved theme at render: on web a stylesheet sees theme colours as CSS variables, which `Color`
 * cannot read.
 */
function useOnFillWell(enabled: boolean): ViewStyle | null {
    const { theme } = useUnistyles();
    const base = theme.colors.surface.base;
    return React.useMemo(() => {
        if (!enabled) return null;
        return { backgroundColor: parseThemeColor(base)?.alpha(0.22).rgb().string() ?? base };
    }, [base, enabled]);
}

export function KeyHint(props: KeyHintProps): React.ReactElement | null {
    const onFillWell = useOnFillWell(props.tone === 'onFill');
    if (props.enabled === false) return null;
    const styles = stylesheet;
    // A Control-only shortcut (Ctrl+1) has no Command or Option word to identify a Mac.
    const formatLabel = props.tone !== 'menu' ? formatKeycapLabel
        : resolveHappierPointerPlatform(Platform.OS) === 'macos' ? formatKeybindingCondensed : formatKeybindingInline;

    return (
        <View
            testID={props.testID}
            accessibilityLabel={props.label}
            style={[props.tone === 'menu' ? null : styles.container,
                props.tone === 'attention' || props.tone === 'onFill' ? styles.attentionContainer : null,
                onFillWell, props.style]}
        >
            <Text
                testID={props.testID ? `${props.testID}:label` : undefined}
                style={[props.tone === 'menu' ? styles.menuLabel : styles.label, props.tone === 'attention' ? styles.attentionLabel : null,
                    props.tone === 'onFill' ? styles.onFillLabel : null]}
            >
                {formatLabel(props.label)}
            </Text>
        </View>
    );
}

/**
 * The key combination a command's hint draws here, or null when none is drawn: no key runs the command,
 * or there is no hardware keyboard (a finger, a phone), where keycaps name nothing. A control wrapped
 * around the hint asks this first, so it never exists where its face is not drawn.
 */
export function useKeyboardCommandHintLabel(commandId: KeyboardCommandId): string | null {
    const shortcut = useKeyboardShortcutLabel(commandId);
    // Keycaps name a key: without a hardware keyboard they are not drawn, as in SelectionList's footer.
    const hasKeyboard = useHardwareKeyboard();
    return shortcut && hasKeyboard ? shortcut : null;
}

/**
 * The keycaps of one command as the person has bound it here (⌘ P), or nothing when no key runs it:
 * the hint beside a control that does the same thing (Go to file in the Files tree, Text in files).
 */
export function KeyboardCommandHint(props: Readonly<{ commandId: KeyboardCommandId; tone?: KeyHintProps['tone']; testID?: string }>): React.ReactElement | null {
    const shortcut = useKeyboardShortcutLabel(props.commandId);
    return <KeyboardShortcutHint label={shortcut} tone={props.tone} testID={props.testID} />;
}

/**
 * An already-resolved shortcut label as its keycaps, drawn only with a hardware keyboard: the row hint of a
 * list whose owner decides which commands have a live key (Search's command rows).
 */
export function KeyboardShortcutHint(props: Readonly<{ label: string | null | undefined; tone?: KeyHintProps['tone']; testID?: string }>): React.ReactElement | null {
    // Keycaps name a key: without a hardware keyboard they are not drawn, as in SelectionList's footer.
    const hasKeyboard = useHardwareKeyboard();
    if (!props.label || !hasKeyboard) return null;
    return <KeyCombinationHint label={props.label} tone={props.tone} testID={props.testID} />;
}

/**
 * A key combination as its keycaps, one per key ("Cmd+Shift+2" → ⇧ ⌘ 2 on a Mac, Ctrl Shift 2 elsewhere):
 * the one way a combination is drawn, beside a label, in a field or in a settings row.
 */
export function KeyCombinationHint(props: Readonly<{ label: string; tone?: KeyHintProps['tone']; testID?: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    return (
        <View testID={props.testID} accessibilityLabel={props.label} style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s2 }}>
            {splitKeybindingLabel(props.label).map((label, index) => <KeyHint key={index} label={label} tone={props.tone} />)}
        </View>
    );
}

const heldStyles = StyleSheet.create((theme) => ({
    // A zero-height line on the control's lower edge (upper, where help opens above): the badge centres on it, outside layout.
    edge: {
        position: 'absolute',
        left: 0,
        right: 0,
        height: 0,
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1,
        pointerEvents: 'none',
    },
    edgeBelow: { bottom: 0 },
    edgeAbove: { top: 0 },
    badge: {
        paddingHorizontal: theme.space.s4,
        paddingVertical: theme.space.s2,
        borderRadius: KEYCAP_RADIUS_PX,
        backgroundColor: theme.colors.surface.elevated,
        // The floating material, as the tooltip bubble wears it.
        ...resolveThemeSurfaceChromeStyle({
            borderColor: theme.colors.border.modal,
            edge: resolveThemeRaisedEdge(theme, 'modal'),
            rim: surfaceUsesRim('floating', theme.dark),
            shadowStyle: shadowLevelStyle(theme.colors.shadowLevels[2]),
        }),
    },
    label: {
        ...Typography.variant('micro', 'regular'),
        ...Typography.mono(),
        color: theme.colors.text.primary,
    },
}));

/**
 * The keys that run this control's command, shown on the control while the primary modifier is held
 * alone (the keyboard runtime owns when). It straddles the control's lower edge outside layout, so
 * nothing moves; an unbound command or a key without modifiers shows nothing. Rendered by the control
 * owners that already know their command (Tooltip, IconButton), never by a list of its own.
 */
export function HeldKeyboardCommandHint(props: Readonly<{ commandId: KeyboardCommandId; testID?: string }>): React.ReactElement | null {
    // The modifier-hold producer attaches to DOM keyup/keydown only.
    return Platform.OS === 'web' ? <WebHeldKeyboardCommandHint {...props} /> : null;
}

function WebHeldKeyboardCommandHint(props: Readonly<{ commandId: KeyboardCommandId; testID?: string }>): React.ReactElement | null {
    const shown = useKeyboardShortcutHintsShown();
    const shortcut = useKeyboardShortcutLabel(props.commandId);
    return shown && shortcut && splitKeybindingLabel(shortcut).length > 1
        ? <HeldHintBadge label={shortcut} testID={props.testID} /> : null;
}

/** Mounted only while shown, so a resting control holds no theme subscription for it. */
function HeldHintBadge(props: Readonly<{ label: string; testID?: string }>): React.ReactElement {
    const badgeRef = React.useRef<View | null>(null);
    const edgeRef = React.useRef<View | null>(null);
    const side = React.use(HelpTextSideContext);
    const portalWeb = Platform.OS === 'web' && typeof document !== 'undefined';
    React.useLayoutEffect(() => {
        if (!portalWeb) return;
        const node = badgeRef.current as unknown as HTMLElement | null;
        const edge = edgeRef.current as unknown as HTMLElement | null;
        if (!node || !edge) return;
        const anchor = edge.getBoundingClientRect();
        // Retained destinations and responsive chrome can keep a hidden control mounted.
        if (anchor.width === 0) {
            node.style.display = 'none';
            return;
        }
        // A rail or floating tab capsule clips its contents. Like tooltips, hints paint at body level.
        node.style.position = 'fixed';
        node.style.width = 'max-content';
        node.style.pointerEvents = 'none';
        node.style.zIndex = String(POPOVER_Z_INDEX);
        const badge = node.getBoundingClientRect();
        node.style.left = `${anchor.left + anchor.width / 2 - badge.width / 2}px`;
        node.style.top = `${anchor.top - badge.height / 2}px`;
        clearEarlierHeldHints(node, edge.parentElement?.getBoundingClientRect());
    }, []);
    const badge = <View ref={badgeRef} testID={props.testID} style={heldStyles.badge} {...{ dataSet: { heldKeyHint: 'true' } }}>
        <Text style={heldStyles.label} numberOfLines={1}>{formatKeybindingCondensed(props.label)}</Text>
        <SurfaceRim role="floating" radius={KEYCAP_RADIUS_PX} border={null} />
    </View>;
    return (
        <>
            <View ref={edgeRef} style={[heldStyles.edge, side === 'above' ? heldStyles.edgeAbove : heldStyles.edgeBelow]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                {portalWeb ? null : badge}
            </View>
            {portalWeb ? (requireReactDOM() as Pick<typeof import('react-dom'), 'createPortal'>).createPortal(
                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{badge}</View>, document.body,
            ) : null}
        </>
    );
}

/**
 * Close neighbours (a title strip's icon pair) would draw their badges over each other. A badge that lands on one
 * already shown first moves to its own control's upper edge, so each key stays on its control (the stagger Office's
 * KeyTips use); only when that edge is taken too, or the window ends there, does it move along beside the other,
 * keeping the controls' order. Runs once per badge as the hints appear, in document order, against the badges placed
 * before it; nothing is measured while hints are hidden.
 */
function clearEarlierHeldHints(node: HTMLElement | null, control?: DOMRect): void {
    if (!node || typeof document === 'undefined') return;
    const placed = Array.from(document.querySelectorAll<HTMLElement>('[data-held-key-hint="placed"]')).map(other => other.getBoundingClientRect());
    const hits = (rect: DOMRect) => placed.find(other => other.left < rect.right
        && rect.left < other.right && other.top < rect.bottom && rect.top < other.bottom);
    // Keep the entire label inside the viewport before resolving neighbouring hints.
    const initial = node.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
    const horizontalShift = Math.max(-initial.left, Math.min(0, viewportWidth - initial.right));
    const place = (x: number, y = 0) => { node.style.transform = `translateX(${x}px) translateY(${y}px)`; };
    place(horizontalShift);
    let hit = hits(node.getBoundingClientRect());
    if (hit && control) {
        // The control's upper edge, kept inside the window.
        const rect = node.getBoundingClientRect();
        const lift = Math.min(control.height, rect.top - HELD_HINT_STACK_GAP_PX);
        if (lift >= control.height / 2) {
            place(horizontalShift, -lift);
            if (hits(node.getBoundingClientRect())) place(horizontalShift);
            else hit = undefined;
        }
    }
    let shift = horizontalShift;
    for (let rect = node.getBoundingClientRect(); hit;) {
        const next = Math.min(shift + hit.right - rect.left + HELD_HINT_STACK_GAP_PX,
            viewportWidth - initial.right);
        if (next <= shift) break;
        shift = next;
        place(shift);
        rect = node.getBoundingClientRect();
        hit = hits(rect);
    }
    node.dataset.heldKeyHint = 'placed';
}
