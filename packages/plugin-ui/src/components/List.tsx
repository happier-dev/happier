import {
  Children,
  Fragment,
  PureComponent,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  I18nManager,
  Platform,
  View,
  type SectionListData as ReactNativeSectionListData,
} from 'react-native';

import {
  useOptionalHappierUiLocalization,
  useOptionalHappierUiPalette,
  resolveHappierUiPalette,
} from '../environment/context.js';
import { useHappierCollectionRowFocus as useRowFocusRequest } from '../presentation/collection/rowFocus.js';
export { useHappierCollectionRowFocus as useRowFocusRequest } from '../presentation/collection/rowFocus.js';
import { HAPPIER_PAGE_METRICS } from '../presentation/layout/pageMetrics.js';
import { HappierPageBarFrameProvider } from '../presentation/layout/pageBarFrame.js';
import { HappierBodyEdgeContext, useHappierColumnEdgeRemainder } from '../presentation/layout/columnEdge.js';
import {
  HappierPageSectionContext,
  HappierPageSectionDefaultSurfaceContext,
  HappierPageSectionHeader,
  HappierPageSectionText,
  HappierPageSheet,
  HappierPageSheetGroup,
  HappierPageSheetGroupSeparator,
  useHappierPageSheetFrameStyle,
  useHappierPageSection,
  withHappierPageSectionDividers,
  type HappierPageSection,
} from '../presentation/layout/PageSection.js';
import { useHappierFloatingSurface } from '../presentation/layout/floatingSurface.js';
import { useHappierSectionContent } from '../presentation/layout/sectionContent.js';
import type {
  HappierFocusable,
  HappierGestureResponderEvent,
  HappierLayoutChangeEvent,
  HappierPortableStyle,
  HappierStyleProp,
} from '../presentation/portableTypes.js';
import {
  readHappierPointerModifiers,
  resolveHappierListMultiSelectionKeyboardIntent,
  resolveHappierPointerPlatform,
} from '../presentation/collection/multiSelection.js';
import {
  admitHappierCollectionKeys,
  narrowHappierCollectionGroups,
} from '../presentation/collection/collectionModel.js';
import { rankHappierQueryMatches, type HappierQueryText } from '../presentation/collection/queryRank.js';
import {
  encodeHappierSectionCellKey,
  encodeHappierSectionRowCellKey,
  resolveHappierItemBehavior,
  resolveHappierItemGroupConstraints,
  resolveHappierRovingSelection,
  resolveHappierRovingTabStop,
  type HappierRovingCollectionItem,
  type HappierRovingEntry,
} from '../presentation/collection/semantics.js';
import {
  HappierList,
  HappierListItem,
  HappierListItemMembershipContext,
  HappierListSection,
  HappierRowActionsReveal,
  resolveHappierPlainListTextInset,
  type HappierListSectionProps,
} from '../presentation/collection/List.js';
import {
  HappierItemGroup,
  HappierItemGroupBehavior,
} from '../presentation/collection/ItemGroup.js';
import { HappierItemOverflow, type HappierItemOverflowAction } from '../presentation/collection/ItemOverflow.js';
import { HappierChevron } from '../presentation/collection/DisclosureChevron.js';
import { resolveHappierIconSize } from '../presentation/content/Icon.js';
import type { HappierTone } from '../presentation/semantics.js';
import {
  ListDefaultSelectionBar,
  ListMultiSelectionProvider,
  activateListItem,
  ListSelectionActionBar,
  useOptionalListMultiSelectionStore,
  useListMultiSelectionRow,
  useListMultiSelectionStoreSnapshot,
  type ListMultiSelectionKey,
  type ListMultiSelectionStore,
} from './ListMultiSelection.js';
import { ContextMenu } from './Overlay.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { resolveAuthorText } from './resolveAuthorText.js';
import { HappierText } from '../presentation/text/Text.js';
import { ListCollectionControlContext, ListItemDisclosedBodyContext } from './listCollectionControl.js';
import { HappierRowOperationContext } from '../presentation/collection/rowOperation.js';
import {
  ListCollectionHeader,
  useListCollectionSearch,
  useListSelectionModeControl,
} from './listCollectionHeader.js';
import {
  HappierDisclosure,
  resolveHappierDisclosureFrameStyle,
} from '../presentation/collection/Disclosure.js';
import { HAPPIER_INSTANT_DISCLOSURE_MOTION } from '../presentation/collection/collectionMotion.js';
import { useOptionalPluginUiPresentationHost, type PluginUiMenuSelection } from '../presentationHost/context.js';
import { PlainListEdgeDrawn, usePlainListEdgeRemainderPx } from '../presentationHost/plainListEdge.js';
import { useHappierUiAccessibility } from '../environment/context.js';
import {
  CollectionVirtualizerContext,
  type CollectionVirtualizer,
  type CollectionVirtualizerHandle,
  type CollectionVirtualizerRequest,
} from '../presentation/collection/collectionVirtualizer.js';
import { NATIVE_COLLECTION_VIRTUALIZER } from '../presentation/collection/nativeCollectionVirtualizer.js';
import { PageCollectionVirtualizer } from '../presentation/collection/pageCollectionVirtualizer.js';
import { useOptionalPluginUiScrollActivityTracker } from '../presentationHost/scrollActivity.js';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierListRowFollowedContext, HappierListRowOpenContext, HappierListRowPrecedesSelectedContext, type HappierCollectionRowRole } from '../presentation/collection/CollectionList.js';
import { CatalogDirectory } from '../presentation/collection/CatalogDirectory.js';
import { resolveHappierColumnCountForWidth } from '../presentation/layout/columnLayout.js';
import { resolveHappierLayoutGap, type HappierLayoutGap } from '../presentation/layout/Layout.js';

const LIST_MORE_ACTIONS_TRANSLATION_KEY = 'happier.plugin-ui.list.moreActions';

type ListBaseProps = Readonly<{
  /** Names the collection for assistive technology. */
  accessibilityLabel?: string;
  accessibilityLabelKey?: string;
  testID?: string;
  style?: HappierStyleProp;
  /** Space between rows: `flush` for rows that read as one continuous text (a terminal log), whose lines touch. */
  density?: 'flush' | 'compact' | 'regular';
}>;

/** A selectable virtualized List becomes an RNW listbox and must be named. */
type ListAccessibleNameProps =
  | Readonly<{
      accessibilityLabel: string;
      accessibilityLabelKey?: string;
    }>
  | Readonly<{
      accessibilityLabel?: string;
      accessibilityLabelKey: string;
    }>;

type ListSearchBaseProps<Item> = Readonly<{
  /** Visible and assistive-technology name for List's owned search input. */
  label: string;
  placeholder?: string;
  testID?: string;
  /** IME draft text, or `null` once that draft has settled. */
  onComposingValueChange?: (value: string | null) => void;
}> &
  (
    | Readonly<{
        /**
         * The row's searchable text. List keeps the matches ranked the way Happier's pickers rank them:
         * label prefix (or an exact identity), then label, then subtitle, then hidden search text.
         */
        text: (item: Item) => HappierQueryText;
        /** `false` leaves the subtitle out of matching (it repeats the query's context on every row). */
        matchSubtitle?: boolean;
        filter?: never;
      }>
    | Readonly<{
        /** Decides whether one author item stays in the virtualized data window, in the author's order. */
        filter: (item: Item, query: string) => boolean;
        text?: never;
        matchSubtitle?: never;
      }>
  );

/**
 * A bounded search state for a virtualized List. An empty query retains the
 * original item array, so selection updates do not rebuild the data window.
 */
export type ListSearchProps<Item> = ListSearchBaseProps<Item> &
  (
    | Readonly<{
        value: string;
        defaultValue?: never;
        onValueChange: (value: string) => void;
      }>
    | Readonly<{
        value?: never;
        defaultValue?: string;
        onValueChange?: (value: string) => void;
      }>
  );

type ListSelectionBaseProps<Item> = Readonly<{
  /**
   * Whether a row has the collection's primary open/select action.
   *
   * This is distinct from multi-selection eligibility: a grid may contain a
   * stated continuation or placeholder row whose own sibling button remains
   * actionable while the row itself must not become a dead primary button.
   * Such rows are skipped by the collection's roving primary-action cursor.
   * In a listbox, where sibling actions are not permitted, a non-activatable
   * row is exposed as a disabled option.
   */
  isItemActivatable?: (item: Item, index: number) => boolean;
  /**
   * Marks a row the author renders disabled, so keyboard navigation steps over
   * it. Only this List sees the rows its virtualizer has not mounted, so the
   * predicate — not each rendered row — is what makes arrow keys agree with
   * what a reader can actually choose.
   */
  isItemDisabled?: (item: Item, index: number) => boolean;
  /**
   * Observes the logical focus cursor, which is not the selection: navigation
   * traversal moves focus alone, explicit single-choice traversal chooses too, and a
   * background refresh moves neither. This List owns the movement — only it can
   * see the rows its virtualizer has not mounted — so an author who needs to
   * know where the reader is reads it here rather than keeping a second cursor.
   */
  onFocusedKeyChange?: (key: string) => void;
  /**
   * Requests that this List reveal a row, make it the roving tab stop, and move
   * physical focus to its mounted target. A new request object represents a new
   * request even when the key is unchanged, such as repeatedly dismissing the
   * same row's detail surface.
   *
   * The author chooses only the key. Reveal, virtualizer positioning and the
   * eventual physical focus remain owned by List.
   */
  focusRequest?: Readonly<{ key: string }>;
}>;

/** A controlled choice, independent of row opening and the logical focus cursor. */
export type ListSingleChoiceCapabilityProps<Item = unknown> = Readonly<{
  value: string | null;
  onValueChange: (key: string) => void;
  isItemSelectable?: (item: Item, index: number) => boolean;
  unavailableReason?: (item: Item, index: number) => string | null;
}>;

export type ListMultiSelectionCapabilityProps<Item = unknown> = Readonly<{
  /** Created with `useListMultiSelectionController({ rows: 'collection' })`. */
  store: ListMultiSelectionStore;
  /**
   * Which rows a bulk action may act on. A row excluded here can still be read
   * and opened; it simply never joins a selection, which is what a section's
   * continuation or placeholder row needs. Defaults to every row.
   */
  isItemSelectable?: (item: Item, index: number) => boolean;
  /**
   * Keys that stay eligible while the author's own rows do not contain them.
   *
   * The List already keeps a selection through ITS OWN search, because it can
   * see the unfiltered dataset the author handed it. A list whose rows are
   * narrowed by an owner OUTSIDE it — Triage's corpus walk matches the query
   * before a row is ever published — hands over an already-narrowed dataset, so
   * that same retention is invisible here and typing silently drops rows the
   * reader chose. Naming those keys is how such an author says "hidden, not
   * gone".
   *
   * It answers HIDDEN, never SELECTABLE: a key the author's own
   * `isItemSelectable` excludes while its row IS present stays excluded, so a
   * continuation or placeholder row cannot be admitted into a bulk action by
   * being named here.
   */
  retainedSelectionKeys?: readonly ListMultiSelectionKey[];
  /** The page's own line enters the selection (`store.enter()`) and its bar leaves it, so the list draws no Select. */
  modeControl?: 'page';
}>;

/** Navigation selection or an explicit controlled single-choice capability. */
export type ListSelectionProps<Item = unknown> = ListSelectionBaseProps<Item> &
  (
    | Readonly<{
        single: ListSingleChoiceCapabilityProps<Item>;
        multiple?: never;
        selectedKey?: never;
        defaultSelectedKey?: never;
        onSelectedKeyChange?: never;
      }>
    | (Readonly<{
        single?: never;
        /** Bulk choice stays independent of the row whose detail is open. */
        multiple?: ListMultiSelectionCapabilityProps<Item>;
      }> &
        (
          | Readonly<{
              selectedKey: string | null;
              defaultSelectedKey?: never;
              onSelectedKeyChange: (key: string) => void;
            }>
          | Readonly<{
              selectedKey?: never;
              defaultSelectedKey?: string | null;
              onSelectedKeyChange?: (key: string) => void;
            }>
        ))
  );

/** The current selected row exposed to an optional virtualized List header. */
export type ListHeaderContext<Item> = Readonly<{
  selectedItem: Item | null;
}>;

/**
 * One labelled group of rows inside a virtualized List.
 *
 * `key` is the group's stable identity; the platform section virtualizer
 * namespaces its cell keys with it, so two sections may contain rows whose
 * author keys collide without the virtualizer confusing their cells. The
 * public `selectedKey` still addresses one row across the whole list, so
 * `keyForItem` must stay unique within a List.
 */
export type ListSectionData<Item> = Readonly<{
  key: string;
  /** Visible and semantic group name. */
  title: string;
  /** A quiet, tabular count beside the title. */
  count?: number;
  /** What the group's rows share ("You act next"), quiet at the header's end. */
  description?: string;
  /** The description reports a failure ("2 didn't pass"): it takes the danger ink. */
  descriptionTone?: 'danger';
  /** `section`: a section heading, its description on its own line beneath (`HappierCollectionGroup.heading`). */
  heading?: 'section';
  /** Content at the far end of the band when the collection has no group action there. */
  trailing?: ReactNode;
  /** Names the rows' end column at the end of the band's name line, over that column (`HappierListSection.columnCaption`). */
  columnCaption?: ReactNode;
  /**
   * The group is put away by its owner: its band stays, with `count` and its header action (the way to open it),
   * while `data` is empty. Only a collapsed section survives having no rows.
   */
  collapsed?: boolean;
  /**
   * The page section this group is one part of: on a page sheet, consecutive groups naming one section share its
   * heading and one sheet, each under its own sub-heading (`HappierPageSheetGroup`).
   */
  section?: Readonly<{ key: string; title: string; detail?: string }>;
  data: readonly Item[];
}>;

type VirtualizedListSectionMetadata = Readonly<{
  key: string;
  title: string;
  /** A count, or a shared section's quiet fact ("3 environments"). */
  count?: number | string;
  description?: string;
  descriptionTone?: 'danger';
  heading?: 'section';
  trailing?: ReactNode;
  columnCaption?: ReactNode;
  section?: ListSectionData<unknown>['section'];
  authorKey: string;
}>;

type VirtualizedListSectionData<Item> = ReactNativeSectionListData<
  Item,
  VirtualizedListSectionMetadata
>;

type VirtualizedListSharedProps<Item> = Readonly<{
  /** Window custom rows in the containing physical page, retaining its scroller. Heights are measured from
   * rendered rows; the estimate comes from the caller's existing row geometry. Columns use the shared width rule. */
  pageLayout?: Readonly<{
    /** The containing page's known content width, used until this List receives its own layout measurement. */
    initialWidthPx?: number;
    columns?: number;
    columnGapPx?: number;
    rowGapPx?: number;
  }> & (
    | Readonly<{ estimatedRowHeight: number; sectionSheets?: never }>
    | Readonly<{
        /** Draw each titled section as an ItemGroup sheet in the same viewport window. */
        sectionSheets: Readonly<{ gap: HappierLayoutGap }>;
        estimatedRowHeight?: number;
      }>
  );
  /** Replace platform rendering only; List keeps selection, focus and viewport custody. */
  virtualizer?: CollectionVirtualizer;
  /** Stable identity is mandatory for inserts/reorders and virtualized state retention. */
  keyForItem: (item: Item, index: number) => string;
  /**
   * One signature across both virtualized arms, so a row component never
   * branches on which arm mounted it. `index` and `sectionKey` describe the
   * row's own collection unit: the whole list in the flat arm, where
   * `sectionKey` is `null`, or its section in the sectioned arm.
   */
  renderItem: (
    item: Item,
    index: number,
    sectionKey: string | null,
  ) => ReactNode;
  /** Content, or content derived from List's filtered selected row, above the collection. */
  header?: ReactNode | ((context: ListHeaderContext<Item>) => ReactNode);
  /** Search/filter state owned by this List before the native virtualizer receives rows. */
  search?: ListSearchProps<Item>;
  /** Content shown beside the collection when it has no rows. */
  empty?: ReactNode;
  /** Fixed content below the collection; it does not scroll with the rows. */
  footer?: ReactNode;
  /** Additive container layout for a virtualized collection. */
  contentContainerStyle?: HappierStyleProp;
  /**
   * Keep the first previously visible keyed row at the same viewport offset
   * when this collection receives a pure prepend. Native delegates to the
   * platform virtualizer; RNW uses the real scroll/content metrics from this
   * same List owner.
   */
  preserveVisibleContentPositionOnPrepend?: boolean;
  /**
   * Keep retained content inside one stable keyed row at the same viewport
   * offset when an author inserts content before it inside that row.
   *
   * Change `revision` only for the insertion that names `anchorKey`. List then
   * owns the platform scroll correction from its real content metrics. This is
   * deliberately distinct from a top-level prepend: the virtualizer cannot see
   * an insertion inside an otherwise unchanged row key.
   */
  preserveVisibleContentPositionOnInsert?: Readonly<{
    anchorKey: string;
    revision: string | number;
  }>;
  /**
   * Scrolls one keyed row into view without moving focus or selection: Find stepping to a match in a long
   * log keeps the reader's caret in the Find field while the row comes to them. A new request object is a
   * new request even for the same key. Focus-taking reveals stay with `selection.focusRequest`.
   */
  revealRequest?: Readonly<{
    key: string;
    /** Preserve a containing page that has already scrolled. */
    onlyAtStart?: boolean;
    /** Also called when the request yields to prior scrolling. */
    onHandled?: () => void;
  }>;
  children?: never;
}>;

type NonSelectableVirtualizedListProps<Item> =
  VirtualizedListSharedProps<Item> &
    Readonly<{
      selection?: undefined;
      /**
       * Content at the end of the collection that scrolls WITH the rows, unlike
       * `footer`. It reaches the platform's own end slot, so a long trailing
       * region — a second settings section under a list, for example — is
       * reachable without nesting a second scroller inside this one.
       *
       * It is deliberately absent from the selectable arms: a `listbox` or `grid`
       * owns options and rows, and has no honest cell for author content, while a
       * `list` admits it through the `listitem` its role permits. When the
       * collection is empty the `empty` slot travels into the same region, so a
       * reader still meets "no rows" before whatever follows them.
       */
      endContent?: ReactNode;
      /**
       * Rows that are navigation buttons rather than options (a column's
       * conversations): one web Tab stop, and arrow, J/K, Home/End and Page keys
       * move focus through every row, mounted or not, with the same reveal a
       * selectable List uses. Nothing is selected and the `list` role stays. A
       * `List.Item` takes part by itself: with an `onPress` its press target is the
       * stop, and with none (a row that holds its own buttons, so Enter commits
       * nothing) the named row is the stop, reached by the same keys from the row
       * or from a control inside it, while Tab still enters its controls.
       * `isItemFocusable` skips entries that are not rows, such as group labels
       * mixed into `items`.
       */
      rovingFocus?: Readonly<{
        isItemFocusable?: (item: Item, index: number) => boolean;
        /** Reveal and focus a row through the same owner as keyboard traversal. */
        focusRequest?: ListSelectionBaseProps<Item>['focusRequest'];
      }>;
    }>;

type SelectableVirtualizedListProps<Item> = VirtualizedListSharedProps<Item> &
  ListAccessibleNameProps &
  Readonly<{
    endContent?: never;
    rovingFocus?: never;
    /** Makes one semantic List.Item per row an accessible selected collection row. */
    selection: ListSelectionProps<Item>;
    /**
     * Use `grid` when rows contain sibling actionable controls such as
     * secondary-action overflow buttons. A listbox may own only options/groups;
     * the grid pattern keeps List's roving focus and selection owner while
     * exposing row actions as real accessible buttons.
     */
    accessibilityPattern?: ListAccessibilityPattern;
  }>;

type FlatVirtualizedListProps<Item> = (
  | NonSelectableVirtualizedListProps<Item>
  | SelectableVirtualizedListProps<Item>
) &
  Readonly<{
    items: readonly Item[];
    sections?: never;
  }>;

type SectionedVirtualizedListProps<Item> = (
  | NonSelectableVirtualizedListProps<Item>
  | SelectableVirtualizedListProps<Item>
) &
  Readonly<{
    items?: never;
    /** Labelled groups virtualized together; sections and rows share one scroller. */
    sections: readonly ListSectionData<Item>[];
  }>;

type VirtualizedListProps<Item> =
  | FlatVirtualizedListProps<Item>
  | SectionedVirtualizedListProps<Item>;

type StaticListProps = Readonly<{
  items?: never;
  sections?: never;
  keyForItem?: never;
  renderItem?: never;
  header?: never;
  search?: never;
  selection?: never;
  empty?: never;
  footer?: never;
  endContent?: never;
  contentContainerStyle?: never;
  children?: ReactNode;
}>;

/**
 * One row in the flattened traversal order shared by both virtualized arms.
 *
 * `index` and `setSize` are the row's own collection unit — the list, or its
 * section — which is what a screen reader announces and what an author's
 * `keyForItem`/`renderItem`/`isItemDisabled` callbacks receive. The row's
 * position in this array is the collection-wide navigation position, so a
 * section boundary never becomes a second navigation owner.
 */
type ListRow<Item> = Readonly<{
  item: Item;
  key: string;
  index: number;
  setSize: number;
  sectionKey: string | null;
  sectionIndex: number;
}>;

export type ListProps<Item> = ListBaseProps &
  (VirtualizedListProps<Item> | StaticListProps);

export type ListSectionProps = Readonly<{
  children?: ReactNode;
  /** Visible and semantic group name. */
  title: string;
  testID?: string;
  style?: HappierStyleProp;
}> & Pick<HappierListSectionProps, 'count' | 'titleRole'>;

type ItemSecondaryAction = HappierItemOverflowAction;

type ItemSecondaryActionsProps =
  | Readonly<{
      secondaryActions: readonly ItemSecondaryAction[];
      secondaryActionAccessibilityLabel?: string;
      /** On a phone the row's menu comes up as the host's bottom sheet under this title; without it, it stays at the row. */
      secondaryActionsSheet?: Readonly<{ title: string }>;
      onSecondaryAction: (id: string, selection?: PluginUiMenuSelection) => void;
    }>
  | Readonly<{
      secondaryActions?: undefined;
      secondaryActionsSheet?: never;
      secondaryActionAccessibilityLabel?: never;
      onSecondaryAction?: undefined;
    }>;

/**
 * Curated author row props. Theme, target size, secondary-action state and
 * ItemGroup indexing remain adapter-owned facts. Authors may place an
 * independently interactive accessory outside the primary row Pressable.
 */
export type ItemProps = Readonly<{
  /** Uses the shared catalog, single-line item, or menu presentation without changing activation semantics. */
  rowRole?: HappierCollectionRowRole;
  /**
   * The row's content. Alone it owns the whole row; beside `title`/`subtitle`
   * it is the row body and renders after them. Either way it is rendered.
   */
  children?: ReactNode;
  title?: string;
  subtitle?: string;
  detail?: string;
  /**
   * `true`: the title and detail name code (a stack frame's function and its `file:line`): set in the mono face at
   * the row's own size and ink. `'subtitle'`: only the subtitle names code (a column's type under its name, "int4 ·
   * primary key"). Labels and descriptions stay in the interface face.
   */
  identifier?: boolean | 'subtitle';
  /**
   * Optional line bounds for the three semantic text slots, off unless asked
   * for.
   *
   * A virtualized List with no fixed row height reveals an unmounted row by the
   * measured average (`onScrollToIndexFailed` below). A title free to grow to
   * any height makes that average describe no row in particular, so the reveal
   * lands short and the reader's scroll estimate drifts the further they page.
   * A collection that knows its rows should stay comparable bounds them here;
   * one that does not leaves them unbounded, exactly as before.
   */
  titleNumberOfLines?: number;
  subtitleNumberOfLines?: number;
  detailNumberOfLines?: number;
  /**
   * `middle` keeps the title on one line and gives up its middle, never its end: a file path keeps its
   * file name, a name keeps its disambiguating suffix. The full title stays the row's accessible name.
   */
  titleEllipsizeMode?: 'middle';
  icon?: ReactNode;
  accessory?: ReactNode;
  /**
   * The row opens another page (a destination, not a preference): it ends with the navigation chevron, in the
   * quiet glyph ink. Ignored when the row has its own `accessory`.
   */
  showChevron?: boolean;
  /**
   * Keep an independently interactive accessory beside, rather than inside,
   * the row's primary Pressable. Use this for buttons, toggles, and compound
   * controls; decorative or passive trailing content stays inside by default.
   * Selectable grids enforce this structure automatically for every accessory
   * so an omitted advisory prop cannot create nested interactive markup.
   */
  accessoryOutsidePressable?: boolean;
  /**
   * The row's content carries its own controls mid-row (a Collection's `titleControls`): the press target fills
   * the row beneath the content instead of wrapping it, so no control nests inside it.
   */
  contentBesidePressable?: boolean;
  /**
   * Let the accessory take its own line rather than starve the row's text.
   *
   * A row whose accessory is a small trailing affordance wants the default: one
   * line, and the text column shrinks. A row whose accessory is a set of real
   * controls wants this: at a narrow width, the reader's largest type size or a
   * long localization, the controls move below the text instead of squeezing it
   * out. Placement mirrors under RTL; render, focus and announcement order never
   * do.
   */
  accessoryWraps?: boolean;
  /** The accessory always takes its own line under the row's content: a card's action beneath its body. */
  accessoryBelow?: boolean;
  /** A page select keeps its content width in a narrow desktop column and stacks beneath its label on phones. */
  fieldAccessory?: boolean;
  /**
   * With `fieldAccessory`: the width of other controls sharing the accessory with the field (a glyph and
   * its gap). The row keeps it out of the field's room, so the name is never squeezed.
   */
  fieldAccessorySiblingPx?: number;
  tone?: HappierTone;
  /**
   * Colour for the trailing `detail` when it is the row's one loud fact — an
   * attention reason or a presence problem. Omitted, the detail stays quiet.
   */
  detailTone?: HappierTone;
  /**
   * The activation event travels with the press. A single-select list ignores
   * it; the multi-selection capability reads its modifier keys to tell an open
   * from a toggle or a range extension.
   */
  onPress?: (event?: HappierGestureResponderEvent) => unknown;
  disabled?: boolean;
  busy?: boolean;
  selected?: boolean;
  accessibilityRole?: 'radio' | 'option' | 'button';
  accessibilityExpanded?: boolean;
  accessibilityPositionInSet?: number;
  accessibilitySetSize?: number;
  density?: 'comfortable' | 'cozy' | 'compact' | 'tight';
  showDivider?: boolean;
  accessibilityLabel?: string;
  accessibilityLabelKey?: string;
  /**
   * Describes the row beside its name — what activating it does, or what makes
   * this row different from its neighbours. The title remains the accessible
   * name, so a reader hears the row's identity first and its description after.
   */
  accessibilityHint?: string;
  accessibilityHintKey?: string;
  testID?: string;
  style?: HappierStyleProp;
  /**
   * Opens the row in place: `expandedContent` shows under the row's text while `expanded` is true, and the
   * row lifts (the one raised object in the list). Use it for what a row is to the reader, a few calm facts
   * and the row's own actions at the bottom, never for a page. The row's press is yours: toggle `expanded`
   * in `onPress`; the row states its expanded state to assistive technology. Motion and reduced motion
   * are the host's (the same disclosure as the Collection peek).
   */
  expanded?: boolean;
  expandedContent?: ReactNode;
}> &
  ItemSecondaryActionsProps;
export type ListItemProps = ItemProps;

type ListItemSelectionDisposition = 'open' | 'handled';

export type ListAccessibilityPattern = 'listbox' | 'grid';
type ListRowAccessibilityPattern = ListAccessibilityPattern | 'radiogroup';

export type ListItemSelectionContextValue = Readonly<{
  itemKey: string;
  multiSelectable: boolean;
  selected: boolean;
  activatable: boolean;
  /** The activation event carries the modifier keys one press means something by. */
  select: (
    event?: HappierGestureResponderEvent,
  ) => ListItemSelectionDisposition;
  positionInSet: number;
  setSize: number;
  roving: HappierRovingCollectionItem;
  accessibilityPattern: ListRowAccessibilityPattern;
  unavailableReason?: string | null;
  /** Grid rows use collection-wide ARIA/native positions; listbox rows use set positions. */
  rowIndex: number;
  rowCount: number;
}>;

export const ListItemSelectionContext =
  createContext<ListItemSelectionContextValue | null>(null);

/** Whether the row's own menu carries Select, which gives it a ⋯ even without actions of its own. */
export const listItemOffersSelect = (
  selection: Pick<ListItemSelectionContextValue, 'activatable' | 'multiSelectable'>,
): boolean => selection.activatable && selection.multiSelectable;

/** A `rovingFocus` List's row traversal, for a navigation row that renders its own pressable. */
const ListRowRovingContext = createContext<HappierRovingCollectionItem | null>(null);

export function useListRowRoving(): HappierRovingCollectionItem | null {
  return useContext(ListRowRovingContext);
}

type VirtualizedListRowProps<Item> = Readonly<{
  item: Item;
  /** Position in the collection-wide traversal order, which keyboard navigation addresses. */
  rowIndex: number;
  /** Grid-only semantic position; keyboard traversal remains data-row based. */
  accessibilityRowIndex: number;
  /** Position within the row's own collection unit, which authors and readers see. */
  index: number;
  itemKey: string;
  sectionKey: string | null;
  setSize: number;
  /** Total grid rows, including section header rows in the sectioned arm. */
  collectionSize: number;
  renderItem: (
    item: Item,
    index: number,
    sectionKey: string | null,
  ) => ReactNode;
  selectionEnabled: boolean;
  /** Rows take the List's roving traversal without a selection (`rovingFocus`). */
  rovingEnabled: boolean;
  multiSelectable: boolean;
  activatable: boolean;
  selected: boolean;
  /** The single selected key's row (the open detail), whatever `selected` means with a bulk set mounted. */
  open: boolean;
  /** The next row in traversal order is selected or open: the hairline between them is not drawn. */
  precedesSelected: boolean;
  /**
   * Resolved per row rather than passed as the collection's tab-stop index, so
   * moving the stop commits only the two rows whose tab order actually changed
   * instead of every mounted row.
   */
  isTabStop: boolean;
  onSelect: (
    key: string,
    event?: HappierGestureResponderEvent,
  ) => ListItemSelectionDisposition;
  onFocus: (key: string) => void;
  onRovingKey: (index: number, key: string, event: unknown) => boolean;
  registerTarget: (key: string, target: HappierFocusable | null) => void;
  accessibilityPattern: ListRowAccessibilityPattern;
  unavailableReason?: string | null;
  /** The list sits in a page section that draws them flush: its rows are the sheet's rows, divided by its hairline. */
  onSheet: boolean;
  /** Another row of this row's section stands below it (in a directory's columns, the next line holds one). */
  followed: boolean;
}>;

/**
 * FlatList may revisit mounted cells when its surrounding chrome changes. Keep
 * the row boundary narrow so the public List's selected key changes only the
 * formerly selected and newly selected semantic rows.
 */
class VirtualizedListRow<Item> extends PureComponent<
  VirtualizedListRowProps<Item>
> {
  private cachedRoving: HappierRovingCollectionItem | null = null;
  private cachedSelection: ListItemSelectionContextValue | null = null;

  private readonly handleFocus = (): void => {
    this.props.onFocus(this.props.itemKey);
  };

  private readonly handleKeyDown = (key: string, event: unknown): boolean =>
    this.props.onRovingKey(this.props.rowIndex, key, event);

  private readonly handleRegister = (target: HappierFocusable | null): void => {
    this.props.registerTarget(this.props.itemKey, target);
  };

  private readonly handleSelect = (
    event?: HappierGestureResponderEvent,
  ): ListItemSelectionDisposition => this.props.onSelect(this.props.itemKey, event);

  private resolveRoving(
    props: VirtualizedListRowProps<Item>,
  ): HappierRovingCollectionItem | null {
    if (!props.selectionEnabled && !props.rovingEnabled) {
      this.cachedRoving = null;
      return null;
    }
    const previous = this.cachedRoving;
    if (previous !== null && previous.isTabStop === props.isTabStop) {
      return previous;
    }
    const next: HappierRovingCollectionItem = {
      isTabStop: props.isTabStop,
      onFocus: this.handleFocus,
      onKeyDown: this.handleKeyDown,
      register: this.handleRegister,
    };
    this.cachedRoving = next;
    return next;
  }

  private resolveSelection(
    props: VirtualizedListRowProps<Item>,
    roving: HappierRovingCollectionItem | null,
  ): ListItemSelectionContextValue | null {
    if (!props.selectionEnabled || roving === null) {
      this.cachedSelection = null;
      return null;
    }
    const positionInSet = props.index + 1;
    const rowCount =
      props.accessibilityPattern === 'grid'
        ? props.collectionSize
        : props.setSize;
    const previous = this.cachedSelection;
    if (
      previous !== null &&
      previous.itemKey === props.itemKey &&
      previous.multiSelectable === props.multiSelectable &&
      previous.selected === props.selected &&
      previous.activatable === props.activatable &&
      previous.positionInSet === positionInSet &&
      previous.setSize === props.setSize &&
      previous.roving === roving &&
      previous.accessibilityPattern === props.accessibilityPattern &&
      previous.unavailableReason === props.unavailableReason &&
      previous.rowIndex === props.accessibilityRowIndex &&
      previous.rowCount === rowCount
    ) {
      return previous;
    }
    const next: ListItemSelectionContextValue = {
      itemKey: props.itemKey,
      multiSelectable: props.multiSelectable,
      selected: props.selected,
      activatable: props.activatable,
      select: this.handleSelect,
      positionInSet,
      setSize: props.setSize,
      roving,
      accessibilityPattern: props.accessibilityPattern,
      unavailableReason: props.unavailableReason,
      rowIndex: props.accessibilityRowIndex,
      rowCount,
    };
    this.cachedSelection = next;
    return next;
  }

  render(): ReactElement {
    const props = this.props;
    const roving = this.resolveRoving(props);
    const selection = this.resolveSelection(props, roving);
    const authoredItem = props.renderItem(
      props.item,
      props.index,
      props.sectionKey,
    );
    // On a sheet a row draws the sheet's hairline below it (never after the last), as an ItemGroup's
    // rows do; a row that states its own divider keeps it.
    const renderedItem = props.onSheet
      && isValidElement<{ showDivider?: boolean }>(authoredItem)
      && authoredItem.props.showDivider === undefined
      ? cloneElement(authoredItem, { showDivider: props.index < props.setSize - 1 })
      : authoredItem;
    // A primitive item has no React Native text host or row semantics. Route it
    // through the selectable List.Item owner when selection is active; authored
    // semantic rows already consume that context and must not be wrapped again.
    const row =
      typeof renderedItem === 'string' || typeof renderedItem === 'number' ? (
        selection === null ? (
          <HappierListItem>{renderedItem}</HappierListItem>
        ) : (
          <ListItem>{renderedItem}</ListItem>
        )
      ) : (
        <>{renderedItem}</>
      );

    const followed = props.followed;
    const listRow = roving === null ? row
      : <ListRowRovingContext.Provider value={roving}>{row}</ListRowRovingContext.Provider>;
    return selection === null ? (
      <HappierListRowFollowedContext.Provider value={followed}>
        {Platform.OS === 'web' ? <View role="listitem" style={{ display: 'contents' }}>
          <HappierListItemMembershipContext.Provider value>{listRow}</HappierListItemMembershipContext.Provider>
        </View> : listRow}
      </HappierListRowFollowedContext.Provider>
    ) : (
      <HappierListRowFollowedContext.Provider value={followed}>
      <HappierListRowOpenContext.Provider value={props.open}>
        <HappierListRowPrecedesSelectedContext.Provider value={props.precedesSelected}>
          <ListItemSelectionContext.Provider value={selection}>
            {row}
          </ListItemSelectionContext.Provider>
        </HappierListRowPrecedesSelectedContext.Provider>
      </HappierListRowOpenContext.Provider>
      </HappierListRowFollowedContext.Provider>
    );
  }
}

function isVirtualizedList<Item>(
  props: ListProps<Item>,
): props is ListBaseProps & VirtualizedListProps<Item> {
  return props.items !== undefined || props.sections !== undefined;
}

/** The RNW fallback draws its scroll view directly inside the List's box. */
function readListWebScroller(root: unknown, role: string | null): HTMLElement | null {
  if (Platform.OS !== 'web' || role === null || typeof HTMLElement === 'undefined' || !(root instanceof HTMLElement)) return null;
  return root.querySelector<HTMLElement>(`:scope > [role="${role}"]`);
}

function isListWebRowVisible(target: HappierFocusable | undefined, root: unknown, role: string | null): boolean {
  const scroller = readListWebScroller(root, role);
  if (scroller === null || !(target instanceof HTMLElement) || !scroller.contains(target)) return false;
  const viewport = scroller.getBoundingClientRect();
  const row = target.getBoundingClientRect();
  return row.bottom > row.top && row.top >= viewport.top && row.bottom <= viewport.bottom;
}

type PrependSnapshot = Readonly<{
  scroller: HTMLElement | null;
  anchor: Readonly<{ element: HTMLElement; top: number }> | null;
  focused: Element | null;
}>;

/** Capture actual row geometry before React changes the window and the fixed chrome above it. */
class PreserveListPrepend extends PureComponent<Readonly<{
  keys: readonly string[] | null;
  root: RefObject<View | null>;
  role: string | null;
  preserveByContentSize: (enabled: boolean) => void;
  onScroll: (offset: number) => void;
  children: ReactNode;
}>> {
  getSnapshotBeforeUpdate(previous: Readonly<{ keys: readonly string[] | null }>): PrependSnapshot | null {
    const { keys, role } = this.props;
    if (keys === null || previous.keys === null || previous.keys.length === 0) return null;
    const added = keys.length - previous.keys.length;
    if (added <= 0 || !previous.keys.every((key, index) => keys[index + added] === key)) return null;

    const scroller = readListWebScroller(this.props.root.current, role);
    if (scroller === null) return { scroller: null, anchor: null, focused: null };

    const { top: viewportTop, bottom: viewportBottom } = scroller.getBoundingClientRect();
    let anchor: PrependSnapshot['anchor'] = null;
    for (const row of scroller.querySelectorAll<HTMLElement>('[role="listitem"], [role="option"], [role="radio"], [role="row"]')) {
      // Ordinary List rows use display: contents; their virtualized cell has the physical box.
      const element = row.getClientRects().length > 0 ? row : row.parentElement;
      if (element === null) continue;
      const { top, bottom } = element.getBoundingClientRect();
      if (bottom > top && bottom > viewportTop && top < viewportBottom) {
        anchor = { element, top };
        break;
      }
    }
    const active = scroller.ownerDocument.activeElement;
    return { scroller, anchor, focused: scroller.parentElement?.contains(active) ? active : null };
  }

  componentDidUpdate(previous: Readonly<{ keys: readonly string[] | null }>, _state: unknown, snapshot: PrependSnapshot | null): void {
    if (snapshot === null) {
      if (previous.keys !== this.props.keys) this.props.preserveByContentSize(false);
      return;
    }
    const { scroller, anchor, focused } = snapshot;
    const hasRetainedAnchor = scroller !== null && anchor !== null && scroller.contains(anchor.element);
    this.props.preserveByContentSize(!hasRetainedAnchor);
    if (hasRetainedAnchor) {
      const displacement = anchor.element.getBoundingClientRect().top - anchor.top;
      if (displacement !== 0) {
        scroller.scrollTop += displacement;
        this.props.onScroll(scroller.scrollTop);
      }
    }
    if (scroller?.isConnected && focused && !focused.isConnected
      && scroller.ownerDocument.activeElement === scroller.ownerDocument.body) {
      scroller.tabIndex = -1;
      scroller.focus({ preventScroll: true });
    }
  }

  render(): ReactNode { return this.props.children; }
}

function resolveVirtualizedHeader<Item>(
  header: VirtualizedListProps<Item>['header'],
  context: ListHeaderContext<Item>,
): ReactNode {
  return typeof header === 'function' ? header(context) : header;
}

/**
 * Gives the native virtualizer a bounded viewport through List's own box.
 * `minHeight: 0` lets this flex child shrink below its content height instead
 * of expanding its ancestors into an unbounded page-sized scroller.
 */
/** A list whose rows scroll with the page sizes to its content instead of filling its container. */
const pageScrollListBoxStyle: HappierPortableStyle = { minWidth: 0 };

/** An empty scroller yields the rows' region to the empty slot, which fills it from the top. */
const emptyScrollerStyle: HappierPortableStyle = { flexGrow: 0 };
const emptyRegionStyle: HappierPortableStyle = {
  flex: 1,
  minHeight: 0,
  overflow: 'hidden',
};

const virtualizedListBoxStyle: HappierPortableStyle = {
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
};


const NO_ELIGIBLE_SELECTION_KEYS: readonly string[] = Object.freeze([]);
const NO_ROW_FLAGS: readonly boolean[] = Object.freeze([]);
const NO_ROVING_ENTRIES: readonly HappierRovingEntry[] = Object.freeze([]);

function VirtualizedList<Item>(
  props: ListBaseProps & VirtualizedListProps<Item>,
): ReactElement {
  const listRootRef = useRef<View | null>(null);
  const collectionControl = useContext(ListCollectionControlContext);
  // Density changes only the spacing between authored rows. It does not select
  // a separate item implementation or carry core row policy into the public
  // component surface.
  // Rows in a page section, on its sheet or laid flat, sit flush and divided, like the sheet's own rows; the density gap
  // separates rows only where nothing else does.
  const pageSection = useHappierPageSection();
  const sectionSheets = props.sections !== undefined ? props.pageLayout?.sectionSheets : undefined;
  const onSheet = listRowsAreSectionRows(pageSection) || sectionSheets !== undefined;
  const densityStyle: HappierPortableStyle = onSheet
    ? { gap: 0 }
    : props.density === 'flush' ? { gap: 0 } : props.density === 'compact' ? { gap: 4 } : { gap: 8 };
  const theme = usePluginTheme();
  // A List no page section or Collection lays out draws its rows' text one plain-row inset in from its edge. What an
  // author puts above and below those rows (a total, notices, a paging control) stands on the same text edge, so
  // the panel reads as one column rather than a header hanging left of its rows.
  // A page-scrolling panel (`Tabs layout="page"`) is still a plain List; only a Collection (`hideChrome`) or a page
  // section lays its rows out on its own edge.
  // A list in a text body (a widget or story body) draws its rows on that body's edge, and so its header too.
  const bodyEdge = useContext(HappierBodyEdgeContext);
  const plainTextInsetPx = pageSection === null && collectionControl?.hideChrome !== true
    ? resolveHappierPlainListTextInset(bodyEdge ? 0 : theme.spacing.medium)
    : null;
  const authorContentInsetStyle = useMemo<HappierPortableStyle | null>(
    () => plainTextInsetPx === null ? null : { paddingHorizontal: plainTextInsetPx },
    [plainTextInsetPx],
  );
  const placeEdgePx = usePlainListEdgeRemainderPx(bodyEdge ? null : plainTextInsetPx);
  const { query, control: searchControl } = useListCollectionSearch(
    props.search,
    listRootRef,
  );
  const filter = props.search?.filter;
  const searchText = props.search?.text;
  const matchSubtitle = props.search?.matchSubtitle;
  // The rows a non-empty query keeps: ranked by their searchable text, or the author's own predicate.
  const narrowRows = useMemo(() => {
    if (query === '') return undefined;
    if (searchText !== undefined) {
      return (rows: readonly Item[]) =>
        rankHappierQueryMatches(rows, query, searchText, { matchSubtitle });
    }
    if (filter !== undefined) {
      return (rows: readonly Item[]) => rows.filter((item) => filter(item, query));
    }
    return undefined;
  }, [filter, matchSubtitle, query, searchText]);
  const keyForItem = props.keyForItem;
  const [authorItems, authorSections] = useMemo(() => {
    const items = props.items;
    const sections = props.sections;
    // The Collection model's identity rule: keys are unique across the whole List.
    admitHappierCollectionKeys(
      sections !== undefined
        ? sections.flatMap((section) =>
            section.data.map((item, index) => keyForItem(item, index)),
          )
        : (items ?? []).map((item, index) => keyForItem(item, index)),
      'List rows',
    );
    return [items, sections] as const;
  }, [keyForItem, props.items, props.sections]);
  const visibleItems = useMemo(() => {
    // Keep the caller's input identity intact unless a non-empty query truly
    // derives a smaller window. This is the one measured large-list derivation;
    // selection itself must not trigger it again.
    if (authorItems === undefined) return undefined;
    return narrowRows === undefined ? authorItems : narrowRows(authorItems);
  }, [authorItems, narrowRows]);
  // Same rule for the sectioned arm, with one addition: a section with no rows
  // leaves no group behind. A labelled header over nothing announces a group a
  // reader cannot enter, and the platform still counts its header cell, so the
  // collection would never reach the empty slot either. The rule is the section's
  // own, not the query's: an author-empty section and a filtered-empty one are
  // the same fact, so one owner drops both.
  const visibleSections = useMemo(() => {
    if (authorSections === undefined) return undefined;
    admitHappierCollectionKeys(
      authorSections.map((section) => section.key),
      'List sections',
    );
    // The Collection model's narrowing rule (see the comment above), over each
    // section's matching rows.
    const narrowed = narrowHappierCollectionGroups(
      narrowRows === undefined
        ? authorSections
        : authorSections.map((section) => ({ ...section, data: narrowRows(section.data) })),
      (section) => section.data,
      (section, data) => ({ ...section, data }),
    );
    // A collapsed group is its band on purpose: it keeps its place, and its header action opens it.
    if (!authorSections.some((section) => section.collapsed === true)) return narrowed;
    const byKey = new Map(narrowed.map((section) => [section.key, section] as const));
    return authorSections.flatMap((section) => {
      const shown = byKey.get(section.key);
      return shown !== undefined ? [shown] : section.collapsed === true ? [section] : [];
    });
  }, [authorSections, narrowRows]);
  const virtualizedSections = useMemo<
    readonly VirtualizedListSectionData<Item>[]
  >(
    () =>
      (visibleSections ?? []).map((section) => ({
        ...section,
        authorKey: section.key,
        key: encodeHappierSectionCellKey(section.key),
      })),
    [visibleSections],
  );

  // ONE flattened traversal order for both arms. The roving tab stop, arrow
  // movement and pending focus all address a row by its position here, so a
  // section boundary never becomes a second navigation owner.
  const rows = useMemo<readonly ListRow<Item>[]>(() => {
    return visibleSections !== undefined
      ? visibleSections.flatMap((section, sectionIndex) =>
          section.data.map((item, index) => ({
            item,
            key: keyForItem(item, index),
            index,
            setSize: section.data.length,
            sectionKey: section.key,
            sectionIndex,
          })),
        )
      : (visibleItems ?? []).map((item, index) => ({
          item,
          key: keyForItem(item, index),
          index,
          setSize: visibleItems?.length ?? 0,
          sectionKey: null,
          sectionIndex: -1,
        }));
  }, [keyForItem, visibleItems, visibleSections]);
  // The page virtualizer's cell keys: a sectioned list encodes each row's section cell key. One encoder per key source, so
  // a focus or selection change keeps the virtualizer's cells and key index (ui-refinements r11 P2).
  const sectioned = visibleSections !== undefined;
  const virtualizerKeyForItem = useMemo<(item: Item, index: number) => string>(() => !sectioned ? keyForItem
    : (item, index) => encodeHappierSectionRowCellKey(keyForItem(item, index)), [keyForItem, sectioned]);
  // One keyed lookup replaces the per-fact linear scans selection, focus and
  // the pending-focus prune would each otherwise run over the whole array.
  const rowIndexByKey = useMemo(() => {
    const indexes = new Map<string, number>();
    rows.forEach((row, rowIndex) => {
      indexes.set(row.key, rowIndex);
    });
    return indexes;
  }, [rows]);
  // The rows' keys in traversal order: what bulk selection publishes as the visible order, and what geometry
  // preservation compares across a change.
  const rowKeys = useMemo(() => rows.map((row) => row.key), [rows]);
  const sectionRowOffsets = useMemo(() => {
    const offsets = new Map<string, number>();
    let offset = 0;
    for (const section of virtualizedSections ?? []) {
      offsets.set(section.key, offset);
      offset += section.data.length;
    }
    return offsets;
  }, [virtualizedSections]);
  const sectionGridRowOffsets = useMemo(() => {
    const offsets = new Map<string, number>();
    let offset = 0;
    for (const section of virtualizedSections ?? []) {
      offsets.set(section.key, offset);
      // A section header is a real row in the grid projection.
      offset += 1 + section.data.length;
    }
    return offsets;
  }, [virtualizedSections]);

  // ---- Opt-in keyed multi-selection ---------------------------------------
  // The store is the single owner of the selected set; this List owns only the
  // ROWS it can see, which is the half a store can never know for itself.
  const multiCapability = props.selection?.multiple;
  const multiStore = multiCapability?.store ?? null;
  const multiStoreRef = useRef<ListMultiSelectionStore | null>(multiStore);
  multiStoreRef.current = multiStore;
  const multiSnapshot = useListMultiSelectionStoreSnapshot(multiStore);
  const isItemSelectable = multiCapability?.isItemSelectable;
  // Eligibility is derived from the AUTHOR's rows, not the filtered ones, so a
  // reader who selects six rows and then types in the search box still has six
  // rows selected when they clear it. Memoized on the dataset identity, so a
  // selection change never reprojects it.
  const retainedSelectionKeys = multiCapability?.retainedSelectionKeys;
  // A Collection that owns the selection rows publishes eligibility itself and hides this List's header, the only
  // other reader, so the child takes no inventory of its own.
  const selectionRowsOwnedAbove = collectionControl?.ownsSelectionRows === true;
  const eligibleSelectionKeys = useMemo(() => {
    if (multiStore === null || selectionRowsOwnedAbove) return NO_ELIGIBLE_SELECTION_KEYS;
    const authorRows =
      authorSections !== undefined
        ? authorSections.flatMap((section) =>
            section.data.map((item, index) => ({ item, index })),
          )
        : (authorItems ?? []).map((item, index) => ({ item, index }));
    const present = new Set<string>();
    const eligible: string[] = [];
    for (const entry of authorRows) {
      const key = keyForItem(entry.item, entry.index);
      present.add(key);
      if (isItemSelectable?.(entry.item, entry.index) !== false)
        eligible.push(key);
    }
    // A retained key is only ever about a row that is NOT here. One whose row
    // IS present has already been judged by the author's own predicate, and
    // re-admitting it would let retention override an explicit exclusion.
    for (const key of retainedSelectionKeys ?? []) {
      if (!present.has(key)) eligible.push(key);
    }
    return eligible;
  }, [
    authorItems,
    authorSections,
    isItemSelectable,
    keyForItem,
    multiStore,
    retainedSelectionKeys,
    selectionRowsOwnedAbove,
  ]);
  useEffect(() => {
    if (collectionControl?.ownsSelectionRows) return;
    multiStore?.setVisibleRows({
      visibleOrderedKeys: rowKeys,
      eligibleKeys: eligibleSelectionKeys,
    });
  }, [
    collectionControl?.ownsSelectionRows,
    eligibleSelectionKeys,
    multiStore,
    rowKeys,
  ]);

  const [uncontrolledSelectedKey, setUncontrolledSelectedKey] = useState<
    string | null
  >(props.selection?.defaultSelectedKey ?? null);
  const singleChoice = props.selection?.single;
  const singleChoiceRef = useRef(singleChoice);
  singleChoiceRef.current = singleChoice;
  const controlledSelectedKey =
    singleChoice === undefined
      ? props.selection?.selectedKey
      : singleChoice.value;
  const selectedKey =
    controlledSelectedKey === undefined
      ? uncontrolledSelectedKey
      : controlledSelectedKey;
  const selectionIsControlled = controlledSelectedKey !== undefined;
  const selectionEnabled = props.selection !== undefined;
  const rovingEnabled = selectionEnabled || props.rovingFocus !== undefined;
  const isItemFocusable = props.rovingFocus?.isItemFocusable;
  // Logical focus is its own fact. Keyboard navigation moves it alone, so a
  // reader can traverse a 2,000-row listbox without committing a selection the
  // rest of the surface would immediately act on, and a background refresh,
  // scan arrival or watch update moves neither.
  const [localFocusedKey, setFocusedKey] = useState<string | null>(null);
  const focusedKey =
    collectionControl?.focus === undefined
      ? localFocusedKey
      : collectionControl.focus.key;
  const lastReportedFocus = useRef<string | null>(null);
  // One owner for "focus moved", so both movement paths report the same fact
  // and neither reads the author's callback through a memoized closure that an
  // inline arrow would invalidate on every render.
  const requestFocus = (key: string) => {
    if (collectionControl?.focus === undefined) setFocusedKey(key);
    // One cursor, reported twice: the store's focus is what a bulk-action bar
    // and a row checkbox read, and letting it drift from the List's own focus
    // would be the second cursor this capability exists to avoid.
    multiStoreRef.current?.setFocusedKey(key);
    if (lastReportedFocus.current !== key) {
      lastReportedFocus.current = key;
      props.selection?.onFocusedKeyChange?.(key);
    }
  };
  const requestFocusRef = useRef(requestFocus);
  requestFocusRef.current = requestFocus;
  const requestSelection = (key: string) => {
    if (key === selectedKey) return;
    if (!selectionIsControlled) setUncontrolledSelectedKey(key);
    if (singleChoice !== undefined) singleChoice.onValueChange(key);
    else props.selection?.onSelectedKeyChange?.(key);
  };
  const requestSelectionRef = useRef(requestSelection);
  requestSelectionRef.current = requestSelection;
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;
  // Held behind a ref for the same reason the selected key is: the row renderer
  // must not be invalidated by a selection change, or every mounted cell is
  // rebuilt on each toggle. `extraData` below is what commits the rows.
  const multiSelectedKeysRef = useRef(multiSnapshot.selectedKeys);
  multiSelectedKeysRef.current = multiSnapshot.selectedKeys;
  const rowFocusRequest = useRowFocusRequest();
  const observesCollectionFocus = useRef(false);
  // Navigation rows activate through their own press, never through `selectItem`, so the focus a click lands on a
  // row is the only report that the reader moved the cursor there.
  observesCollectionFocus.current = collectionControl?.focus !== undefined || (rovingEnabled && !selectionEnabled);
  const observeFocus = useCallback(
    (key: string) => {
      if (!observesCollectionFocus.current) return;
      rowFocusRequest.abandon();
      requestFocusRef.current(key);
    },
    [rowFocusRequest],
  );

  // Pointer and touch activation is one gesture that both focuses and selects;
  // only the keyboard separates the two. The gesture has already placed native
  // focus on the row it landed on, so it also RETIRES any request still waiting
  // for a reveal — otherwise that row's later registration pulls focus off the
  // row the reader just chose, one or more frames after the interaction.
  const selectItem = useCallback(
    (
      key: string,
      event?: HappierGestureResponderEvent,
    ): ListItemSelectionDisposition => {
      rowFocusRequest.abandon();
      if (singleChoiceRef.current !== undefined) {
        requestFocusRef.current(key);
        requestSelectionRef.current(key);
        return 'handled';
      }
      return activateListItem({
        key,
        event,
        store: multiStoreRef.current,
        focus: requestFocusRef.current,
        open: requestSelectionRef.current,
      });
    },
    [rowFocusRequest],
  );
  // ---- Collection keyboard navigation -------------------------------------
  // A listbox is one composite widget, so it owns a single roving tab stop and
  // arrow/Home/End movement over the WHOLE filtered array. Only this owner can
  // do that: a row cannot reach the rows the virtualizer has not mounted. The
  // navigation rule itself stays in the shared collection semantics owner, the
  // same one HappierItemGroup's radio groups use.
  const localization = useOptionalHappierUiLocalization();
  const rtl = localization
    ? localization.direction === 'rtl'
    : I18nManager.isRTL;
  const isItemDisabled = props.selection?.isItemDisabled;
  const isSingleItemSelectable = singleChoice?.isItemSelectable;
  const isItemActivatable = props.selection?.isItemActivatable;
  // Composite focus has a consumer only with a selection, authored roving or a Collection's focus control. A plain
  // List's rows keep their own controls, so it builds no traversal inventory and offers no tab stop to pin.
  const compositeFocus = rovingEnabled || collectionControl?.focus !== undefined;
  const activatableRows = useMemo<readonly boolean[]>(
    () => compositeFocus ? rows.map((row) => isItemActivatable?.(row.item, row.index) !== false) : NO_ROW_FLAGS,
    [compositeFocus, isItemActivatable, rows],
  );
  const rovingEntries = useMemo<readonly HappierRovingEntry[]>(
    () => !compositeFocus ? NO_ROVING_ENTRIES :
      rows.map((row, rowIndex) => ({
        disabled:
          isItemDisabled?.(row.item, row.index) === true ||
          isSingleItemSelectable?.(row.item, row.index) === false ||
          activatableRows[rowIndex] === false ||
          isItemFocusable?.(row.item, row.index) === false,
      })),
    [activatableRows, compositeFocus, isItemDisabled, isItemFocusable, isSingleItemSelectable, rows],
  );
  // A range extension also respects bulk eligibility. Its traversal otherwise
  // shares the primary-action cursor, which already excludes action-only rows;
  // those rows remain readable and their sibling controls keep their own focus.
  const multiRovingEntries = useMemo<readonly HappierRovingEntry[]>(
    () =>
      multiStore === null
        ? rovingEntries
        : rows.map((row, rowIndex) => ({
            disabled:
              rovingEntries[rowIndex]?.disabled === true ||
              isItemSelectable?.(row.item, row.index) === false,
          })),
    [isItemSelectable, multiStore, rovingEntries, rows],
  );
  const selectedIndex =
    selectedKey === null ? -1 : (rowIndexByKey.get(selectedKey) ?? -1);
  const focusedIndex =
    focusedKey === null ? -1 : (rowIndexByKey.get(focusedKey) ?? -1);
  // The single tab stop follows logical focus. Before the reader has moved it —
  // and after a query filters the focused row away — the selected row is the
  // collection's current choice, so Tab still returns to something meaningful.
  const tabStopIndex = !compositeFocus ? null
    : collectionControl?.focus === undefined
      ? resolveHappierRovingTabStop({
          entries: rovingEntries,
          selectedIndex:
            focusedIndex >= 0 && rovingEntries[focusedIndex]?.disabled !== true
              ? focusedIndex
              : selectedIndex,
        })
      : (rowIndexByKey.get(collectionControl.focus.tabStopKey ?? '') ?? -1);
  const tabStopIndexRef = useRef(tabStopIndex);
  tabStopIndexRef.current = tabStopIndex;

  const inheritedVirtualizer = useContext(CollectionVirtualizerContext);
  const hostVirtualizer =
    useOptionalPluginUiPresentationHost()?.collectionVirtualizer;
  const virtualizer =
    props.virtualizer ??
    inheritedVirtualizer ??
    hostVirtualizer ??
    NATIVE_COLLECTION_VIRTUALIZER;
  const virtualizerHandle = useRef<CollectionVirtualizerHandle | null>(null);
  const tryRevealRequestRef = useRef<(() => void) | null>(null);
  const onVirtualizerHandle = useCallback(
    (handle: CollectionVirtualizerHandle | null) => {
      virtualizerHandle.current = handle;
      if (handle?.revealReady === true) tryRevealRequestRef.current?.();
    },
    [],
  );
  const previousRowKeysRef = useRef<readonly string[]>([]);
  const previousInsertAnchorRef = useRef<Readonly<{
    anchorKey: string;
    revision: string | number;
  }> | null>(null);
  const scrollOffsetRef = useRef(0);
  const collectionScrollOffsetRef = useRef<{ current: number } | null>(null);
  collectionScrollOffsetRef.current =
    collectionControl?.scroll?.offsetRef ?? null;
  const contentHeightRef = useRef<number | null>(null);
  const pendingContentPreservationRef = useRef<Readonly<{
    contentHeight: number;
    offset: number;
  }> | null>(null);
  useLayoutEffect(() => {
    const previous = previousRowKeysRef.current;
    previousRowKeysRef.current = rowKeys;
    const previousInsertAnchor = previousInsertAnchorRef.current;
    const insertAnchor = props.preserveVisibleContentPositionOnInsert ?? null;
    previousInsertAnchorRef.current = insertAnchor;
    const contentHeight = contentHeightRef.current;
    const insertedInsideStableAnchor =
      insertAnchor !== null &&
      contentHeight !== null &&
      previous.includes(insertAnchor.anchorKey) &&
      rowKeys.includes(insertAnchor.anchorKey) &&
      (previousInsertAnchor === null ||
        previousInsertAnchor.anchorKey !== insertAnchor.anchorKey ||
        !Object.is(previousInsertAnchor.revision, insertAnchor.revision));
    if (insertAnchor !== null || (previousInsertAnchor !== null && !props.preserveVisibleContentPositionOnPrepend)) {
      pendingContentPreservationRef.current = insertedInsideStableAnchor ? {
        contentHeight,
        offset: scrollOffsetRef.current,
      } : null;
    }
  }, [props.preserveVisibleContentPositionOnInsert, props.preserveVisibleContentPositionOnPrepend, rowKeys]);
  const preservePrependByContentSize = useCallback((enabled: boolean) => {
    const contentHeight = contentHeightRef.current;
    pendingContentPreservationRef.current = !enabled || contentHeight === null ? null
      : { contentHeight, offset: scrollOffsetRef.current };
  }, []);
  const onCollectionScroll = useCallback((offset: number) => {
    if (typeof offset !== 'number' || !Number.isFinite(offset)) return;
    scrollOffsetRef.current = offset;
    const observed = collectionScrollOffsetRef.current;
    if (observed !== null) observed.current = offset;
  }, []);
  const onCollectionContentSizeChange = useCallback(
    (_width: number, height: number) => {
      const pending = pendingContentPreservationRef.current;
      pendingContentPreservationRef.current = null;
      contentHeightRef.current = height;
      if (pending === null || height <= pending.contentHeight) return;
      const offset = pending.offset + height - pending.contentHeight;
      scrollOffsetRef.current = offset;
      virtualizerHandle.current?.scrollToOffset(offset);
    },
    [],
  );
  const observeContentMetrics =
    props.preserveVisibleContentPositionOnInsert !== undefined ||
    (props.preserveVisibleContentPositionOnPrepend === true &&
      Platform.OS === 'web') ||
    collectionControl?.scroll !== undefined;
  // A Collection's scroll request lands before paint, so a geometry change and the scroll that keeps its
  // anchored row in place are one frame.
  const collectionScrollRequest = collectionControl?.scroll?.request ?? null;
  useLayoutEffect(() => {
    if (collectionScrollRequest === null) return;
    const offset = collectionScrollRequest.offset;
    scrollOffsetRef.current = offset;
    const observed = collectionScrollOffsetRef.current;
    if (observed !== null) observed.current = offset;
    virtualizerHandle.current?.scrollToOffset(offset);
    // Only a new request scrolls; the sections changing under the same request do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionScrollRequest]);
  const registerTarget = rowFocusRequest.register;
  // A row that has left the collection can never register, so its request must
  // not stay alive: a later scroll back into range would steal focus long after
  // the reader moved on. Only a live request pays for the lookup.
  useEffect(() => {
    const key = rowFocusRequest.requestedKey();
    if (key === null) return;
    if (!rowIndexByKey.has(key)) rowFocusRequest.abandon();
  }, [rowFocusRequest, rowIndexByKey]);

  const revealRow = useCallback(
    (rowIndex: number) => {
      const row = rows[rowIndex];
      if (row === undefined) return;
      if (row.sectionKey !== null) {
        // A section virtualizer has no whole-list index: a cell is addressed by
        // its section and its position inside that section.
        virtualizerHandle.current?.reveal({
          sectionIndex: row.sectionIndex,
          index: row.index,
          key: encodeHappierSectionRowCellKey(row.key),
        });
        return;
      }
      const list = virtualizerHandle.current;
      if (list === null) return;
      // Home and End land far outside the measured window, where `scrollToIndex`
      // has no frame to target; both ends are always reachable by offset.
      if (rowIndex === 0) list.scrollToOffset(0);
      else if (rowIndex === rows.length - 1) list.scrollToEnd();
      else list.reveal({ index: rowIndex, key: row.key });
    },
    [rows],
  );
  /**
   * Ask for physical focus on one logical row.
   *
   * Recording the request before the reveal is what makes a newer request
   * supersede an older unlanded one: the second overwrite is the whole
   * mechanism, so no generation counter or timer is needed.
   */
  const requestRowFocus = (key: string, index: number) => {
    rowFocusRequest.request(key, () => revealRow(index));
  };
  const requestRowFocusRef = useRef(requestRowFocus);
  requestRowFocusRef.current = requestRowFocus;
  const authorFocusRequest =
    collectionControl?.focus === undefined
      ? props.selection?.focusRequest ?? props.rovingFocus?.focusRequest
      : (collectionControl.focus.request ?? undefined);
  const handledFocusRequest = useRef<typeof authorFocusRequest>(undefined);
  const accessibilityPattern =
    singleChoice !== undefined
      ? 'radiogroup'
      : selectionEnabled
        ? (props.accessibilityPattern ?? 'listbox')
        : 'listbox';
  const collectionRole =
    collectionControl?.collectionRole ??
    (selectionEnabled ? accessibilityPattern : 'list');
  // Page rows use the existing physical page; positioned page mode windows them without another scroller.
  const pageScroll = props.pageLayout !== undefined || collectionControl?.pageScroll === true;
  const nativeScrollerRole = !pageScroll && virtualizer === NATIVE_COLLECTION_VIRTUALIZER ? collectionRole : null;
  const handledRevealRequest = useRef<typeof props.revealRequest>(undefined);
  const pageTracker = useOptionalPluginUiScrollActivityTracker();
  const tryRevealRequest = useCallback(() => {
    const request = props.revealRequest;
    if (request === undefined || handledRevealRequest.current === request) return;
    const rowIndex = rowIndexByKey.get(request.key);
    const handle = virtualizerHandle.current;
    if (rowIndex === undefined || handle === null || handle.revealReady === false) return;
    handledRevealRequest.current = request;
    if ((!request.onlyAtStart || !pageTracker?.hasScrolled?.()) &&
      !isListWebRowVisible(rowFocusRequest.targetForKey(request.key), listRootRef.current, nativeScrollerRole)) {
      revealRow(rowIndex);
    }
    request.onHandled?.();
  }, [props.revealRequest, rowIndexByKey, revealRow, pageTracker, rowFocusRequest, nativeScrollerRole]);
  tryRevealRequestRef.current = tryRevealRequest;
  useEffect(tryRevealRequest, [tryRevealRequest]);
  useEffect(() => {
    if (authorFocusRequest === undefined) return;
    if (handledFocusRequest.current === authorFocusRequest) return;
    const rowIndex = rowIndexByKey.get(authorFocusRequest.key);
    if (rowIndex === undefined) return;
    if (rovingEntries[rowIndex]?.disabled === true) return;
    handledFocusRequest.current = authorFocusRequest;
    requestFocusRef.current(authorFocusRequest.key);
    requestRowFocusRef.current(authorFocusRequest.key, rowIndex);
    collectionControl?.focus?.onRequestHandled?.(authorFocusRequest);
  }, [authorFocusRequest, rovingEntries]);
  const moveFocus = (
    fromIndex: number,
    key: string,
    event: unknown,
  ): boolean => {
    const currentRowIndex =
      focusedIndex >= 0 && rovingEntries[focusedIndex]?.disabled !== true
        ? focusedIndex
        : fromIndex;
    const controlledNavigation = collectionControl?.focus;
    const currentRow = rows[currentRowIndex];
    const pageLocation = currentRow !== undefined && (key === 'PageDown' || key === 'PageUp')
      ? virtualizerHandle.current?.resolvePageTarget?.(currentRow.sectionKey === null
          ? { index: currentRow.index, key: currentRow.key }
          : { index: currentRow.index, key: encodeHappierSectionRowCellKey(currentRow.key), sectionIndex: currentRow.sectionIndex },
        key === 'PageDown' ? 1 : -1)
      : null;
    let pageTargetIndex: number | undefined;
    if (pageLocation != null) {
      if (visibleSections === undefined) {
        pageTargetIndex = pageLocation.index;
      } else if (pageLocation.sectionIndex !== undefined) {
        const section = virtualizedSections?.[pageLocation.sectionIndex];
        if (section !== undefined && section.data[pageLocation.index] !== undefined) {
          pageTargetIndex = sectionRowOffsets.get(section.key)! + pageLocation.index;
        }
      }
    }
    const pageTargetKey = pageTargetIndex === undefined ? undefined : rows[pageTargetIndex]?.key;
    if (controlledNavigation !== undefined) {
      const from = rows[currentRowIndex]?.key;
      if (from === undefined) return false;
      if (controlledNavigation.onKey?.(key, from, event, pageTargetKey)) return true;
      if (singleChoice === undefined)
        return collectionControl?.onRowKey?.(key, from) === true;
    }
    const multiStoreForKey = multiStoreRef.current;
    if (multiStoreForKey !== null) {
      const snapshot = multiStoreForKey.getSnapshot();
      const intent = resolveHappierListMultiSelectionKeyboardIntent({
        key,
        ...readHappierPointerModifiers(event),
        platform: resolveHappierPointerPlatform(Platform.OS),
        entries: multiRovingEntries,
        currentIndex: currentRowIndex,
        rtl,
      });
      // Escape belongs to whatever the reader is actually in. With no live
      // selection it is the host's — a dialog, a detail pane — so the capability
      // declines it rather than swallowing a key it has nothing to close.
      const claimed =
        intent !== null && (intent.kind !== 'exit' || snapshot.isSelectionMode);
      if (claimed && intent !== null) {
        const currentKey = rows[currentRowIndex]?.key ?? null;
        if (intent.kind === 'exit') multiStoreForKey.exit();
        else if (intent.kind === 'selectAllVisible')
          multiStoreForKey.selectAllVisible();
        else if (intent.kind === 'toggleFocused') {
          if (currentKey !== null) multiStoreForKey.toggle(currentKey);
        } else {
          const nextRow = rows[intent.toIndex];
          if (nextRow !== undefined) {
            // Shift+Arrow before anything is selected has no anchor to measure
            // from, so the row the reader is standing on becomes it. Without
            // this the first extension selects one row and the second selects
            // from there, which reads as a dropped keypress.
            if (snapshot.selectedKeys.size === 0 && currentKey !== null) {
              multiStoreForKey.replaceWith(currentKey);
            }
            multiStoreForKey.selectRange(nextRow.key);
            requestFocusRef.current(nextRow.key);
            requestRowFocus(nextRow.key, intent.toIndex);
          }
        }
        return true;
      }
    }
    // A Collection presentation may claim a row key before navigation (the
    // table's Space peek); it names the row the reader is on, not the one the
    // event happened to reach.
    const rowKeyClaim = collectionControl?.onRowKey;
    const claimedRow = rows[currentRowIndex];
    if (
      rowKeyClaim !== undefined &&
      claimedRow !== undefined &&
      rowKeyClaim(key, claimedRow.key)
    )
      return true;
    // Activation stays with the shared row pressable. This owner claims only
    // collection navigation, so Space and Enter still select through the
    // author's row action rather than through a second activation path.
    if ((key === ' ' || key === 'Spacebar') && singleChoice === undefined)
      return false;
    // Logical focus, not the row the key event happened to reach, is where the
    // reader is. While a reveal is in flight the requested row has not mounted,
    // so the keydown still arrives at the previous row's element; navigating
    // from there would silently discard the move the reader already made.
    const currentIndex = currentRowIndex;
    const next = resolveHappierRovingSelection({
      entries: rovingEntries,
      currentIndex,
      key,
      rtl,
      listNavigationKeys: singleChoice === undefined,
      ...(pageTargetIndex === undefined || pageTargetIndex < 0 ? {} : { pageTargetIndex }),
    });
    if (next === null || (next === currentIndex && singleChoice === undefined))
      return false;
    const nextRow = rows[next];
    if (nextRow === undefined) return false;
    const nextKey = nextRow.key;
    if (singleChoice !== undefined) requestSelectionRef.current(nextKey);
    // Navigation rows move focus alone; the explicit radio capability chooses
    // as it moves. Both use the same physical reveal and keyed focus lifecycle.
    requestFocusRef.current(nextKey);
    requestRowFocus(nextKey, next);
    return true;
  };
  const moveFocusRef = useRef(moveFocus);
  moveFocusRef.current = moveFocus;
  // Held behind a ref so a focus or selection change never invalidates the row
  // renderer and forces the virtualizer to rebuild its mounted cells.
  const onRovingKey = useCallback(
    (index: number, key: string, event: unknown) =>
      moveFocusRef.current(index, key, event),
    [],
  );

  const headerRenderer =
    typeof props.header === 'function' ? props.header : undefined;
  const selectedItem = useMemo(() => {
    if (headerRenderer === undefined || selectedKey === null) return null;
    const rowIndex = rowIndexByKey.get(selectedKey);
    return rowIndex === undefined ? null : (rows[rowIndex]?.item ?? null);
  }, [headerRenderer, rowIndexByKey, rows, selectedKey]);
  const resolvedAuthorHeader = resolveVirtualizedHeader(props.header, { selectedItem });
  const authorHeader = authorContentInsetStyle === null || resolvedAuthorHeader === null || resolvedAuthorHeader === undefined
    ? resolvedAuthorHeader
    : <View style={authorContentInsetStyle}>{resolvedAuthorHeader}</View>;
  const authorEndContent = authorContentInsetStyle === null || props.endContent === undefined
    ? props.endContent
    : <View style={authorContentInsetStyle}>{props.endContent}</View>;
  const selectionMode = useListSelectionModeControl(multiStore,
    multiCapability?.modeControl !== 'page' && eligibleSelectionKeys.length > 0);
  const headerContent = collectionControl?.hideChrome ? (
    authorHeader
  ) : (
    <ListCollectionHeader
      search={searchControl}
      selectionMode={selectionMode}
    >
      {authorHeader}
    </ListCollectionHeader>
  );
  // Chrome is a SIBLING of the collection element, never a cell inside it. A
  // listbox admits groups/options, grid admits rows, and list admits list items; a search
  // textbox, an author header or an empty-state block placed in the scroller
  // becomes an unpermitted child and invalidates the whole control for a
  // reader. The empty slot is a sibling for a second reason: the platform
  // section virtualizer counts a header cell per section, so its own empty slot
  // never fires for a sectioned collection.
  const emptyContent = rows.length === 0 ? props.empty : null;
  // `endContent` is a `list`-only affordance (see its prop documentation). An
  // untyped bundle that hands it to a selectable List keeps the fixed
  // placement below rather than invalidating the control for a reader.
  const scrollsEndContent = props.endContent !== undefined && !selectionEnabled;
  const collectionEndContent = scrollsEndContent ? (
    <View role="listitem">
      {emptyContent}
      {authorEndContent}
    </View>
  ) : undefined;
  const renderItem = props.renderItem;
  const gridRole = collectionRole === 'grid' || collectionRole === 'treegrid';
  // One row projection for both arms. `rowIndex` is the collection-wide
  // navigation position; `index` and `setSize` stay unit-local, which is what a
  // reader hears and what the author's callbacks already receive.
  // Read at render like `selected`: the selection's extraData re-renders the cells, and the pure row commits
  // only where this fact changed (the rows just above the old and the new selection).
  const rowKeysRef = useRef(rowKeys);
  rowKeysRef.current = rowKeys;
  const pageWidth = useRef<number | null>(null);
  const resolvePageColumns = useCallback((width: number | null) => resolveHappierColumnCountForWidth({
    availableWidthPx: width ?? 0, requestedColumns: props.pageLayout?.columns ?? 1,
    columnGapPx: props.pageLayout?.columnGapPx,
  }), [props.pageLayout?.columns, props.pageLayout?.columnGapPx]);
  const [pageColumns, setPageColumns] = useState(() => resolvePageColumns(props.pageLayout?.initialWidthPx ?? null));
  const hasPageLayout = props.pageLayout !== undefined;
  useLayoutEffect(() => {
    if (hasPageLayout) setPageColumns(resolvePageColumns(pageWidth.current ?? props.pageLayout?.initialWidthPx ?? null));
  }, [hasPageLayout, props.pageLayout?.initialWidthPx, resolvePageColumns]);
  const onPageLayout = useCallback((event: HappierLayoutChangeEvent) => {
    pageWidth.current = event.nativeEvent.layout.width;
    setPageColumns(resolvePageColumns(pageWidth.current));
  }, [resolvePageColumns]);
  const pageRowHeight = props.pageLayout?.estimatedRowHeight
    ?? (sectionSheets === undefined ? undefined : HAPPIER_PAGE_METRICS.rowMinHeightPx);
  const pageColumnGap = props.pageLayout?.columnGapPx;
  const pageRowGap = props.pageLayout?.rowGapPx;
  const sectionSheetGap = sectionSheets === undefined ? 0 : resolveHappierLayoutGap(sectionSheets.gap, theme.spacing);
  const drawsSectionSheets = sectionSheets !== undefined;
  const authorPageGeometry = useMemo(() => pageRowHeight === undefined ? undefined : {
    rowHeight: () => pageRowHeight,
    defaultRowHeight: pageRowHeight,
    headerHeight: HAPPIER_COLLECTION_LIST_METRICS.groupLabelHeight + sectionSheetGap,
    width: null,
    rowGapPx: pageRowGap,
    ...(drawsSectionSheets ? {} : { directory: { columns: pageColumns, columnGapPx: pageColumnGap ?? 0 } }),
  }, [pageRowHeight, pageRowGap, pageColumnGap, pageColumns, drawsSectionSheets, sectionSheetGap]);
  const pageGeometry = authorPageGeometry ?? collectionControl?.pageVirtualization;
  const catalogDirectory = authorPageGeometry === undefined ? pageScroll ? collectionControl?.catalogDirectory : undefined
    : authorPageGeometry.directory === undefined ? undefined : { ...authorPageGeometry.directory, rowGapPx: authorPageGeometry.rowGapPx };
  // Row rules follow the same columns that position the directory cells.
  const catalogDirectoryColumns = catalogDirectory?.columns ?? 1;
  // The row a rule sits over is the next line's in the same column (DESIGN-ACCEPT-STORE-S10-1218 fix 4).
  const rowPrecedesSelected = useCallback((rowIndex: number) => {
    const next = rowKeysRef.current[rowIndex + catalogDirectoryColumns];
    return selectionEnabled && next !== undefined && (selectedKeyRef.current === next
      || (multiStore !== null && multiSelectedKeysRef.current.has(next)));
  }, [catalogDirectoryColumns, multiStore, selectionEnabled]);
  const renderRow = useCallback(
    (
      input: Readonly<{
        item: Item;
        rowIndex: number;
        accessibilityRowIndex: number;
        index: number;
        setSize: number;
        collectionSize: number;
        sectionKey: string | null;
      }>,
    ) => {
      const itemKey = keyForItem(input.item, input.index);
      return (
        <VirtualizedListRow
          item={input.item}
          rowIndex={input.rowIndex}
          accessibilityRowIndex={input.accessibilityRowIndex}
          index={input.index}
          itemKey={itemKey}
          sectionKey={input.sectionKey}
          setSize={input.setSize}
          collectionSize={input.collectionSize}
          renderItem={renderItem}
          onSheet={onSheet}
          selectionEnabled={selectionEnabled}
          rovingEnabled={rovingEnabled}
          multiSelectable={
            multiStore !== null &&
            multiRovingEntries[input.rowIndex]?.disabled === false
          }
          activatable={
            singleChoice === undefined
              ? activatableRows[input.rowIndex] !== false
              : rovingEntries[input.rowIndex]?.disabled === false
          }
          unavailableReason={singleChoice?.unavailableReason?.(
            input.item,
            input.index,
          )}
          // With the capability mounted, `aria-selected` is the multi-selection —
          // the standard meaning in a multi-selectable listbox. The single key
          // stays the open detail and keeps owning the tab stop.
          selected={
            multiStore === null
              ? selectedKeyRef.current === itemKey
              : multiSelectedKeysRef.current.has(itemKey)
          }
          open={
            singleChoice === undefined && selectedKeyRef.current === itemKey
          }
          precedesSelected={rowPrecedesSelected(input.rowIndex)}
          // The one list-row rule is drawn only between rows: in a directory's columns, over the next line's row.
          followed={input.index + catalogDirectoryColumns < input.setSize}
          isTabStop={
            rovingEnabled && tabStopIndexRef.current === input.rowIndex
          }
          onSelect={selectItem}
          onFocus={observeFocus}
          onRovingKey={onRovingKey}
          registerTarget={registerTarget}
          accessibilityPattern={accessibilityPattern}
        />
      );
    },
    [
      accessibilityPattern,
      activatableRows,
      keyForItem,
      multiRovingEntries,
      multiStore,
      observeFocus,
      onSheet,
      onRovingKey,
      registerTarget,
      renderItem,
      rovingEnabled,
      rovingEntries,
      rowPrecedesSelected,
      selectItem,
      selectionEnabled,
      singleChoice?.unavailableReason,
      catalogDirectoryColumns,
    ],
  );

  const flatSetSize = visibleItems?.length ?? 0;
  const renderFlatRow = useCallback(
    ({ item, index }: Readonly<{ item: Item; index: number }>) =>
      renderRow({
        item,
        rowIndex: index,
        accessibilityRowIndex: index,
        index,
        setSize: flatSetSize,
        collectionSize: flatSetSize,
        sectionKey: null,
      }),
    [flatSetSize, renderRow],
  );
  const renderSectionRow = useCallback(
    ({
      item,
      index,
      section,
    }: Readonly<{
      item: Item;
      index: number;
      section: VirtualizedListSectionData<Item>;
    }>) =>
      renderRow({
        item,
        rowIndex: (sectionRowOffsets.get(section.key) ?? 0) + index,
        accessibilityRowIndex:
          (sectionGridRowOffsets.get(section.key) ?? 0) + 1 + index,
        index,
        setSize: section.data.length,
        collectionSize: rows.length + (visibleSections?.length ?? 0),
        sectionKey: section.authorKey,
      }),
    [
      renderRow,
      rows.length,
      sectionGridRowOffsets,
      sectionRowOffsets,
      visibleSections?.length,
    ],
  );
  // A listbox that admits more than one chosen option has to say so. The
  // capability marks every chosen row `aria-selected`, and without this fact a
  // screen reader treats those as contradictory and announces the last one as
  // THE selection — while the bulk action still acts on the whole set. It is
  // present only while the capability is mounted, so an ordinary
  // single-selection list never claims a choice its reader cannot make.
  const collectionMultiSelectable = multiStore === null ? undefined : true;
  const collectionRowCount =
    visibleSections === undefined
      ? flatSetSize
      : rows.length + visibleSections.length;
  // `role="listbox"` is a React Native Web alias, and the selectable arm
  // deliberately withholds the native `list` role that would contradict its
  // `option` rows — so on Android a selectable list is not a collection at all
  // unless it states its extent here. React Native's Android view config accepts
  // `accessibilityCollection` while its published types omit it. The Android
  // scroll-view delegate requires the hierarchy flag even for flat traversal.
  //
  // The extent and the per-row `accessibilityCollectionItem` are ONE fact and
  // have to be counted over the same traversal. Grid rows use collection-wide
  // indices (including section headers), so the sectioned grid can publish the
  // same native extent as the flat grid. Listbox rows intentionally retain
  // section-local set positions, so that arm withholds a contradictory extent.
  const nativeCollection =
    Platform.OS === 'web' ||
    !selectionEnabled ||
    (visibleSections !== undefined && accessibilityPattern !== 'grid')
      ? undefined
      : { rowCount: collectionRowCount, itemCount: collectionRowCount, columnCount: 1, hierarchical: false };
  // A band no collection styles stands on the page row inset (a page sheet's own, else the shared page row
  // inset a table band uses), so a group label lines up with its rows' marks and the pane's title, never the edge.
  // Above it, the pause a group edge makes, so the label reads as the start of its rows rather than a tail of
  // whatever sits over it.
  // A plain List's bands stand on its rows' text edge with its header and end content (see `authorContentInsetStyle`).
  const sectionHeaderInsetPx = pageSection?.rowInsetPx ?? plainTextInsetPx ?? HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx;
  const defaultSectionHeaderStyle = useMemo(
    () => ({ paddingHorizontal: sectionHeaderInsetPx, paddingTop: HAPPIER_PAGE_METRICS.groupSeparatorGapPx }),
    [sectionHeaderInsetPx],
  );
  // The shared section owner, told which collection element the virtualizer
  // makes this header a direct child of. The rows are its siblings there, so
  // the header has to be a child that collection role actually permits.
  const sectionHeaderStyle = collectionControl?.sectionHeaderStyle ?? defaultSectionHeaderStyle;
  const wrapSectionHeader = collectionControl?.wrapSectionHeader;
  const sectionHeaderAction = collectionControl?.sectionHeaderAction;
  const retainedRowKeys = collectionControl?.retainedRowKeys;
  // Give an opening row its physical height before the arrival jump, even when it ends the page.
  const arrivalKey = props.revealRequest?.onlyAtStart && handledRevealRequest.current !== props.revealRequest
    ? props.revealRequest.key : undefined;
  const retainedVirtualizerKeys = useMemo(() => {
    if (retainedRowKeys === undefined && arrivalKey === undefined) return undefined;
    const keys = new Set(retainedRowKeys);
    if (arrivalKey !== undefined) keys.add(arrivalKey);
    return sectioned ? new Set(Array.from(keys, encodeHappierSectionRowCellKey)) : keys;
  }, [retainedRowKeys, arrivalKey, sectioned]);
  const pageSheet = pageScroll ? collectionControl?.pageSheet : undefined;
  // Rows exist to sit on it: an empty or still-reading list keeps its own empty state on the page.
  const flatPageSheet = pageSheet !== undefined && visibleSections === undefined && (visibleItems?.length ?? 0) > 0;
  // A table's sheet: one rounded edge around its bar, bands, rows and footer, clipping their fills to its corners.
  const tableSheet = collectionControl?.sheet;
  const tableSheetStyle = useHappierPageSheetFrameStyle(tableSheet ?? null);
  const previousPageGeometryRef = useRef(pageGeometry);
  useLayoutEffect(() => {
    const previous = previousPageGeometryRef.current;
    previousPageGeometryRef.current = pageGeometry;
    if (
      !pageScroll ||
      pageTracker === null ||
      previous === undefined ||
      pageGeometry === undefined
    )
      return;
    if (
      previous.width === pageGeometry.width &&
      previous.headerHeight === pageGeometry.headerHeight &&
      previous.defaultRowHeight === pageGeometry.defaultRowHeight &&
      previous.rowGapPx === pageGeometry.rowGapPx &&
      previous.directory?.columns === pageGeometry.directory?.columns
    )
      return;
    // Logical focus also remembers navigation after blur. Only a still-focused web row may reposition
    // the page on recomposition; an outside control must never pull the reader back to that old cursor.
    if (
      Platform.OS !== 'web' ||
      focusedKey === null ||
      !Object.is(document.activeElement, rowFocusRequest.targetForKey(focusedKey))
    )
      return;
    const index = rowIndexByKey.get(focusedKey);
    if (index !== undefined) revealRow(index);
  }, [
    focusedKey,
    pageGeometry,
    pageScroll,
    pageTracker,
    revealRow,
    rowIndexByKey,
  ]);

  const renderSectionHeader = useCallback(
    ({ section, groupAction = true }: Readonly<{ section: VirtualizedListSectionData<Item>; groupAction?: boolean }>) => {
      // An untitled section among titled ones (the rows a table's own header names) draws no band.
      if (section.title === '') return null;
      const endContent = (groupAction ? sectionHeaderAction?.(section.authorKey) : undefined) ?? section.trailing;
      const header = (
        <HappierListSection
          title={section.title}
          {...(section.count === undefined ? {} : { count: section.count })}
          {...(section.description === undefined
            ? {}
            : { description: section.description, descriptionTone: section.descriptionTone })}
          {...(sectionHeaderStyle === undefined
            ? {}
            : { style: sectionHeaderStyle })}
          {...(section.heading === 'section' ? { titleRole: 'section' as const }
            : collectionControl?.sectionHeaderTitleRole === undefined
            ? {}
            : { titleRole: collectionControl.sectionHeaderTitleRole })}
          {...(endContent === undefined ? {} : { action: endContent })}
          {...(section.columnCaption === undefined ? {} : { columnCaption: section.columnCaption })}
          virtualizedCollectionRole={collectionRole}
          {...(gridRole
            ? {
                accessibilityRowIndex:
                  (sectionGridRowOffsets.get(section.key) ?? 0) + 1,
                accessibilityRowCount: collectionRowCount,
              }
            : {})}
        />
      );
      return wrapSectionHeader === undefined ? (
        header
      ) : (
        <>{wrapSectionHeader(section.authorKey, header)}</>
      );
    },
    [
      collectionControl?.sectionHeaderTitleRole,
      collectionRole,
      collectionRowCount,
      gridRole,
      sectionGridRowOffsets,
      sectionHeaderAction,
      sectionHeaderStyle,
      wrapSectionHeader,
    ],
  );

  // Both facts reach the mounted cells: the tab stop follows focus, so a
  // focus-only move must still commit the two rows whose tab order changed.
  const extraData = useMemo(
    () =>
      rovingEnabled
        ? Object.freeze({
            selectedKey,
            focusedKey,
            multiSelectionVersion:
              multiStore === null ? null : multiSnapshot.version,
          })
        : undefined,
    [
      focusedKey,
      multiSnapshot.version,
      multiStore,
      rovingEnabled,
      selectedKey,
    ],
  );

  const renderRowPresentation = useOptionalPluginUiPresentationHost()?.renderCollectionRowPresentation;
  const renderVirtualizedItem = useCallback(
    (item: Item, index: number, sectionIndex: number | null, presented = true) => {
      const section = sectionIndex === null ? undefined : virtualizedSections[sectionIndex];
      const row = sectionIndex === null
        ? renderFlatRow({ item, index })
        : section === undefined ? null : renderSectionRow({ item, index, section });
      return renderRowPresentation === undefined ? row : renderRowPresentation(presented, row);
    },
    [renderFlatRow, renderRowPresentation, renderSectionRow, virtualizedSections],
  );
  const renderVirtualizedSectionHeader = useCallback(
    (sectionIndex: number) => {
      const section = virtualizedSections[sectionIndex];
      return section === undefined ? null : renderSectionHeader({ section });
    },
    [renderSectionHeader, virtualizedSections],
  );

  // A collection with no rows says so in the rows' own region, from its top: the platform scroller (which grows
  // to fill the box) yields while there are no rows, and the empty slot takes the room it leaves. Every
  // presentation's state (a table's, a list's, a board's) then stands in the same place.
  const emptyFillsRegion =
    !pageScroll &&
    !scrollsEndContent &&
    emptyContent !== null &&
    emptyContent !== undefined &&
    emptyContent !== false;

  // A part's heading (groups naming one page section share it and one sheet), and each group's sub-heading on that
  // sheet: the sheet bar above the first group's, which an untitled group leads without a label. One drawing for the
  // full and the windowed page list.
  const renderPartHeading = (head: VirtualizedListSectionData<Item>, part: NonNullable<ListSectionData<unknown>['section']>) =>
    renderSectionHeader({ section: { key: `section:${part.key}`, authorKey: head.authorKey, title: part.title, data: [],
      ...(part.detail === undefined ? {} : { count: part.detail }) }, groupAction: false });
  const renderSheetGroupHeading = (section: VirtualizedListSectionData<Item>, indexInPart: number, sheetHeader: ReactNode) => (
    <>
      {/* The sheet bar stands above the first group's sub-heading, inside its group (no pause above it). */}
      {indexInPart === 0 ? sheetHeader : null}
      {/* A sub-heading names one part of its section, so it keeps its end (the part) and shrinks its shared start
          first ("customer-portal · Production"). An untitled group groups its rows without a label, so it draws none. */}
      {/* Its title and how many rows it holds, on its rows' edge: a section title, never a filled band (owner rule
          11-15 "no card chrome on lists", lab monitoring-1115 `.msec`; MONITOR-ACCEPT F3). */}
      {section.title === '' || pageSheet === undefined ? null : (
        <HappierListSection title={section.title} titleRole={section.heading === 'section' ? 'section' : 'group'} titleEllipsizeMode="middle"
          {...(pageSheet.stackedHeadings === true ? { stacked: true } : {})}
          {...(section.count === undefined ? {} : { count: section.count })}
          style={[indexInPart === 0 ? sheetGroupFirstHeadingStyle : sheetGroupHeadingStyle,
            // A flat phone sheet's rows stand on their own inset: the heading starts on their marks' edge (owner D1).
            pageSheet.rowInsetPx === undefined ? null : { paddingHorizontal: pageSheet.rowInsetPx }]}
          {...(section.description === undefined ? {} : { description: section.description, descriptionTone: section.descriptionTone })}
          {...(section.columnCaption === undefined ? {} : { columnCaption: section.columnCaption })}
          action={sectionHeaderAction?.(section.authorKey) ?? section.trailing} />
      )}
    </>
  );
  // A windowed page list's sheets: each section's own, a part's shared one, or the ungrouped list's one.
  const pageSheets = pageGeometry !== undefined && pageSheet !== undefined && catalogDirectory === undefined ? pageSheet : undefined;
  const indexInPart = (sectionIndex: number) => {
    const key = virtualizedSections[sectionIndex]?.section?.key;
    let at = sectionIndex;
    while (at > 0 && key !== undefined && virtualizedSections[at - 1]?.section?.key === key) at -= 1;
    return sectionIndex - at;
  };
  const renderItemGroupHeading = (sectionIndex: number) => {
    const section = virtualizedSections[sectionIndex];
    if (section === undefined || section.title === '') return null;
    return (
      <ItemGroupPageColumn style={sectionIndex === 0 ? undefined : { paddingTop: sectionSheetGap }}>
        <ItemGroupPageHeading takesDefaultSurface title={section.title} {...(section.count === undefined ? {} : { count: section.count })}
          description={section.description} action={section.trailing} />
      </ItemGroupPageColumn>
    );
  };
  const renderItemGroupRows = (sectionIndex: number, rows: ReactNode) => (
    <ItemGroupPageColumn>
      <ItemGroupPageSheet surface="sheet" takesDefaultSurface accessibilityLabel={virtualizedSections[sectionIndex]?.title} rowDividers={false}>
        {rows}
      </ItemGroupPageSheet>
    </ItemGroupPageColumn>
  );
  // The collection's role, extent and name: on the element its rows stand in. A flat page sheet's totals (the footer)
  // close the same sheet beside that element, never inside it: a grid or list owns only rows (aria-required-children).
  const collectionSemantics: CollectionSemantics = {
    accessibilityRole:
      collectionRole === 'radiogroup'
        ? 'radiogroup'
        : selectionEnabled
          ? undefined
          : 'list',
    role: collectionRole,
    rowCount: gridRole ? collectionRowCount : undefined,
    multiSelectable: collectionMultiSelectable,
    nativeCollection,
    accessibilityLabel: props.accessibilityLabel,
  };
  const virtualizerRequest: CollectionVirtualizerRequest<Item> = {
    ...(visibleSections === undefined
      ? ({
          kind: 'flat',
          items: visibleItems ?? [],
          ...(pageSheets === undefined || !flatPageSheet ? {} : { renderRows: (rows: ReactNode) => (
            <HappierPageSheet colors={pageSheets.colors} rowDividers={false} {...pageSheetSurface(pageSheets, flatPageSheetStyle)}>
              <View>
                <CollectionRowsElement semantics={collectionSemantics}>
                  {pageSheets.header}
                  {rows}
                </CollectionRowsElement>
                {props.footer}
              </View>
            </HappierPageSheet>
          ) }),
        } as const)
      : ({
          kind: 'sections',
          sections: virtualizedSections,
          renderSectionHeader: drawsSectionSheets ? renderItemGroupHeading : pageSheets === undefined ? renderVirtualizedSectionHeader : (sectionIndex: number) => {
            const section = virtualizedSections[sectionIndex];
            if (section === undefined) return null;
            if (section.section === undefined || tableSheet !== undefined) return renderSectionHeader({ section });
            const at = indexInPart(sectionIndex);
            return (
              <>
                {at === 0 ? null : <HappierPageSheetGroupSeparator color={pageSheets.colors.groupDivider} insetPx={HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx} />}
                {renderSheetGroupHeading(section, at, sectionIndex === 0 ? pageSheets.header ?? null : null)}
              </>
            );
          },
          ...(drawsSectionSheets ? { renderSectionRows: renderItemGroupRows } : pageSheets === undefined ? {} : {
            renderPartHeading: (sectionIndex: number) => {
              const head = virtualizedSections[sectionIndex];
              return head?.section === undefined ? null : renderPartHeading(head, head.section);
            },
            renderSectionRows: (sectionIndex: number, rows: ReactNode) => (
              <HappierPageSheet colors={pageSheets.colors} rowDividers={false} {...pageSheetSurface(pageSheets)}>
                <View>
                  {/* A part's sheet bar stands in its first group's heading; a section's own sheet carries it here. */}
                  {sectionIndex === 0 && virtualizedSections[0]?.section === undefined ? pageSheets.header ?? null : null}
                  {rows}
                </View>
              </HappierPageSheet>
            ),
          }),
        } as const)),
    keyForItem: virtualizerKeyForItem,
    renderItem: renderVirtualizedItem,
    onHandle: onVirtualizerHandle,
    ...collectionSemantics,
    testID: props.testID,
    style: emptyFillsRegion ? [props.style, emptyScrollerStyle] : props.style,
    // An ungrouped directory stands the header gap below its search whether or not its rows are windowed.
    contentContainerStyle: props.pageLayout !== undefined ? props.contentContainerStyle
      : visibleSections === undefined && catalogDirectory !== undefined
      ? [densityStyle, flatPageSheetStyle, props.contentContainerStyle]
      : [densityStyle, props.contentContainerStyle],
    extraData,
    endContent: collectionEndContent,
    preserveVisibleContentPositionOnPrepend:
      props.preserveVisibleContentPositionOnPrepend,
    onScroll: observeContentMetrics ? onCollectionScroll : undefined,
    onContentSizeChange: observeContentMetrics
      ? onCollectionContentSizeChange
      : undefined,
  };

  // A page-sized collection is not virtualized: the same headers and rows, every one mounted, in the same
  // collection element, scrolling with the page around it (no reveal is needed: every row is on the page).
  const collection =
    pageScroll && pageGeometry !== undefined && pageTracker !== null ? (
      <PageCollectionVirtualizer
        request={virtualizerRequest}
        geometry={pageGeometry}
        tracker={pageTracker}
        tabStopKey={
          tabStopIndex === null || tabStopIndex < 0
            ? null
            : visibleSections === undefined
              ? (rows[tabStopIndex]?.key ?? null)
              : encodeHappierSectionRowCellKey(rows[tabStopIndex]?.key ?? '')
        }
        retainedKeys={retainedVirtualizerKeys}
        {...(collectionControl?.renderVisibleRows === undefined ? {} : {
          visibleRows: { keyForItem, render: collectionControl.renderVisibleRows },
        })}
      />
    ) : pageScroll ? (
      <CollectionRowsElement
        // A flat page sheet's rows carry the collection inside it, beside the sheet's totals.
        semantics={flatPageSheet ? null : collectionSemantics}
        testID={props.testID}
        style={[props.style, densityStyle, props.contentContainerStyle]}
      >
        {virtualizedSections !== undefined && visibleSections !== undefined
          ? pageSheetParts(virtualizedSections, pageSheet !== undefined && catalogDirectory === undefined).map((part, partIndex) => {
              // The sheet bar (a Collection's column titles) heads the first sheet only; later sheets keep its columns.
              const sheetHeader = partIndex === 0 ? pageSheet?.header ?? null : null;
              const rowsOf = (section: VirtualizedListSectionData<Item>) => section.data.map((item, index) => (
                <Fragment
                  key={encodeHappierSectionRowCellKey(keyForItem(item, index))}
                >
                  {renderSectionRow({ item, index, section })}
                </Fragment>
              ));
              if (part.kind === 'section' && pageSheet !== undefined) {
                // Groups that are parts of one page section: its one heading, then one sheet holding each group
                // under its own sub-heading, a light pause between them (`HappierPageSheetGroup`). Each group's
                // action stands on its own sub-heading; the section heading names them all and has none of its own.
                return (
                  <Fragment key={`section:${part.section.key}`}>
                    {renderPartHeading(part.sections[0]!, part.section)}
                    <HappierPageSheet colors={pageSheet.colors} rowDividers={false} {...pageSheetSurface(pageSheet)}>
                      {part.sections.map((section, index) => (
                        <HappierPageSheetGroup key={section.key} header={renderSheetGroupHeading(section, index, sheetHeader)}>
                          <View>{rowsOf(section)}</View>
                        </HappierPageSheetGroup>
                      ))}
                    </HappierPageSheet>
                  </Fragment>
                );
              }
              const section = part.sections[0]!;
              const sectionRows = rowsOf(section);
              return (
                <Fragment key={section.key}>
                  {drawsSectionSheets ? renderItemGroupHeading(partIndex) : renderSectionHeader({ section })}
                  {drawsSectionSheets ? renderItemGroupRows(partIndex, sectionRows) : catalogDirectory !== undefined ? (
                    // A catalog directory's rows stand on the page, row-major in its columns.
                    <CatalogDirectory rows={sectionRows} {...catalogDirectory} />
                  ) : pageSheet === undefined ? (
                    sectionRows
                  ) : (
                    // The rows' own hairlines divide them; the sheet only draws its ground and edge. One plain
                    // child keeps the sheet from re-keying the rows it would otherwise flatten.
                    <HappierPageSheet
                      colors={pageSheet.colors}
                      rowDividers={false}
                      {...pageSheetSurface(pageSheet)}
                    >
                      <View>
                        {sheetHeader}
                        {sectionRows}
                      </View>
                    </HappierPageSheet>
                  )}
                </Fragment>
              );
            })
          : flatPageSheet && pageSheet !== undefined ? (
              // An ungrouped page list is one page section: its bar, rows and totals on one sheet (the enclosing
              // section's own sheet when it already sits on one).
              <HappierPageSheet colors={pageSheet.colors} rowDividers={false} {...pageSheetSurface(pageSheet, flatPageSheetStyle)}>
                <View>
                  <CollectionRowsElement semantics={collectionSemantics}>
                    {pageSheet.header}
                    {(visibleItems ?? []).map((item, index) => (
                      <Fragment key={keyForItem(item, index)}>
                        {renderFlatRow({ item, index })}
                      </Fragment>
                    ))}
                  </CollectionRowsElement>
                  {props.footer}
                </View>
              </HappierPageSheet>
            )
          : catalogDirectory !== undefined ? (
              // An ungrouped directory is one page section without a title: the same columns, a section's air above.
              <View style={flatPageSheetStyle}>
                <CatalogDirectory rows={(visibleItems ?? []).map((item, index) => (
                  <Fragment key={keyForItem(item, index)}>
                    {renderFlatRow({ item, index })}
                  </Fragment>
                ))} {...catalogDirectory} />
              </View>
            )
          : (visibleItems ?? []).map((item, index) => (
              <Fragment key={keyForItem(item, index)}>
                {renderFlatRow({ item, index })}
              </Fragment>
            ))}
        {collectionEndContent}
      </CollectionRowsElement>
    ) : (
      virtualizer.render(virtualizerRequest)
    );

  // One box around the collection and its chrome. It is unconditional so that
  // gaining or losing chrome never changes the React tree shape around the
  // virtualizer, which would remount it and throw away its scroll position.
  // The provider is UNCONDITIONAL for the same reason the box is: a tree shape
  // that changed with the capability would remount the virtualizer and throw
  // away its scroll position. It publishes the store to the rows, to an author's
  // own row affordance, and to `List.SelectionActionBar` in the footer.
  return (
    <ListMultiSelectionProvider store={multiStore}>
      <PreserveListPrepend
        keys={Platform.OS === 'web' && props.preserveVisibleContentPositionOnPrepend ? rowKeys : null}
        root={listRootRef}
        role={nativeScrollerRole}
        preserveByContentSize={preservePrependByContentSize}
        onScroll={onCollectionScroll}
      >
      <View
        ref={listRootRef}
        {...{ dataSet: { happierSelectionMode: multiSnapshot.isSelectionMode ? 'true' : undefined } }}
        testID={props.pageLayout !== undefined && props.testID !== undefined ? `${props.testID}:stage` : undefined}
        onLayout={props.pageLayout === undefined ? undefined : onPageLayout}
        style={[pageScroll ? pageScrollListBoxStyle : virtualizedListBoxStyle, tableSheetStyle, tableSheetStyle && { overflow: 'hidden' },
          placeEdgePx > 0 ? { paddingHorizontal: placeEdgePx } : null]}
      >
        {/* A list that scrolls its own rows keeps its footer outside the scroller, so a bar seated there already stands at
            the list's bottom; in a page's scroll content the bar floats over the enclosing page frame instead. */}
        <PlainListEdgeDrawn edgePx={placeEdgePx}>
        <HappierPageBarFrameProvider scope={pageScroll ? 'inherit' : 'none'}>
        {headerContent}
        {collection}
        {emptyFillsRegion ? (
          <View style={emptyRegionStyle}>{emptyContent}</View>
        ) : scrollsEndContent ? null : (
          emptyContent
        )}
        {scrollsEndContent ? null : authorEndContent}
        {flatPageSheet ? null : props.footer}
        {/* A live selection's count and way out, when the author mounted no bar of their own. */}
        <ListDefaultSelectionBar store={multiStore} />
        </HappierPageBarFrameProvider>
        </PlainListEdgeDrawn>
      </View>
      </PreserveListPrepend>
    </ListMultiSelectionProvider>
  );
}

// The header gap down to its sheet, as a page section's title sits above its own (the search or toolbar above it).
const flatPageSheetStyle = { marginTop: HAPPIER_PAGE_METRICS.sectionHeaderGapPx } as const;

/** A page list's sheet, or none: its rows lie on the page when the collection says so (`flatSheet: false`). */
function pageSheetSurface(
  pageSheet: Readonly<{ flatSheet?: boolean; rowInsetPx?: number }>,
  sheetStyle?: typeof flatPageSheetStyle,
): Readonly<{ surface: 'none' | 'sheet'; style?: typeof flatPageSheetStyle; rowInsetPx?: number }> {
  if (pageSheet.flatSheet === false) return pageSheet.rowInsetPx === undefined ? { surface: 'none' } : { surface: 'none', rowInsetPx: pageSheet.rowInsetPx };
  return sheetStyle === undefined ? { surface: 'sheet' } : { surface: 'sheet', style: sheetStyle };
}

// A sub-heading inside a shared section's sheet: on the rows' inset, the group heading gap down to its rows; the
// first one takes a row's air from the sheet's top edge.
const sheetGroupHeadingStyle = {
  paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
  paddingBottom: HAPPIER_PAGE_METRICS.groupHeadingGapPx,
} as const;
const sheetGroupFirstHeadingStyle = { ...sheetGroupHeadingStyle, paddingTop: HAPPIER_PAGE_METRICS.rowPaddingVerticalPx } as const;

type PageSheetPart<Section> =
  | Readonly<{ kind: 'one'; sections: readonly [Section] }>
  | Readonly<{ kind: 'section'; section: NonNullable<ListSectionData<unknown>['section']>; sections: readonly Section[] }>;

/** Consecutive groups naming one page section form one part (when the list draws page sheets); others stand alone. */
function pageSheetParts<Section extends Readonly<{ section?: ListSectionData<unknown>['section'] }>>(
  sections: readonly Section[], sheets: boolean,
): readonly PageSheetPart<Section>[] {
  const parts: PageSheetPart<Section>[] = [];
  for (const section of sections) {
    const last = parts[parts.length - 1];
    if (sheets && section.section !== undefined && last?.kind === 'section' && last.section.key === section.section.key) {
      parts[parts.length - 1] = { ...last, sections: [...last.sections, section] };
    } else if (sheets && section.section !== undefined) {
      parts.push({ kind: 'section', section: section.section, sections: [section] });
    } else {
      parts.push({ kind: 'one', sections: [section] });
    }
  }
  return parts;
}

/** Whether the section a list sits in takes the list's rows as its own: touching, with its hairline between them. */
function listRowsAreSectionRows(section: HappierPageSection | null): boolean {
  return section?.framed === true || section?.flushRows === true;
}

function ListRoot<Item>(props: ListProps<Item>): ReactElement {
  const { accessibilityLabel, accessibilityLabelKey, ...rest } = props;
  const resolvedAccessibilityLabel = resolveAuthorText(
    usePluginTranslation(),
    accessibilityLabel,
    accessibilityLabelKey,
  );
  const pageSection = useHappierPageSection();
  const onSheet = listRowsAreSectionRows(pageSection);
  const bodyEdge = useContext(HappierBodyEdgeContext);
  const { medium } = usePluginTheme().spacing;
  const placeEdgePx = usePlainListEdgeRemainderPx(
    pageSection !== null || bodyEdge || isVirtualizedList(props) ? null : resolveHappierPlainListTextInset(medium));
  if (isVirtualizedList(props)) {
    if (
      props.selection !== undefined &&
      (typeof resolvedAccessibilityLabel !== 'string' ||
        resolvedAccessibilityLabel.trim().length === 0)
    ) {
      throw new Error('Selectable List requires a non-empty accessible name.');
    }
    const resolvedProps = {
      ...rest,
      accessibilityLabel: resolvedAccessibilityLabel,
    } as ListBaseProps & VirtualizedListProps<Item>;
    return <VirtualizedList {...resolvedProps} />;
  }
  const densityStyle: HappierPortableStyle = onSheet
    ? { gap: 0 }
    : props.density === 'flush' ? { gap: 0 } : props.density === 'compact' ? { gap: 4 } : { gap: 8 };
  return (
    <HappierList
      accessibilityLabel={resolvedAccessibilityLabel}
      testID={props.testID}
      style={[densityStyle, placeEdgePx > 0 ? { paddingHorizontal: placeEdgePx } : null, props.style]}
    >
      <PlainListEdgeDrawn edgePx={placeEdgePx}>
        {onSheet ? withHappierPageSectionDividers(props.children) : props.children}
      </PlainListEdgeDrawn>
    </HappierList>
  );
}

function ListSection(props: ListSectionProps): ReactElement {
  return <HappierListSection {...props} />;
}

/** A run of the row's text in the code face; the row's text around it keeps its size and ink. */
function IdentifierRun(props: Readonly<{ text: string }>): ReactElement {
  const fontFamily = usePluginTheme().typography.code.fontFamily;
  return <HappierText style={fontFamily ? { fontFamily } : undefined}>{props.text}</HappierText>;
}

function renderListItem(
  props: ItemProps &
    Readonly<{
      rovingCollectionItem?: HappierRovingCollectionItem;
      accessibilityRowIndex?: number;
      accessibilityRowCount?: number;
    }>,
  defaultSecondaryActionAccessibilityLabel: string,
  suppressListItemRole = false,
  secondaryActionsControl?: Readonly<{
    open: boolean;
    onOpenChange(open: boolean): void;
    focusReturnRef: RefObject<unknown>;
    onContextMenu(event: unknown): void;
  }>,
): ReactElement {
  const {
    secondaryActions,
    secondaryActionAccessibilityLabel,
    secondaryActionsSheet,
    onSecondaryAction,
    accessory,
    accessoryOutsidePressable,
    identifier,
    ...item
  } = props;
  const identifierContent = identifier === true ? {
    ...(item.title ? { titleContent: <IdentifierRun text={item.title} /> } : {}),
    ...(item.detail ? { detailContent: <IdentifierRun text={item.detail} /> } : {}),
  } : identifier === 'subtitle' && item.subtitle
    ? { subtitleContent: <IdentifierRun text={item.subtitle} />, subtitleQualifiesTitle: true } : null;
  const hasSecondaryActions =
    secondaryActions !== undefined &&
    secondaryActions.length > 0 &&
    onSecondaryAction !== undefined;
  // Disabled/busy row-action admission is a shared collection decision, not a
  // Menu-local condition. The overflow retains its own individual-action guard.
  const secondaryActionsEnabled = resolveHappierItemBehavior({
    disabled: item.disabled,
    busy: item.busy,
    hasPrimaryAction: item.onPress !== undefined,
    hasSecondaryActions,
  }).secondaryActionsEnabled;
  const overflow = hasSecondaryActions ? (
    <HappierRowActionsReveal>
    <HappierItemOverflow
      actions={secondaryActions}
      secondaryActionsEnabled={secondaryActionsEnabled}
      accessibilityLabel={
        secondaryActionAccessibilityLabel ??
        defaultSecondaryActionAccessibilityLabel
      }
      onSelect={onSecondaryAction}
      {...(secondaryActionsControl === undefined
        ? {}
        : {
            open: secondaryActionsControl.open,
            onOpenChange: secondaryActionsControl.onOpenChange,
            focusReturnRef: secondaryActionsControl.focusReturnRef,
          })}
      renderMenu={(input) => {
        const row = (action: ItemSecondaryAction) => ({
          id: action.id,
          label: action.label,
          disabled: action.disabled,
          destructive: action.destructive,
          subtitle: typeof action.subtitle !== 'function' ? action.subtitle : input.open ? action.subtitle() : undefined,
        });
        const apart = input.actions.filter((action) => action.apart === true);
        return <ContextMenu
          open={input.open}
          onOpenChange={input.onOpenChange}
          trigger={input.trigger}
          triggerIcon="more"
          // A row's "…" is its quietest mark: the secondary ink at the small glyph, as core's row "⋯" draws it
          // (PRESETS-ACCEPT-1119 fix 5).
          triggerTextTone="secondary"
          triggerSize="small"
          triggerAccessibilityLabel={input.triggerAccessibilityLabel}
          testID={input.testID}
          disabled={input.disabled}
          triggerTabIndex={input.triggerTabIndex}
          focusReturnRef={input.focusReturnRef}
          {...(secondaryActionsSheet === undefined ? {} : { sheet: secondaryActionsSheet })}
          items={input.actions.filter((action) => action.apart !== true).map(row)}
          {...(apart.length === 0 ? {} : { groups: [{ id: 'apart', accessibilityLabel: apart[0]!.label, showLabel: false, items: apart.map(row) }] })}
          onSelect={input.onSelect}
        />;
      }}
    />
    </HappierRowActionsReveal>
  ) : null;
  return (
    <HappierListItem
      {...item}
      {...identifierContent}
      onContextMenu={secondaryActionsControl?.onContextMenu}
      accessory={accessory}
      overflow={overflow}
      accessoryHeld={secondaryActionsControl?.open === true}
      hasSecondaryActions={hasSecondaryActions}
      accessoryOutsidePressable={
        hasSecondaryActions || accessoryOutsidePressable === true
      }
      suppressListItemRole={suppressListItemRole}
    />
  );
}

/**
 * A row that opens in place (plugin tabs round 2, XP / PP): the disclosure owner shared with the
 * Collection peek and the host's `ExpandableItem`, with the host's motion. The body sits under the row's
 * text column; while open, the row lifts.
 */
const EXPANDED_BODY_GLYPH_COLUMN_PX = 20;
/** Where a catalog row's text starts, after its inset. */
const CATALOG_TEXT_COLUMN_PX = HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markBox + HAPPIER_COLLECTION_LIST_METRICS.catalogRow.markGap;
const CLOSED_FRAME_STYLE = { borderWidth: 0 } as const;

function ListItemExpansion(
  props: Readonly<{
    expanded: boolean;
    hasIcon: boolean;
    catalog: boolean;
    row: ReactElement;
    children: ReactNode;
    testID?: string;
  }>,
): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  const theme = usePluginTheme();
  const { reducedMotion } = useHappierUiAccessibility();
  const motion = host?.disclosureMotion ?? HAPPIER_INSTANT_DISCLOSURE_MOTION;
  // The body's text under the row's: both stand one plain-row inset inside the open frame.
  const bodyEdge = useContext(HappierBodyEdgeContext);
  const section = useHappierPageSection();
  const catalogSection = props.catalog ? section : null;
  const inset = catalogSection !== null
    ? catalogSection.rowInsetPx + (props.hasIcon ? CATALOG_TEXT_COLUMN_PX : 0)
    : resolveHappierPlainListTextInset(bodyEdge ? 0 : theme.spacing.medium) +
      (props.hasIcon ? EXPANDED_BODY_GLYPH_COLUMN_PX + theme.spacing.small : 0);
  // The frame takes a catalog row's reach into the margin, so the row and its body keep the section's edges inside it.
  const frameBleedPx = catalogSection?.rowBleedPx;
  const row = catalogSection === null ? props.row : (
    <HappierPageSectionContext.Provider value={{ ...catalogSection, rowBleedPx: undefined }}>{props.row}</HappierPageSectionContext.Provider>
  );
  // Rows in the body stand on the body's own edge, under the row's text.
  const body = <ListItemDisclosedBodyContext.Provider value>{props.children}</ListItemDisclosedBodyContext.Provider>;
  return (
    <View
      style={[
        frameBleedPx === undefined ? null : { marginHorizontal: -frameBleedPx },
        resolveHappierDisclosureFrameStyle({
          expanded: props.expanded,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.elevatedSurface,
        }),
        // Closed, the row is a plain row: no transparent rim that would set its text a pixel off its list's edge.
        props.expanded ? null : CLOSED_FRAME_STYLE,
      ]}
    >
      <HappierDisclosure
        expanded={props.expanded}
        onExpandedChange={noopExpandedChange}
        header={row}
        showDivider={false}
        reducedMotion={reducedMotion || host?.disclosureMotion === undefined}
        motion={motion}
        {...(props.testID === undefined
          ? {}
          : { testID: `${props.testID}:expanded` })}
      >
        <View
          style={{
            paddingLeft: inset,
            paddingRight: catalogSection?.rowInsetPx ?? theme.spacing.medium,
            paddingBottom: theme.spacing.medium,
          }}
        >
          {section === null ? body : (
            <HappierPageSectionContext.Provider value={{ ...section, rowInsetPx: 0, rowBleedPx: undefined }}>{body}</HappierPageSectionContext.Provider>
          )}
        </View>
      </HappierDisclosure>
    </View>
  );
}

function noopExpandedChange(): void {
  // The row's own press toggles `expanded`; the disclosure's header is the row itself.
}

function ListItem(props: ListItemProps): ReactElement {
  const { expanded, expandedContent, ...rowProps } = props;
  if (expandedContent === undefined) return <ListItemRow {...rowProps} />;
  const open = expanded === true;
  return (
    <ListItemExpansion
      expanded={open}
      hasIcon={rowProps.icon !== undefined && rowProps.icon !== null}
      catalog={rowProps.rowRole === 'catalogRow'}
      // The open frame parts the row from its neighbours; no rule runs between the row and its own body.
      row={<ListItemRow {...rowProps} {...(open ? { showDivider: false } : {})} accessibilityExpanded={open} />}
      {...(rowProps.testID === undefined ? {} : { testID: rowProps.testID })}
    >
      {expandedContent}
    </ListItemExpansion>
  );
}

function ListItemRow(props: ListItemProps): ReactElement {
  const translate = usePluginTranslation();
  const selection = useContext(ListItemSelectionContext);
  const operation = useContext(HappierRowOperationContext);
  const multiStore = useOptionalListMultiSelectionStore();
  const [secondaryActionsOpen, setSecondaryActionsOpen] = useState(false);
  const rowFocusRef = useRef<HappierFocusable | null>(null);
  const defaultSecondaryActionAccessibilityLabel = translate(
    LIST_MORE_ACTIONS_TRANSLATION_KEY,
    'More actions',
  );
  const { accessibilityLabelKey, accessibilityHintKey, showChevron, ...authorProps } = props;
  // In a `rovingFocus` List the row is a traversal stop, whether or not it has a press of its own.
  const listRoving = useListRowRoving();
  const theme = usePluginTheme();
  const canSelectRow = selection !== null && listItemOffersSelect(selection);
  const selectActionId = 'selection.select';
  // The row menu's Select is the only way a finger builds a set, so it follows the set: it adds this row to a live
  // selection (never replaces it) and offers Deselect for a row already chosen.
  const selectionRow = useListMultiSelectionRow(selection?.itemKey ?? '');
  const operations = selection !== null && operation !== null ? [operation, ...(operation.additionalOperations ?? [])] : [];
  const operationActions = operations.map(({ id, label, disabled }) => ({ id, label, disabled }));
  const rowProps = operationActions.length === 0 ? props : {
    ...props,
    secondaryActions: [...(props.secondaryActions ?? []), ...operationActions],
    onSecondaryAction: (id: string, selection?: PluginUiMenuSelection) => {
      const selected = operations.find(operation => operation.id === id);
      if (selected) selected.onSelect();
      else props.onSecondaryAction?.(id, selection);
    },
  };
  const resolvedProps = {
    ...authorProps,
    ...(showChevron === true && (props.accessory === undefined || props.accessory === null)
      // The navigation chevron stands in the small icon box in secondary ink, as core page rows draw theirs, not at
      // the 12 pt disclosure caret's size.
      ? { accessory: <HappierChevron direction="right" color={theme.colors.secondaryText} size={resolveHappierIconSize('small')} /> }
      : {}),
    secondaryActions: rowProps.secondaryActions,
    onSecondaryAction: rowProps.onSecondaryAction,
    accessibilityLabel: resolveAuthorText(
      translate,
      props.accessibilityLabel,
      accessibilityLabelKey,
    ),
    accessibilityHint: resolveAuthorText(
      translate,
      props.accessibilityHint,
      accessibilityHintKey,
    ),
    ...(canSelectRow
      ? {
          secondaryActions: rowProps.secondaryActions?.some(
            (action) => action.id === selectActionId,
          )
            ? rowProps.secondaryActions
            : [
                ...(rowProps.secondaryActions ?? []),
                {
                  id: selectActionId,
                  label: selectionRow.isSelected
                    ? translate('happier.plugin-ui.list.deselectItem', 'Deselect')
                    : translate('happier.plugin-ui.list.selectItems', 'Select'),
                },
              ],
          onSecondaryAction: (id: string, selectionContext?: PluginUiMenuSelection) => {
            if (id !== selectActionId) rowProps.onSecondaryAction?.(id, selectionContext);
            else if (selectionRow.isSelectionMode) multiStore?.toggle(selection.itemKey);
            else multiStore?.replaceWith(selection.itemKey);
          },
        }
      : {}),
  } as ListItemProps;
  const hasSecondaryActions =
    resolvedProps.secondaryActions !== undefined &&
    resolvedProps.secondaryActions.length > 0 &&
    resolvedProps.onSecondaryAction !== undefined;
  const secondaryActionsEnabled =
    resolveHappierItemBehavior({
      disabled: resolvedProps.disabled,
      busy: resolvedProps.busy,
      hasPrimaryAction: resolvedProps.onPress !== undefined,
      hasSecondaryActions,
    }).secondaryActionsEnabled &&
    resolvedProps.secondaryActions?.some(
      (action) => action.disabled !== true,
    ) === true;
  const openSecondaryActionsFromContext = useCallback(
    (event: unknown) => {
      if (!secondaryActionsEnabled) return;
      const candidate = event as Readonly<{
        preventDefault?: () => void;
        stopPropagation?: () => void;
      }>;
      candidate.preventDefault?.();
      candidate.stopPropagation?.();
      setSecondaryActionsOpen(true);
    },
    [secondaryActionsEnabled],
  );
  if (selection === null)
    return renderListItem(
      listRoving === null ? resolvedProps : { ...resolvedProps, rovingCollectionItem: listRoving },
      defaultSecondaryActionAccessibilityLabel,
    );
  // A grid row's controls are sibling cells by contract. Keeping this at the
  // collection owner prevents an author from accidentally nesting an
  // interactive accessory (Button, toggle, overflow trigger) inside the
  // primary row Pressable merely because they omitted an advisory layout prop.
  // Passive accessories may live in their own cell as well; that structural
  // consistency is preferable to guessing whether an arbitrary ReactNode is
  // interactive.
  const gridResolvedProps =
    selection.accessibilityPattern === 'grid' &&
    resolvedProps.accessory !== undefined &&
    resolvedProps.accessory !== null
      ? { ...resolvedProps, accessoryOutsidePressable: true }
      : resolvedProps;
  const rovingCollectionItem: HappierRovingCollectionItem = {
    ...selection.roving,
    register: (target) => {
      rowFocusRef.current = target;
      selection.roving.register(target);
    },
    onKeyDown: (key, event) => {
      const modifiers = readHappierPointerModifiers(event);
      const keyboardEvent = event as Readonly<{ altKey?: boolean; repeat?: boolean }>;
      if (operation !== null && !operation.disabled && keyboardEvent.altKey && !modifiers.ctrlKey && !modifiers.metaKey && key.toLowerCase() === 'm') {
        if (keyboardEvent.repeat !== true) operation.onSelect();
        return true;
      }
      if (operation?.onKeyDown(key, event)) return true;
      const opensSecondaryActions =
        key === 'ContextMenu' ||
        (key === 'F10' && readHappierPointerModifiers(event).shiftKey);
      if (opensSecondaryActions && secondaryActionsEnabled) {
        setSecondaryActionsOpen(true);
        return true;
      }
      return selection.roving.onKeyDown(key, event);
    },
  };
  const collectionOnPress = selection.activatable
    ? (event?: HappierGestureResponderEvent) => {
        const disposition = selection.select(event);
        return disposition === 'open' ? props.onPress?.(event) : undefined;
      }
    : // A listbox has options rather than sibling action cells. Preserve a
      // structural disabled option there; a grid can render a stated row with no
      // invented primary control at all.
      selection.accessibilityPattern !== 'grid'
      ? () => undefined
      : undefined;
  return renderListItem(
    {
      ...gridResolvedProps,
      selected: selection.selected,
      ...(selection.accessibilityPattern !== 'grid' && !selection.activatable
        ? { disabled: true }
        : {}),
      accessibilityRole:
        selection.accessibilityPattern === 'grid'
          ? 'button'
          : selection.accessibilityPattern === 'radiogroup'
            ? 'radio'
            : 'option',
      ...(selection.unavailableReason
        ? { accessibilityHint: selection.unavailableReason }
        : {}),
      accessibilityPositionInSet:
        selection.accessibilityPattern === 'grid'
          ? undefined
          : selection.positionInSet,
      accessibilitySetSize:
        selection.accessibilityPattern === 'grid'
          ? undefined
          : selection.setSize,
      accessibilityRowIndex:
        selection.accessibilityPattern === 'grid'
          ? selection.rowIndex + 1
          : undefined,
      accessibilityRowCount:
        selection.accessibilityPattern === 'grid'
          ? selection.rowCount
          : undefined,
      ...(selection.activatable ? { rovingCollectionItem } : {}),
      ...(collectionOnPress === undefined
        ? {}
        : { onPress: collectionOnPress }),
    },
    defaultSecondaryActionAccessibilityLabel,
    true,
    {
      open: secondaryActionsOpen,
      onOpenChange: setSecondaryActionsOpen,
      focusReturnRef: rowFocusRef,
      onContextMenu: openSecondaryActionsFromContext,
    },
  );
}

/** Standalone semantic row; identical owner and behavior to `List.Item`. */
export function Item(props: ListItemProps): ReactElement {
  return <ListItem {...props} />;
}

export type ItemGroupProps = Readonly<{
  children?: ReactNode;
  /**
   * The section's sentence-case title. A titled group is a page section: its
   * title and description sit above one hairline sheet whose rows are divided
   * by full-width hairlines, exactly like Happier's own settings sections.
   */
  title?: string;
  /** A key from this plugin's declared translation bundle; `title` is its fallback. */
  titleKey?: string;
  /** How many the section holds, quiet beside its title ("Needs you 2"). */
  count?: number;
  /**
   * What this section is about, read before its rows (never a footer under them). A string (or
   * `descriptionKey`) is localized text; rich content, such as a localized sentence around an
   * `InlineCode`, is set in the same description text.
   */
  description?: ReactNode;
  /** A key from this plugin's declared translation bundle; a string `description` is its fallback. */
  descriptionKey?: string;
  /** One compact section-level action ("Add", "Check now"), aligned with the title. */
  action?: ReactNode;
  /**
   * Where `action` sits on a narrow column. `inline` (default) drops a labelled action beneath a
   * description; `trailing` keeps a quiet icon action (a "+", an ⓘ) at the title line's end.
   */
  actionLayout?: 'inline' | 'trailing';
  /**
   * `sheet` draws the rows on the section's sheet; `none` lays them on the page
   * with the same insets and no sheet (a section whose content is its own
   * surface). Omitted, a titled section draws the sheet and an untitled group
   * stays a semantic group with no chrome.
   */
  surface?: 'sheet' | 'none';
  accessibilityRole?: 'radiogroup';
  /** The group's accessible name; a titled section defaults to its title. */
  accessibilityLabel?: string;
  accessibilityLabelKey?: string;
  testID?: string;
  style?: HappierStyleProp;
}>;

/**
 * A group of rows. Given a title (or an explicit `surface`) it is a page
 * section drawn by the shared page-section owner Happier's settings use;
 * otherwise it is group semantics only (radio roving, an accessible name).
 */
export function ItemGroup(props: ItemGroupProps): ReactElement {
  const translate = usePluginTranslation();
  // On a popover or menu a section is not a page's: no section gap above it, no page sheet inset beside it.
  const floating = useHappierFloatingSurface();
  // Inside a host's section the section has already placed and spaced this one: no second gap above it.
  const inSection = useHappierSectionContent();
  const {
    accessibilityLabel,
    accessibilityLabelKey,
    title: titleText,
    titleKey,
    count,
    description: descriptionText,
    descriptionKey,
    action,
    actionLayout,
    surface,
    children,
    style,
    testID,
    ...rest
  } = props;
  const title = resolveAuthorText(translate, titleText, titleKey);
  // Text (and a key) keep the localization path; rich content is set in the description text.
  const richDescription =
    descriptionKey === undefined
    && descriptionText !== null && descriptionText !== undefined && descriptionText !== false
    && typeof descriptionText !== 'string';
  const description = richDescription
    ? <HappierPageSectionText role="sectionDescription">{descriptionText}</HappierPageSectionText>
    : resolveAuthorText(
      translate,
      typeof descriptionText === 'string' ? descriptionText : undefined,
      descriptionKey,
    );
  const resolvedAccessibilityLabel =
    resolveAuthorText(translate, accessibilityLabel, accessibilityLabelKey) ??
    title;
  const hasHeader =
    Boolean(title) ||
    Boolean(description) ||
    (action !== null && action !== undefined);
  const resolvedSurface = surface ?? (hasHeader ? 'sheet' : undefined);
  const takesDefaultSurface = surface === undefined && !floating;
  resolveHappierItemGroupConstraints({
    role: rest.accessibilityRole,
    accessibilityLabel: resolvedAccessibilityLabel,
    columns: 1,
    virtualized: false,
  });
  if (resolvedSurface === undefined) {
    return (
      <HappierItemGroup
        {...rest}
        testID={testID}
        style={style}
        accessibilityLabel={resolvedAccessibilityLabel}
      >
        {children}
      </HappierItemGroup>
    );
  }
  return (
    <ItemGroupPageColumn testID={testID} style={style}>
      {hasHeader ? (
        <ItemGroupPageHeading takesDefaultSurface={takesDefaultSurface} title={title} {...(count === undefined ? {} : { count })} description={description} action={action} actionLayout={actionLayout} />
      ) : floating || inSection ? null : (
        // An untitled page section starts one section gap below what precedes it, like a titled one.
        <View style={{ height: HAPPIER_PAGE_METRICS.sectionGapPx }} />
      )}
      <HappierItemGroupBehavior
        accessibilityRole={rest.accessibilityRole}
        accessibilityLabel={resolvedAccessibilityLabel}
        selectableItemCount={Children.count(children)}
        renderContent={(rows) => (
          <ItemGroupPageSheet
            surface={resolvedSurface}
            takesDefaultSurface={takesDefaultSurface}
            accessibilityRole={rest.accessibilityRole}
            accessibilityLabel={resolvedAccessibilityLabel}
          >
            {/* The radio projection runs first, so the sheet divides the projected rows. */}
            {rows}
          </ItemGroupPageSheet>
        )}
      >
        {children}
      </HappierItemGroupBehavior>
    </ItemGroupPageColumn>
  );
}

type CollectionSemantics = Pick<CollectionVirtualizerRequest<unknown>,
  'accessibilityRole' | 'role' | 'rowCount' | 'multiSelectable' | 'nativeCollection' | 'accessibilityLabel'>;

/** The element a collection's rows stand in: its role, extent and name (`null` while its rows' own element holds them). */
function CollectionRowsElement({ semantics, testID, style, children }: Readonly<{
  semantics: CollectionSemantics | null;
  testID?: string;
  style?: HappierStyleProp;
  children: ReactNode;
}>): ReactElement {
  return (
    <View
      accessibilityRole={semantics?.accessibilityRole}
      // @ts-expect-error React Native's role union omits RNW's standard listbox role.
      role={semantics?.role}
      aria-rowcount={semantics?.rowCount}
      aria-multiselectable={semantics?.multiSelectable}
      accessibilityCollection={semantics?.nativeCollection}
      accessibilityLabel={semantics?.accessibilityLabel}
      testID={testID}
      style={style}
    >
      {children}
    </View>
  );
}

/**
 * A page section stands in its page's column: the scroll area that lays the page out in the host's column, or the
 * page's own pane when the page lays itself out there (a workbench beside its rail). It never caps itself to the
 * host's reading column, which left sections narrowed and centred beside a full-width page (DBW-UI-ACCEPT-1119).
 */
function ItemGroupPageColumn({ children, testID, style }: Readonly<{
  children: ReactNode;
  testID?: string;
  style?: HappierStyleProp;
}>): ReactElement {
  return <View testID={testID} style={style}>{children}</View>;
}

/** Whether a section lies flat: its author chose no surface, and the host's is flat (as the app's own sections read it). */
function useFlatPageSection(takesDefaultSurface: boolean | undefined): boolean {
  return useContext(HappierPageSectionDefaultSurfaceContext) === 'flat' && takesDefaultSurface === true;
}

function ItemGroupPageHeading({ takesDefaultSurface, ...props }: Readonly<{
  title?: string;
  count?: number | string;
  description?: ReactNode;
  action?: ReactNode;
  actionLayout?: 'inline' | 'trailing';
  takesDefaultSurface?: boolean;
}>): ReactElement {
  const theme = usePluginTheme();
  const palette = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const ruleColor = useFlatPageSection(takesDefaultSurface) ? palette.sheetBorder : undefined;
  const inSection = useHappierSectionContent();
  const pageInsetPx = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.sheetInsetPx + HAPPIER_PAGE_METRICS.headingOpticalInsetPx);
  // Inside a host's section the heading stands on that section's edge (its optical inset only) and keeps its own top
  // spacing, as the app's section does.
  return inSection
    ? <HappierPageSectionHeader {...props} ruleColor={ruleColor} insetPx={HAPPIER_PAGE_METRICS.headingOpticalInsetPx} />
    : <HappierPageSectionHeader {...props} ruleColor={ruleColor} insetPx={pageInsetPx} />;
}

function ItemGroupPageSheet({ children, surface, takesDefaultSurface, accessibilityRole, accessibilityLabel, rowDividers }: Readonly<{
  children: ReactNode;
  surface: 'sheet' | 'none';
  /** The author chose no surface: the section follows the host's, as the app's own sections do. */
  takesDefaultSurface?: boolean;
  accessibilityRole?: ItemGroupProps['accessibilityRole'];
  accessibilityLabel?: string;
  rowDividers?: boolean;
}>): ReactElement {
  const theme = usePluginTheme();
  const colors = useOptionalHappierUiPalette(theme) ?? resolveHappierUiPalette(theme);
  const floating = useHappierFloatingSurface();
  const inSection = useHappierSectionContent();
  const sheetInsetPx = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.sheetInsetPx);
  const flat = useFlatPageSection(takesDefaultSurface);
  // A flat section's rows start and end on its heading's edges; their fills reach into the margin.
  const rowReachPx = HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx - HAPPIER_PAGE_METRICS.headingOpticalInsetPx;
  const headingInsetPx = useHappierColumnEdgeRemainder(HAPPIER_PAGE_METRICS.sheetInsetPx + HAPPIER_PAGE_METRICS.headingOpticalInsetPx);
  const contained = floating || inSection;
  const insetPx = flat ? (contained ? -rowReachPx : headingInsetPx - HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx)
    : contained ? 0 : sheetInsetPx;
  // An open area (`none`) also holds words, cards and tables, which keep its edge: only its rows and lines reach out.
  const rowBleedPx = surface === 'none' && !floating ? rowReachPx : undefined;
  return (
    <View role={accessibilityRole ?? 'group'} accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel} aria-label={accessibilityLabel} style={{ marginHorizontal: insetPx, marginBottom: flat && !floating && !inSection ? HAPPIER_PAGE_METRICS.flatSectionEndGapPx : 0 }}>
      <HappierPageSheet surface={flat ? 'flat' : surface} colors={colors} rowDividers={rowDividers} rowBleedPx={rowBleedPx}>{children}</HappierPageSheet>
    </View>
  );
}

/**
 * A bounded compound collection API. Search/filter/selection state stays at
 * the virtualized List owner; each semantic `List.Item` delegates activation,
 * keyboard behavior, focus and pending state to the shared HappierPressable.
 */
export const List = Object.assign(ListRoot, {
  Section: ListSection,
  Item: ListItem,
  /**
   * The bulk action bar for the multi-selection capability. Placed in `footer`,
   * it reads the same store the rows do and renders only while a selection is
   * live.
   */
  SelectionActionBar: ListSelectionActionBar,
});
