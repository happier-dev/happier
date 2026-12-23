import * as React from 'react';
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { isHappierFocusVisible } from '@happier-dev/plugin-ui/presentation';

import { DeferredAnchoredTooltip } from './DeferredAnchoredTooltip';
import { TriggerTooltipOverlayContext, useActionTooltip } from '@/components/ui/buttons/ActionTooltip';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import type { KeyboardCommandId } from '@/keyboard/types';
import { withShortcut } from '@/keyboard/withShortcut';
import { HeldKeyboardCommandHint } from '@/components/ui/keyboard/KeyHint';
import { HelpTextSideContext } from './helpTextSide';

/**
 * Focusable help text, with no action unless the text itself is the control. A pointer shows it on hover and a
 * keyboard on focus (web); touch holds it above the finger for as long as a long press lasts (native).
 */
export function Tooltip(props: Readonly<{
    /** Empty: the host stays but shows no help text. */
    label: string;
    shortcutCommandId?: KeyboardCommandId;
    /** What assistive tech reads when the help text alone would drop the visible text it explains. */
    accessibilityLabel?: string;
    children: React.ReactNode;
    testID?: string;
    style?: StyleProp<ViewStyle>;
    /** The text is also a control (an id that copies on tap): the tooltip's own press target takes it, so it never swallows the tap. */
    onPress?: () => void;
    /** Off when this wraps a control: that control is the tab stop, and its focus still shows the tooltip. */
    focusable?: boolean;
    /**
     * Off when this wraps an editable field: its caret is the focus feedback, and help text dropped over the line beneath
     * would cover what the person reads next while they type. A pointer still shows it.
     */
    showOnFocus?: boolean;
    /** Hide the help text for now (for example while the wrapped control's own popover is open). */
    hidden?: boolean;
}>) {
    const shortcut = useKeyboardShortcutLabel(props.shortcutCommandId);
    const label = props.label === '' ? '' : withShortcut(props.label, shortcut);
    const anchorRef = React.useRef<View | null>(null);
    const [hovered, setHovered] = React.useState(false);
    const [focused, setFocused] = React.useState(false);
    const [held, setHeld] = React.useState(false);
    const [openOverlays, setOpenOverlays] = React.useState(0);
    const openOverlay = React.useCallback(() => {
        setOpenOverlays(count => count + 1);
        return () => setOpenOverlays(count => count - 1);
    }, []);
    const hidden = props.hidden || openOverlays > 0;
    // A scroll moves the control out from under a resting pointer without a pointer leave (a selection bar's verb
    // strip, a list under the cursor): the hint goes with it, and the next pointer enter shows it again.
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !hovered || typeof window === 'undefined') return undefined;
        const leave = () => setHovered(false);
        window.addEventListener('scroll', leave, { capture: true, passive: true });
        return () => window.removeEventListener('scroll', leave, { capture: true });
    }, [hovered]);
    // A press on the wrapped control answers the pointer until it leaves, as on an IconButton.
    const { isVisible, onPressIn: suppress, onHoverOut: resetSuppression } = useActionTooltip(undefined, hidden);
    const touchReadout = Platform.OS !== 'web' && props.label !== '';
    // Below by default; a bar floating at the bottom of its page asks for its help above (flipped where no room).
    const side = React.use(HelpTextSideContext);
    // A help-only web wrapper must let clicks reach its enclosing control (for example a Machine row).
    // RNW's Pressable consumes the click even without an onPress; View also preserves bubbling focus.
    const Host = Platform.OS === 'web' && props.onPress === undefined ? View : Pressable;
    return (
        <Host
            ref={anchorRef}
            testID={props.testID}
            accessibilityRole={props.onPress ? 'button' : 'text'}
            onPress={props.onPress}
            focusable={props.focusable ?? true}
            accessibilityLabel={props.accessibilityLabel ?? (label === '' ? undefined : label)}
            // Pointer enter/leave, not Pressable hover: the web renderer's hover lock gives hover only to the
            // innermost hoverable, so a wrapped control (a chip, a button) would never show its tooltip.
            {...(Platform.OS === 'web' ? {
                onPointerEnter: (event: { nativeEvent?: { pointerType?: string } }) => {
                    if (event.nativeEvent?.pointerType !== 'touch') setHovered(true);
                },
                onPointerLeave: () => { setHovered(false); resetSuppression(); },
                onPointerDown: suppress,
            } : {})}
            // Only the keyboard's focus asks for help: focus a closing popover hands back after a press does not.
            onFocus={props.showOnFocus === false ? undefined
                : (event?: Readonly<{ target?: unknown }>) => setFocused(isHappierFocusVisible(event?.target))}
            // Focus moving on (a press opened a chooser) takes the help with it, even under a resting pointer: the next
            // pointer enter or keyboard focus shows it again.
            onBlur={() => { setFocused(false); setHovered(false); resetSuppression(); }}
            onLongPress={touchReadout ? () => setHeld(true) : undefined}
            onPressOut={touchReadout ? () => setHeld(false) : undefined}
            style={props.style}
        >
            <TriggerTooltipOverlayContext.Provider value={openOverlay}>{props.children}</TriggerTooltipOverlayContext.Provider>
            {Platform.OS === 'web' && props.shortcutCommandId && !hidden ? (
                <HeldKeyboardCommandHint commandId={props.shortcutCommandId} testID={props.testID ? `${props.testID}-key-hint` : undefined} />
            ) : null}
            {Platform.OS === 'web' && props.label !== '' && isVisible({ hovered, focused }) ? (
                <DeferredAnchoredTooltip hovered={hovered} focused={focused} activationKey={`${hovered}:${focused}`} anchorRef={anchorRef} label={label}
                    placement={side === 'above' ? 'top' : 'bottom'} testID={props.testID ? `${props.testID}-tooltip` : undefined} />
            ) : null}
            {touchReadout && held && !hidden ? (
                <DeferredAnchoredTooltip activationKey="held" anchorRef={anchorRef} label={label} placement="top" testID={props.testID ? `${props.testID}-tooltip` : undefined} />
            ) : null}
        </Host>
    );
}
