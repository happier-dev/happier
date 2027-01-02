/**
 * FR4-W2-BODY — option-row rendering extracted from `SelectionListBody.tsx`.
 *
 * Owns:
 *  - testID / role / ARIA / id generation for option rows (with FR3-A
 *    `measureMode` suppression so the hidden measure mirror inside
 *    `SelectionListAnimatedHeight` never duplicates identity props).
 *  - Activation via `activateSelectionListRow` + right-accessory propagation.
 *  - `PlanSuccessRows` mapping helper.
 *  - The two `SlideTransitionSwitch` wrappers (`PlanAnimatedSuccessRows` and
 *    `VirtualizedTransitionShell`) used by the body when a section advertises
 *    a `transitionKey` (directory-drill animation).
 */

import * as React from 'react';
import { Typography } from '@/constants/Typography';
import {
  HappierControlsInTabOrderContext,
  HappierListRowFollowedContext,
  HappierListRowPrecedesSelectedContext,
  HappierPressable,
  resolveThemeSurfaceAddress,
  useHappierThemeSurfaceOverridesEnabled,
} from '@happier-dev/plugin-ui/presentation';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { resolveSelectionListPaint } from './selectionListPaint';
import { SelectionListThemeSurfaceContext } from './SelectionListThemeSurfaceContext';
import { Platform, View, type GestureResponderEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { resolveHappierCollectionTreeChildIndentPx, useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import { Item } from '@/components/ui/lists/Item';
import { buildActionRowAccessibilityLabel } from '@/components/ui/lists/actionRowAccessibility';
import { ListOptionPressable } from '@/components/ui/lists/listOptionSetPosition';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SlideTransitionSwitch } from '@/components/ui/motion/SlideTransitionSwitch';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';

import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { activateSelectionListRow } from './SelectionListRowActivation';
import { SelectionListFieldEdgeContext, SelectionListPageTextEdgeContext } from './SelectionListPageTextEdgeContext';
import { SelectionListActivationCommandContext } from './SelectionListCommandHost';
import { SELECTION_LIST_SELECTED_MARK_GAP_PX, SelectionListMenuTitleOneLineContext, SelectionListOptionPresentationContext, SelectionListRosterContext, SelectionListRowRulesContext, SelectionListSelectedFillContext, SelectionListSelectedMarkContext } from './SelectionListOptionPresentationContext';
import { SelectionListOptionTabBehaviorContext } from './SelectionListOptionTabBehaviorContext';
import {
  SELECTION_LIST_CARD_ACCESSORY_BOX_PX,
  SELECTION_LIST_CARD_ACCESSORY_GAP_PX,
  SELECTION_LIST_CARD_CONTENT_INSET_PX,
  SELECTION_LIST_CARD_INSET_PX,
} from './_constants';
import {
  chunkIntoColumnBlocks,
  resolveSelectionListCardRowGapPx,
  SelectionListColumnRow,
  SelectionListTileSection,
} from './SelectionListColumnRow';
import { resolveSelectionListSectionLayout, type SelectionListSectionGrid } from './selectionListGridGeometry';
import {
  buildSelectionListGridCellWrapperA11yProps,
  buildSelectionListOptionA11yProps,
  buildSelectionListRowA11yProps,
  selectionListOptionWebRole,
  SELECTION_LIST_SINGLE_COLUMN_CELL_PLACEMENT,
  type SelectionListGridCellPlacement,
} from './buildSelectionListOptionA11yProps';
import type { SelectionListGridRowPlacement } from './selectionListGridRowModel';
import { renderSelectionListAccessory } from './renderSelectionListAccessory';
import { SelectionListTile } from './SelectionListTile';
import { resolveSelectionListOptionDomId } from './resolveSelectionListOptionDomId';
import { SelectionListA11yPatternContext } from './SelectionListA11yPatternContext';
import { SelectionListInputAttentionContext } from './SelectionListInputAttentionContext';
import { SelectionListPointerFocusContext } from './SelectionListPointerFocusContext';
import {
  SelectionListExplicitRowFocusContext,
  SelectionListHostsRowControlsContext,
  SelectionListLabelHighlightQueryContext,
  SelectionListOptionStateContext,
  isSelectionListRowReached,
} from './SelectionListOptionStateContext';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { selectionListCellDataSet, selectionListRowButtonDomId } from './selectionListRowControlKeys';
import { SelectionListScrollIntoViewContext } from './SelectionListScrollIntoViewContext';
import { selectionListTestId } from './_shared';
import { sectionReservesLeadingSlot, type SectionRenderPlan } from './SelectionListRenderPlan';
import type { SelectionListOption, SelectionListStep } from './_types';

/** A person's face stands larger than an option's mark, and the row keeps that room before the name. */
const PERSON_FACE_BOX_PX = 32;
const personStyles = StyleSheet.create(() => ({
  name: { ...Typography.default('medium') },
}));

const leadingSlotStyles = StyleSheet.create(() => ({
  slot: { width: ICON_SIZE.sm, height: ICON_SIZE.sm },
}));

const selectedMarkStyles = StyleSheet.create(() => ({
  mark: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  accessoryWithMark: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SELECTION_LIST_SELECTED_MARK_GAP_PX,
  },
  // The box keeps its place at the row's end; the fact before it gives way.
  accessoryBeforeBox: {
    flexShrink: 1,
    minWidth: 0,
  },
  markReserve: {
    width: ICON_SIZE.sm,
  },
  // The slot keeps the check's width; a wider mark (a star's touch box) centres on it and overhangs its gaps.
  rosterSlot: {
    width: ICON_SIZE.sm,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
}));

/**
 * A roster row's check slot. The chosen row keeps its check there in every state: under the keyboard's cursor or the
 * pointer it is still the chosen one. Any other row shows its own mark there once the person reaches it. The chosen
 * row's mark stands beside its check where it can be pressed: under the pointer, or on the row a finger's list opens on.
 */
function SelectionListRosterSlot(props: Readonly<{ mark: React.ReactNode; check: React.ReactNode }>) {
  const hoverPointer = useHoverCapablePrimaryPointer();
  const state = React.useContext(SelectionListOptionStateContext);
  const reached = isSelectionListRowReached(state, React.useContext(SelectionListExplicitRowFocusContext), hoverPointer);
  if (props.check == null) {
    return <View style={selectedMarkStyles.rosterSlot}>{reached ? props.mark : null}</View>;
  }
  if (hoverPointer ? state?.hovered === true : reached) {
    return <View style={selectedMarkStyles.accessoryWithMark}>{props.mark}{props.check}</View>;
  }
  return <View style={selectedMarkStyles.rosterSlot}>{props.check}</View>;
}

/**
 * Card geometry (`optionPresentation: 'card'`). Only the theme-INDEPENDENT
 * parts live here; the fill is resolved per render from the live theme so a
 * theme swap repaints the card without a remount.
 */
/** A page list's row (`inputPlacement: 'body'`) starts under the page title; a style, so it lands over `Item`'s own density inset. */
const PAGE_TEXT_EDGE_ROW = { paddingHorizontal: HAPPIER_PAGE_METRICS.pageTextInsetPx } as const;

const fieldEdgeStyles = StyleSheet.create((theme) => ({
  row: { paddingHorizontal: theme.space.s16 },
}));

const cardStyles = StyleSheet.create((theme) => ({
  container: {
    alignSelf: 'stretch',
    // The positioning context for `accessory`. Without it the overlay
    // would anchor to whatever ancestor happened to be relative.
    position: 'relative',
    borderRadius: theme.borderRadius.xl,
    // Makes the card ONE shape: the row's own square selected fill and the
    // expanded controls panel are both clipped to these corners, which is
    // what lets a selected option and its inline controls read as a single
    // envelope instead of a row plus a differently-shaped panel.
    overflow: 'hidden',
  },
  accessory: {
    position: 'absolute',
    top: SELECTION_LIST_CARD_INSET_PX,
    right: SELECTION_LIST_CARD_INSET_PX,
    // Above the row's fill and its ripple/hover layer.
    zIndex: 2,
    elevation: 2,
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    gap: SELECTION_LIST_CARD_ACCESSORY_GAP_PX,
  },
  accessoryReserve: {
    width: SELECTION_LIST_CARD_ACCESSORY_BOX_PX,
  },
  // Applied OVER `Item`'s density inset (its `style` prop lands last on the
  // padded container), not added to it — the two would otherwise compound
  // into roughly triple the intended clearance. See
  // SELECTION_LIST_CARD_CONTENT_INSET_PX for why a card does not want the
  // inset a full-width list row does. `minHeight` is left alone, so the press
  // target keeps its density's touch floor.
  itemInset: {
    paddingHorizontal: SELECTION_LIST_CARD_CONTENT_INSET_PX,
    paddingVertical: SELECTION_LIST_CARD_CONTENT_INSET_PX,
  },
  selectedRowFill: {
    backgroundColor: 'transparent',
  },
  selectedTitle: {
    ...Typography.default('semiBold'),
  },
}));

/** A tile's press target fills the tile above its fact control (`SelectionListTile`). */
const tileStyles = StyleSheet.create(() => ({
  pressable: { flexGrow: 1 },
  // A tile fills its cell, so tiles of one row share the tallest one's height (`SelectionListColumnRow`).
  fill: { flexGrow: 1 },
}));

/**
 * Menu geometry (`optionPresentation: 'menu'`, the ⌘K palette and command menus): each option runs edge
 * to edge (owner 2026-11-08), the shared menu row metrics, as `SelectableRow presentation="menu"`.
 */
const menuStyles = StyleSheet.create(() => ({
  container: {
    overflow: 'hidden',
  },
  // `optionPresentation: 'section'`: rows on a grouped section's content inset, like `ItemGroup` rows.
  section: {
    marginHorizontal: resolveItemGroupContentHorizontalInsetPx(),
  },
}));

export type RenderPlanRowsProps = Readonly<{
  plan: SectionRenderPlan;
  rootTestID: string | undefined;
  stepId: string;
  selectedOptionIds: ReadonlySet<string>;
  focusedOptionId: string | null;
  onSelect: (id: string, option: SelectionListOption) => void;
  onPushStep: (step: SelectionListStep) => void;
  optionPositionById?: ReadonlyMap<string, number>;
  optionSetSize?: number;
  /** FR3-1 / FR3-8 — propagate identity-free measure rendering. */
  measureMode?: boolean;
  /**
   * Lane G — visual columns per row. Anything `<= 1` (including the default)
   * renders the classic one-row-per-option stack, unchanged.
   */
  columnCount?: number;
  /** Gutter between adjacent columns. Defaults to the shared list gutter. */
  columnGapPx?: number;
  /** Which sections draw tiles (`resolveSelectionListSectionLayout`). */
  sectionGrid?: SelectionListSectionGrid;
  /**
   * Rows preceding this section's first option row, in BOTH numberings: the
   * `aria-rowindex` sequence (which counts this section's own header row) and
   * the option-row sequence (which does not, because the card gap separates
   * cards and a header is not a card). Popup-wide, so a section cannot number
   * its own rows from 1. Supplied at EVERY column count in `grid` mode, and
   * absent in `listbox` mode, which emits no row indices.
   */
  rowOffset?: SelectionListGridRowPlacement;
}>;

export const PlanOptionRow = React.memo(function PlanOptionRow(
  props: Readonly<{
    option: SelectionListOption;
    rootTestID: string | undefined;
    stepId: string;
    isSelected: boolean;
    isFocused: boolean;
    onSelect: (id: string, option: SelectionListOption) => void;
    onPushStep: (step: SelectionListStep) => void;
    positionInSet?: number;
    setSize?: number;
    /**
     * Popup-wide 1-based `aria-rowindex` for the SINGLE-COLUMN grid, where this
     * wrapper is the row. From the shared row model, so it counts the section
     * header rows the option position knows nothing about.
     *
     * Falls back to `positionInSet` for a row rendered by a harness with no row
     * model. It is deliberately NOT the same number: the two agree only in a
     * grid with no rendered section headers.
     */
    rowIndex?: number;
    /**
     * FR3-1 / FR3-8 — when true, suppress every identity / accessibility prop
     * on this row so the hidden measure mirror inside SelectionListAnimatedHeight
     * does not duplicate testIDs / aria-* props in the live DOM. Layout is
     * preserved so the measure host still reports the correct natural height.
     */
    measureMode?: boolean;
    /**
     * Placement inside a MULTI-COLUMN block. When present this wrapper is
     * the card's cell rather than the row itself (`SelectionListColumnRow` owns
     * the row). Absent for every single-column list, which keeps the exact
     * markup it has always emitted.
     */
    cellPlacement?: SelectionListGridCellPlacement | null;
    /** Its section holds the leading mark column (`sectionReservesLeadingSlot`): a row without a mark keeps it empty. */
    reservesLeadingSlot?: boolean;
    /**
     * The row's place in its section, for the one list-row rule (DESIGN.md 2026-11-15, owner 2026-11-17 23:52Z):
     * whether another option of its section follows, and that option's highlight and selection (its fill). Absent
     * where the renderer states no order (grid cells, cards), which draws no rule.
     */
    followed?: boolean;
    nextFocused?: boolean;
    nextSelected?: boolean;
  }>,
): React.ReactElement {
  // Current by the list's selection, or because the option's owner says so (one choice per group).
  const isSelected = props.isSelected || props.option.selected === true;
  // A multiple-choice list marks its choices with the check alone; the fill stays its one highlight.
  const selectionTakesFill = React.useContext(SelectionListSelectedFillContext);
  const fillsSelected = isSelected && selectionTakesFill;
  const { theme } = useUnistyles();
  const paintColor = useHappierMaterialColorResolver();
  const optionLabel = props.option.renderLabel?.() ?? props.option.label;
  const themeSurface = React.useContext(SelectionListThemeSurfaceContext);
  const themeSurfaceEnabled = useHappierThemeSurfaceOverridesEnabled();
  const surfaceFacts = { selected: isSelected, disabled: props.option.disabled === true };
  const rowSurface = themeSurface ? resolveThemeSurfaceAddress(themeSurface.row, surfaceFacts) : undefined;
  const labelSurface = themeSurface?.label ? resolveThemeSurfaceAddress(themeSurface.label, surfaceFacts) : undefined;
  const rowSurfaceDataSet = rowSurface ? { ...rowSurface, state: rowSurface.state ?? 'default' } : undefined;
  const labelSurfaceDataSet = labelSurface ? { ...labelSurface, state: labelSurface.state ?? 'default' } : undefined;
  const labelContent = renderSelectionListAccessory(props.option.labelContent);
  const subtitleContent = renderSelectionListAccessory(
    props.option.subtitleContent,
  );
  const subtitleLeading = renderSelectionListAccessory(
    props.option.subtitleLeading,
  );
  const titleAccessory = renderSelectionListAccessory(
    props.option.titleAccessory,
  );
  // How the body asks a row to mark itself (see the presentation context). Custom `content` rows draw their own tree.
  const rowMark = React.useContext(SelectionListSelectedMarkContext);
  // A checkbox list's rows are ruled records with the box in the leading column, unless their options keep a mark of
  // their own there: then the box ends the row. A command row (Show all) is a button of either list, without a box.
  const opensWithBoxColumn = rowMark === 'checkbox' && props.option.content === undefined;
  const endsWithBox = rowMark === 'trailingCheckbox' && props.option.content === undefined && props.option.command !== true;
  const isCheckbox = endsWithBox || (opensWithBoxColumn && props.option.command !== true);
  const boxGlyph = isCheckbox ? <SelectionCheckGlyph state={isSelected ? 'checked' : 'unchecked'} /> : undefined;
  const icon = (opensWithBoxColumn ? boxGlyph : undefined)
    ?? renderSelectionListAccessory(props.option.icon)
    ?? (opensWithBoxColumn || props.reservesLeadingSlot === true ? <View style={leadingSlotStyles.slot} /> : undefined);
  const visualState = { selected: isSelected };
  const rightAccessory = renderSelectionListAccessory(
    props.option.rightAccessory,
    visualState,
  );
  const rightAccessoryOutsidePressable = typeof props.option.rightAccessoryOutsidePressable === 'function'
    ? props.option.rightAccessoryOutsidePressable(visualState)
    : props.option.rightAccessoryOutsidePressable === true;
  // What the row's accessories may react to: the pointer over the row, or the keyboard's focus on it.
  const [hovered, setHovered] = React.useState(false);
  const optionState = React.useMemo(
    () => ({ hovered, focused: props.isFocused }),
    [hovered, props.isFocused],
  );
  // Controls follow selection; informational previews may follow the active
  // row. Recovery controls can remain visible before the option becomes selectable.
  const isExpanded = props.option.expandedContentVisibility === 'always'
    || (props.option.expandedContentVisibility === 'focused' ? props.isFocused : isSelected);
  // A disclosure row ends in Item's turning caret and reports whether it is open.
  const disclosureExpanded = props.option.disclosure === true ? isExpanded : undefined;
  const expandedVisual = isExpanded
    ? renderSelectionListAccessory(props.option.expandedContent)
    : undefined;
  const displayedSubtitle = expandedVisual != null && props.option.hideSubtitleWhenExpanded === true
    ? undefined : subtitleContent ?? props.option.subtitle;
  const optionAccessibilityLabel = props.measureMode === true
    ? undefined
    : props.option.renderAccessibilityLabel?.() ?? props.option.accessibilityLabel
      ?? (labelContent != null ? buildActionRowAccessibilityLabel([optionLabel, displayedSubtitle]) : undefined);
  // A row drawn by Item takes its disclosure as its own bottom content, on the title edge (one inset owner).
  const expandedUnderTitle = expandedVisual != null && props.option.expandedContentInset === 'text'
    && props.option.content === undefined;
  const itemBottomProps = expandedUnderTitle
    ? { bottomElement: expandedVisual, bottomElementInset: 'text' as const, bottomElementOutsidePressable: true } : {};
  const expandedContent = expandedVisual == null || expandedUnderTitle ? undefined : props.option.expandedContentInset === 'text' ? (
    <View style={{
      paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
      paddingBottom: PAGE_LIST_METRICS.groupHeadingGapPx,
    }}>{expandedVisual}</View>
  ) : expandedVisual;
  const registerScrollItemLayout = React.useContext(
    SelectionListScrollIntoViewContext,
  );
  const optionNodeRef = React.useRef<View>(null);
  const requestInputAttention = React.useContext(
    SelectionListInputAttentionContext,
  );
  const focusOptionFromPointer = React.useContext(SelectionListPointerFocusContext);
  const optionTabBehavior = React.useContext(
    SelectionListOptionTabBehaviorContext,
  );
  const optionTestId = resolveSelectionListOptionDomId({
    option: props.option,
    rootTestID: props.rootTestID,
    stepId: props.stepId,
  });
  const optionWrapperTestId = selectionListTestId(
    props.rootTestID,
    props.stepId,
    'option-wrapper',
    props.option.id,
  );
  const activateCommand = React.useContext(SelectionListActivationCommandContext);
  const handlePress = React.useCallback((event?: GestureResponderEvent) => {
    if (activateCommand) {
      activateCommand(props.option.id);
      return;
    }
    activateSelectionListRow({
      option: props.option,
      event,
      onSelect: props.onSelect,
      onPushStep: props.onPushStep,
      onRequiresInput: requestInputAttention ?? undefined,
    });
  }, [activateCommand, props.option, props.onSelect, props.onPushStep, requestInputAttention]);
  // The popup-wide ARIA pattern (see SelectionListA11yPatternContext). It is
  // a declared capability of the whole list, so it is settled before the
  // first frame and cannot move while the popup is open.
  const a11yPattern = React.useContext(SelectionListA11yPatternContext);
  const optionAria = buildSelectionListOptionA11yProps({
    optionTestId,
    isSelected,
    disabled: props.option.disabled === true,
    positionInSet: props.positionInSet ?? 1,
    setSize: props.setSize ?? 1,
    accessibilityLabel: optionAccessibilityLabel,
    pattern: a11yPattern,
    tabIndex:
      optionTabBehavior === 'input-owned'
        ? -1
        : props.isFocused && props.option.disabled !== true
          ? 0
          : -1,
  });
  // ONE OPTION IS ONE CELL, at every column count — the control, the corner
  // accessory and the expanded panel all live in it. Only WHICH node is that
  // cell changes with the layout:
  //
  //  - multi-column: the visual row above owns the cells, so this wrapper IS
  //    the cell;
  //  - single column: there is no `SelectionListColumnRow`, so this wrapper
  //    is the ROW and the cell is one node inside it.
  //
  // The single-column shape used to split the option across up to three
  // sibling cells (control, accessory overlay, open panel), which left every
  // unexpanded row one cell wide next to a two-cell selected row — the
  // raggedness that made assistive technology invent a second column.
  const cellPlacement = props.cellPlacement ?? null;
  // A disabled custom body with nothing of its own to open or select is a static note (a trust
  // disclosure at the head of a sheet, "no one yet" with its next step), not an unavailable choice:
  // it is no control and carries no disabled state, which would reach a button inside it.
  // A disabled choice still dims.
  const staticContent = props.option.content !== undefined
    && props.option.disabled === true
    && props.option.onSelect === undefined
    && props.option.openStep === undefined;
  // The cell also contains independent accessory controls. Only the main option is disabled;
  // aria-disabled on their ancestor would override an enabled accessory's own state.
  const cellDisabled = props.option.disabled === true
    && !staticContent
    && expandedVisual == null
    && !(rightAccessoryOutsidePressable && rightAccessory !== undefined);
  const rowButtonId = selectionListRowButtonDomId(optionTestId);
  // A checkbox row's cell also holds its control and details button; the row is named by its own words alone.
  const cellName = isCheckbox ? { labelledById: rowButtonId } : {};
  const wrapperCellAria = buildSelectionListGridCellWrapperA11yProps({
    ...cellName,
    pattern: a11yPattern,
    placement: cellPlacement,
    optionDomId: optionTestId,
    isSelected,
    disabled: cellDisabled,
  });
  const rowAria =
    wrapperCellAria !== null
      ? null
      : buildSelectionListRowA11yProps({
          pattern: a11yPattern,
          rowIndex: props.rowIndex ?? props.positionInSet ?? 1,
        });
  const innerCellAria =
    rowAria === null
      ? null
      : buildSelectionListGridCellWrapperA11yProps({
          ...cellName,
          pattern: a11yPattern,
          placement: SELECTION_LIST_SINGLE_COLUMN_CELL_PLACEMENT,
          optionDomId: optionTestId,
          isSelected,
          disabled: cellDisabled,
        });
  // True wherever the activatable control sits inside a cell — it is then a
  // widget, and the cell owns the role, the DOM id and the selected state.
  const isGridCell = wrapperCellAria !== null || innerCellAria !== null;
  // Card presentation (see `SelectionListOptionPresentationContext`). Read
  // here rather than threaded as a prop because only this leaf consumes it.
  const optionPresentation = React.useContext(
    SelectionListOptionPresentationContext,
  );
  const isCard = optionPresentation === 'card';
  // A tile list draws each choice as a tile; its commands (Show all, Add an agent) and custom bodies stay rows.
  // A command among the tiles (a choice that only opens its fix) is a tile without a box.
  const isTile = optionPresentation === 'tile' && props.option.content === undefined
    && (props.option.command !== true || props.cellPlacement?.columnSpan === 1);
  const menuTitleOneLine = React.useContext(SelectionListMenuTitleOneLineContext);
  const pageTextEdge = React.useContext(SelectionListPageTextEdgeContext);
  const fieldEdge = React.useContext(SelectionListFieldEdgeContext);
  // The keyboard cursor paints only once the keyboard (or a moving pointer) has put it on a row: the row the list
  // merely starts on would read as a second selection, grey under a resting pointer (U8 R2 E5).
  // Only the row that holds the cursor reads this, so the first move of the pointer doesn't redraw every other row.
  const paintsFocus = props.isFocused && React.use(SelectionListExplicitRowFocusContext);
  // The pointer moves the list's one highlight to this row (a card has no focus fill to duplicate).
  const handlePointerHighlight = () => {
    if (!isCard) focusOptionFromPointer?.(props.option.id);
    props.option.onHighlight?.();
  };
  const handlePointerLeave = () => {
    if (!isCard) focusOptionFromPointer?.(null);
  };
  const rowRole = optionPresentation === 'menu' ? 'menu' : 'item';
  // The card is the SINGLE owner of the option's fill: an unselected card
  // paints nothing, so it stays quiet on any pane (a base fill reads as a grey
  // slab on a floating glass material), and a selected one paints the selected
  // surface over both the row and its expanded controls. Resolved per render so
  // the card follows a live theme swap; the geometry above is theme-independent.
  // The selected card is one tile around the model and its options (lab round 4 B, owner 2026-11-19); its title is
  // bold beside its check. Idle cards paint the row base.
  const cardFillStyle = isCard
    ? {
        backgroundColor: isSelected
          ? resolveSelectionListPaint(theme, 'row', 'selected', paintColor(theme.colors.surface.selected)).background.color
          : resolveSelectionListPaint(theme, 'row').background.color,
      }
    : null;
  // At one column there is no `SelectionListColumnRow`, so this envelope IS
  // the card row and carries the gap that separates it from the row above —
  // the same gap, from the same owner, that the column wrapper applies at two.
  // A card that is a grid CELL takes none: its row already carries one, and a
  // second would double it. Spread rather than merged into a `style` array so
  // a flush row still carries no style prop at all.
  // Deliberately the option's POSITION, not its `aria-rowindex`: the gap
  // separates one card from the card above it, and a section header is not a
  // card. Feeding the row index here would open an 8px gap above the first
  // card of every section the moment header rows started taking indices.
  const cardRowGapPx = resolveSelectionListCardRowGapPx({
    isCard: isCard || isTile,
    rowIndex:
      props.cellPlacement === undefined || props.cellPlacement === null
        ? props.positionInSet
        : undefined,
  });
  const isMenu = optionPresentation === 'menu';
  const isSection = optionPresentation === 'section';
  const treeIndentPx = props.option.treeDepth ? props.option.treeDepth * resolveHappierCollectionTreeChildIndentPx() : 0;
  const wrapperStyle = [
    // A custom body moves whole; an `Item` row moves only its content, so its fill keeps the full row (lab fFolders).
    treeIndentPx && props.option.content !== undefined ? { marginStart: treeIndentPx } : null,
    isMenu ? menuStyles.container : null,
    isSection ? menuStyles.section : null,
    ...(isCard
      ? [
          cardStyles.container,
          cardFillStyle,
          cardRowGapPx === undefined ? null : { marginTop: cardRowGapPx },
        ]
      : isTile ? [tileStyles.fill, cardRowGapPx === undefined ? null : { marginTop: cardRowGapPx }] : []),
  ];
  const cardWrapperProps =
    isCard || isMenu || isSection || isTile || (treeIndentPx > 0 && props.option.content !== undefined)
      ? { style: wrapperStyle }
      : {};
  // In card mode the trailing accessory leaves the row's flow entirely and
  // becomes a corner overlay, so stacking a selection mark above a favourite
  // toggle costs zero row height. `Item` still reserves the horizontal room
  // (see SELECTION_LIST_CARD_ACCESSORY_BOX_PX) so a long title cannot run
  // underneath it.
  const cardAccessory = isCard ? rightAccessory : undefined;
  // The picker anatomy marks the ONE current choice of a single-choice list with a trailing check
  // after any accessory the option brings (the body publishes whether this list wants it). Custom
  // `content` rows draw their own tree, so they are left alone.
  const marksRow =
    !isCard &&
    props.option.content === undefined &&
    (rowMark === 'check'
      ? isSelected
      : rowMark === 'enter'
        ? props.isFocused
        : endsWithBox);
  const selectedMark = marksRow ? (
    <View
      testID={
        props.measureMode === true
          ? undefined
          : selectionListTestId(
              props.rootTestID,
              props.stepId,
              rowMark === 'enter'
                ? 'option-enter-mark'
                : endsWithBox
                  ? 'option-checkbox'
                  : 'option-selected-mark',
              props.option.id,
            )
      }
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={selectedMarkStyles.mark}
    >
      {rowMark === 'enter' ? (
        <Icon
          name="arrow-elbow-down-left"
          size={ICON_SIZE.sm}
          color={theme.colors.text.tertiary}
        />
      ) : endsWithBox ? (
        // Beside a control of its own the row's trailing edge is outside its press target, so the box presses the row
        // itself, for a pointer only: the row is the one checkbox the keyboard and assistive technology meet.
        rightAccessoryOutsidePressable && props.measureMode !== true ? (
          <HappierPressable
            accessible={false}
            tabIndex={-1}
            preserveFocusOnPress
            disabled={props.option.disabled === true}
            hitReach={{ left: SELECTION_LIST_SELECTED_MARK_GAP_PX / 2 }}
            onPress={() => { handlePress(); }}
          >
            {boxGlyph}
          </HappierPressable>
        ) : boxGlyph
      ) : (
        <Icon
          name="check"
          size={ICON_SIZE.sm}
          color={theme.colors.text.primary}
        />
      )}
    </View>
  ) : null;
  // In a roster every row keeps the check's slot, so a row's trailing columns stand where the chosen row's do. A row's
  // own mark (a favourite star) takes that slot once the row is reached, never width of its own.
  const roster = React.useContext(SelectionListRosterContext);
  const rosterMark = roster && rowMark === 'check' && rightAccessory !== undefined && !isCard
    ? renderSelectionListAccessory(props.option.rosterMark) : undefined;
  // A row's trailing facts and its selected check are never cut; the label gives way instead, until they would take
  // more than their share of the row (a phone): then they move beneath the label (the shared row rule). A roster's
  // columns stand under its header's captions, so they and the check keep the name's line at any width. A list that ends
  // its rows with a box keeps every box in that one column: there the fact is held to half the row and cut instead.
  const accessoryLayout = !isCard && rightAccessory !== undefined && !roster && !endsWithBox ? 'adaptive' : undefined;
  const accessoryMaxWidth = endsWithBox ? 'half' : 'row';
  const rowRightAccessory = rosterMark != null ? (
      <View style={selectedMarkStyles.accessoryWithMark}>
        {rightAccessory}
        <SelectionListRosterSlot mark={rosterMark} check={selectedMark} />
      </View>
    ) :
    selectedMark === null ? (
      roster && rowMark === 'check' && rightAccessory !== undefined ? (
        <View style={selectedMarkStyles.accessoryWithMark}>
          {rightAccessory}
          <View style={selectedMarkStyles.markReserve} />
        </View>
      ) : rightAccessory
    ) : rightAccessory === undefined ? (
      selectedMark
    ) : (
      // A control of its own (details, a menu) ends every row at one edge, so the chosen row's check stands before it.
      <View style={[selectedMarkStyles.accessoryWithMark, endsWithBox ? selectedMarkStyles.accessoryBeforeBox : null]}>
        {rowMark === 'check' && rightAccessoryOutsidePressable ? <>{selectedMark}{rightAccessory}</> : <>{rightAccessory}{selectedMark}</>}
      </View>
    );
  const itemRightElement = isCard ? (
    rightAccessory === undefined ? undefined : (
      <View style={cardStyles.accessoryReserve} />
    )
  ) : (
    rowRightAccessory
  );
  // Spread rather than passed as `style={isCard ? … : undefined}` so a flush
  // row carries NO style prop at all and `Item` resolves the user's density
  // setting exactly as it does for every other list in the app.
  // Compact card descriptions default to two lines. A consumer that must show a
  // complete disclosure uses Item's existing 0/full-text allowance in both the
  // visible row and its height-measurement mirror.
  // A card's name wraps once rather than cutting: a narrow grid column otherwise left look-alike
  // names ("Nemotron 3.5 Lightning 3…") that no longer said which model they were.
  // Cards side by side share one anatomy: each keeps its description lines' height even when the text is shorter
  // or missing, so neighbouring columns' cards line up instead of drifting by a line per card (design F9). A block
  // of two or more columns places its cells one column wide; a single column (a phone, a narrow pane, a section
  // spanning the pane) has nothing beside it to line up with, so its cards keep their own height.
  const cardSubtitleLines = props.option.subtitleLines ?? 2;
  const cardBesideOthers = props.cellPlacement != null && props.cellPlacement.columnSpan === 1;
  const itemInsetAndTextProps = isCard
    ? { style: cardStyles.itemInset, titleLines: 2, subtitleLines: cardSubtitleLines,
      ...(cardBesideOthers && cardSubtitleLines > 0 ? { subtitleReservedLines: cardSubtitleLines } : {}) }
    : {
      ...(pageTextEdge ? { style: PAGE_TEXT_EDGE_ROW } : fieldEdge ? { style: fieldEdgeStyles.row } : {}),
      ...(props.option.subtitleLines === undefined ? {} : { subtitleLines: props.option.subtitleLines }),
      ...(menuTitleOneLine && (props.option.subtitle || props.option.subtitleContent) ? { titleLines: 1 } : {}),
      ...(props.option.labelLines === undefined ? {} : { titleLines: props.option.labelLines }),
    };
  // The overlay carries no role of its own: it is part of the option, and the
  // option's cell (this wrapper at two columns, the node inside it at one)
  // already owns it. Giving it a cell of its own was how the single-column
  // grid grew columns it never declared.
  //
  // `identified` is false for the measure mirror, which must stay free of
  // testIDs and roles while keeping the identical layout.
  const renderCardAccessoryOverlay = (identified: boolean) =>
    cardAccessory === undefined ? null : (
      <View
        testID={
          identified
            ? selectionListTestId(
                props.rootTestID,
                props.stepId,
                'option-card-accessory',
                props.option.id,
              )
            : undefined
        }
        pointerEvents="box-none"
        style={cardStyles.accessory}
      >
        {cardAccessory}
      </View>
    );
  // Inside a grid CELL the control is a widget, not the cell: the cell above
  // already carries the role, the DOM id `aria-activedescendant` points at,
  // and the selected/disabled state. Re-emitting them here would nest a
  // gridcell inside a gridcell and duplicate the id.
  const {
    role: _cellOwnedRole,
    id: _cellOwnedId,
    ...optionAriaWithoutCellIdentity
  } = optionAria;
  const webOptionAriaWithNumbers: Record<string, unknown> = isGridCell ? optionAriaWithoutCellIdentity : optionAria;
  // A row given no set size or position takes the ones its list publishes (`listOptionSetPosition`),
  // read by its pressable alone, so results arriving above it or a changed count do not redraw this row.
  const listPublishesSetSize = props.setSize === undefined && optionAria.role === 'option';
  const listPublishesPosition = props.positionInSet === undefined && optionAria.role === 'option';
  const webOptionAria = { ...webOptionAriaWithNumbers };
  if (listPublishesSetSize) delete webOptionAria['aria-setsize'];
  if (listPublishesPosition) delete webOptionAria['aria-posinset'];
  const customContentAccessibilityProps =
    Platform.OS === 'web'
      ? (webOptionAria as unknown as Record<string, never>)
      : {
          accessibilityLabel: optionAria.accessibilityLabel,
          accessibilityState: optionAria.accessibilityState,
        };
  const stepLabelHighlightQuery = React.useContext(SelectionListLabelHighlightQueryContext);
  const titleHighlightQuery = props.option.labelHighlightQuery !== undefined
    ? (props.option.labelHighlightQuery || undefined)
    : stepLabelHighlightQuery;
  if (props.measureMode === true && isTile) {
    // The mirror draws the same tile, without its identity, so the measured height is the one the person sees.
    return (
      <View {...cardWrapperProps}>
        <SelectionListTile selected={isSelected} disabled={props.option.disabled === true} reached={false}
          checkbox={isCheckbox} icon={icon} title={labelContent ?? optionLabel} fact={displayedSubtitle} factLines={props.option.subtitleLines}
          factControl={rightAccessory} renderPressable={body => <View style={tileStyles.pressable}>{body}</View>} />
        {expandedContent}
      </View>
    );
  }
  if (props.measureMode === true) {
    // Identity-free mirror. Skip the role="option" ARIA spread and option
    // testID / wrapper testID. The Item — and the selected row's expanded
    // body — still render so the layout matches the visible row exactly
    // (height-stable).
    return (
      // The mirror takes the SAME card treatment as the live row —
      // including the accessory relocation, which is what actually
      // changes the natural height, and the row gap, which the measured
      // stack's height includes — or it would measure a layout the user
      // never sees.
      <View {...cardWrapperProps}>
        <Item
          rowRole={rowRole}
          dataSet={rowSurfaceDataSet}
          titleDataSet={labelSurfaceDataSet}
          titleStyle={[isCard && isSelected ? cardStyles.selectedTitle : null, props.option.person ? personStyles.name : null, themeSurfaceStyles.surface(themeSurfaceEnabled ? labelSurface : undefined)]}
          pressableStyle={[isCard && isSelected ? cardStyles.selectedRowFill : null, themeSurfaceStyles.surface(themeSurfaceEnabled ? rowSurface : undefined)]}
          title={labelContent ?? optionLabel}
          titleAccessory={titleAccessory}
          titleQualifier={props.option.titleQualifier}
          contentAlign={props.option.contentAlign}
          titleHighlightQuery={titleHighlightQuery}
          subtitle={displayedSubtitle}
          subtitleLeading={subtitleLeading}
          titleEllipsizeMode={props.option.labelEllipsizeMode}
          subtitleEllipsizeMode={props.option.subtitleEllipsizeMode}
          icon={icon}
          {...(props.option.person ? { iconBoxSize: PERSON_FACE_BOX_PX } : {})}
          rightElement={itemRightElement}
          accessoryMaxWidth={accessoryMaxWidth}
          accessoryLayout={accessoryLayout}
          rightElementOutsidePressable={
            !isCard && rightAccessoryOutsidePressable
          }
          selected={isSelected}
          selectedFill={selectionTakesFill}
          focused={paintsFocus}
          disabled={props.option.disabled === true}
          loading={props.option.loading === true}
          showChevron={Boolean(props.option.openStep) || disclosureExpanded !== undefined}
          accessibilityState={disclosureExpanded === undefined ? undefined : { expanded: disclosureExpanded }}
          keepChevronWithRightElement={
            // A row that opens in place keeps its turning caret beside its accessory (the public link's state).
            props.option.keepChevronWithAccessory === true || disclosureExpanded !== undefined
          }
          webRole="presentation"
          {...(treeIndentPx > 0 ? { treeIndentPx } : {})}
          {...itemInsetAndTextProps}
          {...itemBottomProps}
        />
        {renderCardAccessoryOverlay(false)}
        {expandedContent}
      </View>
    );
  }
  const selectedOrFocused = fillsSelected || paintsFocus;
  const tileOutsideAccessory = isTile && rightAccessory !== undefined;
  const renderTilePressable = (body: React.ReactElement) => (
    <ListOptionPressable
      {...{ dataSet: rowSurfaceDataSet }}
      readsListOptionSetSize={listPublishesSetSize}
      readsListOptionPosition={listPublishesPosition}
      testID={optionTestId}
      onPressIn={props.option.onPressIn}
      onHoverIn={props.option.disabled === true ? undefined : () => { setHovered(true); handlePointerHighlight(); }}
      onHoverOut={() => { setHovered(false); handlePointerLeave(); }}
      onPress={handlePress}
      disabled={props.option.disabled === true}
      accessibilityRole={isCheckbox ? 'checkbox' : 'button'}
      accessibilityLabel={optionAria.accessibilityLabel ?? (typeof optionLabel === 'string' ? optionLabel : undefined)}
      accessibilityState={{ checked: isCheckbox ? isSelected : undefined, selected: isSelected, disabled: props.option.disabled === true }}
      {...(Platform.OS === 'web'
        ? (isGridCell
          ? { role: isCheckbox ? 'checkbox' : 'button', id: rowButtonId, tabIndex: optionAria.tabIndex,
            'aria-checked': isCheckbox ? isSelected : undefined, 'aria-disabled': props.option.disabled === true || undefined }
          : webOptionAria) as unknown as Record<string, never>
        : {})}
      style={state => [tileStyles.pressable, state.pressed ? { backgroundColor: paintColor(theme.colors.surface.pressed) } : null,
        themeSurfaceStyles.surface(themeSurfaceEnabled ? rowSurface : undefined)]}
    >
      {body}
    </ListOptionPressable>
  );
  const row = isTile ? (
    <SelectionListTile
      selected={isSelected}
      disabled={props.option.disabled === true}
      reached={hovered || paintsFocus}
      checkbox={isCheckbox}
      icon={icon}
      title={labelContent ?? optionLabel}
      highlightQuery={titleHighlightQuery}
      fact={displayedSubtitle}
      factLines={props.option.subtitleLines}
      factControl={tileOutsideAccessory ? rightAccessory : undefined}
      renderPressable={renderTilePressable}
      checkTestID={selectionListTestId(props.rootTestID, props.stepId, 'option-checkbox', props.option.id)}
    />
  ) : staticContent ? (
      <View
        {...{ dataSet: rowSurfaceDataSet }}
        testID={optionTestId}
        style={themeSurfaceStyles.surface(themeSurfaceEnabled ? rowSurface : undefined)}
      >
        {props.option.content}
      </View>
    ) : props.option.content !== undefined ? (
      <ListOptionPressable
        {...{ dataSet: rowSurfaceDataSet }}
        readsListOptionSetSize={listPublishesSetSize}
        readsListOptionPosition={listPublishesPosition}
        testID={optionTestId}
        onPressIn={props.option.onPressIn}
        onHoverIn={props.option.disabled === true ? undefined : handlePointerHighlight}
        onHoverOut={handlePointerLeave}
        onPress={handlePress}
        {...(Platform.OS === 'web'
          ? ({
              onKeyDown: (event: any) => {
                if (props.option.disabled === true) return;
                const key = event?.nativeEvent?.key ?? event?.key;
                if (key !== ' ' && key !== 'Spacebar' && key !== 'Enter')
                  return;
                event?.preventDefault?.();
                handlePress();
              },
            } as Record<string, unknown>)
          : {})}
        accessibilityRole={Platform.OS === 'web' ? undefined : 'button'}
        disabled={props.option.disabled === true}
        {...customContentAccessibilityProps}
        style={(state) => {
          return [{
            // In card mode the card owns the selected fill and wraps the
            // expanded content with it. Painting it here too would put a
            // SQUARE-cornered surface behind the rounded card — the exact
            // conflict that made the card impossible to add at the call
            // site. Transient press feedback still belongs to the pressable,
            // since it tracks this control, not the option; hover moves the
            // list's one highlight instead of painting a second fill.
            backgroundColor: state.pressed
              ? paintColor(theme.colors.surface.pressed)
              : selectedOrFocused && !isCard
                ? paintColor(theme.colors.surface.selected)
                : undefined,
            opacity: props.option.disabled === true ? 0.5 : 1,
          }, themeSurfaceStyles.surface(themeSurfaceEnabled ? rowSurface : undefined)];
        }}
      >
        {props.option.content}
      </ListOptionPressable>
    ) : (
      <Item
        rowRole={rowRole}
        testID={optionTestId}
        dataSet={rowSurfaceDataSet}
        titleDataSet={labelSurfaceDataSet}
        titleStyle={[isCard && isSelected ? cardStyles.selectedTitle : null, props.option.person ? personStyles.name : null, themeSurfaceStyles.surface(themeSurfaceEnabled ? labelSurface : undefined)]}
        title={labelContent ?? optionLabel}
        titleAccessory={titleAccessory}
        titleQualifier={props.option.titleQualifier}
        contentAlign={props.option.contentAlign}
        titleHighlightQuery={titleHighlightQuery}
        subtitle={displayedSubtitle}
        subtitleLeading={subtitleLeading}
        titleEllipsizeMode={props.option.labelEllipsizeMode}
        subtitleEllipsizeMode={props.option.subtitleEllipsizeMode}
        icon={icon}
        {...(props.option.person ? { iconBoxSize: PERSON_FACE_BOX_PX } : {})}
        rightElement={itemRightElement}
        accessoryMaxWidth={accessoryMaxWidth}
        accessoryLayout={accessoryLayout}
        rightElementOutsidePressable={
          !isCard && rightAccessoryOutsidePressable
        }
        onPressIn={props.option.onPressIn}
        onHoverIn={props.option.disabled === true ? undefined : () => {
          setHovered(true);
          handlePointerHighlight();
        }}
        onHoverOut={() => {
          setHovered(false);
          handlePointerLeave();
        }}
        onPress={handlePress}
        selected={isSelected}
        selectedFill={selectionTakesFill}
        // A selected card owns the fill over its row AND its expanded controls; the row's own selected fill on top
        // stacked a darker band over the title (owner 11-15 C6), so inside a selected card the row paints none.
        pressableStyle={[isCard && isSelected ? cardStyles.selectedRowFill : null, themeSurfaceStyles.surface(themeSurfaceEnabled ? rowSurface : undefined)]}
        focused={paintsFocus}
        // The list has one highlight and the pointer moves it; a hover fill of its own would show a second row selected.
        hoverFill={false}
        disabled={props.option.disabled === true}
        loading={props.option.loading === true}
        showChevron={Boolean(props.option.openStep) || disclosureExpanded !== undefined}
        accessibilityState={disclosureExpanded === undefined ? undefined : { expanded: disclosureExpanded }}
        keepChevronWithRightElement={
          props.option.keepChevronWithAccessory === true || disclosureExpanded !== undefined
        }
        accessibilityRole={isCheckbox ? 'checkbox' : 'button'}
        accessibilityLabel={optionAria.accessibilityLabel}
        webTabIndex={optionAria.tabIndex}
        webRole={
          isGridCell ? (isCheckbox ? 'checkbox' : 'button') : selectionListOptionWebRole(a11yPattern)
        }
        webId={isGridCell ? rowButtonId : optionAria.id}
        accessibilityPositionInSet={
          optionAria.role === 'option' && !listPublishesPosition ? optionAria['aria-posinset'] : undefined
        }
        accessibilitySetSize={
          optionAria.role === 'option' && !listPublishesSetSize ? optionAria['aria-setsize'] : undefined
        }
        {...(treeIndentPx > 0 ? { treeIndentPx } : {})}
        {...itemInsetAndTextProps}
        {...itemBottomProps}
      />
    );
  // Everything the option owns, in reading order. In `listbox` mode these are
  // the wrapper's direct children exactly as they have always been; in `grid`
  // mode they are the contents of the option's one cell.
  // A row of a checkbox list is a record, parted by the rule at its text edge, though it sits in a grid cell.
  // A single-column row states its place in its section; the row's anatomy (`Item`) decides whether it draws.
  // A menu's rows part by space alone, its active row the one fill (lab workflow-canvas-v2-1205 canvas-palette).
  const rowRules = React.useContext(SelectionListRowRulesContext);
  const orderedRow = props.followed === undefined || !rowRules || isCard || (isGridCell && !opensWithBoxColumn) || optionPresentation === 'menu' ? row : (
    <HappierListRowFollowedContext.Provider value={props.followed}>
      <HappierListRowPrecedesSelectedContext.Provider value={props.nextFocused === true || (selectionTakesFill && props.nextSelected === true)}>
        {row}
      </HappierListRowPrecedesSelectedContext.Provider>
    </HappierListRowFollowedContext.Provider>
  );
  // The cursor skips a row that cannot be chosen, so Tab is the only way to that row's controls (its details).
  const controlsInTabOrder = !React.useContext(SelectionListHostsRowControlsContext) || props.isFocused || props.option.disabled === true;
  const optionOwnedContent = (
    <SelectionListOptionStateContext.Provider value={optionState}>
      <HappierControlsInTabOrderContext.Provider value={controlsInTabOrder}>
        {orderedRow}
        {renderCardAccessoryOverlay(true)}
        {expandedContent}
      </HappierControlsInTabOrderContext.Provider>
    </SelectionListOptionStateContext.Provider>
  );
  // The list reads the option from the cell when focus enters one of the option's controls.
  const cellOptionProps = isGridCell ? { dataSet: selectionListCellDataSet(props.option.id) } : null;
  return (
    <View
      ref={optionNodeRef}
      testID={optionWrapperTestId}
      onLayout={registerScrollItemLayout?.(props.option.id, optionNodeRef)}
      {...cardWrapperProps}
      {...((wrapperCellAria ?? rowAria ?? {}) as unknown as Record<
        string,
        never
      >)}
      {...(wrapperCellAria === null ? null : cellOptionProps)}
    >
      {innerCellAria === null ? (
        optionOwnedContent
      ) : (
        <View {...(innerCellAria as unknown as Record<string, never>)} {...cellOptionProps} style={isTile ? tileStyles.fill : undefined}>
          {optionOwnedContent}
        </View>
      )}
    </View>
  );
});

/** The next option's place facts for the one list-row rule: followed, and that option's highlight and selection. */
export function resolveSelectionListRowOrder(
  next: SelectionListOption | null,
  state: Readonly<{ focusedOptionId: string | null; selectedOptionIds: ReadonlySet<string> }>,
): Readonly<{ followed: boolean; nextFocused: boolean; nextSelected: boolean }> {
  return {
    followed: next !== null,
    nextFocused: next !== null && state.focusedOptionId === next.id,
    nextSelected: next !== null && (state.selectedOptionIds.has(next.id) || next.selected === true),
  };
}

export function PlanSuccessRows(
  props: RenderPlanRowsProps,
): React.ReactElement {
  const options = props.plan.options;
  const reservesLeadingSlot = sectionReservesLeadingSlot(options);
  // A tile section of a list of rows draws its options as tiles; the list's other sections keep their rows.
  const sectionTiles = props.sectionGrid?.tileSectionIds.has(props.plan.id) === true;
  const inSection = (rows: React.ReactElement): React.ReactElement => sectionTiles
    ? <SelectionListTileSection>{rows}</SelectionListTileSection>
    : rows;
  const renderOption = (
    option: SelectionListOption,
    index: number,
    cellPlacement?: SelectionListGridCellPlacement,
    rowIndex?: number,
    next?: SelectionListOption | null,
  ): React.ReactElement => (
    <PlanOptionRow
      key={option.id}
      option={option}
      rootTestID={props.rootTestID}
      stepId={props.stepId}
      isSelected={props.selectedOptionIds.has(option.id)}
      isFocused={props.focusedOptionId === option.id}
      onSelect={props.onSelect}
      onPushStep={props.onPushStep}
      positionInSet={props.optionPositionById?.get(option.id) ?? index + 1}
      setSize={props.optionSetSize ?? options.length}
      measureMode={props.measureMode}
      reservesLeadingSlot={reservesLeadingSlot}
      {...(cellPlacement === undefined ? {} : { cellPlacement })}
      {...(rowIndex === undefined ? {} : { rowIndex })}
      {...(next === undefined ? {} : resolveSelectionListRowOrder(next, props))}
    />
  );
  const columnCount = props.columnCount ?? 1;
  // Single column returns the SAME tree it always did — not a parallel
  // "simple" branch, but literally the rows with nothing wrapped around
  // them. That identity is what guarantees mobile and every existing
  // consumer are untouched by this variant; the public render tests in
  // `SelectionList.columns.test.tsx` assert that one column draws no column rows.
  if (columnCount <= 1) {
    // At one column the option wrapper is the row, so it needs the popup-
    // wide index directly. `rowIndexOffset` is absent outside `grid` mode
    // (and in a bare harness), where no row index is emitted at all.
    const offset = props.rowOffset;
    return inSection(
      <>
        {options.map((option, index) =>
          renderOption(
            option,
            index,
            undefined,
            offset === undefined ? undefined : offset.rowIndex + index + 1,
            options[index + 1] ?? null,
          ),
        )}
      </>
    );
  }
  // A section too short to fill a row spans the pane instead of leaving a
  // hole beside its only card. Decided by the geometry module so the ARIA
  // column indices and the arrow keys agree with what is painted.
  const { columnCount: sectionColumnCount, columnSpan } = resolveSelectionListSectionLayout(
    props.plan.id,
    options,
    columnCount,
    props.sectionGrid,
  );
  const rowOffset = props.rowOffset;
  return inSection(
    <>
      {chunkIntoColumnBlocks(options, sectionColumnCount).map(
        (blockOptions, blockIndex, blocks) => {
          const firstOptionIndex = blocks
            .slice(0, blockIndex)
            .reduce((sum, block) => sum + block.length, 0);
          return (
            <SelectionListColumnRow
              // Keyed by the block's LEADING option so a block keeps its
              // identity when the list above it grows or shrinks.
              key={`column-row:${blockOptions[0]?.id ?? blockIndex}`}
              columnCount={sectionColumnCount}
              columnGapPx={props.columnGapPx}
              rowIndex={(rowOffset?.rowIndex ?? 0) + firstOptionIndex + 1}
              optionRowIndex={(rowOffset?.optionRowIndex ?? 0) + blockIndex + 1}
            >
              {blockOptions.map((option, cellIndex) =>
                renderOption(
                  option,
                  firstOptionIndex + cellIndex,
                  { columnIndex: (cellIndex % sectionColumnCount) + 1, columnSpan },
                ),
              )}
            </SelectionListColumnRow>
          );
        },
      )}
    </>
  );
}

/**
 * RUX-1 Issue 8: animated wrapper for dynamic-section success rows. Tracks
 * the previous `transitionKey` so the slide direction can be derived from
 * key length (longer key = drill deeper = forward; shorter = walk-up =
 * backward). Same-length swaps default to forward — they're rare in
 * practice (e.g. typing into a sibling directory) and forward feels right
 * for "switching context".
 */
export function PlanAnimatedSuccessRows(
  props: RenderPlanRowsProps & {
    transitionKey: string;
    sectionTestId: string;
  },
): React.ReactElement {
  const previousKeyRef = React.useRef<string>(props.transitionKey);
  const direction: 'forward' | 'backward' = React.useMemo(() => {
    const prev = previousKeyRef.current;
    const next = props.transitionKey;
    if (prev === next) return 'forward';
    return next.length < prev.length ? 'backward' : 'forward';
  }, [props.transitionKey]);
  React.useEffect(() => {
    previousKeyRef.current = props.transitionKey;
  }, [props.transitionKey]);
  return (
    <SlideTransitionSwitch
      contentKey={props.transitionKey}
      direction={direction}
      blur={false}
      preset="routine"
      testID={selectionListTestId(props.sectionTestId, 'transition')}
    >
      <PlanSuccessRows
        plan={props.plan}
        rootTestID={props.rootTestID}
        stepId={props.stepId}
        selectedOptionIds={props.selectedOptionIds}
        focusedOptionId={props.focusedOptionId}
        onSelect={props.onSelect}
        onPushStep={props.onPushStep}
        optionPositionById={props.optionPositionById}
        optionSetSize={props.optionSetSize}
        measureMode={props.measureMode}
        columnCount={props.columnCount}
        sectionGrid={props.sectionGrid}
        columnGapPx={props.columnGapPx}
        rowOffset={props.rowOffset}
      />
    </SlideTransitionSwitch>
  );
}

/**
 * FR3-9 — `SlideTransitionSwitch` wrapper around virtualized rows for
 * directory-drill animation. Mirrors `PlanAnimatedSuccessRows` direction
 * inference (longer key = drill deeper = forward; shorter = walk-up =
 * backward) but accepts arbitrary children so the virtualized list-hosted
 * virtualized section can participate in the same animation contract as
 * mapped rows.
 *
 * Why a separate component (rather than threading children into
 * `PlanAnimatedSuccessRows`): the mapped helper internally renders
 * `<PlanSuccessRows>` from a `RenderPlanRowsProps`; coupling that helper to
 * "either rows or a virtualized hosting child" would muddy a clean contract.
 * Keeping a small dedicated shell keeps both paths self-contained.
 */
export function VirtualizedTransitionShell(
  props: Readonly<{
    transitionKey: string;
    sectionTestId: string;
    children: React.ReactNode;
  }>,
): React.ReactElement {
  const previousKeyRef = React.useRef<string>(props.transitionKey);
  const direction: 'forward' | 'backward' = React.useMemo(() => {
    const prev = previousKeyRef.current;
    const next = props.transitionKey;
    if (prev === next) return 'forward';
    return next.length < prev.length ? 'backward' : 'forward';
  }, [props.transitionKey]);
  React.useEffect(() => {
    previousKeyRef.current = props.transitionKey;
  }, [props.transitionKey]);
  return (
    <SlideTransitionSwitch
      contentKey={props.transitionKey}
      direction={direction}
      blur={false}
      preset="routine"
      testID={selectionListTestId(props.sectionTestId, 'transition')}
    >
      {props.children}
    </SlideTransitionSwitch>
  );
}
