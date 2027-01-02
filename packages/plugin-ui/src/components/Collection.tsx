import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';
import { CollectionRowVisibility } from './collectionRowVisibility.js';
import type { RenderVisiblePageRows } from '../presentation/collection/pageCollectionVirtualizer.js';
import { SurfaceState } from './State.js';
import { PluginUiSurfaceNoticeContext } from '../presentationHost/surfaceNotice.js';

import {
  resolveHappierUiPalette,
  useHappierUiAccessibility,
  useHappierUiLocalization,
  useHappierUiTheme,
  useOptionalHappierUiAccessibility,
  useOptionalHappierUiPalette,
  useOptionalHappierUiPlatform,
  useOptionalHappierUiTypography,
} from '../environment/context.js';
import { useContainingHappierMaterialRole, useHappierMaterialColorResolver } from '../presentation/layout/Surface.js';
import { HappierBodyEdgeContext, HappierColumnEdgeContext, useHappierColumnEdgePx, useHappierColumnEdgeRemainder } from '../presentation/layout/columnEdge.js';
import { HappierContentInset } from '../presentation/layout/ContentInset.js';
import { HAPPIER_PAGE_METRICS, isHappierPageRowNarrow, readHappierVisibleLayoutWidth } from '../presentation/layout/pageMetrics.js';
import { resolveHappierPageTextStyle, resolveHappierTextStepStyle } from '../presentation/layout/pageText.js';
import { HAPPIER_ROW_TITLE_META_GAP_PX, resolveHappierRowTitleMetaPlacement } from '../presentation/layout/pageRowMetrics.js';
import {
  type HappierPageSheetColors,
  HappierPageSectionDefaultSurfaceContext,
  happierPageRowDividerInset,
  useHappierPageSection,
} from '../presentation/layout/PageSection.js';
import { HappierPageLargeTitleDrawnContext, useHappierPageChromeInternal } from '../presentation/layout/pageChrome.js';
import { HappierPageHeader } from '../presentation/layout/PageHeader.js';
import { HappierMiddleEllipsisText } from '../presentation/layout/PageHeaderMetaId.js';
import {
  CollectionTitleLineLendContext, CollectionToolbarCompactContext, CollectionToolbarOverflowContext,
  CollectionToolbarStatusOutletContext, type CollectionToolbarFitReport,
} from './CollectionToolbar.js';
import { createHappierNodeOutlet, HappierNodeOutletView } from '../presentation/layout/nodeOutlet.js';
import { HAPPIER_RADIUS_V1 } from '../environment/radius.js';
import { HAPPIER_SPACE_STEPS } from '../environment/spacing.js';
import { HappierStatusDot } from '../presentation/status/StatusDot.js';
import { PluginUiIconGlyph, type IconName } from './Icon.js';
import { MarkSlotGlyphPx } from './pageHeaderMark.js';
import { resolveHappierIconSize } from '../presentation/content/Icon.js';
import { HAPPIER_TONE_COLOR_TOKEN, type HappierTone } from '../presentation/semantics.js';
import type { HappierTypeRole, HappierUiTheme, HappierUiTypography } from '../environment/types.js';
import { useOptionalPluginUiPresentationHost, type PluginUiDetailAttentionFact, type PluginUiDetailFact, type PluginUiDetailTitlePresentation, type PluginUiMenuSelection } from '../presentationHost/context.js';
import { HAPPIER_MIDDLE_ELLIPSIS_STYLE, splitForWebMiddleEllipsis } from '../presentation/text/middleEllipsis.js';
import { useCollectionScrollView } from '../presentation/collection/collectionScrollView.js';
import { PluginUiScrollActivityProvider } from '../presentationHost/scrollActivity.js';
import { HappierCollectionDetailWidthContext, HappierCollectionLayoutContext, resolveHappierCollectionLayoutState } from '../presentation/collection/collectionLayout.js';
import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_COLLECTION_LIST_TEXT, HappierCollectionRestingRowsContext, HappierCollectionRowActionsAtRestContext, HappierCollectionTableRowContext, resolveHappierCollectionRowRole, type HappierCollectionRowRole, type HappierCollectionRestingRows, HappierCollectionTreeRowContext, type HappierCollectionTableRowFacts, type HappierCollectionTreeRowFacts, resolveHappierCatalogDirectoryRowEdges, resolveHappierCollectionListRowPadding, useHappierCollectionListRow } from '../presentation/collection/CollectionList.js';
import { ListItemTrailingValue } from '../presentation/collection/ListItemFrame.js';
import { HAPPIER_COLLECTION_ROW_METRICS } from '../presentation/collection/CollectionRowContent.js';
import { resolveHappierTypeLineMetrics, resolveHappierTypeScale } from '../presentation/text/typeScale.js';
import { resolveHappierTypeRoleStyle } from '../presentation/text/typeRole.js';
import { scaleTextStyleMetrics } from '../presentation/text/textStyleScale.js';
import {
  HAPPIER_COLLECTION_INSTANT_MOTION,
  HAPPIER_INSTANT_DISCLOSURE_MOTION,
  type HappierCollectionMotionValue,
} from '../presentation/collection/collectionMotion.js';
import {
  isHappierCollectionTreeBranchOpen,
  resolveHappierCollectionTreeShown,
  type HappierCollectionKey,
  type HappierCollectionSection,
  type HappierCollectionTree,
} from '../presentation/collection/collectionModel.js';
import { resolveHappierTreeKeyIntent, type HappierTreeNode } from '../presentation/navigation/treeInteraction.js';
import {
  HAPPIER_COLLECTION_REDUCED_MOTION_TRACKS,
  HAPPIER_COLLECTION_TRANSITION_TRACKS,
  happierCollectionTravelTrack,
  planHappierCollectionTransitionOffsets,
  resolveHappierCollectionComposition,
  resolveHappierCollectionTableColumns,
  type HappierCollectionComposition,
  type HappierCollectionDetailContainer,
  type HappierCollectionMotionTracks,
  type HappierCollectionPresentation,
  type HappierCollectionTableColumn,
  type HappierCollectionTransitionCell,
  type HappierCollectionTransitionPlan,
} from '../presentation/collection/collectionTable.js';
import { HappierDisclosure } from '../presentation/collection/Disclosure.js';
import { useMountedRowTraversal } from '../presentation/collection/mountedRowTraversal.js';
import { useHappierPrecisePointer } from '../presentation/interaction/precisePointer.js';
import { TableHeaderTraversalContext, useTableHeaderStop } from '../presentation/collection/tableHeaderTraversal.js';
import { CollectionFoldedSearchContext, CollectionToolbarSearchContext, useHappierSearchDisclosure } from '../presentation/collection/searchDisclosure.js';
import { useResizableListDetailGeometry, type HappierCollectionRailSizingProps } from '../presentation/collection/useResizableListDetailGeometry.js';
import { HappierResizeHandle } from '../presentation/layout/resize/HappierResizeHandle.js';
import { useCollectionRailLabels, useCollectionRailSizing } from './collectionRailSizing.js';
import { useHappierCollectionViewport, type HappierCollectionModel, type HappierCollectionViewport } from '../presentation/collection/useCollection.js';
import { HappierPressable } from '../presentation/interaction/Pressable.js';
import type { HappierLayoutChangeEvent, HappierPortableStyle } from '../presentation/portableTypes.js';
import { HappierText } from '../presentation/text/Text.js';
import { HappierIconLabelGrowthContext, resolveHappierIconBesideLabelPx, useHappierRowTextGrowth } from '../presentation/text/hostFontScale.js';
import { useHappierLayoutTextAlign } from '../presentation/text/layoutTextAlign.js';
import { CollectionCards, CollectionGroupActionButton, readCollectionLineHeight, titleTone } from './CollectionCards.js';
import { buildCollectionFlowMap, CollectionFlow, projectCollectionFlow, type CollectionFlowOptions } from './CollectionFlow.js';
import { Dropdown } from './Overlay.js';
import { HappierSkeletonRows, HappierSkeletonTitle } from '../presentation/feedback/Skeleton.js';
import { HappierListSection } from '../presentation/collection/List.js';
import { List, ListItemSelectionContext, type ItemProps, type ListMultiSelectionCapabilityProps, type ListSingleChoiceCapabilityProps, type ListSectionData, type ListSelectionProps } from './List.js';
import { HappierListRowFocusDelegatedContext } from '../presentation/collection/List.js';
import { encodeHappierSectionRowCellKey, resolveHappierRovingSelection, resolveHappierRovingTabStop } from '../presentation/collection/semantics.js';
import { HAPPIER_ITEM_DENSITY_ROW_HEIGHT, HAPPIER_ROW_CONTENT_POINTER_EVENTS, HAPPIER_ROW_CONTROL_POINTER_EVENTS } from '../presentation/collection/List.js';
import { HappierRadioMark } from '../presentation/form/RadioMark.js';
import { HAPPIER_DISCLOSURE_CHEVRON_METRICS, HappierChevron, HappierDisclosureChevron } from '../presentation/collection/DisclosureChevron.js';
import { ListCollectionControlContext, type ListCollectionControl } from './listCollectionControl.js';
import { CollectionKeyCap, ListCollectionHeader, useListCollectionSearch, useListSelectionModeControl } from './listCollectionHeader.js';
import type { CollectionFilter } from './CollectionConditionEditor.js';
import { CollectionDrawsSelectionBarContext, ListDefaultSelectionBar, ListMultiSelectionProvider, useListMultiSelectionStoreSnapshot } from './ListMultiSelection.js';
import { HappierPageBarFrameProvider } from '../presentation/layout/pageBarFrame.js';
import { renderCollectionItemDestination } from './collectionItemDestination.js';
import { DetailsPane, DetailsPaneBody, PushedDetailHeader, PushedDetailLeadContextInternal, useDetailsPanePlacement, usePushedDetailPageInternal, type PushedDetailHeaderPlacementInternal } from './DetailsPane.js';
import { CollectionRowNeedsYouHighlightInViewport } from './CollectionRowNeedsYouHighlight.js';
import { HappierCheckboxMark } from './Checkbox.js';
import { usePluginTranslation } from './PluginUiProvider.js';
import type { NavigationListDestination } from './NavigationList.js';
import { CollectionDetailHeadingFocusContext, useCollectionDetailHeadingFocusInternal } from './Focus.js';
import { CollectionVirtualizerContext, type CollectionVirtualizer } from '../presentation/collection/collectionVirtualizer.js';
import { createCollectionCellCursor, HappierCollectionCellCursorContext, useHappierCollectionCellCursorColumn } from '../presentation/collection/cellCursor.js';
import { useResizableSize } from '../presentation/layout/resize/useResizableSize.js';
import { HAPPIER_FOCUS_RING_V1 } from '../presentation/interaction/focusRingMetrics.js';
import { happierFocusRingStyle } from '../presentation/interaction/focusVisible.js';
import { useCollectionShownFields, type CollectionColumnsBinding } from './collectionColumnChoice.js';
import { useOptionalPluginUiScrollActivityTracker } from '../presentationHost/scrollActivity.js';
import { isHappierTextEntryTarget } from '../presentation/interaction/textEntryTarget.js';

/**
 * The Collection (COLLECTION.md §3–§4, §7, §10.1): one item anatomy drawn as a `table` at rest and as a `list` beside
 * the open item's detail, or as `board` / `grid` cards, with `detail: 'auto'` choosing the container: the page's app
 * details pane where the host places the page in a pane host (the table narrows beside it; cards stay; pushed while
 * the pane is not beside the page), else the in-page split by measured geometry, else the pushed detail. The detail
 * is one component in every container.
 *
 * It presents through the one List row/virtualization engine (`List.tsx`). The model owns logical focus and
 * navigation; List retains physical reveal, row actions, multi-selection and semantics. Collection adds the anatomy, the column
 * priorities, the peek row, the containers and the table ⇄ split shared-element move. Table and split are one
 * presentation with two geometries: the same List and the same row cells, so opening never remounts a row.
 */

/** An extra table column beside the anatomy slots. */
export type CollectionField<Item> = Readonly<{
  key: string;
  title: string;
  /** A second header line under the title, quieter (a database column's type under its name). Table only. */
  subtitle?: string;
  /** The column's values name rows elsewhere (a foreign key): the header carries a quiet arrow after its title. Table only. */
  reference?: boolean;
  render: (item: Item) => ReactNode;
  /** Render only in a fitted table cell intersecting the physical viewport. */
  visibleOnly?: boolean;
  /** The narrowest readable width at normal text size; it scales with the reader's text size. */
  minWidth: number;
  /**
   * The widest the column grows to, at normal text size, from the room left beyond every admitted column's minimum
   * (a long name). Omitted: the column stays at `minWidth` (a figure).
   */
  maxWidth?: number;
  /** Lower drops first when the table is narrow. */
  priority: number;
  align?: 'start' | 'end';
  /**
   * An optional column (a plugin's Requests · 24 h): drawn only when the person shows it from the Columns menu
   * (`CollectionProps.columns`). The collection's default stays the columns declared without it.
   */
  defaultHidden?: boolean;
  /** What the column shows, for the Columns menu ("Version, time and who"). The header keeps the short `title`. */
  description?: string;
  /** Where the column comes from, naming its group among the Columns menu's hidden columns ("Telemetry"); omitted: built in. */
  source?: string;
  /**
   * The column stands right after the title, before the anatomy's slot columns (a task's status word before its
   * Where). Otherwise field columns follow the slots, and the table's trailing Age (and title meta) stay last.
   */
  leading?: boolean;
  /** The column title is a sort button (`CollectionProps.sort`); the caller orders the items. */
  sortable?: boolean;
  /** A sortable field's explanation, exposed by the header button on focus and hover. */
  sortHelp?: string;
  /** The declared Account Collection index used by the plugin UI table connector. */
  collectionIndex?: string;
  /**
   * The table cell stands across this column and every field column after it for this item, which draws no cells
   * there (a machine that reports nothing says why once, across where its figures would stand). The list ignores it.
   */
  spanRest?: (item: Item) => boolean;
  /**
   * The cell is the row's own control (a "Used at" menu, a row's ⋯): like `titleControls` it is drawn beside the
   * row's press target as its own press and focus target, so pressing it never opens the item and no control nests
   * inside the row's button. Leave it off for cells that only say something.
   */
  control?: boolean;
  /**
   * A page-section list (`presentation="list"` scrolling with its page) also draws this field as its own end
   * column: at `minWidth`, centred on both lines of the row, so its values line up down every sheet, and the first
   * sheet's bar names the columns (lab `services/list` Ports · Memory · Up). A narrow row (a phone) draws no
   * columns: `byline` is told so (`fieldColumns: false`) and carries what they said. While the columns are drawn
   * a row-aligned `titleMeta` (`titleMetaAlign: 'row'`) gives its place to them; declare the same fact as a field.
   */
  listColumn?: boolean;
  /**
   * The values are the row's age ("2h"), in a column that needs more than the narrow `age` slot (a longer heading).
   * As the table's last column it gives its place to the row's `⋯` while that is shown, as the slot does; a size,
   * a count or a state stays.
   */
  age?: boolean;
}>;

type CollectionBylineLayout = Readonly<{
  fieldColumns: boolean;
  /** In Flow, whether the graph draws a stacked card with a subtitle. */
  narrow?: boolean;
  shownColumnKeys?: ReadonlySet<string>;
  /** Column keys the person hid. Only wide rows receive them: a phone's summary keeps every fact. */
  hiddenColumnKeys?: ReadonlySet<string>;
}>;

/** The one item anatomy every presentation draws from. Renderers are pure. */
export type CollectionAnatomy<Item> = Readonly<{
  /** Described collections default to catalog rows, including peers with no description. */
  rowRole?: HappierCollectionRowRole;
  /** A caller-supplied kind for mixed catalogs; omitted in a single-kind collection. */
  kindLabel?: (item: Item) => string | null;
  /** Bounded card content, shared by grid and Board; controls stay outside the open target. */
  card?: Readonly<{
    /**
     * A grid card that is its picture (lab design-studio-v2, Home): only the preview has a surface, and the name with
     * one line about it (`description`, else the place) stands under it on the page. For things people know by sight.
     */
    picture?: true;
    /**
     * A Board for many small things (the work of a large job, lab agents-at-work s=7): columns between hairlines, each
     * with its group's mark and name, and cards of one small title with its `age` at the end and one quiet line of
     * `facts` (or the description) beneath.
     */
    dense?: true;
    /**
     * On a dense Board: a column with nothing in it stands only as wide as its name, so every group is seen at once
     * beside the full ones (lab agents-at-work s=13). Without it every column keeps one width.
     */
    emptyNarrow?: true;
    /** On a dense Board: what stands above this card, such as the name of the part it begins. Outside the card's own target. */
    above?: (item: Item) => ReactNode;
    /** On a dense Board: what the card's short line leaves out, as help text while the pointer is on the card. */
    help?: (item: Item) => string | undefined;
    /** On a dense Board: this card stands for several, drawn with the edges of the others beneath it. */
    stacked?: (item: Item) => boolean;
    /** On a dense Board: the title's trailing age display, including live text. Defaults to the item's age. */
    age?: (item: Item) => ReactNode;
    /**
     * On a dense Board: this card can be chosen to be acted on together with others. Its check stands in the card's
     * corner, over the age, while the pointer or the keyboard is on the card and for as long as it is chosen. `atRest`
     * (where nothing can hover) keeps it there all along, beside the age.
     */
    choice?: (item: Item) => Readonly<{ chosen: boolean; check: ReactNode; atRest?: boolean; /** The pointer came onto the card. */ onHovered?: () => void }> | null;
    headerRight?: (item: Item) => ReactNode;
    /**
     * The marks of what the item brings together (an account's agents, a preset's tools), in the card's right slot:
     * the card draws at most four distinct marks, then "+N" (DESIGN "the right slot says one thing"). `key` names a
     * mark so a repeat counts once. A card whose `headerRight` speaks (a Sign in) shows that instead.
     */
    marks?: (item: Item) => readonly Readonly<{ key: string; node: ReactNode }>[];
    facts?: (item: Item) => ReactNode;
    /**
     * A live description the domain draws (a Board card's status line), in the description's own place: 2 under
     * the title, above the facts. It stands in for the string `description`; a body is for content beyond it.
     */
    description?: (item: Item) => ReactNode;
    body?: Readonly<{
      render: (item: Item) => ReactNode;
      /** A measured domain band, scaled with the reader's text; never a clipping cap. */
      heightAtNormalText?: number;
    }>;
    /**
     * A grid card whose mark is the item's face (Store › Bots, lab session-orchestration G1): the mark stands on the
     * title's line, as a board card's does, so the description and facts run from the card's own edge beneath them.
     */
    markBesideTitle?: boolean;
    /**
     * The card's own control at the end of its facts line ("Make my own"), outside the open target. It replaces the
     * top-right `action` for a card that offers one labelled verb; the grid reserves its line height. A dense Board's
     * card draws it under its facts, where the item has one.
     */
    footer?: Readonly<{
      render: (item: Item) => ReactNode;
      /** The control's height at normal text, so the grid's exact geometry reserves its line. */
      heightAtNormalText: number;
      /** `line`: the controls take a line of their own under the facts (one item's recovery verbs), not the facts' end. */
      placement?: 'line';
    }>;
  }>;
  /** Shareable qualified page/location for this item, without transferring selection or navigation ownership. */
  destination?: (item: Item) => NavigationListDestination | null;
  /**
   * An interaction/presence decorator; it never draws or replaces card framing.
   * Destination-only decorators use `destination` instead.
   */
  wrapItem?: (item: Item, content: ReactNode) => ReactNode;
  /** The item's mark. A list shares the leading column when any of its rows supplies a mark or leading control. */
  glyph: (item: Item, layout?: CollectionBylineLayout) => ReactNode;
  /**
   * The mark is a small picture of the thing itself (a result's page or document) at this size. The leading column
   * takes its width, and every table and list row stands high enough for it with the page row's air.
   */
  glyphPicture?: Readonly<{ widthPx: number; heightPx: number }>;
  /** `false`: this kind's rows draw no glyph column, so its loading rows draw none either (no item exists yet to ask). */
  loadingGlyph?: boolean;
  /**
   * A small mark pinned to the glyph's lower corner in the list (the agent working on the item), on a plate
   * ringed in its tone. The table says the same in its Agent column, so the table draws no badge.
   */
  glyphBadge?: (item: Item) => CollectionGlyphBadge | null;
  title: (item: Item) => string;
  /**
   * A list row's title, where it differs from the table's first column: a data grid's table leads with each row's
   * key, while its list row (a phone) is named by the value that tells rows apart ("INV-2026-04812", lab
   * dbBrowse/gridp). Omitted, the list row draws `title`. Keep both names in `accessibilityLabel`.
   */
  listTitle?: (item: Item) => string;
  /**
   * The title is an identifier (a host name, a path): the list row and the table's title cell draw it on one line in
   * the host's mono face, ending in an ellipsis, instead of wrapping it as a name. Keep the full title in
   * `accessibilityLabel`. A function decides per item, for a collection whose items are named either way (a check
   * named by its host or by its name).
   */
  titleIdentifier?: boolean | ((item: Item) => boolean);
  /**
   * A quiet word that leads the title on its own line, in the title's face (a request's method before its route:
   * "GET /invoices/:id"). The list row and the table's title cell draw it alike; `title` stays the record's name.
   */
  titleLead?: (item: Item) => string | null;
  /**
   * The title is a record's name (a file, "checkout-bug-repro.mov") that stays on one line with an end ellipsis in the
   * body face, even on a resting list where authored names wrap whole. Keep the full name in `accessibilityLabel`. A
   * function decides per item.
   */
  titleTruncates?: boolean | ((item: Item) => boolean);
  /**
   * The rows are a last-known answer, not a current one (a computer that stopped answering): the titles go quiet with
   * their figures. A function decides per item (what is finished steps back).
   */
  titleQuiet?: boolean | ((item: Item) => boolean);
  /**
   * The item's name is still arriving (its record is still decrypting): the title's place holds the loading rows'
   * title bar instead of a word like "Loading…", in every geometry, while the rest of the row stays live. `title`
   * and `accessibilityLabel` still name the item for assistive tech.
   */
  titlePending?: (item: Item) => boolean;
  /**
   * The rest of the title line in the table's Entry cell: the item's short designation ("#2481", "!88") as quiet
   * text, or the caller's own inline line (a status word, a command, chips) that gives way before the title does.
   * A two-line list row says it in its `byline` instead. A single-line list row (an anatomy with no `byline`,
   * `where`, `reason` or `description`, so it has no second line) carries it on the title line too, between the
   * title and the end-aligned `titleMeta` ("Refactor glass pipeline  Working  4.1 GB").
   */
  titleSuffix?: (item: Item) => ReactNode;
  /** Keep the name and `titleSuffix` together on one line when the list byline carries a separate fact. */
  titleSuffixOnTitleLine?: (item: Item) => boolean;
  /**
   * The row's own controls on its title line, after `titleSuffix` (a listener's port chip that opens its menu); in
   * the list they end the byline. They are drawn beside the row's press target, never inside it: the row's press
   * target fills the row beneath its content, so a control is its own press and focus target after the row and
   * pressing it never opens the item. Keep non-interactive content in `titleSuffix`/`byline`.
   */
  titleControls?: (item: Item) => ReactNode;
  /**
   * The list row draws its `titleControls` right after its name on the title line, not at its byline's end, so a
   * narrow row's second line keeps its words (a process's port chip, lab session-resources r3 `tab-w300`).
   */
  titleControlsOnTitleLine?: boolean;
  /**
   * A control in the glyph's place, at the row's start (a checklist's checkbox: tick it without opening the item).
   * Like `titleControls` it is drawn beside the row's press target as its own press and focus target, so pressing
   * the row still opens the item. It takes the glyph's column; the item's `glyph` is not drawn beside it.
   */
  leadingControl?: (item: Item) => ReactNode;
  /**
   * The row needs the person: the person's opt-in needs-you highlight (a bar or a sweep) under its content, only
   * while `unopened` for the moving forms. Omit it for rows in a Needs you shelf; the row already says so there.
   * A dense Board's card has an edge in the same colour.
   */
  needsYou?: (item: Item) => Readonly<{ unopened: boolean }> | null;
  /** Where the item lives ("payments-api"): the table's Where column. */
  where?: (item: Item) => ReactNode;
  /**
   * The list row's second line, where there is room for who as well as where ("payments-api #2481 · Mara
   * Oduya"). Defaults to `where`. `layout.fieldColumns` says whether the row also draws its `listColumn`
   * fields as columns; when it doesn't (a phone), the byline is where those facts go. The optional
   * `layout.shownColumnKeys` carries the keys actually drawn after the person's choice and the width fit.
   * `layout.hiddenColumnKeys` keeps explicitly hidden facts out of wide bylines. A phone's summary ignores that choice.
   */
  byline?: (item: Item, layout?: CollectionBylineLayout) => ReactNode;
  /**
   * Give focusable byline facts their own target beside the row's primary press target. Custom byline
   * containers pass pointers through, and their controls opt back in.
   */
  bylineHasControls?: boolean;
  /**
   * The state word that leads the list row's second line ("• Failed · fix(api) · Ana"), when it speaks: a phone row
   * has no State column, so its name keeps line 1 whole and the state leads line 2 (DESIGN "Phones recompose").
   * The anatomy returns null where its State column says it. The Collection draws it before the byline, one line.
   */
  bylineLead?: (item: Item, layout?: CollectionBylineLayout) => ReactNode;
  /** The one loud fact. */
  reason?: (item: Item) => ReactNode;
  /**
   * The list row's one trailing fact when it has no `reason` ("Overdue", "Codex needs you"): where the table spreads
   * an item's facts across its field columns, the list row has room for one, chosen by the caller. The table and
   * cards never draw it.
   */
  listFact?: (item: Item) => ReactNode;
  /** An optional third line beneath the list byline, in ordinary list rows. */
  listDetail?: (item: Item) => string | null;
  signal?: (item: Item) => ReactNode;
  agent?: (item: Item) => ReactNode;
  /** Tabular age ("18m"). */
  age?: (item: Item) => string | null;
  /**
   * The title line's end-aligned meta (a where-summary, "In your library ✓"): tabular, never truncated; the title
   * gives way first, and when the two cannot share the line (`resolveHappierRowTitleMetaPlacement`) the meta wraps
   * under the title, end-aligned. The table draws it as an end-aligned column titled `columnTitles.titleMeta`.
   */
  titleMeta?: (item: Item, layout?: CollectionBylineLayout) => ReactNode;
  /**
   * Where a two-line list row draws its `titleMeta`: `title` (the default) at the title line's end; `row` as the
   * row's own end column, centred on both lines, the way the table draws its column (a service's port beside its
   * name and what it is). Catalog and single-line rows keep it on their one title line.
   */
  titleMetaAlign?: 'title' | 'row';
  /**
   * Names a row-aligned `titleMeta` column (`titleMetaAlign: 'row'`) at the end of each titled group heading's name
   * line, over the column, while the list rows draw it (no field columns): a column of figures is never unlabelled
   * (a phone's machine meters under "CPU  Memory  Disk", the popover's caption anatomy).
   */
  titleMetaCaption?: ReactNode;
  fields?: readonly CollectionField<Item>[];
  /**
   * The row's in-place expansion, drawn beneath it the row's whole width: in the table from Space or More ("Peek"),
   * and on a resting list (a page list, a phone) when the row's own control opens it through the model
   * (`model.actions.toggleExpanded`). Its width is the row's, never its content's, so what it holds wraps inside it.
   * `null` for a row with nothing to expand.
   */
  peek?: (item: Item) => ReactNode;
  /**
   * The item itself at static props (a document's first lines, a board's columns), drawn as a grid card's preview
   * band above its title. Grid only; every card in the grid reserves the band, so rows stay equal. Pure: no
   * subscriptions or requests.
   */
  preview?: (item: Item) => ReactNode;
  /**
   * The preview band's width ÷ height, for a preview that is a picture with its own proportions (a theme's window).
   * Without it the band keeps a default-width card's height and a narrower card shows a shorter band.
   */
  previewAspectRatio?: number;
  /**
   * What the item is for, in a sentence. Its declaration selects catalog rows unless `rowRole` opts out;
   * catalog line 2 leads with `reason`, then this description. Narrow catalog rows pass their layout;
   * other presentations omit it. Facts and the full description remain available to cards and detail.
   */
  description?: (item: Item, layout?: Readonly<{ narrow: boolean }>) => string | null;
  /**
   * How many lines a list row's description may take where a narrow row lets it wrap (a one-column directory, the
   * resting phone list): two by default; `1` keeps every row of the catalog one height at every width, where the item's
   * page holds the rest of what it does (Workflows' Built-in, owner 2026-12-01).
   */
  descriptionLines?: 1 | 2;
  /**
   * A card's independent header action (Install, Manage, a switch); in a list at rest, the row's trailing
   * action (catalog rows retain it beside an open detail). It is its own press and focus target beside the
   * card's or row's, never inside it, and never opens the item.
   */
  action?: (item: Item) => ReactNode;
  /** End padding inside a directory action's own box. Collection aligns the visible content to the section edge. */
  actionContentEndInset?: (item: Item) => number;
  /** The composed row name ("Pull request #2481, Review requested"). */
  accessibilityLabel: (item: Item) => string;
  accessibilityHint?: (item: Item) => string | undefined;
  testID?: (item: Item) => string;
  /**
   * The title column's narrowest readable width at normal text size, for a table whose titles are short codes
   * (a size, a version) so its comparison columns are not dropped for room the titles never use. Omitted, a title
   * keeps the room a sentence needs. A page list's end columns (`listColumn`) also give way before its title
   * narrows below it.
   */
  titleMinWidth?: number;
  /**
   * `scroll`: a data grid (a query result). Every column stays at every width the table stands at: the title is a
   * column like the others, at `titleMinWidth` (its first column's width, never the room left over), the room left
   * beyond the columns is shared among them, and columns wider than the table scroll sideways together with their
   * header while the footer stays put. Beside an open detail the rows keep their columns rather than becoming list
   * rows. Omitted: columns drop by priority as the table narrows and the title takes the rest.
   */
  columnsOverflow?: 'scroll';
  /**
   * `content`: in a page-scrolled table without a detail, a row whose cells need more than one line grows to them, and the
   * one-line rows keep the table's pitch. A `columnsOverflow: 'scroll'` grid there always does. Omitted, every row is one line.
   */
  tableRowHeight?: 'content';
  /**
   * A data grid's first column drawn like its fields (`columnsOverflow: 'scroll'`, where the title is a column like
   * the others): the table's title cell renders this value at the field's alignment instead of the record-name label.
   * The list row and the accessible name still read `title`.
   */
  titleCell?: Readonly<{ render: (item: Item) => ReactNode; align?: 'start' | 'end' }>;
  /** Column titles for the table header, one per slot the anatomy declares. */
  columnTitles: Readonly<{ title: string; where?: string; reason?: string; signal?: string; agent?: string; age?: string; titleMeta?: string }>;
  /** The title column's second header line (`CollectionField.subtitle`). */
  titleSubtitle?: string;
}>;

/**
 * The glyph's corner mark: an icon, live dot, or contributed mark drawn at the supplied owner slot size; `tone` inks the mark and rings its
 * plate (none: the quiet border). The Collection draws and sizes it, so every badge in a list is one size.
 */
export type CollectionGlyphBadge = Readonly<
  { icon: IconName; tone?: HappierTone } | { live: true; tone?: HappierTone } | { mark: (pixelSize: number) => ReactNode; tone?: HappierTone }
>;

/** A group header's one action. */
/**
 * A group header's one action: a quiet link by default ("See all"); `operation` when it changes something
 * ("Clean up 3 · 1.4 GB"), drawn as a small bordered button.
 */
export type CollectionGroupAction = Readonly<{ label: string; onPress: () => void; kind?: 'link' | 'operation' }>;

/** The table's sort: the active field or named order; the caller orders the items. */
export type CollectionSort = Readonly<{
  key: string;
  direction: 'ascending' | 'descending';
  /** Named orders offered by the title column's menu, only in table geometry. */
  orders?: readonly Readonly<{ key: string; label: string }>[];
  /** Named orders that a non-title column may expose through the same order owner. */
  orderColumns?: Readonly<Record<string, readonly string[]>>;
  /**
   * Omitted, the order is shown, not offered: its column's title carries the arrow in ink and nothing in the header is a
   * control. The table's own `accessibilityLabel` then says the order.
   */
  onChange?: (key: string) => void;
}>;

/**
 * A totals row after the last group ("Happier in total"): its title in the title column and `cells[field.key]`
 * under each field column. Not a row of the collection: never focused, selected or opened.
 */
export type CollectionSummaryRow = Readonly<{
  key: string;
  title: ReactNode;
  cells?: Readonly<Record<string, ReactNode>>;
  testID?: string;
}>;

/** A row's own controls, beside the row's press target (the grid's sibling cell). */
type CollectionRowActionItems = readonly Omit<NonNullable<ItemProps['secondaryActions']>[number], 'icon'>[];

/**
 * Keep the secondary-action callback and its items one discriminated capability. List.Item
 * intentionally rejects a half-configured overflow menu; Collection must preserve that owner
 * contract instead of widening the props and relying on a runtime conjunction at the call site.
 */
export type CollectionRowActions = Readonly<{
  accessory?: ReactNode;
  accessoryWraps?: boolean;
  /**
   * A list row's accessory is a block of controls: it stands under the whole row at every width, from the row's text
   * to its end, so the row keeps its own line for its name, its values and its `⋯`.
   */
  accessoryBelow?: boolean;
  busy?: boolean;
}> & (
  | Readonly<{
      secondaryActions: CollectionRowActionItems;
      secondaryActionAccessibilityLabel?: string;
      secondaryActionsSheet?: ItemProps['secondaryActionsSheet'];
      onSecondaryAction: (id: string, selection?: PluginUiMenuSelection) => void;
    }>
  | Readonly<{
      secondaryActions?: undefined;
      secondaryActionAccessibilityLabel?: never;
      secondaryActionsSheet?: never;
      onSecondaryAction?: undefined;
    }>
);

/**
 * The selected item's identity and actions, rendered by the host's details header: its title, the line under it,
 * the item's own mark beside the title (no tile) and a mark leading the line (where it comes from).
 */
export type CollectionDetailHeader = Readonly<{
  title: string;
  /**
   * The line under the title. Separate facts (where it lives, who opened it, its branches) go as segments: the
   * header joins them and wraps whole facts, never inside one. A fact with `onPress` leads to the thing it names.
   */
  subtitle?: string | readonly PluginUiDetailFact[];
  /**
   * Where the item lives, outermost first, drawn as a breadcrumb above the title in the details pane's band
   * (["tidewater/checkout-web", "#2476"]). Its own place: never the page's title, never the item's name.
   */
  breadcrumb?: readonly string[];
  leading?: ReactNode;
  subtitleLeading?: ReactNode;
  /** Why the item asks for the reader: one word with its dot, leading the line before `subtitleLeading`. */
  subtitleAttention?: PluginUiDetailAttentionFact;
  /**
   * `crumb`: the title is the last crumb after `leading` (a draft's "[mark] Happier tasks ▾ › New task"), drawn in the
   * band at the line's size in secondary ink, so the item's own first field can be the page's title. Default `title`.
   */
  titlePresentation?: PluginUiDetailTitlePresentation;
  actions?: ReactNode;
}>;

/**
 * What the Collection hands a `header` render to place in the caller's own row (lab `cbar`: the title, the
 * search with its tokens, then the page's trailing controls).
 */
export type CollectionHeaderSlots = Readonly<{
  /**
   * The page's name (`title`) as the row's heading, to lead it; `null` without `title`, or where the host's
   * navigation already shows the page title (a phone's header), so the page never says its name twice.
   */
  title: ReactNode;
  /**
   * The search field at the toolbar's bounded width; `null` without `search`. The narrowings in force are not part
   * of it: the Collection says them on one line under the header itself, so no header render can leave them out.
   */
  search: ReactNode;
  /**
   * The touch-sized control that enters and leaves multi-selection ("Select" / "Done"); `null` when the
   * Collection cannot select. A header render that receives it places it in its row: the Collection then draws no
   * row of its own for it.
   */
  selection: ReactNode;
  /**
   * What the host keeps beside a page's title (the machine the page runs on). Placed in the row, it joins that row
   * and the host draws no separate band for it; left out, the host keeps its band. `null` outside a host page.
   */
  pageActions: ReactNode;
}>;

export type CollectionDetailRenderContext = Readonly<{
  /** The host already draws the identity band; the detail keeps only its body facts. */
  headerHosted: boolean;
  /**
   * The detail is the page (a phone, or side panes turned off): it fills the Collection's region instead of sitting
   * beside the list or in the host's details pane. Pin the detail's one primary then, by ending its own full-height
   * column with `DetailsPaneFooter`; beside the page keep that primary in the details header's `actions`.
   */
  pushed: boolean;
}>;

/** Controlled local choice; changing it never opens the model's detail. */
export type CollectionSingleChoice<Item> = Omit<ListSingleChoiceCapabilityProps<Item>, 'isItemSelectable' | 'unavailableReason'> & Readonly<{
  isItemSelectable?: (item: Item) => boolean;
  unavailableReason?: (item: Item) => string | null;
}>;

/** A visible field in a keyed table row. A null column key identifies the title column. */
export type CollectionTableCell = Readonly<{ rowKey: HappierCollectionKey; columnKey: string | null }>;
export type CollectionTableColumnResize = Readonly<{ columnKey: string | null; width: number }>;

export type CollectionProps<Item> = HappierCollectionRailSizingProps & Readonly<{
  labels?: Readonly<{ resize: string; resizeHint?: string; resizeValue?: (px: number) => string }>;
  model: HappierCollectionModel<Item>;
  anatomy: CollectionAnatomy<Item>;
  accessibilityLabel: string;
  /**
   * The page's name, when this Collection is the page (a work page such as PRs & Issues). A header render
   * receives it as `slots.title` and leads its row with it.
   */
  title?: string;
  /**
   * `section`: `title` names one section of a page (a database Overview's Tables), not the page. A phone's
   * navigation names the page, so the section keeps its heading there and never becomes the page's large title.
   */
  titleKind?: 'page' | 'section';
  /**
   * How the Collection rests; `table` becomes the list beside a detail and on narrow screens. `board`, `grid` and
   * `flow` open the detail in the page's details pane (pushed where there is none). The caller owns the
   * choice (and remembers it); switching keeps the model, the open item and its mounted detail.
   */
  presentation?: HappierCollectionPresentation;
  /**
   * An explicit domain projection; omitted keeps the responsive column pager. `stackedFlat` is `stacked` on a phone:
   * the same items without a card each, under hairlines, on the page's own edge.
   */
  boardLayout?: 'columns' | 'stacked' | 'stackedFlat';
  /** Map placement, dependencies and controls for `presentation: 'flow'`. Node ids are the Collection's item keys. */
  flow?: CollectionFlowOptions<Item>;
  detail?: HappierCollectionDetailContainer;
  /**
   * A logical automatic landing previews only beside the list in the page, never as a narrow push and never in the
   * app's details pane: that pane narrows the page that chose the landing, which would close and reopen it in a loop.
   * Explicit opens remain open on resize.
   */
  detailOpenIntent?: 'explicit' | 'landing';
  /**
   * Offer the person the Columns choice for this table kind: the host's Columns menu shows, hides and orders the
   * anatomy's fields (the title stays first), and the Collection draws that choice. Omitted: the declared default.
   * Fixed for the mounted Collection.
   */
  columns?: CollectionColumnsBinding;
  /**
   * The chosen fields the measured width admits, in order, each time that changes: the Columns menu marks a chosen
   * column that doesn't fit as too narrow. `null` while the rows draw no columns at all (a narrow page list, a
   * phone), where there is nothing for a Columns menu to arrange. `emptyFieldKeys` names the admitted default columns
   * that stand aside because no loaded row has a value, so the menu can say so instead of blaming the width.
   */
  onColumnsFit?: (fieldKeys: readonly string[] | null, emptyFieldKeys: readonly string[]) => void;
  /** Keep a page List's fitted field columns and omit their header row. */
  hideListColumnHeader?: boolean;
  /** The one detail component, in every container. */
  renderDetail?: (key: HappierCollectionKey, context: CollectionDetailRenderContext) => ReactNode;
  /**
   * The open item's identity and actions for the host's details header band. The host supplies Close.
   * The in-page split leads with the same identity and Close; pushed, the detail leads with the way back and this band.
   * Given it, the Collection
   * also owns the detail body's edge in every container: plain content stands on the title's edge, and sheets, page
   * states and a `PageHeader` inside keep their own edges. Without it the detail draws its own edge.
   */
  detailHeader?: (key: HappierCollectionKey) => CollectionDetailHeader;
  /**
   * Subscribe to the selected header below the Collection container. Supply a stable hook for the mount;
   * a null key means the pane is closed. Existing detailHeader renderers remain valid without this hook.
   */
  useDetailHeader?: (key: HappierCollectionKey | null) => CollectionDetailHeader | undefined;
  /**
   * The list a pushed detail returns to, by name, when the Collection carries no `title` ("‹ Traces"): the pushed
   * band's way back says where it goes instead of a bare Back glyph beside the page's own (lab dbCapture-tracep).
   */
  detailBackLabel?: string;
  /** Pane minima (the caller's readable measures at the reader's text size) and the split preference. */
  minListWidth: number;
  minDetailWidth: number;
  preferredListRatio: number;
  /**
   * The narrowest card at normal text size: the grid's columns follow the measured width, and a board's columns keep
   * at least this card (with its insets), scrolling sideways rather than squeezing it.
   */
  minCardWidth?: number;
  /**
   * A grid whose width holds only one column: `stack` (default) puts each group's cards one under the other;
   * `page` keeps each group in one row that pages sideways, a card at `minCardWidth` with the next card's edge
   * showing (a phone shelf, lab store `st-hscroll`). Wider grids are unchanged.
   */
  narrowGrid?: 'stack' | 'page';
  /**
   * One action at the end of a group's header ("See all" on a shelf the caller shortened, "All results" on the one
   * it focused), by group key; `null` where the group has none. Drawn on grid shelves and on list and table groups.
   */
  groupAction?: (groupKey: string) => CollectionGroupAction | null;
  /** Extra room from a fitted preview, per titled group. The Collection bounds it to its spacing rhythm. */
  groupGapPx?: number;
  /**
   * The list is the body of a titled section, so in a page-scrolled list its groups keep the list's own group rhythm
   * instead of reading as further sections of the page.
   */
  withinSection?: boolean;
  /**
   * Groups drawn as their band alone in the list and table, by group key: the title, the count of the rows it
   * holds and what they share ("Done 6 · This week"), with the rows put away (not drawn, not focusable). The
   * caller owns which groups are collapsed and offers the way to open one, usually the group's `groupAction`.
   */
  collapsedGroups?: ReadonlySet<string>;
  /** Sortable field titles in the table (`CollectionField.sortable`); the Collection never reorders. */
  sort?: CollectionSort;
  /** The author holds the selected cell and owns what an edit request does. */
  tableCells?: Readonly<{
    selected: CollectionTableCell | null;
    onSelect: (cell: CollectionTableCell) => void;
    onEdit?: (cell: CollectionTableCell) => boolean;
  }>;
  /** Opt-in widths in unscaled pixels for a horizontally scrolling table. */
  tableColumnSizing?: Readonly<{
    widths: ReadonlyMap<string | null, number>;
    onResizeEnd: (intent: CollectionTableColumnResize) => void;
    renderHandle?: (input: CollectionTableColumnResize & Readonly<{
      minWidth: number;
      resizeEnd(width: number): void;
    }>) => ReactNode;
  }>;
  /** Totals rows after the last group, aligned under the field columns (two columns in the list). */
  summaryRows?: readonly CollectionSummaryRow[];
  /**
   * What stands right above a page table's sheet, so the pause before it replaces space rather than adding to it: the
   * page's purpose line (`purpose`: the sheet is the page's first group and keeps the group pause) or a count or filter
   * line (`line`: the table stays close to it). Omitted, nothing is added: a toolbar keeps its table close, and a header
   * that ends in a section brings that section's own space.
   */
  sheetAfter?: 'purpose' | 'line';
  /**
   * `page`: the `header`, items and `footer` share one page scroller and one reading and focus order.
   * Grids and catalog directories use the page's scroll tracker for windowing when the host supplies it.
   * `collection` (default): the rows scroll inside the Collection, virtualized, under a fixed header.
   * `page-virtualized`: a table (including its responsive list), a catalog directory (a list of catalog rows, in its
   * row-major columns) or a list with sheet sections or responsive branches windows in a positioned containing page.
   */
  scroll?: 'collection' | 'page' | 'page-virtualized';
  /** Platform adapter for collection-scrolling Lists; page modes retain the containing page's scroll owner. */
  virtualizer?: CollectionVirtualizer;
  /**
   * The items are still arriving: the table and list hold their row geometry with skeleton rows that fill the
   * view, and a grid with skeleton cards (the last known count). `empty` is shown only once loading is over.
   */
  loading?: boolean;
  /**
   * How many rows the reading list is known to hold (a folder's child count), so its loading rows reserve that
   * much; without it a page-scrolling list reserves a short run (lab `rp` ST 1) and a bounded one fills its view.
   * A grid reads it as rows of cards (a shelf that shows one row reserves one row).
   */
  loadingRows?: number;
  /**
   * A row's controls. Called as a hook inside each row, so it must be one stable module-level hook; it may read
   * the caller's own context.
   */
  useRowActions?: (item: Item) => CollectionRowActions;
  /**
   * Show each row's `⋯` at rest, on every pointer, in the row's own trailing cell. By default a row's actions wait for
   * the pointer, focus or a long press, because a `⋯` on every row of a long list is noise. Set it for a short list of
   * records people act on from where they stand (a storage view's files): there the hover-only column reads as a gap.
   */
  rowActionsAtRest?: boolean;
  /**
   * Subscribe to this row's current facts at the row boundary. The stable hook must return the same key;
   * membership, grouping and order remain the model's responsibility, rather than a second row inventory.
   */
  useRowItem?: (item: Item) => Item;
  selection?: Readonly<{
    onFocusedKeyChange?: (key: HappierCollectionKey) => void;
    focusRequest?: Readonly<{ key: string }>;
    isItemActivatable?: (item: Item) => boolean;
  }> & (
    | Readonly<{ single: CollectionSingleChoice<Item>; multiple?: never }>
    | Readonly<{ single?: never; multiple?: Readonly<{
      store: ListMultiSelectionCapabilityProps['store'];
      isItemSelectable?: (item: Item) => boolean;
      retainedSelectionKeys?: readonly string[];
    }> }>
  );
  /**
   * This Collection is the page, under host tabs that already carry its name (a Project's plugin page), so it draws
   * no title of its own. Its toolbar still opens with the pane header's top space instead of touching the tabs.
   */
  pageRoot?: boolean;
  /**
   * Optional canonical page-column width role (`HAPPIER_PAGE_METRICS.columnMaxWidthPx`: `reading` 704, `wide` 944,
   * `dashboard` 1232). Bounds both the Collection header and its list/table stage to that centered measure.
   */
  pageColumn?: keyof typeof HAPPIER_PAGE_METRICS.columnMaxWidthPx;
  /** The List's search field; the model owns what matches. `conditions` is the list's filter, said as tokens under it. */
  search?: Readonly<{
    label: string;
    value: string;
    onValueChange: (value: string) => void;
    onComposingValueChange?: (value: string | null) => void;
    placeholder?: string;
    conditions?: CollectionFilter;
    /**
     * Placed by a `header` render: `fill` takes the whole width the render gives it (a dialog's tools row, where
     * the search is the row's last, growing field) instead of the toolbar's bounded width. `fixed` holds the narrowest
     * readable width on a wide row, so the controls after it stay put when a page swaps lenses whose narrowing
     * controls differ (Actions: Runs and Workflows).
     */
    width?: 'bounded' | 'fill' | 'fixed';
    testID?: string;
  }>;
  /**
   * The page's add ("New task"): on the web the `C` key runs it while focus is inside the Collection and not in a
   * field, and a desktop table's key line names it (`hint`, lowercase: "new task"). The visible control stays the
   * caller's (the toolbar's primary); this is only its key.
   */
  create?: Readonly<{ hint: string; onPress: () => unknown }>;
  empty?: ReactNode;
  /**
   * What the page says beneath rows it still shows: an empty answer below rows that stand outside the reader's
   * narrowing (the pins a filter leaves), so a narrowed list never ends in a blank canvas. It scrolls with the rows
   * and is never a row a reader moves through.
   */
  afterRows?: ReactNode;
  /**
   * The page's own chrome above the Collection (a toolbar, notices), across both panes. It sits inside the
   * Collection's layout, so it reads the measured mode (`useHappierCollectionLayout`) like everything else inside.
   * A `grid` scrolls it with the cards (a page of cards reads as one page); the other views keep it fixed.
   * As a render it receives the Collection's own controls (`CollectionHeaderSlots`) to place in its row: the
   * search then leaves the list pane and stands where the render puts it, at a bounded width.
   */
  header?: ReactNode | ((slots: CollectionHeaderSlots) => ReactNode);
  /**
   * The header stands on the page's text edge, and the conditions in force under it with it: for a list under its
   * section's title. Omitted, the header takes the list's whole width and places its own content.
   */
  headerInset?: true;
  /**
   * `across` (default): the header spans both panes. `list`: it stands over the list pane only, so the details beside
   * the list start at the top (a catalog dialog: its search and source lead their own list, lab `m:mcp`).
   */
  headerPlacement?: 'across' | 'list';
  /** Content below the rows (a bulk bar): fixed, except in a `grid`, where it scrolls with the cards. */
  footer?: ReactNode;
  /**
   * The window-honesty line ("12 loaded · Azure DevOps has more"), one fact per part; continuations come from the
   * model window.
   */
  windowStatement?: string | readonly string[];
  testID?: string;
  listTestID?: string;
  detailTestID?: string;
}>;

type CollectionCell<Item> =
  | Readonly<{ kind: 'item'; key: string; item: Item; beforeBand: boolean; beforePeek: boolean }>
  | Readonly<{ kind: 'peek'; key: string; itemKey: string; item: Item }>
  /** An empty group's one quiet line (`HappierCollectionGroup.emptyStatement`): a row-sized note, never a focus stop. */
  | Readonly<{ kind: 'statement'; key: string; text: string; item?: undefined }>
  /** The caller's `afterRows`: one cell after the last group, scrolling with the rows, never a focus stop. */
  | Readonly<{ kind: 'after'; key: string; content: ReactNode; item?: undefined }>
  /**
   * A declared group kept while the first window loads (`retainEmpty`): its loading rows stand under its own heading,
   * so the rows land where they stood and the heading never arrives with them. Never a focus stop.
   */
  | Readonly<{ kind: 'loading'; key: string; rows: number; item?: undefined }>;

/** Table geometry, at normal text size. */
const TABLE = Object.freeze({
  /**
   * A row's leading inset: the row's own padding inside its fill, so with the fill on the column's gutter its glyph,
   * the group headings and the first header label stand on the column's text edge (owner 2026-12-01, lab polish-1130
   * D12/D16: fill 8, text 20).
   */
  insetStart: HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset,
  /** Where a row's trailing facts and the table's foot end, from the list's end edge. */
  insetTrailing: 20,
  /** The row's trailing content ends as far inside its fill as it starts, so the fill bleeds evenly past both ends. */
  insetEnd: HAPPIER_COLLECTION_LIST_METRICS.contentInset - HAPPIER_COLLECTION_LIST_METRICS.rowInset,
  /** The row's leading glyph box and its gap to the title: the column rows' own, so every list leads alike. */
  glyphBox: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphBox,
  /** The glyph drawn in that box: an `Icon` or `BrandMark` there steps to it, so it never overruns the box into the title. */
  glyph: HAPPIER_COLLECTION_LIST_METRICS.rowGlyph,
  glyphGap: HAPPIER_COLLECTION_LIST_METRICS.rowGlyphGap,
  gap: 12,
  /** One nesting level, and the disclosure's own slot before the glyph: the shared disclosure box. */
  treeIndent: HAPPIER_DISCLOSURE_CHEVRON_METRICS.boxPx,
  titleMinWidth: 240,
  headerHeight: 32,
  /** A second header line shares the bar's padding rather than adding a full line height. */
  headerSubtitleOverlap: 4,
  footerHeight: 34,
  /** The glyph's corner badge: its plate, how far it hangs past the glyph, and the surface ring cutting it out. */
  glyphBadge: 15,
  glyphBadgeMark: 10,
  glyphBadgeOverhang: 6,
  glyphBadgeCutout: 1.5,
});

const SLOT_COLUMNS = Object.freeze({
  where: { minWidth: 150, priority: 4, maxWidth: 224 },
  reason: { minWidth: 172, priority: 5 },
  // Failing checks are the row's call to act; the agent is also on the row's glyph, so it gives way first.
  signal: { minWidth: 124, priority: 3 },
  agent: { minWidth: 150, priority: 2 },
  age: { minWidth: 46, priority: 6, align: 'end' as const },
  titleMeta: { minWidth: 120, priority: 7, align: 'end' as const },
});
type SlotKey = keyof typeof SLOT_COLUMNS;
const SLOT_KEYS: readonly SlotKey[] = ['where', 'reason', 'signal', 'agent', 'titleMeta', 'age'];
const TRAILING_SLOT_KEYS: ReadonlySet<string> = new Set<SlotKey>(['titleMeta', 'age']);

type ResolvedColumn<Item> = HappierCollectionTableColumn & Readonly<{
  visibleOnly?: boolean;
  sizing?: Readonly<{ width: number; minWidth: number; committedWidth: number }>;
  title: string;
  /** The header's second line (`CollectionField.subtitle`). */
  subtitle?: string;
  /** The header's arrow (`CollectionField.reference`). */
  reference?: true;
  /**
   * A data grid's column after the first: it opens with a second gap (inside its width), so an end-aligned figure and
   * the next column's start-aligned text never read as one value ("4,900 EUR").
   */
  gutter?: true;
  align: 'start' | 'end';
  render: ((item: Item) => ReactNode) | null;
  /** The field key a sortable column sorts by, and the key its summary cell is read under. */
  fieldKey: string | null;
  sortable: boolean;
  sortHelp?: string;
  /** A field's `spanRest`: the cell takes the width of every following column for that item. */
  spanRest?: (item: Item) => boolean;
  /** A field's `control`: the cell takes its own presses beside the row's press target. */
  control?: true;
  /** A field's `age`: as the last column it gives way to the row's `⋯`, like the age slot. */
  age?: true;
}>;

/** A nested row's leading slot: its indent and disclosure. */
type TreeLeading = Readonly<{ width: number; content: ReactNode }>;

/** What a row reads of the tree: the model's nodes and open parents. */
type CollectionTreeStage = Readonly<{
  showRows: boolean;
  nodes: HappierCollectionTree;
  openBranches: ReadonlySet<HappierCollectionKey>;
  setBranchOpen: (key: HappierCollectionKey, open: boolean) => void;
}>;

type CollectionTransition =
  | Readonly<{
      kind: 'travel' | 'fade';
      anchorKey: HappierCollectionKey;
      plan: HappierCollectionTransitionPlan;
    }>;

type CollectionView = Readonly<{
  composition: HappierCollectionComposition;
  transition: CollectionTransition | null;
  scrollRequest: Readonly<{ offset: number }> | null;
}>;

type HostCollectionAnatomy<Item> = CollectionAnatomy<Item> & Readonly<{
  /** Override the visual indent for a host tree row. Its nesting and accessibility level still follow parentKey. */
  treeLevel?: (item: Item) => number;
  /** What stands on the corner of a row's picture (`glyphPicture`) while several are chosen. */
  pictureMark?: (item: Item) => ReactNode;
}>;

type CollectionStage<Item> = Readonly<{
  composition: HappierCollectionComposition;
  geometry: 'table' | 'list';
  transition: CollectionTransition | null;
  progress: HappierCollectionMotionValue;
  metrics: RowMetrics;
  anatomy: HostCollectionAnatomy<Item>;
  rowRole: HappierCollectionRowRole;
  listHasLeading: boolean;
  /**
   * The two model facts a row reads. Never the model itself: it is a new object on every Collection render
   * (focus, the open item), and every mounted row reads the stage, so carrying it re-rendered them all.
   */
  useExpanded: HappierCollectionModel<Item>['useExpanded'];
  toggleExpanded: (key: HappierCollectionKey) => void;
  /** The tree, while the table presentation nests (`model.tree`); rows lead with its slot in every geometry. */
  tree: CollectionTreeStage | null;
  /**
   * The list is the resting view (a phone, a narrow page) and no row travels to or from a table: titles may
   * take two lines and rows size to them. Beside a detail rows keep the exact height the travel plans with.
   */
  wrapTitles: boolean;
  growTableRows: boolean;
  discloseDetail?: (item: Item) => boolean;
  /**
   * A resting list on a narrow stage (a phone): a row's wrapping accessory (`accessoryWraps`) moves under its title,
   * on the text column, and its `⋯` keeps the title line's end.
   */
  narrowRows: boolean;
  /** The `listColumn` fields a page-section list row draws as its end columns (none on a narrow stage). */
  listColumns: readonly CollectionField<Item>[];
  bylineLayout: CollectionBylineLayout;
  /** The resting list stands on an inset (`restingRows` `ruled`/`air-page`): the row inset at both ends, else null. */
  ruledInsetPx: number | null;
  /** The resting list is ruled (`restingRows` `ruled`): its rows draw the hairline. */
  restingRuled: boolean;
  restingTextInsetPx: number;
  restingStyles: ReturnType<typeof restingListContentStyles>;
  pageSections: boolean;
  /** A page of catalog rows laid out as a directory: one row anatomy at every column count (a resize never remounts). */
  catalogDirectory: boolean;
  /** A directory row's facts: its fill reaching the page row's inset past the section's text edges (else null). */
  directoryRow: HappierCollectionTableRowFacts | null;
  useRowActions: ((item: Item) => CollectionRowActions) | undefined;
  /** A table row reports its own control's laid-out width, so the header keeps that slot after its last title. */
  reportAccessoryWidth: (width: number) => void;
  /** The widest control a table row has laid out (0 until one does); every table row holds that slot after its cells. */
  tableAccessorySlotPx: number;
  /** The rows end in a figure that stays beside their `⋯` (not an age): their `⋯` stands in its own cell after it. */
  trailingValueStays: boolean;
  onColumnFocus: (key: string, focused: boolean) => void;
  tableRuleStartPx: number;
  /** The Collection's own test id, which a kept group's loading rows name themselves by (`<id>:skeleton-row`). */
  collectionTestID: string | undefined;
  useRowItem: ((item: Item) => Item) | undefined;
  expandable: boolean;
  /** On a page section's sheet: the rows that draw the sheet's hairline below them (every row but a group's last). */
  dividedKeys: ReadonlySet<string> | null;
  onPeekHeight: (key: string, height: number) => void;
  onPeekSettled: (key: string, expanded: boolean) => void;
}>;

type RowMetrics = Readonly<{
  metaLine: number;
  /** Cell heights (each includes the row press target's 1 pt border, top and bottom). */
  tableRow: number;
  tableTextStyle: HappierPortableStyle;
  listRow: number;
  groupHeader: number;
  titleRole: HappierTypeRole;
}>;

const NO_TRACKS: HappierCollectionMotionTracks = Object.freeze({});
/** The gap between a list row's lines. */
const LIST_LINE_GAP = 4;
/**
 * The shared row pitches (`HAPPIER_COLLECTION_ROW_METRICS.height`) less the lines they hold at normal text size: a
 * table row is the one-line pitch, a two-line list row (title, then its facts) the two-line pitch, and each grows
 * only with the reader's text (lab polish-1130 "Round 2 · rhythm": 32 and 52; UI refinements 2026-12-01 21:55Z).
 * Both include the row press target's 1 pt border, top and bottom.
 */
const TABLE_ROW_AIR = HAPPIER_COLLECTION_ROW_METRICS.height.compact - resolveHappierTypeScale('label', Platform.OS).lineHeight;
const LIST_ROW_AIR = HAPPIER_COLLECTION_ROW_METRICS.height.comfortable - resolveHappierTypeScale('label', Platform.OS).lineHeight
  - LIST_LINE_GAP - resolveHappierTypeScale('meta', Platform.OS).lineHeight;
/** The two-line list row's air above and below its lines, inside its 1 pt press border. */
const LIST_ROW_PADDING_Y = (LIST_ROW_AIR - 2) / 2;
/** Air above and below a single-line list row's title, before the tight item floor (36) applies. */
const LIST_SINGLE_LINE_PADDING_Y = 6;
const CATALOG_ROW = HAPPIER_COLLECTION_LIST_METRICS.catalogRow;
/** A list row's title keeps this share of the table's title minimum before its title meta moves beneath it. */
const LIST_TITLE_MIN_SHARE = 0.5;
/** The narrowest a list row's title stays beside its meta or its end columns, at the reader's text size. */
function listTitleMinWidth(textScale: number): number {
  return TABLE.titleMinWidth * textScale * LIST_TITLE_MIN_SHARE;
}
/** The list row's action stands at the row's end inset, mirroring where its text starts. */
const LIST_ACTION_INSET = TABLE.insetTrailing - TABLE.insetEnd;
/**
 * A ruled resting list's row inset, at both ends: where a row action ends (its own margin and the accessory cell's
 * inset), so text, status, action and loading rows share one edge pair, the dialog's tools band above them. `ruled`:
 * the card's 24; `air-page`: the page gutter (the action's margin shrinks to keep the action on it).
 */
function ruledRowInset(theme: HappierUiTheme, restingRows: HappierCollectionRestingRows): number {
  return restingRows === 'air-page' ? theme.spacing.large : LIST_ACTION_INSET + theme.spacing.medium;
}
const listActionStyle: HappierPortableStyle = { marginRight: LIST_ACTION_INSET };
/**
 * Where a row's values end, from the row's own edge: on its resting end or, while its rows keep a control's slot, before
 * that slot (the press edge, the content's own end, the slot, then the gap the row draws after it). The totals and the
 * titles over the columns end there too: one sum, so none of them can drift from the figures (Processes at 390).
 */
function rowValueEndPx(restingEndPx: number, slotPx: number, slotGapPx: number = restingEndPx): number {
  return slotPx === 0 ? restingEndPx : 1 + TABLE.insetEnd + slotPx + slotGapPx;
}
/** The title meta: end-aligned, whole (it never shrinks; the title gives way). */
const metaCellStyle: HappierPortableStyle = { flexShrink: 0, alignItems: 'flex-end', marginLeft: HAPPIER_ROW_TITLE_META_GAP_PX };
/** A two-line row's meta as its own end column, centred on both lines (`titleMetaAlign: 'row'`). */
const rowMetaColumnStyle: HappierPortableStyle = { flexShrink: 0, alignSelf: 'center' };
const singleLineRowMetaColumnStyle: HappierPortableStyle = { width: 112, maxWidth: '35%', minWidth: 0 };
const NO_ROW_ACTIONS: CollectionRowActions = Object.freeze({});
/** The table's and the side list's rows are ruled; the resting list (a phone, a narrow page) parts its rows by air. */
const RULED_ROW: HappierCollectionTableRowFacts = Object.freeze({ hairline: true });
/** A ruled group's last row with another group's band under it: the band parts them. */
const RULED_ROW_BEFORE_BAND: HappierCollectionTableRowFacts = Object.freeze({ hairline: true, beforeBand: true });
/** A table row's trailing age and overflow share its content edge. */
const TABLE_ROW: HappierCollectionTableRowFacts = Object.freeze({ hairline: true, table: true, trailingInsetPx: TABLE.insetEnd + 1, ruleEndPx: TABLE.insetEnd });
const TABLE_ROW_BEFORE_BAND: HappierCollectionTableRowFacts = Object.freeze({ ...TABLE_ROW, beforeBand: true });
const RESTING_LIST_ROW: HappierCollectionTableRowFacts = Object.freeze({ hairline: false });
/** A list row beside the detail: space alone parts it from the next (owner 2026-12-01, lab polish-1130 D20). */
const SIDE_LIST_ROW: HappierCollectionTableRowFacts = Object.freeze({ hairline: true, listRule: null });
/** A catalog row beside the detail parts by air with an inset rounded fill (lab m:mcp), never a hairline. */
const CATALOG_SIDE_ROW: HappierCollectionTableRowFacts = Object.freeze({ hairline: true, insetFill: true });
/** The catalog side list's mark edge from the list's edge (lab m:mcp), its group headings on it. */
const CATALOG_SIDE_INSET = 20;
/** The catalog side row's content inset: its mark on the side list's edge, inside its inset fill. */
const catalogSideRowContentStyle: HappierPortableStyle = { paddingLeft: CATALOG_SIDE_INSET - 1 - HAPPIER_COLLECTION_LIST_METRICS.rowInset };
/** A page directory's row content inset, from the one catalog-directory edge rule (`resolveHappierCatalogDirectoryRowEdges`). */
const DIRECTORY_ROW_INSET = resolveHappierCatalogDirectoryRowEdges(0).contentInsetPx;
/** The directory row's content from its fill's leading edge (the row's 1 pt press edge is part of it). */
const catalogDirectoryRowContentStyle: HappierPortableStyle = { paddingLeft: DIRECTORY_ROW_INSET - 1 };
/** With no trailing control the content itself ends on the section's edge. */
const catalogDirectoryRowTrailingStyle: HappierPortableStyle = { ...catalogDirectoryRowContentStyle, paddingRight: DIRECTORY_ROW_INSET - 1 };
/** A directory row's list-row rule: from its text column (content inset, then its mark box and gap) to its fill's trailing edge. */
const DIRECTORY_ROW_RULE = Object.freeze({ marginStart: DIRECTORY_ROW_INSET + CATALOG_ROW.markBox + CATALOG_ROW.markGap, marginEnd: 0 });
const DIRECTORY_UNMARKED_ROW_RULE = Object.freeze({ marginStart: DIRECTORY_ROW_INSET, marginEnd: 0 });
const NO_CELLS: readonly never[] = Object.freeze([]);
const CollectionStageContext = createContext<CollectionStage<unknown> | null>(null);
/**
 * The table's fitted columns, apart from the stage: they follow the stage's width, which moves on every frame of an
 * animating host pane. Only drawn table cells read them (a table row, the travel's fading overlay), so a list beside
 * an open detail keeps its rows still while the width moves (DBW live profile: 20,335 renders opening a detail).
 */
const CollectionColumnsContext = createContext<readonly ResolvedColumn<unknown>[]>(NO_CELLS);

function useRowMetrics(described: boolean, catalog: boolean, singleLine: boolean, hasListDetail: boolean, groupGapPx = 0, pictureHeightPx = 0): RowMetrics {
  const theme = useHappierUiTheme();
  const typography = useOptionalHappierUiTypography();
  const { textScale } = useHappierUiAccessibility();
  return useMemo(() => {
    const text = resolveRowMetrics(described, catalog, singleLine, theme, typography, textScale, hasListDetail);
    const pictureRow = pictureHeightPx === 0 ? 0 : pictureHeightPx + PICTURE_ROW_AIR;
    const metrics = { ...text, tableRow: Math.max(text.tableRow, pictureRow), listRow: Math.max(text.listRow, pictureRow) };
    return groupGapPx > 0 ? { ...metrics, groupHeader: metrics.groupHeader + Math.min(groupGapPx, HAPPIER_SPACE_STEPS.s12) } : metrics;
  }, [catalog, described, groupGapPx, hasListDetail, pictureHeightPx, singleLine, textScale, theme, typography]);
}

/** Fit a framed Collection using exactly the rows and group bands the renderer reserves. */
export function useCollectionPreviewGeometry(singleLine: boolean) {
  const rows = useRowMetrics(false, false, singleLine, false);
  return useMemo(() => ({ ...rows, tableHeader: TABLE.headerHeight }), [rows]);
}

/**
 * A list row with nothing to say beneath its title. It is one line
 * (title, `titleSuffix`, `titleMeta`, age) on the dense row step, never a two-line row with an empty second line.
 */
function isSingleLineListAnatomy<Item>(anatomy: CollectionAnatomy<Item>): boolean {
  return anatomy.byline === undefined && anatomy.where === undefined && anatomy.reason === undefined
    && anatomy.listFact === undefined && anatomy.description === undefined && anatomy.listDetail === undefined;
}

function resolveRowMetrics(
  described: boolean,
  catalog: boolean,
  singleLine: boolean,
  theme: HappierUiTheme,
  typography: HappierUiTypography | null,
  textScale: number,
  hasListDetail = false,
): RowMetrics {
  const readLineMetrics = (role: 'label' | 'meta') => {
    const { fontSize, lineHeight } = resolveHappierTypeRoleStyle(role, theme, typography);
    return scaleTextStyleMetrics({ fontSize, lineHeight }, textScale);
  };
  const labelLine = readLineMetrics('label');
  const metaLine = readLineMetrics('meta');
  const title = Math.ceil(labelLine.lineHeight);
  const meta = Math.ceil(metaLine.lineHeight);
  const tableRow = title + TABLE_ROW_AIR;
  const labelBaseline = (tableRow - labelLine.lineHeight) / 2 + resolveHappierTypeLineMetrics(labelLine).baselinePx;
  const metaBaseline = (tableRow - metaLine.lineHeight) / 2 + resolveHappierTypeLineMetrics(metaLine).baselinePx;
  // Keep the label line where the row air centres it. Move only the owned meta text onto that baseline.
  const metaOffset = labelBaseline - metaBaseline;
  // A group heading's line: the group heading step (`HAPPIER_COLLECTION_LIST_TEXT.groupHeading`, the body role).
  const heading = readCollectionLineHeight('body', theme, typography, textScale);
  // A described anatomy's list row adds its description line (the row description role) between the two.
  const description = described ? readCollectionLineHeight('body', theme, typography, textScale) + LIST_LINE_GAP : 0;
  return {
    metaLine: meta,
    // One exact height per geometry and text-size bucket, never measured per row (COLLECTION.md §7).
    tableRow,
    tableTextStyle: { ...cellTextStyle, position: 'relative', top: Platform.OS === 'web' ? Math.round(metaOffset) : metaOffset },
    // A catalog row draws two lines (name, then status/description) and never a facts line: it keeps the catalog
    // floor and rhythm (HAPPIER_COLLECTION_LIST_METRICS.catalogRow) instead of reserving a third line.
    listRow: catalog
      ? Math.max(CATALOG_ROW.minHeight, title + (described ? CATALOG_ROW.rowGap + description - LIST_LINE_GAP : 0) + 2 * CATALOG_ROW.paddingVertical) + 2
      : singleLine
        // The dense one-line row (lab `rw` C): the tight item floor it draws on, growing only with the reader's text.
        ? Math.max(HAPPIER_ITEM_DENSITY_ROW_HEIGHT.tight, title + 2 * LIST_SINGLE_LINE_PADDING_Y + 2)
        : title + LIST_LINE_GAP + description + meta + (hasListDetail ? meta + LIST_LINE_GAP : 0) + LIST_ROW_AIR,
    // A group heading: the shared section-heading rhythm above and below its label line (UISYS c4c068ea970).
    groupHeader: HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx + heading + HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx,
    titleRole: 'label',
  };
}

type ColumnDecision<Item> = Readonly<{
  facts: ReadonlyMap<string, ColumnFacts<Item>>;
  hidden: ReadonlySet<string>;
}>;
const EMPTY_COLUMN_DECISION = { facts: new Map<never, never>(), hidden: new Set<string>() };

type ColumnFacts<Item> = Readonly<{
  sections: readonly HappierCollectionSection<Item>[];
  empty: boolean;
}>;

/** Resolve which declared columns can speak before fitting them to the viewport. */
function resolveColumns<Item>(
  anatomy: CollectionAnatomy<Item>,
  sections: readonly HappierCollectionSection<Item>[],
  pinned: ReadonlySet<string>,
  selectedField: string | null | undefined,
  focusedColumn: string | null,
  previous: ColumnDecision<Item>,
): ColumnDecision<Item> {
  const next = new Map<string, ColumnFacts<Item>>();
  const hasRows = sections.some(section => section.items.length > 0);
  function read(key: string, render: (item: Item) => ReactNode, field?: string) {
    if (field !== undefined && pinned.has(field)) return;
    const protectedColumn = key === focusedColumn || (field !== undefined && selectedField === field);
    const held = previous.facts.get(key);
    if (held !== undefined && (protectedColumn || held.sections === sections)) {
      next.set(key, held);
      return;
    }
    // A column focused before its first decision starts visible. Read it on release.
    if (!protectedColumn) {
      const empty = hasRows && !sections.some(section => section.items.some(item => !isEmptySlot(render(item))));
      next.set(key, { sections, empty });
    }
  }
  for (const field of anatomy.fields ?? []) {
    if (!field.visibleOnly) read(`field:${field.key}`, field.render, field.key);
  }
  for (const slot of SLOT_KEYS) {
    const render = anatomy[slot];
    if (render !== undefined) read(slot, render);
  }
  const hidden = new Set([...next].filter(([, facts]) => facts.empty).map(([key]) => key));
  // A new result can change facts without moving columns. Keep the layout identity for mounted rows.
  return { facts: next, hidden: hidden.size === previous.hidden.size && [...hidden].every(key => previous.hidden.has(key))
    ? previous.hidden : hidden };
}

function fitColumns<Item>(
  anatomy: CollectionAnatomy<Item>,
  hidden: ReadonlySet<string>,
  width: number,
  textScale: number,
  rowAccessoryWidth: number,
  leadingWidth: number,
  widths?: ReadonlyMap<string | null, number>,
  draftColumn?: CollectionTableColumnResize | null,
): readonly ResolvedColumn<Item>[] {
  const declared: ResolvedColumn<Item>[] = [{
    key: 'title',
    title: anatomy.columnTitles.title,
    ...(anatomy.titleSubtitle === undefined ? {} : { subtitle: anatomy.titleSubtitle }),
    minWidth: (anatomy.titleMinWidth ?? TABLE.titleMinWidth) * textScale,
    priority: Number.POSITIVE_INFINITY,
    flex: true,
    align: anatomy.titleCell?.align ?? 'start',
    render: null,
    fieldKey: null,
    sortable: false,
  }];
  const fieldColumn = (field: CollectionField<Item>): ResolvedColumn<Item> => ({
    key: `field:${field.key}`,
    title: field.title,
    ...(field.subtitle === undefined ? {} : { subtitle: field.subtitle }),
    ...(field.reference === true ? { reference: true as const } : {}),
    minWidth: field.minWidth * textScale,
    ...(field.maxWidth === undefined ? {} : { maxWidth: field.maxWidth * textScale }),
    priority: field.priority,
    align: field.align ?? 'start',
    render: field.render,
    visibleOnly: field.visibleOnly,
    fieldKey: field.key,
    sortable: field.sortable === true,
    ...(field.sortHelp === undefined ? {} : { sortHelp: field.sortHelp }),
    ...(field.spanRest === undefined ? {} : { spanRest: field.spanRest }),
    ...(field.control === true ? { control: true as const } : {}),
    ...(field.age === true ? { age: true as const } : {}),
  });
  const fields = anatomy.fields ?? [];
  for (const field of fields) if (field.leading === true && !hidden.has(`field:${field.key}`)) declared.push(fieldColumn(field));
  const slotColumn = (slot: SlotKey) => {
    const render = anatomy[slot];
    if (render === undefined || hidden.has(slot)) return;
    const column = SLOT_COLUMNS[slot];
    declared.push({
      key: slot,
      title: anatomy.columnTitles[slot] ?? '',
      minWidth: column.minWidth * textScale,
      ...('maxWidth' in column ? { maxWidth: column.maxWidth * textScale } : {}),
      priority: column.priority,
      align: 'align' in column ? column.align : 'start',
      render: slot === 'age' ? (item) => (anatomy.age?.(item) ?? null) : render as (item: Item) => ReactNode,
      fieldKey: null,
      sortable: false,
    });
  };
  // The end-aligned trailing slots (title meta, Age) close the row after every field column.
  for (const slot of SLOT_KEYS) if (!TRAILING_SLOT_KEYS.has(slot)) slotColumn(slot);
  for (const field of fields) if (field.leading !== true && !hidden.has(`field:${field.key}`)) declared.push(fieldColumn(field));
  for (const slot of SLOT_KEYS) if (TRAILING_SLOT_KEYS.has(slot)) slotColumn(slot);
  const available = width - TABLE.insetStart - TABLE.insetEnd - tableGlyphWidth(anatomy) - rowAccessoryWidth - leadingWidth;
  if (anatomy.columnsOverflow === 'scroll') {
    const guttered = declared.map((column, index) => {
      const minWidth = column.minWidth / textScale;
      const held = widths?.get(column.fieldKey);
      const committedWidth = held !== undefined && Number.isFinite(held) ? Math.max(minWidth, held) : minWidth;
      const sizing = widths !== undefined && (index === 0 || column.fieldKey !== null)
        ? { minWidth, committedWidth, width: draftColumn?.columnKey === column.fieldKey ? Math.max(minWidth, draftColumn.width) : committedWidth }
        : undefined;
      return {
        ...column,
        ...(sizing === undefined ? {} : { sizing }),
        minWidth: (sizing === undefined ? column.minWidth : sizing.width * textScale) + (index === 0 ? 0 : TABLE.gap),
        ...(index === 0 ? {} : { gutter: true as const }),
      };
    });
    return resolveHappierCollectionTableColumns({ columns: guttered, availableWidth: available, gap: TABLE.gap, overflow: 'scroll' });
  }
  return resolveHappierCollectionTableColumns({ columns: declared, availableWidth: available, gap: TABLE.gap });
}

/**
 * A table row's width beside its columns: the glyph's box and gap before the title, and the cell gap before the
 * row's trailing accessory cell. A kind whose rows draw no glyph (`loadingGlyph: false`) reserves no glyph column.
 */
function tableGlyphWidth(anatomy: Pick<CollectionAnatomy<unknown>, 'loadingGlyph' | 'glyphPicture'>): number {
  return anatomy.loadingGlyph === false ? 0 : leadingGlyphPx(anatomy) + TABLE.gap;
}

/** The columns' full width in a row, insets and gaps included: a data grid wider than its room scrolls to it. */
function tableContentWidth<Item>(anatomy: CollectionAnatomy<Item>, columns: readonly ResolvedColumn<Item>[],
  rowAccessoryWidth: number, leadingWidth: number): number {
  return TABLE.insetStart + TABLE.insetEnd + tableGlyphWidth(anatomy) + rowAccessoryWidth + leadingWidth
    + columns.reduce((sum, column) => sum + column.minWidth, 0) + TABLE.gap * Math.max(0, columns.length - 1);
}

/** The add's key: a bare `c`, as the lab's key line says it ("C new task"). */
const CREATE_KEY = 'c';

/** Runs the Collection's add from its key while focus is inside the Collection and not in a field (web only). */
function useCollectionCreateKey(create: CollectionProps<unknown>['create'], rootRef: RefObject<unknown>): void {
  const onPress = create?.onPress;
  const pressRef = useRef(onPress);
  pressRef.current = onPress;
  const enabled = onPress !== undefined;
  useEffect(() => {
    if (!enabled || Platform.OS !== 'web' || typeof document === 'undefined') return undefined;
    const listener = (event: KeyboardEvent) => {
      if (event.key !== CREATE_KEY || event.isComposing || event.defaultPrevented
        || event.metaKey || event.ctrlKey || event.altKey) return;
      const root = rootRef.current as { contains?: (node: Node) => boolean } | null;
      const active = document.activeElement;
      if (active === null || root?.contains?.(active) !== true) return;
      const element = event.target;
      if (isHappierTextEntryTarget(element)) return;
      event.preventDefault();
      pressRef.current?.();
    };
    document.addEventListener('keydown', listener);
    return () => { document.removeEventListener('keydown', listener); };
  }, [enabled, rootRef]);
}

/**
 * Whether the table at this width says anything beside the title that the list row would not. The list row ends with
 * the same age, so when every other column had to drop, a title and its age alone make a list: its second line keeps
 * what the dropped columns said (a phone's PRs and Issues say where each row is).
 */
function tableShowsBesideTitle<Item>(
  anatomy: CollectionAnatomy<Item>,
  hidden: ReadonlySet<string>,
  width: number,
  textScale: number,
  rowAccessoryWidth: number,
  leadingWidth: number,
): boolean {
  const hasColumns = SLOT_KEYS.some(slot => anatomy[slot] !== undefined && !hidden.has(slot))
    || (anatomy.fields ?? []).some(field => !hidden.has(`field:${field.key}`));
  // A scrolling grid keeps every declared column and scrolls sideways instead of dropping one, so any column it
  // declares stands beside the title: there is nothing for the drop-to-fit solver to decide.
  if (!hasColumns || anatomy.columnsOverflow === 'scroll') return true;
  const onlyAgeDeclared = SLOT_KEYS.every(slot => slot === 'age' || anatomy[slot] === undefined || hidden.has(slot))
    && (anatomy.fields ?? []).every(field => hidden.has(`field:${field.key}`));
  return fitColumns(anatomy, hidden, width, textScale, rowAccessoryWidth, leadingWidth)
    .some(column => column.key !== 'title' && (column.key !== 'age' || onlyAgeDeclared));
}

/** The shrink of what a footer gives up whole before the facts beside it lose a word. */
const FOOTER_GIVES_WAY_FIRST = 1_000_000;

/** The first fact never shrinks, the last only once the middle is gone, the middle first. */
function windowPartShrink(index: number, count: number): number {
  if (index === 0) return 0;
  return index === count - 1 ? 1 : FOOTER_GIVES_WAY_FIRST;
}

/** Placeholder title widths, deterministic so a refresh never shimmers into a different shape. */
/** The collection rows' geometry for the shared loading rows: their insets, glyph column and gap. */
const COLLECTION_SKELETON_GEOMETRY = Object.freeze({
  insetStart: TABLE.insetStart,
  insetEnd: TABLE.insetEnd,
  glyphColumn: TABLE.glyphBox,
  gap: TABLE.glyphGap,
});

/**
 * The rows that are coming, standing in their own geometry while the first window loads: the shared
 * loading rows (`HappierSkeletonRows`) at the row height of the current geometry, with the meta line in the
 * list and the row hairline — as many as fill what is on screen, so nothing moves when the real rows land
 * and "empty" is never said early.
 */
/** A page-scrolling list that does not know its count reserves this run of loading rows, not the whole page (lab `rp` ST 1). */
const PAGE_LOADING_RUN_ROWS = 7;

function CollectionSkeletonRows(props: Readonly<{
  theme: HappierUiTheme;
  rowHeight: number;
  twoLines: boolean;
  viewportHeight: number | null;
  /** Rows known to be coming, else `pageRun` (a page-scrolling list) caps the fill at a short run. */
  rows?: number;
  pageRun?: boolean;
  /** The row insets the placeholders stand at; the table's own unless a ruled resting list sets its inset. */
  ruledInsetPx?: number;
  /** Whether the rows being loaded will draw a glyph column (default: they do). */
  glyph?: boolean;
  /** The rows being loaded lead with a picture of this size (`CollectionAnatomy.glyphPicture`). */
  glyphPicture?: CollectionAnatomy<unknown>['glyphPicture'];
  /** The rows being loaded are catalog rows: their glyph column is the catalog mark box. */
  catalog?: boolean;
  /** A catalog directory's rows: no hairlines, row-major in the directory's columns. */
  directory?: Readonly<{ columns: number; columnGapPx: number }>;
  testID?: string;
  accessibilityLabel?: string;
  reducedMotion?: boolean;
}>): ReactElement {
  const { theme } = props;
  const palette = useOptionalHappierUiPalette() ?? resolveHappierUiPalette(theme);
  const fill = props.viewportHeight === null ? 1 : Math.max(1, Math.ceil(props.viewportHeight / props.rowHeight));
  // A page-scrolling list's own height is only what it draws, so it cannot say how many rows fill the view: it
  // reserves the short run instead of measuring itself down to one row.
  const count = props.rows !== undefined ? Math.max(1, props.pageRun === true ? Math.round(props.rows) : Math.min(fill, Math.round(props.rows)))
    : props.pageRun === true ? PAGE_LOADING_RUN_ROWS : fill;
  const columns = Math.max(1, props.directory?.columns ?? 1);
  const rows = (n: number) => (
    <HappierSkeletonRows
      rows={n}
      theme={theme}
      rowHeight={props.rowHeight}
      lines={props.twoLines ? 2 : 1}
      {...(props.directory === undefined ? { dividerColor: palette.rowDivider } : {})}
      geometry={{
        ...(props.glyph === false ? { ...COLLECTION_SKELETON_GEOMETRY, glyphColumn: 0, gap: 0 }
          : props.glyphPicture !== undefined ? { ...COLLECTION_SKELETON_GEOMETRY, glyphColumn: props.glyphPicture.widthPx, gap: PICTURE_GLYPH_GAP }
          : props.catalog === true ? { ...COLLECTION_SKELETON_GEOMETRY, glyphColumn: CATALOG_ROW.markBox } : COLLECTION_SKELETON_GEOMETRY),
        ...(props.ruledInsetPx === undefined ? {} : { insetStart: props.ruledInsetPx, insetEnd: props.ruledInsetPx }),
      }}
      {...(props.accessibilityLabel === undefined ? {} : { accessibilityLabel: props.accessibilityLabel })}
      {...(props.reducedMotion === undefined ? {} : { reducedMotion: props.reducedMotion })}
      {...(props.testID === undefined ? {} : { rowTestID: `${props.testID}:skeleton-row` })}
    />
  );
  if (columns === 1) return rows(count);
  const perColumn = Math.ceil(count / columns);
  return (
    <View style={{ flexDirection: 'row', columnGap: props.directory?.columnGapPx ?? 0, width: '100%' }}>
      {Array.from({ length: columns }, (_, index) => (
        <View key={index} style={directorySkeletonColumnStyle}>{rows(perColumn)}</View>
      ))}
    </View>
  );
}

const directorySkeletonColumnStyle: HappierPortableStyle = { flex: 1, minWidth: 0 };

/**
 * The frame of a Collection page before the page has loaded: the ruled column band, its rows
 * (`CollectionSkeletonRows`) at the Collection's own height and insets filling the view, and the ruled footer band
 * the window line will fill. A host stands it under a
 * page's identity toolbar while the plugin bundle loads, so the first frame already has the loaded page's width,
 * insets and row rhythm and nothing changes shape when the Collection arrives. It carries its own theme because
 * it is drawn before any plugin environment exists.
 */
export type CollectionLoadingRowsProps = Readonly<{
  theme: HappierUiTheme;
  /** An entry opened beside a table uses the two-line list rows and the same ruled bands. */
  rowGeometry?: 'table' | 'list';
  /** What is loading; announced once as a busy region. Absent, the placeholder is decoration. */
  accessibilityLabel?: string;
  reducedMotion?: boolean;
  testID?: string;
}>;

export function CollectionLoadingRows(props: CollectionLoadingRowsProps): ReactElement {
  const { theme } = props;
  const list = props.rowGeometry === 'list';
  const typography = useOptionalHappierUiTypography();
  const textScale = useOptionalHappierUiAccessibility()?.textScale ?? 1;
  const metrics = useMemo(() => resolveRowMetrics(false, false, false, theme, typography, textScale), [textScale, theme, typography]);
  const palette = useOptionalHappierUiPalette() ?? resolveHappierUiPalette(theme);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout;
    setViewportHeight((current) => (current === height ? current : height));
  }, []);
  return (
    <View testID={props.testID} onLayout={onLayout} style={loadingFrameStyle}>
      <View style={{ height: TABLE.headerHeight, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }} />
      <View style={loadingRowsStyle}>
        <CollectionSkeletonRows
          theme={theme}
          rowHeight={list ? metrics.listRow : metrics.tableRow}
          twoLines={list}
          viewportHeight={viewportHeight}
          {...(props.testID === undefined ? {} : { testID: props.testID })}
          {...(props.accessibilityLabel === undefined ? {} : { accessibilityLabel: props.accessibilityLabel })}
          {...(props.reducedMotion === undefined ? {} : { reducedMotion: props.reducedMotion })}
        />
      </View>
      <View style={{ height: TABLE.footerHeight, borderTopWidth: 1, borderTopColor: palette.rowDivider }} />
    </View>
  );
}

const loadingFrameStyle: HappierPortableStyle = { flex: 1, minHeight: 0, width: '100%', overflow: 'hidden' };
const loadingRowsStyle: HappierPortableStyle = { flex: 1, minHeight: 0, overflow: 'hidden' };

function useStage<Item>(): CollectionStage<Item> {
  const stage = useContext(CollectionStageContext);
  if (stage === null) throw new Error('A Collection row rendered outside its Collection.');
  return stage as CollectionStage<Item>;
}

const tableRowContentStyle: HappierPortableStyle = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: TABLE.gap,
  paddingLeft: TABLE.insetStart - 1,
  paddingRight: TABLE.insetEnd,
  minWidth: 0,
};
/**
 * The leading glyph box. The row's cells stand a column gap apart, but the title follows its glyph by the column rows'
 * own glyph gap, so the box gives the difference back (lab polish-1130 D12: glyph box 20, gap 6).
 */
const glyphStyle: HappierPortableStyle = { width: TABLE.glyphBox, marginRight: TABLE.glyphGap - TABLE.gap, alignItems: 'flex-start', justifyContent: 'center' };
/** A control in the glyph's column is wider than it: it hangs over both sides evenly, so its mark stands where the glyph would. */
const glyphControlStyle: HappierPortableStyle = { width: TABLE.glyph, alignItems: 'center' };
/**
 * The catalog row anatomy core `Item` draws (`HAPPIER_COLLECTION_LIST_METRICS.catalogRow`): the mark centred in its
 * box, mark and text block centred on the row's floor (a title-only peer's one line too), the name free to wrap.
 */
const catalogMarkStyle: HappierPortableStyle = { width: CATALOG_ROW.markBox, height: CATALOG_ROW.markBox, alignItems: 'center', justifyContent: 'center' };
const catalogRowContentStyle: HappierPortableStyle = { alignItems: 'center' };
/** Off a page, a catalog row keeps the catalog rhythm's air above and below its text block, not a list row's. */
const catalogRowAirStyle: HappierPortableStyle = { paddingVertical: CATALOG_ROW.paddingVertical };
/** A directory's mark leads its column, so whatever its width it starts on the section title's edge (owner A9). */
const catalogDirectoryMarkStyle: HappierPortableStyle = { ...catalogMarkStyle, alignItems: 'flex-start' };
const catalogTitleLineStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'baseline', gap: 8, minWidth: 0 };
/** The kind word inside the name's line: the name's baseline, the meta step's size and ink. */
const catalogKindWordStyle: HappierPortableStyle = { fontWeight: '400' };
/** The name keeps the width it needs; the count/scope stands at the row's end. */
const catalogMetaInlineStyle: HappierPortableStyle = { flexGrow: 1, flexShrink: 0, alignItems: 'flex-end', minWidth: 0 };
/** A count/scope that yields beneath the name stands under it at the row's end; it never takes line 2. */
const catalogTitleFactsBeneathStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, minWidth: 0 };
/** Line 2 leads with the status word whole; the description beside it yields. */
const catalogStatusStyle: HappierPortableStyle = { flexShrink: 0 };
const flexCellStyle: HappierPortableStyle = { flex: 1, minWidth: 0 };
/** A picture's gap to the title, and the row's air above and below it (its 1 pt press edges included). */
const PICTURE_GLYPH_GAP = 14;
const PICTURE_ROW_AIR = 2 * 10 + 2;
const pictureGlyphStyle = (picture: NonNullable<CollectionAnatomy<unknown>['glyphPicture']>): HappierPortableStyle =>
  ({ width: picture.widthPx, marginRight: PICTURE_GLYPH_GAP - TABLE.gap, alignItems: 'flex-start', justifyContent: 'center' });
const pictureSelectionMarkStyle: HappierPortableStyle = { position: 'absolute', top: 4, right: 4, padding: 1, borderRadius: 999 };
/** What leads a row before its title: the glyph's box, or the picture's, with its gap. */
const leadingGlyphPx = (anatomy: Pick<CollectionAnatomy<unknown>, 'glyphPicture'>): number =>
  anatomy.glyphPicture === undefined ? TABLE.glyphBox + TABLE.glyphGap : anatomy.glyphPicture.widthPx + PICTURE_GLYPH_GAP;
const rowTextColumnStyle: HappierPortableStyle = { justifyContent: 'center' };
const orderHeaderCellStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 3 };
const glyphWithBadgeStyle: HappierPortableStyle = { position: 'relative' };
const glyphBadgeRingStyle: HappierPortableStyle = {
  position: 'absolute',
  right: -TABLE.glyphBadgeOverhang - TABLE.glyphBadgeCutout,
  bottom: -TABLE.glyphBadgeOverhang - TABLE.glyphBadgeCutout,
  padding: TABLE.glyphBadgeCutout,
  borderRadius: HAPPIER_RADIUS_V1.sm + TABLE.glyphBadgeCutout,
};
const glyphBadgePlateStyle: HappierPortableStyle = {
  width: TABLE.glyphBadge,
  height: TABLE.glyphBadge,
  borderRadius: HAPPIER_RADIUS_V1.sm,
  borderWidth: 1,
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
};
const listRowContentStyle: HappierPortableStyle = {
  flexDirection: 'row',
  gap: TABLE.gap,
  paddingLeft: TABLE.insetStart - 1,
  paddingRight: TABLE.insetEnd,
  paddingVertical: LIST_ROW_PADDING_Y,
  minWidth: 0,
};
/** The gap between a row's own control and its peek chevron when it carries both. */
const ROW_ACCESSORY_GAP = 8;
const lineStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: ROW_ACCESSORY_GAP, minWidth: 0 };
/** A single-line list row: its one line centred on the row's planned height, the mark beside it. */
const singleLineRowContentStyle: HappierPortableStyle = { paddingTop: 0, paddingBottom: 0, alignItems: 'center' };
/** A page row whose second line is empty this time keeps the page row's padding and centres its name with its columns. */
const oneLinePageRowContentStyle: HappierPortableStyle = { alignItems: 'center' };
const isEmptySlot = (value: ReactNode): boolean => value === null || value === undefined || value === false || value === '';
/**
 * The resting list (a phone, a narrow page) sits on the page's own edges (DESIGN.md: title, sections and sheets
 * share one edge): its group heading, row marks and trailing facts stand on the page text edge
 * (`resolveRestingTextInsetPx`; flat rows: mark on 18, title 54). The row's 1 pt focus-ring band is part of that
 * inset. A row with an accessory cell after it keeps that cell's. The mark takes the page row's leading column and
 * gap, so a flat list's titles share a sheet row's mark-to-title step.
 */
function restingListContentStyles(textInsetPx: number): Readonly<{
  content: HappierPortableStyle;
  trailing: HappierPortableStyle;
  glyph: HappierPortableStyle | null;
}> {
  // The press edge reserves a pixel for focus. When the host has already drawn the text edge, the content
  // reaches that edge and its glyph uses the column's own leading slot.
  if (textInsetPx === 0) {
    const content = { paddingLeft: 0, marginLeft: -1, gap: TABLE.gap };
    return { content, trailing: { ...content, paddingRight: 0, marginRight: -1 }, glyph: null };
  }
  const content = { paddingLeft: textInsetPx - 1, gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx };
  return { content, trailing: { ...content, paddingRight: textInsetPx - 1 }, glyph: pageRowGlyphStyle };
}

/**
 * The resting list's text inset from its own edge. A host column whose edge stops short of the sheet edge (a plugin
 * page's row-inset gutter, UISYS-RHYTHM: fills 8, text 20) leaves the difference to the list, so its text still lands
 * on the page text edge; a host that draws no column edge (a widget body, an edgeless phone page) insets it itself.
 */
function resolveRestingTextInsetPx(columnEdgePx: number): number {
  return columnEdgePx === 0 ? HAPPIER_PAGE_METRICS.headingOpticalInsetPx
    : Math.max(0, HAPPIER_PAGE_METRICS.pageTextInsetPx - columnEdgePx);
}
/**
 * A page section's row: the page row's inset, rhythm and leading column (`HAPPIER_PAGE_METRICS`). The row's
 * press target already draws a 1 pt edge inside the sheet, so the inset gives that point back.
 */
const pageRowContentStyle: HappierPortableStyle = {
  paddingLeft: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx - 1,
  paddingVertical: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx,
  gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx,
  minHeight: HAPPIER_PAGE_METRICS.rowMinHeightPx,
};
/** A record row that indexes entities (not a catalog row) keeps the page row's floor on the browse rhythm. */
const pageBrowseRowStyle: HappierPortableStyle = { paddingVertical: HAPPIER_PAGE_METRICS.browseRowPaddingVerticalPx };
const pageRowGlyphStyle: HappierPortableStyle = { width: HAPPIER_PAGE_METRICS.rowLeadingColumnPx, marginRight: 0, alignItems: 'center' };
const pageRowTrailingStyle: HappierPortableStyle = { paddingRight: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx - 1 };
/** A title that may wrap keeps its age on its first line, like the lab's phone list. */
const wrappedTitleLineStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'flex-start', gap: 8, minWidth: 0 };
const overlayStyle: HappierPortableStyle = { position: 'absolute', left: 0, right: 0, top: 0 };
const cellTextStyle: HappierPortableStyle = { flexShrink: 1 };

/** The selected cell stands the row's height so its ring does; its ring reaches half a gap past its text (lab dbEdit). */
const selectedCellStyle: HappierPortableStyle = { alignSelf: 'stretch', justifyContent: 'center', overflow: 'visible' };
const selectedCellRingStyle: HappierPortableStyle = {
  position: 'absolute', top: 2, bottom: 2, right: -TABLE.gap / 2,
  borderWidth: HAPPIER_FOCUS_RING_V1.widthPx, borderRadius: HAPPIER_RADIUS_V1.sm,
};

function cellStyle(column: ResolvedColumn<unknown>): HappierPortableStyle {
  return column.flex === true
    ? flexCellStyle
    : {
        width: column.minWidth,
        minWidth: 0,
        ...(column.gutter === true ? { paddingLeft: TABLE.gap } : {}),
        // A control draws its own focus ring past its bounds; only text cells clip.
        overflow: column.control === true ? 'visible' : 'hidden',
        alignItems: column.align === 'end' ? 'flex-end' : 'flex-start',
      };
}

/** Plain text a slot returned is drawn as quiet secondary text; an element is the caller's own. */
/** A row's second line led by its state word ("• Failed · fix(api) · Ana"): see `bylineLead`. */
function LeadingByline(props: Readonly<{ lead: ReactNode; line: ReactNode; textStyle: HappierPortableStyle; controls?: boolean }>): ReactElement {
  const line = props.line;
  const empty = line === null || line === undefined || line === false || line === '';
  const text = typeof line === 'string' || typeof line === 'number'
    ? <SlotContent value={`· ${String(line)}`} textStyle={props.textStyle} />
    : null;
  return (
    <View style={leadingBylineStyle} pointerEvents={props.controls ? HAPPIER_ROW_CONTENT_POINTER_EVENTS : undefined}>
      {/* The state word stays whole; the line after it gives way (an ellipsis at the row's edge). */}
      <View style={bylineLeadStyle} pointerEvents={props.controls ? 'none' : undefined}>{props.lead}</View>
      {empty ? null : text ? (props.controls ? <View pointerEvents="none">{text}</View> : text) : (
        // An element line (a Check's bars) may be wider than what the state word leaves: its frame gives way and
        // clips at the row's trailing inset, never past the row's edge (r11-f3-checks-390).
        <><View style={bylineLeadStyle} pointerEvents={props.controls ? 'none' : undefined}><SlotContent value="·" textStyle={props.textStyle} /></View>
          <View style={bylineElementLineStyle} pointerEvents={props.controls ? HAPPIER_ROW_CONTENT_POINTER_EVENTS : undefined}>{line}</View></>
      )}
    </View>
  );
}

// The state word and its separator sit on the line's first row: a cause that wraps to a second line continues under
// itself, not around a word centred between its two rows (R253, a failing Check at the largest text on a phone).
const bylineLeadStyle: HappierPortableStyle = { flexShrink: 0, alignSelf: 'flex-start' };
const bylineElementLineStyle: HappierPortableStyle = { flexShrink: 1, minWidth: 0, overflow: 'hidden' };
const leadingBylineStyle: HappierPortableStyle = {
  flexDirection: 'row', alignItems: 'center', gap: HAPPIER_SPACE_STEPS.s4, minWidth: 0, maxWidth: '100%', alignSelf: 'stretch',
};

function SlotContent(props: Readonly<{ value: ReactNode; tone?: 'secondary' | 'muted'; tabular?: boolean; textStyle?: HappierPortableStyle }>): ReactElement | null {
  const value = props.value;
  if (value === null || value === undefined || value === false) return null;
  if (typeof value === 'string' || typeof value === 'number') {
    // Tabular figures only where a column of figures must align (Age, numbers); in words ("payments-api") they
    // widen the hyphen and the digits of a designation.
    const tabular = props.tabular === true || typeof value === 'number';
    return (
      <HappierText variant="meta" tone={props.tone ?? 'secondary'} numberOfLines={1} tabularNumbers={tabular} style={props.textStyle ?? cellTextStyle}>
        {String(value)}
      </HappierText>
    );
  }
  return <CollectionCellTextStyleContext.Provider value={props.textStyle ?? cellTextStyle}>{value}</CollectionCellTextStyleContext.Provider>;
}

/** The slot's text placement (the table's baseline offset), for a field that renders its own node. */
const CollectionCellTextStyleContext = createContext<HappierPortableStyle>(cellTextStyle);

/**
 * A field's words when its `render` returns a node (a status mark beside them, a value read by a hook): the cell's
 * own meta step, tone and line, on the same baseline as the plain-text cells beside it.
 */
export function CollectionCellText(props: Readonly<{
  children: ReactNode;
  tone?: 'secondary' | 'muted';
  tabular?: boolean;
  /** An id or path: the mono face, as an identifier title (`titleIdentifier`) draws it. On one line it gives up its middle. */
  identifier?: boolean;
  /** `middle` for words told apart by their end ("Work / Client"); other words are cut at their end. */
  ellipsizeMode?: 'middle' | 'tail';
  numberOfLines?: number;
  testID?: string;
  accessibilityLabel?: string;
}>): ReactElement {
  const cellStyle = useContext(CollectionCellTextStyleContext);
  const monoFamily = useOptionalHappierUiTypography()?.mono?.fontFamily ?? IDENTIFIER_FALLBACK_FONT;
  const identifier = props.identifier === true;
  const style = useMemo(() => identifier ? [cellStyle, { fontFamily: monoFamily }] : cellStyle, [cellStyle, identifier, monoFamily]);
  const text = {
    variant: 'meta', tone: props.tone ?? 'secondary', tabularNumbers: props.tabular === true, style,
    ...(props.testID === undefined ? {} : { testID: props.testID }),
    ...(props.accessibilityLabel === undefined ? {} : { accessibilityLabel: props.accessibilityLabel }),
  } as const;
  const numberOfLines = props.numberOfLines ?? 1;
  return numberOfLines === 1 && typeof props.children === 'string' && (props.ellipsizeMode ?? (identifier ? 'middle' : 'tail')) === 'middle'
    ? <HappierMiddleEllipsisText {...text} value={props.children} />
    : <HappierText {...text} numberOfLines={numberOfLines}>{props.children}</HappierText>;
}

function TableCells<Item>(props: Readonly<{
  item: Item | null;
  height: number;
  grow?: boolean;
  textStyle: HappierPortableStyle;
  /** Draw the title (the resting table) or leave its place empty (the fading overlay above a list row). */
  withTitle: boolean;
  anatomy: HostCollectionAnatomy<Item>;
  /** A nested table's indent and disclosure, before the glyph. */
  leading?: TreeLeading | null;
  itemKey?: HappierCollectionKey;
  /** The selected cell's column on this row (`cellCursor`): a field key, null for the title, undefined for none. */
  cursorColumn?: string | null | undefined;
  onColumnFocus?: (key: string, focused: boolean) => void;
}>): ReactElement {
  const { item, anatomy } = props;
  // The one Collection's fitted columns; the context carries them for its own `Item`.
  const columns = useContext(CollectionColumnsContext) as readonly ResolvedColumn<Item>[];
  const theme = useHappierUiTheme();
  const cellCursor = useContext(HappierCollectionCellCursorContext);
  const itemKey = props.itemKey;
  // A pressed cell becomes the selected cell; the row's own press (focus, open) carries on underneath.
  const pressCell = (columnKey: string | null) => cellCursor === null || itemKey === undefined || !props.withTitle || item === null
    ? undefined : () => { if (cellCursor.selectable()) cellCursor.select({ rowKey: itemKey, columnKey }); };
  const layer = rowLayerPointerEvents(anatomy);
  // A row's control replaces its glyph only when the row offers one, exactly as the list row decides: a row with no
  // control (a stale row, a source with no workflow) still says what it is.
  const leadingControl = item !== null && props.withTitle ? anatomy.leadingControl?.(item) ?? null : null;
  return (
    <View pointerEvents={layer?.content} style={[tableRowContentStyle, props.grow ? { minHeight: props.height } : { height: props.height }]}>
      {props.leading === undefined || props.leading === null ? null : (
        <View pointerEvents={layer?.control} style={[treeLeadingStyle, { width: props.leading.width }]}>{props.leading.content}</View>
      )}
      {leadingControl !== null ? (
        <View pointerEvents={layer?.control} style={glyphStyle}><View style={glyphControlStyle}>{leadingControl}</View></View>
      ) : anatomy.loadingGlyph === false ? null : (
        <View pointerEvents={layer?.leaf} style={anatomy.glyphPicture === undefined ? glyphStyle : pictureGlyphStyle(anatomy.glyphPicture)}>{item === null || !props.withTitle ? null : anatomy.glyphPicture !== undefined ? <View>{anatomy.glyph(item)}{anatomy.pictureMark?.(item)}</View> : <MarkSlotGlyphPx glyphPx={TABLE.glyph}>{anatomy.glyph(item)}</MarkSlotGlyphPx>}</View>
      )}
      {renderTableRowCells(item, columns, (column, spanWidth) => {
        const cellKey = column.key === 'title' ? null : column.fieldKey;
        const isCell = column.key === 'title' || column.fieldKey !== null;
        const selected = isCell && props.cursorColumn !== undefined && props.cursorColumn === cellKey;
        const press = isCell ? pressCell(cellKey) : undefined;
        const value = item === null ? null : column.render === null
          ? !props.withTitle ? null : anatomy.titleCell === undefined ? <TableTitle item={item} anatomy={anatomy} layer={layer} keepCellPress={press !== undefined} metaStyle={props.textStyle} />
            : <TableCellValue value={anatomy.titleCell.render(item)} tabular={false} textStyle={props.textStyle} />
          : column.visibleOnly
            ? !props.withTitle ? null : (
              <CollectionRowVisibility centered {...(column.align === 'end' ? { align: 'end' as const } : {})}>
                <VisibleTableField item={item} render={column.render} textStyle={props.textStyle} />
              </CollectionRowVisibility>
            )
            : <TableCellValue value={column.render(item)} tabular={column.key === 'age'} textStyle={props.textStyle} />;
        return (
          <View key={column.key} pointerEvents={column.render === null ? layer?.content : column.control === true ? layer?.control : layer?.leaf}
            {...(!props.withTitle || props.onColumnFocus === undefined ? {} : {
              onFocus: () => props.onColumnFocus?.(column.key, true),
              onBlur: () => props.onColumnFocus?.(column.key, false),
            })}
            {...(press === undefined ? {} : Platform.OS === 'web' ? { onPointerDown: press } : { onTouchStart: press })}
            style={[
              spanWidth === null ? cellStyle(column as ResolvedColumn<unknown>) : [cellStyle(column as ResolvedColumn<unknown>), { width: spanWidth }],
              column.visibleOnly ? { height: props.height } : null,
              selected ? selectedCellStyle : null,
            ]}>
            {selected ? (
              <View pointerEvents="none" testID={anatomy.testID === undefined || item === null ? undefined : `${anatomy.testID(item)}:selected-cell`}
                style={[selectedCellRingStyle, { left: column.gutter === true ? TABLE.gap / 2 : -TABLE.gap / 2,
                  borderColor: theme.colors.focus, backgroundColor: theme.colors.surface }]} />
            ) : null}
            {(column.age === true || TRAILING_SLOT_KEYS.has(column.key)) && column === columns.at(-1)
              ? <ListItemTrailingValue>{value}</ListItemTrailingValue> : value}
          </View>
        );
      })}
    </View>
  );
}

function VisibleTableField<Item>({ item, render, textStyle }: Readonly<{ item: Item; render: (item: Item) => ReactNode; textStyle: HappierPortableStyle }>) {
  return <TableCellValue value={render(item)} tabular={false} textStyle={textStyle} />;
}

/**
 * One row's cells in column order. A cell whose field spans the rest for this item takes the width of itself, every
 * following column and the gaps between them, and the columns after it draw nothing for that row.
 */
function renderTableRowCells<Item>(
  item: Item | null,
  columns: readonly ResolvedColumn<Item>[],
  renderCell: (column: ResolvedColumn<Item>, spanWidth: number | null) => ReactElement,
): ReactElement[] {
  const cells: ReactElement[] = [];
  for (let index = 0; index < columns.length; index += 1) {
    const column = columns[index]!;
    if (item !== null && column.spanRest !== undefined && column.flex !== true && column.spanRest(item)) {
      const rest = columns.slice(index);
      cells.push(renderCell(column, rest.reduce((sum, next) => sum + next.minWidth, 0) + TABLE.gap * (rest.length - 1)));
      break;
    }
    cells.push(renderCell(column, null));
  }
  return cells;
}

/**
 * An empty cell in an admitted column stays blank (owner 2026-12-01, lab polish-1130 D12): a column of dashes reads as
 * data. The row's announcement already omits empty facts.
 */
function TableCellValue({ value, tabular, textStyle }: Readonly<{
  value: ReactNode;
  tabular: boolean;
  textStyle?: HappierPortableStyle | undefined;
}>): ReactElement | null {
  if (isEmptySlot(value)) return null;
  return <SlotContent value={value} tabular={tabular} {...(textStyle === undefined ? {} : { textStyle })} />;
}

/** The table's Entry cell: the title, then its designation quietly after it (lab `.tt` + `.nb`). */
/** The title's place while the anatomy says the item's name is still arriving (`titlePending`). */
function CollectionPendingTitle<Item>(props: Readonly<{ item: Item; anatomy: CollectionAnatomy<Item>; lineHeight?: number }>): ReactElement {
  const theme = useHappierUiTheme();
  return <HappierSkeletonTitle theme={theme} lineHeight={props.lineHeight ?? theme.typography.label.lineHeight}
    {...(props.anatomy.testID === undefined ? {} : { testID: `${props.anatomy.testID(props.item)}:title-pending` })} />;
}

function readCollectionTitle<Item>(item: Item, anatomy: CollectionAnatomy<Item>, list: boolean | undefined): string {
  return (list ? anatomy.listTitle?.(item) : undefined) ?? anatomy.title(item);
}

/** A copy's closing bracket ("… (fork 1)") stays when its line is too short for the whole title (the web cuts only an end). */
function splitTitleEnding(title: string) {
  return Platform.OS === 'web' ? splitForWebMiddleEllipsis(title, 'ending') : null;
}

/** The title line's text props: one line with a tail ellipsis, or the two runs' row when its ending stays. */
function resolveCollectionTitleLine<Item>(item: Item, anatomy: CollectionAnatomy<Item>, list?: boolean) {
  return splitTitleEnding(readCollectionTitle(item, anatomy, list)) === null
    ? { numberOfLines: 1 } : { baseStyle: HAPPIER_MIDDLE_ELLIPSIS_STYLE.row };
}

/**
 * The title's words: its quiet lead (`titleLead`), then the title, inheriting the title line's face. A list row reads
 * the anatomy's `listTitle` where it has one.
 */
function CollectionTitleText<Item>(props: Readonly<{ item: Item; anatomy: CollectionAnatomy<Item>; list?: boolean; oneLine?: boolean }>): ReactElement {
  const lead = props.anatomy.titleLead?.(props.item) ?? null;
  const title = readCollectionTitle(props.item, props.anatomy, props.list);
  const ending = props.oneLine ? splitTitleEnding(title) : null;
  if (ending) return (
    <>
      {lead ? <HappierText tone="secondary" style={ending.tailStyle}>{`${lead}\u00a0`}</HappierText> : null}
      <HappierText style={ending.headStyle} numberOfLines={1}>{ending.head}</HappierText>
      <HappierText style={ending.tailStyle} numberOfLines={1}>{ending.tail}</HappierText>
    </>
  );
  if (lead === null || lead === '') return <>{title}</>;
  return <><HappierText tone="secondary">{`${lead} `}</HappierText>{title}</>;
}

function TableTitle<Item>(props: Readonly<{
  item: Item;
  anatomy: CollectionAnatomy<Item>;
  /** The list row's title step, when a single-line list row draws this line; the table's label otherwise. */
  titleStyle?: HappierPortableStyle;
  /** The table's centred meta text moves to the title baseline when controls share the line. */
  metaStyle?: HappierPortableStyle;
  /** A list row draws this line: it reads the anatomy's `listTitle`. */
  list?: boolean;
  /** The list renders its controls at the end of the byline. */
  hideControls?: boolean;
  layer: typeof ROW_LAYER_POINTER_EVENTS | null;
  keepCellPress?: boolean;
}>): ReactElement {
  const { item, anatomy, layer } = props;
  const nativeLeaf = Platform.OS === 'web' || props.keepCellPress ? undefined : layer?.leaf;
  const typography = useOptionalHappierUiTypography();
  // An identifier title reads in the mono face here as on the list row, so one record is never drawn two ways.
  const identifier = typeof anatomy.titleIdentifier === 'function' ? anatomy.titleIdentifier(item) : anatomy.titleIdentifier === true;
  const stepStyle = identifier
    ? [props.titleStyle ?? null, { fontFamily: typography?.mono?.fontFamily ?? IDENTIFIER_FALLBACK_FONT }]
    : props.titleStyle ?? null;
  const titleText = <CollectionTitleText item={item} anatomy={anatomy} list={props.list === true} oneLine />;
  const titleLine = resolveCollectionTitleLine(item, anatomy, props.list);
  // The title starts beside the row's mark whatever its first word's script (`useHappierLayoutTextAlign`).
  const align = useHappierLayoutTextAlign();
  const suffix = anatomy.titleSuffix?.(item) ?? null;
  const controls = props.hideControls ? null : anatomy.titleControls?.(item) ?? null;
  const pending = anatomy.titlePending?.(item) === true;
  if (controls !== null && controls !== false) {
    // A row with controls: the title and its line pass presses to the row beneath; the controls take their own.
    const empty = suffix === null || suffix === false || suffix === '';
    return (
      <View pointerEvents={layer?.content} style={titleWithLineStyle}>
        <View pointerEvents={layer?.leaf} style={empty ? titleTextStyle : titleBeforeLineStyle}>
          {pending ? <CollectionPendingTitle item={item} anatomy={anatomy} />
            : <HappierText variant="label" tone={titleTone(anatomy, item)} {...titleLine} style={[stepStyle, align]}>{titleText}</HappierText>}
        </View>
        {empty ? null : (
          <View pointerEvents={layer?.leaf} style={titleLineStyle}>
            {typeof suffix === 'string' || typeof suffix === 'number'
              ? <HappierText variant="meta" tone="muted" numberOfLines={1} tabularNumbers style={props.metaStyle}>{suffix}</HappierText>
              : suffix}
          </View>
        )}
        <View pointerEvents={layer?.control} style={controlsStyle}>{controls}</View>
      </View>
    );
  }
  const inline = suffix !== null && suffix !== false && typeof suffix !== 'string' && typeof suffix !== 'number';
  const title = pending ? <CollectionPendingTitle item={item} anatomy={anatomy} /> : (
    <HappierText variant="label" tone={titleTone(anatomy, item)} {...titleLine} style={[inline && (anatomy.glyphPicture === undefined || props.list) ? titleBeforeLineStyle : titleTextStyle, stepStyle, align]}>
      {titleText}
    </HappierText>
  );
  if (suffix === null || suffix === false || suffix === '') {
    return nativeLeaf === undefined ? title : <View pointerEvents={nativeLeaf} style={titleTextStyle}>{title}</View>;
  }
  // A row that leads with a picture has the height: the name keeps the whole line, and its designation stands under it.
  if (anatomy.glyphPicture !== undefined && !props.list) {
    return (
      <View pointerEvents={nativeLeaf} style={titleOverLineStyle}>
        {title}
        {inline ? suffix : <HappierText variant="meta" tone="muted" numberOfLines={1}>{suffix}</HappierText>}
      </View>
    );
  }
  if (inline) {
    return (
      <View pointerEvents={nativeLeaf} style={titleWithLineStyle}>
        {title}
        <View style={titleLineStyle}>{suffix}</View>
      </View>
    );
  }
  return (
    <View pointerEvents={nativeLeaf} style={titleWithSuffixStyle}>
      {title}
      <HappierText
        variant="meta"
        tone="muted"
        numberOfLines={1}
        tabularNumbers
        style={titleSuffixStyle}
        {...(anatomy.testID === undefined ? {} : { testID: `${anatomy.testID(item)}:title-suffix` })}
      >
        {suffix}
      </HappierText>
    </View>
  );
}

const titleTextStyle: HappierPortableStyle = { flexShrink: 1 };
const treeLeadingStyle: HappierPortableStyle = { alignItems: 'flex-end', justifyContent: 'center' };
const branchStyle: HappierPortableStyle = {
  width: TABLE.treeIndent,
  height: TABLE.treeIndent,
  borderRadius: HAPPIER_RADIUS_V1.sm,
  alignItems: 'center',
  justifyContent: 'center',
};
const titleWithSuffixStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'baseline', gap: 6, minWidth: 0 };
// A short designation keeps its width; a longer quiet phrase gives way before it can squeeze out the title.
const titleSuffixStyle: HappierPortableStyle = { flexShrink: 0, maxWidth: '60%' };
// The title keeps its name whole up to most of the cell; the line after it truncates first (lab `rp` H).
const titleWithLineStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 };
const titleOverLineStyle: HappierPortableStyle = { minWidth: 0, gap: 2 };
const titleBeforeLineStyle: HappierPortableStyle = { flexShrink: 0, maxWidth: '70%' };
const titleLineStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0, flexShrink: 1, overflow: 'hidden' };
// The row's controls keep their width; the quiet line before them gives way first.
/** A narrow row's accessory under its title: at the text column's start, at its own width. */
const beneathStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' };
const controlsStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 };
// A name with its controls after it keeps its natural width and gives way first; the controls end where it does.
const titleBesideControlsStyle: HappierPortableStyle = { flexGrow: 0, flexShrink: 1, minWidth: 0 };
const titleControlsStyle: HappierPortableStyle = { ...controlsStyle, marginRight: 'auto' };
/** A second line's facts and its end, sized from their natural widths so neither one takes the whole line. */
const sharedLineFactsStyle: HappierPortableStyle = { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 0 };
// The reason chip keeps its words whole; the facts beside it truncate first. A long sentence is held to most of the line.
const sharedLineEndStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', flexShrink: 0, flexBasis: 'auto', minWidth: 0, maxWidth: '70%' };
/** An identifier title's face when the host supplies no mono face. */
const IDENTIFIER_FALLBACK_FONT = Platform.select({ ios: 'Menlo', default: 'monospace' });
const whereWithControlsStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0, flexShrink: 1 };
/** A page row grows with its content: controls that don't fit beside the line move beneath it instead of erasing it. */
const wrappingControlsLineStyle: HappierPortableStyle = { flexWrap: 'wrap', rowGap: 6 };
// The frame takes the line's width, so a node line's own track (a share bar under the facts) spans the row, not its text.
const factsNodeFrameStyle: HappierPortableStyle = { flexGrow: 1, flexShrink: 1, minWidth: 0 };

/**
 * A row with controls lies over its press target (`contentBesidePressable`): its content lets presses
 * through, its plain cells take none, and its controls (and a tree row's disclosure) take their own. `null` for a
 * row without controls, whose content stays inside its press target.
 */
function rowLayerPointerEvents<Item>(anatomy: CollectionAnatomy<Item>): Readonly<{
  content: typeof HAPPIER_ROW_CONTENT_POINTER_EVENTS;
  leaf: 'none';
  control: typeof HAPPIER_ROW_CONTROL_POINTER_EVENTS;
}> | null {
  return hasRowControls(anatomy) ? ROW_LAYER_POINTER_EVENTS : null;
}
function hasRowControls<Item>(anatomy: CollectionAnatomy<Item>): boolean {
  return anatomy.titleControls !== undefined || anatomy.leadingControl !== undefined || anatomy.bylineHasControls === true
    || anatomy.fields?.some((field) => field.control === true) === true;
}
const ROW_LAYER_POINTER_EVENTS = {
  content: HAPPIER_ROW_CONTENT_POINTER_EVENTS,
  leaf: 'none',
  control: HAPPIER_ROW_CONTROL_POINTER_EVENTS,
} as const;

function ListCells<Item>(props: Readonly<{
  item: Item;
  anatomy: HostCollectionAnatomy<Item>;
  leading: TreeLeading | null;
  rowRole: HappierCollectionRowRole;
  listHasLeading: boolean;
  height: number;
  secondLine: Readonly<{ value: HappierCollectionMotionValue; tracks: HappierCollectionMotionTracks }>;
  listDetail: string | null;
  AnimatedView: ReturnType<typeof useMotionDriver>['AnimatedView'];
  /** The resting phone list: a title may take a second line and the row grows to it (no travel to plan). */
  wrapTitle: boolean;
  /** The resting list is ruled: the row inset at both ends (the table's insets instead of the page's edges), else null. */
  ruledInsetPx: number | null;
  /** The resting list's text inset (`resolveRestingTextInsetPx`) and its row content styles. */
  restingTextInsetPx: number;
  restingStyles: ReturnType<typeof restingListContentStyles>;
  pageSection: boolean;
  /** No accessory cell follows the row's content, so the content runs to the row's trailing edge. */
  ownsTrailingInset: boolean;
  /** The rows are travelling between table and list: they keep the planned exact height until they land. */
  travelling: boolean;
  /** The row's own accessory, recomposed under the title on a narrow resting row (`narrowRows`), else null. */
  beneath: ReactNode;
  /** The row's trailing cell, when laid out, is its `⋯` (or that cell's reserved place) alone: its rule runs on under it. */
  /** The `listColumn` fields drawn as the row's end columns (`CollectionStage.listColumns`). */
  listColumns: readonly CollectionField<Item>[];
  bylineLayout: CollectionBylineLayout;
  /** A page directory's row: its mark stands on its section title's edge (`catalogDirectoryRowContentStyle`). */
  directory: boolean;
}>): ReactElement {
  const { item, anatomy, AnimatedView } = props;
  const typography = useOptionalHappierUiTypography();
  const uiTheme = useHappierUiTheme();
  const titleAlign = useHappierLayoutTextAlign();
  // The row's 1 pt press edge is part of its inset. A ruled row with no trailing control ends where its action
  // would, so a status at the title's end and an Add button share one end edge.
  const ruledPaddingPx = (props.ruledInsetPx ?? 0) - 1;
  const ruledStyle: HappierPortableStyle = props.ownsTrailingInset
    ? { paddingLeft: ruledPaddingPx, paddingRight: ruledPaddingPx }
    : { paddingLeft: ruledPaddingPx };
  const age = anatomy.age?.(item) ?? null;
  const byline = anatomy.byline === undefined ? anatomy.where?.(item) : anatomy.byline(item, props.bylineLayout);
  const bylineLead = anatomy.bylineLead?.(item, props.bylineLayout) ?? null;
  const reason = anatomy.reason?.(item);
  const described = anatomy.description !== undefined;
  // The second line ends with the loud reason, or else the caller's one list fact.
  const lineEnd = reason === undefined || reason === null || reason === false || reason === '' ? anatomy.listFact?.(item) : reason;
  const catalog = props.rowRole === 'catalogRow';
  // Nothing to say beneath the title: one line, with the title suffix and meta on it (see `titleSuffix`).
  const singleLine = !catalog && isSingleLineListAnatomy(anatomy);
  // A row-aligned meta gives its place to the field columns while they are drawn (see `listColumn`).
  const titleMeta = props.bylineLayout.fieldColumns && anatomy.titleMetaAlign === 'row' ? null : anatomy.titleMeta?.(item, props.bylineLayout);
  const meta = titleMeta === undefined || titleMeta === null || titleMeta === false ? null : titleMeta;
  const badge = anatomy.glyphBadge?.(item) ?? null;
  const leadingControl = anatomy.leadingControl?.(item) ?? null;
  const mark = leadingControl ?? anatomy.glyph(item, props.bylineLayout);
  const hasMark = !isEmptySlot(mark);
  // ST-5: on a narrow row a speaking status and its fix (the row's action) replace the visible description.
  const [narrow, setNarrow] = useState(false);
  const onCatalogRowLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const width = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
    if (width === null) return;
    const next = isHappierPageRowNarrow(width);
    setNarrow((current) => (current === next ? current : next));
  }, []);
  const [metaPlacement, setMetaPlacement] = useState<'inline' | 'beneath'>('inline');
  const measured = useRef({ row: 0, meta: 0 });
  const { textScale } = useHappierUiAccessibility();
  // The glyph beside the title grows with the title's text, and its column with it (the rule core's rows use).
  const labelTextGrowth = useHappierRowTextGrowth();
  const titleMinWidth = listTitleMinWidth(textScale);
  const placeMeta = useCallback((next: Partial<{ row: number; meta: number }>) => {
    measured.current = { ...measured.current, ...next };
    setMetaPlacement(resolveHappierRowTitleMetaPlacement({
      rowContentWidthPx: measured.current.row,
      titleNaturalWidthPx: Number.POSITIVE_INFINITY,
      metaNaturalWidthPx: measured.current.meta,
      titleMinWidthPx: titleMinWidth,
    }));
  }, [titleMinWidth]);
  // In a page section the rows are page rows: the same inset, leading column, rhythm and type steps as every
  // other sheet on the page, so a collection's sheet and an `ItemGroup` below it read as one anatomy. The list
  // never travels there (no table), so its rows size to their text.
  const page = props.pageSection;
  // A page row's content starts on its section's row inset (a flat phone list: the page text edge).
  const pageRowInsetPx = useHappierPageSection()?.rowInsetPx ?? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx;
  // The resting list on the page's canvas (rows parted by air): its marks take the page row's leading column.
  const restingFlat = props.wrapTitle && !page && props.ruledInsetPx === null;
  const leadingGlyphStyle = page ? pageRowGlyphStyle : restingFlat ? props.restingStyles.glyph : null;
  // The glyph's column grows with it, from the width it has at rest (the page row's leading column, else the glyph box).
  const restingGlyphColumnPx = typeof leadingGlyphStyle?.width === 'number' ? leadingGlyphStyle.width : TABLE.glyphBox;
  const labelScaledGlyphStyle = labelTextGrowth > 1 && leadingControl === null && hasMark && !catalog
    ? { minWidth: resolveHappierIconBesideLabelPx(restingGlyphColumnPx, labelTextGrowth) } : null;
  const secondLine = page ? { ...resolveHappierPageTextStyle('rowDescription', typography), flexShrink: 1 } : undefined;
  const where = bylineLead === null || bylineLead === false ? byline
    : <LeadingByline lead={bylineLead} line={byline} textStyle={secondLine ?? cellTextStyle} controls={anatomy.bylineHasControls} />;
  const metaOnRow = anatomy.titleMetaAlign === 'row' && !catalog && (singleLine || meta !== null);
  const metaCell = meta === null ? null : (
    <View style={metaCellStyle} onLayout={(event) => { placeMeta({ meta: event.nativeEvent.layout.width }); }}>
      <SlotContent value={meta} textStyle={secondLine} />
    </View>
  );
  // A status takes the facts line: with a description, line 3 is the reason when there is one, else the byline.
  const status = reason === undefined || reason === null || reason === false || reason === '' ? null : reason;
  const factsLine = described ? (status ?? where) : null;
  const lineDescription = anatomy.description?.(item, catalog ? { narrow } : undefined) ?? null;
  const kindLabel = catalog ? anatomy.kindLabel?.(item) : null;
  // A mixed list's kind word runs on in the name's own line, right after it on its baseline (S10 catalogRow): it
  // wraps with the name and never floats to the row's end or squeezes the name.
  // A Collection's list rows are records (Sessions, stored items, files, installed things), so each name takes the record
  // title step, in a column and on a page alike (UI SYSTEM S2, J5 M2).
  // The title and its pending bar share it.
  const listTitleStep = HAPPIER_COLLECTION_LIST_TEXT.listRowTitle;
  const titleIdentifier = typeof anatomy.titleIdentifier === 'function' ? anatomy.titleIdentifier(item) : anatomy.titleIdentifier === true;
  const titleTruncates = typeof anatomy.titleTruncates === 'function' ? anatomy.titleTruncates(item) : anatomy.titleTruncates === true;
  const titleWraps = (catalog || props.wrapTitle === true) && !titleIdentifier && !titleTruncates;
  const suffixOnTitle = !catalog && anatomy.titleSuffixOnTitleLine?.(item) === true;
  const kindWord = kindLabel === undefined || kindLabel === null || kindLabel === '' ? null : (
    <HappierText variant="meta" tone="secondary" style={catalogKindWordStyle}>{`\u2002${kindLabel}`}</HappierText>
  );
  // A control under the title lies over the press target like the row's other controls.
  const layer = props.beneath === null && props.leading?.content == null ? rowLayerPointerEvents(anatomy) : ROW_LAYER_POINTER_EVENTS;
  const controls = anatomy.titleControls?.(item) ?? null;
  const controlsOnTitle = anatomy.titleControlsOnTitleLine === true && !catalog;
  const titleControl = controlsOnTitle && controls !== null && controls !== false && layer !== null
    ? <View pointerEvents={layer.control} style={titleControlsStyle}>{controls}</View> : null;
  const layeredTitleControl = Platform.OS !== 'web' && titleControl !== null;
  // A page row with nothing to say under its name this time (an empty byline, no line end, controls or meta beneath)
  // draws its name alone, on one centre line with its mark and columns, instead of an empty second line that lifts the
  // name and pads the row's foot (Services → Apps, UI refinements 11-16).
  const lineEmpty = page && !catalog && !singleLine && !described && isEmptySlot(where) && isEmptySlot(lineEnd)
    && isEmptySlot(controls) && (metaPlacement !== 'beneath' || metaOnRow);
  // A row's controls end its byline, beside the row's press target (see `titleControls`).
  // An anatomy's own node (a Machine's state line) gets the line's shrinkable frame, so its text truncates on a narrow
  // row instead of running past the row's edge (a React Native View does not shrink by default).
  const facts = (value: ReactNode, hasControls = false) => layer === null ? (
    value === null || value === undefined || value === false || typeof value === 'string' || typeof value === 'number'
      ? <SlotContent value={value} textStyle={secondLine} />
      : <View style={factsNodeFrameStyle}><SlotContent value={value} textStyle={secondLine} /></View>
  ) : (
    <>
      <View pointerEvents={hasControls ? layer.content : layer.leaf} style={whereWithControlsStyle}>
        <SlotContent value={value} textStyle={secondLine} />
      </View>
      {controls === null || controls === false || (described && status !== null) || controlsOnTitle ? null : (
        <View pointerEvents={layer.control} style={controlsStyle}>{controls}</View>
      )}
    </>
  );
  const title = anatomy.titlePending?.(item) === true ? <CollectionPendingTitle item={item} anatomy={anatomy} lineHeight={listTitleStep.lineHeight} /> : (
    <HappierText variant="label" tone={titleTone(anatomy, item)} {...(titleWraps ? {} : resolveCollectionTitleLine(item, anatomy, true))}
      style={[titleTextStyle, catalog || layeredTitleControl ? null : controlsOnTitle ? titleBesideControlsStyle : flexCellStyle,
        resolveHappierTextStepStyle(listTitleStep, typography), titleAlign,
        titleIdentifier ? { fontFamily: typography?.mono?.fontFamily ?? IDENTIFIER_FALLBACK_FONT } : null]}>
      <CollectionTitleText item={item} anatomy={anatomy} list oneLine={!titleWraps} />
      {kindWord}
    </HappierText>
  );
  return (
    <View pointerEvents={layer?.content} {...(catalog ? { onLayout: onCatalogRowLayout } : {})} style={[listRowContentStyle,
      page ? (pageRowInsetPx === HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx ? pageRowContentStyle
        : [pageRowContentStyle, { paddingLeft: pageRowInsetPx - 1 }]) : props.wrapTitle || (catalog && !props.travelling) ? { minHeight: props.height } : { height: props.height },
      page && !catalog ? pageBrowseRowStyle : null,
      // A page row with nothing after it ends on the page row's inset, where a sub-heading's action ends.
      page && props.ownsTrailingInset ? (pageRowInsetPx === HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx ? pageRowTrailingStyle
        : { paddingRight: pageRowInsetPx - 1 }) : null,
      catalog ? catalogRowContentStyle : null,
      catalog && !page ? catalogRowAirStyle : null,
      catalog && !page && !props.wrapTitle ? catalogSideRowContentStyle : null,
      props.wrapTitle && !page ? (props.ruledInsetPx !== null
        ? ruledStyle
        : (props.ownsTrailingInset ? props.restingStyles.trailing : props.restingStyles.content)) : null,
      props.directory ? (props.ownsTrailingInset ? catalogDirectoryRowTrailingStyle : catalogDirectoryRowContentStyle) : null,
      singleLine ? singleLineRowContentStyle : null,
      lineEmpty ? oneLinePageRowContentStyle : null]}>
      {props.leading === null ? null : (
        <View pointerEvents={props.leading.content === null ? 'none' : layer?.control}
          style={[treeLeadingStyle, { width: props.leading.width }]}>{props.leading.content}</View>
      )}
      {props.listHasLeading || hasMark || badge !== null ? (
        <View pointerEvents={leadingControl === null ? layer?.leaf : layer?.control}
          style={catalog ? (props.directory ? catalogDirectoryMarkStyle : catalogMarkStyle)
            : anatomy.glyphPicture !== undefined ? pictureGlyphStyle(anatomy.glyphPicture)
              : [glyphStyle, { justifyContent: 'flex-start' }, leadingGlyphStyle, labelScaledGlyphStyle]}>
          {badge !== null ? (
            <View style={glyphWithBadgeStyle}>
              {mark}
              <GlyphBadgePlate badge={badge} {...(anatomy.testID === undefined ? {} : { testID: `${anatomy.testID(item)}:glyph-badge` })} />
            </View>
          ) : leadingControl !== null && !catalog && leadingGlyphStyle === null ? <View style={glyphControlStyle}>{mark}</View>
            : !catalog && anatomy.glyphPicture !== undefined ? <View>{mark}{anatomy.pictureMark?.(item)}</View>
            : leadingControl !== null || catalog || !hasMark ? mark
            // The glyph stands beside the title, so it grows with the title's text (the rule core's rows use).
            : <HappierIconLabelGrowthContext.Provider value={labelTextGrowth}>{page || restingFlat ? mark
              : <MarkSlotGlyphPx glyphPx={TABLE.glyph}>{mark}</MarkSlotGlyphPx>}</HappierIconLabelGrowthContext.Provider>}
        </View>
      ) : null}
      <View
        pointerEvents={layer?.content}
        // The name and its lines stand on the row's centre with its mark and columns: a second line that has nothing to
        // show this time (a byline fact still without its value) never lifts the name above the cells (DR4 D1).
        style={[flexCellStyle, rowTextColumnStyle, { gap: page ? 2 : catalog ? CATALOG_ROW.rowGap : LIST_LINE_GAP }]}
        {...(meta === null ? {} : { onLayout: (event: HappierLayoutChangeEvent) => { placeMeta({ row: event.nativeEvent.layout.width }); } })}
      >
        {singleLine ? (
          <View pointerEvents={layer?.content} style={lineStyle}>
            <View pointerEvents={layer?.content} style={flexCellStyle}>
              {/* The table's own title line (label weight, suffix after it); a page section keeps its row title step. */}
              <TableTitle item={item} anatomy={anatomy} layer={layer} list {...(page ? { titleStyle: resolveHappierPageTextStyle('rowTitle', typography) } : {})} />
            </View>
            {/* A row-aligned meta stands in the row's end column instead (see `metaOnRow`). */}
            {metaCell === null || metaOnRow ? null : layer === null ? metaCell : <View pointerEvents={layer.leaf}>{metaCell}</View>}
            {age === null ? null : (
              <ListItemTrailingValue><HappierText variant="meta" tone="muted" numberOfLines={1} tabularNumbers>{age}</HappierText></ListItemTrailingValue>
            )}
          </View>
        ) : null}
        {singleLine ? null : <View pointerEvents={layeredTitleControl ? layer?.content : layer?.leaf} style={catalog ? catalogTitleLineStyle : props.wrapTitle && !suffixOnTitle ? wrappedTitleLineStyle : lineStyle}>
          {/* A catalog name, and an authored name on the resting page list, is never ellipsized: it wraps and the
              row grows above its floor (ST-5; a phone at large text, FIN-QA-LARGETEXT T1). A dense index row keeps one line. */}
          {suffixOnTitle ? (
            <View pointerEvents={layeredTitleControl ? layer?.leaf : undefined} style={flexCellStyle}>
              <TableTitle item={item} anatomy={anatomy} layer={null} list hideControls titleStyle={resolveHappierTextStepStyle(listTitleStep, typography)} />
            </View>
          ) : layeredTitleControl ? <View pointerEvents={layer?.leaf} style={titleBesideControlsStyle}>{title}</View> : title}
          {titleControl}
          {/* A catalog name keeps its natural width, so its meta grows to stand at the line's end; any other title fills
              the line and the meta keeps its own width (a growing meta took half of a phone row's title line). */}
          {metaPlacement === 'inline' && metaCell !== null && !metaOnRow ? (catalog ? <View style={catalogMetaInlineStyle}>{metaCell}</View> : metaCell) : null}
          {age === null ? null : (
            <ListItemTrailingValue><HappierText variant="meta" tone="muted" numberOfLines={1} tabularNumbers>{age}</HappierText></ListItemTrailingValue>
          )}
        </View>}
        {catalog && metaPlacement === 'beneath' && metaCell !== null ? (
          <View pointerEvents={layer?.leaf} style={catalogTitleFactsBeneathStyle}>{metaCell}</View>
        ) : null}
        {catalog ? (status !== null || lineDescription || (controls !== null && controls !== false) ? (
          <View pointerEvents={layer?.content} style={lineStyle}>
            {status === null ? null : <View pointerEvents={layer?.leaf} style={lineDescription ? catalogStatusStyle : flexCellStyle}><SlotContent value={status} textStyle={secondLine} /></View>}
            {lineDescription ? <HappierText variant="body" tone="secondary" numberOfLines={props.wrapTitle ? anatomy.descriptionLines ?? 2 : 1} style={[flexCellStyle, secondLine ?? null]}>{lineDescription}</HappierText> : null}
            {controls === null || controls === false ? null : <View pointerEvents={layer?.control} style={controlsStyle}>{controls}</View>}
          </View>
        ) : null) : described ? (
          <View pointerEvents={layer?.leaf} style={lineStyle}>
            <HappierText variant="body" tone="muted" numberOfLines={props.wrapTitle ? anatomy.descriptionLines ?? 2 : 1} style={[flexCellStyle, secondLine ?? null]}>
              {lineDescription ?? ''}
            </HappierText>
            {metaPlacement === 'beneath' && !metaOnRow ? metaCell : null}
          </View>
        ) : null}
        {catalog && where !== undefined && where !== null && where !== false && where !== '' ? (
          <View pointerEvents={layer?.content} style={lineStyle}>{facts(where, anatomy.bylineHasControls)}</View>
        ) : null}
        {catalog || singleLine || lineEmpty ? null : <AnimatedView value={props.secondLine.value} tracks={props.secondLine.tracks} style={lineStyle} {...(layer === null ? {} : { pointerEvents: layer.content })}>
          {described ? (
            <View pointerEvents={layer?.content} style={[flexCellStyle, lineStyle]}>{facts(factsLine, status === null && anatomy.bylineHasControls)}</View>
          ) : (
            <>
              {/* The facts and the line's end share the line by their natural widths: a long reason ("Not available with
                  your other choices · Low memory…") shortens beside the facts instead of erasing them (UI-ACCEPT-1107). */}
              <View pointerEvents={layer?.content} style={[sharedLineFactsStyle, lineStyle,
                page && controls !== null && controls !== false ? wrappingControlsLineStyle : null]}>{facts(where, anatomy.bylineHasControls)}</View>
              {lineEnd === undefined || lineEnd === null || lineEnd === false ? null : (
                <View pointerEvents={layer?.leaf} style={sharedLineEndStyle}><SlotContent value={lineEnd} textStyle={secondLine} /></View>
              )}
              {metaPlacement !== 'beneath' || metaOnRow ? null : layer === null ? metaCell : <View pointerEvents={layer.leaf}>{metaCell}</View>}
            </>
          )}
        </AnimatedView>}
        {props.listDetail ? (
          <AnimatedView value={props.secondLine.value} tracks={props.secondLine.tracks} style={lineStyle} {...(layer === null ? {} : { pointerEvents: layer.leaf })}>
            <SlotContent value={props.listDetail} tone="muted" textStyle={secondLine} />
          </AnimatedView>
        ) : null}
        {props.beneath === null ? null : <View pointerEvents={layer?.control} style={beneathStyle}>{props.beneath}</View>}
      </View>
      {metaOnRow ? <View pointerEvents={layer?.leaf} style={[rowMetaColumnStyle, singleLine && singleLineRowMetaColumnStyle]}>{metaCell}</View> : null}
      {props.listColumns.map((field) => (
        // A control column (a row's next step) is its own press target, and a row without that control leaves the
        // cell empty: a missing control is not a missing value, so it draws no dash.
        <View key={field.key} pointerEvents={field.control === true ? layer?.control : layer?.leaf} style={listColumnCellStyle(field, textScale)}
          {...(anatomy.testID === undefined ? {} : { testID: `${anatomy.testID(item)}:column:${field.key}` })}>
          {field.control === true ? field.render(item) : <TableCellValue value={field.render(item)} tabular textStyle={secondLine} />}
        </View>
      ))}
    </View>
  );
}

/**
 * Where a page list row's line runs, and the open peek under it: from the row's name (past the list's leading column)
 * to where its values end. A sheet's and a flat list's rows keep their section's edges; a list resting on a table's
 * sheet keeps its own text inset at both ends.
 */
function listRowRuleInset<Item>(stage: CollectionStage<Item>, section: ReturnType<typeof useHappierPageSection>) {
  const pageColumn = stage.pageSections || stage.ruledInsetPx === null;
  return happierPageRowDividerInset({
    rowInsetPx: stage.pageSections ? section?.rowInsetPx ?? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx
      : stage.ruledInsetPx ?? stage.restingTextInsetPx,
    leadingPx: !stage.listHasLeading ? 0 : stage.anatomy.glyphPicture !== undefined ? leadingGlyphPx(stage.anatomy)
      : pageColumn ? (stage.rowRole === 'catalogRow' ? CATALOG_ROW.markBox : HAPPIER_PAGE_METRICS.rowLeadingColumnPx) + HAPPIER_PAGE_METRICS.rowLeadingGapPx
      : leadingGlyphPx(stage.anatomy),
    framed: stage.pageSections ? section?.framed : false,
  });
}

/**
 * The glyph's corner plate: a ring of the row surface cuts it out of the glyph, and its own edge takes the
 * badge's tone. The ring and the plate are concentric.
 */
function GlyphBadgePlate(props: Readonly<{ badge: CollectionGlyphBadge; testID?: string }>): ReactElement {
  const theme = useHappierUiTheme();
  const tone = props.badge.tone;
  return (
    <View aria-hidden testID={props.testID} style={[glyphBadgeRingStyle, { backgroundColor: theme.colors.surface }]}>
      <View
        style={[glyphBadgePlateStyle, {
          backgroundColor: theme.colors.surface,
          borderColor: tone === undefined ? theme.colors.border : theme.colors[HAPPIER_TONE_COLOR_TOKEN[tone]],
        }]}
      >
        {'mark' in props.badge ? props.badge.mark(TABLE.glyphBadgeMark) : 'live' in props.badge
          ? <HappierStatusDot color={tone === undefined ? theme.colors.secondaryText : theme.colors[HAPPIER_TONE_COLOR_TOKEN[tone]]} isPulsing />
          : <PluginUiIconGlyph name={props.badge.icon} size={TABLE.glyphBadgeMark} tone={tone ?? 'secondary'} />}
      </View>
    </View>
  );
}

function useMotionDriver() {
  return useOptionalPluginUiPresentationHost()?.collectionMotion ?? HAPPIER_COLLECTION_INSTANT_MOTION;
}

function CollectionRow<Item>(props: Readonly<{ item: Item; itemKey: string; beforeBand: boolean; beforePeek: boolean }>): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  const stage = useStage<Item>();
  const translate = usePluginTranslation();
  const { AnimatedView } = useMotionDriver();
  const { itemKey } = props;
  const item = stage.useRowItem?.(props.item) ?? props.item;
  const { anatomy, metrics, geometry, transition, progress } = stage;
  const theme = useHappierUiTheme();
  const actions = stage.useRowActions?.(item) ?? NO_ROW_ACTIONS;
  const title = anatomy.title(item);
  const catalog = stage.rowRole === 'catalogRow';
  const listDetail = geometry === 'list' && !catalog ? anatomy.listDetail?.(item) ?? null : null;
  const description = catalog ? anatomy.description?.(item) : listDetail;
  const suppliedLabel = anatomy.accessibilityLabel(item);
  const accessibilityLabel = description && !suppliedLabel.includes(description)
    ? `${suppliedLabel}, ${description}` : suppliedLabel;
  const toggle = stage.toggleExpanded;
  const peekable = stage.expandable && anatomy.peek?.(item) != null;
  const rowActionsAtRest = useContext(HappierCollectionRowActionsAtRestContext);
  const pageSection = useHappierPageSection();
  // A list row's open peek is part of the row: the hairline moves beneath the peek (`CollectionPeek`).
  // So is a block of controls under the row, which draws that hairline itself.
  const block = actions.accessoryBelow === true && geometry === 'list' ? actions.accessory ?? null : null;
  const ruled = stage.dividedKeys?.has(itemKey) === true && !props.beforePeek;
  const divided = ruled && block === null;
  const reducedMotionPeek = useHappierUiAccessibility().reducedMotion;
  const rowAccessory = block === null ? actions.accessory : undefined;
  // On a narrow resting row a wrapping accessory goes under the title, on the text column (`ListCells`), so it never
  // squeezes the name nor wraps with the `⋯` onto a line of its own under the mark. Its cell stays (empty), so the
  // `⋯` keeps the title line's end and the row its press target.
  // The list beside its open detail is as narrow, and its rows' arrow stays at the title line's end as well.
  const beneath = actions.accessoryWraps === true && (stage.narrowRows || stage.composition === 'split') && geometry === 'list'
    && rowAccessory !== undefined && rowAccessory !== null ? rowAccessory : null;
  // One accessory cell in every geometry, even when it is empty beside a detail: a row whose cells come and go
  // would remount its press target, and table and split must keep the same row.
  // The anatomy's action is the list row's trailing action at rest; beside an open detail the list leaves it to the
  // detail (its primary). Its cell stays in every geometry so the row keeps its press target.
  const listAction = anatomy.action === undefined || geometry !== 'list' || (!catalog && stage.composition === 'split') ? null : anatomy.action(item);
  // A resting list (a phone, a narrow page) holds no empty cell: its rows run to the page's margin, and the
  // row's actions overlay its end (`HappierListItem`).
  const disclosureIndicator = stage.discloseDetail?.(item) === true
    // The one navigation chevron, as a row with `showChevron` draws it: an arrow is a pager's or a link's mark.
    ? <HappierChevron direction="right" color={theme.colors.secondaryText} size={resolveHappierIconSize('small')} />
    : null;
  const holdsNoCell = rowAccessory == null && listAction === null && disclosureIndicator === null;
  // A table row keeps the widest row control's slot whether or not it has a control of its own, so its figures stay
  // under their titles (Database Activity: only an active session can be cancelled).
  // A table that holds its rows' ⋯ at rest ends every row in a cell the row item lays out (its control, if any, then the
  // ⋯ when its menu has anything, the selection's Select included). That cell reports and holds the table's slot
  // (`restingEndCell`), so this one neither measures nor pads itself, and no row guesses whether its item draws a ⋯.
  // A page list with columns ends its rows in that cell too wherever its ⋯ stands in the row (a finger has no hover to
  // reveal it): without it the values stood left of their titles by the ⋯'s width.
  const precisePointer = useHappierPrecisePointer();
  // Rows that end in a figure end in that cell on every pointer: laid over the figure, the ⋯ made "59%" unreadable.
  // So does one whose rows end in their own value (a phone's sizes): a row without a ⋯ ends it where the others do.
  const restingActions = geometry === 'table' ? rowActionsAtRest || stage.trailingValueStays
    : stage.pageSections && !catalog && (stage.listColumns.length > 0
      ? rowActionsAtRest || stage.trailingValueStays || !precisePointer
      : anatomy.titleMetaAlign === 'row' && (rowActionsAtRest || !precisePointer));
  // A page list's rows keep that slot too, so a row's ⋯ never pushes its figure off the edge the others' share (R4-15,
  // Processes at 390: "9 MiB" stood 41 px left of the Happier row's memory).
  const slotted = (geometry === 'table' || (geometry === 'list' && stage.pageSections && !catalog)) && !restingActions;
  const tableSlot = slotted && stage.tableAccessorySlotPx > 0 ? { minWidth: stage.tableAccessorySlotPx } : null;
  // Rows whose text stands closer to their column's edge than a plain row's inset (a side pane's list) end their control
  // on that text edge too, under the figures and actions above them: the cell gives back the difference.
  const endOutsetPx = geometry === 'list' && !catalog && !stage.pageSections && stage.ruledInsetPx === null
    ? Math.max(0, theme.spacing.medium - stage.restingTextInsetPx) : 0;
  const accessory = holdsNoCell ? (tableSlot === null ? null : <View aria-hidden style={[lineStyle, tableSlot]} />) : (
    <View style={tableSlot !== null ? [lineStyle, tableSlot] : endOutsetPx > 0 ? [lineStyle, { marginEnd: -endOutsetPx }] : lineStyle} {...(slotted && actions.accessory !== undefined
      ? { onLayout: (event: HappierLayoutChangeEvent) => { stage.reportAccessoryWidth(event.nativeEvent.layout.width); } } : {})}>
      {listAction === null ? null : <View style={stage.directoryRow !== null
        ? { marginRight: DIRECTORY_ROW_INSET - theme.spacing.medium - (anatomy.actionContentEndInset?.(item) ?? 0) }
        : stage.ruledInsetPx === null ? listActionStyle : { marginRight: stage.ruledInsetPx - theme.spacing.medium }}>{listAction}</View>}
      {beneath === null ? rowAccessory : null}
      {disclosureIndicator}
    </View>
  );
  const travel = transition?.kind === 'travel' ? transition : null;
  const offset = travel === null ? 0 : travel.plan.offsets.get(itemKey) ?? 0;
  const height = geometry === 'table' ? metrics.tableRow - 2 : metrics.listRow - 2;
  // The list exposes a separate disclosure button. The table keeps its existing cell and keyboard targets.
  const treeStage = stage.tree;
  const node = treeStage?.showRows === true ? treeStage.nodes.get(itemKey) : undefined;
  const branchOpen = node !== undefined && treeStage !== null
    && isHappierCollectionTreeBranchOpen(treeStage.nodes, treeStage.openBranches, itemKey);
  const listDisclosure = geometry === 'list' && node !== undefined && node.childCount > 0;
  const disclosure = node === undefined || node.childCount === 0 || treeStage === null ? null : (
    <Pressable
      {...(listDisclosure ? {
        accessibilityRole: 'button',
        accessibilityLabel,
        accessibilityState: { expanded: branchOpen, disabled: node.held },
        'aria-expanded': branchOpen,
      } : { focusable: false })}
      disabled={node.held}
      {...(anatomy.testID === undefined ? {} : { testID: `${anatomy.testID(item)}:branch` })}
      onPress={(event) => {
        if (!listDisclosure) event.stopPropagation();
        treeStage.setBranchOpen(itemKey, !branchOpen);
      }}
      style={branchStyle}
    >
      <HappierDisclosureChevron expanded={branchOpen} color={theme.colors.mutedText} reducedMotion={reducedMotionPeek} />
    </Pressable>
  );
  const leading: TreeLeading | null = node === undefined || treeStage === null ? null : {
    width: ((anatomy.treeLevel?.(item) ?? node.depth) + 1) * TABLE.treeIndent,
    content: disclosure === null || listDisclosure ? disclosure
      : <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">{disclosure}</View>,
  };
  const treeFacts = useMemo<HappierCollectionTreeRowFacts | null>(() => (node === undefined ? null : {
    level: node.depth + 1,
    ...(node.childCount === 0 ? {} : { expanded: branchOpen }),
    posInSet: node.posInSet,
    setSize: node.setSize,
  }), [branchOpen, node]);
  const cursorColumn = useHappierCollectionCellCursorColumn(itemKey);
  const besidePressable = hasRowControls(anatomy) || beneath !== null || listDisclosure;
  const rowContents = geometry === 'table' ? (
    <TableCells item={item} itemKey={itemKey} height={height} grow={stage.growTableRows} textStyle={metrics.tableTextStyle} withTitle anatomy={anatomy} leading={leading}
      cursorColumn={cursorColumn} onColumnFocus={stage.onColumnFocus} />
  ) : (
    <View pointerEvents={anatomy.bylineHasControls || listDisclosure || (Platform.OS !== 'web' && besidePressable) ? HAPPIER_ROW_CONTENT_POINTER_EVENTS : undefined}>
      <ListCells
        item={item}
        anatomy={anatomy}
        leading={leading}
        rowRole={stage.rowRole}
        listHasLeading={stage.listHasLeading}
        height={height}
        secondLine={{ value: progress, tracks: travel === null ? NO_TRACKS : HAPPIER_COLLECTION_TRANSITION_TRACKS.secondLine }}
        listDetail={listDetail}
        AnimatedView={AnimatedView}
        wrapTitle={stage.wrapTitles}
        ruledInsetPx={stage.ruledInsetPx}
        restingTextInsetPx={stage.restingTextInsetPx}
        restingStyles={stage.restingStyles}
        pageSection={stage.pageSections}
        ownsTrailingInset={(stage.pageSections || stage.wrapTitles) && holdsNoCell && tableSlot === null
          && !(restingActions && stage.tableAccessorySlotPx > 0)}
        travelling={travel !== null}
        beneath={beneath}
        listColumns={stage.listColumns}
        bylineLayout={stage.bylineLayout}
        directory={stage.directoryRow !== null}
      />
      {travel === null ? null : (
        // The table's other columns, fading where they stood while the rows travel.
        <AnimatedView value={progress} tracks={HAPPIER_COLLECTION_TRANSITION_TRACKS.columns} style={overlayStyle} pointerEvents="none">
          <TableCells item={item} height={metrics.tableRow - 2} textStyle={metrics.tableTextStyle} withTitle={false} anatomy={anatomy}
            leading={treeStage === null ? null : { width: TABLE.treeIndent, content: null }} />
        </AnimatedView>
      )}
    </View>
  );
  const peekActionId = 'collection.peek';
  const secondaryActions = [
    ...(actions.onSecondaryAction === undefined ? [] : actions.secondaryActions ?? []),
    // The menu is already named for its row ("More actions for …"), so its item is the verb alone.
    ...(peekable ? [{ id: peekActionId, label: translate('happier.plugin-ui.collection.peekAction', 'Peek') }] : []),
  ];
  const onSecondaryAction = (id: string, selection?: PluginUiMenuSelection) => {
    if (id === peekActionId) toggle(itemKey);
    else actions.onSecondaryAction?.(id, selection);
  };
  const rowItem: ReactElement<ItemProps> = secondaryActions.length > 0 ? (
    <List.Item
      rowRole={geometry === 'list' ? stage.rowRole : 'item'}
      density={geometry === 'list' && stage.rowRole !== 'catalogRow' && isSingleLineListAnatomy(anatomy) ? 'tight' : 'compact'}
      showDivider={divided}
      accessibilityLabel={accessibilityLabel}
      {...(anatomy.accessibilityHint?.(item) === undefined ? {} : { accessibilityHint: anatomy.accessibilityHint(item) })}
      {...(anatomy.testID === undefined ? {} : { testID: anatomy.testID(item) })}
      {...(actions.busy === undefined ? {} : { busy: actions.busy })}
      {...(actions.accessoryWraps === undefined || beneath !== null ? {} : { accessoryWraps: actions.accessoryWraps })}
      {...(accessory === null ? {} : { accessory })}
      {...(besidePressable ? { contentBesidePressable: true } : {})}
      secondaryActions={secondaryActions}
      onSecondaryAction={onSecondaryAction}
      {...(actions.secondaryActionAccessibilityLabel === undefined
        ? {}
        : { secondaryActionAccessibilityLabel: actions.secondaryActionAccessibilityLabel })}
      {...(actions.secondaryActionsSheet === undefined ? {} : { secondaryActionsSheet: actions.secondaryActionsSheet })}
    >
      {rowContents}
    </List.Item>
  ) : (
    <List.Item
      rowRole={geometry === 'list' ? stage.rowRole : 'item'}
      density={geometry === 'list' && stage.rowRole !== 'catalogRow' && isSingleLineListAnatomy(anatomy) ? 'tight' : 'compact'}
      showDivider={divided}
      accessibilityLabel={accessibilityLabel}
      {...(anatomy.accessibilityHint?.(item) === undefined ? {} : { accessibilityHint: anatomy.accessibilityHint(item) })}
      {...(anatomy.testID === undefined ? {} : { testID: anatomy.testID(item) })}
      {...(actions.busy === undefined ? {} : { busy: actions.busy })}
      {...(actions.accessoryWraps === undefined || beneath !== null ? {} : { accessoryWraps: actions.accessoryWraps })}
      {...(accessory === null ? {} : { accessory })}
      {...(besidePressable ? { contentBesidePressable: true } : {})}
    >
      {rowContents}
    </List.Item>
  );
  // Page rows and virtualizer overscan stay mounted offscreen; the highlight reads physical visibility.
  const needsYou = anatomy.needsYou?.(item) ?? null;
  const rule = !divided || geometry !== 'list' ? null
    : stage.directoryRow === null ? listRowRuleInset(stage, pageSection)
    : stage.listHasLeading ? DIRECTORY_ROW_RULE : DIRECTORY_UNMARKED_ROW_RULE;
  const ruleStartPx = rule?.marginStart;
  const ruleEndPx = rule?.marginEnd;
  const tableRowContextValue = useMemo<HappierCollectionTableRowFacts>(() => {
    const facts = stage.directoryRow !== null && geometry === 'list' ? stage.directoryRow
      : stage.wrapTitles && !stage.restingRuled ? RESTING_LIST_ROW
      : catalog && geometry === 'list' && !stage.wrapTitles ? CATALOG_SIDE_ROW
      : geometry === 'table' ? {
        ...(props.beforeBand ? TABLE_ROW_BEFORE_BAND : TABLE_ROW),
        ruleStartPx: stage.tableRuleStartPx,
      }
      : props.beforeBand ? RULED_ROW_BEFORE_BAND
      : geometry === 'list' && stage.dividedKeys === null ? SIDE_LIST_ROW : RULED_ROW;
    if (!restingActions && (ruleStartPx === undefined || ruleEndPx === undefined)) return facts;
    return {
      ...facts,
      ...(restingActions ? { restingEndCell: { slotPx: stage.tableAccessorySlotPx, report: stage.reportAccessoryWidth },
        ...(stage.trailingValueStays ? { trailingValueStays: true } : null) } : null),
      ...(ruleStartPx === undefined || ruleEndPx === undefined ? null : { listRule: { startPx: ruleStartPx, endPx: ruleEndPx } }),
    };
  }, [
    ruleEndPx, ruleStartPx,
    catalog, geometry, props.beforeBand, restingActions,
    stage.directoryRow, stage.dividedKeys, stage.reportAccessoryWidth,
    stage.restingRuled, stage.tableAccessorySlotPx, stage.tableRuleStartPx, stage.trailingValueStays, stage.wrapTitles,
  ]);
  const destinationRow = (
    <HappierCollectionTableRowContext.Provider value={tableRowContextValue}>
      <HappierCollectionTreeRowContext.Provider value={treeFacts}>
        {/* Always this provider, so the row never remounts as the selected cell arrives or leaves. */}
        <HappierListRowFocusDelegatedContext.Provider value={cursorColumn !== undefined && geometry === 'table'}>
          {renderCollectionItemDestination(host, anatomy, item, rowItem)}
        </HappierListRowFocusDelegatedContext.Provider>
      </HappierCollectionTreeRowContext.Provider>
    </HappierCollectionTableRowContext.Provider>
  );
  return (
    <AnimatedView
      value={progress}
      tracks={travel === null ? NO_TRACKS : happierCollectionTravelTrack(offset)}
      {...(anatomy.testID === undefined ? {} : { testID: `${anatomy.testID(item)}:cell` })}
    >
      {needsYou === null ? null : <CollectionRowNeedsYouHighlightInViewport unopened={needsYou.unopened}
        {...(anatomy.testID === undefined ? {} : { testID: `${anatomy.testID(item)}:needs-you` })} />}
      {destinationRow}
      {block === null ? null : <CollectionRowBlock inset={listRowRuleInset(stage, pageSection)} ruled={ruled}>{block}</CollectionRowBlock>}
    </AnimatedView>
  );
}

/** A row's block of controls (`accessoryBelow`), on the row's text edge and closed by the hairline the row gave up. */
function CollectionRowBlock(props: Readonly<{ inset: Readonly<{ marginStart: number; marginEnd: number }>; ruled: boolean; children: ReactNode }>): ReactElement {
  const theme = useHappierUiTheme();
  const palette = useOptionalHappierUiPalette() ?? resolveHappierUiPalette(theme);
  return (
    <View style={[rowBlockStyle, { paddingStart: props.inset.marginStart, paddingEnd: props.inset.marginEnd }]}>
      {props.children}
      {props.ruled ? <View pointerEvents="none" style={[peekHairlineStyle, { backgroundColor: palette.rowDivider },
        { left: props.inset.marginStart, right: props.inset.marginEnd }]} /> : null}
    </View>
  );
}
const rowBlockStyle: HappierPortableStyle = { alignItems: 'flex-start', paddingBottom: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx };

/** Keeps a selected header's subscription in its own owner, in either existing placement. */
function CollectionOwnedDetailHeader(props: Readonly<{
  itemKey: HappierCollectionKey | null;
  mode: 'pane' | 'pushed';
  readHeader?: (key: HappierCollectionKey) => CollectionDetailHeader;
  useHeader?: (key: HappierCollectionKey | null) => CollectionDetailHeader | undefined;
  onClose: () => void;
  testID?: string;
  children?: ReactNode;
  placement?: PushedDetailHeaderPlacementInternal;
  backLabel?: string;
}>): ReactElement {
  const subscribed = props.useHeader?.(props.itemKey);
  const header = subscribed ?? (props.itemKey === null ? undefined : props.readHeader?.(props.itemKey));
  return props.mode === 'pane'
    ? <DetailsPane open={props.itemKey !== null} {...header} onClose={props.onClose} testID={props.testID}>
      {props.children}
    </DetailsPane>
    : <PushedDetailHeader {...header} onClose={props.onClose} testID={props.testID}
      {...(props.placement === undefined ? {} : { placement: props.placement })}
      {...(props.backLabel === undefined ? {} : { backLabel: props.backLabel })} />;
}

function CollectionPeek<Item>(props: Readonly<{ item: Item; itemKey: string }>): ReactElement {
  const stage = useStage<Item>();
  const item = stage.useRowItem?.(props.item) ?? props.item;
  const host = useOptionalPluginUiPresentationHost();
  const { reducedMotion } = useHappierUiAccessibility();
  const [open, setOpen] = useState(false);
  const expanded = stage.useExpanded(props.itemKey);
  // The cell mounts collapsed and opens on its first commit, so the reveal animates; it collapses in place
  // before the Collection releases the cell.
  useEffect(() => { setOpen(expanded); }, [expanded]);
  const onSettled = stage.onPeekSettled;
  const onPeekHeight = stage.onPeekHeight;
  const motion = host?.disclosureMotion ?? HAPPIER_INSTANT_DISCLOSURE_MOTION;
  const { AnimatedView } = useMotionDriver();
  const peekTheme = useHappierUiTheme();
  const peekPalette = useOptionalHappierUiPalette() ?? resolveHappierUiPalette(peekTheme);
  // A page row's peek starts at the row's text column and ends on its inset, the page row's anatomy; it closes the
  // row with the hairline the row gave up (none after a sheet's last row).
  const pageSection = useHappierPageSection();
  const pageRow = stage.geometry === 'list' && stage.pageSections;
  const pageRowInsetPx = pageSection?.rowInsetPx ?? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx;
  const pageRule = pageRow ? listRowRuleInset(stage, pageSection) : null;
  const ruled = !pageRow || stage.dividedKeys?.has(props.itemKey) === true;
  // While the rows travel the peek is a ghost: it takes no room in the list geometry, fades with the other table
  // columns and travels with its row from where the table had it. One structure in both modes, so the disclosure
  // stays mounted (and open) across the travel.
  const travel = stage.transition?.kind === 'travel' ? stage.transition : null;
  const ghost = travel !== null;
  const tracks = useMemo<HappierCollectionMotionTracks>(() => (travel === null ? NO_TRACKS : {
    ...HAPPIER_COLLECTION_TRANSITION_TRACKS.columns,
    ...happierCollectionTravelTrack(travel.plan.offsets.get(peekCellKey(props.itemKey)) ?? 0),
  }), [props.itemKey, travel]);
  return (
    <View style={ghost ? ghostCellStyle : null}>
      <AnimatedView
        value={stage.progress}
        tracks={tracks}
        style={ghost ? overlayStyle : null}
        pointerEvents={ghost ? 'none' : 'auto'}
        {...(stage.anatomy.testID === undefined ? {} : { testID: `${stage.anatomy.testID(item)}:peek-cell` })}
      >
        <View
          onLayout={(event: HappierLayoutChangeEvent) => {
            if (!ghost) onPeekHeight(props.itemKey, event.nativeEvent.layout.height);
          }}
        >
          <HappierDisclosure
            expanded={open}
            onExpandedChange={() => { stage.toggleExpanded(props.itemKey); }}
            header={null}
            showDivider={false}
            reducedMotion={reducedMotion || host?.disclosureMotion === undefined}
            motion={motion}
            onSettled={(settled) => { onSettled(props.itemKey, settled); }}
            {...(stage.anatomy.testID === undefined ? {} : { testID: `${stage.anatomy.testID(item)}:peek-body` })}
          >
            <View style={pageRule === null ? peekStyle
              : [pagePeekStyle, { paddingLeft: pageRule.marginStart, paddingRight: pageRowInsetPx }]}>{stage.anatomy.peek?.(item)}</View>
          </HappierDisclosure>
          {/* The peek closes its row's band with the same hairline a row draws (overlay, never layout). */}
          {ruled ? <View pointerEvents="none" style={[peekHairlineStyle, { backgroundColor: peekPalette.rowDivider },
            pageRule === null ? null : { left: pageRule.marginStart, right: pageRule.marginEnd }]} /> : null}
        </View>
      </AnimatedView>
    </View>
  );
}

const ghostCellStyle: HappierPortableStyle = { height: 0, overflow: 'visible', zIndex: 0 };
const peekHairlineStyle: HappierPortableStyle = { position: 'absolute', left: 0, right: 0, bottom: 0, height: 1 };
const groupStatementStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center' };
const groupStatementGlyphStyle: HappierPortableStyle = { width: TABLE.glyphBox + TABLE.glyphGap, alignItems: 'flex-start', justifyContent: 'center' };

const peekStyle: HappierPortableStyle = {
  paddingLeft: TABLE.insetStart + TABLE.glyphBox + TABLE.glyphGap,
  paddingRight: TABLE.insetTrailing,
  paddingTop: 4,
  paddingBottom: 14,
};
/** A page row's peek continues the row: no air above (the row's own foot is there), the browse row's foot below. */
const pagePeekStyle: HappierPortableStyle = { paddingBottom: HAPPIER_PAGE_METRICS.browseRowPaddingVerticalPx };

// Peek insertion changes the List's row positions. Retained cells keep their content identity;
// position-only updates must not execute their anatomy or row Actions again.
const CollectionCellView = memo(function CollectionCellView(props: Readonly<{ cell: CollectionCell<unknown> }>): ReactElement {
  const cell = props.cell;
  return cell.kind === 'item'
    ? <CollectionRow item={cell.item} itemKey={cell.key} beforeBand={cell.beforeBand} beforePeek={cell.beforePeek} />
    : cell.kind === 'statement' ? <CollectionGroupStatement text={cell.text} />
      : cell.kind === 'loading' ? <CollectionGroupLoadingRows rows={cell.rows} />
      : cell.kind === 'after' ? <View style={afterRowsStyle}>{cell.content}</View>
      : <CollectionPeek item={cell.item} itemKey={cell.itemKey} />;
});

/** An empty group's quiet line, on a row's geometry: the good-news mark in the glyph column, the words where titles start. */
function CollectionGroupStatement(props: Readonly<{ text: string }>): ReactElement {
  const stage = useStage<unknown>();
  const height = stage.geometry === 'table' ? stage.metrics.tableRow : stage.metrics.listRow;
  const ruled = stage.geometry === 'table' ? null : stage.ruledInsetPx ?? 0;
  return (
    <View style={[groupStatementStyle, { minHeight: height, paddingLeft: ruled ?? TABLE.insetStart, paddingRight: ruled ?? TABLE.insetTrailing }]}>
      <View style={groupStatementGlyphStyle}>
        <PluginUiIconGlyph name="check" size={resolveHappierIconSize('small')} tone="success" />
      </View>
      <HappierText variant="body" tone="secondary" numberOfLines={2} style={flexCellStyle}>{props.text}</HappierText>
    </View>
  );
}

/** A kept group's loading rows (`kind: 'loading'`): the shared loading rows at the stage's own row geometry. */
function CollectionGroupLoadingRows(props: Readonly<{ rows: number }>): ReactElement {
  const stage = useStage<unknown>();
  const theme = useHappierUiTheme();
  const testID = stage.collectionTestID;
  return (
    <CollectionSkeletonRows
      theme={theme}
      rowHeight={stage.geometry === 'table' ? stage.metrics.tableRow : stage.metrics.listRow}
      twoLines={stage.geometry === 'list'}
      viewportHeight={null}
      rows={props.rows}
      pageRun
      glyph={stage.anatomy.loadingGlyph !== false}
      glyphPicture={stage.anatomy.glyphPicture}
      catalog={stage.rowRole === 'catalogRow' && stage.geometry === 'list'}
      {...(stage.ruledInsetPx === null ? {} : { ruledInsetPx: stage.ruledInsetPx })}
      {...(testID === undefined ? {} : { testID })}
    />
  );
}

function renderCollectionCell(cell: CollectionCell<unknown>): ReactElement {
  return <CollectionCellView cell={cell} />;
}

const AFTER_ROWS_CELL_KEY = 'collection-after-rows';
/** The air an answer under the rows stands in, as an empty state stands in the empty pane. */
const afterRowsStyle: HappierPortableStyle = { paddingVertical: 32 };

function loadingCellKey(groupKey: string): string {
  return `collection-loading:${groupKey}`;
}

function statementCellKey(groupKey: string): string {
  return `collection-statement:${groupKey}`;
}

function readCellKey(cell: CollectionCell<unknown>): string {
  return cell.key;
}

function peekCellKey(key: string): string {
  return `collection-peek:${key}`;
}

function sectionCellKey(key: string): string {
  return `collection-section:${key}`;
}

function CollectionChoiceMark(): ReactElement {
  const selection = useContext(ListItemSelectionContext);
  const theme = useHappierUiTheme();
  return <HappierRadioMark selected={selection?.selected === true} disabled={selection?.activatable === false} theme={theme} />;
}

/**
 * The anatomy's glyph column holds the selection mark alone: no badge, and no control in the glyph's place. A row that
 * can't be chosen keeps its own glyph, because an empty mark says it can. A picture stays and carries the mark on its
 * corner: it is what a person chooses by, and its column is too wide for a mark alone.
 */
function withSelectionModeMarks<Item>(anatomy: HostCollectionAnatomy<Item>, isItemSelectable: ((item: Item) => boolean) | undefined): HostCollectionAnatomy<Item> {
  const { glyphBadge: _glyphBadge, leadingControl: _leadingControl, ...rest } = anatomy;
  const marked = (item: Item): boolean => isItemSelectable?.(item) !== false;
  if (anatomy.glyphPicture !== undefined) return { ...rest, pictureMark: item => marked(item) ? <PictureSelectionMark /> : null };
  return { ...rest, glyph: (item, layout) => marked(item) ? <CollectionSelectionMark /> : anatomy.glyph(item, layout), loadingGlyph: true };
}

/** Its own ground keeps the empty circle visible on every picture. */
function PictureSelectionMark(): ReactElement {
  const theme = useHappierUiTheme();
  return <View pointerEvents="none" style={[pictureSelectionMarkStyle, { backgroundColor: theme.colors.surface }]}><CollectionSelectionMark /></View>;
}

function CollectionSelectionMark(): ReactElement {
  const selection = useContext(ListItemSelectionContext);
  const renderMark = useOptionalPluginUiPresentationHost()?.renderListSelectionMark;
  const selected = selection?.selected === true;
  return <View pointerEvents="none">{renderMark ? renderMark({ selected })
    : <HappierCheckboxMark state={selected ? 'checked' : 'unchecked'} />}</View>;
}

export type HostCollectionProps<Item> = CollectionProps<Item> & Readonly<{
  anatomy: HostCollectionAnatomy<Item>;
  /** Keep nested rows and their disclosure when the Collection draws responsive list rows. */
  responsiveBranches?: boolean;
  /** Keep host interaction anchors mounted beyond the visible page window. */
  retainedRowKeys?: readonly string[];
  /** Host content driven by the page List/Table's exact, committed row keys. */
  renderVisibleRows?: RenderVisiblePageRows;
}>;

/** The public Collection uses the same renderer as the host Collection. */
export const Collection: <Item>(props: CollectionProps<Item>) => ReactElement = HostCollection;

export function HostCollection<Item>(props: HostCollectionProps<Item>): ReactElement {
  const { model } = props;
  const singleChoice = props.selection?.single;
  const theme = useHappierUiTheme();
  // A single choice leads each row with the one choice mark (lab `.fm-table`'s radio column) in the glyph
  // column; the row itself owns the radio role, its checked state and the keyboard. A grid card already marks
  // the chosen card with its ring (a visual picker's one mark), so it keeps its own glyph: a radio beside the
  // ring says the same fact twice.
  const ringMarksChoice = props.presentation === 'grid' || props.presentation === 'flow';
  // The person's Columns choice picks and orders the fields once, here; the table, the list's end columns and the
  // byline then draw the chosen fields unchanged, and the width owner still decides which of them fit.
  const { fields: shownFields, pinnedKeys, hiddenKeys: hiddenColumnKeys } = useCollectionShownFields(props.anatomy.fields, props.columns);
  const chosenAnatomy = useMemo<HostCollectionAnatomy<Item>>(() => shownFields === props.anatomy.fields ? props.anatomy
    : { ...props.anatomy, fields: shownFields }, [props.anatomy, shownFields]);
  // In selection mode every row that can be chosen leads with the selection mark in the glyph's column (a table gains that column while
  // the mode lasts); a grid card marks its chosen cards with its ring instead.
  const selectionModeMarks = useListMultiSelectionStoreSnapshot(props.selection?.multiple?.store ?? null).isSelectionMode
    && !ringMarksChoice;
  const markedSelectable = props.selection?.multiple?.isItemSelectable;
  const anatomy = useMemo<HostCollectionAnatomy<Item>>(() => singleChoice === undefined ? selectionModeMarks
    ? withSelectionModeMarks(chosenAnatomy, markedSelectable) : chosenAnatomy : {
    ...chosenAnatomy,
    destination: undefined,
    ...(ringMarksChoice ? {} : { glyph: () => <CollectionChoiceMark /> }),
    reason: (item) => singleChoice.unavailableReason?.(item) ?? chosenAnatomy.reason?.(item),
  }, [chosenAnatomy, markedSelectable, ringMarksChoice, selectionModeMarks, singleChoice?.unavailableReason, singleChoice === undefined]);
  const translate = usePluginTranslation();
  const accessibility = useHappierUiAccessibility();
  const typography = useOptionalHappierUiTypography();
  const platform = useOptionalHappierUiPlatform();
  const driver = useMotionDriver();
  const rowRole = resolveHappierCollectionRowRole({ rowRole: anatomy.rowRole, hasDescription: anatomy.description !== undefined });
  const metrics = useRowMetrics(anatomy.description !== undefined, rowRole === 'catalogRow',
    isSingleLineListAnatomy(anatomy), anatomy.listDetail !== undefined, props.groupGapPx, anatomy.glyphPicture?.heightPx);
  const presentation = props.presentation ?? 'table';
  const detail = props.detail ?? 'auto';
  // A page-sized collection scrolls its header, items and footer with the containing page.
  const pageTracker = useOptionalPluginUiScrollActivityTracker();
  const palette = useOptionalHappierUiPalette();
  const enclosingPageSheet = useHappierPageSection();
  // The person's section style (Appearance), read where every page section reads it: a page collection draws its own
  // sheet only when they chose cards (R4-18), never by a rule of its own.
  const sectionStyleCards = useContext(HappierPageSectionDefaultSurfaceContext) === 'sheet';
  const containingMaterial = useContainingHappierMaterialRole();
  const paintColor = useHappierMaterialColorResolver();
  // A widget's body is the card: its rows stand on the body's edge, parted by hairlines, with no sheet of their own (lab `rw` C, LB).
  const onBodyEdge = useContext(HappierBodyEdgeContext);
  const grouped = model.sections.some((section) => section.group !== null && section.group.title !== '');
  // Tables, catalog directories, sheet sections and responsive trees can window in their containing page.
  const pageWindowed = props.scroll === 'page-virtualized' && pageTracker?.scrollToOffset !== undefined;
  const windowsDirectory = presentation === 'list' && rowRole === 'catalogRow' && palette !== null && !onBodyEdge
    && !(grouped && (props.summaryRows?.length ?? 0) > 0);
  const windowsPageList = presentation === 'list' && rowRole !== 'catalogRow' && palette !== null && !onBodyEdge
    && (grouped || model.sections.length === 0 || props.responsiveBranches === true)
    && (props.summaryRows?.length ?? 0) === 0 && !model.sections.some((section) => section.group?.section !== undefined);
  const pageVirtualized = pageWindowed && (presentation === 'table' || windowsDirectory || windowsPageList);
  // Without the page's tracker a directory still scrolls with its page, every row mounted; only a table falls back to scrolling itself.
  const pageScroll = props.scroll === 'page' || pageVirtualized || (props.scroll === 'page-virtualized' && (windowsDirectory || windowsPageList));
  const continuationEntries = model.window.kind === 'partial' ? model.window.continuations : undefined;
  const continuationRowCount = model.keys.length;
  const continuationReach = useMemo(() => new Map(continuationEntries
    ?.filter(entry => entry.whenVisible && continuationRowCount > 0)
    .map(entry => [entry.key, (
      <CollectionRowVisibility key={entry.key} testID={props.testID === undefined ? undefined : `${props.testID}:continuation:${entry.key}:reach`}>
        <CollectionContinuationReach load={entry.load} busy={entry.busy === true} rows={continuationRowCount} />
      </CollectionRowVisibility>
    )] as const)), [continuationEntries, continuationRowCount, props.testID]);
  const afterRows = useMemo(() => {
    if (pageScroll || !continuationReach.size) return props.afterRows;
    return <>{[...continuationReach.values()]}{props.afterRows}</>;
  }, [continuationReach, pageScroll, props.afterRows]);
  // A page-scrolling list sits among the page's other sections, so its groups take the page section anatomy:
  // a section title above one sheet of rows, not a dense list's caption band.
  const pageSections = pageScroll && presentation === 'list' && palette !== null && !onBodyEdge;
  // Totals sum every group, so a page list that has them is one table: its groups are bands on one sheet under the
  // sheet's bar, closed by the totals (lab `rp` Hp), never separate page sections with the totals left off a sheet.
  const pageTable = pageSections && grouped && (props.summaryRows?.length ?? 0) > 0;
  // A page-scrolled table or list windows its rows in the page's scroller too, whenever List finds that scroller
  // tracked; a totals table's one sheet and a widget body's rows stay whole.
  const pageWindows = pageVirtualized
    || (props.scroll === 'page' && (presentation === 'table' || presentation === 'list') && !onBodyEdge && !pageTable);

  // ---- measured geometry: the split owner's pure rule, never a device label ----
  const [size, setSize] = useState<Readonly<{ width: number; height: number }> | null>(null);
  const [pageViewportHeight, setPageViewportHeight] = useState<number | null>(null);
  const onPageViewportLayout = useCallback((event: HappierLayoutChangeEvent) => {
    setPageViewportHeight(event.nativeEvent.layout.height);
  }, []);
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((current) => (current !== null && current.width === width && current.height === height ? current : { width, height }));
  }, []);
  // The web layout callback arrives a frame or more after the first paint, so a grid would paint its space empty and its
  // cards later. The stage reads its own layout box once before that paint (offset sizes, as the callback reports them:
  // untouched by an opening dialog's scale); the callback then only confirms or corrects it.
  const stageRef = useRef<View | null>(null);
  // Simple page-scrolled lists with no detail split, directory columns, or end-column fields never change
  // composition from initial width; skip the synchronous forced offsetWidth reflow and mount rows immediately.
  const hasListColumnFields = anatomy.fields?.some((field) => field.listColumn === true) === true;
  const needsPrePaintMeasure = Platform.OS === 'web' && (
    presentation !== 'list'
    || props.renderDetail !== undefined
    || rowRole === 'catalogRow'
    || hasListColumnFields
    || !pageScroll
  );
  // Rows mount once, in the composition that measurement decides: on web the first pass draws the stage without its
  // rows, the box read below settles the composition, and the rows arrive before the browser paints. Where no box
  // can be read before paint (a hidden host), the rows land at once in the unmeasured composition, as on native.
  const [rowsReleased, setRowsReleased] = useState(!needsPrePaintMeasure);
  const hasCommittedReleasedRowsRef = useRef(rowsReleased);
  const boxUnreadBeforePaint = useRef(false);
  useLayoutEffect(() => {
    if (!needsPrePaintMeasure || size !== null) return;
    const node = stageRef.current as unknown as { offsetWidth?: number; offsetHeight?: number } | null;
    const width = node?.offsetWidth ?? 0;
    if (width > 0) {
      setSize({ width, height: node?.offsetHeight ?? 0 });
      setRowsReleased(true);
    } else {
      boxUnreadBeforePaint.current = true;
      setRowsReleased(true);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the first measurement only
  }, []);
  // The page stage grows with its rows. Loading placeholders fill the bounded viewport,
  // never that content height (which would grow the placeholders on every layout).
  const viewportHeight = pageScroll ? pageViewportHeight : size?.height ?? null;
  const railSizing = useCollectionRailSizing(props);
  const railLabels = useCollectionRailLabels(props.labels);
  const { layout: geometry, resize: railResize } = useResizableListDetailGeometry({
    ...railSizing,
    availableWidth: size?.width ?? null,
    minListWidth: props.minListWidth,
    minDetailWidth: props.minDetailWidth,
    preferredListRatio: props.preferredListRatio,
    gap: 0,
  });
  // Choose the container on open and retain it across resizing. A fresh phone open pushes in-page;
  // an already-open app pane fills the viewport without reparenting the detail's local owners.
  const detailsPaneHost = useOptionalPluginUiPresentationHost()?.detailsPane ?? null;
  const paneHost = detailsPaneHost !== null && detail === 'auto' && props.renderDetail !== undefined;
  const openKey = props.detailOpenIntent === 'landing' && (geometry?.mode !== 'split' || paneHost) ? null : model.openKey;
  const openRowReveal = useMemo(() => openKey === null ? undefined : { key: openKey }, [openKey]);
  const panePlacement = useDetailsPanePlacement(paneHost && openKey !== null);
  const pane = panePlacement.inPane && paneHost;
  // The table fits where it clears the list minimum AND can still show a column beside the title: a table that
  // is a title column alone is the list with less in it, so there the rows recompose (COLLECTION.md "Phones").
  // Everything a row draws after its cells, the row's own end inset included, so a header and a skeleton keep the rows' columns.
  // A row's own control can be wider than the ⋯ (Database Activity's "Cancel activity"): the widest one a table row
  // lays out sets the slot, so every title stays over its figures. It only grows, so a scroll never shifts the columns.
  const [measuredAccessoryWidth, setMeasuredAccessoryWidth] = useState(0);
  const reportAccessoryWidth = useCallback((width: number) => {
    setMeasuredAccessoryWidth((held) => (width > held ? width : held));
  }, []);
  // The row draws the gap after its control: its section's inset, or its own off a section (`HappierListItem`).
  const tableSlotGapPx = enclosingPageSheet?.rowInsetPx ?? theme.spacing.medium;
  const rowAccessoryWidth = measuredAccessoryWidth === 0 ? 0 : measuredAccessoryWidth + tableSlotGapPx;
  const tableValueEndPx = rowValueEndPx(TABLE.insetEnd + 1, measuredAccessoryWidth, tableSlotGapPx);
  // A nested table leads every row with the disclosure slot (an owner's depth); the list draws owners only.
  const tree = presentation === 'table' || presentation === 'list' ? model.tree : null;
  const treeLeadingWidth = tree !== null && presentation === 'table' ? TABLE.treeIndent + TABLE.gap : 0;
  const sectionsForColumns = presentation === 'table' || pageSections ? model.sections : null;
  const selectedField = props.tableCells?.selected?.columnKey;
  const [focusedColumn, setFocusedColumn] = useState<string | null>(null);
  const updateFocusedColumn = useCallback((key: string, focused: boolean) =>
    setFocusedColumn(previous => focused ? key : previous === key ? null : previous), []);
  const [columnResult, setColumnResult] = useState(() => ({
    anatomy, sections: sectionsForColumns, pinnedKeys, selectedField, focusedColumn,
    decision: sectionsForColumns === null ? EMPTY_COLUMN_DECISION
      : resolveColumns(anatomy, sectionsForColumns, pinnedKeys, selectedField, focusedColumn, EMPTY_COLUMN_DECISION),
  }));
  if (columnResult.anatomy !== anatomy || columnResult.sections !== sectionsForColumns
    || columnResult.pinnedKeys !== pinnedKeys || columnResult.selectedField !== selectedField
    || columnResult.focusedColumn !== focusedColumn) {
    setColumnResult({
      anatomy, sections: sectionsForColumns, pinnedKeys, selectedField, focusedColumn,
      decision: sectionsForColumns === null ? EMPTY_COLUMN_DECISION
        : resolveColumns(anatomy, sectionsForColumns, pinnedKeys, selectedField, focusedColumn, columnResult.decision),
    });
  }
  const hiddenColumns = columnResult.decision.hidden;
  // Table or list is structural: the width and the declared columns, never which columns the rows loaded so far
  // happen to fill. A window that streams in (a pinned row first, the rest after) would otherwise recompose the rows
  // and mount the header under them once a later row fills a narrow column (delta check 41 A5). Empty columns still
  // give their width to the title inside the table.
  // Held on its own inputs: a cell move, a selection or a scroll changes none of them.
  const stageWidth = size?.width ?? null;
  const tableFits = useMemo(() => stageWidth === null ? null : stageWidth >= props.minListWidth
    && tableShowsBesideTitle(anatomy, EMPTY_COLUMN_DECISION.hidden, stageWidth, accessibility.textScale, rowAccessoryWidth, treeLeadingWidth),
  [accessibility.textScale, anatomy, props.minListWidth, rowAccessoryWidth, stageWidth, treeLeadingWidth]);
  const target = resolveHappierCollectionComposition({
    presentation,
    detail,
    splitFits: geometry === null ? null : geometry.mode === 'split',
    tableFits,
    pane,
    paneHost,
    open: openKey !== null,
  });

  // ---- the cells and their exact heights, for the shared-element plan ----
  const peekHeights = useRef(new Map<string, number>());
  const [closingPeeks, setClosingPeeks] = useState<ReadonlySet<string>>(() => new Set());
  const cellsRef = useRef<readonly HappierCollectionTransitionCell[]>([]);

  // ---- the composition, and the transition between the table and the split ----
  // Beside the open host pane the list is the split's list: the same travel, with the detail in the pane.
  const besidePane = pane && target === 'list' && openKey !== null;
  const besideDetail = target === 'split' || besidePane;
  // Whether the list on screen came from opening beside the pane, so closing travels back to the table.
  const besidePaneRef = useRef(besidePane);
  // One progress for the open item's container: 1 is the list beside the detail, 0 the resting view.
  const progress = driver.useValue(besideDetail ? 1 : 0);
  // Where focus returns once a detail closes: the row or card that opened it (a new object per request).
  const [view, setView] = useState<CollectionView>(() => ({ composition: target, transition: null, scrollRequest: null }));
  // Before rows have ever committed to the DOM, settle the post-measurement initial composition
  // synchronously in the same render pass so rows mount once in `target` without an intermediate commit.
  if (!hasCommittedReleasedRowsRef.current && rowsReleased && view.composition !== target && view.transition === null) {
    setView({ composition: target, transition: null, scrollRequest: null });
  }
  const viewRef = useRef(view);
  viewRef.current = view;
  const { viewport, scrollRequest: viewportScrollRequest } = useHappierCollectionViewport(model, presentation);
  const scrollOffsetRef = viewport.offsetRef;
  const lastOpenKeyRef = useRef<HappierCollectionKey | null>(openKey);
  if (openKey !== null) lastOpenKeyRef.current = openKey;
  const reducedMotion = accessibility.reducedMotion;

  useLayoutEffect(() => {
    const current = viewRef.current;
    if (current.composition === target && current.transition === null) return;
    const wasBesidePane = besidePaneRef.current;
    besidePaneRef.current = besidePane;
    const opening = besideDetail && current.composition === 'table';
    const closing = target === 'table'
      && (current.composition === 'split' || (current.composition === 'list' && wasBesidePane));
    const anchorKey = opening ? openKey : lastOpenKeyRef.current;
    // A data grid keeps its geometry beside the detail, so nothing travels: it lands at once.
    if ((!opening && !closing) || anchorKey === null || size === null || anatomy.columnsOverflow === 'scroll') {
      // Any other change (a resize across the split minimum, the first measurement, a view switch) lands at once.
      progress.cancel();
      progress.set(besideDetail ? 1 : 0);
      setView({ composition: target, transition: null, scrollRequest: null });
      // Closing a pushed detail over cards gives focus back to the card that opened it.
      return;
    }
    const kind: 'travel' | 'fade' = reducedMotion || driver.durationsMs.open === 0 ? 'fade' : 'travel';
    const previous = current.transition;
    const plan = previous !== null && previous.kind === kind && previous.anchorKey === anchorKey
      ? previous.plan
      : planHappierCollectionTransitionOffsets({
      cells: cellsRef.current,
      anchorKey,
      scroll: { geometry: current.composition === 'table' && current.transition === null ? 'table' : 'list', offset: scrollOffsetRef.current },
      viewportHeight: size.height,
    });
    const transition: CollectionTransition = { kind, anchorKey, plan };
    const toSplit = besideDetail;
    const end = toSplit ? 1 : 0;
    if (kind === 'travel') {
      // The rows move from wherever they are on screen: a reversal re-targets from the presentation value.
      const value = progress.get();
      setView({
        composition: target,
        transition,
        // Opening from rest switches to list geometry now, so the list scrolls where the opened row keeps its y.
        scrollRequest: toSplit && current.transition === null ? { offset: plan.listScroll } : current.scrollRequest,
      });
      progress.animateTo(end, (toSplit ? driver.durationsMs.open : driver.durationsMs.close) * Math.abs(end - value), (finished) => {
        if (!finished) return;
        setView((settled) => ({
          composition: settled.composition,
          transition: null,
          scrollRequest: settled.composition === 'table' ? { offset: plan.tableScroll } : settled.scrollRequest,
        }));
      });
      return;
    }
    // Reduced motion: the leaving composition fades out, then the arriving one fades in. Never both at once.
    const half = driver.durationsMs.reducedMotion / 2;
    const leaving = toSplit ? 'table' : current.composition;
    const value = progress.get();
    const midpoint = 0.5;
    const arrive = () => {
      setView({
        composition: target,
        transition,
        scrollRequest: { offset: toSplit ? plan.listScroll : plan.tableScroll },
      });
      progress.animateTo(end, half, (finished) => {
        if (!finished) return;
        setView((settled) => ({ composition: settled.composition, transition: null, scrollRequest: settled.scrollRequest }));
      });
    };
    const stillLeaving = toSplit ? value < midpoint : value > midpoint;
    if (!stillLeaving) {
      arrive();
      return;
    }
    setView({ composition: leaving, transition, scrollRequest: current.scrollRequest });
    progress.animateTo(midpoint, half * Math.abs(midpoint - value) * 2, (finished) => {
      if (finished) arrive();
    });
    // `openKey` and `size` are read at the moment the target changes; they do not re-run a settled transition.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  useLayoutEffect(() => {
    if (rowsReleased) {
      hasCommittedReleasedRowsRef.current = true;
      return;
    }
    if (view.composition !== target || view.transition !== null) return;
    if (size !== null || boxUnreadBeforePaint.current) setRowsReleased(true);
  }, [rowsReleased, size, target, view.composition, view.transition]);

  const composition = view.composition;
  const transition = view.transition;
  const cards = presentation === 'board' || presentation === 'grid';
  // A data grid keeps its columns beside an open detail (lab dbBrowse fk): its rows never become list rows there.
  const gridScroll = anatomy.columnsOverflow === 'scroll' && presentation === 'table';
  // A standalone page table can keep multiline controls in the row's normal flow.
  const growTableRows = (gridScroll || anatomy.tableRowHeight === 'content') && props.scroll === 'page' && detail === 'none';
  const gridBesideDetail = gridScroll && (composition === 'split' || (composition === 'list' && pane && openKey !== null));
  const rowGeometry: 'table' | 'list' = transition?.kind === 'travel' || (composition !== 'table' && !gridBesideDetail) ? 'list' : 'table';
  const layoutMode = resolveHappierCollectionLayoutState(geometry).mode;
  // The host's external page scroller still owns its pages. A built-in split gives each column a bounded viewport.
  const hasHostedScroller = useOptionalPluginUiPresentationHost()?.renderPageScroller !== undefined;
  const containedSplit = pageScroll && !pageVirtualized && !onBodyEdge && !hasHostedScroller && !pane && target === 'split';
  const listOnPage = pageScroll && !containedSplit;
  const pageBoard = listOnPage && presentation === 'board';
  const discloseDetail = useMemo(() => layoutMode === 'stacked' && composition === 'list' && detail === 'auto' &&
    props.renderDetail !== undefined && singleChoice === undefined
    ? (item: Item) => props.selection?.isItemActivatable?.(item) !== false : undefined,
  [layoutMode, composition, detail, props.renderDetail, props.selection?.isItemActivatable, singleChoice]);
  const publishedComposition: HappierCollectionComposition = rowGeometry === 'table' ? 'table' : composition === 'table' ? 'list' : composition;
  const detailBeside = publishedComposition === 'split';
  const layoutState = useMemo(() => ({ mode: layoutMode, composition: publishedComposition, detailBeside }), [detailBeside, layoutMode, publishedComposition]);

  // A page of catalog rows is a directory (S10 Store/Installed): sections on the page itself, two columns where a
  // column still holds a row, never a sheet or hairlines. Its wide lines keep one-line descriptions.
  const catalogDirectory = rowRole === 'catalogRow' && rowGeometry === 'list' && pageSections && !pageTable;
  const directoryColumns = catalogDirectory
    && (size?.width ?? 0) >= 2 * CATALOG_ROW.directoryColumnMinWidth + CATALOG_ROW.directoryColumnGap ? 2 : 1;
  const wrapTitles = composition === 'list' && transition === null && !besideDetail && directoryColumns === 1;
  // A directory's section titles stand on the page text edge, with the page title and the rows' marks.
  const directoryHeadingInsetPx = HAPPIER_PAGE_METRICS.pageTextInsetPx - useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.sheetInsetPx);
  // Its rows' content stands on that same edge at both ends, inside a fill that keeps the page row's inset around it.
  const directoryRow = useMemo<HappierCollectionTableRowFacts | null>(() => (catalogDirectory
    ? { hairline: true, insetFill: true, fillInsetPx: resolveHappierCatalogDirectoryRowEdges(directoryHeadingInsetPx).fillInsetPx } : null),
  [catalogDirectory, directoryHeadingInsetPx]);
  const restingRows = useContext(HappierCollectionRestingRowsContext);
  const ruledInsetPx = wrapTitles && restingRows !== 'air' ? ruledRowInset(theme, restingRows) : null;
  const restingRuled = wrapTitles && restingRows === 'ruled';
  const columnEdgePx = useHappierColumnEdgePx();
  // The page sheet edge, less what the page's column already draws (a plugin page's column owns it, so the
  // toolbar above and the sheets below share one edge instead of the sheets insetting a second time).
  const pageSheetInsetPx = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.sheetInsetPx);
  // What is left from the sheet edge to the page text edge, where a list with no sheet of its own stands: the optical
  // inset, or nothing where the column already draws the text edge (a detail's body).
  const flatTextInsetPx = Math.max(0, HAPPIER_PAGE_METRICS.pageTextInsetPx - columnEdgePx - pageSheetInsetPx);
  // Where the column already drew more than the row gutter (a page section's sheet edge), the table reaches back into it:
  // its fills keep the gutter and its text the page text edge, wherever on the page it is mounted. A resting list
  // insets its own text from the column instead (`restingTextInsetPx`), and a card's body keeps its edge.
  const pageGutterRemainderPx = useHappierColumnEdgeRemainder(HAPPIER_COLLECTION_LIST_METRICS.rowInset);
  const pageGutterInsetPx = wrapTitles || onBodyEdge ? pageGutterRemainderPx
    : HAPPIER_COLLECTION_LIST_METRICS.rowInset - columnEdgePx;
  const narrowRowWidth = isHappierPageRowNarrow(size?.width ?? null);
  const narrowRows = wrapTitles && narrowRowWidth;
  // Standalone tables lie on the page. A section's sheet, if present, supplies the one outer frame.
  // Rows lie flat (DESIGN.md "Rows lie flat; a card is for one thing"): a page collection takes its own sheet only when
  // the person chose card sections, as every page section does. Then a wide page-section list sits on its sheet, and
  // totals sum every row, so a page collection that closes on them is one table on one sheet, wide or listed, grouped
  // or not, rather than gaining and losing its sheet with its data (lab `rp` Hp, machine-surfaces b2).
  const hasTotals = (props.summaryRows?.length ?? 0) > 0;
  const totalsTable = pageScroll && hasTotals;
  const standalonePageTable = palette !== null && enclosingPageSheet === null && !onBodyEdge && !catalogDirectory
    && (rowGeometry === 'table' ? totalsTable : pageSections && (!narrowRows || totalsTable));
  const sheetTable = standalonePageTable && sectionStyleCards;
  // A standalone page table has the page sheet edge even when it recomposes as a list, and so does every table in its
  // sheet. A section's sheet already owns that edge (the configurator's size table, a Machine's Sandboxes list): the
  // rows share its content edge with the section's own rows and actions (MACH-UI-GAPS-1120).
  const stageOnSheetEdge = enclosingPageSheet === null
    && (pageSections || sheetTable || (pageScroll && presentation === 'table' && palette !== null));
  // A table laid in a flat section (open rows, no card) stands on the section's text edges: its glyphs and figures
  // there, and its header and totals rules between them, never across the bleed its row fills reach into (DESIGN.md
  // "One list-row rule", R4-8: Using the most ran 408-1344 under a section ruled 424-1328). A card keeps its own edges.
  const flatSectionTable = enclosingPageSheet !== null && enclosingPageSheet.framed === false && rowGeometry === 'table';
  const flatSectionTableInsetPx = flatSectionTable ? Math.max(0, (enclosingPageSheet?.rowInsetPx ?? 0) - TABLE.insetStart) : 0;
  // A page table with no sheet of its own lies on the page like any table: its row fills on the column's row gutter and
  // its text on the page text edge with the title (lab polish-1130 D12/D16: fill 8, text 20), not a sheet inset further
  // in. A sheet the collection draws (page sections, a totals table) keeps the sheet edge.
  const stageEdgeInsetPx = pageSections || sheetTable ? pageSheetInsetPx : pageGutterInsetPx;
  // Resting as the list (a phone), that table's rows stand on the same page text edge from wherever the stage stands.
  const restingOnPageSheet = wrapTitles && stageOnSheetEdge && !pageSections;
  // Listed in a navigation column (inside a `HappierCollectionList`, not a section's sheet), the resting list stands on
  // the column's edges as the column's own rows and group labels do: fills on its row gutter, row text and group
  // headings on its content inset, under the column's title (L2: they stood at 12 and 4 under a title at 20).
  const inColumnList = useHappierCollectionListRow() && enclosingPageSheet === null;
  // In a flat section it stands on that section's text edge, as its table does (`flatSectionTableInsetPx`).
  const restingTextInsetPx = inColumnList ? resolveHappierCollectionListRowPadding().paddingLeft
    : enclosingPageSheet?.framed === false ? enclosingPageSheet.rowInsetPx
    : resolveRestingTextInsetPx(restingOnPageSheet ? columnEdgePx + stageEdgeInsetPx : columnEdgePx);
  // A group heading is not inside a row's gutter, so in a column it takes the whole content inset.
  const restingHeadingInsetPx = inColumnList ? HAPPIER_COLLECTION_LIST_METRICS.contentInset : restingTextInsetPx;
  const restingStyles = useMemo(() => restingListContentStyles(restingTextInsetPx), [restingTextInsetPx]);
  // A page-section list's `listColumn` fields stand as end columns where the row has room (never on a phone, where the
  // byline carries them); a page table keeps its own bar. A card's rows (a widget body's edge) take them the same way
  // where the card is wide enough (lab Checks: the last checks and the result beside each name).
  const cardRows = onBodyEdge && pageScroll && presentation === 'list';
  const columnsShown = (pageSections || cardRows) && !pageTable && !catalogDirectory && rowGeometry === 'list'
    && !narrowRowWidth;
  // Admitted by their total at the reader's text size, through the table's column owner: the lowest priority gives
  // way first and the title keeps its list minimum, so a page never caps a column's width for large text itself.
  const rowWidth = size?.width ?? null;
  const textScale = accessibility.textScale;
  const listColumns = useMemo((): readonly CollectionField<Item>[] => {
    const declared = columnsShown ? (anatomy.fields ?? NO_FIELDS).filter((field) => field.listColumn === true && !field.visibleOnly && !hiddenColumns.has(`field:${field.key}`)) : NO_FIELDS;
    if (declared.length === 0) return NO_FIELDS;
    if (rowWidth === null) return declared;
    const admitted = resolveHappierCollectionTableColumns({
      columns: [
        // The title gives way to its declared floor before a column drops (a Services name, then its reason, ellipsized).
        { key: '', minWidth: anatomy.titleMinWidth === undefined ? listTitleMinWidth(textScale) : anatomy.titleMinWidth * textScale,
          priority: Number.POSITIVE_INFINITY, flex: true },
        ...declared.map((field) => ({ key: field.key, minWidth: field.minWidth * textScale, priority: field.priority,
          ...(field.maxWidth === undefined ? {} : { maxWidth: field.maxWidth * textScale }) })),
      ],
      // Account for the row’s insets, leading mark and any independent accessory.
      availableWidth: rowWidth - 2 * HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx
        - HAPPIER_PAGE_METRICS.rowLeadingColumnPx - HAPPIER_PAGE_METRICS.rowLeadingGapPx - rowAccessoryWidth,
      gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx,
    });
    if (admitted.length === declared.length + 1 && declared.every((field) => field.maxWidth === undefined)) return declared;
    // A column that grew toward its `maxWidth` stands at the width the column owner granted it (cells read `minWidth`).
    const widths = new Map(admitted.map((column) => [column.key, column.minWidth / textScale]));
    const shown = declared.flatMap((field) => {
      const width = widths.get(field.key);
      return width === undefined ? [] : [width === field.minWidth ? field : { ...field, minWidth: width }];
    });
    return shown.length === 0 ? NO_FIELDS : shown;
  }, [anatomy.fields, anatomy.titleMinWidth, columnsShown, hiddenColumns, rowAccessoryWidth, rowWidth, textScale]);
  const bylineHiddenColumnKeys = narrowRowWidth ? undefined : hiddenColumnKeys;
  const bylineLayout = useMemo<CollectionBylineLayout>(() => ({
    fieldColumns: listColumns.length > 0,
    shownColumnKeys: new Set(listColumns.map((field) => field.key)),
    ...(bylineHiddenColumnKeys === undefined ? {} : { hiddenColumnKeys: bylineHiddenColumnKeys }),
  }), [bylineHiddenColumnKeys, listColumns]);
  const catalogList = rowRole === 'catalogRow' && rowGeometry === 'list' && !pageSections;
  const catalogSideList = catalogList && !wrapTitles;
  // Peeks exist in the resting table; while the table fades out (reduced motion) they stay and fade with it.
  const expandable = rowGeometry === 'table'
    && (transition === null || transition.kind === 'fade')
    && anatomy.peek !== undefined;
  // While the rows travel, an open peek stays as a ghost that fades with the other columns and travels with its
  // row, so it never vanishes at the start of an open (or pops back at the end of a close).
  const ghostPeeks = transition?.kind === 'travel' && anatomy.peek !== undefined;
  // A resting list (a page list, a phone) draws a peek its row's own control opened; beside an open detail the detail
  // already shows the item. Space and More stay the table's, so a list row's Space still selects.
  const listPeeks = rowGeometry === 'list' && composition !== 'split' && transition === null && anatomy.peek !== undefined;

  // ---- the rows each geometry draws: open branches in a nested presentation, owners otherwise ----
  const openBranches = model.openBranches;
  const nestedRows = tree !== null && presentation !== 'flow' && (rowGeometry === 'table' || props.responsiveBranches === true);
  const collapsedGroups = cards ? undefined : props.collapsedGroups;
  const drawnSections = useMemo<readonly HappierCollectionSection<Item>[]>(() => model.sections.map((section) => {
    if (section.group !== null && collapsedGroups?.has(section.group.key) === true) return { ...section, items: [] };
    return tree === null || presentation === 'flow' ? section : {
      ...section,
      items: section.items.filter((item) => (nestedRows
        ? resolveHappierCollectionTreeShown(tree, openBranches, model.keyOf(item))
        : (tree.get(model.keyOf(item))?.depth ?? 0) === 0)),
    };
  }), [collapsedGroups, model.keyOf, model.sections, nestedRows, openBranches, presentation, tree]);
  const flowMap = useMemo(() => presentation === 'flow'
    ? buildCollectionFlowMap(drawnSections, model.keyOf, anatomy.title, props.flow?.nodeForItem) : null,
  [anatomy.title, drawnSections, model.keyOf, presentation, props.flow?.nodeForItem]);
  const flowProjection = useMemo(() => flowMap === null ? null : projectCollectionFlow(flowMap, props.flow?.openGroupIds),
    [flowMap, props.flow?.openGroupIds]);
  const drawnItemByKey = useMemo(() => {
    if (!expandable) return null;
    const byKey = new Map<string, Item>();
    for (const section of drawnSections) {
      for (const item of section.items) byKey.set(model.keyOf(item), item);
    }
    return byKey;
  }, [drawnSections, expandable, model.keyOf]);
  const canPeek = useCallback((key: string) => {
    if (!expandable || drawnItemByKey === null) return false;
    const item = drawnItemByKey.get(key);
    return item !== undefined && anatomy.peek?.(item) != null;
  }, [anatomy.peek, drawnItemByKey, expandable]);

  // ---- the List's cells: rows, and each open peek right below its row (table only) ----
  const expanded = model.expanded;
  const previousCells = useRef<ReadonlyMap<string, CollectionCell<Item>>>(new Map());
  // A sectioned page list with one declared titled group can use that title above its sheet.
  // The declared grouping keeps the header in place when a search narrows the result.
  const onlyGroup = model.declaredGroupCount === 1 && drawnSections.length === 1 ? drawnSections[0]!.group : null;
  const loneGroup = sheetTable && !cards && onlyGroup !== null && onlyGroup.title !== '' ? onlyGroup : null;
  // The first window is still arriving: a group the caller keeps (`retainEmpty`) holds its loading rows under its heading.
  const loadingGroups = props.loading === true && model.keys.length === 0;
  const loadingGroupRows = Math.max(1, Math.round(props.loadingRows ?? PAGE_LOADING_RUN_ROWS));
  // The heading names the rows' end column only while the rows draw it (see `titleMetaCaption`).
  const titleMetaCaption = anatomy.titleMetaAlign === 'row' && rowGeometry === 'list' && rowRole !== 'catalogRow'
    && !bylineLayout.fieldColumns && !isSingleLineListAnatomy(anatomy) ? anatomy.titleMetaCaption ?? null : null;
  const groupAction = props.groupAction;
  const sections = useMemo(() => {
    // A declared untitled section spanning the windowed page already is the table's one sheet.
    // Preserve that row tree on both sides of the responsive transition so a focused row stays mounted.
    const sharedPageSection = drawnSections[0]?.group?.section;
    const keepSharedPageSection = pageWindows && pageTracker !== null && sharedPageSection?.title === ''
      && drawnSections.every((section) => section.group?.section?.key === sharedPageSection.key);
    const nextCells = new Map<string, CollectionCell<Item>>();
    const retainCell = (cell: CollectionCell<Item>): CollectionCell<Item> => {
      const previous = previousCells.current.get(cell.key);
      // The caller owns item identity. Preserve it through this wrapper so the
      // List's existing PureComponent row sees only its own data changes.
      const retained = previous?.kind === cell.kind && previous.item === cell.item
        && (cell.kind !== 'item' || (previous.kind === 'item' && previous.beforeBand === cell.beforeBand
          && previous.beforePeek === cell.beforePeek))
        && (cell.kind !== 'statement' || (previous.kind === 'statement' && previous.text === cell.text))
        && (cell.kind !== 'loading' || (previous.kind === 'loading' && previous.rows === cell.rows)) ? previous : cell;
      nextCells.set(cell.key, retained);
      return retained;
    };
    const nextSections = drawnSections.map((section, index): ListSectionData<CollectionCell<Item>> => {
      const data: CollectionCell<Item>[] = [];
      const nextGroup = drawnSections[index + 1]?.group;
      const followedByBand = grouped && nextGroup != null && nextGroup.title !== '';
      // The table's last row ends its sheet, whose edge closes it: like a row a band follows, it draws no foot.
      // Totals after it draw the rule over themselves, so its own foot would double it.
      const endsSheet = (sheetTable || (hasTotals && (afterRows == null || afterRows === false))) && index === drawnSections.length - 1;
      const last = section.items[section.items.length - 1];
      for (const item of section.items) {
        const key = model.keyOf(item);
        const hasPeek = (expandable || ghostPeeks || listPeeks) && (expanded.has(key) || closingPeeks.has(key));
        // The band follows the row only after its closing Peek has left the cells.
        // Carry this fact on that row instead of broadcasting membership through the stage.
        data.push(retainCell({ kind: 'item', key, item, beforeBand: (followedByBand || endsSheet) && item === last && !hasPeek,
          beforePeek: hasPeek && listPeeks }));
        if (hasPeek) {
          data.push(retainCell({ kind: 'peek', key: peekCellKey(key), itemKey: key, item }));
        }
      }
      const group = section.group;
      if (section.items.length === 0 && group?.emptyStatement !== undefined) {
        data.push(retainCell({ kind: 'statement', key: statementCellKey(group.key), text: group.emptyStatement }));
      } else if (section.items.length === 0 && group !== null && loadingGroups) {
        data.push(retainCell({ kind: 'loading', key: loadingCellKey(group.key), rows: loadingGroupRows }));
      }
      return {
        key: group?.key ?? `collection-${index}`,
        title: loneGroup !== null ? '' : group?.title ?? '',
        // Every titled group says how many rows it holds, a page section's heading as a dense list's band does (one
        // group-label anatomy, owner 2026-11-17; LABPARITY-ACCEPT-E fix 4: "Your machines 6"): a nested group every item
        // it holds, open or not, but not the owners shown only to place a match.
        // A collapsed group counts the rows it puts away. A catalog list's group is a plain heading (lab m:mcp), uncounted.
        // A group sharing a page section's sheet is that sheet's band, counted like the table's (owner D1).
        // A group still waiting for its first window holds an unknown count, never zero: it says no number until it loads.
        // A directory section whose title row ends in its "All N ›" says its number there once, never again beside the
        // title (DESIGN.md Catalogs §7; DESIGN-ACCEPT-STORE-S10-1218 fix 2).
        ...(catalogList || group?.heading === 'section' || (group?.count === undefined && loadingGroups && section.items.length === 0)
          || (catalogDirectory && group !== null && groupAction?.(group.key) != null) ? {}
          : { count: group?.count !== undefined ? group.count : tree === null ? (model.sections[index]?.items.length ?? section.items.length)
          : (model.sections[index]?.items ?? []).filter((member) => tree.get(model.keyOf(member))?.context !== true).length }),
        ...(group?.description === undefined ? {} : { description: group.description }),
        ...(group?.descriptionTone === undefined ? {} : { descriptionTone: group.descriptionTone }),
        ...(group?.heading === undefined ? {} : { heading: group.heading }),
        ...(titleMetaCaption === null || titleMetaCaption === undefined || titleMetaCaption === false ? {} : { columnCaption: titleMetaCaption }),
        // Groups that are parts of one page section share its heading and sheet (page sections only).
        ...(group?.section === undefined || !pageSections || (sheetTable && !keepSharedPageSection) ? {} : { section: group.section }),
        ...(group !== null && collapsedGroups?.has(group.key) === true ? { collapsed: true } : {}),
        data,
      };
    });
    previousCells.current = nextCells;
    const last = nextSections[nextSections.length - 1];
    if (last !== undefined && afterRows != null && afterRows !== false) {
      nextSections[nextSections.length - 1] = { ...last, data: [...last.data, { kind: 'after', key: AFTER_ROWS_CELL_KEY, content: afterRows }] };
    }
    return nextSections;
  }, [afterRows, catalogDirectory, catalogList, closingPeeks, collapsedGroups, drawnSections, expandable, expanded, ghostPeeks, groupAction, grouped, listPeeks, loadingGroupRows, loadingGroups, loneGroup, model.keyOf, model.sections, pageSections, pageTracker, pageWindows, sheetTable, hasTotals, titleMetaCaption, tree]);
  // A page section's last row ends its sheet; on a table's sheet only the very last row does (a band follows the rest).
  const previousDividedKeys = useRef<ReadonlySet<string> | null>(null);
  // A browse list on a phone lies flat on the page (owner 2026-11-15): its sheet divides its rows in the one list-row
  // rule's ink, and only rows of two or more lines (owner ~20:40Z); one-line rows part by spacing alone.
  // So does a wide page list laid flat by the person's section style.
  const flatBrowseSheet = enclosingPageSheet === null && (narrowRows || (pageSections && !sheetTable && !catalogDirectory));
  const oneLineRows = rowRole !== 'catalogRow' && isSingleLineListAnatomy(anatomy);
  const flatBrowseColors = useMemo(() => palette === null || palette.listRowRule === undefined ? palette
    : { ...palette, rowDivider: palette.listRowRule }, [palette]);
  // A table folded to the list at rest (a phone), whether the page scrolls it or it scrolls itself.
  const foldedTable = wrapTitles && presentation === 'table' && enclosingPageSheet === null && palette !== null;
  const dividedKeys = useMemo(() => {
    // It lies flat on its page like a phone's browse list, and rules its rows of two or more lines alike (owner
    // 2026-11-15); a one-line list parts by spacing alone.
    // A directory's catalog rows part by the one list-row rule too (DESIGN.md "One list-row rule … the Store"): each row
    // a row of its own section follows in its column, the next line's, is ruled; a section's last line is not.
    if (!catalogDirectory && (!(pageSections || (foldedTable && !oneLineRows)) || (flatBrowseSheet && oneLineRows))) {
      previousDividedKeys.current = null;
      return null;
    }
    const keys = catalogDirectory
      ? drawnSections.flatMap((section) => section.items.slice(0, Math.max(0, section.items.length - directoryColumns)).map(model.keyOf))
      : sheetTable
      ? drawnSections.flatMap((section) => section.items.map(model.keyOf)).slice(0, -1)
      : drawnSections.flatMap((section) => section.items.slice(0, -1).map(model.keyOf));
    const previous = previousDividedKeys.current;
    // Item data can change without changing a sheet boundary. Publish only changed
    // membership so the shared stage does not wake every unchanged row.
    if (previous !== null && previous.size === keys.length && keys.every(key => previous.has(key))) return previous;
    const next = new Set(keys);
    previousDividedKeys.current = next;
    return next;
  }, [catalogDirectory, directoryColumns, drawnSections, flatBrowseSheet, foldedTable, model.keyOf, oneLineRows, pageSections, sheetTable]);
  // An ungrouped page list (a phone, a narrow page) keeps the table's header recomposed on its sheet: what the rows
  // are on the left, the order they are in on the right (lab `rp` Hp "Started by Happier · Memory ↓").
  const sort = props.sort;
  const sortedField = sort === undefined ? undefined : anatomy.fields?.find((field) => field.key === sort.key);
  const listColumnsHeader = useMemo(() => props.hideListColumnHeader === true || listColumns.length === 0 ? null : (
    // The list's columns named once, on the first sheet: what the rows are, then each column over its figures.
    <View
      testID={props.testID === undefined ? undefined : `${props.testID}:sheet-header`}
      // Its rule runs the rows' content width, like their own rules; after the last head it keeps the rows' ⋯ slot, so
      // each head stands over its figures (Services → Apps).
      style={[pageSheetHeaderStyle, listColumnsHeaderStyle, { borderBottomColor: palette?.rowDivider ?? theme.colors.divider,
        paddingRight: rowValueEndPx(0, measuredAccessoryWidth) },
        // A flat page list's rows stand on the page edge (`rowInsetPx` below); its bar names their columns from there.
        enclosingPageSheet === null && !sheetTable ? { marginHorizontal: flatTextInsetPx } : null]}
    >
      <View style={pageRowGlyphStyle} />
      <HappierText variant="meta" tone="muted" numberOfLines={1} style={flexTextStyle}>{anatomy.columnTitles.title}</HappierText>
      {listColumns.map((field) => (
        <View key={field.key} style={listColumnCellStyle(field, accessibility.textScale)}>
          <HappierText variant="meta" tone="muted" numberOfLines={1}>{field.title}</HappierText>
        </View>
      ))}
    </View>
  ), [accessibility.textScale, anatomy.columnTitles.title, enclosingPageSheet, listColumns, palette?.rowDivider, props.hideListColumnHeader, props.testID, measuredAccessoryWidth, sheetTable, flatTextInsetPx, theme.colors.divider]);
  const pageSheetHeader = useMemo(() => listColumnsHeader ?? (!pageSections || (grouped && !pageTable) || sort?.onChange === undefined || sortedField === undefined ? null : (
    <View
      testID={props.testID === undefined ? undefined : `${props.testID}:sheet-header`}
      // Its order stands over the rows' figures (`rowValueEndPx`). Laid flat, it starts on the rows' marks and its
      // rule runs between the page's text edges, as theirs do.
      style={[pageSheetHeaderStyle, { borderBottomColor: palette?.rowDivider ?? theme.colors.divider },
        enclosingPageSheet === null && !sheetTable
          ? [{ marginHorizontal: flatTextInsetPx, paddingLeft: 0, paddingRight: rowValueEndPx(0, measuredAccessoryWidth) }]
          : { paddingRight: rowValueEndPx(HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, measuredAccessoryWidth) }]}
    >
      <HappierText variant="meta" tone="muted" numberOfLines={1} style={flexTextStyle}>{anatomy.columnTitles.title}</HappierText>
      <CollectionSortHeader
        column={{ key: `field:${sortedField.key}`, title: sortedField.title, minWidth: 0, priority: 0, align: 'end',
          render: null, fieldKey: sortedField.key, sortable: true,
          ...(sortedField.sortHelp === undefined ? {} : { sortHelp: sortedField.sortHelp }) }}
        fieldKey={sortedField.key}
        sort={sort}
        onChange={sort.onChange}
        cellStyle={sheetSortCellStyle}
        {...(props.testID === undefined ? {} : { testID: `${props.testID}:sort:${sortedField.key}` })}
      />
    </View>
  )), [anatomy.columnTitles.title, grouped, listColumnsHeader, pageSections, pageTable, palette?.rowDivider, props.testID, enclosingPageSheet, measuredAccessoryWidth, sheetTable, flatTextInsetPx, sort, sortedField, theme.colors.divider]);
  cellsRef.current = useMemo(() => {
    const cells: HappierCollectionTransitionCell[] = [];
    for (const section of sections) {
      if (grouped) {
        // An untitled group (the rows the table's header already names) draws no band of its own.
        const band = section.title === '' ? 0 : metrics.groupHeader;
        cells.push({ key: sectionCellKey(section.key), table: band, list: band, header: true });
      }
      for (const cell of section.data) {
        cells.push(cell.kind === 'item'
          // A list with responsive branches reserves the same row pitch for visible descendants as for owners.
          ? { key: cell.key, table: metrics.tableRow, list: props.responsiveBranches !== true && (tree?.get(cell.key)?.depth ?? 0) > 0 ? 0 : metrics.listRow }
          : cell.kind === 'statement' || cell.kind === 'after' ? { key: cell.key, table: metrics.tableRow, list: metrics.listRow }
            : cell.kind === 'loading' ? { key: cell.key, table: cell.rows * metrics.tableRow, list: cell.rows * metrics.listRow }
            : { key: cell.key, table: peekHeights.current.get(cell.itemKey) ?? 0, list: 0 });
      }
    }
    return cells;
  }, [grouped, metrics, props.responsiveBranches, sections, tree]);

  const onPeekHeight = useCallback((key: string, height: number) => { peekHeights.current.set(key, height); }, []);
  const onPeekSettled = useCallback((key: string, isExpanded: boolean) => {
    if (isExpanded) return;
    setClosingPeeks((current) => {
      if (!current.has(key)) return current;
      const next = new Set(current);
      next.delete(key);
      return next;
    });
  }, []);
  // A peek that closes stays in the rows until its collapse settles.
  const previousExpanded = useRef(expanded);
  useLayoutEffect(() => {
    const previous = previousExpanded.current;
    previousExpanded.current = expanded;
    const closed = [...previous].filter((key) => !expanded.has(key));
    if (closed.length === 0) return;
    setClosingPeeks((current) => new Set([...current, ...closed]));
  }, [expanded]);

  // ---- columns, by measured width ----
  // A data grid shares its spare room by the width its rows actually stand in (the list beside a detail).
  const [gridViewportWidth, setGridViewportWidth] = useState(0);
  const tableWidth = gridScroll && gridViewportWidth > 0 ? gridViewportWidth : size?.width ?? 0;
  const tableColumnSizing = props.tableColumnSizing;
  // A column being dragged stands at its drag width; the author hears the width once, when the gesture ends.
  const [draftColumn, setDraftColumn] = useState<CollectionTableColumnResize | null>(null);
  const heldWidths = tableColumnSizing?.widths;
  const columns = useMemo(
    () => fitColumns(anatomy, hiddenColumns, tableWidth, accessibility.textScale, rowAccessoryWidth, treeLeadingWidth, heldWidths, draftColumn),
    [accessibility.textScale, anatomy, draftColumn, heldWidths, hiddenColumns, rowAccessoryWidth, tableWidth, treeLeadingWidth],
  );
  const lastColumn = columns.at(-1);
  const trailingValueStays = rowGeometry === 'table'
    ? lastColumn?.align === 'end' && lastColumn.age !== true && !TRAILING_SLOT_KEYS.has(lastColumn.key)
    : listColumns.at(-1)?.align === 'end';
  const tableCells = rowGeometry === 'table' ? props.tableCells : undefined;
  const hasTableCells = tableCells !== undefined;
  const { direction } = useHappierUiLocalization();
  const cellColumns = useMemo(() => hasTableCells ? columns.flatMap(column =>
    column.key === 'title' || column.fieldKey !== null ? [{ key: column.fieldKey, disabled: false }] : []) : [], [columns, hasTableCells]);
  const tableCellsRef = useRef(tableCells);
  tableCellsRef.current = tableCells;
  // The selected cell is drawn on the focused row, in the author's selected column (two rows repaint per move).
  const [cellCursor] = useState(createCollectionCellCursor);
  const cursorColumn = tableCells?.selected?.columnKey;
  const cursorRow = tableCells?.selected === null || tableCells?.selected === undefined
    ? null : model.focusKey ?? tableCells.selected.rowKey;
  const selectCell = tableCells?.onSelect;
  useLayoutEffect(() => {
    cellCursor.setOnSelect(selectCell ?? null);
    cellCursor.set(cursorRow === null || cursorColumn === undefined ? null : { rowKey: cursorRow, columnKey: cursorColumn });
  }, [cellCursor, cursorColumn, cursorRow, selectCell]);
  const onTableCellKey = useCallback((key: string, rowKey: string, event: unknown) => {
    const interaction = tableCellsRef.current;
    if (interaction === undefined || hasKeyModifier(event)) return false;
    // The selected column carries across rows: the drawn cell stands on the focused row (`cellCursor`).
    const selected = interaction.selected?.columnKey ?? null;
    const index = Math.max(0, cellColumns.findIndex(column => column.key === selected));
    const column = cellColumns[index];
    if (column === undefined) return false;
    if (key === 'F2') return interaction.onEdit?.({ rowKey, columnKey: column.key }) ?? false;
    if (key !== 'ArrowRight' && key !== 'ArrowLeft') return false;
    const next = resolveHappierRovingSelection({ entries: cellColumns, currentIndex: index, key, rtl: direction === 'rtl' });
    if (next !== null && next !== index) interaction.onSelect({ rowKey, columnKey: cellColumns[next]!.key });
    return true;
  }, [cellColumns, direction]);
  // A data grid's rows stand at their columns' full width (scrolling sideways past their room), list rows at the room.
  const gridRowsWidth = !gridScroll ? 0 : rowGeometry === 'table'
    ? Math.max(tableContentWidth(anatomy, columns, rowAccessoryWidth, treeLeadingWidth), tableWidth)
    : tableWidth;
  // Which of the chosen fields the width admits, once per change: the Columns menu marks the rest too narrow. A chosen
  // column no row has a value for stands aside by its content (`resolveColumns`), not by the width, so it counts as
  // admitted: widening the page would not bring it back.
  const admittedFieldKeys = size === null ? undefined
    : rowGeometry === 'table' ? columns.flatMap((column) => (column.fieldKey === null ? [] : [column.fieldKey]))
      : columnsShown ? listColumns.map((field) => field.key) : null;
  const emptyFieldKeys = admittedFieldKeys == null ? ''
    : (anatomy.fields ?? NO_FIELDS).filter((field) => (rowGeometry === 'table' || field.listColumn === true)
      && hiddenColumns.has(`field:${field.key}`)).map((field) => field.key).join('\u0000');
  const fittedFieldKeys = admittedFieldKeys == null ? admittedFieldKeys
    : (anatomy.fields ?? NO_FIELDS).filter((field) => admittedFieldKeys.includes(field.key)
      || ((rowGeometry === 'table' || field.listColumn === true) && hiddenColumns.has(`field:${field.key}`)))
      .map((field) => field.key).join('\u0000');
  const onColumnsFit = props.onColumnsFit;
  useEffect(() => {
    if (fittedFieldKeys === undefined || onColumnsFit === undefined) return;
    const split = (keys: string) => (keys === '' ? [] : keys.split('\u0000'));
    onColumnsFit(fittedFieldKeys === null ? null : split(fittedFieldKeys), split(emptyFieldKeys));
  }, [emptyFieldKeys, fittedFieldKeys, onColumnsFit]);
  const setBranchOpen = model.actions.setBranchOpen;
  const treeStage = useMemo<CollectionTreeStage | null>(() => (tree === null || (!nestedRows && presentation !== 'table') ? null
    : { showRows: nestedRows, nodes: tree, openBranches, setBranchOpen }), [nestedRows, openBranches, presentation, setBranchOpen, tree]);

  const { glyph, glyphBadge, leadingControl } = anatomy;
  // Keep the text edge while a group or branch is closed. Only the list's item set determines its columns.
  const listHasLeading = useMemo(() => rowGeometry === 'list' && model.sections.some(section => section.items.some(item =>
    leadingControl?.(item) != null || !isEmptySlot(glyph(item)) || glyphBadge?.(item) != null,
  )), [glyph, glyphBadge, leadingControl, model.sections, rowGeometry]);

  const stage = useMemo<CollectionStage<Item>>(() => ({
    composition,
    geometry: rowGeometry,
    transition,
    progress,
    metrics,
    anatomy,
    rowRole,
    listHasLeading,
    useExpanded: model.useExpanded,
    toggleExpanded: model.actions.toggleExpanded,
    tree: treeStage,
    wrapTitles,
    growTableRows,
    discloseDetail,
    narrowRows,
    listColumns,
    bylineLayout,
    ruledInsetPx,
    restingRuled,
    restingTextInsetPx,
    restingStyles,
    // A directory's rows are catalog rows on the page, not rows on a section's sheet.
    pageSections: pageSections && !catalogDirectory,
    catalogDirectory,
    directoryRow,
    useRowActions: props.useRowActions,
    reportAccessoryWidth,
    tableAccessorySlotPx: measuredAccessoryWidth,
    trailingValueStays,
    onColumnFocus: updateFocusedColumn,
    // The rows' inset hairline runs on their content, from the glyph edge (lab polish-1130 r2table).
    tableRuleStartPx: TABLE.insetStart + treeLeadingWidth,
    useRowItem: props.useRowItem,
    collectionTestID: props.testID,
    expandable,
    dividedKeys,
    onPeekHeight,
    onPeekSettled,
  }), [anatomy, rowRole, listHasLeading, composition, dividedKeys, expandable, model.useExpanded, metrics, model.actions.toggleExpanded, treeStage, wrapTitles, growTableRows, discloseDetail, narrowRows, listColumns, bylineLayout, ruledInsetPx, restingRuled, restingTextInsetPx, restingStyles, pageSections, catalogDirectory, directoryRow, onPeekHeight, onPeekSettled, progress, props.testID, props.useRowActions, props.useRowItem, reportAccessoryWidth, measuredAccessoryWidth, trailingValueStays, updateFocusedColumn, rowGeometry, transition, treeLeadingWidth]);

  // ---- the List engine's Collection facts ----
  const authorMultiple: NonNullable<CollectionProps<Item>['selection']>['multiple'] = props.selection?.multiple
    ?? (model.selectionStore === null ? undefined : { store: model.selectionStore });
  if (singleChoice !== undefined && authorMultiple !== undefined) {
    throw new Error('Collection single choice and multiple selection are mutually exclusive');
  }
  const multipleStore = authorMultiple?.store ?? null;
  const multipleSnapshot = useListMultiSelectionStoreSnapshot(multipleStore);
  const navigationKeys = useMemo(() => {
    if (flowMap !== null && flowProjection !== null) {
      return flowMap.nodes.filter(node => flowProjection.visibleNodeIds.has(node.nodeId)
        && props.selection?.isItemActivatable?.(node.item) !== false
        && (node.group || singleChoice?.isItemSelectable?.(node.item) !== false)).map(node => node.nodeId);
    }
    return drawnSections.flatMap(section => section.items)
      .filter(item => props.selection?.isItemActivatable?.(item) !== false && singleChoice?.isItemSelectable?.(item) !== false).map(model.keyOf);
  }, [drawnSections, flowMap, flowProjection, model.keyOf, props.selection?.isItemActivatable, singleChoice?.isItemSelectable]);
  // The bulk-selection inventory exists only for its consumer, the selection store (and the selection mode it drives):
  // a Collection without one (Store Discover, DBW Tables) reads no keys for it on a drawn-content recompute.
  const selectableKeys = useMemo(() => {
    if (multipleStore === null) return NO_CELLS;
    if (flowMap !== null) {
      return flowMap.nodes.filter(node => !node.group && authorMultiple?.isItemSelectable?.(node.item) !== false).map(node => node.nodeId);
    }
    return drawnSections.flatMap(section => section.items).filter(item => authorMultiple?.isItemSelectable?.(item) !== false).map(model.keyOf);
  }, [authorMultiple?.isItemSelectable, drawnSections, flowMap, model.keyOf, multipleStore]);
  const visibleSelectableKeys = useMemo(() => flowProjection === null ? selectableKeys
    : selectableKeys.filter(key => flowProjection.visibleNodeIds.has(key)), [flowProjection, selectableKeys]);
  // Right opens a closed parent or enters an open one; Left closes an open parent or returns to its parent.
  const treeNodes = useMemo<readonly HappierTreeNode[] | null>(() => (!nestedRows || tree === null ? null
    : drawnSections.flatMap(section => section.items).map((item): HappierTreeNode => {
        const key = model.keyOf(item);
        const node = tree.get(key);
        return {
          key,
          parentKey: node?.parentKey ?? null,
          depth: node?.depth ?? 0,
          kind: (node?.childCount ?? 0) > 0 ? 'branch' : 'leaf',
          expanded: isHappierCollectionTreeBranchOpen(tree, openBranches, key),
          // A parent the search holds open cannot close while the narrowing lasts.
          disabled: node?.held === true,
        };
      })), [drawnSections, model.keyOf, nestedRows, openBranches, tree]);
  const eligibleKeys = useMemo(() => {
    if (multipleStore === null) return NO_CELLS;
    const present = new Set(model.sections.flatMap(section => section.items.map(model.keyOf)));
    return [...selectableKeys, ...(authorMultiple?.retainedSelectionKeys ?? []).filter(key => !present.has(key))];
  }, [authorMultiple?.retainedSelectionKeys, model.keyOf, model.sections, multipleStore, selectableKeys]);
  useEffect(() => {
    // One inventory for author and model stores across all presentations.
    // Retention preserves hidden rows, never overrides a present row's exclusion.
    multipleStore?.setVisibleRows({ visibleOrderedKeys: visibleSelectableKeys, eligibleKeys });
  }, [eligibleKeys, multipleStore, visibleSelectableKeys]);
  // The landing detail is only a preview. Leave the row available for explicit activation.
  const navigationSelectedKey = props.detailOpenIntent === 'landing' ? null : openKey;
  const selectedKey = singleChoice === undefined ? navigationSelectedKey : singleChoice.value;
  const navigationKeyIndexByKey = useMemo(() => {
    const indexByKey = new Map<string, number>();
    for (let index = 0; index < navigationKeys.length; index += 1) {
      const key = navigationKeys[index]!;
      if (!indexByKey.has(key)) indexByKey.set(key, index);
    }
    return indexByKey;
  }, [navigationKeys]);
  const tabStopIndex = resolveHappierRovingTabStop({
    entries: { selectableCount: navigationKeys.length },
    selectedIndex: model.focusKey !== null && navigationKeyIndexByKey.has(model.focusKey)
      ? navigationKeyIndexByKey.get(model.focusKey)!
      : (selectedKey !== null && selectedKey !== undefined ? navigationKeyIndexByKey.get(selectedKey) ?? -1 : -1),
  });
  const tabStopKey = tabStopIndex === null ? null : navigationKeys[tabStopIndex] ?? null;
  const defaultPageRowHeight = rowGeometry === 'table' ? metrics.tableRow : metrics.listRow;
  const pageCellHeights = useMemo(() => {
    const overrides = new Map<string, number>();
    for (const cell of cellsRef.current) {
      const height = cell[rowGeometry];
      if (height === defaultPageRowHeight) continue;
      overrides.set(cell.key, height);
      overrides.set(encodeHappierSectionRowCellKey(cell.key), height);
    }
    return overrides;
  }, [sections, metrics, rowGeometry, grouped, defaultPageRowHeight, props.responsiveBranches]);
  const pageGeometry = useMemo(() => ({
    rowHeight: (key: string) => pageCellHeights.size === 0
      ? defaultPageRowHeight
      : (pageCellHeights.get(key) ?? defaultPageRowHeight),
    headerHeight: metrics.groupHeader,
    width: size?.width ?? null,
    defaultRowHeight: defaultPageRowHeight,
    ...(catalogDirectory ? { directory: {
      columns: directoryColumns,
      columnGapPx: CATALOG_ROW.directoryColumnGap,
      ...(props.testID === undefined ? {} : { lineTestID: `${props.testID}:directory-line` }),
    } } : {}),
  }), [pageCellHeights, defaultPageRowHeight, metrics, size?.width, catalogDirectory, directoryColumns, props.testID]);
  // The sheet stands while there are rows or their skeleton; an empty table's statement stands on the page.
  const sheetShown = sheetTable && (model.keys.length > 0 || props.loading === true);
  // Flat or on its sheet, the table keeps one pause from what stands above it. Laid flat under a titled first group, that
  // heading stands above the column bar and brings the pause itself.
  const tableKeepsLead = sheetShown || (standalonePageTable && (model.keys.length > 0 || props.loading === true)
    && (sections[0]?.section?.title ?? sections[0]?.title ?? '') === '');
  // A page list's rows start on their sheet's row inset; with no sheet of their own (a flat page list) on the page text
  // edge, where its headings stand (monitoring-1115 B1). Its totals row starts there too.
  const pageRowInsetPx = enclosingPageSheet === null && !sheetTable
    ? flatTextInsetPx : HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx;
  const renderVisibleRows = props.renderVisibleRows;
  const visibleRowKeys = useMemo(() => renderVisibleRows === undefined ? null : new Set(model.keys), [model.keys, renderVisibleRows]);
  const renderPresentedRows = useCallback<RenderVisiblePageRows>(keys =>
    visibleRowKeys === null ? null : renderVisibleRows?.(keys.filter(key => visibleRowKeys.has(key))), [renderVisibleRows, visibleRowKeys]);
  const control = useMemo<ListCollectionControl>(() => ({
    ownsSelectionRows: true,
    hideChrome: true,
    ...(sheetShown && !gridScroll && palette !== null ? { sheet: palette } : {}),
    focus: { key: model.focusKey, tabStopKey, request: model.focusRequest,
      onRequestHandled: model.actions.consumeFocusRequest,
      ...(singleChoice === undefined ? { onKey: (key: string, from: string, event: unknown, pageTargetKey?: string) => {
        if (onTableCellKey(key, from, event)) return true;
        if (treeNodes !== null && (key === 'ArrowRight' || key === 'ArrowLeft') && !hasKeyModifier(event)) {
          const intent = resolveHappierTreeKeyIntent(treeNodes, from, key);
          if (intent?.kind === 'focus') model.actions.requestFocus(intent.key);
          else if (intent?.kind === 'disclose') setBranchOpen(intent.key, intent.expanded);
          if (intent !== null) return true;
        }
        const peek = (key === ' ' || key === 'Spacebar') && canPeek(from);
        return model.actions.navigate({ key, from, event, presentation, peek,
          ...(pageTargetKey === undefined ? {} : { pageTargetKey }),
          store: multipleStore, eligibleKeys: navigationKeys });
      } } : {}) },
    // A page scrolls around its list and keeps its own place. This view's saved offset is the list's own, so asking for
    // it on entering a view would pull the page back to the list's start.
    scroll: { offsetRef: scrollOffsetRef, request: view.scrollRequest ?? (listOnPage ? null : viewportScrollRequest) },
    ...(pageSections && palette !== null ? {
      sectionHeaderTitleRole: sheetTable || props.withinSection === true ? 'group' as const : 'section' as const,
      sectionHeaderStyle: {
        ...pageSectionHeadingRhythm,
        ...(props.withinSection === true ? {
          paddingTop: HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx,
          paddingBottom: HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx,
        } : {}),
        // A page-list's group label shares its rows' leading mark edge. Grid headings
        // retain their own card-column anatomy below.
        paddingHorizontal: catalogDirectory ? directoryHeadingInsetPx
          : sheetTable ? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx : flatTextInsetPx,
      },
      ...(catalogDirectory ? { catalogDirectory: {
        columns: directoryColumns,
        columnGapPx: CATALOG_ROW.directoryColumnGap,
        ...(props.testID === undefined ? {} : { lineTestID: `${props.testID}:directory-line` }),
      } } : sheetTable ? { pageSheet: { colors: palette, flatSheet: false } } : { pageSheet: {
        colors: flatBrowseSheet && flatBrowseColors !== null ? flatBrowseColors : palette,
        header: pageSheetHeader,
        // A phone's page list (or one on another section's sheet) lies flat, its rows parted by their text-inset
        // hairlines (owner 2026-11-15 "browse flat"); wider, the list is a table in its sheet (`sheetTable`).
        flatSheet: false,
        // With no card around them, the rows' marks stand on the page's text edge, as the header's title and the
        // section headings do (monitoring-1115 B1, pfc-redesign flat lists), not a card's content inset in.
        rowInsetPx: pageRowInsetPx,
        stackedHeadings: narrowRows,
      } }),
    } : wrapTitles || catalogSideList ? {
      // The resting list (a phone, a narrow page) groups on the page canvas: a plain heading over rows parted by
      // air (lab phone `.grp`), seated on its rows rather than banded off them. A catalog list beside its detail
      // parts its rows by air too, so its groups take the same plain heading (lab m:mcp "Happier picks").
      sectionHeaderTitleRole: 'group' as const,
      sectionHeaderStyle: {
        // A floor, not a cap: a heading's wrapped description grows the band, which keeps the heading rhythm's room
        // above its title instead of pushing it up over the row above (`groupHeader` is that rhythm on one line).
        minHeight: metrics.groupHeader,
        paddingTop: HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx,
        justifyContent: 'flex-end' as const,
        paddingBottom: HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx,
        // On the page's text edge, with its rows' marks and trailing facts (`resolveRestingTextInsetPx`); a ruled list
        // keeps its rows' own inset; a catalog side list stands on its rows' mark edge.
        paddingHorizontal: catalogSideList ? CATALOG_SIDE_INSET : ruledInsetPx ?? restingHeadingInsetPx,
        // Pinned over scrolling rows, so on an opaque ground it paints that ground (the page role); a translucent
        // material's plane is its own, and the heading is not pinned there.
        ...(containingMaterial === undefined ? { backgroundColor: palette?.page ?? theme.colors.surface } : {}),
      },
    } : {
      sectionHeaderTitleRole: 'group' as const,
      sectionHeaderStyle: {
        minHeight: metrics.groupHeader,
        paddingTop: HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx,
        justifyContent: 'flex-end' as const,
        paddingBottom: HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx,
        // On the rows' glyph edge, the column's text edge, in the table and the list beside a detail alike (D12).
        paddingLeft: TABLE.insetStart,
        paddingRight: TABLE.insetTrailing,
        ...(containingMaterial === undefined ? { backgroundColor: palette?.page ?? theme.colors.surface } : {}),
      },
    }),
    ...(props.groupAction === undefined ? {} : {
      sectionHeaderAction: (groupKey: string) => (
        <CollectionGroupActionButton
          action={props.groupAction?.(groupKey) ?? null}
          groupKey={groupKey}
          groupTitle={model.sections.find((section) => section.group?.key === groupKey)?.group?.title ?? groupKey}
          {...(props.testID === undefined ? {} : { testID: props.testID })}
        />
      ),
    }),
    ...(listOnPage ? { pageScroll: true } : {}),
    ...(pageWindows && listOnPage && renderVisibleRows !== undefined ? { renderVisibleRows: renderPresentedRows } : {}),
    ...(pageWindows && listOnPage ? { pageVirtualization: pageGeometry, ...(props.retainedRowKeys === undefined ? {} : { retainedRowKeys: props.retainedRowKeys }) } : {}),
    ...(nestedRows ? { collectionRole: 'treegrid' as const } : {}),
    wrapSectionHeader: (sectionKey, header) => (
      <driver.AnimatedView
        value={progress}
        tracks={transition?.kind === 'travel'
          ? happierCollectionTravelTrack(transition.plan.offsets.get(sectionCellKey(sectionKey)) ?? 0)
          : NO_TRACKS}
      >
        {header}
      </driver.AnimatedView>
    ),
  }), [canPeek, catalogDirectory, catalogSideList, directoryColumns, directoryHeadingInsetPx, driver, expandable, metrics, model, multipleStore, navigationKeys, nestedRows, onTableCellKey, setBranchOpen, treeNodes, props.retainedRowKeys, listOnPage, wrapTitles, ruledInsetPx, restingTextInsetPx, anatomy.loadingGlyph, pageWindows, pageGeometry, pageSections, renderVisibleRows, renderPresentedRows, sheetShown, pageSheetHeader, enclosingPageSheet, flatBrowseColors, flatBrowseSheet, containingMaterial, paintColor, palette, presentation, progress, props.groupAction, props.testID, props.withinSection, scrollOffsetRef, singleChoice === undefined, tabStopKey, theme.colors.divider, theme.colors.elevatedSurface, theme.colors.surface, transition, view.scrollRequest, viewportScrollRequest, rowGeometry, props.useRowActions, restingHeadingInsetPx]);

  // ---- Escape returns to the table from anywhere inside the Collection (web keyboard) ----
  const rootRef = useRef<View | null>(null);
  useCollectionCreateKey(props.create, rootRef);
  // A header render places the search in the caller's row, at the toolbar's bounded width; else it stays in the pane.
  const headerPlacesSearch = typeof props.header === 'function';
  // Keep the touch control's row in place while the first selectable rows are loading.
  const selectionMode = useListSelectionModeControl(multipleStore, selectableKeys.length > 0 || props.loading === true);
  const pageChrome = useHappierPageChromeInternal();
  // Too narrow for the one toolbar row (a phone, or a list narrowed beside a details pane): the toolbar folds into its
  // two calm rows (`CollectionToolbar`) and the search fills its row, instead of wrapping control by control. Before
  // the first measurement the host's phone header (it shows the title) already says so, so the first frame composes
  // right.
  // The fold width is at least the shared one, and grows to whatever this page's one row really needs: a caller's
  // toolbar reports when its trailing controls wrapped, and the Collection folds at that width, so it never draws two
  // scattered rows and never flips back and forth while the width stays within that need. The need belongs to the
  // controls it was measured with: when the folded toolbar's content shrinks it is forgotten, and the wide row
  // measures itself again (`CollectionToolbarFitReport`). The need and the room are both the toolbar row's own width,
  // reported with its layout, never the page's width at that moment: a narrowing window lays the row out before the
  // page reports its new width, and a need taken from the old one would keep the row folded at the width it fit.
  const [toolbarNeedPx, setToolbarNeedPx] = useState(0);
  const [toolbarRowPx, setToolbarRowPx] = useState<number | null>(null);
  const toolbarFit = useMemo<CollectionToolbarFitReport>(() => ({
    width: setToolbarRowPx,
    overflow: (width) => {
      setToolbarRowPx(width);
      setToolbarNeedPx((need) => Math.max(need, Math.ceil(width) + 1));
    },
    shrank: () => setToolbarNeedPx(0),
  }), []);
  const compactToolbar = size === null ? pageChrome?.showsTitle === true || pageChrome?.largeTitle === true
    : size.width < HAPPIER_PAGE_METRICS.toolbarFoldBelowWidthPx || (toolbarRowPx !== null && toolbarRowPx < toolbarNeedPx);
  // A phone's top-level collection page leads with its name as the large title, above the toolbar (lab `merged-list`
  // 390, as core's Inbox, `phone-P4`): the host's navigation row then carries no title of its own.
  const sectionTitle = props.titleKind === 'section';
  const largeTitle = props.title !== undefined && !sectionTitle && pageChrome?.largeTitle === true ? props.title : null;
  // That title's line is a phone main screen's head (core's `MainScreenHeader`, owner 11-15): the route's controls (the
  // Machine), the host's magnifier with the search folded behind it, and the toolbar's ⋯ and + stand on it.
  const renderSearchToggle = largeTitle !== null && props.search !== undefined ? pageChrome?.renderSearchToggle : undefined;
  const [columnSearchFolded, setColumnSearchFolded] = useState(false);
  const collapsesSearch = columnSearchFolded || renderSearchToggle !== undefined;
  const dismissSearchRef = useRef<() => void>(() => undefined);
  const dismissSearch = useCallback(() => dismissSearchRef.current(), []);
  const openSearchRef = useRef<() => void>(() => undefined);
  const openSearch = useCallback(() => openSearchRef.current(), []);
  const escapeEmptySearchRef = useRef<() => boolean>(() => false);
  const escapeEmptySearch = useCallback(() => escapeEmptySearchRef.current(), []);
  const search = useListCollectionSearch(props.search, rootRef, collapsesSearch ? dismissSearch : undefined,
    collapsesSearch ? openSearch : undefined, escapeEmptySearch);
  const searchDisclosure = useHappierSearchDisclosure(search.query, collapsesSearch ? search.clear : undefined);
  dismissSearchRef.current = searchDisclosure.close;
  // The draft belongs to the mounted input until the IME settles it. Compact chrome must not hide that input.
  const searchOpen = searchDisclosure.open || search.composing;
  openSearchRef.current = () => { if (!searchOpen) searchDisclosure.toggle(); else search.focus(); };
  const searchShown = !collapsesSearch || searchOpen;
  const retainSearchAction = columnSearchFolded || Platform.OS === 'web' && props.search?.conditions !== undefined;
  const revealSearch = searchDisclosure.reveal;
  const foldedSearch = useMemo(() => ({ listRef: rootRef, reveal: revealSearch }), [revealSearch]);
  const focusSearch = search.focus;
  const focusSearchOnOpen = searchDisclosure.focusOnOpen;
  useEffect(() => {
    if (focusSearchOnOpen) focusSearch();
    // Only an explicit open focuses; the field's focus owner is the same one across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSearchOnOpen]);
  const lendsTitleLine = largeTitle !== null && typeof props.header === 'function';
  const titleLineLend = useMemo(() => lendsTitleLine ? ({ ...createHappierNodeOutlet(), collapsesSearch }) : null,
    [collapsesSearch, lendsTitleLine]);
  const header = typeof props.header === 'function' ? props.header({
    title: props.title === undefined || (!sectionTitle && (pageChrome?.showsTitle === true || largeTitle !== null)) ? null : (
      <HappierText variant="heading" tone="neutral" accessibilityRole="header" numberOfLines={1}>{props.title}</HappierText>
    ),
    search: search.control === null || (!searchShown && !retainSearchAction) ? null : (
      <View style={[headerSearchStyle, props.search?.width === 'fill' ? fillSearchStyle
        // Phone-narrow it grows into the row beside the toolbar's round buttons, from the same readable basis, so a
        // caller's own wrapping row still gives it a line of its own.
        : compactToolbar ? { flexGrow: 1, flexBasis: HEADER_SEARCH_WIDTH * accessibility.textScale }
          // Wide, it gives way first: from its readable measure down to the narrowest the row allows, so the
          // trailing controls keep the one row (lab a2) instead of wrapping under it and folding the toolbar. A
          // wrapping row breaks its line on each control's own width before anything narrows, so the field's own
          // width is that narrowest: counted at its input's content width, a 1440 Tasks row wrapped with room to spare.
          : props.search?.width === 'fixed' ? { width: HAPPIER_PAGE_METRICS.toolbarSearchMinWidthPx * accessibility.textScale }
          : { flexGrow: 1, flexBasis: HAPPIER_PAGE_METRICS.toolbarSearchMinWidthPx * accessibility.textScale,
            width: HAPPIER_PAGE_METRICS.toolbarSearchMinWidthPx * accessibility.textScale, maxWidth: HEADER_SEARCH_WIDTH * accessibility.textScale },
          columnSearchFolded && fillSearchStyle, !searchShown && { display: 'none' }]}>
        {search.control}
      </View>
    ),
    selection: selectionMode,
    // Under a large title the route's controls stand on the title's line instead.
    pageActions: largeTitle !== null ? null : pageChrome?.renderNavigationActions?.(null) ?? null,
  }) : props.header;
  const close = model.actions.close;
  const hasOpen = openKey !== null;
  // The emptied search's Escape is this same Escape: it closes the open item.
  escapeEmptySearchRef.current = () => {
    if (!hasOpen) return false;
    close();
    return true;
  };
  useEffect(() => {
    if (!hasOpen || Platform.OS !== 'web' || typeof document === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const root = rootRef.current as unknown as { contains?: (node: Node) => boolean } | null;
      const active = document.activeElement;
      if (root === null || typeof root.contains !== 'function' || active === null || !root.contains(active)) return;
      // Text being written keeps its own Escape; a web text input already holds its keys, a code editor lets them through.
      if (active.closest('[role="textbox"]') !== null) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('keydown', onKeyDown); };
  }, [close, hasOpen]);

  const paneSelectionRef = useRef({ key: openKey, hosted: pane });
  useEffect(() => {
    const previous = paneSelectionRef.current.key;
    const wasHosted = paneSelectionRef.current.hosted;
    paneSelectionRef.current.key = openKey;
    paneSelectionRef.current.hosted = pane;
    if (previous === null || openKey !== null) return;
    if (navigationKeyIndexByKey.has(previous)) {
      model.actions.requestFocus(previous);
    } else if (tabStopKey !== null && Platform.OS === 'web' && typeof document !== 'undefined'
      && (document.activeElement === document.body || (wasHosted && detailsPaneHost?.isFocusWithin?.() === true))) {
      // The app can retain the exiting detail after its selection clears. Move focus before it disappears.
      model.actions.requestFocus(tabStopKey);
    }
  }, [detailsPaneHost, model.actions, navigationKeyIndexByKey, openKey, pane, tabStopKey]);
  const authorFocusRequest = props.selection?.focusRequest;
  useEffect(() => {
    if (authorFocusRequest !== undefined) model.actions.requestFocus(authorFocusRequest.key);
    // A caller's request is one object identity, not a request on every model update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorFocusRequest]);

  const onSelectedKeyChange = model.actions.open;
  const focus = model.actions.focus;
  const authorFocus = props.selection?.onFocusedKeyChange;
  const onFocusedKeyChange = useCallback((key: string, observedViewport?: HappierCollectionViewport) => {
    focus(key, observedViewport ?? viewport);
    authorFocus?.(key);
  }, [authorFocus, focus, viewport]);
  const authorActivatable = props.selection?.isItemActivatable;
  const isItemActivatable = useCallback(
    (cell: CollectionCell<Item>) => cell.kind === 'item' && (authorActivatable?.(cell.item) ?? true),
    [authorActivatable],
  );
  const authorSelectable = authorMultiple?.isItemSelectable;
  const isItemSelectable = useCallback(
    (cell: CollectionCell<Item>) => cell.kind === 'item' && (authorSelectable?.(cell.item) ?? true),
    [authorSelectable],
  );
  const authorSingleSelectable = singleChoice?.isItemSelectable;
  const isSingleItemSelectable = useCallback(
    (cell: CollectionCell<Item>) => cell.kind === 'item' && authorSingleSelectable?.(cell.item) !== false,
    [authorSingleSelectable],
  );
  const authorUnavailableReason = singleChoice?.unavailableReason;
  const unavailableReason = useCallback(
    (cell: CollectionCell<Item>) => cell.kind === 'item' ? authorUnavailableReason?.(cell.item) ?? null : null,
    [authorUnavailableReason],
  );

  // ---- the chrome: column header, keyboard hints, the window-honesty line ----
  // Beside the open pane the list keeps the split list's chrome (its bar and keys), like the lab's Desk list.
  const wide = composition === 'table' || composition === 'split' || (composition === 'list' && pane && openKey !== null);
  const desktop = platform === null || platform.platform === 'web' || platform.platform === 'desktop';
  // An empty Collection has no row chrome, except the table's named-order control remains reachable.
  const hasRows = model.keys.length > 0;
  // The first window is still arriving: the table already stands (its column titles, its enclosure) so the rows
  // land exactly where their skeleton rows stood.
  const loadingFirstWindow = props.loading === true && !hasRows;
  const hostNotice = useContext(PluginUiSurfaceNoticeContext);
  const loadingNotice = loadingFirstWindow ? hostNotice : null;
  const cardsWide = composition === 'cards';
  // The key line names `open` and `back`, which only a collection with a detail has. One that opens nothing
  // (`detail: 'none'`), or a collection on another section's sheet (a preview among a page's sections), is read
  // rather than driven: no key hints, only the window line.
  // The key legend belongs to the page's own collection: under one section of a page (a database Overview's
  // Tables) it would float between that page's sections.
  const showHints = (wide || (cardsWide && detail !== 'none' && geometry?.mode === 'split')) && desktop && hasRows
    && detail !== 'none' && enclosingPageSheet === null && props.titleKind !== 'section';
  const transitionTracks = transition?.kind === 'travel' ? HAPPIER_COLLECTION_TRANSITION_TRACKS.columns : NO_TRACKS;
  // The bar above the rows keeps its height in the table and beside a detail, so opening or closing never moves
  // the rows under it: the table's column titles, or the first of them beside a detail (lab dbInsights/detail). The
  // window's coverage is said once, in the footer, never again in this bar.
  const namedOrderHeader = rowGeometry === 'table' && props.sort?.orders !== undefined;
  // A collection resting as a list has no bar at rest, so it draws none beside a detail either: opening an item
  // never moves its rows.
  // A data grid that read no rows still names its columns: the result has a shape even when it is empty.
  const emptyGridHeader = gridScroll && (anatomy.fields?.length ?? 0) > 0;
  const headerBar = (hasRows || loadingFirstWindow || namedOrderHeader || emptyGridHeader) && wide && presentation === 'table';
  const sortableHeader = props.sort?.onChange !== undefined && (namedOrderHeader || columns.some((column) => column.sortable));
  // Columns with a second header line (a type under a name) stand in a taller bar.
  // A flat section's table, and a table with no card of its own (one lying on the page: a catalogue's tables, a result
  // grid), rules its header between its text edges, where its rows' hairlines run, never across the row fills' bleed
  // past the page text column (DESIGN-ACCEPT-DBW-1213 D-2b: header ruled 581–1384 under a text column 593–1372).
  const tableRulesOnTextEdges = flatSectionTable || (rowGeometry === 'table' && enclosingPageSheet === null && !sheetTable && !onBodyEdge);
  const headerHeight = columns.some((column) => column.subtitle !== undefined)
    ? TABLE.headerHeight + readCollectionLineHeight('meta', theme, typography, accessibility.textScale) - TABLE.headerSubtitleOverlap
    : TABLE.headerHeight;
  // The table's first label stands on the rows' glyph edge, with the group headings (owner 2026-12-01 21:40Z): its cell
  // takes the glyph's box and gap, so the columns after it keep their place over their cells.
  const headerLead = anatomy.loadingGlyph === false ? 0 : leadingGlyphPx(anatomy);
  const headerColumns = headerLead === 0 ? columns : columns.map((column, index) => (
    index !== 0 || column.flex === true ? column : { ...column, minWidth: column.minWidth + headerLead }));
  const resizeHandle = (column: ResolvedColumn<Item>) => {
    const sizing = column.sizing;
    if (sizing === undefined || tableColumnSizing === undefined) return null;
    const columnKey = column.fieldKey;
    const { width, minWidth, committedWidth } = sizing;
    const resizeEnd = (width: number) => {
      if (!Number.isFinite(width)) return;
      const acceptedWidth = Math.max(minWidth, width);
      if (acceptedWidth !== committedWidth) tableColumnSizing.onResizeEnd({ columnKey, width: acceptedWidth });
    };
    if (tableColumnSizing.renderHandle !== undefined) return tableColumnSizing.renderHandle({ columnKey, width, minWidth, resizeEnd });
    return (
      <CollectionColumnResizeHandle
        title={column.title}
        width={width}
        minWidth={minWidth}
        // A column never needs to be wider than the table's own room.
        maxWidth={Math.max(sizing.minWidth, tableWidth)}
        onDrag={(width) => setDraftColumn(width === null ? null : { columnKey, width })}
        onResizeEnd={resizeEnd}
        {...(props.testID === undefined ? {} : { testID: `${props.testID}:resize:${columnKey ?? 'title'}` })}
      />
    );
  };
  const headerTraversal = useMountedRowTraversal();
  const columnHeader = !headerBar ? null : rowGeometry === 'list' && transition === null ? (
    // No press border here, as in the table's header: the full inset puts the title on the rows' edge.
    <View style={[tableRowContentStyle, { height: headerHeight, paddingLeft: TABLE.insetStart, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }]}>
      {/* Read from the rows' own names, as the table's plain titles are. */}
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={flexCellStyle}>
        <HappierText variant="meta" tone="neutral" numberOfLines={1}>{anatomy.columnTitles.title}</HappierText>
      </View>
    </View>
  ) : (
    <driver.AnimatedView value={progress} tracks={transitionTracks} style={[{ height: headerHeight, borderBottomWidth: 1, borderBottomColor: theme.colors.divider },
      tableRulesOnTextEdges ? flatSectionTableRuleStyle : null]}>
      <View
        // Titles are read from the rows' own names; only sort buttons are controls a reader reaches here.
        {...(sortableHeader || tableColumnSizing !== undefined ? {} : { 'aria-hidden': true, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const })}
        // No press border here: the full inset puts the first label on the rows' glyph edge.
        style={[tableRowContentStyle, { height: headerHeight - 1, paddingLeft: tableRulesOnTextEdges ? 0 : TABLE.insetStart,
          paddingRight: tableValueEndPx - (tableRulesOnTextEdges ? TABLE.insetEnd : 0) }]}
      >
        {treeStage === null ? null : <View style={{ width: TABLE.treeIndent }} />}
        <TableHeaderTraversalContext.Provider value={headerTraversal}>{headerColumns.map((column) => (
          column.key === 'title' && namedOrderHeader && props.sort !== undefined ? (
            <CollectionOrderHeader
              key={column.key}
              column={column as ResolvedColumn<unknown>}
              sort={props.sort}
              resizeHandle={resizeHandle(column)}
              {...(props.testID === undefined ? {} : { testID: `${props.testID}:sort:title` })}
            />
          ) : props.sort !== undefined
            && namedOrderHeader
            && props.sort.orderColumns?.[column.key] !== undefined ? (
            <CollectionOrderHeader
              key={column.key}
              column={column as ResolvedColumn<unknown>}
              sort={props.sort}
              resizeHandle={resizeHandle(column)}
              {...(props.testID === undefined ? {} : { testID: `${props.testID}:sort:${column.key}` })}
            />
          ) : column.sortable && props.sort?.onChange !== undefined && column.fieldKey !== null ? (
            <CollectionSortHeader
              key={column.key}
              column={column as ResolvedColumn<unknown>}
              fieldKey={column.fieldKey}
              sort={props.sort}
              onChange={props.sort.onChange}
              resizeHandle={resizeHandle(column)}
              {...(props.testID === undefined ? {} : { testID: `${props.testID}:sort:${column.fieldKey}` })}
            />
          ) : (
            <CollectionPlainHeader key={column.key} column={column as ResolvedColumn<unknown>} sortableHeader={sortableHeader}
              {...(props.sort !== undefined && column.fieldKey !== null && column.fieldKey === props.sort.key ? { shownSort: props.sort } : {})}
              resizeHandle={resizeHandle(column)} />
          )
        ))}</TableHeaderTraversalContext.Provider>
      </View>
    </driver.AnimatedView>
  );
  const hint = {
    move: translate('happier.plugin-ui.collection.hint.move', 'move'),
    open: translate('happier.plugin-ui.collection.hint.open', 'open'),
    close: translate('happier.plugin-ui.collection.hint.close', 'close'),
  };
  const focusedPeek = tabStopKey !== null && canPeek(tabStopKey);
  const hints = !showHints ? null : presentation === 'board' ? [
    ['←', '→', translate('happier.plugin-ui.collection.hint.columns', 'columns')],
    ['J', 'K', translate('happier.plugin-ui.collection.hint.cards', 'cards')],
    ['↵', hint.open],
    ['esc', hint.close],
  ] : presentation === 'grid' || presentation === 'flow' ? [
    ['←', '→', '↑', '↓', hint.move],
    ['↵', hint.open],
    ['esc', hint.close],
  ] : (composition === 'split' || composition === 'list') && transition === null
    // Only a table has a table to return to. A list in a dialog leaves Escape to its enclosing close/back owner.
    ? [['J', 'K', hint.move], ['esc', presentation === 'table'
      ? translate('happier.plugin-ui.collection.hint.table', 'table') : hint.close]]
    : [
        ['J', 'K', hint.move],
        // Space is named only for what it does here: select, or the peek this anatomy really has.
        ...(multipleStore !== null && (multipleSnapshot.isSelectionMode || !focusedPeek)
          ? [['space', translate('happier.plugin-ui.collection.hint.select', 'select')]]
          : focusedPeek ? [['space', translate('happier.plugin-ui.collection.hint.peek', 'peek')]] : []),
        ['↵', hint.open],
        ['esc', translate('happier.plugin-ui.collection.hint.back', 'back')],
        ...(props.create === undefined ? [] : [[CREATE_KEY.toUpperCase(), props.create.hint]]),
        ['⌘K', translate('happier.plugin-ui.collection.hint.anything', 'anything')],
      ];
  const continuations = continuationEntries ?? [];
  const statement = props.windowStatement ?? (model.window.kind === 'unavailable' ? model.window.reason : undefined);
  const windowLine = statement === undefined ? undefined : typeof statement === 'string' ? [statement] : statement;
  const statusOutlet = useMemo(createHappierNodeOutlet, []);
  const hasFooterFacts = hints !== null || windowLine !== undefined || continuations.length > 0;
  // A collection that scrolls its own rows seats its footer under one rule, below the rows' clip edge, so a record cut
  // there reads as the list going on under it rather than lying on the footer (DESIGN-ACCEPT-DBW-1213 D-3c, D-5c: the
  // pager on a clipped record above a phone's tab bar). The window line under a seated footer shares that rule.
  const footerSeated = props.footer !== undefined && !pageScroll;
  // On the page the rule runs between the page's text edges, as the header's and the rows' do; on a card, edge to edge.
  const footerRuleOnTextEdges = enclosingPageSheet === null && !sheetTable && !onBodyEdge;
  const seatedFooter = footerSeated ? (
    <View style={fixedFooterSeatStyle}>
      <View pointerEvents="none" style={[fixedFooterRuleStyle, footerRuleOnTextEdges ? flatSectionTableRuleStyle : null,
        { backgroundColor: theme.colors.divider }]} />
      {props.footer}
    </View>
  ) : props.footer;
  const renderFooterLine = (status: ReactNode) => !hasFooterFacts && status == null ? null : (
    <View style={[footerStyle, { borderTopColor: theme.colors.divider },
      footerSeated ? seatedFooterLineStyle : footerRuleOnTextEdges ? footerLineOnTextEdgesStyle : null]} testID={props.testID === undefined ? undefined : `${props.testID}:footer`}>
      {hints === null ? null : (
        <View
          style={[lineStyle, hintsLineStyle]}
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          testID={props.testID === undefined ? undefined : `${props.testID}:hints`}
        >
          <View style={hintsWrapStartStyle} />
          {hints.map((hint) => (
            <View key={hint.join(' ')} style={hintStyle}>
              {hint.slice(0, -1).map((key) => <CollectionKeyCap key={key} label={key} />)}
              <HappierText variant="meta" tone="muted">{hint[hint.length - 1]}</HappierText>
            </View>
          ))}
        </View>
      )}
      <View style={flexCellStyle} />
      {windowLine === undefined ? null : (
        <View style={[lineStyle, { flexShrink: 1, overflow: 'hidden' }]}>
          {windowLine.map((part, index) => (
            // Each fact stays its own text. A narrow footer keeps the count (first) and the honesty fact (last,
            // "… has more") and gives the middle detail away first (lab: "12 loaded · Azure DevOps has more").
            <View key={`${index}:${part}`} style={[lineStyle, { flexShrink: windowPartShrink(index, windowLine.length), minWidth: 0 }]}>
              {index === 0 ? null : <HappierText variant="meta" tone="muted" aria-hidden>·</HappierText>}
              <HappierText variant="meta" tone="muted" numberOfLines={1} tabularNumbers style={cellTextStyle}>{part}</HappierText>
            </View>
          ))}
        </View>
      )}
      {status}
      {continuations.map((continuation) => (
        <View key={continuation.key}>
        {/* Only where this footer scrolls with the rows can reaching it mean "the reader is at the end". */}
        {pageScroll ? continuationReach.get(continuation.key) : null}
        <HappierPressable
          accessibilityRole="button"
          accessibilityLabel={continuation.label}
          busy={continuation.busy === true}
          onPress={continuation.load}
          {...(props.testID === undefined ? {} : { testID: `${props.testID}:continuation:${continuation.key}` })}
          style={(state) => ({ opacity: state.pressed || state.busy ? 0.6 : 1 })}
        >
          <HappierText variant="meta" tone="secondary" numberOfLines={1}>{continuation.label}</HappierText>
        </HappierPressable>
        </View>
      ))}
    </View>
  );
  const footerLine = props.header === undefined ? renderFooterLine(null)
    : <HappierNodeOutletView outlet={statusOutlet} render={renderFooterLine} />;

  const summaryRows = props.summaryRows === undefined || props.summaryRows.length === 0 || !hasRows ? null : (
    <CollectionSummaryRows
      rows={props.summaryRows}
      geometry={rowGeometry}
      columns={columns as readonly ResolvedColumn<unknown>[]}
      leadingWidth={treeStage === null ? 0 : TABLE.treeIndent}
      paddingEnd={tableValueEndPx}
      onSectionTextEdges={tableRulesOnTextEdges}
      height={metrics.tableRow}
      fields={anatomy.fields ?? NO_FIELDS}
      pageRowInsetPx={pageSections && rowGeometry === 'list' ? pageRowInsetPx : null}
      pageRowSlotPx={measuredAccessoryWidth}
      framed={sheetTable || enclosingPageSheet?.framed === true}
    />
  );

  // ---- the panes ----
  const overlayDetail = transition?.kind === 'travel';
  // Beside the host details pane the detail is not in this stage at all: the pane shows it (below).
  const detailVisible = !pane && (composition === 'split' || composition === 'detail' || overlayDetail);
  const headingFocus = useCollectionDetailHeadingFocusInternal(detail === 'none' ? null : openKey, pane || detailVisible);
  // The detail that is leaving stays on screen while it leaves: the caller has already closed it, so its last
  // rendering is kept for exactly the close, and it takes no input.
  const lastDetailRef = useRef<ReactNode>(null);
  // Where the detail is the page (a phone, no pane beside it) the page's toolbar gives way to it, and it leads with
  // the one way back and, given `detailHeader`, the hosted title band: the same header the app pane draws.
  const pushedPage = !pane && composition === 'detail' && detail !== 'none';
  // The host's pane, pushed over the page (a phone), is the page too: the list's own toolbar gives way to it alike.
  const panePushed = pane && openKey !== null && !panePlacement.beside;
  const inlineSplit = !pane && composition === 'split';
  const headerHosted = (pane || pushedPage || inlineSplit) && (props.detailHeader !== undefined || props.useDetailHeader !== undefined);
  const detailNode = openKey !== null && props.renderDetail !== undefined && detail !== 'none'
    ? <CollectionDetailHeadingFocusContext.Provider value={headerHosted ? null : headingFocus}>
        {props.renderDetail(openKey, { headerHosted, pushed: composition === 'detail' || (pane && !panePlacement.beside) })}
      </CollectionDetailHeadingFocusContext.Provider>
    : transition !== null ? lastDetailRef.current : null;
  lastDetailRef.current = openKey !== null ? detailNode : transition !== null ? lastDetailRef.current : null;
  const renderPushedHeader = (placement: PushedDetailHeaderPlacementInternal) => openKey === null ? null : (
    <CollectionDetailHeadingFocusContext.Provider value={headerHosted && placement !== 'backOnly' ? headingFocus : null}>
      <CollectionOwnedDetailHeader
        mode="pushed" itemKey={openKey} readHeader={props.detailHeader} useHeader={props.useDetailHeader}
        onClose={close} placement={placement}
        // The way back reads as this page's name, the page it returns to (lab merged-detail-pr phone "‹ PRs & Issues").
        {...((props.title ?? props.detailBackLabel) === undefined ? {} : { backLabel: props.title ?? props.detailBackLabel })}
        {...(props.detailTestID === undefined ? {} : { testID: props.detailTestID })}
      />
    </CollectionDetailHeadingFocusContext.Provider>
  );
  // A pushed detail may carry its hosted title in its own scrolling story (`useDetailPageLead`), as the lab's phone
  // detail does; while it does, the band keeps only the way back. The band keeps one header instance either way.
  const pushedDetailPage = usePushedDetailPageInternal(renderPushedHeader, pushedPage && headerHosted && openKey !== null);
  const pushedHeader = pushedPage ? pushedDetailPage.band : null;
  const pushedLead = pushedDetailPage.lead;
  const detailLeaving = openKey === null && transition !== null;
  const listRatio = geometry?.mode === 'split' ? geometry.listRatio : 1;
  const listVisible = composition !== 'detail';
  const listFlex = composition === 'split' && !overlayDetail ? listRatio : 1;
  const detailPaneStyle: HappierPortableStyle = overlayDetail
    ? { position: 'absolute', top: 0, bottom: 0, right: 0, left: (size?.width ?? 0) * listRatio }
    : composition === 'split' ? { flex: 1 - listRatio } : { flex: 1 };
  const detailTracks = overlayDetail ? HAPPIER_COLLECTION_TRANSITION_TRACKS.detail : NO_TRACKS;
  // Pushed, the detail is the page and stands on the page column's edge; beside the list (or travelling over it) it
  // is a column of its own, which draws its whole edge (`DetailsPaneBody`).
  const pageColumnEdgePx = useHappierColumnEdgePx();
  const detailColumnEdgePx = pushedPage ? pageColumnEdgePx : 0;
  // The pause before a page table (flat or on its sheet) replaces space rather than adding to it (LAYOUT-ACCEPT-1120): under the page's
  // purpose line the sheet is the page's first group and keeps the group pause (DESIGN.md "Shell grid"; UI refinements
  // "first-group gap 28"); under a count or filter line it stays close. A lone group's title above the sheet brings that
  // pause itself.
  const sheetLeadPx = !tableKeepsLead || !stageOnSheetEdge || !pageScroll || pushedPage || loneGroup !== null ? 0
    : props.sheetAfter === 'purpose' ? HAPPIER_PAGE_METRICS.sectionGapPx
      : props.sheetAfter === 'line' ? HAPPIER_PAGE_METRICS.collectionLineSheetGapPx : 0;

  // The open item stays marked in the list or on its card while its detail is open anywhere: in the split, pushed,
  // in the host details pane, or wherever the caller shows it (`detail: 'none'`).
  const fadeTracks = transition?.kind === 'fade'
    ? (composition === 'table' ? HAPPIER_COLLECTION_REDUCED_MOTION_TRACKS.out : HAPPIER_COLLECTION_REDUCED_MOTION_TRACKS.in)
    : NO_TRACKS;

  const listSelection: ListSelectionProps<CollectionCell<Item>> = singleChoice === undefined ? {
    selectedKey: navigationSelectedKey,
    onSelectedKeyChange,
    onFocusedKeyChange,
    isItemActivatable,
    ...(authorMultiple === undefined ? {} : {
      multiple: {
        store: authorMultiple.store,
        isItemSelectable,
        ...(authorMultiple.retainedSelectionKeys === undefined ? {} : { retainedSelectionKeys: authorMultiple.retainedSelectionKeys }),
      },
    }),
  } : {
    single: {
      ...singleChoice,
      isItemSelectable: isSingleItemSelectable,
      unavailableReason,
    },
    onFocusedKeyChange,
    isItemActivatable,
  };
  const cardSelection: CollectionProps<Item>['selection'] = singleChoice === undefined ? {
    onFocusedKeyChange: props.selection?.onFocusedKeyChange,
    focusRequest: props.selection?.focusRequest,
    isItemActivatable: props.selection?.isItemActivatable,
    multiple: authorMultiple,
  } : props.selection;

  // Page sections sit in the page's content column; the toolbar above them (and what a page puts in it, a banner)
  // takes the same column, so a wide page never draws its toolbar wider than the list it controls. An explicit
  // `pageColumn` role (`reading` | `wide` | `dashboard`) applies the canonical `HAPPIER_PAGE_METRICS.columnMaxWidthPx`
  // measure directly.
  const pageColumnMaxWidthPx = props.pageColumn !== undefined
    ? HAPPIER_PAGE_METRICS.columnMaxWidthPx[props.pageColumn]
    : pageSections ? pageChrome?.columnMaxWidthPx : undefined;
  const headerOverList = props.headerPlacement === 'list' && !pageScroll;
  // A table keeps the gap under its header when it recomposes as a list (a phone, a narrow pane beside its detail).
  const toolbarTableGapPx = header != null && (rowGeometry === 'table' || presentation === 'table') && !pushedPage && !panePushed
    && loneGroup === null ? HAPPIER_PAGE_METRICS.collectionHeaderGapPx : 0;
  const stageLeadPx = sheetLeadPx || (headerOverList ? 0 : toolbarTableGapPx);
  // The narrowings in force stand on one quiet line under whatever header placed the search (lab `spfield` B).
  const headerTokenLine = headerPlacesSearch ? search.tokenLine : null;
  const searchToggle = renderSearchToggle === undefined || props.search === undefined ? null : renderSearchToggle({
    open: searchOpen,
    onPress: searchOpen ? searchDisclosure.close : searchDisclosure.toggle,
    accessibilityLabel: props.search.placeholder ?? props.search.label,
    ...(props.search.testID === undefined ? {} : { testID: `${props.search.testID}:toggle` }),
    controlRef: searchDisclosure.toggleRef,
  });
  const routeActions = largeTitle === null ? null
    : pageChrome?.renderNavigationActions?.(titleLineLend === null ? null : <HappierNodeOutletView outlet={titleLineLend} />, 'page') ?? null;
  const hasHostSearchToggle = renderSearchToggle !== undefined;
  const searchLabel = props.search?.placeholder ?? props.search?.label;
  const searchTestId = props.search?.testID;
  const hasSearchProp = props.search !== undefined;
  const stableSearchDisclosure = useMemo(() => searchDisclosure, [
    searchDisclosure.open, searchDisclosure.focusOnOpen, searchDisclosure.toggle,
    searchDisclosure.reveal, searchDisclosure.close, searchDisclosure.onKeyPress, searchDisclosure.toggleRef,
  ]);
  const toolbarSearchContextValue = useMemo(() => (
    !hasSearchProp ? null : {
      columnFolded: columnSearchFolded, setColumnFolded: setColumnSearchFolded,
      hostToggle: hasHostSearchToggle, shown: searchShown,
      label: searchLabel!,
      ...(searchTestId === undefined ? {} : { testID: `${searchTestId}:toggle` }),
      disclosure: stableSearchDisclosure,
    }
  ), [
    columnSearchFolded, hasHostSearchToggle, hasSearchProp, searchLabel, searchShown, searchTestId, stableSearchDisclosure,
  ]);
  const largeTitleActions = searchToggle === null && routeActions === null ? undefined : <>{searchToggle}{routeActions}</>;
  const headerRows = header == null ? null : (
    <View style={largeTitle !== null || (props.title === undefined && props.pageRoot !== true) ? headerStackStyle : pageHeaderStackStyle}>
      <CollectionFoldedSearchContext.Provider value={retainSearchAction && !searchShown ? foldedSearch : null}>
        <CollectionToolbarSearchContext.Provider value={toolbarSearchContextValue}>
          {header}
        </CollectionToolbarSearchContext.Provider>
      </CollectionFoldedSearchContext.Provider>
      {headerTokenLine}
    </View>
  );
  const toolbarHeader = header == null ? header : (
    <PageColumn maxWidthPx={pageColumnMaxWidthPx}>
      <CollectionToolbarCompactContext.Provider value={compactToolbar}>
        <CollectionToolbarOverflowContext.Provider value={toolbarFit}>
        <CollectionToolbarStatusOutletContext.Provider value={statusOutlet}>
        <CollectionTitleLineLendContext.Provider value={titleLineLend}>
          {/* The header's pieces (the toolbar, a banner the page puts under it, a stale-data line) stand apart. A
              Collection that is the page (it carries the page's name) opens with the pane header's top space, as the
              host's identity row does while the page loads, so the toolbar never sits on the pane's edge. */}
          {/* Core's page title owner at its display step; its own top space under the navigation row. The header stays
              the same element whether or not the large title leads it, so a focused search survives the host handing
              the page its large title at a phone width (QB80). */}
          {largeTitle === null ? null : (
            <HappierPageHeader title={largeTitle} largeTitle actionsLayout="hang"
              actions={largeTitleActions}
              testID={props.testID === undefined ? undefined : `${props.testID}:large-title`} />
          )}
          {props.headerInset ? <HappierContentInset>{headerRows}</HappierContentInset> : headerRows}
        </CollectionTitleLineLendContext.Provider>
        </CollectionToolbarStatusOutletContext.Provider>
        </CollectionToolbarOverflowContext.Provider>
      </CollectionToolbarCompactContext.Provider>
    </PageColumn>
  );

  const list = (
    <HappierPageLargeTitleDrawnContext.Provider value={largeTitle !== null}>
    <HappierCollectionRowActionsAtRestContext.Provider value={props.rowActionsAtRest === true}>
    <CollectionVirtualizerContext.Provider value={props.virtualizer}>
    <ListMultiSelectionProvider store={multipleStore}>
    <CollectionDrawsSelectionBarContext.Provider value={multipleStore}>
    <HappierCollectionLayoutContext.Provider value={layoutState}>
      <View ref={rootRef} testID={props.testID} style={listOnPage ? pageRootStyle : rootStyle}
        onLayout={pageScroll ? onPageViewportLayout : undefined}
        {...{ dataSet: { happierSelectionMode: multipleSnapshot.isSelectionMode ? 'true' : undefined } }}>
        {/* A page-sized collection scrolls the page's own header and footer with its items. */}
        {pageScroll || pushedPage || panePushed || headerOverList ? null : toolbarHeader}
        <PageScroller enabled={pageScroll && !pageVirtualized && !onBodyEdge} contained={containedSplit} windowed={presentation === 'grid' || (catalogDirectory && pageWindows && listOnPage)} viewport={viewport} request={viewportScrollRequest}>
        {/* Page-sized content scrolls, so its selection bar floats over the enclosing page frame; otherwise the footer and
            the default bar stand fixed at the collection's bottom and keep their seat. */}
        <HappierPageBarFrameProvider scope={pageScroll ? 'inherit' : 'none'}>
        {pageScroll && !pushedPage && !panePushed ? toolbarHeader : null}
        {/* Page sections sit in the page's content column, on the edge of the page header and sections around them. */}
        <PageColumn maxWidthPx={pageColumnMaxWidthPx} fill={!listOnPage}>
        <View ref={stageRef} testID={props.testID === undefined ? undefined : `${props.testID}:stage`} onLayout={onLayout}
          style={[listOnPage ? pageStageStyle : rootStyle, pageBoard ? pageBoardGrowStyle : null,
            stageOnSheetEdge ? { marginHorizontal: stageEdgeInsetPx } : null,
            flatSectionTableInsetPx > 0 ? { marginHorizontal: flatSectionTableInsetPx } : null,
            stageLeadPx > 0 ? { paddingTop: stageLeadPx } : null]}>
        <driver.AnimatedView value={progress} tracks={fadeTracks} style={pageBoard ? [pageStageRowStyle, pageBoardGrowStyle] : listOnPage ? pageStageRowStyle : stageStyle}>
            <View
              testID={props.listTestID}
              aria-hidden={!listVisible || undefined}
              accessibilityElementsHidden={!listVisible}
              importantForAccessibility={listVisible ? 'auto' : 'no-hide-descendants'}
              style={[paneStyle, { flex: listFlex }, listVisible ? null : hiddenStyle]}
            >
              {headerOverList ? toolbarHeader : null}
              {headerOverList && toolbarTableGapPx > 0 ? <View style={{ height: toolbarTableGapPx }} /> : null}
              <ListCollectionHeader search={headerPlacesSearch ? null : search.control} selectionMode={headerPlacesSearch ? null : selectionMode}
                {...(pageSections ? { leadingGapPx: HAPPIER_PAGE_METRICS.sectionHeaderGapPx } : {})}
                // Over the table it narrows, the search keeps the line gap a count line keeps (R4-14: flush on it, field
                // and sheet read as one block with a doubled edge).
                {...(tableKeepsLead ? { trailingGapPx: HAPPIER_PAGE_METRICS.collectionLineSheetGapPx } : {})}>
                {headerPlacesSearch ? null : search.tokenLine}
              </ListCollectionHeader>
              {loneGroup === null ? null : (
                <HappierListSection title={loneGroup.title} titleRole="section" style={loneGroupHeadingStyle}
                  {...(sections[0]?.count === undefined ? {} : { count: sections[0].count })}
                  {...(loneGroup.description === undefined ? {} : { description: loneGroup.description })}
                  {...(control.sectionHeaderAction === undefined ? {} : { action: control.sectionHeaderAction(loneGroup.key) })} />
              )}
              {loadingNotice ? (
                <SurfaceState kind="unavailable" size="line" title={loadingNotice.sentence} />
              ) : (presentation === 'board' || presentation === 'flow') && loadingFirstWindow ? (
                // A board that is still reading stands in the same skeleton rows as the table: nothing is
                // known yet about its columns, and "empty" would be a lie.
                <CollectionSkeletonRows
                  theme={theme}
                  rowHeight={metrics.listRow}
                  twoLines
                  viewportHeight={viewportHeight}
                  glyph={anatomy.loadingGlyph !== false}
                  glyphPicture={anatomy.glyphPicture}
                  {...(props.testID === undefined ? {} : { testID: props.testID })}
                />
              ) : flowMap !== null ? (
                <>
                  {rowsReleased ? (
                    <CollectionFlow<Item>
                      map={flowMap}
                      options={props.flow}
                      model={model}
                      anatomy={anatomy}
                      accessibilityLabel={props.accessibilityLabel}
                      selectedKey={selectedKey ?? null}
                      onFocusedKeyChange={onFocusedKeyChange}
                      tabStopKey={tabStopKey}
                      navigationKeys={navigationKeys}
                      navigationKeyIndexByKey={navigationKeyIndexByKey}
                      single={singleChoice}
                      multipleStore={multipleStore}
                      useRowItem={props.useRowItem}
                      empty={hasRows ? null : props.empty}
                      {...(props.testID === undefined ? {} : { testID: props.testID })}
                    />
                  ) : null}
                  {pageSections ? null : props.footer}
                  {footerLine}
                </>
              ) : cards ? (
                <>
                  <CollectionCards<Item>
                    presentation={presentation}
                    model={model}
                    anatomy={anatomy}
                    accessibilityLabel={props.accessibilityLabel}
                    width={size?.width ?? null}
                    height={viewportHeight}
                    narrow={geometry === null || geometry.mode !== 'split'}
                    boardLayout={props.boardLayout}
                    selectedKey={selectedKey}
                    focusRequest={model.focusRequest}
                    onFocusedKeyChange={onFocusedKeyChange}
                    tabStopKey={tabStopKey}
                    eligibleKeys={navigationKeys}
                    selection={cardSelection}
                    useRowActions={props.useRowActions}
                    useRowItem={props.useRowItem}
                    {...(props.minCardWidth === undefined ? {} : { minCardWidth: props.minCardWidth })}
                    {...(props.narrowGrid === undefined ? {} : { narrowGrid: props.narrowGrid })}
                    {...(props.groupAction === undefined ? {} : { groupAction: props.groupAction })}
                    {...(props.loading === undefined ? {} : { loading: props.loading })}
                    {...(props.loadingRows === undefined ? {} : { loadingRows: props.loadingRows })}
                    {...(props.empty === undefined ? {} : { empty: props.empty })}
                    {...(pageScroll ? { pageScroll: true } : {})}
                    {...(props.testID === undefined ? {} : { testID: props.testID })}
                  />
                  {props.footer}
                  {footerLine}
                </>
              ) : (
              <CollectionGridScroll enabled={gridScroll} width={gridRowsWidth} onViewportWidth={setGridViewportWidth}
                footer={gridScroll && (props.footer !== undefined || footerLine !== null) ? <>{seatedFooter}{footerLine}</> : null}>
              <HappierCollectionCellCursorContext.Provider value={hasTableCells ? cellCursor : null}>
              <CollectionStageContext.Provider value={stage as CollectionStage<unknown>}>
              <CollectionColumnsContext.Provider value={columns as readonly ResolvedColumn<unknown>[]}>
                <ListCollectionControlContext.Provider value={control}>
                  <List<CollectionCell<Item>>
                    accessibilityLabel={props.accessibilityLabel}
                    accessibilityPattern="grid"
                    density="compact"
                    contentContainerStyle={gaplessStyle}
                    {...(!rowsReleased ? { items: NO_CELLS } : grouped ? { sections } : { items: sections[0]?.data ?? NO_CELLS })}
                    keyForItem={readCellKey}
                    renderItem={renderCollectionCell as (cell: CollectionCell<Item>) => ReactElement}
                    selection={listSelection}
                    revealRequest={openRowReveal}
                    // A page list's bar heads its table's sheet, above the first band.
                    header={!rowsReleased ? null : columnHeader ?? (pageSections && sheetTable ? pageSheetHeader : null)}
                    empty={!rowsReleased ? null : loadingFirstWindow ? (
                      <CollectionSkeletonRows
                        theme={theme}
                        rowHeight={rowGeometry === 'table' ? metrics.tableRow : metrics.listRow}
                        twoLines={rowGeometry === 'list'}
                        viewportHeight={viewportHeight}
                        {...(props.loadingRows === undefined ? {} : { rows: props.loadingRows })}
                        {...(pageScroll ? { pageRun: true } : {})}
                        glyph={anatomy.loadingGlyph !== false}
                        glyphPicture={anatomy.glyphPicture}
                        catalog={rowRole === 'catalogRow' && rowGeometry === 'list'}
                        {...(catalogDirectory ? { directory: { columns: directoryColumns, columnGapPx: CATALOG_ROW.directoryColumnGap } } : {})}
                        {...(ruledInsetPx === null ? {} : { ruledInsetPx })}
                        {...(props.testID === undefined ? {} : { testID: props.testID })}
                      />
                    ) : hasRows ? null /* Rows folded into their bands are not an empty Collection. */ : stageOnSheetEdge ? (
                      // The stage already stands on the sheet edge, so a line in the empty slot steps only the rest of
                      // the way to the page's text edge (WAVE-ACCEPT-1117C: it sat a whole text inset further in).
                      <HappierColumnEdgeContext.Provider value={pageColumnEdgePx + stageEdgeInsetPx}>{props.empty}</HappierColumnEdgeContext.Provider>
                    ) : props.empty}
                    footer={(pageSections || gridScroll || props.footer === undefined) && (gridScroll || footerLine === null) && summaryRows === null ? undefined : (
                      <>
                        {summaryRows}
                        {pageSections || gridScroll ? null : seatedFooter}
                        {gridScroll ? null : footerLine}
                      </>
                    )}
                  />
                </ListCollectionControlContext.Provider>
              </CollectionColumnsContext.Provider>
              </CollectionStageContext.Provider>
              </HappierCollectionCellCursorContext.Provider>
              </CollectionGridScroll>
              )}
            </View>
            {composition === 'split' && !overlayDetail && railResize.canResize ? <HappierResizeHandle
              axis="x" edge="end" labels={{ label: railLabels.resize, hint: railLabels.resizeHint, value: railLabels.resizeValue }}
              testID={props.testID ? `${props.testID}-resize-handle` : undefined}
              interactionProps={Platform.OS === 'web' ? railResize.webHandleProps : railResize.panHandlers}
              accessibilityHandleProps={railResize.accessibilityHandleProps}
              showIndicator={false}
              active={railResize.dragging}
              style={{ position: 'absolute', left: (size?.width ?? 0) * listRatio - 10, top: 0, bottom: 0, width: 10, zIndex: 1000 }}
            /> : null}
            <driver.AnimatedView
              value={progress}
              tracks={detailTracks}
              testID={props.detailTestID}
              pointerEvents={detailLeaving ? 'none' : 'auto'}
              style={[
                paneStyle,
                detailPaneStyle,
                // Settled beside the list, the details stand on the same surface as the list (a glass dialog reads as one
                // sheet); while they travel over it or stand alone, they carry the page's own paint.
                composition === 'split' && transition === null
                  ? null
                  : { backgroundColor: paintColor((palette ?? resolveHappierUiPalette(theme)).page, 'transparent') },
                composition === 'split' || overlayDetail ? { borderLeftWidth: 1, borderLeftColor: theme.colors.divider } : null,
                detailVisible ? null : hiddenStyle,
              ]}
            >
              <HappierCollectionDetailWidthContext.Provider value={composition === 'split' && !overlayDetail && geometry?.mode === 'split' ? geometry.detailWidthPx : null}>
                <HappierColumnEdgeContext.Provider value={detailColumnEdgePx}>
                {pushedPage && openKey !== null ? pushedHeader : null}
                {inlineSplit && headerHosted ? renderPushedHeader(props.detailOpenIntent === 'landing' ? 'inlineLanding' : 'inlineSplit') : null}
                <PushedDetailLeadContextInternal.Provider value={pushedLead}>
                {pane ? null : (props.detailHeader === undefined && props.useDetailHeader === undefined) ? detailNode
                  // The hosted detail body and its identity stand on the same text edge in every container.
                  : <DetailsPaneBody inset>{detailNode}</DetailsPaneBody>}
                </PushedDetailLeadContextInternal.Provider>
                </HappierColumnEdgeContext.Provider>
              </HappierCollectionDetailWidthContext.Provider>
            </driver.AnimatedView>
          </driver.AnimatedView>
        </View>
        </PageColumn>
        {/* Page sections in a caller's footer own their insets, just like its header. */}
        {pageSections && loadingNotice === null ? props.footer : null}
        {/* A live selection's count and way out, when the author mounted no bar of their own. */}
        <ListDefaultSelectionBar store={multipleStore} drawnByCollection />
        </HappierPageBarFrameProvider>
        </PageScroller>
        {pane ? (
          // The page's app details pane: the same detail, beside the page with the pane's own motion, width and
          // Escape; the list narrows beneath it and keeps the open item marked.
          <CollectionDetailHeadingFocusContext.Provider value={(props.detailHeader === undefined && props.useDetailHeader === undefined) ? null : headingFocus}>
          <CollectionOwnedDetailHeader
            mode="pane" itemKey={openKey} readHeader={props.detailHeader} useHeader={props.useDetailHeader}
            onClose={close}
            {...(props.detailTestID === undefined ? {} : { testID: props.detailTestID })}
          >
            {detailNode}
          </CollectionOwnedDetailHeader>
          </CollectionDetailHeadingFocusContext.Provider>
        ) : null}
      </View>
    </HappierCollectionLayoutContext.Provider>
    </CollectionDrawsSelectionBarContext.Provider>
    </ListMultiSelectionProvider>
    </CollectionVirtualizerContext.Provider>
    </HappierCollectionRowActionsAtRestContext.Provider>
    </HappierPageLargeTitleDrawnContext.Provider>
  );
  return <>{pageChrome?.renderListScope?.(list, { answered: !loadingGroups }) ?? list}</>;
}

function hasKeyModifier(event: unknown): boolean {
  const modifiers = event !== null && typeof event === 'object'
    ? event as Readonly<{ shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }> : null;
  return modifiers?.shiftKey === true || modifiers?.ctrlKey === true || modifiers?.metaKey === true || modifiers?.altKey === true;
}

/**
 * The title column's named-order menu: the column's own title, quiet like its neighbours, naming the active
 * order and opening the shared menu's radio group (checks, focus and dismissal stay the menu owner's).
 */
/**
 * A sized column's trailing seam (`tableColumnSizing`): the shared resize handle, standing on the gutter after the
 * column. The column follows the pointer while it drags; the width is committed once, on release (or per arrow key).
 */
function CollectionColumnResizeHandle(props: Readonly<{
  title: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  onDrag: (width: number | null) => void;
  onResizeEnd: (width: number) => void;
  testID?: string;
}>): ReactElement {
  const translate = usePluginTranslation();
  const resize = useResizableSize({
    axis: 'x', resizeEdge: 'end', sizePx: props.width, minSizePx: props.minWidth, maxSizePx: props.maxWidth,
    onCommitSizePx: props.onResizeEnd,
    onDragSizePx: (width) => props.onDrag(width),
  });
  return (
    <HappierResizeHandle
      axis="x"
      labels={{ label: translate('happier.plugin-ui.collection.resizeColumn', 'Resize {title}').replace('{title}', props.title) }}
      interactionProps={Platform.OS === 'web' ? resize.webHandleProps : resize.panHandlers}
      accessibilityHandleProps={resize.accessibilityHandleProps}
      showIndicator={false}
      active={resize.dragging}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      style={columnResizeHandleStyle}
    />
  );
}

/** A sized column's title cell lets its seam reach the gutter past its edge; its title still ends in an ellipsis. */
function headerCellOverflow(column: ResolvedColumn<unknown>): HappierPortableStyle | null {
  return column.sizing === undefined ? null : visibleOverflowStyle;
}
const visibleOverflowStyle: HappierPortableStyle = { overflow: 'visible' };

/** The seam stands mid-gutter, past the column's own edge, above the next column's header. */
const columnResizeHandleStyle: HappierPortableStyle = {
  position: 'absolute', top: 0, bottom: 0, right: -TABLE.gap / 2 - 5, width: 10, zIndex: 1,
};

function CollectionOrderHeader(props: Readonly<{
  column: ResolvedColumn<unknown>;
  sort: CollectionSort;
  testID?: string;
  resizeHandle?: ReactNode;
}>): ReactElement {
  const [open, setOpen] = useState(false);
  const orderKeys = props.sort.orderColumns?.[props.column.key];
  const orders = orderKeys === undefined
    ? (props.sort.orders ?? [])
    : (props.sort.orders ?? []).filter((order) => orderKeys.includes(order.key));
  const selected = orders.find((order) => order.key === props.sort.key);
  const mappedElsewhere = orderKeys === undefined && Object.entries(props.sort.orderColumns ?? {})
    .some(([column, keys]) => column !== props.column.key && keys.includes(props.sort.key));
  const current = mappedElsewhere ? undefined : selected;
  const cellRef = useTableHeaderStop(current !== undefined);
  const title = props.column.title;
  const radioGroup = 'order';
  return (
    // The title starts where the column's values start (lab "Entry ⌄" over the titles), never centred in a wide cell.
    <View ref={cellRef} style={[cellStyle(props.column), orderHeaderCellStyle, headerCellOverflow(props.column)]} aria-sort={current === undefined ? 'none' : props.sort.direction}>
      <Dropdown
        open={open}
        onOpenChange={setOpen}
        trigger={current === undefined || orderKeys !== undefined ? title : `${title} · ${current.label}`}
        triggerDisclosure={current === undefined}
        triggerAccessibilityLabel={current === undefined ? title : `${title}: ${current.label}`}
        {...(props.testID === undefined ? {} : { testID: props.testID })}
        items={orders.map((order) => ({ id: order.key, label: order.label, kind: 'radio' as const, radioGroupId: radioGroup }))}
        radioGroups={[{ id: radioGroup, accessibilityLabel: title, selectedId: selected?.key ?? null }]}
        onSelect={(key) => { props.sort.onChange?.(key); }}
      />
      {current === undefined ? null : <CollectionSortArrow sort={props.sort} testID={props.testID} />}
      {props.resizeHandle}
    </View>
  );
}

/**
 * A column title that orders nothing. Beside sortable titles a reader skips it, unless its column can be resized: then
 * the title takes part in the header's traversal, or its edge would be out of the keyboard's reach.
 */
function CollectionPlainHeader(props: Readonly<{
  column: ResolvedColumn<unknown>;
  sortableHeader: boolean;
  /** The order the rows stand in, on its own column, where the table shows it without offering another. */
  shownSort?: CollectionSort;
  resizeHandle: ReactNode;
}>): ReactElement {
  const { column, resizeHandle, shownSort } = props;
  const resizable = resizeHandle != null;
  const cellRef = useTableHeaderStop(false);
  const label = (
    <>
      <View style={sortHeaderStyle}>
        <HappierText variant="meta" tone={column.key === 'title' || shownSort !== undefined ? 'neutral' : 'muted'} numberOfLines={1}>{column.title}</HappierText>
        <ColumnReferenceMark column={column} />
        {shownSort === undefined ? null : <CollectionSortArrow sort={shownSort} />}
      </View>
      <ColumnSubtitle column={column} />
    </>
  );
  return (
    <View ref={cellRef} style={[cellStyle(column), headerCellOverflow(column)]}
      {...(props.sortableHeader && !resizable ? { 'aria-hidden': true, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const } : {})}>
      {resizable && Platform.OS === 'web' ? <View role="group" aria-label={column.title} tabIndex={-1}
        style={[columnHeaderControlStyle, column.align === 'end' ? trailingColumnHeaderStyle : null]}>{label}</View> : label}
      {resizeHandle}
    </View>
  );
}

/** A sortable column title: a button naming the field, its arrow beside the title while it is the active order. */
function CollectionSortHeader(props: Readonly<{
  column: ResolvedColumn<unknown>;
  fieldKey: string;
  sort: CollectionSort;
  onChange: (key: string) => void;
  resizeHandle?: ReactNode;
  testID?: string;
  /** Outside the table's columns (a list's sheet bar) the title keeps its own width. */
  cellStyle?: HappierPortableStyle;
}>): ReactElement {
  const active = props.sort.key === props.fieldKey;
  const cellRef = useTableHeaderStop(active);
  const theme = useHappierUiTheme();
  const onChange = props.onChange;
  const fieldKey = props.fieldKey;
  const help = props.column.sortHelp;
  const renderTooltip = useOptionalPluginUiPresentationHost()?.renderPassiveControlTooltip;
  const id = useId();
  const descriptionId = help && Platform.OS === 'web' ? id : undefined;
  return (
    <View ref={cellRef} collapsable={help ? false : undefined}
      style={[props.cellStyle ?? cellStyle(props.column), visibleOverflowStyle]} aria-sort={active ? props.sort.direction : 'none'}>
      <HappierPressable
        accessibilityRole="button"
        accessibilityLabel={props.column.title}
        accessibilityHint={help}
        describedById={descriptionId}
        overlay={!help || !renderTooltip ? undefined : (state) =>
          state.pressed || (!state.hovered && !state.focused) ? null : renderTooltip({
            anchorRef: cellRef, label: help, activationKey: `${state.hovered}:${state.focused}`,
            hovered: state.hovered, focused: state.focused,
          })}
        onPress={() => { onChange(fieldKey); }}
        {...(props.testID === undefined ? {} : { testID: props.testID })}
        style={({ focused }) => [
          columnHeaderControlStyle,
          props.column.align === 'end' ? trailingColumnHeaderStyle : null,
          happierFocusRingStyle({ visible: focused, color: theme.colors.focus }),
        ]}
      >
        <View style={sortHeaderStyle}>
          <HappierText variant="meta" tone={active ? 'neutral' : 'muted'} numberOfLines={1}>{props.column.title}</HappierText>
          <ColumnReferenceMark column={props.column} />
          {active ? <CollectionSortArrow sort={props.sort} testID={props.testID} /> : null}
        </View>
        <ColumnSubtitle column={props.column} />
      </HappierPressable>
      {descriptionId ? <HappierText nativeID={descriptionId} style={{ display: 'none' }}>{help}</HappierText> : null}
      {props.resizeHandle}
    </View>
  );
}

/**
 * A data grid's sideways scroll (`CollectionAnatomy.columnsOverflow`): the header and rows move together, the
 * footer (the window line, paging, key hints) stays under them. Off, it adds nothing around its rows.
 */
function CollectionGridScroll(props: Readonly<{
  enabled: boolean;
  /** The rows' width; wider than the viewport, they scroll. 0 before the first measurement fills the viewport. */
  width: number;
  onViewportWidth: (width: number) => void;
  footer: ReactNode;
  children: ReactNode;
}>): ReactElement {
  const { onViewportWidth } = props;
  const onLayout = useCallback((event: HappierLayoutChangeEvent) => {
    onViewportWidth(Math.round(event.nativeEvent.layout.width));
  }, [onViewportWidth]);
  if (!props.enabled) return <>{props.children}</>;
  return (
    <>
      <View style={gridScrollStyle}>
        <ScrollView horizontal style={gridScrollStyle} contentContainerStyle={gridScrollContentStyle} onLayout={onLayout}
          showsHorizontalScrollIndicator>
          <View style={props.width > 0 ? [gridRowsStyle, { width: props.width }] : gridRowsFillStyle}>{props.children}</View>
        </ScrollView>
      </View>
      {props.footer}
    </>
  );
}
const gridScrollStyle: HappierPortableStyle = { flex: 1, minHeight: 0 };
const gridScrollContentStyle: HappierPortableStyle = { flexGrow: 1 };
const gridRowsStyle: HappierPortableStyle = { flexDirection: 'column', alignSelf: 'stretch' };
const gridRowsFillStyle: HappierPortableStyle = { flex: 1, alignSelf: 'stretch' };

/** A column's second header line: quiet, in the code face (a type is an identifier), on one line. */
/** The arrow that says a column's values name rows elsewhere; its words are the row detail's ("→ customers"). */
function ColumnReferenceMark(props: Readonly<{ column: ResolvedColumn<unknown> }>): ReactElement | null {
  if (props.column.reference !== true) return null;
  return <HappierText variant="meta" tone="muted" aria-hidden>↗</HappierText>;
}

function ColumnSubtitle(props: Readonly<{ column: ResolvedColumn<unknown> }>): ReactElement | null {
  if (props.column.subtitle === undefined) return null;
  return <HappierText variant="code" tone="muted" numberOfLines={1}>{props.column.subtitle}</HappierText>;
}

function CollectionSortArrow(props: Readonly<{ sort: CollectionSort; testID?: string | undefined }>): ReactElement {
  return (
    <HappierText variant="meta" tone="neutral" aria-hidden {...(props.testID === undefined ? {} : { testID: `${props.testID}:arrow` })}>
      {props.sort.direction === 'descending' ? '↓' : '↑'}
    </HappierText>
  );
}

// Both header lines share a keyboard focus target. The adjacent resize handle keeps its own target.
const columnHeaderControlStyle: HappierPortableStyle = { alignSelf: 'stretch', borderRadius: HAPPIER_RADIUS_V1.sm };
const trailingColumnHeaderStyle: HappierPortableStyle = { alignItems: 'flex-end' };
const sortHeaderStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 3, minWidth: 0 };
/** A page section heading's rhythm: one section gap above, the header gap down to its sheet. */
const pageSectionHeadingRhythm = {
  justifyContent: 'flex-end' as const,
  paddingTop: HAPPIER_PAGE_METRICS.sectionGapPx,
  paddingBottom: HAPPIER_PAGE_METRICS.sectionHeaderGapPx,
};
/** A lone group's title above its table's sheet: a page section heading on the page text edge. */
const loneGroupHeadingStyle: HappierPortableStyle = {
  ...pageSectionHeadingRhythm, paddingHorizontal: HAPPIER_PAGE_METRICS.headingOpticalInsetPx,
};
const pageSheetHeaderStyle: HappierPortableStyle = {
  flexDirection: 'row', alignItems: 'center', gap: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
  height: TABLE.headerHeight, paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx, borderBottomWidth: 1,
};
const flexTextStyle: HappierPortableStyle = { flex: 1, minWidth: 0 };
/** The bar over a list's columns keeps the rows' gaps: mark, title, then each column (`pageRowContentStyle`). */
const listColumnsHeaderStyle: HappierPortableStyle = {
  gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx, paddingLeft: 0, marginHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
};

/** A list row's `listColumn` cell and its bar title: one fixed width, so the column lines up down every sheet. */
function listColumnCellStyle<Item>(field: CollectionField<Item>, textScale: number): HappierPortableStyle {
  return { width: field.minWidth * textScale, flexShrink: 0, alignSelf: 'center', alignItems: field.align === 'end' ? 'flex-end' : 'flex-start' };
}
const sheetSortCellStyle: HappierPortableStyle = { flexShrink: 0, alignItems: 'flex-end' };
/** A flat section's table rule: from the rows' glyph edge to their figures' end, the section's text edges. */
const flatSectionTableRuleStyle: HappierPortableStyle = { marginLeft: TABLE.insetStart, marginRight: TABLE.insetEnd };

/**
 * The totals after the last group: in the table, the title under the title column and each cell under its
 * field column (the same widths); in the list, the title left and the highest-priority value right. Plain rows,
 * never focused, selected or opened, a quiet hairline between them.
 */
function CollectionSummaryRows(props: Readonly<{
  rows: readonly CollectionSummaryRow[];
  geometry: 'table' | 'list';
  columns: readonly ResolvedColumn<unknown>[];
  leadingWidth: number;
  paddingEnd: number;
  height: number;
  /** Which field's value the list keeps: the highest priority. */
  fields: readonly Readonly<{ key: string; priority: number }>[];
  /** A page list's row inset: the title then stands where the rows' titles do, after their leading column. */
  pageRowInsetPx: number | null;
  /** A page list's row control slot: its totals' figures end where its rows' figures do, before that slot. */
  pageRowSlotPx: number;
  /** The totals close a sheet, whose edge their rules run to; on the page they end where its rows' rules do. */
  framed: boolean;
  /** A table without a card: the rules run where its header's rule does, between the text edges, not across the rows' bleed. */
  onSectionTextEdges?: boolean;
}>): ReactElement {
  const theme = useHappierUiTheme();
  const palette = useOptionalHappierUiPalette() ?? resolveHappierUiPalette(theme);
  const lead = props.fields.reduce<Readonly<{ key: string; priority: number }> | null>(
    (best, field) => (best === null || field.priority > best.priority ? field : best), null);
  const pageRule = props.pageRowInsetPx === null ? null : happierPageRowDividerInset({ rowInsetPx: props.pageRowInsetPx,
    leadingPx: HAPPIER_PAGE_METRICS.rowLeadingColumnPx + HAPPIER_PAGE_METRICS.rowLeadingGapPx, framed: props.framed });
  return (
    <View>
      {props.rows.map((row) => (
        <View
          key={row.key}
          {...(row.testID === undefined ? {} : { testID: row.testID })}
          // A total that says more than one line keeps its rows' own air above and below.
          style={[tableRowContentStyle, { minHeight: props.height - 2,
            paddingVertical: props.geometry === 'table' ? TABLE_ROW_AIR / 2 : HAPPIER_PAGE_METRICS.browseRowPaddingVerticalPx,
            borderTopWidth: 1, borderTopColor: palette.rowDivider },
            // No press edge here: the full inset puts its title under its rows' titles, as the header's does.
            props.geometry === 'table' ? { paddingLeft: TABLE.insetStart, paddingRight: props.paddingEnd }
              : { paddingRight: TABLE.insetTrailing },
            props.geometry === 'table' && props.onSectionTextEdges === true
              ? [flatSectionTableRuleStyle, { paddingLeft: 0, paddingRight: props.paddingEnd - TABLE.insetEnd }] : null,
            // A page list's totals run their hairline where its rows' hairlines run, from the title edge after the
            // leading column, and end their figures where its rows' figures end.
            props.geometry === 'list' && props.pageRowInsetPx !== null && pageRule !== null
              ? { marginLeft: pageRule.marginStart, marginRight: pageRule.marginEnd, paddingLeft: 0,
                paddingRight: rowValueEndPx(props.pageRowInsetPx, props.pageRowSlotPx) - pageRule.marginEnd } : null]}
        >
          {props.geometry === 'table' ? (
            <>
              {props.leadingWidth === 0 ? null : <View style={{ width: props.leadingWidth }} />}
              <View style={glyphStyle} />
              {props.columns.map((column) => (
                <View
                  key={column.key}
                  style={cellStyle(column)}
                  {...(row.testID === undefined || column.fieldKey === null ? {} : { testID: `${row.testID}:${column.fieldKey}` })}
                >
                  {column.render === null ? <SummaryTitle title={row.title} />
                    : column.fieldKey === null ? null : <SlotContent value={row.cells?.[column.fieldKey]} tabular />}
                </View>
              ))}
            </>
          ) : (
            <>
              <View style={flexCellStyle}><SummaryTitle title={row.title} /></View>
              {lead === null ? null : (
                <View {...(row.testID === undefined ? {} : { testID: `${row.testID}:${lead.key}` })}>
                  <SlotContent value={row.cells?.[lead.key]} tabular />
                </View>
              )}
            </>
          )}
        </View>
      ))}
    </View>
  );
}

function SummaryTitle(props: Readonly<{ title: ReactNode }>): ReactElement | null {
  return typeof props.title === 'string' || typeof props.title === 'number'
    ? <HappierText variant="meta" tone="secondary" numberOfLines={1} style={cellTextStyle}>{String(props.title)}</HappierText>
    : <>{props.title}</>;
}

const NO_FIELDS: readonly never[] = Object.freeze([]);

const rootStyle: HappierPortableStyle = { flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' };
// A page collection stands among the page's other blocks, so its height starts from its rows. `flex: 1` starts from
// zero: Yoga measured it 0 px high in a content-sized Stack (DBW Structure's Columns), and on web two of them in one
// column each got half of their joint height, which cut the longer one's rows off. In a bounded parent it still fills.
const nativePageContentStyle: HappierPortableStyle = { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 0, minHeight: 0 };
const pageRootStyle: HappierPortableStyle = { ...nativePageContentStyle, overflow: 'hidden' };
/**
 * The search in a header row (lab `.cmd`): one readable measure at normal text size that scales with the reader's
 * text, narrowing with a tight row and never wider than it, so the page's trailing controls keep their place.
 */
const HEADER_SEARCH_WIDTH = 380;
const headerSearchStyle: HappierPortableStyle = { maxWidth: '100%', minWidth: 0, flexShrink: 1 };
const fillSearchStyle: HappierPortableStyle = { width: '100%' };
/** Inside the page's scroller the stage sizes to its rows instead of filling a fixed height. */
const pageStageStyle: HappierPortableStyle = { minWidth: 0 };
/** A Board's columns go down to the end of a page that is taller than its cards. */
const pageBoardGrowStyle: HappierPortableStyle = { flexGrow: 1 };
// No `overflow` here: an inline `hidden` would override the scroller's own overflow and stop it scrolling on the web.
/**
 * Mounted only while a `whenVisible` continuation's control is in the viewport: reads the next
 * window on arrival, and again only when rows were appended while it stays visible. A failed or
 * empty read appends nothing, so it is never retried from here.
 */
function CollectionContinuationReach(props: Readonly<{ load: () => void; busy: boolean; rows: number }>): null {
  const asked = useRef<number | null>(null);
  const { load, busy, rows } = props;
  useEffect(() => {
    if (busy || asked.current === rows) return;
    asked.current = rows;
    load();
  }, [busy, load, rows]);
  return null;
}

const pageScrollerStyle: HappierPortableStyle = { flex: 1, minWidth: 0, minHeight: 0 };
const containedPageScrollRequest = { offset: 0 };
const containedPageStyle: HappierPortableStyle = { flex: 1, minHeight: 0 };
const pageStageRowStyle: HappierPortableStyle = { flexDirection: 'row', minWidth: 0 };

/**
 * The page's one scroller for a page-sized collection. The element is the same in both modes' positions it can
 * take, so switching a Collection's `scroll` is a deliberate remount, never an accidental one.
 */
/** The page's content column (`HappierPageChrome.columnMaxWidthPx`), centred like a List page section; absent, nothing wraps. */
function PageColumn(props: Readonly<{ maxWidthPx: number | undefined; fill?: boolean; children?: ReactNode }>): ReactElement {
  if (props.maxWidthPx === undefined) return <>{props.children}</>;
  return (
    <View
      style={props.fill
        ? { flex: 1, minHeight: 0, alignSelf: 'center', width: '100%', maxWidth: props.maxWidthPx }
        : { alignSelf: 'center', width: '100%', maxWidth: props.maxWidthPx }}
    >
      {props.children}
    </View>
  );
}

function PageScroller(props: Readonly<{ enabled: boolean; contained: boolean; windowed: boolean; viewport: HappierCollectionViewport; request: Readonly<{ offset: number }>; children?: ReactNode }>): ReactElement {
  const renderPageScroller = useOptionalPluginUiPresentationHost()?.renderPageScroller;
  const ownsScroll = props.enabled && renderPageScroller === undefined;
  const trackWindow = ownsScroll && (props.windowed || Platform.OS !== 'web');
  const { scroll, tracker, onScroll } = useCollectionScrollView(ownsScroll, trackWindow, props.viewport,
    props.contained ? containedPageScrollRequest : props.request);
  if (!props.enabled) return <>{props.children}</>;
  if (renderPageScroller !== undefined) return <>{renderPageScroller(props.children)}</>;
  return (
    <ScrollView ref={scroll} style={props.contained || Platform.OS === 'web' ? pageScrollerStyle : nativePageContentStyle}
      contentContainerStyle={props.contained ? containedPageStyle : undefined}
      scrollEnabled={!props.contained} keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
      onLayout={tracker?.onLayout} onContentSizeChange={tracker?.onContentSizeChange}
      onScroll={onScroll}>
      {tracker === null ? props.children : <PluginUiScrollActivityProvider tracker={tracker}>{props.children}</PluginUiScrollActivityProvider>}
    </ScrollView>
  );
}

const stageStyle: HappierPortableStyle = { flex: 1, flexDirection: 'row', minWidth: 0, minHeight: 0 };
// A pane never scrolls itself: on web it clips, so content reaching across the page gutter can't slide it sideways.
const paneStyle: HappierPortableStyle = { minWidth: 0, minHeight: 0, overflow: Platform.OS === 'web' ? 'clip' as 'hidden' : 'hidden' };
const hiddenStyle: HappierPortableStyle = { display: 'none' };
const gaplessStyle: HappierPortableStyle = { gap: 0 };
const headerStackStyle: HappierPortableStyle = { gap: HAPPIER_PAGE_METRICS.collectionHeaderGapPx };
const pageHeaderStackStyle: HappierPortableStyle = {
  ...headerStackStyle,
  paddingTop: HAPPIER_PAGE_METRICS.pageHeaderUnderChromePaddingTopPx,
};
const fixedFooterSeatStyle: HappierPortableStyle = { paddingTop: HAPPIER_SPACE_STEPS.s8 + 1, paddingBottom: HAPPIER_SPACE_STEPS.s8 };
const fixedFooterRuleStyle: HappierPortableStyle = { position: 'absolute', top: 0, left: 0, right: 0, height: 1 };
const seatedFooterLineStyle: HappierPortableStyle = { borderTopWidth: 0 };
const footerStyle: HappierPortableStyle = {
  minHeight: TABLE.footerHeight,
  flexDirection: 'row',
  alignItems: 'center',
  // One line, like the table it closes: the keys keep their width and the window statement truncates.
  flexWrap: 'nowrap',
  gap: 14,
  paddingLeft: TABLE.insetStart,
  paddingRight: TABLE.insetTrailing,
  borderTopWidth: 1,
};
/** The line's content where it stood; only its rule draws in to the text edges. */
const footerLineOnTextEdgesStyle: HappierPortableStyle = { ...flatSectionTableRuleStyle, paddingLeft: 0, paddingRight: TABLE.insetTrailing - TABLE.insetEnd };
// One visible line: each hint stands a line tall, so one that does not fit wraps out of sight whole. A narrow window
// gives hints away from the end, never cuts one at its edge, and the window statement beside them keeps its words.
const FOOTER_LINE_HEIGHT = TABLE.footerHeight - 1;
const hintsLineStyle: HappierPortableStyle = { flexShrink: FOOTER_GIVES_WAY_FIRST, flexWrap: 'wrap', rowGap: 0, maxHeight: FOOTER_LINE_HEIGHT, overflow: 'hidden' };
/** Holds the visible line before the first hint, without width: that one too wraps out of sight whole where it doesn't fit. */
const hintsWrapStartStyle: HappierPortableStyle = { width: 0, height: FOOTER_LINE_HEIGHT, marginRight: -ROW_ACCESSORY_GAP };
const hintStyle: HappierPortableStyle = { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0, minHeight: FOOTER_LINE_HEIGHT };
