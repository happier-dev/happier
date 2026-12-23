import * as React from 'react';
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveHappierFocusRingVisible } from '@happier-dev/plugin-ui/presentation';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

type ChartTooltipProps = Readonly<{
    children: React.ReactNode;
    title: string;
    subtitle?: string;
    value: string;
    accentColor: string;
    testID?: string;
    triggerTestID?: string;
    disabled?: boolean;
    accessibilityLabel?: string;
    /** Select the neutral datum without adding a nested interactive control. */
    onSelect?: () => void;
    keyboard?: boolean;
    placement?: 'top' | 'bottom';
    /** Existing chart controls retain their own keyboard navigation, selection and hit areas. */
    renderTrigger?: (interaction: Readonly<{
        onHoverChange: (hovered: boolean) => void;
        onFocusChange: (focused: boolean) => void;
        onPress: () => void;
        describedBy?: string;
    }>) => React.ReactNode;
    /**
     * Layout style for the trigger wrapper — charts whose marks own their flex
     * sizing (e.g. 100%-stacked composition segments with `flexGrow`) pass it
     * here so wrapping a mark in the tooltip never changes the chart layout.
     */
    triggerStyle?: StyleProp<ViewStyle>;
}>;

const styles = StyleSheet.create((theme) => ({
    trigger: {
        minWidth: 0,
        // Fill the parent's cross axis (RN's default) rather than shrinking to
        // content. `flex-start` here made the trigger shrink-to-fit, which on
        // web collapsed any percentage-width fill child (bar tracks, meters) to
        // width 0 — the fill's `width:'100%'` resolved against a 0-width parent
        // and never painted. `stretch` lets those fills resolve to the track
        // width; fixed-size children are unaffected (they keep their own width,
        // stretch only governs the otherwise-auto cross size).
        alignSelf: 'stretch',
        // The focus ring follows the control's radius: a square ring on a figure read as a selection box (C93-17).
        borderRadius: theme.borderRadius.sm,
    },
    tooltipContent: {
        minWidth: 156,
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s10,
    },
    tooltipTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    tooltipDot: {
        width: 8,
        height: 8,
        borderRadius: 999,
    },
    tooltipTitle: {
        flex: 1,

        ...Typography.variant('body', 'semiBold'),

        color: theme.colors.text.primary,
    },
    tooltipSubtitle: {

        ...Typography.variant('meta'),

        color: theme.colors.text.secondary,
    },
    tooltipValue: {

        ...Typography.variant('heading'),

        color: theme.colors.text.primary,
    },
}));

export function ChartTooltip(props: ChartTooltipProps): React.ReactElement {
    const { theme } = useUnistyles();
    const {
        children,
        title,
        subtitle,
        value,
        accentColor,
        testID,
        triggerTestID,
        disabled = false,
        triggerStyle,
    } = props;
    const anchorRef = React.useRef<View>(null);
    const tooltipId = React.useId();
    const [open, setOpen] = React.useState(false);
    // On pointer devices a press is always preceded by hover-in (which already
    // opened the tooltip) — the press must then KEEP it open, or every click
    // instantly toggles the hover-opened tooltip away and reads as "tooltips
    // never show" (D-R4-3 root cause #3). Touch devices emit no hover events,
    // so the ref stays false there and press keeps plain toggle semantics.
    const hoveredRef = React.useRef(false);
    const focusedRef = React.useRef(false);
    // The trigger stretches across its column, so a datum can fill a card that clips its edges (the Period summary
    // figure): its keyboard ring is drawn inside the box (`inset`), never cut to one side.
    const [ringFocused, setRingFocused] = React.useState(false);
    const openedByFocusRef = React.useRef(false);
    const resolvedTriggerTestID = triggerTestID ?? (testID ? `${testID}-trigger` : undefined);
    const commands = useCurrentUiContextLocalCommands(disabled ? [] : [
        { key: 'reveal', title: `${title}: ${t('usage.board.charts.commandValues')}`,
            invoke: input => {
                // Mounted admission can settle after the pointer or focus has left.
                if (input === 'interaction' && !hoveredRef.current && !focusedRef.current) return;
                props.onSelect?.();
                setOpen(true);
                return { ok: true, result: { title, value, ...(subtitle !== undefined ? { subtitle } : {}) } };
            } },
        { key: 'activate', title, invoke: () => {
            props.onSelect?.();
            // Touch on web may focus before pressing; keep that newly opened value visible.
            const keepOpen = hoveredRef.current || openedByFocusRef.current;
            openedByFocusRef.current = false;
            setOpen(current => keepOpen ? true : !current);
        } },
        ...(open ? [{ key: 'dismiss', title: `${t('common.close')}: ${title}`, invoke: () => setOpen(false) }] : []),
    ], { unbound: 'local' });

    React.useEffect(() => {
        if (!open || disabled || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const dismissOnScroll = () => {
            hoveredRef.current = false;
            focusedRef.current = false;
            openedByFocusRef.current = false;
            setOpen(false);
        };
        window.addEventListener('scroll', dismissOnScroll, { capture: true, passive: true });
        return () => window.removeEventListener('scroll', dismissOnScroll, { capture: true });
    }, [open, disabled]);

    if (disabled) {
        return <>{children}</>;
    }

    const interaction = {
        describedBy: open ? tooltipId : undefined,
        onPress: () => {
            void commands.invoke('activate');
        },
        onFocusChange: (focused: boolean) => {
            focusedRef.current = focused;
            openedByFocusRef.current = focused;
            if (focused) void commands.invoke('reveal', 'interaction');
            else if (!hoveredRef.current) void commands.invoke('dismiss');
        },
        onHoverChange: (hovered: boolean) => {
            hoveredRef.current = hovered;
            if (hovered) void commands.invoke('reveal', 'interaction');
            else if (!focusedRef.current) void commands.invoke('dismiss');
        },
    };

    return (
        <>
            {props.renderTrigger ? <View ref={anchorRef} collapsable={false} pointerEvents="box-none" style={[styles.trigger, triggerStyle]}>
                {props.renderTrigger(interaction)}
            </View> : <Pressable
                    ref={anchorRef}
                    collapsable={false}
                    testID={resolvedTriggerTestID}
                    accessibilityRole="button"
                    focusable={props.keyboard !== false}
                    tabIndex={props.keyboard === false ? -1 : 0}
                    accessible={props.keyboard !== false}
                    aria-hidden={props.keyboard === false ? true : undefined}
                    accessibilityLabel={props.accessibilityLabel ?? `${title}: ${value}`}
                    aria-describedby={interaction.describedBy}
                    onPress={(event) => { event?.stopPropagation?.(); interaction.onPress(); }}
                    onFocus={() => { setRingFocused(true); interaction.onFocusChange(true); }}
                    onBlur={() => { setRingFocused(false); interaction.onFocusChange(false); }}
                    onHoverIn={() => interaction.onHoverChange(true)}
                    onHoverOut={() => interaction.onHoverChange(false)}
                    style={[styles.trigger, triggerStyle, focusRingStyle({ focused: resolveHappierFocusRingVisible(ringFocused),
                        color: theme.colors.border.focus, placement: 'inset' }) as StyleProp<ViewStyle>]}
                >
                    {children}
                </Pressable>}
            <Popover
                open={open}
                anchorRef={anchorRef}
                dismissWhenAnchorHidden
                // A mark's value opens above it, clear of the pointer or finger on the plot. A control that owns its
                // trigger (the cost basis chip) sits in a line of text under the figure it qualifies, so its detail
                // opens below it like a menu instead of over that figure (82 #15); both flip when their side is short.
                placement={props.placement ?? (props.renderTrigger ? 'bottom' : 'top')}
                gap={8}
                // A detail opened near a phone's edge keeps the page's side gutter rather than touching the screen (82B #15).
                edgePadding={{ horizontal: theme.space.s16 }}
                portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'center' }}
                maxWidthCap={260}
                maxHeightCap={180}
                onRequestClose={() => { void commands.invoke('dismiss'); }}
            >
                {() => (
                    <FloatingOverlay scrollEnabled={false}>
                        <View testID={testID} nativeID={tooltipId} role="tooltip" style={styles.tooltipContent}>
                            <View style={styles.tooltipTitleRow}>
                                <View style={[styles.tooltipDot, { backgroundColor: accentColor }]} />
                                <Text numberOfLines={2} style={styles.tooltipTitle}>{title}</Text>
                            </View>
                            {subtitle ? <Text style={styles.tooltipSubtitle}>{subtitle}</Text> : null}
                            <Text style={styles.tooltipValue}>{value}</Text>
                        </View>
                    </FloatingOverlay>
                )}
            </Popover>
        </>
    );
}
