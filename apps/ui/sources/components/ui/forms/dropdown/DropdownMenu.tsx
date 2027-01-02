import * as React from 'react';
import { useDeviceType } from '@/utils/platform/responsive';
import { Platform, View, ViewStyle, StyleProp, TextStyle, type AccessibilityState, type LayoutChangeEvent } from 'react-native';
import { usePresentationWindowDimensions } from '@/utils/platform/responsive';
import { useUnistyles } from 'react-native-unistyles';

import { Popover, type PopoverAnchor, type PopoverPlacement, type PopoverRenderProps } from '@/components/ui/popover';
import { PhonePushedViewContext, type PhonePushedView } from '@/components/ui/popover/phonePushedView';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { POPOVER_PREFERRED_ROOM_PX } from '@/components/ui/popover/popoverPreferredRoom';
import { FloatingOverlay, type FloatingOverlayArrow } from '@/components/ui/overlays/FloatingOverlay';
import { t } from '@/text';
import type { SelectableRowVariant } from '@/components/ui/lists/SelectableRow';
import { SelectableMenuResults, type SelectableMenuResultsHandle, type SelectableMenuWebComposite } from '@/components/ui/forms/dropdown/SelectableMenuResults';
import { selectableMenuOptionId, type MenuItemSource, type SelectableMenuItemSource, type SelectableMenuCategoryDecorations, type SelectableMenuItem, type SelectableMenuSegments, type SelectableMenuSwatch } from '@/components/ui/forms/dropdown/selectableMenuTypes';
import { useSelectableMenu, CREATE_ITEM_ID } from '@/components/ui/forms/dropdown/useSelectableMenu';
import { openedFromKeyboard } from '@/components/ui/forms/dropdown/dropdownKeyboardOpen';
import { buildActionRowAccessibilityLabel } from '@/components/ui/lists/actionRowAccessibility';
import { Item, type ItemProps } from '@/components/ui/lists/Item';
import { useListPresentation } from '@/components/ui/lists/listPresentation';
import { useResolvedItemDensity } from '@/components/ui/lists/useResolvedItemDensity';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { KeyHint } from '@/components/ui/keyboard/KeyHint';
import { useHardwareKeyboard } from '@/components/ui/selectionList/useHardwareKeyboard';
import { useScrollRectIntoViewRegistry } from '@/components/ui/scroll/useScrollRectIntoView';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Typography } from '@/constants/Typography';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { iconMatchedSpinnerSize, isHappierFocusVisible } from '@happier-dev/plugin-ui/presentation';
import { useKeyboardHighlightHold } from './useKeyboardHighlightHold';
import { handleSubmenuBackKey, SUBMENU_POPOVER_GAP_PX, useSubmenuHoverIntent } from '@/components/ui/forms/dropdown/useSubmenuHoverIntent';

const DROPDOWN_ACTION_FRAME_FALLBACK_MS = 100;



/** A menu that is not tied to its trigger's width reads as a menu, not a sheet: this is its widest. */
export const DROPDOWN_MENU_MAX_WIDTH_PX = 320;
/**
 * A menu that hangs from a chip or button stands this far from it (WF-ACCEPT-1118B item 9, as the filter chip's own
 * chooser does); a field's menu, matched to the field's width, hangs flush from the field.
 */
const DROPDOWN_MENU_TRIGGER_GAP_PX = 6;
/**
 * A field's menu whose rows explain themselves (a subtitle under each choice) needs room to read them: a narrow
 * field hangs it at least this wide, from the edge facing the room (lab machine-sandboxes-1115 F1, 440).
 */
export const DESCRIBED_FIELD_MENU_MIN_WIDTH_PX = 440;
/** A subtitle this short is a fact, not an explanation: it fits a field-width menu row on one line. */
const SHORT_FIELD_MENU_SUBTITLE_CHARS = 36;
/**
 * A field's menu whose rows end in a state ("Connected", "Signed out") or that closes with a note reads a name, its
 * state and that note on one line each: a narrow field hangs it at least this wide (lab machine-pick-1204 o-2acc, 300).
 * On a phone it is the screen-wide panel instead of the field's width.
 */
export const STATED_FIELD_MENU_MIN_WIDTH_PX = 300;

export type DropdownMenuItem = Readonly<{
    id: string;
    testID?: string;
    title: string;
    /** Quiet words after a name on its own line ("Round 1 · 2:20 PM"): the name leads in medium weight. */
    titleNote?: string;
    subtitle?: string;
    /** Matched after the title and the description, never drawn (an Action's id). */
    searchText?: string;
    /** The subtitle's line clamp: a one-line preview rather than a description that wraps. */
    subtitleLines?: number;
    accessibilityLabel?: string;
    category?: string;
    icon?: React.ReactNode;
    shortcut?: string;
    /** A way out to a fuller search (a whole-list picker): listed after the matches while a query narrows the rest. */
    keepWhileSearching?: true;
    rightElement?: React.ReactNode;
    /** A trailing control with its own action, outside the row’s web press target. */
    rightElementOutsidePressable?: boolean;
    rowContainerStyle?: StyleProp<ViewStyle>;
    disabled?: boolean;
    disabledReason?: string | undefined;
    /** The title is code (a statement, a path): the mono face, two lines at most. */
    identifier?: boolean;
    /** An irreversible operation (delete, clear): the row's title takes the danger tone. */
    destructive?: boolean;
    /** Tree nesting in levels (a folder under its section): the row's content steps in, its fill keeps the full row. */
    treeDepth?: number;
    /** Current choice state, independent of keyboard highlight. */
    checked?: boolean;
    /** The empty trigger's placeholder ("Choose a branch"). Only actual choices appear in the menu. */
    prompt?: boolean;
    /**
     * One of several independent on/off choices (a menu's filters): a box that checks, announced as a checkbox,
     * so siblings that are on together never read as one radio choice.
     */
    multiSelect?: boolean;
    submenu?: DropdownMenuSubmenu;
    /** The row opens more than itself (a chooser's sheet) without a submenu: it takes the submenu row's own "›". */
    opensMore?: boolean;
    /** Present the item as a round colour choice instead of a text row (`title` stays its label). */
    swatch?: SelectableMenuSwatch;
    /**
     * 2–4 short choices of one setting as one segmented row (Lines 1 · 2 · 3), `title` naming it: choosing a segment
     * calls `onSelect` with the segment's id and leaves the menu open.
     */
    segments?: SelectableMenuSegments;
    /**
     * The item finishes its own work before the menu closes (it loads something first): selecting it
     * leaves this menu and its parents open; the owner closes them when it is ready.
     */
    keepMenuOpen?: boolean;
    /** The item's work is under way: its trailing slot shows the app's activity spinner. */
    loading?: boolean;
}>;

export type DropdownMenuSelection = Readonly<{ anchor: PopoverAnchor; primaryModifier?: true }>;

export type DropdownMenuFooterNote = Readonly<{ icon?: React.ComponentProps<typeof Icon>['name']; text: string; testID?: string }>;

export type DropdownMenuSubmenu = Readonly<{
    items: ReadonlyArray<DropdownMenuItem>;
    readChoices?: () => ReadonlyArray<DropdownMenuItem>;
    /** Selectable rows replace their level, sharing the in-place content submenu layout. */
    inPlace?: true;
    /**
     * Content instead of items (a filter editor, a picker): a phone pushes it, elsewhere it stands in place of
     * this menu's rows. A press or a key opens it, never a resting pointer. Choices inside it leave it open;
     * Back, Escape and Left return to the row that opened it.
     */
    renderContent?: (layout: PopoverRenderProps) => React.ReactNode;
    /** `none`: the content carries its own header, so a phone sheet's band shows only its Back. */
    sheetHeader?: 'none';
    placement?: PopoverPlacement;
    search?: boolean;
    searchPlaceholder?: string;
    emptyLabel?: string | null;
    maxHeightCap?: number;
    maxWidthCap?: number;
    /** Intent signal: the submenu is opening (preload what its items will need). Hover may repeat it. */
    onOpen?: () => void;
    /** Draw this submenu's category titles (a chooser titled by what it acts on), whatever its parent does. */
    showCategoryTitles?: boolean;
    /** Draw a hairline between this submenu's groups ("Sections" | New section…, Back to project). */
    separateCategories?: boolean;
    /**
     * The submenu's own name when it differs from the row that opens it ("Move “Client work” to" under "Move to
     * folder…"): its accessible name, and its title where a phone presents it as a sheet.
     */
    title?: string;
}>;

export type DropdownMenuCreateItemDisplay = Readonly<{
    title: string;
    titleNode?: React.ReactNode;
    subtitle?: string;
    subtitleNode?: React.ReactNode;
    category?: string;
    icon?: React.ReactNode;
    rightElement?: React.ReactNode;
    disabled?: boolean;
    rowContainerStyle?: StyleProp<ViewStyle>;
    titleStyle?: StyleProp<TextStyle>;
    subtitleStyle?: StyleProp<TextStyle>;
    leftGap?: number;
}>;

export type DropdownMenuItemTriggerConfig = Readonly<{
    title: string;
    icon?: React.ReactNode;
    /**
     * Fallback subtitle when no selected item subtitle is available, or when `showSelectedSubtitle` is false.
     */
    subtitle?: React.ReactNode;
    /**
     * When true (default), render the selected item's title in the right-side `detail`.
     */
    showSelectedDetail?: boolean;
    /**
     * When true (default), render the selected item's subtitle as the row subtitle.
     */
    showSelectedSubtitle?: boolean;
    /**
     * Optional: customize which detail string is shown (defaults to selected title).
     */
    detailFormatter?: (selectedItem: DropdownMenuItem | null) => string | null;
    /**
     * Optional: customize which subtitle is shown (defaults to selected subtitle or fallback subtitle).
     */
    subtitleFormatter?: (selectedItem: DropdownMenuItem | null) => React.ReactNode;
    /**
     * Page field only: how the bordered value box presents the current choice — a leading mark, a
     * quieter second half, a quieter value, and the invalid border for a value that no longer resolves.
     * `trailingRoomPx` keeps room before the caret for a control of its own (a voice's play button): the caller lays
     * it over the box, because the field is itself one button and can't hold another.
     */
    field?: Readonly<{ leading?: React.ReactNode; secondary?: string | null; quietValue?: boolean; invalid?: boolean; trailingRoomPx?: number }>;
    /** Page field only: what an empty choice asks for when the row knows its noun ("Choose the session"). */
    placeholder?: string;
    /**
     * Pass-through props for the underlying `Item` trigger (excluding computed fields).
     */
    itemProps?: Partial<
        Omit<ItemProps, 'title' | 'subtitle' | 'detail' | 'icon' | 'rightElement' | 'onPress' | 'showChevron' | 'selected'>
    >;
}>;

export type DropdownMenuProps = Readonly<{
    testID?: string;
    header?: React.ReactNode;
    footer?: React.ReactNode | ((selection: DropdownMenuSelection) => React.ReactNode);
    /** Domain rows before the menu actions, sharing the same scroll viewport. */
    leadingContent?: React.ReactNode;
    /**
     * One quiet line under the rows (where an account's key stays), set on the rows' own columns: its glyph in the
     * row-glyph column, its words just before the row titles, with the rows' own inset around it; without a glyph the
     * words start on the rows' inset. It follows `footer`.
     */
    footerNote?: DropdownMenuFooterNote;
    /** Replace rows with a domain chooser inside this menu's existing overlay and dismissal lifecycle. */
    renderContent?: (layout: PopoverRenderProps) => React.ReactNode;
    /** A custom chooser with its own scroll viewport. */
    contentOwnsScroll?: boolean;
    /**
     * The trigger element.
     * Prefer the render-prop form so DropdownMenu can provide a consistent `toggle()` helper.
     * A ref will be attached internally for anchoring (the trigger is rendered inside that host).
     */
    trigger?:
        | React.ReactNode
        | ((props: Readonly<{
            open: boolean;
            toggle: () => void;
            openMenu: () => void;
            closeMenu: () => void;
            selectedItem: DropdownMenuItem | null;
        }>) => React.ReactNode);
    /**
     * Convenience: render a standardized `Item`-style trigger. This is recommended for settings-style
     * select rows so the selected label and description are visible without opening the menu.
     */
    itemTrigger?: DropdownMenuItemTriggerConfig;
    open: boolean;
    onOpenChange: (next: boolean) => void;

    items: ReadonlyArray<DropdownMenuItem>;
    /** A large admitted inventory supplies lightweight metadata and materializes only demanded rows. */
    itemSource?: MenuItemSource<DropdownMenuItem>;
    /**
     * `selection.anchor` is what the menu hung from (its trigger, or `popoverAnchor`): an item that opens a
     * surface (Share…) hangs that surface from the same control once the menu has closed.
     */
    onSelect: (itemId: string, selection?: DropdownMenuSelection) => void;
    /** Destination row decoration defers web activation until press, leaving mouse-down available for dragging. */
    wrapItem?: (item: SelectableMenuItem, content: React.ReactNode) => React.ReactNode;
    /** Decorate the supplied row renderer. Declare independent controls in the item or row props. */
    renderItem?: React.ComponentProps<typeof SelectableMenuResults>['renderItem'];
    /** When false, selecting an item does not close the popover (useful for multi-select menus). */
    closeOnSelect?: boolean;
    /**
     * Optional: the currently-selected item ID. Used for initial keyboard highlight.
     * If it points to a disabled item, it is ignored.
     */
    selectedId?: string | null;

    /**
     * Visual style of rows:
     * - slim: compact action-list feel
     * - default: standard app row
     * - selectable: CommandPalette-style (hover/selected borders)
     */
    variant?: SelectableRowVariant;
    /** When true, shows a search field and enables keyboard navigation on web. */
    search?: boolean;
    searchPlaceholder?: string;
    /** The key that opens this menu, shown in its empty search field where there is a hardware keyboard. */
    searchShortcut?: string;
    /** Optional directory-owned query; ordinary menus retain their local search. */
    searchControl?: Parameters<typeof useSelectableMenu>[0]['searchControl'];
    /** What an empty menu says: a sentence, or a composed empty state; `null` draws nothing. */
    emptyLabel?: React.ReactNode;
    placement?: PopoverPlacement;
    /** Gap between the trigger and the menu (default 0 for dropdown feel). */
    gap?: number;
    maxHeightCap?: number;
    maxWidthCap?: number;
    /** Match the popover width to the trigger width in web portal mode (default true). */
    matchTriggerWidth?: boolean;
    /** A menu that matches its trigger never opens narrower than this, where the window has the room. */
    minWidth?: number;
    popoverBoundaryRef?: React.RefObject<any> | null;
    /**
     * The drawn field box of a page field select whose trigger the caller draws itself (`trigger`): its choices hang
     * from that box at its width, as an `itemTrigger` page field's do, on every screen.
     */
    fieldAnchorRef?: React.RefObject<View | null>;
    /**
     * Optional: anchor the popover to an external ref instead of the internal trigger host.
     * Useful for context menus that open from right-click/long-press on a row.
     */
    popoverAnchorRef?: React.RefObject<any> | null;
    /** A public trigger can own its focus target independently of the measurable anchor. */
    popoverFocusReturnRef?: React.RefObject<unknown>;
    popoverFollowScrollRef?: React.RefObject<unknown>;
    /**
     * Optional measured anchor supplied directly to Popover. Rect anchors are useful for menus
     * opened from a press inside a much larger or partially clipped trigger.
     */
    popoverAnchor?: PopoverAnchor;
    /**
     * Web-only: controls where the popover portal is mounted.
     * Defaults to Popover's behavior (which prefers the modal portal target when inside a modal).
     * Set to 'body' to allow menus to escape overflow-clipped modals.
     */
    popoverPortalWebTarget?: 'body' | 'modal' | 'boundary';
    /**
     * See `Popover.phonePresentation`: `sheet` makes a form-like menu (its own footer) the shared bottom sheet
     * on a phone, named by `popoverAccessibilityLabel`; otherwise every menu is the phone `panel`, and its
     * submenus push inside it. `anchored` keeps a short menu floating from its trigger on a phone, even inside
     * another panel, instead of replacing that panel's content (the model picker's source menu, owner 2026-11-18).
     */
    popoverPhonePresentation?: 'sheet' | 'panel' | 'anchored';
    popoverAccessibilityLabel?: string;
    /** The phone sheet's line under its title. */
    popoverSheetSubtitle?: string;
    /** The existing phone-sheet owner pins this below its scrolling menu rows. */
    popoverSheetFooter?: React.ReactNode;
    /** See `Popover.sheetHeightFraction`. */
    popoverSheetHeightFraction?: number;
    /** See `Popover.sheetHeader`. */
    popoverSheetHeader?: 'band' | 'none';
    overlayStyle?: ViewStyle;
    /** When true, renders the floating menu surface as an opaque solid theme surface rather than translucent glass. */
    solidOverlay?: boolean;
    /** Optional layout constraint for the internal trigger anchor wrapper (for example `maxWidth: '100%', flexShrink: 1, minWidth: 0` in a flex-row). */
    triggerWrapperStyle?: StyleProp<ViewStyle>;
    /** When true, category titles like "General" are rendered (default false). */
    showCategoryTitles?: boolean;
    /**
     * Titles for some category keys ("Pinned"); the other keys stay untitled sections. Giving it draws those
     * titles without turning every key into a heading.
     */
    categoryTitles?: Readonly<Record<string, string>>;
    /** Draw a hairline between untitled categories (choices, then operations). */
    separateCategories?: boolean;
    /** Hide the scroll-edge carets when they compete with menu group titles. Fades remain visible. */
    showEdgeIndicators?: boolean;
    /** Per titled category (keyed by its title): an identity mark beside the title and one quiet note under its rows. */
    categoryDecorations?: SelectableMenuCategoryDecorations;
    /** Extra bottom padding under the results list (defaults to 0; uses menu padding when `search` is enabled). */
    resultsPaddingBottom?: number;
    /** Render rows using the app `Item` component for perfect icon/typography parity. */
    rowKind?: 'selectableRow' | 'item';
    /** Pass-through props for `rowKind="item"` menu rows (excluding computed fields). */
    itemRowProps?: Partial<
        Omit<ItemProps, 'title' | 'subtitle' | 'icon' | 'rightElement' | 'selected' | 'disabled' | 'showChevron' | 'showDivider' | 'onPress'>
    >;
    /**
     * When true, the menu can open with no highlighted row (native touch-first context menus).
     * This avoids the first item looking "selected" on open.
     */
    allowEmptySelection?: boolean;
    /**
     * Optional arrow pointing back to the anchor (recommended for context menus).
     * When `true`, uses a default size. The arrow placement follows the resolved popover placement.
     */
    overlayArrow?: boolean | Readonly<{ size?: number }>;
    /**
     * Optional portal alignment override for top/bottom placements (horizontal).
     * Defaults to Popover's behavior (and DropdownMenu's historical 'start'). `auto` hangs from the edge facing the
     * larger side of the boundary.
     */
    popoverAnchorAlign?: 'start' | 'center' | 'end' | 'auto';
    /**
     * Optional portal alignment override for left/right placements (vertical).
     */
    popoverAnchorAlignVertical?: 'start' | 'center' | 'end';
    /**
     * Make the menu visually connect to the trigger (no gap; squared top corners; no top border).
     * Intended for "dropdown" inputs where the menu should feel like a single control.
     */
    connectToTrigger?: boolean;
    /**
     * When provided and the search query yields zero results, a synthetic "Add '{query}'" row is
     * shown. Selecting it (by tap or Enter) calls this callback with the trimmed query string.
     * Only meaningful when `search` is true.
     */
    onCreateItem?: ((query: string) => void) | null;
    /**
     * Optional: customize the synthetic create row ("Add ...") when `onCreateItem` is provided.
     * When omitted, a simple string label is used.
     */
    createItemDisplay?: ((query: string) => DropdownMenuCreateItemDisplay) | null;
    /** Set by a parent menu on its submenu: keyboard Left from the submenu returns to the parent. */
    onKeyboardBack?: () => void;
    /** Set by a parent menu on its submenu: the pointer entered or left this submenu's surface. */
    onSurfacePointerChange?: (inside: boolean, event: unknown) => void;
}>;

type DropdownTriggerAccessibilityProps = Readonly<{
    accessibilityRole?: unknown;
    role?: unknown;
    expanded?: boolean;
    accessibilityState?: AccessibilityState;
    'aria-expanded'?: boolean;
}>;

/**
 * A sheet titled by `title` drops the category heading that only repeats it; the category's rows stay.
 * Only while no titled group is drawn above it: after one, the heading is what keeps its rows out of that group.
 */
export function untitleSheetCategories<Category extends Readonly<{ title: string; items?: readonly unknown[] }>>(
    categories: readonly Category[],
    title: string | undefined,
): readonly Category[] {
    if (!title) return categories;
    let titledAbove = false;
    return categories.map((category) => {
        const drawn = category.items === undefined || category.items.length > 0;
        if (category.title === title && !titledAbove) return { ...category, title: '' };
        if (drawn && category.title.trim().length > 0) titledAbove = true;
        return category;
    });
}

function withExpandedTriggerState(trigger: React.ReactNode, open: boolean): React.ReactNode {
    if (!React.isValidElement<DropdownTriggerAccessibilityProps>(trigger)) return trigger;
    // A role-less layout box around the real control (a header holding a grip and a ⋯) is not the
    // control: aria-expanded on it is never announced (axe aria-allowed-attr). The control inside
    // carries its own expanded state.
    if (trigger.type === View && trigger.props.accessibilityRole == null && trigger.props.role == null) return trigger;

    if (typeof trigger.type === 'string' && trigger.type === trigger.type.toLowerCase()) {
        return React.cloneElement(trigger, { 'aria-expanded': open });
    }

    return React.cloneElement(trigger, {
        expanded: open,
        accessibilityState: {
            ...trigger.props.accessibilityState,
            expanded: open,
        },
        'aria-expanded': open,
    });
}

const NO_SELECTABLE_ITEMS: ReadonlyArray<SelectableMenuItem> = Object.freeze([]);
/**
 * The open menu a dropdown is drawn inside (a page control folded into a phone's `⋯`): a choice that closes the
 * inner menu closes this one too, as a choice in its own submenu does. A row that keeps its menu open keeps both.
 */
const EnclosingMenuCloseContext = React.createContext<(() => void) | null>(null);
const TRIGGER_WRAPPER_STYLE: ViewStyle = { position: 'relative' };

/**
 * Names the Back a menu's surface leads with: its content submenu's while one stands in place, else the one of the
 * phone view this menu is pushed in. It reads that view here, inside the popover: the menu itself mounts outside it.
 */
function MenuPushedView(props: Readonly<{ view: PhonePushedView | null; children: React.ReactNode }>) {
    const pushed = React.useContext(PhonePushedViewContext);
    return <PhonePushedViewContext.Provider value={props.view ?? pushed}>{props.children}</PhonePushedViewContext.Provider>;
}

/**
 * A content submenu's body (a form or a picker), on its menu's padding. Left from inside it returns to its row
 * (`handleSubmenuBackKey`). A phone pushes it; elsewhere it stands in place of the level it came from
 * (`inPlace`): it opens on its first field, and Escape goes back one level before the menu closes.
 */
function SubmenuContent(props: Readonly<{
    layout: PopoverRenderProps;
    render: (layout: PopoverRenderProps) => React.ReactNode;
    back: () => void;
    paddingPx: number;
    inPlace?: Readonly<{ minWidthPx: number | null }>;
    focusOpeningField?: false;
}>) {
    const { back, inPlace } = props;
    const frameRef = React.useRef<View>(null);
    useEscapeLayer({
        enabled: inPlace !== undefined,
        priority: ESCAPE_LAYER_PRIORITIES.popover,
        allowEditableTarget: true,
        onBrowserBack: back,
        onEscape: () => {
            back();
            return true;
        },
    });
    const opensOnField = inPlace !== undefined && props.focusOpeningField !== false;
    React.useEffect(() => {
        if (!opensOnField || Platform.OS !== 'web') return;
        const frame = frameRef.current as unknown as HTMLElement | null;
        (frame?.querySelector<HTMLElement>('input, textarea, select') ?? frame?.querySelector<HTMLElement>('button, [tabindex="0"]'))?.focus();
    }, [opensOnField]);
    return (
        <View
            ref={frameRef}
            testID="dropdown-submenu-content"
            style={{ padding: props.paddingPx, ...(inPlace?.minWidthPx ? { minWidth: inPlace.minWidthPx } : {}) }}
            // react-native-web forwards key events on a View; RN's ViewProps does not declare them.
            {...{ onKeyDown: (event: unknown) => { handleSubmenuBackKey(event, back); } }}
        >
            {/* A form's own pickers answer the form: choosing in one leaves the form and its menu open. */}
            <EnclosingMenuCloseContext.Provider value={null}>
                {props.render(inPlace ? { ...props.layout, requestClose: back } : props.layout)}
            </EnclosingMenuCloseContext.Provider>
        </View>
    );
}
/** In a sheet a row's submenu opens by press only (hover would push it under the pointer). */
const IGNORE_SHEET_HOVER = () => {};

export function DropdownMenu(props: DropdownMenuProps) {
    return <DropdownMenuLevel {...props} />;
}

type DropdownMenuLevelProps = Readonly<{
    levelLayout?: PopoverRenderProps;
    focusOpeningChoice?: boolean;
}>;

/** Whether the chosen row stays in its menu, at any depth: each level hands its row up through the levels over it. */
function keepsMenuOpen(items: readonly DropdownMenuItem[] | undefined, itemId: string): boolean {
    return items?.some((item) => item.id === itemId ? item.keepMenuOpen === true : keepsMenuOpen(item.submenu?.items, itemId)) ?? false;
}

function DropdownMenuLevel({ levelLayout, focusOpeningChoice, ...props }: DropdownMenuProps & DropdownMenuLevelProps) {
    const { theme } = useUnistyles();
    const anchorRef = React.useRef<View>(null);
    // Configuration selects keep one bordered field treatment at every width. Item's measured
    // adaptive layout moves the field below the label when the row has no room beside it.
    // Menus, sheets and grouped lists retain their grouped trigger.
    const isPagePresentation = useListPresentation() === 'page';
    const pageTrigger = isPagePresentation ? 'field' : null;
    // A page field's choices hang from the drawn field box at its width, not from the whole row around it.
    const fieldBoxRef = React.useRef<View>(null);
    const fieldAnchored = (Boolean(props.itemTrigger) && pageTrigger === 'field' || Boolean(props.fieldAnchorRef)) && !props.popoverAnchor;
    const menuItems = props.itemSource?.items ?? props.items;
    const resolvedAnchorRef = props.popoverAnchorRef ?? (fieldAnchored ? props.fieldAnchorRef ?? fieldBoxRef : anchorRef);
    const findMenuItem = React.useCallback((id: string) => {
        if (!props.itemSource) return menuItems.find((item) => item.id === id);
        const index = props.itemSource.indexById.get(id);
        return index === undefined ? undefined : props.itemSource.getItem(index);
    }, [menuItems, props.itemSource]);

    const resolvedTriggerDensity = useResolvedItemDensity(props.itemTrigger?.itemProps?.density);

    // A select (an item trigger naming a value) checks its current value as the one choice among its rows, searched or
    // not. An empty value is a choice too when a row stands for it (an explicit "None"); otherwise it means nothing is chosen.
    const selectedId = typeof props.selectedId === 'string' ? props.selectedId.trim() : null;
    const currentRow = selectedId === null ? undefined : findMenuItem(selectedId);
    const selectCheckedId = props.itemTrigger && selectedId !== null && !currentRow?.prompt && (selectedId !== '' || currentRow)
        ? selectedId : null;
    const triggerPrompt = props.itemTrigger
        ? currentRow?.prompt ? currentRow : !selectedId && !currentRow ? menuItems.find(item => item.prompt) : undefined
        : undefined;

    const schedule = React.useCallback((cb: () => void, fallbackDelayMs = 0) => {
        // Let the current press and any menu teardown finish before opening or committing.
        // Note: some runtimes can throttle or suppress `requestAnimationFrame` (background tabs,
        // headless automation, etc). Always also schedule a timeout fallback so the menu can open
        // even if rAF never fires. Closing actions delay that fallback so it cannot beat a
        // healthy foreground frame and launch the next overlay before teardown commits.
        let fired = false;
        const runOnce = () => {
            if (fired) return;
            fired = true;
            cb();
        };
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(runOnce);
        }
        setTimeout(runOnce, fallbackDelayMs);
    }, []);
    const openMenu = React.useCallback(() => {
        schedule(() => props.onOpenChange(true));
    }, [props, schedule]);
    const closeMenu = React.useCallback(() => props.onOpenChange(false), [props]);
    const toggle = React.useCallback(() => {
        if (props.open) {
            props.onOpenChange(false);
            return;
        }
        openMenu();
    }, [openMenu, props]);

    const selectedItemForTrigger = selectedId && currentRow && !currentRow.disabled ? currentRow : null;

    const fieldInvalid = props.itemTrigger?.field?.invalid === true;
    const itemTriggerTestId = props.itemTrigger ? (props.itemTrigger.itemProps?.testID ?? props.testID) : undefined;
    const triggerWrapperTestId = props.itemTrigger && !props.itemTrigger.itemProps?.testID ? undefined : props.testID;
    const fieldColors = React.useMemo(
        () => (pageTrigger === 'field' ? resolveFieldBoxColors(theme, fieldInvalid ? 'invalid' : 'idle') : undefined),
        [fieldInvalid, pageTrigger, theme],
    );
    // A page field names whatever is stored, including an option that can no longer be chosen; only
    // an empty selection asks for a choice.
    const pageSelectedItem = pageTrigger && selectedId ? currentRow : undefined;
    const triggerNode = React.useMemo(() => {
        if (props.itemTrigger) {
            const cfg = props.itemTrigger;
            const showSelectedDetail = cfg.showSelectedDetail !== false;
            const showSelectedSubtitle = cfg.showSelectedSubtitle !== false;
            const selectedOption = triggerPrompt ? null : selectedItemForTrigger;
            const formattedDetail = !triggerPrompt && (showSelectedDetail || pageTrigger)
                ? (cfg.detailFormatter ? cfg.detailFormatter(selectedOption) : selectedOption?.title ?? null)
                : null;
            // A page field always shows the value; `showSelectedDetail: false` only means the grouped
            // row carries it in its description instead.
            const detail = pageTrigger && !triggerPrompt ? (formattedDetail || pageSelectedItem?.title || null) : formattedDetail;
            const resolvedSubtitle =
                cfg.subtitleFormatter
                    ? cfg.subtitleFormatter(selectedOption)
                    : (showSelectedSubtitle ? (selectedOption?.subtitle ?? cfg.subtitle ?? null) : (cfg.subtitle ?? null));
            // The field shows the value, so a description that only restates it is dropped.
            const subtitle = pageTrigger && detail && resolvedSubtitle === detail ? null : resolvedSubtitle;

            return (
                <Item
                    title={cfg.title}
                    subtitle={subtitle ?? undefined}
                    icon={cfg.icon}
                    detail={undefined}
                    rightElement={renderDropdownItemTriggerRightElement({
                        detail,
                        open: props.open,
                        detailColor: theme.colors.text.secondary,
                        chevronColor: theme.colors.text.secondary,
                        detailDensity: resolvedTriggerDensity,
                        field: fieldColors,
                        boxRef: fieldAnchored ? fieldBoxRef : undefined,
                        placeholder: triggerPrompt?.title ?? (pageTrigger ? cfg.placeholder ?? t('common.choose') : undefined),
                        placeholderColor: theme.colors.input.placeholder,
                        // A field its row places under the label spans the row, like every stacked control.
                        fieldSpan: cfg.itemProps?.accessoryLayout === 'stacked' ? 'row' : pageTrigger ? 'column' : 'content',
                        ...(pageTrigger === 'field' && cfg.field ? {
                            leading: cfg.field.leading,
                            secondary: cfg.field.secondary ?? null,
                            quietValue: cfg.field.quietValue === true,
                            trailingRoomPx: cfg.field.trailingRoomPx,
                            secondaryColor: theme.colors.text.tertiary,
                            quietValueColor: theme.colors.text.secondary,
                        } : {}),
                    })}
                    // Page triggers measure the row (R9): a narrow row puts the value under the
                    // label rather than pushing it off the side of the screen.
                    accessoryLayout={pageTrigger ? 'adaptive' : undefined}
                    fieldAccessory={pageTrigger ? true : undefined}
                    onPress={toggle}
                    showChevron={false}
                    selected={false}
                    // The value sits in the accessory, so the row's own name has to say it.
                    accessibilityLabel={buildActionRowAccessibilityLabel([cfg.title, subtitle === detail ? null : subtitle, detail])}
                    {...(cfg.itemProps ?? {})}
                    {...(itemTriggerTestId !== undefined ? { testID: itemTriggerTestId } : {})}
                    accessibilityExpanded={props.open}
                    webRole={cfg.itemProps?.webRole ?? 'button'}
                    density={resolvedTriggerDensity}
                />
            );
        }

        if (typeof props.trigger === 'function') {
            return withExpandedTriggerState(props.trigger({
                open: props.open,
                toggle,
                openMenu,
                closeMenu,
                selectedItem: selectedItemForTrigger,
            }), props.open);
        }
        return withExpandedTriggerState(props.trigger, props.open);
    }, [closeMenu, fieldAnchored, fieldColors, itemTriggerTestId, openMenu, pageSelectedItem, pageTrigger, props.itemTrigger, props.open, props.trigger, resolvedTriggerDensity, selectedItemForTrigger, theme.colors.input.placeholder, theme.colors.text.secondary, theme.colors.text.tertiary, toggle, triggerPrompt]);

    return (
        <View
            ref={anchorRef}
            testID={triggerWrapperTestId}
            // Ensure this wrapper exists in the native hierarchy so `measureInWindow` is reliable.
            // Without this, RN can "collapse" the View and measurement can return 0x0, causing
            // dropdowns to overlap their trigger (notably on iOS).
            collapsable={false}
            style={props.triggerWrapperStyle ? [TRIGGER_WRAPPER_STYLE, props.triggerWrapperStyle] : TRIGGER_WRAPPER_STYLE}
        >
            {triggerNode}
            {props.open ? (
                <DropdownMenuOpenPopover
                    props={props}
                    theme={theme}
                    menuItems={menuItems}
                    findMenuItem={findMenuItem}
                    fieldAnchored={fieldAnchored}
                    resolvedAnchorRef={resolvedAnchorRef}
                    selectCheckedId={selectCheckedId}
                    schedule={schedule}
                    levelLayout={levelLayout}
                    focusOpeningChoice={focusOpeningChoice}
                />
            ) : null}
        </View>
    );
}

/**
 * Open-only menu host: window dimensions, hardware-keyboard detection, reduced-motion,
 * device-type, search/filter state, scroll registry and submenu hover intent mount only
 * while the menu is actually open so closed row/form triggers pay zero idle subscriptions.
 */
function DropdownMenuOpenPopover(hostProps: DropdownMenuLevelProps & Readonly<{
    props: DropdownMenuProps;
    theme: ReturnType<typeof useUnistyles>['theme'];
    menuItems: ReadonlyArray<DropdownMenuItem>;
    findMenuItem: (id: string) => DropdownMenuItem | undefined;
    fieldAnchored: boolean;
    resolvedAnchorRef: React.RefObject<any>;
    selectCheckedId: string | null;
    schedule: (cb: () => void, fallbackDelayMs?: number) => void;
}>) {
    const {
        props,
        theme,
        menuItems,
        findMenuItem,
        fieldAnchored,
        resolvedAnchorRef,
        selectCheckedId,
        schedule,
        levelLayout,
        focusOpeningChoice,
    } = hostProps;
    // Keycaps name a key: with no hardware keyboard they only take width from the row.
    const hasHardwareKeyboard = useHardwareKeyboard();
    const phone = useDeviceType() === 'phone';
    const phoneField = fieldAnchored && phone && props.popoverPhonePresentation === undefined;
    // Rows that end in a state, or a closing note, need room to read on one line (STATED_FIELD_MENU_MIN_WIDTH_PX).
    const statedFieldMenu = fieldAnchored && (props.footerNote !== undefined || menuItems.some((item) => item.rightElement !== undefined));
    const selection = React.useMemo<DropdownMenuSelection>(() => ({ anchor: props.popoverAnchor ?? { kind: 'view', ref: resolvedAnchorRef } }),
        [props.popoverAnchor, resolvedAnchorRef]);
    const [submenuAnchorsRef] = React.useState(() => ({ current: new Map<string, React.RefObject<unknown>>() }));
    const [activeSubmenu, setActiveSubmenu] = React.useState<{
        itemId: string;
        anchorRef: React.RefObject<unknown>;
        keyboard: boolean;
    } | null>(null);
    // On a phone every menu is the anchored panel (owner R2): above or below its trigger, spanning the screen
    // less its gutters, with submenus pushing inside it. A desktop width or a side placement left a plain menu
    // narrow, or at the top of the screen beside a trigger near the bottom (NATIVE-SWEEP L10).
    // `anchored` is the plain anchored popover path, which leaves `Popover` without a phone presentation.
    const requestedPhonePresentation = props.popoverPhonePresentation ?? (phoneField && !statedFieldMenu && !props.minWidth ? 'anchored' : 'panel');
    const phonePresentation = requestedPhonePresentation === 'anchored' ? undefined : requestedPhonePresentation;

    const rowVariant: SelectableRowVariant = props.variant ?? 'slim';
    const createItemDisplay = props.createItemDisplay ?? null;
    const matchTriggerWidth = props.matchTriggerWidth ?? true;
    const maxWidthCap = props.maxWidthCap ?? (matchTriggerWidth ? 1024 : DROPDOWN_MENU_MAX_WIDTH_PX);
    // Only rows that explain themselves need the wider menu; a short fact under a choice (an email, "Deployed Nov 29")
    // reads at the field's own width, hanging flush from it (DESIGN-ACCEPT-WIZARD-1201 #10/#11).
    const describedFieldMenu = matchTriggerWidth && menuItems.some((item) => !item.prompt
        && typeof item.subtitle === 'string' && item.subtitle.length > SHORT_FIELD_MENU_SUBTITLE_CHARS);
    const menuMinWidth = Math.max(props.minWidth ?? 0, describedFieldMenu ? DESCRIBED_FIELD_MENU_MIN_WIDTH_PX
        : statedFieldMenu ? STATED_FIELD_MENU_MIN_WIDTH_PX : 0);
    // A menu is as tall as its content and the window allow (the Popover clamps to the room on its
    // side); it never cuts a list off at a fixed height. A caller's explicit cap still wins.
    const { height: windowHeight } = usePresentationWindowDimensions();
    const maxHeightCap = props.maxHeightCap ?? windowHeight;
    const placementMinSpace = props.maxHeightCap ?? POPOVER_PREFERRED_ROOM_PX;
    const contentPadding = rowVariant === 'slim' ? 12 : 16;
    const resultsPaddingBottom = typeof props.resultsPaddingBottom === 'number'
        ? props.resultsPaddingBottom
        : (props.search ? contentPadding : 0);
    const requestedPlacement = props.placement ?? 'auto-vertical';
    const edgePadding = React.useMemo(() => {
        // Popover `edgePadding` is implemented as container padding (transparent background).
        // For left/right menus this creates visible empty space above/below the overlay, which looks
        // like a "mystery bottom padding" on context menus. Disable edge padding for side placements.
        if (requestedPlacement === 'left' || requestedPlacement === 'right') return 0;

        // When the menu is meant to visually "connect" to the trigger, horizontal edge padding
        // creates an inset that makes the popover look misaligned. Keep vertical breathing room.
        if (props.connectToTrigger || matchTriggerWidth) return { vertical: 8, horizontal: 0 } as const;
        return { vertical: 8, horizontal: 8 } as const;
    }, [matchTriggerWidth, props.connectToTrigger, requestedPlacement]);

    const toSelectableItem = (item: DropdownMenuItem): SelectableMenuItem => {
        // A submenu with no rows still opens when it says why (its empty line) or loads them on open.
        const hasSubmenu = Boolean(item.submenu && (item.submenu.items.length > 0 || item.submenu.readChoices || item.submenu.renderContent
            || item.submenu.emptyLabel || item.submenu.onOpen));
        return {
            id: item.id,
            testID: item.testID,
            title: item.title,
            ...(item.titleNote ? { titleNode: <><Text emphasis="medium">{item.title}</Text>
                <Text style={{ color: theme.colors.text.secondary }}>{` · ${item.titleNote}`}</Text></> } : {}),
            subtitle: item.subtitle,
            ...(item.searchText !== undefined ? { searchText: item.searchText } : {}),
            ...(item.subtitleLines !== undefined ? { rowSubtitleLines: item.subtitleLines } : {}),
            accessibilityLabel: item.accessibilityLabel,
            category: item.category,
            disabled: item.disabled,
            disabledReason: item.disabledReason,
            checked: item.checked ?? (selectCheckedId === null ? undefined : item.id === selectCheckedId),
            multiSelect: item.multiSelect,
            swatch: item.swatch,
            segments: item.segments,
            ...(item.keepWhileSearching ? { keepWhileSearching: true as const } : {}),
            // A pending row with an icon draws its spinner in the icon's place, so the title and subtitle keep
            // their width and nothing re-wraps while it works; a row without one takes it on the trailing edge.
            left: item.loading && item.icon
                ? <ActivitySpinner size={iconMatchedSpinnerSize(16)} color={theme.colors.text.secondary} />
                : item.icon ?? null,
            rowContainerStyle: item.rowContainerStyle,
            ...(item.treeDepth ? { treeDepth: item.treeDepth } : {}),
            // A field's choices are values like the one its box shows: one line each, cut at the field's width.
            ...(fieldAnchored ? { rowTitleLines: 1 } : item.identifier ? { rowTitleLines: 2 } : {}),
            ...(item.identifier || item.destructive ? { rowTitleStyle: [item.identifier ? Typography.mono() : null,
                item.destructive ? { color: theme.colors.state.danger.textForeground } : null] } : {}),
            right: item.loading && !item.icon
                ? <ActivitySpinner size={iconMatchedSpinnerSize(16)} color={theme.colors.text.secondary} />
                : item.rightElement
                ? item.rightElement
                : hasSubmenu || item.opensMore
                    ? <Icon name="caret-right" size={16} color={theme.colors.text.secondary} />
                    : item.shortcut && hasHardwareKeyboard
                        ? <KeyHint label={item.shortcut} tone="menu" />
                        : null,
            hasSubmenu,
            rightElementOutsidePressable: item.rightElementOutsidePressable,
        };
    };
    const selectableItems = React.useMemo(() => {
        const items: SelectableMenuItem[] = [];
        for (const item of menuItems) {
            if (!item.prompt) items.push(toSelectableItem(item));
        }
        return items;
    }, [fieldAnchored, hasHardwareKeyboard, menuItems, selectCheckedId, theme.colors.state.danger.textForeground, theme.colors.text.secondary]);
    const itemSource = props.itemSource;
    const sourceHasPrompts = selectableItems.length !== menuItems.length;
    const selectableItemSource: SelectableMenuItemSource | undefined = itemSource ? {
        items: selectableItems,
        indexById: sourceHasPrompts ? new Map(selectableItems.map((item, index) => [item.id, index])) : itemSource.indexById,
        getItem(index) {
            const visibleItem = selectableItems[index];
            if (!visibleItem) return undefined;
            const sourceIndex = sourceHasPrompts ? itemSource.indexById.get(visibleItem.id) : index;
            const item = sourceIndex === undefined ? undefined : itemSource.getItem(sourceIndex);
            return item ? toSelectableItem(item) : undefined;
        },
    } : undefined;

    const closeOnSelect = props.closeOnSelect !== false;
    const onRequestClose = React.useCallback(() => props.onOpenChange(false), [props]);
    const requestPopoverCloseRef = React.useRef<PopoverRenderProps['requestClose']>(onRequestClose);
    const closeEnclosingMenu = React.useContext(EnclosingMenuCloseContext);
    // Restore through the same owner as Escape, before a chosen item's deferred action can deliberately move
    // focus into its own dialog or pane; a menu this one is drawn inside closes with it.
    const closeForChoice = React.useCallback(() => {
        requestPopoverCloseRef.current('selection');
        closeEnclosingMenu?.();
    }, [closeEnclosingMenu]);
    const isSubmenuAnchorReady = React.useCallback((itemAnchorRef: React.RefObject<unknown>) => {
        const current = itemAnchorRef.current as { getBoundingClientRect?: () => { width?: number; height?: number } } | null;
        if (!current) return false;
        if (Platform.OS !== 'web') return true;
        if (typeof current.getBoundingClientRect !== 'function') return true;
        try {
            const rect = current.getBoundingClientRect();
            return Number.isFinite(rect?.width) && Number.isFinite(rect?.height) && (rect.width ?? 0) > 0 && (rect.height ?? 0) > 0;
        } catch {
            return false;
        }
    }, []);

    const activeSubmenuItem = React.useMemo((): DropdownMenuItem | null => {
        if (!activeSubmenu) return null;
        return findMenuItem(activeSubmenu.itemId) ?? null;
    }, [activeSubmenu, findMenuItem]);
    const openSubmenu = activeSubmenuItem?.submenu;
    // A form or picker never cascades: a third panel has no room beside a toolbar near the window's edge.
    const contentSubmenu = openSubmenu?.renderContent || openSubmenu?.inPlace ? openSubmenu : null;
    // A picker that draws its own header (`sheetHeader: 'none'`) keeps its own insets and its own title.
    const contentOwnsHeader = contentSubmenu?.sheetHeader === 'none';
    const contentTitle = contentOwnsHeader ? undefined : contentSubmenu?.title ?? activeSubmenuItem?.title;
    const levelWidthPxRef = React.useRef<number | null>(null);
    const activeSubmenuItems = React.useMemo(() => openSubmenu?.readChoices?.() ?? openSubmenu?.items,
        [openSubmenu]);

    const resultsRef = React.useRef<SelectableMenuResultsHandle>(null);
    const returnToItemIdRef = React.useRef<string | null>(null);
    const backFromContent = React.useCallback(() => {
        returnToItemIdRef.current = activeSubmenu?.itemId ?? null;
        setActiveSubmenu(null);
    }, [activeSubmenu]);
    const contentView = React.useMemo<PhonePushedView>(
        () => ({ ...(contentTitle === undefined ? {} : { title: contentTitle }), back: backFromContent }),
        [backFromContent, contentTitle],
    );
    const searchable = props.search === true;
    const compositeId = React.useId();
    const webComposite = React.useMemo<SelectableMenuWebComposite | undefined>(() => {
        if (Platform.OS !== 'web' || props.renderContent) return undefined;
        let mixed = props.itemRowProps?.rightElementOutsidePressable === true;
        let checkedCount = 0;
        let hasCheckedChoices = false;
        let multiSelectable = false;
        for (const item of selectableItems) {
            mixed ||= Boolean(item.segments || item.swatch || item.rightElementOutsidePressable);
            hasCheckedChoices ||= item.checked !== undefined;
            multiSelectable ||= item.multiSelect === true;
            if (item.checked === true) checkedCount++;
        }
        return {
            id: compositeId,
            role: mixed ? 'group' : searchable ? 'listbox' : 'menu',
            label: props.popoverAccessibilityLabel ?? props.itemTrigger?.title ?? t(searchable ? 'common.choose' : 'common.moreActions'),
            hasCheckedChoices,
            multiSelectable: multiSelectable || checkedCount > 1,
        };
    }, [compositeId, props.itemRowProps?.rightElementOutsidePressable, props.itemTrigger?.title, props.popoverAccessibilityLabel,
        props.renderContent, searchable, selectableItems]);
    // A searched menu keeps the height it opened at: narrowing to a few rows (or none) never shrinks the
    // overlay, so it neither jumps away from its trigger nor re-places itself while the person types.
    const [resultsMinHeight, setResultsMinHeight] = React.useState(0);
    const onResultsLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = event.nativeEvent.layout.height;
        setResultsMinHeight((current) => (height > current ? height : current));
    }, []);
    const keyboardHighlight = useKeyboardHighlightHold();
    const followKeyboardSelection = React.useCallback((index: number) => {
        keyboardHighlight.hold();
        if (!searchable) resultsRef.current?.focusItem(index, { reveal: true });
    }, [keyboardHighlight, searchable]);
    const {
        searchQuery,
        selectedIndex,
        scrollTargetId,
        filteredCategories,
        allItems: filteredItems,
        inputRef,
        handleSearchChange,
        handleKeyPress,
        setSelectedIndex,
    } = useSelectableMenu({
        items: selectableItems,
        itemSource: selectableItemSource,
        onRequestClose,
        categoryTitles: props.categoryTitles,
        open: true,
        initialSelectedId: props.selectedId ?? null,
        onCreateItem: props.onCreateItem ?? null,
        allowEmptySelection: props.allowEmptySelection ?? false,
        enableTypeahead: props.search !== true,
        searchControl: props.searchControl,
        onKeyboardSelectionChange: followKeyboardSelection,
        createItemFactory: createItemDisplay
            ? ((query) => {
                const display = createItemDisplay(query);
                return {
                    title: display.title,
                    titleNode: display.titleNode,
                    subtitle: display.subtitle,
                    subtitleNode: display.subtitleNode,
                    category: display.category,
                    left: display.icon ?? null,
                    right: display.rightElement ?? null,
                    disabled: display.disabled,
                    rowContainerStyle: display.rowContainerStyle,
                    rowTitleStyle: display.titleStyle,
                    rowSubtitleStyle: display.subtitleStyle,
                    leftGap: display.leftGap,
                };
            })
            : null,
    });
    // An empty list says what is missing ("No labels yet"); a search that finds nothing says only that.
    const emptyLabel = props.emptyLabel !== null && searchQuery.trim() !== '' ? t('common.noMatches')
        : props.emptyLabel === undefined ? t('common.noMatches') : props.emptyLabel;

    // The menu's results keep one identity per filter result, so its row structure is rebuilt only when they change.
    const sheetCategories = React.useMemo(
        () => untitleSheetCategories(filteredCategories, props.popoverAccessibilityLabel),
        [filteredCategories, props.popoverAccessibilityLabel],
    );
    const [keyboardOpening] = React.useState(() => Platform.OS === 'web' && (
        focusOpeningChoice || (
            isHappierFocusVisible() && openedFromKeyboard(typeof document === 'undefined' ? null : document.activeElement)
        )
    ));
    const openingRowRef = React.useRef<{ focus: () => void } | null>(null);
    const openingChoiceIndexRef = React.useRef(selectedIndex);
    openingChoiceIndexRef.current = selectedIndex;
    const submenuOpeningPendingRef = React.useRef(focusOpeningChoice && !searchable);
    const bindResults = React.useCallback((results: SelectableMenuResultsHandle | null) => {
        resultsRef.current = results;
        openingRowRef.current = results && openingChoiceIndexRef.current >= 0
            ? { focus: () => results.focusItem(openingChoiceIndexRef.current) }
            : null;
        if (submenuOpeningPendingRef.current && openingRowRef.current) {
            submenuOpeningPendingRef.current = false;
            openingRowRef.current.focus();
        }
    }, []);
    // Back from a content level gives focus to the row that opened it, once the rows are drawn again.
    React.useEffect(() => {
        const itemId = returnToItemIdRef.current;
        if (itemId === null || activeSubmenu) return;
        returnToItemIdRef.current = null;
        resultsRef.current?.focusItem(filteredItems.findIndex((item) => item.id === itemId));
    }, [activeSubmenu, filteredItems]);
    // A pointer open highlights no row until the person hovers or uses the keyboard: a resting highlight on the first
    // row reads as a choice already made. A menu opened from the keyboard shows where the keys will move from.
    const [highlightVisible, setHighlightVisible] = React.useState(Boolean(keyboardOpening));
    const handleResultsSelectionChange = React.useCallback((index: number) => {
        setHighlightVisible(true);
        setSelectedIndex(index);
    }, [setSelectedIndex]);

    const resultScroll = useScrollRectIntoViewRegistry({
        activeKey: scrollTargetId,
        padding: theme.space.s8,
        // The row the keys reach is there at once: gliding through a list of hundreds takes seconds, in which Enter
        // would pick a row nobody sees.
        animated: false,
        // Revealed once per highlighted row: a long menu mounts rows as the person scrolls, and those layouts must
        // not pull them back to a highlight they scrolled away from.
        once: true,
    });

    const handleCreate = React.useCallback(() => {
        const query = searchQuery.trim();
        if (!query || !props.onCreateItem) return;
        closeForChoice();
        schedule(() => props.onCreateItem?.(query), DROPDOWN_ACTION_FRAME_FALLBACK_MS);
    }, [closeForChoice, props, schedule, searchQuery]);
    const commitSelection = React.useCallback((itemId: string, primaryModifier?: true) => {
        const source = primaryModifier ? { ...selection, primaryModifier } : selection;
        if (!closeOnSelect || findMenuItem(itemId)?.keepMenuOpen) {
            props.onSelect(itemId, source);
            return;
        }
        closeForChoice();
        schedule(() => props.onSelect(itemId, source), DROPDOWN_ACTION_FRAME_FALLBACK_MS);
    }, [closeForChoice, closeOnSelect, findMenuItem, props, schedule, selection]);

    // Assigned once handleOpenSubmenu exists below; keyboard opening uses the pointer's own anchor.
    const handleOpenSubmenuRef = React.useRef<(itemId: string, anchorRef: React.RefObject<unknown>, keyboard: boolean) => void>(() => undefined);
    const openSubmenuFromKeyboard = React.useCallback((itemId: string) => {
        const anchorRef = submenuAnchorsRef.current.get(itemId);
        if (anchorRef) handleOpenSubmenuRef.current(itemId, anchorRef, true);
    }, []);
    // Outside a swatch row, Right opens the highlighted submenu and Left returns to the parent menu.
    const handleSubmenuCrossKey = React.useCallback((key: string, index: number): boolean => {
        if (key === 'ArrowRight') {
            const item = filteredItems[index];
            if (!item?.hasSubmenu || item.disabled) return false;
            openSubmenuFromKeyboard(item.id);
            return true;
        }
        if (key === 'ArrowLeft' && props.onKeyboardBack) {
            props.onKeyboardBack();
            return true;
        }
        return false;
    }, [filteredItems, openSubmenuFromKeyboard, props.onKeyboardBack]);
    const handleKeyDown = React.useCallback((event: unknown, index = selectedIndex) => {
        if (Platform.OS !== 'web') return;
        const e = event as { key?: string; nativeEvent?: { key?: string }; preventDefault?: () => void; stopPropagation?: () => void };
        const key = e?.nativeEvent?.key ?? e?.key;
        if (typeof key !== 'string') return;
        // Search fields own ordinary typed text. An unsearched dropdown instead
        // delegates printable keys to the shared prefix-selection owner.
        if (props.search && !['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape'].includes(key)) return;
        const handled = handleKeyPress(key, (item) => {
            if (item.id === CREATE_ITEM_ID) {
                handleCreate();
                return;
            }
            if (item.hasSubmenu) {
                openSubmenuFromKeyboard(item.id);
                return;
            }
            // A segmented row is chosen in its own control (its arrows); the row itself names a setting, not a choice.
            if (item.segments) return;
            commitSelection(item.id);
        }, index) || (!props.search && handleSubmenuCrossKey(key, index));
        if (!handled) return;
        setHighlightVisible(true);
        e.preventDefault?.();
        e.stopPropagation?.();
    }, [commitSelection, handleCreate, handleKeyPress, handleSubmenuCrossKey, openSubmenuFromKeyboard, props.search, selectedIndex]);
    const handleOpenSubmenu = React.useCallback((itemId: string, itemAnchorRef: React.RefObject<unknown>, keyboard = false) => {
        const item = findMenuItem(itemId);
        if (!item?.submenu || item.disabled) return;
        item.submenu.onOpen?.();
        const openFromAnchor = () => {
            setActiveSubmenu({ itemId, anchorRef: itemAnchorRef, keyboard });
        };
        if (isSubmenuAnchorReady(itemAnchorRef)) {
            openFromAnchor();
            return;
        }
        const retryWhenAnchorSettles = (attempt: number) => {
            if (isSubmenuAnchorReady(itemAnchorRef)) {
                openFromAnchor();
                return;
            }
            if (attempt >= 10) return;
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => retryWhenAnchorSettles(attempt + 1));
                return;
            }
            setTimeout(() => retryWhenAnchorSettles(attempt + 1), 0);
        };
        retryWhenAnchorSettles(0);
    }, [findMenuItem, isSubmenuAnchorReady]);
    handleOpenSubmenuRef.current = handleOpenSubmenu;
    const closeActiveSubmenu = React.useCallback(() => setActiveSubmenu(null), []);
    const submenuHover = useSubmenuHoverIntent({
        activeItemId: activeSubmenu?.itemId ?? null,
        enabled: true,
        closeSubmenu: closeActiveSubmenu,
    });
    // The pointer rests on a row: the shared hover intent opens its submenu after a dwell, or closes
    // another open one after the grace period.
    const handleHoverItem = React.useCallback((item: SelectableMenuItem, anchorRef: React.RefObject<unknown>) => {
        // A content submenu replaces these rows, so only a press or a key opens it, never a resting pointer.
        const submenu = findMenuItem(item.id)?.submenu;
        const opensSubmenu = item.hasSubmenu === true && item.disabled !== true && !submenu?.renderContent && !submenu?.inPlace;
        submenuHover.hoverItem(item.id, opensSubmenu ? () => handleOpenSubmenu(item.id, anchorRef) : null);
    }, [findMenuItem, handleOpenSubmenu, submenuHover]);
    const handleSubmenuSurfacePointerChange = submenuHover.surfacePointerChange;

    const handlePressMenuItem = React.useCallback((item: SelectableMenuItem, primaryModifier?: true) => {
        if (item.id === CREATE_ITEM_ID) {
            handleCreate();
            return;
        }
        if (item.hasSubmenu) return;
        // A segment of a segmented row: the setting changes in place, so the menu stays open to show it.
        if (item.segments) {
            props.onSelect(item.id, selection);
            return;
        }
        commitSelection(item.id, primaryModifier);
    }, [commitSelection, handleCreate, props, selection]);
    const handleSubmenuSelect = React.useCallback((itemId: string, childSelection?: DropdownMenuSelection) => {
        if (keepsMenuOpen(activeSubmenuItems, itemId)) {
            props.onSelect(itemId, childSelection?.primaryModifier ? { ...selection, primaryModifier: true } : selection);
            return;
        }
        setActiveSubmenu(null);
        commitSelection(itemId, childSelection?.primaryModifier);
    }, [activeSubmenuItems, commitSelection, props, selection]);

    const overlayArrowCfg = React.useMemo((): Omit<Exclude<FloatingOverlayArrow, boolean>, 'placement'> | null => {
        const arrow = props.overlayArrow;
        if (!arrow) return null;
        if (arrow === true) return { size: 12 } as const;
        return { size: typeof arrow.size === 'number' ? arrow.size : 12 } as const;
    }, [props.overlayArrow]);

    const searchField = props.search ? (
        <View style={{
            paddingHorizontal: contentPadding,
            paddingTop: contentPadding,
            paddingBottom: rowVariant === 'slim' ? 4 : 8,
        }}>
            <CompactSearchField
                menuSearch
                {...(webComposite?.role === 'listbox' ? {
                    role: 'combobox',
                    'aria-autocomplete': 'list',
                    'aria-expanded': true,
                    'aria-controls': webComposite.id,
                    'aria-activedescendant': highlightVisible && filteredItems[selectedIndex]
                        ? selectableMenuOptionId(webComposite.id, selectedIndex)
                        : undefined,
                } : {})}
                inputRef={inputRef}
                value={searchQuery}
                onChangeText={(text) => {
                    // What a search finds starts at its top, wherever the longer list was scrolled to.
                    resultScroll.scrollRef.current?.scrollTo({ y: 0, animated: false });
                    handleSearchChange(text);
                }}
                placeholder={props.searchPlaceholder ?? t('common.search')}
                trailing={props.searchShortcut && hasHardwareKeyboard && searchQuery.length === 0
                    ? <KeyHint label={props.searchShortcut} /> : undefined}
                onKeyPress={(event) => handleKeyDown(event)}
            />
        </View>
    ) : null;

    const renderSubmenu = (levelLayout?: PopoverRenderProps) => {
        if (!activeSubmenu || !activeSubmenuItem?.submenu) return null;
        const submenu = activeSubmenuItem.submenu;
        return (
            <EnclosingMenuCloseContext.Provider value={null}>
            <DropdownMenuLevel
                open={true}
                levelLayout={levelLayout}
                focusOpeningChoice={(Platform.OS === 'web' || submenu.inPlace) && activeSubmenu.keyboard}
                onOpenChange={(next) => {
                    if (!next) {
                        if (submenu.inPlace) backFromContent();
                        else setActiveSubmenu(null);
                    }
                }}
                items={activeSubmenuItems ?? submenu.items}
                onSelect={handleSubmenuSelect}
                trigger={null}
                placement={submenu.placement ?? 'auto-horizontal'}
                gap={SUBMENU_POPOVER_GAP_PX}
                maxHeightCap={submenu.maxHeightCap ?? props.maxHeightCap}
                maxWidthCap={submenu.maxWidthCap ?? props.maxWidthCap}
                matchTriggerWidth={false}
                popoverAnchorRef={activeSubmenu.anchorRef}
                popoverBoundaryRef={null}
                search={submenu.search}
                searchPlaceholder={submenu.searchPlaceholder}
                emptyLabel={submenu.emptyLabel}
                variant={props.variant}
                rowKind={props.rowKind}
                itemRowProps={props.itemRowProps}
                showCategoryTitles={submenu.showCategoryTitles ?? props.showCategoryTitles}
                separateCategories={submenu.separateCategories ?? props.separateCategories}
                allowEmptySelection={props.allowEmptySelection}
                // On a phone a submenu pushes inside its menu (`phoneSheetPush`).
                popoverPhonePresentation="panel"
                popoverAccessibilityLabel={submenu.title ?? activeSubmenuItem.title}
                {...(submenu.sheetHeader ? { popoverSheetHeader: submenu.sheetHeader } : {})}
                {...(submenu.renderContent ? {
                    renderContent: (layout: PopoverRenderProps) => <SubmenuContent
                        layout={layout}
                        render={submenu.renderContent!}
                        back={() => setActiveSubmenu(null)}
                        paddingPx={contentOwnsHeader ? 0 : contentPadding}
                    />,
                } : {})}
                onKeyboardBack={backFromContent}
                onSurfacePointerChange={levelLayout ? undefined : handleSubmenuSurfacePointerChange}
            />
            </EnclosingMenuCloseContext.Provider>
        );
    };

    const ownFooter = typeof props.footer === 'function' ? props.footer(selection) : props.footer;
    const footer = props.footerNote ? <>{ownFooter}<DropdownMenuFooterNoteLine note={props.footerNote} /></> : ownFooter;
    // A sheet insets its footer itself, on the edge its rows start on.
    const sheetFooter = props.footerNote ? <>{ownFooter}<DropdownMenuFooterNoteLine note={props.footerNote} insetPx={0} /></> : ownFooter;
    const renderMenu = ({ maxHeight, maxWidth, placement, presentation, pushesSubmenus, requestClose }: PopoverRenderProps) => {
        requestPopoverCloseRef.current = requestClose;
        // A phone's menu pushes its submenus in place: no hover intent opens or closes them.
        const hoverIntent = presentation !== 'sheet' && pushesSubmenus !== true;
        const contentInPlace = hoverIntent ? contentSubmenu : null;
        return <>
        {/* Pointer presence on this surface drives submenu hover intent (web pointers only). */}
        <View
            collapsable={false}
            testID={props.onSurfacePointerChange ? 'dropdown-submenu-surface' : undefined}
            // A pushed submenu leaves only by Back, never by the pointer leaving its menu.
            onPointerEnter={hoverIntent && (Platform.OS === 'web' || props.onSurfacePointerChange) ? (event: unknown) => {
                props.onSurfacePointerChange?.(true, event);
            } : undefined}
            onPointerLeave={hoverIntent && (Platform.OS === 'web' || props.onSurfacePointerChange) ? (event: unknown) => {
                props.onSurfacePointerChange?.(false, event);
                // Leaving this menu for anywhere but its open submenu closes that submenu after the grace.
                // Content in place is this surface: it ends by Back, Escape or Left.
                if (!contentInPlace) submenuHover.scheduleClose(event);
            } : undefined}
        >
        <EnclosingMenuCloseContext.Provider value={closeForChoice}>
        <MenuPushedView view={contentInPlace ? contentView : null}>
        {contentInPlace?.inPlace && !contentInPlace.renderContent ? <SubmenuContent
            layout={{ maxHeight, maxWidth, placement, presentation, pushesSubmenus, requestClose: backFromContent }}
            render={renderSubmenu}
            back={backFromContent}
            paddingPx={0}
            inPlace={{ minWidthPx: levelWidthPxRef.current }}
            focusOpeningField={false}
        /> : <FloatingOverlay
            themeSurface={{ surface: 'menu', part: 'root' }}
            // The search field stays pinned above the scrolling results, so a long list scrolled to
            // its current choice never carries the field out of view.
            header={!contentInPlace && (props.header || props.search) ? <>{props.header}{searchField}</> : undefined}
            footer={contentInPlace || (presentation === 'sheet' && !levelLayout) ? undefined : footer}
            maxHeight={maxHeight}
            scrollEnabled={contentInPlace ? undefined : !props.contentOwnsScroll}
            edgeFades={{ top: true, bottom: true }}
            edgeIndicators={props.showEdgeIndicators === false ? false : { size: 14, opacity: 0.35 }}
            arrow={overlayArrowCfg ? { placement, size: overlayArrowCfg.size } : false}
            surfaceChrome="theme"
            solidSurface={props.solidOverlay}
            scrollViewRef={resultScroll.scrollRef}
            onScrollViewLayout={resultScroll.onViewportLayout}
            onScrollViewContentSizeChange={resultScroll.onContentSizeChange}
            onScrollViewScroll={resultScroll.onScroll}
            containerStyle={[
                props.connectToTrigger
                    ? (placement === 'top'
                        ? ({
                            borderBottomLeftRadius: 0,
                            borderBottomRightRadius: 0,
                            marginBottom: -1,
                            borderBottomWidth: 0,
                        } as any)
                        : ({
                            borderTopLeftRadius: 0,
                            borderTopRightRadius: 0,
                            marginTop: -1,
                            borderTopWidth: 0,
                        } as any))
                    : null,
                props.overlayStyle ?? null,
            ]}
        >
            {contentInPlace?.renderContent ? <SubmenuContent
                layout={{ maxHeight, maxWidth, placement, presentation, requestClose }}
                render={contentInPlace.renderContent}
                back={backFromContent}
                paddingPx={contentOwnsHeader ? 0 : contentPadding}
                inPlace={{ minWidthPx: levelWidthPxRef.current }}
            /> : props.renderContent ? props.renderContent({ maxHeight, maxWidth, placement, presentation, requestClose }) : <View
                onLayout={(event: LayoutChangeEvent) => {
                    levelWidthPxRef.current = event.nativeEvent.layout.width;
                    if (searchable) onResultsLayout(event);
                }}
                style={{ paddingBottom: resultsPaddingBottom, minHeight: searchable ? resultsMinHeight : undefined }}
            >
                {props.leadingContent}
                <SelectableMenuResults
                    ref={bindResults}
                    webComposite={webComposite}
                    expandedItemId={activeSubmenu?.itemId}
                    itemSource={selectableItemSource}
                    wrapItem={props.wrapItem}
                    renderItem={props.renderItem}
                    // A sheet is titled already: a category that repeats its title is not drawn twice.
                    categories={presentation === 'sheet' ? sheetCategories : filteredCategories}
                    selectedIndex={selectedIndex}
                    onSelectionChange={handleResultsSelectionChange}
                    admitHover={keyboardHighlight.admitHover}
                    highlightVisible={highlightVisible}
                    onPressItem={handlePressMenuItem}
                    onOpenSubmenu={handleOpenSubmenu}
                    onHoverItem={hoverIntent ? handleHoverItem : IGNORE_SHEET_HOVER}
                    rowVariant={rowVariant}
                    emptyLabel={emptyLabel}
                    showCategoryTitles={props.showCategoryTitles ?? props.categoryTitles !== undefined}
                    separateCategories={props.separateCategories}
                    categoryDecorations={props.categoryDecorations}
                    rowKind={props.rowKind}
                    itemProps={props.itemRowProps}
                    registerItemLayout={resultScroll.registerItemLayout}
                    viewport={resultScroll.viewport}
                    initialViewportHeight={maxHeight}
                    onKeyDown={handleKeyDown}
                    submenuAnchorRegistry={submenuAnchorsRef.current}
                />
            </View>}
        </FloatingOverlay>}
        </MenuPushedView>
        </EnclosingMenuCloseContext.Provider>
        </View>
        {/* This menu closes itself and its enclosing menu for a submenu's choice (`handleSubmenuSelect`). */}
        {activeSubmenu && activeSubmenuItem?.submenu && !contentInPlace ? (
                renderSubmenu()
        ) : null}
    </>;
    };

    if (levelLayout) return renderMenu(levelLayout);

    return (
        <Popover
            open={true}
            anchorRef={resolvedAnchorRef}
            focusReturnRef={props.popoverFocusReturnRef}
            followScrollRef={props.popoverFollowScrollRef}
            anchor={props.popoverAnchor}
            autoFocusOnOpen={!focusOpeningChoice || searchable}
            initialFocusRef={Platform.OS === 'web' ? searchable ? inputRef : keyboardOpening ? openingRowRef : undefined : undefined}
            placement={requestedPlacement}
            gap={props.gap ?? (matchTriggerWidth ? 0 : DROPDOWN_MENU_TRIGGER_GAP_PX)}
            maxHeightCap={maxHeightCap}
            placementMinSpace={placementMinSpace}
            maxWidthCap={maxWidthCap}
            edgePadding={edgePadding}
            portal={{
                web: props.popoverPortalWebTarget ? { target: props.popoverPortalWebTarget } : true,
                native: true,
                matchAnchorWidth: matchTriggerWidth,
                ...(menuMinWidth > 0 ? { anchoredMinWidth: menuMinWidth } : {}),
                anchorAlign: props.popoverAnchorAlign ?? (menuMinWidth > 0 ? 'auto' : undefined),
                anchorAlignVertical: props.popoverAnchorAlignVertical ?? 'start',
            }}
            boundaryRef={props.popoverBoundaryRef}
            phonePresentation={phonePresentation}
            // The sheet body can scroll independently of the results. Its frame pins the footer outside both.
            sheetFooter={sheetFooter == null ? props.popoverSheetFooter : <>{sheetFooter}{props.popoverSheetFooter}</>}
            accessibilityLabel={props.popoverAccessibilityLabel}
            sheetSubtitle={props.popoverSheetSubtitle}
            sheetHeader={props.popoverSheetHeader}
            sheetHeightFraction={props.popoverSheetHeightFraction}
            onRequestClose={onRequestClose}
        >
            {renderMenu}
        </Popover>
    );
}

/** The note's glyph centres on its first line. */
const NOTE_GLYPH_LINE = Typography.variant('meta');

/** A menu's closing note on its rows' columns (`footerNote`). */
function DropdownMenuFooterNoteLine(props: Readonly<{ note: DropdownMenuFooterNote; insetPx?: number }>) {
    const { theme } = useUnistyles();
    return (
        <View testID={props.note.testID} style={{
            flexDirection: 'row',
            alignItems: 'flex-start',
            paddingHorizontal: props.insetPx ?? MENU_ROW_METRICS.paddingHorizontalPx,
            paddingTop: MENU_ROW_METRICS.sectionPaddingVerticalPx,
            paddingBottom: MENU_ROW_METRICS.paddingVerticalPx,
            // The words start just before the row titles: the glyph column, then the title gap less one small step.
            gap: MENU_ROW_METRICS.iconMarginRightPx - theme.space.s6,
        }}>
            {props.note.icon ? <View style={{ width: MENU_ROW_METRICS.iconBoxSizePx, height: NOTE_GLYPH_LINE.lineHeight, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name={props.note.icon} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
            </View> : null}
            <Text variant="meta" style={{ flex: 1, minWidth: 0, color: theme.colors.text.secondary }}>{props.note.text}</Text>
        </View>
    );
}
