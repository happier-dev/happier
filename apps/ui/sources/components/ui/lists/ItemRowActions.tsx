import React from 'react';
import { View, type GestureResponderEvent, Platform } from 'react-native';
import { usePresentationWindowDimensions } from '@/utils/platform/responsive';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ITEM_ROW_ACTIONS_COMPACT_THRESHOLD_PX, type ItemAction } from '@/components/ui/lists/itemActions';
import { Popover, type PopoverPlacement, type PopoverPortalOptions, type PopoverRenderProps } from '@/components/ui/popover';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { ActionListMenu, ActionListSection, type ActionListItem } from '@/components/ui/lists/ActionListSection';
import { t } from '@/text';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';
import { Icon } from '@/components/ui/icons/Icon';
import type { FocusReturnTarget } from '@/keyboard/focusReturn';
import { HappierPressable, type HappierPressableProps, useHappierItemOverflowState } from '@happier-dev/plugin-ui/presentation';
import { useActionTooltip, WebActionTooltip } from '@/components/ui/buttons/ActionTooltip';
import { useVerticalRailNavigation } from '@/components/ui/navigation/useVerticalRailNavigation';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

/** The owning frame names the options trigger, with the row title available as a fallback. */
export const ItemRowActionsOverflowLabelContext = React.createContext<((rowTitle: string) => string) | null>(null);

export interface ItemRowActionsProps {
    title: string;
    /** Widget/page chrome opts into its containing current-context owner. */
    currentUiContext?: boolean;
    actions: ItemAction[];
    /**
     * The overflow's entries, built only while it is open; they replace `actions` there. `actions` still decides the
     * inline entries and whether a trigger shows. A widget card's group destinations walk its whole layout, so the
     * card offers them here instead of building them on every render with the menu closed.
     */
    openActions?: (() => ItemAction[]) | undefined;
    /**
     * Optional override for the layout width used to decide whether the row is in "compact" mode.
     * When omitted, the current window width from `useWindowDimensions()` is used.
     *
     * This is useful for responsive icon rows that live inside a container that can be narrower
     * than the window (e.g. a resizable sidebar header).
     */
    layoutWidthPx?: number | null;
    /** Every action lives behind ⋯ at any width: a row whose trailing edge holds one control beside its menu. */
    overflowOnly?: boolean;
    overflowTriggerTestID?: string;
    overflowTriggerAccessibilityLabel?: string;
    /** A mounted overflow control may own domain shortcuts; descendant text entry is untouched. */
    onOverflowTriggerKeyDown?: (key: string) => boolean;
    /** Replaces one open menu section without mounting custom content while the menu is shut. */
    renderOverflowSection?: (section: Readonly<{ id: string; title: string }>) => React.ReactNode | undefined;
    /** Presents the same open menu contents in a domain-owned surface, such as a phone sheet. */
    renderOverflowSurface?: (props: Readonly<{ children: React.ReactNode; onRequestClose: () => void }>) => React.ReactNode;
    /**
     * On a phone the open menu is the shared bottom sheet (Popover `phonePresentation="sheet"`), titled
     * by the row it acts on, with this quiet line under the title (a file's folder).
     */
    overflowPhoneSheet?: Readonly<{ subtitle?: string }>;
    /** A wider menu for rows with inline controls (a group's Width, Frame, Dividers); default 320. */
    overflowMaxWidthCap?: number;
    /** A taller menu where every entry should show without scrolling; default 280. */
    overflowMaxHeightCap?: number;
    renderOverflowTrigger?: (props: Readonly<{
        open: boolean;
        toggle: () => void;
        testID?: string;
        accessibilityLabel: string;
        accessibilityHint: string;
        onKeyDown?: (event: OverflowTriggerKeyEvent) => void;
    }>) => React.ReactNode;
    /** Controlled overflow, for a row that also opens its actions another way (a long press on touch). */
    overflowOpen?: boolean;
    onOverflowOpenChange?: (open: boolean) => void;
    compactThreshold?: number;
    compactActionIds?: readonly string[];
    /**
     * Action IDs that should remain visible on compact layouts and be rendered
     * at the far right of the row.
     */
    pinnedActionIds?: string[];
    /** Content that stays immediately before the pinned controls (after overflow in compact rows). */
    leadingPinnedContent?: React.ReactNode;
    /**
     * Where to render the overflow (ellipsis) trigger on compact layouts.
     * - 'end': after all inline actions (default)
     * - 'beforePinned': between inline actions and pinned actions
     */
    overflowPosition?: 'end' | 'beforePinned';
    overflowPlacement?: PopoverPlacement;
    overflowPortal?: Partial<PopoverPortalOptions>;
    iconSize?: number;
    /**
     * Opt-in override for the visible size of each action control.
     *
     * The default gives every control the platform's minimum interactive target as a visible box,
     * which is right for a list row but too loose for a dense chrome cluster that owns its own
     * rhythm. Overriding it only shrinks the *drawn* box: the press frame below grows back toward
     * the platform minimum as far as the row's own gap allows.
     */
    actionControlSizePx?: number;
    gap?: number;
    onActionPressIn?: () => void;
    /** Exposes the default overflow trigger to an incumbent modal focus-return owner. */
    onOverflowTriggerFocusTargetChange?: (target: FocusReturnTarget) => void;
    /**
     * Optional explicit boundary ref for the popover. Useful when the row is rendered
     * inside a scroll container that should bound the popover sizing/placement.
     * If omitted, Popover falls back to PopoverBoundaryProvider context when present,
     * otherwise it clamps to the window/screen.
     */
    popoverBoundaryRef?: React.RefObject<any> | null;
}

type OverflowTriggerKeyEvent = Readonly<{
    key: string;
    target: unknown;
    currentTarget: unknown;
    preventDefault(): void;
    stopPropagation(): void;
}>;

const DEFAULT_ACTION_CONTROL_SIZE = 28;
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_ITEM_ACTIONS: ItemAction[] = [];
const EMPTY_ACTION_LIST_ITEMS: ActionListItem[] = [];

export function ItemRowActions(props: ItemRowActionsProps) {
    const overflow = useHappierItemOverflowState({ open: props.overflowOpen, onOpenChange: props.onOverflowOpenChange });
    return props.currentUiContext ? <CurrentContextItemRowActions {...props} overflow={overflow} />
        : <ItemRowActionsCompactHost {...props} overflow={overflow} />;
}

type ItemRowActionsContentProps = ItemRowActionsProps & Readonly<{ overflow: ReturnType<typeof useHappierItemOverflowState> }>;

function CurrentContextItemRowActions(props: ItemRowActionsContentProps) {
    const key = React.useId();
    const commands = useCurrentUiContextLocalCommands(props.actions.length ? [{ key, title: props.title,
        invoke: value => props.overflow.setOpen(typeof value === 'boolean' ? value : !props.overflow.open) }] : [], { unbound: 'local' });
    return <ItemRowActionsCompactHost {...props} overflow={{ open: props.overflow.open,
        setOpen: next => { void commands.invoke(key, typeof next === 'function' ? next(props.overflow.open) : next); } }} />;
}

function ItemRowActionsCompactHost(props: ItemRowActionsContentProps) {
    // Only subscribe to window dimensions when neither overflowOnly nor an explicit layoutWidthPx decides compact mode.
    if (props.overflowOnly === true) {
        return <ItemRowActionsContent {...props} compact />;
    }
    if (typeof props.layoutWidthPx === 'number' && Number.isFinite(props.layoutWidthPx) && props.layoutWidthPx > 0) {
        const compact = props.layoutWidthPx < (props.compactThreshold ?? ITEM_ROW_ACTIONS_COMPACT_THRESHOLD_PX);
        return <ItemRowActionsContent {...props} compact={compact} />;
    }
    return <ItemRowActionsWindowCompactHost {...props} />;
}

function ItemRowActionsWindowCompactHost(props: ItemRowActionsContentProps) {
    const { width: windowWidth } = usePresentationWindowDimensions();
    const compact = windowWidth < (props.compactThreshold ?? ITEM_ROW_ACTIONS_COMPACT_THRESHOLD_PX);
    return <ItemRowActionsContent {...props} compact={compact} />;
}

function ItemRowActionsContent(props: ItemRowActionsContentProps & Readonly<{ compact: boolean }>) {
    const nameFrameOptions = React.useContext(ItemRowActionsOverflowLabelContext);
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { compact } = props;
    const { open: showOverflow, setOpen: setShowOverflow } = props.overflow;
    const overflowAnchorRef = React.useRef<View>(null);
    const overflowRowsRef = useVerticalRailNavigation();
    const requestPopoverCloseRef = React.useRef<PopoverRenderProps['requestClose']>(() => setShowOverflow(false));
    const handleOverflowTriggerKey = React.useCallback((key: string, event: unknown) => {
        const { target, currentTarget } = event as OverflowTriggerKeyEvent;
        if (target !== currentTarget) return false;
        if (key === 'Enter' || key === ' ') {
            setShowOverflow(true);
            return true;
        }
        return props.onOverflowTriggerKeyDown?.(key) === true;
    }, [props.onOverflowTriggerKeyDown, setShowOverflow]);

    const compactIds = React.useMemo(
        () => (compact && props.compactActionIds && props.compactActionIds.length > 0 ? new Set(props.compactActionIds) : EMPTY_STRING_SET),
        [compact, props.compactActionIds],
    );
    const pinnedIds = React.useMemo(
        () => (props.pinnedActionIds && props.pinnedActionIds.length > 0 ? new Set(props.pinnedActionIds) : EMPTY_STRING_SET),
        [props.pinnedActionIds],
    );
    const overflowPosition = props.overflowPosition ?? 'end';

    const inlineActions = React.useMemo(() => {
        if (!compact) return props.actions;
        if (compactIds.size === 0 || props.actions.length === 0) return EMPTY_ITEM_ACTIONS;
        return props.actions.filter((a) => compactIds.has(a.id));
    }, [compact, compactIds, props.actions]);

    const pinnedActions = React.useMemo(() => {
        if (!compact || pinnedIds.size === 0 || inlineActions.length === 0) return EMPTY_ITEM_ACTIONS;
        return inlineActions.filter((a) => pinnedIds.has(a.id));
    }, [compact, inlineActions, pinnedIds]);

    const nonPinnedInlineActions = React.useMemo(() => {
        if (!compact || pinnedIds.size === 0 || inlineActions.length === 0) return inlineActions;
        return inlineActions.filter((a) => !pinnedIds.has(a.id));
    }, [compact, inlineActions, pinnedIds]);
    const openActions = props.openActions;
    const hasOverflowActions = React.useMemo(() => {
        if (!compact || props.actions.length === 0) return false;
        if (compactIds.size === 0) return true;
        return props.actions.some((a) => !compactIds.has(a.id));
    }, [compact, compactIds, props.actions]);
    const overflowActions = React.useMemo(() => {
        if (!compact || !showOverflow) return EMPTY_ITEM_ACTIONS;
        const source = openActions ? openActions() : props.actions;
        if (compactIds.size === 0) return source;
        return source.filter((a) => !compactIds.has(a.id));
    }, [compact, compactIds, openActions, props.actions, showOverflow]);

    const closeThen = React.useCallback((fn: () => void) => {
        if (props.renderOverflowSurface) setShowOverflow(false);
        else requestPopoverCloseRef.current('selection');
        // InteractionManager can be delayed by long/continuous interactions (scroll, gestures).
        // Use an immediate fallback so the action still runs promptly.
        runAfterInteractionsWithFallback(fn);
    }, [props.renderOverflowSurface, setShowOverflow]);

    // The rows exist only while the overflow is open; closed, the trigger needs only whether it has entries.
    const overflowActionItems = React.useMemo((): ActionListItem[] => {
        if (!showOverflow) return EMPTY_ACTION_LIST_ITEMS;
        return overflowActions.map((action) => {
            const color = action.color ?? (action.destructive ? theme.colors.state.danger.foreground : theme.colors.button.secondary.tint);
            const iconNode =
                typeof action.icon === 'string'
                    ? <Icon name={action.icon} size={16} color={color} />
                    : action.icon;
            const onPress = action.onPress;
            return {
                id: action.id,
                testID: action.id,
                label: action.title,
                accessibilityLabel: action.accessibilityLabel,
                subtitle: action.subtitle,
                icon: iconNode,
                onPress: onPress ? () => closeThen(() => onPress(undefined, {
                    anchor: { kind: 'view', ref: overflowAnchorRef },
                })) : undefined,
                disabled: action.disabled,
                selected: action.selected,
                expanded: action.expanded,
                // Icon and words together: a destructive row is never ink text beside a rose glyph.
                destructive: action.destructive,
            };
        });
    }, [closeThen, overflowActions, showOverflow, theme.colors.button.secondary.tint, theme.colors.state.danger.foreground]);

    const overflowActionSections = React.useMemo(() => {
        const sections: Array<Readonly<{
            id: string;
            title: string;
            actions: ActionListItem[];
        }>> = [];
        const sectionById = new Map<string, (typeof sections)[number]>();
        if (!showOverflow) return sections;

        overflowActions.forEach((action, index) => {
            // Ungrouped menus preserve their incumbent single heading and row order.
            const group = action.group ?? { id: '__ungrouped__', title: props.title };
            let section = sectionById.get(group.id);
            if (!section) {
                section = { id: group.id, title: group.title, actions: [] };
                sectionById.set(group.id, section);
                sections.push(section);
            }
            section.actions.push(overflowActionItems[index]!);
        });

        return sections;
    }, [overflowActionItems, overflowActions, props.title, showOverflow]);

    const iconSize = props.iconSize ?? 20;
    const actionControlSize = Math.max(props.actionControlSizePx ?? DEFAULT_ACTION_CONTROL_SIZE, iconSize);
    const gap = props.gap ?? 16;

    /**
     * The drawn control is the whole layout box; its hit area is the shared pressable owner's
     * (`useHappierHitArea`: native `hitSlop`, an invisible frame on the web). Above and below an
     * icon row nothing competes, so the hit area takes the whole target; sideways it reaches half
     * the row's gap, so neighbouring targets meet and never overlap. Under a precise pointer the
     * WCAG 2.2 floor (24) applies, which every drawn control here already meets.
     *
     * CEILING: the desktop sidebar draws 32px controls at `gap: 4`, so its touch target is 36×44,
     * not 44×44; raising the cluster's width budget is the only thing that would let it reach 44.
     */
    const actionControlFrame = React.useMemo(() => ({
        width: actionControlSize,
        height: actionControlSize,
        // The ring follows the drawn control.
        borderRadius: actionControlSize / 2,
    }), [actionControlSize]);
    // An anchored ⋯ menu is non-blocking (DESIGN.md: never dim the world for parallel work; lab
    // wgmenu M): it opens below its trigger with its trailing edge on the trigger's, flips above near
    // the window's foot, and leaves the page sharp. An outside tap still closes it.
    const overflowPlacement = props.overflowPlacement ?? 'auto-vertical';
    const overflowPortal = React.useMemo<PopoverPortalOptions>(() => ({
        web: true,
        native: true,
        matchAnchorWidth: false,
        anchorAlign: 'end',
        anchorAlignVertical: 'center',
        ...props.overflowPortal,
    }), [props.overflowPortal]);

    const renderInlineAction = React.useCallback((action: ItemAction) => {
        const color = action.color ?? (action.destructive ? theme.colors.state.danger.foreground : theme.colors.button.secondary.tint);
        const iconNode =
            typeof action.icon === 'string'
                ? (
                    <Icon
                        name={action.icon}
                        size={iconSize}
                        color={color}
                    />
                )
                : action.icon;

        return (
            <RowActionControl
                key={action.id}
                testID={action.inlineTestID}
                disabled={action.disabled || !action.onPress}
                frame={actionControlFrame}
                gap={gap}
                focusColor={theme.colors.border.focus}
                onPressIn={props.onActionPressIn}
                onPress={(event) => action.onPress?.(event as GestureResponderEvent | undefined)}
                accessibilityLabel={action.accessibilityLabel ?? action.title}
                expanded={action.expanded}
                selected={action.selected}
            >
                {normalizeNodeForView(iconNode)}
            </RowActionControl>
        );
    }, [actionControlFrame, gap, iconSize, props.onActionPressIn, theme.colors.border.focus, theme.colors.button.secondary.tint, theme.colors.state.danger.foreground]);

    const renderOverflow = React.useCallback(() => {
        // A caller can name the object its menu governs. Otherwise a frame names its own trigger,
        // and an ordinary row names the item it acts on.
        const accessibilityLabel = props.overflowTriggerAccessibilityLabel ?? nameFrameOptions?.(props.title)
            ?? t('common.moreActionsFor', { title: props.title });
        const accessibilityHint = t('common.moreActionsHint');
        const toggleOverflow = () => setShowOverflow((v) => !v);
        const onRequestClose = () => setShowOverflow(false);
        const sections = showOverflow ? overflowActionSections.map((section, index) => {
            const custom = props.renderOverflowSection?.(section);
            const separated = index > 0 && section.title.length === 0;
            return <React.Fragment key={section.id}>{custom === undefined
                ? <ActionListSection title={section.title} actions={section.actions} separatorAbove={separated} />
                : custom}</React.Fragment>;
        }) : null;
        const content = sections && (props.renderOverflowSection
            ? <View ref={overflowRowsRef}>{sections}</View>
            : <ActionListMenu label={accessibilityLabel}>{sections}</ActionListMenu>);

        return (
            <View key="overflow" style={{ position: 'relative' }}>
                <View ref={overflowAnchorRef}>
                    {props.renderOverflowTrigger
                        ? props.renderOverflowTrigger({
                            open: showOverflow,
                            toggle: toggleOverflow,
                            testID: props.overflowTriggerTestID,
                            accessibilityLabel,
                            accessibilityHint,
                            ...(Platform.OS === 'web' ? { onKeyDown: (event: OverflowTriggerKeyEvent) => {
                                if (!handleOverflowTriggerKey(event.key, event)) return;
                                event.preventDefault();
                                event.stopPropagation();
                            } } : {}),
                        })
                        : (
                            <RowActionControl
                                controlRef={props.onOverflowTriggerFocusTargetChange}
                                testID={props.overflowTriggerTestID}
                                frame={actionControlFrame}
                                gap={gap}
                                focusColor={theme.colors.border.focus}
                                visuallyHidden={showOverflow && !props.renderOverflowSurface}
                                onPressIn={props.onActionPressIn}
                                onPress={toggleOverflow}
                                accessibilityLabel={accessibilityLabel}
                                accessibilityHint={accessibilityHint}
                                expanded={showOverflow}
                                onKeyDown={handleOverflowTriggerKey}
                            >
                                <Icon
                                    name="dots-three"
                                    size={iconSize + 2}
                                    color={theme.colors.button.secondary.tint}
                                />
                            </RowActionControl>
                        )}
                </View>

                {showOverflow && props.renderOverflowSurface ? props.renderOverflowSurface({ children: content, onRequestClose }) : showOverflow ? (
                    <Popover
                        open={showOverflow}
                        autoFocusOnOpen
                        anchorRef={overflowAnchorRef}
                        placement={overflowPlacement}
                        gap={10}
                        maxHeightCap={props.overflowMaxHeightCap ?? 280}
                        // The menu sizes to its rows up to this width: a one-line consequence ("A copy on another Home or
                        // project", "This widget only · Home uses Card") reads whole instead of ending in "…".
                        maxWidthCap={props.overflowMaxWidthCap ?? 320}
                        edgePadding={{ vertical: 8, horizontal: 8 }}
                        portal={overflowPortal}
                        boundaryRef={props.popoverBoundaryRef}
                        onRequestClose={onRequestClose}
                        backdrop={{ effect: 'blur', closeOnPan: true }}
                        {...(props.overflowPhoneSheet ? { phonePresentation: 'sheet' as const, accessibilityLabel: props.title,
                            ...(props.overflowPhoneSheet.subtitle ? { sheetSubtitle: props.overflowPhoneSheet.subtitle } : {}) } : {})}
                    >
                        {({ maxHeight, requestClose }) => {
                            requestPopoverCloseRef.current = requestClose;
                            return (
                                <FloatingOverlay
                                    maxHeight={maxHeight}
                                    keyboardShouldPersistTaps="always"
                                    edgeFades={{ top: true, bottom: true, size: 24 }}
                                    edgeIndicators={true}
                                >
                                    {content}
                                </FloatingOverlay>
                            );
                        }}
                    </Popover>
                ) : null}
            </View>
        );
    }, [actionControlFrame, gap, handleOverflowTriggerKey, iconSize, nameFrameOptions, overflowActionSections, overflowPlacement, overflowPortal, overflowRowsRef, props, showOverflow, theme.colors.border.focus, theme.colors.button.secondary.tint]);

    return (
        <View style={[styles.container, { gap }]}>
            {compact ? nonPinnedInlineActions.map(renderInlineAction) : (
                inlineActions.map((action, index) => (
                    <React.Fragment key={action.id}>
                        {props.leadingPinnedContent != null
                            && pinnedIds.has(action.id)
                            && !inlineActions.slice(0, index).some((candidate) => pinnedIds.has(candidate.id))
                            ? <View>{props.leadingPinnedContent}</View>
                            : null}
                        {renderInlineAction(action)}
                    </React.Fragment>
                ))
            )}

            {compact && hasOverflowActions && overflowPosition === 'beforePinned' ? (
                <>
                    {renderOverflow()}
                    {props.leadingPinnedContent != null ? <View>{props.leadingPinnedContent}</View> : null}
                    {pinnedActions.map(renderInlineAction)}
                </>
            ) : null}

            {compact && hasOverflowActions && overflowPosition === 'end' ? (
                <>
                    {props.leadingPinnedContent != null ? <View>{props.leadingPinnedContent}</View> : null}
                    {pinnedActions.map(renderInlineAction)}
                    {renderOverflow()}
                </>
            ) : null}

            {compact && !hasOverflowActions && pinnedActions.length > 0 ? (
                <>
                    {props.leadingPinnedContent != null ? <View>{props.leadingPinnedContent}</View> : null}
                    {pinnedActions.map(renderInlineAction)}
                </>
            ) : null}
        </View>
    );
}

type RowActionControlProps = Pick<HappierPressableProps,
    'testID' | 'disabled' | 'selected' | 'expanded' | 'accessibilityHint' | 'controlRef' | 'onKeyDown' | 'onPress' | 'onPressIn'
> & Readonly<{
    accessibilityLabel: string;
    frame: Readonly<{ width: number; height: number; borderRadius: number }>;
    gap: number;
    focusColor: string;
    visuallyHidden?: boolean;
    children: React.ReactNode;
}>;

/** Keep the row's circular inset ring and gap-bounded press frame. */
function RowActionControl({ frame, gap, focusColor, visuallyHidden, children, ...props }: RowActionControlProps) {
    const tooltip = useActionTooltip(props.expanded);
    return (
        <HappierPressable
            {...props}
            accessibilityRole="button"
            hitReach={{ left: gap / 2, right: gap / 2 }}
            style={({ focused }) => [
                stylesheet.actionControl,
                frame,
                visuallyHidden ? { opacity: 0 } : null,
                focusRingStyle({ focused, color: focusColor, placement: 'inset' }),
            ]}
            onPress={(event) => {
                event?.stopPropagation?.();
                props.onPress(event);
            }}
            onPressIn={(event) => {
                if (Platform.OS === 'web') tooltip.onPressIn();
                props.onPressIn?.(event);
            }}
            onHoverChange={(hovered) => { if (!hovered) tooltip.onHoverOut(); }}
            overlay={Platform.OS === 'web' ? ({ hovered, focused }) => (
                tooltip.isVisible({ hovered, focused }) ? (
                    <WebActionTooltip hovered={hovered} focused={focused}
                        activationKey={`${hovered}:${focused}`}
                        size={frame.width}
                        label={props.accessibilityLabel}
                        testID={props.testID ? `${props.testID}-tooltip` : undefined}
                    />
                ) : null
            ) : undefined}
        >
            {children}
        </HappierPressable>
    );
}

const stylesheet = StyleSheet.create({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    actionControl: {
        alignItems: 'center',
        justifyContent: 'center',
    },
});
