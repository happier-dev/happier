import type * as React from 'react';
import type { View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';

export type ResolvedPopoverPlacement = 'top' | 'bottom' | 'left' | 'right';
export type PopoverPlacement = ResolvedPopoverPlacement | 'auto' | 'auto-vertical' | 'auto-horizontal';
export type PopoverBackdropEffect = 'none' | 'dim' | 'blur';
export type PopoverOutsidePointerEventsMode = 'full' | 'above-anchor';
/** The Popover owner decides which dismissal paths return focus. */
export type PopoverCloseReason = 'dismiss' | 'selection' | 'escape' | 'back';

type WindowRect = Readonly<{ x: number; y: number; width: number; height: number }>;
export type PopoverWindowRect = WindowRect;

export type PopoverAnchor =
    | { readonly kind: 'view'; readonly ref: React.RefObject<View | HTMLElement | null> }
    | {
        readonly kind: 'rect';
        readonly rect: Readonly<{
            readonly left: number;
            readonly top: number;
            readonly width?: number;
            readonly height: number;
        }>;
        readonly coordinateSpace?: 'window';
    };

export type PopoverPortalOptions = Readonly<{
    /**
     * Web only: render the popover in a portal using fixed positioning.
     * Useful when the anchor is inside overflow-clipped containers.
     */
    web?: boolean | Readonly<{ target?: 'body' | 'boundary' | 'modal' }>;
    /**
     * Native only: render the popover in a portal host mounted near the app root.
     * This allows popovers to escape overflow clipping from lists/rows/scrollviews.
     */
    native?: boolean;
    /**
     * When true, the popover width is capped to the anchor width for top/bottom placements.
     * Defaults to true to preserve historical behavior. With `sizeToContent` the anchor width is
     * instead the popover's minimum width (within the content maximum), never its width.
     */
    matchAnchorWidth?: boolean;
    /**
     * With `matchAnchorWidth`, the narrowest the popover opens: a narrow field still hangs a picker wide enough
     * for its rows from its own edge (within the max-width cap and the boundary). Omitted: exactly the anchor's width.
     */
    anchoredMinWidth?: number;
    /**
     * Horizontal alignment relative to the anchor for top/bottom placements.
     * Defaults to 'start' to preserve historical behavior. `auto` hangs from the edge facing the larger
     * side of the boundary (start for a trigger on the left, end for one on the right).
     */
    anchorAlign?: 'start' | 'center' | 'end' | 'auto';
    /**
     * Vertical alignment relative to the anchor for left/right placements.
     * Defaults to 'center' for menus/tooltips.
     */
    anchorAlignVertical?: 'start' | 'center' | 'end';
    /**
     * Portal mode: size the popover to its content, between the Popover's `minWidth` (default
     * `CONTENT_SIZED_POPOVER_WIDTH.minPx`) and the max-width cap, instead of a fixed width.
     * Top/bottom: `anchorAlign: 'end'` keeps its right edge on the anchor's right edge, `'start'` its
     * left edge, and `'center'` centres the measured content on the anchor, clamped inside the
     * boundary (tooltips). Left/right: the edge nearest the anchor is pinned. For compact pickers
     * opened from a chip or button, and for tooltips. `available` uses the width available beside
     * the anchor, subject to any explicit Popover max-width cap, for content such as action bars.
     */
    sizeToContent?: boolean | 'available';
    /**
     * Layout strategy for top/bottom placements in portal mode.
     * - anchored: position and size the popover relative to the anchor
     * - boundary: align the popover to the effective boundary's left edge and width
     */
    topBottomLayout?: 'anchored' | 'boundary';
}>;

export type PopoverBackdropOptions = Readonly<{
    /**
     * Whether to render a full-screen layer behind the popover that intercepts taps.
     * Defaults to true.
     *
     * NOTE: when enabled, `onRequestClose` must be provided (Popover is controlled).
     */
    enabled?: boolean;
    /**
     * When true, blocks interactions outside the popover while it's open.
     *
     * - Web: defaults to `false` (popover behaves like a non-modal menu; outside clicks close it but
     *   still allow the underlying target to receive the event).
     * - Native: defaults to `true` (outside taps are intercepted by a full-screen Pressable).
     */
    blockOutsidePointerEvents?: boolean | 'above-anchor';
    /** Optional visual effect for the backdrop layer. */
    effect?: PopoverBackdropEffect;
    /**
     * When enabled (and when `effect` is `dim|blur`), keeps the anchor area visually “uncovered”
     * by the effect so the trigger stays crisp/visible.
     *
     * This is mainly intended for context-menu style popovers.
     */
    spotlight?: boolean | Readonly<{ padding?: number }>;
    /**
     * When provided (and when `effect` is `dim|blur` in portal mode), renders a visual overlay
     * positioned over the anchor *above* the backdrop effect. This avoids “cutout seams”
     * from spotlight-hole techniques and keeps the trigger crisp.
     *
     * Note: this overlay is visual-only and always uses `pointerEvents="none"`.
     */
    anchorOverlay?: React.ReactNode | ((params: Readonly<{ rect: WindowRect }>) => React.ReactNode);
    /** Extra styles applied to the backdrop layer. */
    style?: StyleProp<ViewStyle>;
    /**
     * When enabled, dragging on the backdrop will close the popover.
     * Useful for context-menu style popovers in scrollable screens.
     */
    closeOnPan?: boolean;
}>;

export type PopoverRenderProps = Readonly<{
    maxHeight: number;
    maxWidth: number;
    placement: ResolvedPopoverPlacement;
    /**
     * `sheet`: phone chrome names the content (a sheet's band, or the Back row of a view pushed inside a phone
     * popover) and owns its way out; callers omit their own title band and hover-only affordances.
     */
    presentation?: 'anchored' | 'sheet';
    /**
     * A submenu or row picker opened inside replaces this content in place, with a Back (a phone's popovers
     * and sheets). The content then drops hover intent: nothing hangs beside it to hover toward.
     */
    pushesSubmenus?: boolean;
    /**
     * Dismiss through the incumbent Popover lifecycle. Selection, Escape, and
     * Android Back restore the configured trigger; outside dismissal does not.
     */
    requestClose(reason: PopoverCloseReason): void;
}>;
