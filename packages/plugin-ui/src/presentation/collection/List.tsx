import { createContext, useCallback, useContext, useId, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { HappierBodyEdgeContext } from '../layout/columnEdge.js';
import { useHappierPrecisePointer } from '../interaction/precisePointer.js';
import { Dimensions, Platform, View, type TextStyle, type ViewStyle } from 'react-native';

import {
  resolveHappierUiPalette,
  useOptionalHappierUiPalette,
  useOptionalHappierUiTheme,
  useOptionalHappierUiTypography,
} from '../../environment/context.js';
import type { HappierTypeRole, HappierUiTheme, HappierUiTypography } from '../../environment/types.js';
import type {
  HappierGestureResponderEvent,
  HappierPortableStyle,
  HappierStyleProp,
} from '../portableTypes.js';
import { HappierSpinner } from '../feedback/Spinner.js';
import { HAPPIER_FOCUS_RING_DELEGATED_STYLE, happierFocusRingStyle } from '../interaction/focusVisible.js';
import { HappierPressable } from '../interaction/Pressable.js';
import { HappierTextActionEdgeContext } from '../interaction/textActionEdge.js';
import { HAPPIER_PRESS_FEEDBACK_V1, happierInteractionTransitionStyle } from '../interaction/pressFeedback.js';
import { HappierDivider } from '../content/Foundation.js';
import { HAPPIER_PAGE_METRICS, isHappierPageRowAccessoryStacked, isHappierPageRowNarrow } from '../layout/pageMetrics.js';
import { resolveHappierViewportClass } from '../layout/viewportClass.js';
import type { HappierPageRowMetrics } from '../layout/pageRowMetrics.js';
import { HAPPIER_NAMED_ROW_FIELD_LAYOUT, HappierPageRowFieldLayoutContext } from '../layout/pageRowField.js';
import { resolveHappierPageRowDetailLayout } from '../layout/pageRowDetail.js';
import { HAPPIER_FIELD_BOX_METRICS } from '../form/FieldBox.js';
import { happierPageRowDividerInset, happierPageRowDividerWidth, useHappierPageSection } from '../layout/PageSection.js';
import { HAPPIER_PAGE_TEXT, resolveHappierPageTextStyle } from '../layout/pageText.js';
import { resolveHappierToneTextColor, type HappierTone } from '../semantics.js';
import { HappierText } from '../text/Text.js';
import { HappierIconLabelGrowthContext, resolveHappierIconBesideLabelPx, useHappierRowTextGrowth } from '../text/hostFontScale.js';
import { HAPPIER_MIDDLE_ELLIPSIS_STYLE, splitForWebMiddleEllipsis } from '../text/middleEllipsis.js';
import { HAPPIER_META_COLUMN_STYLE } from '../text/metaColumn.js';
import { resolveHappierTypeRoleStyle } from '../text/typeRole.js';
import {
  nativeCollectionItem,
  resolveHappierItemBehavior,
  type HappierItemDensity,
  type HappierRovingCollectionItem,
} from './semantics.js';
import { useHappierItemGroupItemBehavior } from './ItemGroup.js';
import { HappierRowActionsReveal as RowActionsReveal, ListItemFrame, ListItemOverlayActions, useHappierListRowHovered } from './ListItemFrame.js';
import { useHappierRovingRowStop } from './rovingRowStop.js';
export const HappierRowActionsReveal: (props: Readonly<{ children: ReactNode }>) => ReactElement = RowActionsReveal;
import {
  HAPPIER_COLLECTION_LIST_METRICS,
  type HappierCollectionRowRole,
  HAPPIER_COLLECTION_LIST_TEXT,
  HappierListRowOpenContext,
  HappierListRowPrecedesSelectedContext,
  HappierCardSelectionRingContext,
  HappierCardFillsCellContext,
  HappierCardActionsCornerContext,
  resolveHappierCollectionListRowPadding,
  useHappierCollectionListRow,
  useHappierCollectionTableRow,
  HappierCollectionRowActionsAtRestContext,
  HappierCollectionTreeRowContext,
  HappierListRowFollowedContext,
  HappierListRowRule,
  resolveHappierCollectionRowTextStartPx,
  resolveHappierListRowRuleShown,
} from './CollectionList.js';
import { resolveHappierTextStepStyle } from '../layout/pageText.js';
import { useHappierMaterialColorResolver } from '../layout/Surface.js';
import { ListGridRow } from './ListGridRow.js';

/**
 * The portable list semantics shared by Happier core, executable Plugin UI and
 * declarative presentation adapters.
 *
 * This owner intentionally handles only the structural list contract:
 * platform-recognized list/list-item roles, labelled sections and row identity.
 * The public virtualized List composes its bounded search/filter/selection
 * state around this shared row owner; product-specific actions still stay in
 * their callers. Letting either a plugin or the core reimplement the row
 * semantics would create a second owner.
 */
/** The web List row supplies membership for arbitrary authored content. */
export const HappierListItemMembershipContext = createContext(false);
/**
 * A table row whose selected cell draws the focus (the Collection's cell cursor): the row keeps its keyboard focus
 * but not its own ring, so one ring says where the keys act.
 */
export const HappierListRowFocusDelegatedContext = createContext(false);

export type HappierListProps = Readonly<{
  children?: ReactNode;
  /** Names the collection when its visible surrounding heading is insufficient. */
  accessibilityLabel?: string;
  testID?: string;
  style?: HappierStyleProp;
}>;

export type HappierListSectionProps = Readonly<{
  children?: ReactNode;
  /** Visible and semantic group name. */
  title: string;
  /** Decorated glyphs; the immutable string remains the semantic group name. */
  titleContent?: ReactNode;
  /** A quiet, tabular count beside the title, or a section's quiet fact ("3 environments"). */
  count?: number | string;
  /** What the group's rows share, quiet at the header's end. */
  description?: string;
  /** The description reports a failure ("2 didn't pass"): it takes the danger ink. */
  descriptionTone?: 'danger' | undefined;
  /**
   * The type role of the heading's words; a dense table's groups take `micro`, and a group drawn as a page
   * section (a page-scrolling list's groups) takes the page's section title.
   */
  titleRole?: 'label' | 'micro' | 'group' | 'section';
  /**
   * `middle` keeps a one-line heading's end and gives up its middle (`splitForWebMiddleEllipsis`): a
   * "<Source> · <Environment>" sub-heading shrinks its shared Source first and keeps the part that tells
   * it apart from its siblings. Omitted, the heading ends in a tail ellipsis.
   */
  titleEllipsizeMode?: 'middle';
  /**
   * A narrow band: the name keeps line 1; what the rows share and the action stand on line 2 (DESIGN "Phones
   * recompose"). Wide bands keep them on one line.
   */
  stacked?: boolean;
  /** One control at the header's end ("See all"), beside — never inside — the heading's name. */
  action?: ReactNode;
  /**
   * Names the rows' end column ("CPU  Memory  Disk" over a machine's meters) at the end of the name's line, over that
   * column: it stays on line 1 when the band stacks, and gives way to an `action`.
   */
  columnCaption?: ReactNode;
  /**
   * @internal The role of the collection whose scroller hosts this section's
   * rows as the header's SIBLINGS rather than its descendants.
   *
   * A sectioned virtualizer flattens every section into a header cell followed
   * by its row cells, so the header cannot wrap them. That leaves the header a
   * direct child of the collection element, and a collection element only
   * admits the children its role permits: a `listbox` owns groups and options,
   * a `list` owns list items. A heading there is not a permitted child, and an
   * assistive technology then announces a coherent sounding but wrong
   * structure for the whole control.
   *
   * So the header renders as the permitted child that names the section, and
   * each row keeps its section-local position and set size. Native assistive
   * technology still receives the header role, which has no such composition
   * constraint.
   */
  virtualizedCollectionRole?: 'list' | 'listbox' | 'grid' | 'treegrid' | 'radiogroup' | 'group';
  /** @internal One-based row position for a virtualized grid section header. */
  accessibilityRowIndex?: number;
  /** @internal Total row count for a virtualized grid section header. */
  accessibilityRowCount?: number;
  testID?: string;
  style?: HappierStyleProp;
}>;

/**
 * A layered row's content (`contentBesidePressable`) lets presses through to the press target beneath it. The web
 * inherits `none` down the tree, so a control opts back in with `auto`; native skips a `none` subtree entirely, so
 * there the content is `box-none` and its leaves that are not controls are `none` (the Collection's cells).
 */
/** An item row's drawn floor per density; a row's hit area is the whole row, never a taller drawn row. */
export const HAPPIER_ITEM_DENSITY_ROW_HEIGHT = Object.freeze({
  comfortable: 44,
  cozy: 42,
  compact: 38,
  tight: 36,
} satisfies Record<HappierItemDensity, number>);
export const HAPPIER_ROW_CONTENT_POINTER_EVENTS = Platform.OS === 'web' ? 'none' : 'box-none';
/** A layered row's control: its own press target over the row's. */
export const HAPPIER_ROW_CONTROL_POINTER_EVENTS = 'auto';
const ROW_LAYER_STYLE: ViewStyle = { width: '100%', minWidth: 0 };
/** A web grid card's layers take its stretched cell's height: in flow, and across a row's cross axis. */
const CELL_FILL_STYLE: ViewStyle = { height: '100%' };
const CELL_FILL_CROSS_STYLE: ViewStyle = { alignSelf: 'stretch' };
const ROW_LAYER_TARGET_STYLE: HappierPortableStyle = { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, minHeight: 0 };

export type HappierListItemProps = Readonly<{
  rowRole?: HappierCollectionRowRole;
  /**
   * The row's own content. Alone it owns the whole row structurally; beside a
   * semantic title/subtitle it is the row body, rendered after them in the
   * label column. It is never dropped, so no caller loses content silently.
   *
   * Interactive trailing content belongs in `accessory` with
   * `accessoryOutsidePressable`, because the body sits inside the row's own
   * primary Pressable.
   */
  children?: ReactNode;
  /** A bounded semantic row title. Omit it to let children own the row structurally. */
  title?: string;
  subtitle?: string;
  detail?: string;
  /** Decorated text inside the incumbent text hosts, without replacing row anatomy or names. */
  titleContent?: ReactNode;
  subtitleContent?: ReactNode;
  detailContent?: ReactNode;
  /**
   * The subtitle names what the title is (a database column's type under its name), not a description of the
   * value. A value that moves beneath then follows it, so the name and what it is stay together.
   */
  subtitleQualifiesTitle?: boolean;
  /**
   * Optional line bounds for the three semantic text slots.
   *
   * They exist because a virtualized collection with no fixed row height
   * approaches an unmounted row by `averageItemLength * index`
   * (`components/List.tsx#onScrollToIndexFailed`). A row whose title is free to
   * grow to any height makes that average describe no row in particular, so a
   * reveal lands somewhere else and the reader's scroll estimate drifts as they
   * page. Bounding the growth is the collection's own decision, not the row's,
   * which is why it is a prop here rather than a style each caller re-derives.
   *
   * Omitted, the slot keeps growing exactly as before: this is a capability a
   * caller opts into, never a default that starts truncating existing rows.
   */
  titleNumberOfLines?: number;
  subtitleNumberOfLines?: number;
  detailNumberOfLines?: number;
  /**
   * `middle` keeps the title on one line and gives up its middle, never its end: a path keeps its file
   * name, a name keeps its disambiguating suffix. Omitted, the title wraps or ends in a tail ellipsis.
   */
  titleEllipsizeMode?: 'middle';
  /** Decorative leading content; the row's label remains its text. */
  icon?: ReactNode;
  /** Trailing content such as the shared item overflow adapter. */
  accessory?: ReactNode;
  /**
   * Let the accessory take its own line rather than starve the row's text.
   *
   * The default row keeps every part on one line: the label column shrinks to
   * nothing so the accessory always fits. That is right for a small trailing
   * affordance and wrong for a row whose accessory is a set of real controls —
   * at a narrow width, the reader's largest type size, or a long localization,
   * the controls keep their intrinsic width and the title is squeezed out.
   *
   * With this on, the row wraps and the text column keeps at least half of it.
   * Neither number nor breakpoint decides that: an accessory that does not fit
   * beside a text column with an equal claim on the row moves below it, and the
   * text column then takes the whole width. The platform mirrors the physical
   * placement under RTL and never touches render, focus or announcement order.
   */
  accessoryWraps?: boolean;
  /** The accessory always takes its own line under the row's content: a card's action beneath its body. */
  accessoryBelow?: boolean;
  /** A page select may keep its content width beside the label in a narrow desktop column. Phones stack it. */
  fieldAccessory?: boolean;
  /** With `fieldAccessory`: width of sibling controls sharing the accessory slot (a glyph and its gap), kept out of the field's room. */
  fieldAccessorySiblingPx?: number;
  /** Keep an interactive accessory outside the row's primary Pressable. */
  accessoryOutsidePressable?: boolean;
  /**
   * The row's content carries its own controls (a port chip with its menu) in the middle of the row, where
   * `accessory` cannot reach. The press target then fills the row beneath its content instead of wrapping it, so
   * no control nests inside it: presses on the content fall through to the row (the content passes pointer
   * events through), and the parts that are controls opt back in with {@link HAPPIER_ROW_CONTROL_POINTER_EVENTS}.
   * The row keeps its one name, focus ring, hover, selection and keyboard behaviour; each control is its own
   * press and focus target after it.
   */
  contentBesidePressable?: boolean;
  /** @internal The accessory's menu is open: hover-revealed row actions stay shown while it is. */
  accessoryHeld?: boolean;
  /** @internal The accessory is only the row's actions trigger (no other control beside it). */
  overflow?: ReactNode;
  tone?: HappierTone;
  /**
   * Colour for the trailing detail when it is the row's one loud fact (an
   * attention reason, a presence problem). Omitted, the detail stays quiet.
   */
  detailTone?: HappierTone;
  /**
   * The caller owns the action; this component owns only its press presentation.
   * The activation event travels with it so a collection owner can read the
   * modifier keys one press was made with.
   */
  onPress?: (event?: HappierGestureResponderEvent) => unknown;
  /** @internal Composite-owner secondary action request. */
  onContextMenu?: (event: unknown) => void;
  disabled?: boolean;
  busy?: boolean;
  selected?: boolean;
  accessibilityRole?: 'radio' | 'option' | 'button';
  accessibilityExpanded?: boolean;
  accessibilityPositionInSet?: number;
  accessibilitySetSize?: number;
  /** Injected by an app adapter when no PluginUiProvider theme is in scope. */
  theme?: HappierUiTheme;
  /** Core's in-app multiplier; absent, the mounted environment retains text-scale ownership. */
  textScale?: number;
  /** Resolved by the shared page-row metrics owner from the adapter's density and pointer facts. */
  pageRowMetrics?: HappierPageRowMetrics;
  /**
   * The host's row height in place of the density's (a declarative mount's row floor; `0` lets content size
   * the row). A row is its own hit area: neither this nor a finger ever grows the row past its design.
   */
  minimumTouchTarget?: number;
  density?: HappierItemDensity;
  showDivider?: boolean;
  /** Lets the shared behavior disable secondary actions with the row. */
  hasSecondaryActions?: boolean;
  /** Overrides the row's accessible name without adding a second visible label. */
  accessibilityLabel?: string;
  /**
   * Describes what the row does or is, beside — never instead of — its name.
   *
   * Reached through the same accessibility identity the shared pressable owner
   * already holds, so a described row keeps one accessible name and one
   * description rather than folding the description into the name.
   *
   * React Native carries this as `accessibilityHint`. React Native Web has no
   * mapping for that prop, so the web row additionally renders the description
   * as a referenced-only node and points `aria-describedby` at it.
   */
  accessibilityHint?: string;
  testID?: string;
  style?: HappierStyleProp;
  /** @internal Assigned by HappierItemGroup's radio projection. */
  itemGroupRadioIndex?: number;
  /** @internal Supplied by a virtualized collection owner that sees unmounted rows. */
  rovingCollectionItem?: HappierRovingCollectionItem;
  /** @internal The virtualized listbox/grid projection owns the row role. */
  suppressListItemRole?: boolean;
  /** @internal One-based grid row position, projected from the collection traversal. */
  accessibilityRowIndex?: number;
  /** @internal Grid's total row count, projected from the same traversal. */
  accessibilityRowCount?: number;
}>;

const NAVIGATION_ROW_FOCUS_RING_WIDTH = 1;
/**
 * A plain list row's transparent focus-ring band. Its text stands this far plus `spacing.medium` in from the list's
 * edge, which is the edge a plain List's header, bands and end content share (`resolveHappierPlainListTextInset`).
 */
const PLAIN_ROW_FOCUS_BAND_PX = 1;

/** Where a plain list row's text starts, from the list's edge: the one inset its header, bands and footer stand on. */
export function resolveHappierPlainListTextInset(spacingMedium: number): number {
  return PLAIN_ROW_FOCUS_BAND_PX + spacingMedium;
}
/** The least air above and below a navigation row's text when it wraps past the row's height. */
const NAVIGATION_ROW_TEXT_FLOOR_PX = 4;

// The trailing meta column (`HAPPIER_META_COLUMN_STYLE`); its tabular figures come through `tabularNumbers`.
const DETAIL_TEXT_STYLE: HappierPortableStyle = {
  textAlign: HAPPIER_META_COLUMN_STYLE.textAlign,
  minWidth: HAPPIER_META_COLUMN_STYLE.minWidth,
  flexShrink: 1,
  maxWidth: '40%',
};

const listStyle: ViewStyle = {
  width: '100%',
  minWidth: 0,
};

const sectionStyle: ViewStyle = {
  width: '100%',
  minWidth: 0,
};

const sectionHeadingStyle: ViewStyle = { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 };
// The band's name and count keep their width; what the rows share is what gives way on a narrow band.
const sectionHeadingTitleStyle: HappierPortableStyle = { flexShrink: 0 };
// Beside an action the title gives way (ending in an ellipsis) so the action stays on its line.
const sectionHeadingTitleBesideActionStyle: HappierPortableStyle = { flexShrink: 1 };
// What the group's rows share follows its count (lab `rp` L: "Left behind 3 · their sessions ended…"); its one action ends the band.
const sectionHeadingDescriptionStyle: HappierPortableStyle = { flexShrink: 1 };
const sectionHeadingActionStyle: HappierPortableStyle = { marginLeft: 'auto' };
const sectionHeadingStackStyle: ViewStyle = { minWidth: 0 };
// A stacked band's action follows what its rows share on line 2, not at the far end.
const sectionHeadingStackedActionStyle: ViewStyle = { flexShrink: 0 };
// The page section description's step below its title (PageSection's default text).
const sectionDescriptionBelowStyle: HappierPortableStyle = { marginTop: 2 };

const itemStyle: ViewStyle = {
  width: '100%',
  minWidth: 0,
};

function textStyle(
  theme: HappierUiTheme,
  typography: HappierUiTypography | null,
  role: HappierTypeRole,
  color: string,
): HappierPortableStyle {
  return { ...resolveHappierTypeRoleStyle(role, theme, typography), color };
}

/** A real React Native/RNW list container, never a custom marker host. */
export function HappierList({
  children,
  accessibilityLabel,
  testID,
  style,
}: HappierListProps) {
  return (
    <View
      accessibilityRole="list"
      role="list"
      aria-label={accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      style={[listStyle, style]}
    >
      <HappierListItemMembershipContext.Provider value={false}>{children}</HappierListItemMembershipContext.Provider>
    </View>
  );
}

/** A catalog row beside a detail: its fill inset from the list's edges, at the catalog row radius (lab m:mcp). */
const CATALOG_INSET_FILL_STYLE: ViewStyle = {
  // The row gives up its full-bleed width so both ends sit rowInset in.
  width: 'auto',
  alignSelf: 'stretch',
  marginHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset,
  borderRadius: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.radius,
};

function collectionPalette(theme: HappierUiTheme, palette: ReturnType<typeof useOptionalHappierUiPalette>) {
  return palette ?? resolveHappierUiPalette(theme);
}

/** A labelled subset within a {@link HappierList}. */
export function HappierListSection({
  children,
  title,
  titleContent,
  count,
  description,
  descriptionTone,
  titleRole = 'label',
  titleEllipsizeMode,
  stacked,
  action: actionProp,
  columnCaption,
  virtualizedCollectionRole,
  accessibilityRowIndex,
  accessibilityRowCount,
  testID,
  style,
}: HappierListSectionProps) {
  const theme = useOptionalHappierUiTheme();
  const hostTypography = useOptionalHappierUiTypography();
  const titleStyle = theme
    ? titleRole === 'micro'
      // A dense collection's group band: the shared group-label step (lab `.grp`), one step under the rows.
      ? { ...resolveHappierTextStepStyle(HAPPIER_COLLECTION_LIST_TEXT.groupTitle, hostTypography), color: theme.colors.secondaryText }
      : titleRole === 'group'
        // A resting list's group heading on the page canvas (lab phone `.grp`): the group heading step, in text.
        ? { ...resolveHappierTextStepStyle(HAPPIER_COLLECTION_LIST_TEXT.groupHeading, hostTypography), color: theme.colors.text }
        : titleRole === 'section'
          ? { ...resolveHappierPageTextStyle('sectionTitle', hostTypography), color: theme.colors.text }
          : textStyle(theme, hostTypography, 'label', theme.colors.text)
    : undefined;
  const quietStyle = theme
    ? titleRole === 'section'
      ? { ...resolveHappierPageTextStyle('sectionTitle', hostTypography), fontWeight: '400' as const, color: theme.colors.mutedText }
      : titleRole === 'micro' || titleRole === 'group'
        ? { ...resolveHappierTextStepStyle(HAPPIER_COLLECTION_LIST_TEXT.groupCount, hostTypography), color: theme.colors.mutedText }
        : textStyle(theme, hostTypography, titleRole, theme.colors.mutedText)
    : undefined;
  // The visible heading: the title, its count and what its rows share. Only the title is the group's name.
  const hasActionProp = actionProp !== undefined && actionProp !== null && actionProp !== false;
  const hasCaption = !hasActionProp && columnCaption !== undefined && columnCaption !== null && columnCaption !== false;
  // A column caption stands where an action would, but stays on the name's line when the band stacks.
  const action = hasActionProp ? actionProp : hasCaption ? columnCaption : undefined;
  const hasAction = hasActionProp || hasCaption;
  // What a group's rows share follows its count ("Needs you 2 · You act next"); only its action stands at the band's
  // end (owner 2026-12-01, lab polish-1130 D12).
  // A page section's description is its own line under the title, as every page section's is (PageSection).
  const descriptionBelow = titleRole === 'section' && description !== undefined;
  const pageDescriptionStyle = theme && descriptionBelow
    ? [resolveHappierPageTextStyle('sectionDescription', hostTypography), sectionDescriptionBelowStyle, { color: theme.colors.secondaryText }]
    : undefined;
  // A middle ellipsis on the web is two runs (the web draws only a tail one); native uses the platform's mode.
  const titleMiddleRequested = titleEllipsizeMode === 'middle' && titleContent === undefined;
  const titleMiddle = titleMiddleRequested && Platform.OS === 'web' ? splitForWebMiddleEllipsis(title) : null;
  const headingTitle = (
    <HappierText accessible={false} numberOfLines={titleMiddle === null ? 1 : undefined}
      {...(titleMiddleRequested && titleMiddle === null ? { ellipsizeMode: 'middle' as const } : {})}
      {...(titleMiddle === null ? {} : { baseStyle: HAPPIER_MIDDLE_ELLIPSIS_STYLE.row })}
      style={[titleStyle, hasAction || titleMiddle !== null ? sectionHeadingTitleBesideActionStyle : sectionHeadingTitleStyle]}>
      {titleMiddle === null ? titleContent ?? title : (
        <>
          <HappierText style={titleMiddle.headStyle} numberOfLines={1}>{titleMiddle.head}</HappierText>
          <HappierText style={titleMiddle.tailStyle} numberOfLines={1}>{titleMiddle.tail}</HappierText>
        </>
      )}
    </HappierText>
  );
  const headingCount = count === undefined ? null : (
    <HappierText accessible={false} tabularNumbers style={quietStyle}>{String(count)}</HappierText>
  );
  const descriptionInk = theme && descriptionTone === 'danger' ? { color: theme.colors.danger } : null;
  const stackedLine = stacked === true && !descriptionBelow && (description !== undefined || hasActionProp);
  const heading = stackedLine ? (
    <View style={sectionHeadingStackStyle}>
      <View style={sectionHeadingStyle}>
        {headingTitle}
        {headingCount}
        {hasCaption ? <View style={sectionHeadingActionStyle}>{columnCaption}</View> : null}
      </View>
      <View style={sectionHeadingStyle}>
        {description === undefined ? null : (
          <HappierText accessible={false} numberOfLines={1} style={[quietStyle, descriptionInk, sectionHeadingDescriptionStyle]}>{description}</HappierText>
        )}
        {hasActionProp ? <View style={sectionHeadingStackedActionStyle}>{actionProp}</View> : null}
      </View>
    </View>
  ) : descriptionBelow ? (
    <View style={sectionHeadingStackStyle}>
      <View style={sectionHeadingStyle}>
        {headingTitle}
        {headingCount}
        {hasAction ? <View style={sectionHeadingActionStyle}>{action}</View> : null}
      </View>
      <HappierText accessible={false} style={[pageDescriptionStyle, descriptionInk]}>{description}</HappierText>
    </View>
  ) : count === undefined && description === undefined && !hasAction && titleEllipsizeMode === undefined
    ? <HappierText accessible={false} style={titleStyle}>{titleContent ?? title}</HappierText>
    : (
      <View style={sectionHeadingStyle}>
        {headingTitle}
        {headingCount}
        {description === undefined ? null : (
          <HappierText accessible={false} numberOfLines={1} style={[quietStyle, descriptionInk, sectionHeadingDescriptionStyle]}>
            {count === undefined ? description : `· ${description}`}
          </HappierText>
        )}
        {hasAction ? <View style={sectionHeadingActionStyle}>{action}</View> : null}
      </View>
    );
  if (virtualizedCollectionRole !== undefined) {
    // `role` is the web projection and wins over `accessibilityRole` in React
    // Native Web, so native assistive technology still hears a section header.
    if (virtualizedCollectionRole === 'grid' || virtualizedCollectionRole === 'treegrid') {
      return (
        <>
          <View
            role="row"
            aria-label={title}
            aria-rowindex={accessibilityRowIndex}
            // @ts-expect-error React Native's published types omit collection-item facts.
            accessibilityCollectionItem={accessibilityRowIndex === undefined || accessibilityRowCount === undefined
              ? undefined
              : nativeCollectionItem(accessibilityRowIndex - 1, true)}
            accessibilityRole="header"
            accessibilityLabel={title}
            testID={testID}
            style={[sectionStyle, style]}
          >
            <View role="columnheader">
              {/** The permitted grid cell owns the visible heading. */}
              {heading}
            </View>
          </View>
          {children}
        </>
      );
    }
    return (
      <View
        role={virtualizedCollectionRole === 'list' ? 'listitem' : 'group'}
        aria-label={title}
        accessibilityRole="header"
        accessibilityLabel={title}
        testID={testID}
        style={[sectionStyle, style]}
      >
        {/** The permitted child owns the accessible name; its visible heading stays out of that name. */}
        {heading}
        {children}
      </View>
    );
  }
  return (
    <View
      role="group"
      aria-label={title}
      accessibilityLabel={title}
      testID={testID}
      style={[sectionStyle, style]}
    >
      {heading}
      {children}
    </View>
  );
}

/**
 * A field in a narrow pane column takes the space its row leaves beside the label; it stacks beneath
 * only when that space is below the field's narrowest trigger. On a phone it always stacks: DESIGN's
 * phone rule lets only a switch, a short value or a chevron sit beside a label, and a select field is
 * wider (the window is read here, once per row measure, so no row subscribes to it). The label keeps the
 * smaller of the shared column and what it really needs: the measured natural width of a short name,
 * plus its title accessory (a marker) and that accessory's gap. A short-named row is not held to 200px,
 * unless a description sits under the name: the description shares the label's column, so the shared
 * column holds and the field moves beneath before it would squeeze the description.
 *
 * Every row adapter (core `Item`, the public plugin `Item`) supplies the same measured facts; the label
 * column is decided only here.
 */
export function resolveHappierPageRowFieldMaxWidth(input: Readonly<{
  rowWidthPx: number | null;
  rowInsetPx?: number;
  /** The name's measured natural width; null while unmeasured or when the title is not plain text. */
  titleNaturalWidthPx?: number | null;
  /** A description sits under the name, in the label's column. */
  described?: boolean;
  /** A title accessory beside the name: its measured width, null while unmeasured. Omit when there is none. */
  titleAccessoryWidthPx?: number | null;
  /** The gap between the name and its title accessory. */
  titleAccessoryGapPx?: number;
  /** Width of sibling controls sharing the accessory slot with the field (a role's runs-as glyph and its gap). */
  siblingPx?: number;
  /**
   * The widest room beside the label in which the field's value filled its box (it was being cut).
   * Room that is no wider moves the field beneath its label, where the value reads in full.
   */
  fieldSaturatedAtPx?: number | null;
}>): number | null {
  const width = input.rowWidthPx;
  if (!isHappierPageRowNarrow(width) || width === null) return null;
  const window = Dimensions?.get?.('window');
  if (window && resolveHappierViewportClass(window) === 'compact') return null;
  const naturalLabelPx = input.titleNaturalWidthPx == null || input.titleAccessoryWidthPx === null
    ? null
    : input.titleNaturalWidthPx + (input.titleAccessoryWidthPx === undefined
      ? 0
      : (input.titleAccessoryGapPx ?? 0) + input.titleAccessoryWidthPx);
  const labelColumnPx = naturalLabelPx === null || input.described === true
    ? HAPPIER_PAGE_METRICS.sectionTextMinWidthPx
    : Math.min(HAPPIER_PAGE_METRICS.sectionTextMinWidthPx, naturalLabelPx);
  const available = width - 2 * (input.rowInsetPx ?? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx)
    - HAPPIER_PAGE_METRICS.rowLeadingGapPx - labelColumnPx - (input.siblingPx ?? 0);
  if (available < HAPPIER_FIELD_BOX_METRICS.triggerMinWidthPx) return null;
  if (input.fieldSaturatedAtPx != null && available <= input.fieldSaturatedAtPx + 0.5) return null;
  return available;
}

/**
 * A semantic list row shared by executable Plugin UI and declarative adapters.
 * Custom children retain the structural list-item contract; title/subtitle rows
 * acquire the one shared press/pending and accessibility mechanism instead of
 * reimplementing it in each consumer. A row given both renders both: the
 * semantic label first, then the children as its body.
 */
export function HappierListItem({
  rowRole,
  children,
  title,
  subtitle,
  detail,
  titleContent,
  subtitleContent,
  subtitleQualifiesTitle,
  detailContent,
  titleNumberOfLines,
  subtitleNumberOfLines,
  detailNumberOfLines,
  titleEllipsizeMode,
  icon,
  accessory: authoredAccessory,
  accessoryWraps,
  accessoryBelow,
  fieldAccessory,
  fieldAccessorySiblingPx,
  accessoryOutsidePressable,
  contentBesidePressable,
  accessoryHeld,
  overflow,
  tone = 'neutral',
  detailTone,
  onPress,
  onContextMenu,
  disabled,
  busy,
  selected,
  accessibilityRole,
  accessibilityExpanded,
  accessibilityPositionInSet,
  accessibilitySetSize,
  theme,
  textScale,
  pageRowMetrics,
  minimumTouchTarget,
  density,
  showDivider,
  hasSecondaryActions,
  accessibilityLabel,
  accessibilityHint,
  testID,
  style,
  itemGroupRadioIndex,
  rovingCollectionItem,
  suppressListItemRole,
  accessibilityRowIndex,
  accessibilityRowCount,
}: HappierListItemProps) {
  const parentOwnsMembership = useContext(HappierListItemMembershipContext);
  const focusDelegated = useContext(HappierListRowFocusDelegatedContext);
  // A middle ellipsis on the web is two runs (the web draws only a tail one); native uses the platform's mode.
  const titleMiddleRequested = titleEllipsizeMode === 'middle' && typeof title === 'string' && titleContent === undefined;
  const titleMiddle = titleMiddleRequested && Platform.OS === 'web' ? splitForWebMiddleEllipsis(title) : null;
  const titleMiddleNative = titleMiddleRequested && titleMiddle === null;
  const paintColor = useHappierMaterialColorResolver();
  const environmentTheme = useOptionalHappierUiTheme();
  const hostTypography = useOptionalHappierUiTypography();
  // React Native Web 0.21 drops `accessibilityHint` entirely and emits a
  // description only from `aria-describedby`, so a web row needs a referenced
  // node of its own. Native keeps the hint prop and needs no extra node.
  const generatedRowDescriptionId = useId().replace(/[^a-zA-Z0-9_-]/gu, '');
  const rowDescriptionId = accessibilityHint && Platform.OS === 'web'
    ? `happier-list-item-description-${generatedRowDescriptionId}`
    : undefined;
  const resolvedTheme = theme ?? environmentTheme;
  // Inside a page section's sheet a row takes the page row anatomy: the page
  // row insets and height, the page title/description steps, and a full-width
  // hairline to the next row.
  const pageSectionContext = useHappierPageSection();
  const catalogRow = rowRole === 'catalogRow';
  const pageSection = catalogRow || rowRole === 'menu' ? null : pageSectionContext;
  // Inside a navigation column (a `HappierCollectionList`) a row takes the navigation anatomy: flat
  // on the plane, inset by the shared gutter, the plane's selected chip and a heavier open title.
  const navigationRow = useHappierCollectionListRow() && pageSection === null;
  // A catalog row keeps the catalog geometry (mark box, floor, air) on a page; in a column it is a described
  // navigation row on the column's glyph column, so the column's marks share one axis and its titles one edge.
  const pageCatalogRow = catalogRow && !navigationRow;
  // Inside a Collection's table or list a row takes the dense collection anatomy (full bleed, hairline,
  // whole-row hover and open fills, the open row's leading edge); see `HappierCollectionTableRowContext`.
  const collectionItem = useHappierCollectionTableRow();
  // Standing in a page section, a catalog row takes the section's own edges as its page rows do: its mark starts and
  // its control ends on the heading's edges, or on the inset of a drawn sheet. A Collection places its rows itself.
  const catalogSection = pageCatalogRow && collectionItem === null ? pageSectionContext : null;
  const catalogInsetPx = catalogSection?.rowInsetPx ?? resolveHappierCollectionListRowPadding(0).paddingLeft;
  // A list row in a widget body stands on the body's edge: the frame's inset is the only one, so its glyph sits
  // under the frame's mark (the host's `Item` follows the same context).
  const bodyEdgeRow = useContext(HappierBodyEdgeContext) && rowRole !== 'menu';
  const navigationPalette = useOptionalHappierUiPalette(theme ?? environmentTheme);
  // The Collection shows its rows' actions at rest: they stay in the row's own cell, drawn, on every pointer.
  const actionsAtRest = useContext(HappierCollectionRowActionsAtRestContext);
  const rowActionsAtRest = actionsAtRest && collectionItem !== null;
  const treeRow = useContext(HappierCollectionTreeRowContext);
  const collectionRow = collectionItem !== null && pageSection === null && !navigationRow;
  const precisePointer = useHappierPrecisePointer();
  const trailingValueStays = collectionItem?.trailingValueStays === true;
  const replaceTrailingValue = collectionItem !== null && !trailingValueStays && !navigationRow && precisePointer && !rowActionsAtRest && overflow != null;
  const overlayTouchActions = !rowActionsAtRest && collectionRow && overflow != null && authoredAccessory == null
    && !trailingValueStays && !precisePointer;
  // A busy row's ⋯ is disabled, so where it stands at rest the spinner takes its place and no cell moves.
  const busyInOverflow = rowActionsAtRest && overflow != null;
  const inFlowOverflow = !busyInOverflow ? overflow : (
    <View>
      <View style={busy === true ? { opacity: 0 } : null}>{overflow}</View>
      {busy === true ? (
        <View pointerEvents="none" style={{ position: 'absolute', start: 0, end: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
          <HappierSpinner
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            size="small"
            color={resolvedTheme?.colors.secondaryText}
          />
        </View>
      ) : null}
    </View>
  );
  const endCellContent = replaceTrailingValue || overlayTouchActions || overflow == null ? authoredAccessory
    : authoredAccessory == null ? inFlowOverflow
      : <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{authoredAccessory}{inFlowOverflow}</View>;
  // A table row's ⋯ at rest stands in the row's flow, so its cells end before the header's: the cell reports its width
  // and holds the table's widest, and the Collection keeps that slot after its last title (Settings › Storage, cut 92).
  // Every row of that table ends in this one cell, whatever it holds: its control, the ⋯ when its menu has anything (its
  // own actions, or only the selection's Select), or nothing. Only this row knows what its menu holds, so the cell is
  // decided here; a row's own guess put an empty slot before a Select-only ⋯ and stood its figures 36 px left (P2-5).
  const restingEndCell = collectionItem?.restingEndCell;
  const holdsEndCell = restingEndCell !== undefined && (endCellContent != null || restingEndCell.slotPx > 0);
  const accessory = restingEndCell === undefined || !holdsEndCell ? endCellContent : (
    <View style={{ minWidth: restingEndCell.slotPx, alignItems: 'flex-end' }}
      onLayout={(event) => { restingEndCell.report(event.nativeEvent.layout.width); }}>
      {endCellContent}
    </View>
  );
  // The open row (its detail is showing) carries the edge; a row in the bulk set is filled without one.
  const openRow = useContext(HappierListRowOpenContext);
  const precedesSelected = useContext(HappierListRowPrecedesSelectedContext);
  const cardRing = useContext(HappierCardSelectionRingContext);
  const cardFillsCell = useContext(HappierCardFillsCellContext);
  const cardCorner = useContext(HappierCardActionsCornerContext);
  const [actionsFocused, setActionsFocused] = useState(false);
  // Page and Collection rows with wrapping controls share the existing narrow
  // row measurement: controls move below rather than squeezing the label.
  const measuresPageRow = (pageSection !== null || collectionItem !== null) && accessoryWraps === true
    && accessory !== undefined && accessory !== null;
  const [pageRowWidthPx, setPageRowWidthPx] = useState<number | null>(null);
  const pageRowInsetPx = pageSection?.rowInsetPx;
  const [detailWidthPx, setDetailWidthPx] = useState<number | null>(null);
  const [titleNaturalWidthPx, setTitleNaturalWidthPx] = useState<number | null>(null);
  const [leadingWidthPx, setLeadingWidthPx] = useState<number | null>(null);
  // The icon beside the title grows with the title's text, and its column with it; a catalog page's mark keeps its box.
  const rowTextGrowth = useHappierRowTextGrowth(textScale);
  const iconGrowth = pageCatalogRow ? 1 : rowTextGrowth;
  const pageLeadingWidth = icon ? leadingWidthPx ?? resolveHappierIconBesideLabelPx(HAPPIER_PAGE_METRICS.rowLeadingColumnPx, iconGrowth) : 0;
  const pageTextInset = icon ? pageLeadingWidth + HAPPIER_PAGE_METRICS.rowLeadingGapPx : 0;
  // The hairline under a page row starts at its text: past the measured leading glyph column and its gap.
  const pageRowDividerInset = pageSection === null ? null : happierPageRowDividerInset({
    rowInsetPx: pageSection.rowInsetPx,
    leadingPx: pageTextInset,
    framed: pageSection.framed,
  });
  const measuresDetail = pageSection !== null && Boolean(detail) && isHappierPageRowNarrow(pageRowWidthPx);
  // A field beside a short name needs only that name's room (see `resolveHappierPageRowFieldMaxWidth`).
  const measuresFieldLabel = pageSection !== null && fieldAccessory === true && isHappierPageRowNarrow(pageRowWidthPx);
  const measuresTitle = (measuresDetail || measuresFieldLabel) && Boolean(title);
  // The room at which the field's value last filled its box (see `resolveHappierPageRowFieldMaxWidth`).
  const [fieldSaturatedAtPx, setFieldSaturatedAtPx] = useState<number | null>(null);
  const handleFieldSaturated = useCallback((maxWidthPx: number) => {
    setFieldSaturatedAtPx((current) => (current !== null && current >= maxWidthPx ? current : maxWidthPx));
  }, []);
  // A description under the name shares the label's column (see `resolveHappierPageRowFieldMaxWidth`).
  const described = Boolean(subtitle) || subtitleContent != null;
  const fieldMaxWidthPx = useMemo(() => (pageRowInsetPx !== undefined && fieldAccessory === true
    ? resolveHappierPageRowFieldMaxWidth({
      rowWidthPx: pageRowWidthPx,
      rowInsetPx: pageRowInsetPx,
      titleNaturalWidthPx: measuresFieldLabel ? titleNaturalWidthPx : null,
      described,
      ...(fieldAccessorySiblingPx === undefined ? {} : { siblingPx: fieldAccessorySiblingPx }),
      fieldSaturatedAtPx,
    })
    : null), [fieldAccessory, fieldAccessorySiblingPx, fieldSaturatedAtPx, measuresFieldLabel, pageRowInsetPx, pageRowWidthPx, described, titleNaturalWidthPx]);
  // A page row's trailing value summary reads at the row title's size in the regular face, as core page rows draw it.
  const pageDetailTextStyle = { ...resolveHappierTextStepStyle({ ...HAPPIER_PAGE_TEXT.rowTitle, weight: 'regular' }, hostTypography), ...pageRowMetrics?.title };
  const handleDetailLayout = useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
    const width = event.nativeEvent.layout.width;
    if (Number.isFinite(width) && width > 0) setDetailWidthPx(current => current === width ? current : width);
  }, []);
  const handleTitleLayout = useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
    const width = event.nativeEvent.layout.width;
    if (Number.isFinite(width) && width > 0) setTitleNaturalWidthPx(current => current === width ? current : width);
  }, []);
  const handleLeadingLayout = useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
    const width = event.nativeEvent.layout.width;
    if (Number.isFinite(width) && width > 0) setLeadingWidthPx(current => current === width ? current : width);
  }, []);
  const handlePageRowLayout = useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
    const next = event.nativeEvent.layout.width;
    if (!Number.isFinite(next) || next <= 0) return;
    setPageRowWidthPx((current) => (current === next ? current : next));
  }, []);
  // A page row's control follows the one row-accessory rule core's `Item` uses: a wrapping control is
  // adaptive, any other control is an operation that stays beside its label while the label keeps its column.
  const [pageAccessoryWidthPx, setPageAccessoryWidthPx] = useState<number | null>(null);
  const handlePageAccessoryLayout = useCallback((event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => {
    const next = event.nativeEvent.layout.width;
    if (!Number.isFinite(next) || next <= 0) return;
    setPageAccessoryWidthPx((current) => (current === next ? current : next));
  }, []);
  const hasAccessory = accessory !== undefined && accessory !== null;
  const { beneath: detailBeneath, inlineMaxWidthPx: detailInlineMaxWidthPx } = resolveHappierPageRowDetailLayout({
    rowWidthPx: measuresDetail ? pageRowWidthPx : null,
    detailWidthPx,
    titleNaturalWidthPx,
    rowInsetPx: pageRowInsetPx ?? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
    leadingColumnWidthPx: pageLeadingWidth,
    trailingWidthPx: resolvedTheme ? resolvedTheme.spacing.small + (hasAccessory ? pageAccessoryWidthPx ?? 0 : 0) : 0,
    detailGapPx: resolvedTheme?.spacing.small ?? 0,
    described,
  });
  const stackPageAccessory = (accessoryBelow === true && hasAccessory)
    || (pageSection !== null && hasAccessory && fieldMaxWidthPx === null && isHappierPageRowAccessoryStacked({
      kind: accessoryWraps === true ? 'adaptive' : 'operation',
      rowWidthPx: pageRowWidthPx,
      accessoryWidthPx: pageAccessoryWidthPx,
      body: children != null && children !== false && (Boolean(title) || Boolean(subtitle)),
      chromePx: 2 * pageSection.rowInsetPx + pageTextInset,
    }))
    || (pageSection === null && measuresPageRow && fieldMaxWidthPx === null && isHappierPageRowNarrow(pageRowWidthPx));
  // Only the inline position reports the control's natural width; a stacked control spans the row.
  const onPageAccessoryLayout = pageSection !== null && !stackPageAccessory ? handlePageAccessoryLayout : undefined;
  // Outside the pressable the control's own container carries the row's trailing inset.
  const onOutsidePageAccessoryLayout = onPageAccessoryLayout && pageSection !== null
    ? (event: Readonly<{ nativeEvent: Readonly<{ layout: Readonly<{ width: number }> }> }>) => onPageAccessoryLayout({
      nativeEvent: { layout: { width: event.nativeEvent.layout.width - pageSection.rowInsetPx } },
    })
    : undefined;
  const fieldLayout = useMemo(() => ({
    maxWidthPx: fieldMaxWidthPx,
    stacked: stackPageAccessory,
    onFieldSaturated: handleFieldSaturated,
  }), [fieldMaxWidthPx, handleFieldSaturated, stackPageAccessory]);
  // An operation (a button) moved beneath its label or body keeps its own width on the text edge, a plain one with
  // its label on that edge as the back control does; a wrapping control or content placed beneath by design spans.
  const stackedOperation = stackPageAccessory && accessoryWraps !== true && accessoryBelow !== true;
  const pageAccessory = pageSection !== null
    ? <HappierPageRowFieldLayoutContext.Provider value={fieldLayout}>{stackedOperation
      ? <HappierTextActionEdgeContext.Provider value="start">{accessory}</HappierTextActionEdgeContext.Provider>
      : accessory}</HappierPageRowFieldLayoutContext.Provider>
    : hasAccessory && title !== undefined && accessoryBelow !== true
      ? <HappierPageRowFieldLayoutContext.Provider value={HAPPIER_NAMED_ROW_FIELD_LAYOUT}>{accessory}</HappierPageRowFieldLayoutContext.Provider>
      : accessory;
  const hasSemanticContent = title !== undefined
    || subtitle !== undefined
    || detail !== undefined
    || icon !== undefined;

  if (hasSemanticContent && !resolvedTheme) {
    throw new Error(
      'HappierListItem semantic rows require a PluginUiProvider theme or an explicit theme from the host adapter.',
    );
  }

  // React Native permits text only beneath a Text host. Plugin authoring needs
  // to keep the ergonomic `renderItem={(item) => item.label}` form, so this
  // boundary turns only primitive text into the canonical text owner. Elements
  // remain untouched: their own semantic component owns their text treatment.
  const customContent = typeof children === 'string' || typeof children === 'number'
    ? <HappierText>{children}</HappierText>
    : children;
  const groupItem = useHappierItemGroupItemBehavior({
    role: accessibilityRole,
    itemGroupRadioIndex,
    disabled,
    busy,
  });
  // One row-side roving consumer. A virtualized collection owner wins because
  // it is the only participant that can see the rows the virtualizer has not
  // mounted; an ItemGroup radio projection serves the static case.
  const roving: HappierRovingCollectionItem | null = rovingCollectionItem
    ?? (groupItem.grouped
      ? {
          isTabStop: groupItem.tabStopIndex === itemGroupRadioIndex,
          onKeyDown: groupItem.onKeyDown,
          register: groupItem.targetRef,
        }
      : null);
  const behavior = resolveHappierItemBehavior({
    role: accessibilityRole,
    selected,
    disabled,
    busy,
    expanded: accessibilityExpanded,
    isTabStop: roving?.isTabStop,
    density,
    hasPrimaryAction: onPress !== undefined,
    hasSecondaryActions,
    hasAccessory: accessory !== undefined && accessory !== null,
    // The table's end cell is a cell of its own, beside the press target, even when it holds only the empty slot.
    accessoryOutsidePressable: accessoryOutsidePressable === true || holdsEndCell,
    // A Collection's list row takes its one line from `listRule`, below.
    showDivider: catalogRow || collectionItem?.listRule !== undefined ? false : showDivider,
    // A page section's rows are all ruled; elsewhere a row is ruled only with two or more lines (the one list-row rule).
    multiline: described,
    sectionRow: pageSection !== null,
  });
  const isInteractive = behavior.interactive;
  // A collection's row with no press of its own (it holds sibling controls) is itself the roving stop.
  const rovingStop = useHappierRovingRowStop({
    roving: isInteractive ? undefined : rovingCollectionItem,
    tabIndex: behavior.tabIndex,
    focusRingColor: resolvedTheme?.colors.focus,
  });
  const frameLabel = accessibilityLabel ?? (rovingStop !== null && typeof title === 'string' ? title : undefined);
  const requestedRowHeight = minimumTouchTarget ?? HAPPIER_ITEM_DENSITY_ROW_HEIGHT[behavior.density];
  // A row draws at its design height under every pointer. A full-width row is its own hit area and rows
  // stack flush, so a finger's target never grows the row or reaches into its neighbours (DESIGN.md →
  // touch targets are hit areas, not drawn sizes).
  const rowHeight = pageCatalogRow ? HAPPIER_COLLECTION_LIST_METRICS.catalogRow.minHeight
    : navigationRow ? (catalogRow && described ? HAPPIER_COLLECTION_LIST_METRICS.describedRowMinHeight : HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight)
    : pageSection && pageRowMetrics ? pageRowMetrics.minHeightPx
    // A Collection plans each row's exact height from the shared row pitches; a density floor would grow it past them.
    : collectionRow ? 0 : requestedRowHeight;

  const layered = contentBesidePressable === true && isInteractive && resolvedTheme !== undefined && resolvedTheme !== null;
  const contentPointerEvents = layered ? HAPPIER_ROW_CONTENT_POINTER_EVENTS : undefined;
  const renderSemanticContent = (isBusy: boolean, includeAccessory: boolean) => {
    if (!resolvedTheme) return customContent;
    const detailBeneathText = detailBeneath && detail ? <HappierText
      textScale={textScale}
      style={{ ...resolveHappierPageTextStyle('rowDescription', hostTypography), ...pageRowMetrics?.subtitle,
        color: detailTone === undefined ? resolvedTheme.colors.secondaryText : resolveHappierToneTextColor(resolvedTheme, detailTone) }}
    >{detailContent ?? detail}</HappierText> : null;
    const busyIndicator = isBusy && !busyInOverflow ? (
      <HappierSpinner
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        size="small"
        color={resolvedTheme.colors.secondaryText}
      />
    ) : null;
    if (!hasSemanticContent) return (
      <View pointerEvents={contentPointerEvents} style={[{ flexDirection: 'row', alignItems: 'center', minWidth: 0 }, fillCell ? CELL_FILL_STYLE : null]}>
        {/* This slot stays mounted when pending changes; custom row state belongs to its author. */}
        <View pointerEvents={contentPointerEvents} style={[{ flex: 1, minWidth: 0 }, fillCell ? CELL_FILL_CROSS_STYLE : null]}>{customContent}</View>
        {busyIndicator}
      </View>
    );

    const titleColor = resolveHappierToneTextColor(resolvedTheme, tone);
    // At larger text a navigation row's quiet fact gives way before its name is cut: it leaves the one title line whole.
    const detailYieldsAtPx = navigationRow && rowTextGrowth > 1 && titleNumberOfLines === 1 && Boolean(detail) && !subtitle
      ? Math.ceil(HAPPIER_COLLECTION_LIST_TEXT.rowTitle.lineHeight * rowTextGrowth) : undefined;
    const pageCompact = behavior.density === 'compact' || behavior.density === 'tight';
    return (
      <View
        style={navigationRow || catalogRow ? {
          flexDirection: 'row',
          alignItems: 'center',
          columnGap: pageCatalogRow ? HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markGap : HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
          // The row's design height; a wrapped title grows it, never the glyph.
          minHeight: rowHeight - 2 * NAVIGATION_ROW_FOCUS_RING_WIDTH,
          // Only a pressable row draws the focus band around its content.
          paddingLeft: catalogInsetPx - (catalogSection !== null && !isInteractive ? 0 : NAVIGATION_ROW_FOCUS_RING_WIDTH),
          paddingRight: catalogInsetPx - (catalogSection !== null && !isInteractive ? 0 : NAVIGATION_ROW_FOCUS_RING_WIDTH),
          paddingVertical: pageCatalogRow
            ? HAPPIER_COLLECTION_LIST_METRICS.catalogRow.paddingVertical - NAVIGATION_ROW_FOCUS_RING_WIDTH
            : NAVIGATION_ROW_TEXT_FLOOR_PX,
        } : pageSection ? {
          // A stacked control moves beneath the row's text. With a leading glyph the glyph and the text stay
          // together on the first line and the control wraps to its own, so the glyph is never alone above them.
          flexDirection: stackPageAccessory && includeAccessory && !icon ? 'column' : 'row',
          alignItems: stackPageAccessory && includeAccessory ? (icon ? 'flex-start' : 'stretch') : 'center',
          flexWrap: stackPageAccessory && includeAccessory && icon ? 'wrap' : 'nowrap',
          columnGap: HAPPIER_PAGE_METRICS.rowLeadingGapPx,
          rowGap: 10,
          minHeight: Math.max(
            rowHeight,
            pageRowMetrics?.minHeightPx ?? (pageCompact ? HAPPIER_PAGE_METRICS.compactRowMinHeightPx : HAPPIER_PAGE_METRICS.rowMinHeightPx),
          ),
          paddingHorizontal: pageSection.rowInsetPx,
          paddingVertical: pageRowMetrics?.paddingVerticalPx ?? (pageCompact
            ? HAPPIER_PAGE_METRICS.compactRowPaddingVerticalPx
            : HAPPIER_PAGE_METRICS.rowPaddingVerticalPx),
        } : {
          flexDirection: 'row',
          alignItems: 'center',
          flexWrap: accessoryWraps ? 'wrap' : 'nowrap',
          gap: resolvedTheme.spacing.small,
          minHeight: rowHeight,
          paddingHorizontal: bodyEdgeRow ? 0 : resolvedTheme.spacing.medium,
          paddingVertical: resolvedTheme.spacing.small,
        }}
      >
        {icon ? (
          <View
            onLayout={pageSection !== null && (detail || stackPageAccessory) ? handleLeadingLayout : undefined}
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={navigationRow || catalogRow
              ? pageCatalogRow
                ? { width: HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markBox, alignItems: 'center', justifyContent: 'center' }
                // A column's catalog row fits its mark from the text edge (an avatar widens it); glyphs keep the box.
                : catalogRow ? { minWidth: resolveHappierIconBesideLabelPx(HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox, iconGrowth), alignItems: 'center', justifyContent: 'center' }
                : { width: resolveHappierIconBesideLabelPx(HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox, iconGrowth), alignItems: 'center', justifyContent: 'center' }
              : pageSection
              ? { minWidth: resolveHappierIconBesideLabelPx(HAPPIER_PAGE_METRICS.rowLeadingColumnPx, iconGrowth), alignItems: 'center', justifyContent: 'center' }
              : { alignItems: 'center', justifyContent: 'center' }}
          >
            <HappierIconLabelGrowthContext.Provider value={iconGrowth}>{icon}</HappierIconLabelGrowthContext.Provider>
          </View>
        ) : null}
        <StackedTitleLine wrap={stackedTitleLine} gapPx={resolvedTheme.spacing.small} detailYieldsAtPx={detailYieldsAtPx}>
        <View
          style={pageSection ? {
            // A page row decides placement by measurement, not by wrapping.
            ...(stackPageAccessory && includeAccessory && !icon && !stackedTitleLine ? { flexGrow: 0, flexShrink: 0 } : { flex: 1 }),
            minWidth: 0,
            gap: 0,
          } : detailYieldsAtPx !== undefined ? DETAIL_YIELDING_TITLE_STYLE : {
            flex: 1,
            // Half the row when the accessory may wrap, because that is what
            // makes it wrap at all: a column free to shrink to nothing lets an
            // accessory keep its intrinsic width and take the title's space
            // instead of its own line.
            minWidth: accessoryWraps ? '50%' : 0,
            gap: resolvedTheme.spacing.xsmall,
          }}
        >
          {title ? (
            <HappierText
              numberOfLines={titleMiddle === null ? titleMiddleNative ? 1 : titleNumberOfLines : undefined}
              {...(titleMiddleNative ? { ellipsizeMode: 'middle' as const } : {})}
              textScale={textScale}
              style={navigationRow
                ? {
                    ...resolveHappierTextStepStyle(
                      HAPPIER_COLLECTION_LIST_TEXT[selected === true || openRow ? 'rowTitleSelected' : 'rowTitle'],
                      hostTypography,
                    ),
                    color: titleColor,
                  }
                : pageSection
                ? { ...resolveHappierPageTextStyle('rowTitle', hostTypography), ...pageRowMetrics?.title, color: titleColor }
                : textStyle(resolvedTheme, hostTypography, 'label', titleColor)}
              // The two runs are flex items, which a browser's accessible name joins with a space ("src /a.ts");
              // the whole title names them as one word.
              {...(titleMiddle === null ? {} : { baseStyle: HAPPIER_MIDDLE_ELLIPSIS_STYLE.row, accessibilityLabel: title })}
            >
              {titleMiddle === null ? titleContent ?? title : (
                <>
                  <HappierText style={titleMiddle.headStyle} numberOfLines={1}>{titleMiddle.head}</HappierText>
                  <HappierText style={titleMiddle.tailStyle} numberOfLines={1}>{titleMiddle.tail}</HappierText>
                </>
              )}
            </HappierText>
          ) : null}
          {/* A moved value answers the label: under it, before a description, after what names the label. */}
          {subtitleQualifiesTitle === true ? null : detailBeneathText}
          {subtitle ? (
            <HappierText
              numberOfLines={subtitleNumberOfLines}
              textScale={textScale}
              style={pageSection
                ? { ...resolveHappierPageTextStyle('rowDescription', hostTypography), ...(pageRowMetrics?.subtitle ?? { marginTop: 2 }), color: resolvedTheme.colors.secondaryText }
                : textStyle(resolvedTheme, hostTypography, 'meta', resolvedTheme.colors.secondaryText)}
            >
              {subtitleContent ?? subtitle}
            </HappierText>
          ) : null}
          {subtitleQualifiesTitle === true ? detailBeneathText : null}
          {customContent}
        </View>
        {detail && !detailBeneath ? (
          <HappierText
            numberOfLines={detailNumberOfLines}
            textScale={textScale}
            tabularNumbers
            style={[
              // On a page a trailing value summary reads at the row title's size in the regular face, as
              // core page rows draw it; elsewhere it is the collection's quiet meta.
              pageSection
                ? { ...pageDetailTextStyle,
                    color: detailTone === undefined ? resolvedTheme.colors.secondaryText : resolveHappierToneTextColor(resolvedTheme, detailTone) }
                : textStyle(
                resolvedTheme,
                hostTypography,
                'micro',
                detailTone === undefined
                  ? resolvedTheme.colors.secondaryText
                  : resolveHappierToneTextColor(resolvedTheme, detailTone),
              ),
              // The trailing column is quiet metadata: it may never take the
              // title's width, and changing counts or ages must not jitter.
              DETAIL_TEXT_STYLE,
              detailInlineMaxWidthPx === null ? null : { maxWidth: detailInlineMaxWidthPx },
              detailYieldsAtPx === undefined ? null : YIELDING_DETAIL_STYLE,
            ]}
          >
            {detailContent ?? detail}
          </HappierText>
        ) : null}
        </StackedTitleLine>
        {includeAccessory
          ? (pageSection && accessory !== undefined && accessory !== null
            ? <View
              onLayout={onPageAccessoryLayout}
              style={stackPageAccessory
                ? {
                  alignSelf: 'stretch',
                  alignItems: stackedOperation ? 'flex-start' : 'stretch',
                  // Beneath the text, on its edge: past the glyph column and the gap after it.
                  ...(icon ? { flexBasis: '100%', paddingStart: pageTextInset } : {}),
                }
                : null}
            >{pageAccessory}</View>
            : pageAccessory)
          : null}
        {busyIndicator}
        {measuresDetail || measuresTitle ? <>
          {measuresDetail ? <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={handleDetailLayout}
            style={{ position: 'absolute', left: 0, top: 0, opacity: 0, pointerEvents: 'none' }}>
            {/* Measured in the inline detail's own type, so the beneath decision sees the width it would draw. */}
            <HappierText numberOfLines={1} textScale={textScale} style={pageDetailTextStyle}>{detailContent ?? detail}</HappierText>
          </View> : null}
          {measuresTitle ? <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={handleTitleLayout}
            style={{ position: 'absolute', left: 0, top: 0, opacity: 0, pointerEvents: 'none' }}>
            <HappierText numberOfLines={1} textScale={textScale} style={{ ...resolveHappierPageTextStyle('rowTitle', hostTypography), ...pageRowMetrics?.title }}>{titleContent ?? title}</HappierText>
          </View> : null}
        </> : null}
      </View>
    );
  };

  const includeAccessory = behavior.accessoryPlacement === 'inside';
  // A control stacked beneath the text keeps the row's trailing value on the title line, at its end, rather than on
  // a line of its own across the row (a database value's type beside its name, over its formatted value).
  const stackedTitleLine = pageSection !== null && stackPageAccessory && includeAccessory && !icon
    && Boolean(detail) && !detailBeneath;
  const isGridRow = suppressListItemRole === true && accessibilityRole === 'button';
  // A grid card's actions sit at its title line's end; a precise pointer reveals them, touch always shows them.
  const cardCornerAccessory = isGridRow && cardCorner !== null && behavior.accessoryPlacement === 'outside' && accessory
    ? cardCorner : null;
  const revealsCardActions = cardCornerAccessory !== null && precisePointer && !actionsAtRest;
  const hoverRevealRowActions = !rowActionsAtRest && (collectionItem !== null || navigationRow) && hasSecondaryActions && cardCornerAccessory === null
    && behavior.accessoryPlacement === 'outside' && !replaceTrailingValue && !overlayTouchActions && (precisePointer || (collectionItem?.table === true && !trailingValueStays));
  const trailingActionsRevealed = actionsFocused || accessoryHeld === true;
  const rowActionsRevealed = trailingActionsRevealed || selected === true || openRow;
  const fillCell = cardFillsCell && Platform.OS === 'web';
  const withRowLayer = (style: HappierPortableStyle): HappierPortableStyle => layered ? { ...style, ...ROW_LAYER_TARGET_STYLE } : style;
  const pressRole = accessibilityRole ?? 'button';
  // Grid rows, options and radios already expose selection through their own roles.
  const current = !isGridRow && pressRole === 'button' && selected === true
    ? (navigationRow ? 'page' : true)
    : undefined;
  const pressTarget = isInteractive && resolvedTheme ? (
    <HappierPressable
      testID={testID}
      accessibilityRole={pressRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      describedById={rowDescriptionId}
      checked={accessibilityRole === 'radio' ? selected === true : undefined}
      selected={accessibilityRole === 'option' ? selected : undefined}
      current={current}
      expanded={accessibilityExpanded}
      accessibilityPositionInSet={accessibilityPositionInSet}
      accessibilitySetSize={accessibilitySetSize}
      disabled={disabled}
      busy={busy}
      controlRef={roving?.register}
      tabIndex={behavior.tabIndex}
      onKeyDown={roving?.onKeyDown}
      onFocusChange={focused => {
        if (focused) roving?.onFocus?.();
        if (hoverRevealRowActions || replaceTrailingValue || revealsCardActions) setActionsFocused(focused);
      }}
      onContextMenu={onContextMenu}
      onLongPress={Platform.OS === 'web' ? undefined : onContextMenu}
      onPress={(event) => onPress?.(event)}
      // Rows stack flush: the row's own box is its hit area, never reaching over the next row.
      hitReach={0}
      style={(state) => withRowLayer(navigationRow ? ({
        minWidth: 0,
        minHeight: rowHeight,
        marginHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset,
        borderRadius: catalogRow ? HAPPIER_COLLECTION_LIST_METRICS.catalogRow.radius : HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
        // The transparent border is the inset ring's band; the content padding subtracts its
        // width, so the glyph still lands on the shared text edge.
        borderWidth: NAVIGATION_ROW_FOCUS_RING_WIDTH,
        borderColor: 'transparent',
        // Inset, like every list row: rows stack flush in a scrolling column that clips outside them.
        ...(focusDelegated ? HAPPIER_FOCUS_RING_DELEGATED_STYLE : happierFocusRingStyle({ visible: state.focused, color: resolvedTheme.colors.focus, placement: 'inset' })),
        backgroundColor: selected === true || openRow
          ? paintColor(navigationPalette?.navigationSelected ?? resolvedTheme.colors.elevatedSurface)
          : state.hovered && !state.disabled ? paintColor(navigationPalette?.navigationHover ?? 'transparent') : 'transparent',
        opacity: state.disabled && !state.busy
          ? catalogRow ? HAPPIER_COLLECTION_LIST_METRICS.dimmedOpacity : 0.5
          : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle : 1,
        ...happierInteractionTransitionStyle(state, ['opacity']),
      }) : collectionRow ? ({
        width: '100%',
        minWidth: 0,
        minHeight: rowHeight,
        // The ring is keyboard focus only; the row's fills are the wrapper's, across the accessory too.
        // Inset: the row spans its group, which clips anything drawn outside it.
        borderWidth: 1,
        borderColor: 'transparent',
        ...(focusDelegated ? HAPPIER_FOCUS_RING_DELEGATED_STYLE : happierFocusRingStyle({ visible: state.focused, color: resolvedTheme.colors.focus, placement: 'inset' })),
        opacity: state.disabled && !state.busy
          ? catalogRow ? HAPPIER_COLLECTION_LIST_METRICS.dimmedOpacity : 0.5
          : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle : 1,
        ...happierInteractionTransitionStyle(state, ['opacity']),
      }) : ({
        width: '100%',
        minWidth: 0,
        minHeight: rowHeight,
        borderWidth: PLAIN_ROW_FOCUS_BAND_PX,
        borderColor: 'transparent',
        // Inset: the row spans its list, which clips anything drawn outside it.
        ...(focusDelegated ? HAPPIER_FOCUS_RING_DELEGATED_STYLE : happierFocusRingStyle({ visible: state.focused, color: resolvedTheme.colors.focus, placement: 'inset' })),
        borderRadius: catalogRow ? HAPPIER_COLLECTION_LIST_METRICS.catalogRow.radius : resolvedTheme.radii.control,
        // Selection paints a soft control fill (never an accent bar); focus
        // paints only the ring above. They are separate axes, so a focused row
        // is never mistaken for the open one and the open one stays visible on
        // touch.
        backgroundColor: selected === true && !cardRing ? paintColor(resolvedTheme.colors.control) : 'transparent',
        // Rows are high-frequency and text-led: the gentle dip, never a scale.
        opacity: state.disabled && !state.busy
          ? catalogRow ? HAPPIER_COLLECTION_LIST_METRICS.dimmedOpacity : 0.5
          : state.pressed ? HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle : 1,
        ...happierInteractionTransitionStyle(state, ['opacity']),
      }))}
    >
      {(state) => layered ? null : renderSemanticContent(state.busy, includeAccessory)}
    </HappierPressable>
  ) : renderSemanticContent(busy === true, includeAccessory);
  // The press target fills the row under its content; the content lies over it and lets presses through.
  const sectionBleedPx = (pageSection ?? catalogSection)?.rowBleedPx;
  const row = layered ? (
    <View style={fillCell ? [ROW_LAYER_STYLE, CELL_FILL_STYLE] : ROW_LAYER_STYLE}>
      {pressTarget}
      <View pointerEvents={contentPointerEvents} style={[{ minHeight: rowHeight, borderWidth: 1, borderColor: 'transparent' }, fillCell ? CELL_FILL_STYLE : null]}>
        {renderSemanticContent(busy === true, includeAccessory)}
      </View>
    </View>
  ) : pressTarget;

  // Out of the row's flow, so the age keeps the row's trailing edge (lab A1p); it overlays that edge while shown.
  const overlaidRowActions = replaceTrailingValue || overlayTouchActions ? (
    <View
      // @ts-expect-error React Native's role union omits RNW's standard gridcell role (a grid row's cell).
      role={isGridRow && !replaceTrailingValue ? 'gridcell' : undefined}
      pointerEvents="box-none"
      // On the row's trailing inset, where an accessory cell would hold the trigger; a resting list's rows end on
      // the page's edge, and so does the trigger.
      style={{ position: 'absolute', end: collectionItem?.trailingInsetPx ?? (replaceTrailingValue ? 0
        : collectionItem?.hairline === false ? 0 : resolvedTheme?.spacing.medium ?? 0), top: 0, bottom: 0, justifyContent: 'center' }}>
      {replaceTrailingValue ? (
        <View onFocus={() => setActionsFocused(true)} onBlur={() => setActionsFocused(false)}>
          {overflow}
        </View>
      ) : (
        <ListItemOverlayActions held={accessoryHeld === true} precisePointer={precisePointer}>
          {overflow}
        </ListItemOverlayActions>
      )}
    </View>
  ) : null;
  const rowAccessory = accessory;
  const outsideAccessory = behavior.accessoryPlacement === 'outside';
  // A page row's control moved beneath its label stands on the label's edge, whether the row is a list item or a grid row.
  // In a plain list it keeps the row's own inset, under the glyph and text it belongs to.
  const stackedPageAccessoryStyle = !stackPageAccessory ? null : pageSection === null ? {
    alignSelf: 'stretch',
    paddingHorizontal: bodyEdgeRow ? 0 : resolvedTheme?.spacing.medium ?? 0,
    paddingBottom: resolvedTheme?.spacing.small ?? 0,
  } as const : {
    alignSelf: 'stretch',
    // Like core's stacked page controls: a field spans the row; a bounded control keeps its own width.
    alignItems: stackedOperation ? 'flex-start' : 'stretch',
    paddingStart: pageSection.rowInsetPx + pageTextInset,
    paddingEnd: pageSection.rowInsetPx,
    paddingBottom: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx,
    marginTop: -4,
  } as const;
  const rowContent = isGridRow ? (
    <ListGridRow
      primaryStyle={cardCornerAccessory !== null ? { flex: 1, minWidth: 0, alignSelf: 'stretch' }
        : outsideAccessory && stackPageAccessory ? { width: '100%', minWidth: 0 }
        : { flex: 1, minWidth: outsideAccessory && accessoryWraps ? '50%' : 0, ...(fillCell ? { alignSelf: 'stretch' as const } : {}) }}
      accessory={cardCornerAccessory !== null ? (
        // @ts-expect-error React Native's role union omits RNW's standard gridcell role.
        <View role="gridcell" pointerEvents="box-none" style={{
          position: 'absolute', top: cardCornerAccessory.top, end: cardCornerAccessory.end, height: cardCornerAccessory.height,
          justifyContent: 'center',
        }}>{accessory}</View>
      ) : outsideAccessory ? (accessory ? (
        // The control keeps the row's trailing inset, as its text keeps the leading one.
        // @ts-expect-error React Native's role union omits RNW's standard gridcell role.
        <View role="gridcell" onLayout={onOutsidePageAccessoryLayout} style={stackPageAccessory ? stackedPageAccessoryStyle
          : { paddingEnd: pageSection?.rowInsetPx ?? resolvedTheme?.spacing.medium ?? 0 }}>{pageAccessory}</View>
      ) : null) : null}
    >
      {row}
      {replaceTrailingValue ? overlaidRowActions : null}
    </ListGridRow>
  ) : behavior.accessoryPlacement === 'outside' && pageSection ? (
    // A page row keeps its control on the row's inset: beside the label with
    // the trailing inset, or — on a narrow row with a wide control — beneath
    // the label on the label's edge.
    <View style={{
      flexDirection: stackPageAccessory ? 'column' : 'row',
      alignItems: stackPageAccessory ? 'stretch' : 'center',
      minWidth: 0,
    }}>
      <View style={stackPageAccessory ? null : { flex: 1, minWidth: 0 }}>{row}</View>
      <View
        style={stackedPageAccessoryStyle ?? { paddingRight: pageSection.rowInsetPx }}
        onLayout={onOutsidePageAccessoryLayout}
      >
        {pageAccessory}
      </View>
    </View>
  ) : behavior.accessoryPlacement === 'outside' || collectionRow ? (
    // Keep the collection's press target at the same depth when responsive
    // composition adds or removes its trailing controls, preserving focus.
    <View style={includeAccessory ? undefined : {
      flexDirection: stackPageAccessory ? 'column' : 'row',
      alignItems: stackPageAccessory ? 'stretch' : 'center',
      flexWrap: accessoryWraps ? 'wrap' : 'nowrap',
      minWidth: 0,
      // The control keeps the row's trailing inset, as its text keeps the leading one.
      ...(accessory && !stackPageAccessory ? { paddingEnd: catalogSection?.rowInsetPx ?? resolvedTheme?.spacing.medium ?? 0 } : {}),
    }}>
      <View style={includeAccessory || stackPageAccessory ? null : { flex: 1, minWidth: accessoryWraps ? '50%' : 0 }}>
        {row}
        {replaceTrailingValue ? overlaidRowActions : null}
      </View>
      {includeAccessory ? null : accessoryWraps && accessory ? (
        // A wrapped control starts on the text's leading inset, under the title rather than left of it.
        <View style={{ paddingStart: resolvedTheme?.spacing.medium ?? 0 }}>{rowAccessory}</View>
      ) : stackedPageAccessoryStyle && accessory ? <View style={stackedPageAccessoryStyle}>{rowAccessory}</View> : rowAccessory}
    </View>
  ) : row;

  return (
    <ListItemFrame
      hoverEnabled={Boolean((collectionRow || layered || navigationRow || hoverRevealRowActions || replaceTrailingValue || revealsCardActions) && isInteractive)}
      hoverFill={collectionRow && resolvedTheme && isInteractive && disabled !== true && selected !== true && !openRow
        ? paintColor(collectionPalette(resolvedTheme, navigationPalette).navigationHover) : undefined}
      restingFill={collectionRow && resolvedTheme
        ? selected === true || openRow
          ? paintColor(collectionPalette(resolvedTheme, navigationPalette).navigationSelected)
          : 'transparent'
        : undefined}
      actionsRevealed={replaceTrailingValue || revealsCardActions ? trailingActionsRevealed
        : hoverRevealRowActions ? rowActionsRevealed : null}
      replaceTrailingValue={replaceTrailingValue || revealsCardActions}
      overrideStyle={style}
      {...(suppressListItemRole ? (isGridRow ? {
        role: 'row',
        'aria-selected': selected === true ? true : false,
        accessibilityState: { selected: selected === true },
        'aria-rowindex': accessibilityRowIndex,
        // Native Android reads the same row membership from this collection
        // item fact; RN's public View types omit the platform prop.
        accessibilityCollectionItem: accessibilityRowIndex === undefined || accessibilityRowCount === undefined
          ? undefined
          : nativeCollectionItem(accessibilityRowIndex - 1),
      } : {}) : parentOwnsMembership ? {} : { role: 'listitem' })}
      {...(suppressListItemRole && isGridRow && treeRow !== null ? {
        'aria-level': treeRow.level,
        ...(treeRow.expanded === undefined ? {} : { 'aria-expanded': treeRow.expanded }),
      } : {})}
      aria-posinset={suppressListItemRole && isGridRow && treeRow !== null ? treeRow.posInSet
        : isInteractive ? undefined : accessibilityPositionInSet}
      aria-setsize={suppressListItemRole && isGridRow && treeRow !== null ? treeRow.setSize
        : isInteractive ? undefined : accessibilitySetSize}
      {...(!isInteractive && frameLabel ? {
        ...(parentOwnsMembership && !suppressListItemRole ? { role: 'group' as const } : {}),
        'aria-label': frameLabel,
        accessibilityLabel: frameLabel,
      } : {})}
      {...(rovingStop?.frameProps)}
      {...(!isInteractive && accessibilityHint ? { accessibilityHint } : {})}
      {...(!isInteractive && rowDescriptionId ? { 'aria-describedby': rowDescriptionId } : {})}
      {...(!isInteractive && (disabled === true || busy === true)
        ? {
            'aria-disabled': true,
            accessibilityState: behavior.accessibilityState,
          }
        : {})}
      testID={isInteractive ? undefined : testID}
      // RNW observes only at mount, so retain the measurement when a compound accessory arrives later.
      onLayout={pageSection !== null || collectionItem !== null ? handlePageRowLayout : undefined}
      {...(revealsCardActions ? {
        onFocus: () => setActionsFocused(true),
        onBlur: () => setActionsFocused(false),
      } : {})}
      style={[itemStyle, sectionBleedPx && collectionItem === null ? { marginHorizontal: -sectionBleedPx, width: 'auto' } : undefined, isGridRow ? {
        flexDirection: stackPageAccessory ? 'column' : 'row',
        alignItems: stackPageAccessory ? 'stretch' : 'center',
        flexWrap: accessoryWraps ? 'wrap' : 'nowrap',
        minWidth: 0,
      } : undefined, collectionRow && resolvedTheme ? {
        // A filled surface takes the one radius base, as the group band above the rows does (owner 2026-11-10).
        borderRadius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
        ...(collectionItem?.insetFill === true ? CATALOG_INSET_FILL_STYLE : null),
        ...(collectionItem?.insetFill === true && collectionItem.fillInsetPx !== undefined
          ? { marginHorizontal: collectionItem.fillInsetPx } : null),
      } : undefined, rovingStop?.frameStyle]}
    >
      {rowContent}
      {!replaceTrailingValue || (!isGridRow && pageSection !== null) ? overlaidRowActions : null}
      {collectionRow && resolvedTheme ? (
        <>
          {/* Overlays, never layout: the row keeps the exact height its Collection planned. A selected row's fill
              parts it from its neighbours and a group's band parts it from the next group: no line there. */}
          {collectionItem?.hairline === false || collectionItem?.insetFill === true || collectionItem?.beforeBand === true
            || collectionItem?.listRule !== undefined
            || selected === true || openRow || precedesSelected ? null : (
            <View
              pointerEvents="none"
              style={{
                position: 'absolute',
                ...(collectionItem?.ruleStartPx === undefined ? { left: 0 } : { start: collectionItem.ruleStartPx }),
                end: collectionItem?.ruleEndPx ?? 0, bottom: 0, height: happierPageRowDividerWidth(),
                backgroundColor: collectionPalette(resolvedTheme, navigationPalette).rowDivider,
              }}
            />
          )}
        </>
      ) : null}
      {collectionItem?.listRule && resolvedTheme ? (
        <ListRowRule
          followed
          startPx={collectionItem.listRule.startPx}
          endPx={collectionItem.listRule.endPx}
          color={collectionPalette(resolvedTheme, navigationPalette).listRowRule ?? collectionPalette(resolvedTheme, navigationPalette).rowDivider}
          multiline
          selected={selected === true || openRow}
        />
      ) : null}
      {catalogSection !== null && resolvedTheme ? (
        // A section's catalog rows are parted by the same rule, from their text column to their trailing edge.
        <ListRowRule
          {...(showDivider === undefined ? {} : { followed: showDivider })}
          startPx={catalogInsetPx + (icon !== undefined && icon !== null
            ? HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markBox + HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markGap : 0)}
          endPx={catalogInsetPx}
          color={collectionPalette(resolvedTheme, navigationPalette).listRowRule ?? collectionPalette(resolvedTheme, navigationPalette).rowDivider}
          multiline={described}
          selected={selected === true}
        />
      ) : null}
      {navigationRow && resolvedTheme ? (
        // A column's rows are parted by the one list-row rule, from the row's text column (owner 2026-11-15).
        <ListRowRule
          startPx={resolveHappierCollectionRowTextStartPx({ glyph: icon !== undefined && icon !== null })}
          color={collectionPalette(resolvedTheme, navigationPalette).listRowRule ?? collectionPalette(resolvedTheme, navigationPalette).rowDivider}
          multiline={described}
          selected={selected === true}
        />
      ) : null}
      {rowDescriptionId ? (
        // Referenced only. `display: none` keeps it out of the row's visible
        // layout and out of its name computation, while the accessible-name
        // spec still reads a directly referenced hidden node for a description.
        <HappierText nativeID={rowDescriptionId} style={{ display: 'none' }}>
          {accessibilityHint}
        </HappierText>
      ) : null}
      {behavior.dividerVisible && pageSection ? (
        // A grid row lays its cells out in a row, so its hairline is an overlay on the row's foot rather than
        // a third flex cell (which collapsed to no width and left Collection page sheets undivided).
        <HappierDivider decorative color={pageSection.rowDividerColor} style={isGridRow
          ? { height: happierPageRowDividerWidth(), position: 'absolute', left: 0, right: 0, bottom: 0, ...pageRowDividerInset }
          : { height: happierPageRowDividerWidth(), ...pageRowDividerInset }} />
      ) : behavior.dividerVisible && resolvedTheme ? (
        <HappierDivider decorative color={resolvedTheme.colors.border} />
      ) : null}
    </ListItemFrame>
  );
}

/** The list-row rule: drawn while another row follows (its Collection or its list says so) and neither row is filled. */
function ListRowRule(props: Readonly<{ startPx: number; endPx?: number; color: string; followed?: boolean; multiline: boolean; selected: boolean }>) {
  const listFollowed = useContext(HappierListRowFollowedContext);
  const followed = props.followed ?? listFollowed;
  const precedesSelected = useContext(HappierListRowPrecedesSelectedContext);
  const hovered = useHappierListRowHovered();
  return resolveHappierListRowRuleShown({ followed, multiline: props.multiline, selected: props.selected, precedesSelected, hovered })
    ? <HappierListRowRule startPx={props.startPx} color={props.color} {...(props.endPx === undefined ? {} : { endPx: props.endPx })} /> : null;
}

/** A detail that shows whole or, past the title's room, not at all. */
const YIELDING_DETAIL_STYLE = { flexShrink: 0, maxWidth: '100%' } as const;
/** A title that keeps its natural width, up to the whole line, ahead of the detail beside it. */
const DETAIL_YIELDING_TITLE_STYLE = { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 0, maxWidth: '100%' } as const;

/**
 * The title block and its trailing value on one line, when the row's control stacks beneath them. With
 * `detailYieldsAtPx` (the line's height) a value that does not fit whole beside the title wraps onto a second line the
 * row does not show, so the name keeps the room and no figure is cut in half. Pure layout, nothing measured.
 */
function StackedTitleLine(props: Readonly<{ wrap: boolean; gapPx: number; detailYieldsAtPx?: number | undefined; children: ReactNode }>): ReactElement {
  if (props.detailYieldsAtPx !== undefined) {
    return <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: props.gapPx,
      height: props.detailYieldsAtPx, overflow: 'hidden' }}>{props.children}</View>;
  }
  if (!props.wrap) return <>{props.children}</>;
  return <View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', gap: props.gapPx, minWidth: 0 }}>{props.children}</View>;
}
