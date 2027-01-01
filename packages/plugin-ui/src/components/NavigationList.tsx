import { useMemo, type ReactElement, type ReactNode } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { useOptionalPluginUiPresentationHost } from '../presentationHost/context.js';
import { ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';

import { useOptionalHappierUiAccessibility, useOptionalHappierUiTypography } from '../environment/context.js';
import {
  HAPPIER_COLLECTION_LIST_TEXT,
  HAPPIER_COLLECTION_LIST_METRICS,
  HappierCollectionList,
  HappierCollectionListGroupLabel,
  type HappierCollectionListHost,
  type HappierCollectionListTextRole,
} from '../presentation/collection/CollectionList.js';
import { useHappierListPanePushes } from '../presentation/collection/collectionLayout.js';
import { HappierChevron } from '../presentation/collection/DisclosureChevron.js';
import { HappierListItem } from '../presentation/collection/List.js';
import { MountedRowTraversalContext, useMountedRowTraversal, useMountedRowTraversalItem } from '../presentation/collection/mountedRowTraversal.js';
import { resolveHappierIconSize } from '../presentation/content/Icon.js';
import { HappierTextField } from '../presentation/form/Fields.js';
import { HAPPIER_SEARCH_FIELD_METRICS } from '../presentation/form/FieldBox.js';
import { resolveHappierPageTextStyle, resolveHappierTextStepStyle } from '../presentation/layout/pageText.js';
import type { HappierStyleProp } from '../presentation/portableTypes.js';
import { HappierIconLabelGrowthContext, useHappierRowTextGrowth } from '../presentation/text/hostFontScale.js';
import { HappierText } from '../presentation/text/Text.js';
import { Icon, PluginUiIconGlyph, type IconName } from './Icon.js';
import { usePluginTheme, usePluginTranslation } from './PluginUiProvider.js';
import { List, useListRowRoving } from './List.js';
import { resolveAuthorText } from './resolveAuthorText.js';

export type NavigationListSearchProps = Readonly<{
  value: string;
  onValueChange: (value: string) => void;
  /** Visible placeholder and assistive-technology name of the field. */
  label: string;
  testID?: string;
}>;

/**
 * A state a row or a group speaks for — only a state, never activity. `attention` draws the warning
 * glyph, `paused` the pause glyph; `label` says it in words (a row's accessible name, a group's
 * visible text).
 */
export type NavigationListStatus = Readonly<{
  kind: 'attention' | 'paused';
  label: string;
}>;

/** The column's one way out, pinned under its rows (the settings of what it lists). */
export type NavigationListFooter = Readonly<{
  title: string;
  icon: IconName;
  onPress: () => unknown;
  testID?: string;
}>;

export type NavigationListProps<Item = unknown> = Readonly<{
  /** The column's title, beside its count. */
  title?: string;
  /**
   * The column is named by one thing rather than titled (a database: its name, facts and access): that identity
   * stands in the title's place, on the header's edge, with the header action beside it.
   */
  titleControl?: ReactNode;
  titleKey?: string;
  /** A quiet, tabular count beside the title; omit it while unknown. */
  count?: number | null;
  /** The column's one header action (an `IconButton` "+", or a menu). */
  headerAction?: ReactNode;
  /**
   * A search field under the header. Pass it only once the list is long enough to need it; the
   * author filters its own rows (no results is one quiet row, and only for a real query).
   */
  search?: NavigationListSearchProps | null;
  /** A row pinned under the scrolling rows, above a hairline. */
  footer?: NavigationListFooter;
  testID?: string;
}> & (Readonly<{
  /** Dynamic rows are mounted by the shared Collection virtualizer, never eagerly mapped. */
  items: readonly Item[];
  keyForItem: (item: Item, index: number) => string;
  renderItem: (item: Item, index: number) => ReactNode;
  /**
   * The rows take one web Tab stop and arrow-key focus through the whole list, mounted or not. Entries that render
   * a `NavigationList.Group` label instead of a row answer false, so the keys pass over them.
   */
  isItemRow?: (item: Item, index: number) => boolean;
  /** Loading, empty or unavailable content when there are no rows. */
  empty?: ReactNode;
  children?: never;
  rovingFocus?: never;
}> | Readonly<{
  /** A small, fixed set of navigation destinations. */
  children?: ReactNode;
  /** One web Tab stop for the rows and group disclosures, with arrow-key focus between them. */
  rovingFocus?: boolean;
  items?: never;
  keyForItem?: never;
  renderItem?: never;
  isItemRow?: never;
  empty?: never;
}>);

export type NavigationListGroupProps = Readonly<{
  /** What the rows share, as a quiet sentence-case label. */
  title?: string;
  titleKey?: string;
  count?: number;
  /** An inset section in the page body uses page heading typography and shows its count at rest. */
  presentation?: 'list' | 'section';
  /** The first group directly under the header sits closer to it. */
  first?: boolean;
  /** An identity mark before the title (a brand mark the rows share). */
  mark?: ReactNode;
  /** A state that concerns every row of the group, said once here instead of on each row. */
  status?: NavigationListStatus;
  /**
   * The group folds its rows (a schema's tables): its label is a disclosure whose caret turns with the state, and the
   * caller mounts the rows only while it is open. Omitted, the label is a plain heading.
   */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** A quiet fact after the title on the label's line (the machine a group's rows run on). */
  detail?: string;
  /**
   * The end of that fact that tells same-named groups apart (a machine's short id, "Offline"): it stays whole while a
   * narrow label shortens `detail` first, and follows it after a separator.
   */
  detailEnd?: string;
  /** What the group will hold, said under its label on the rows' text edge while it has no rows. */
  empty?: string;
  children?: ReactNode;
}>;

export type NavigationListRowProps = Readonly<{
  /** The same qualified page/location ordinary activation opens; the host supplies workspace gestures. */
  destination?: NavigationListDestination;
  title?: string;
  titleKey?: string;
  /** A glyph from the icon vocabulary, drawn in the rows' leading column in the quiet glyph colour. */
  icon?: IconName;
  /** An identity mark instead of a glyph (a brand mark, an avatar), in the same leading column. */
  mark?: ReactNode;
  /** A quiet value at the row's end (a count). */
  detail?: string;
  /** A quiet fact under the title, for words that would take the name's width at the row's end (a status, a version). */
  description?: string;
  /** The row the page currently shows: the plane's selected chip. */
  selected?: boolean;
  /** The row's own state, as a glyph at its end; its words join the row's accessible name. */
  status?: NavigationListStatus;
  onPress: () => unknown;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}>;

export type NavigationListDestination = Readonly<{
  destination: Parameters<PluginUiHostApi['openSurface']>[0];
  subPath?: string;
  /** The destination's immediate Back location when the host opens this row in a native window. */
  backLocation?: string;
}> | Readonly<{
  /** An existing host route; ordinary activation stays with the caller. */
  href: string;
}>;

const TEXT_COLOR_ROLE: Readonly<Record<HappierCollectionListTextRole, 'text' | 'secondaryText' | 'mutedText'>> = {
  title: 'text',
  count: 'mutedText',
  subtitle: 'secondaryText',
  groupTitle: 'secondaryText',
  subgroupTitle: 'secondaryText',
  groupHeading: 'text',
  groupCount: 'mutedText',
};

function NavigationListText(props: Readonly<{
  role: HappierCollectionListTextRole;
  numberOfLines?: number;
  accessibilityRole?: 'header';
  children: ReactNode;
  section?: boolean;
}>): ReactElement {
  const theme = usePluginTheme();
  const typography = useOptionalHappierUiTypography();
  const typeStyle = props.section
    ? { ...resolveHappierPageTextStyle('sectionTitle', typography), ...(props.role === 'groupCount' ? { fontWeight: '400' as const } : {}) }
    : resolveHappierTextStepStyle(HAPPIER_COLLECTION_LIST_TEXT[props.role], typography);
  return (
    <HappierText
      numberOfLines={props.numberOfLines}
      accessibilityRole={props.accessibilityRole}
      tabularNumbers={props.role === 'count' || props.role === 'groupCount'}
      style={{
        ...typeStyle,
        color: theme.colors[TEXT_COLOR_ROLE[props.role]],
        ...(props.role === 'groupTitle' || props.role === 'subgroupTitle' || props.role === 'groupHeading' || props.role === 'subtitle' ? { flexShrink: 1 } : null),
      }}
    >
      {props.children}
    </HappierText>
  );
}

function NavigationListScroller(props: Readonly<{ style: HappierStyleProp; children: ReactNode }>): ReactElement {
  return <ScrollView style={props.style as never} keyboardShouldPersistTaps="handled">{props.children}</ScrollView>;
}

function NavigationListSearchField(props: Readonly<{
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  testID?: string;
  style: HappierStyleProp;
}>): ReactElement {
  const theme = usePluginTheme();
  return (
    <View style={props.style as never}>
    <HappierTextField
      label={props.placeholder}
      appearance="search"
      placeholder={props.placeholder}
      value={props.value}
      onChangeText={props.onChangeText}
      autoCapitalize="none"
      autoCorrect={false}
      leading={<PluginUiIconGlyph name="search" size={HAPPIER_SEARCH_FIELD_METRICS.iconSizePx} tone="secondary" />}
      theme={theme}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    />
    </View>
  );
}

/**
 * The plugin realm's host primitives for the shared list anatomy. The list lies on the host's
 * plane — `surfaceStyle` is empty — so a plugin column can never paint a ground of its own.
 */
const NAVIGATION_LIST_HOST: HappierCollectionListHost = Object.freeze({
  Text: NavigationListText,
  Scroller: NavigationListScroller,
  SearchField: NavigationListSearchField,
  surfaceStyle: null,
  // A foldable group's caret, in the quiet glyph ink its rows' icons take.
  useGroupGlyphColor: useNavigationListGlyphColor,
});

const NAVIGATION_LIST_SECTION_HOST: HappierCollectionListHost = Object.freeze({
  ...NAVIGATION_LIST_HOST,
  Text: props => <NavigationListText {...props} section />,
});

function useNavigationListGlyphColor(): string {
  return usePluginTheme().colors.mutedText;
}

const virtualizedListStyle = { flex: 1, minHeight: 0 };
const groupEmptyStyle: ViewStyle = { paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset };
const virtualizedListContentStyle = { paddingBottom: HAPPIER_COLLECTION_LIST_METRICS.endSpacing };

function NavigationListTraversal({ children }: Readonly<{ children: ReactNode }>) {
  const traversal = useMountedRowTraversal();
  return <MountedRowTraversalContext.Provider value={traversal}>{children}</MountedRowTraversalContext.Provider>;
}

function NavigationListRoot<Item>(props: NavigationListProps<Item>): ReactElement {
  const translate = usePluginTranslation();
  const title = resolveAuthorText(translate, props.title, props.titleKey) ?? '';
  const titleGrowth = useHappierRowTextGrowth();
  // Dynamic rows mount in the List's window, so only the List can walk to a row it has not mounted.
  const isItemRow = props.isItemRow;
  const rovingFocus = useMemo(() => ({ isItemFocusable: isItemRow }), [isItemRow]);
  return (
    <HappierCollectionList
      host={NAVIGATION_LIST_HOST}
      {...(props.titleControl === undefined ? { title } : {
        // The identity's mark stands beside its name, so it grows with the text as the rows' icons do.
        titleControl: <HappierIconLabelGrowthContext.Provider value={titleGrowth}>{props.titleControl}</HappierIconLabelGrowthContext.Provider>,
      })}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      {...(props.count === undefined ? {} : { count: props.count })}
      {...(props.headerAction === undefined ? {} : { headerAction: props.headerAction })}
      search={props.search ? {
        value: props.search.value,
        onChangeText: props.search.onValueChange,
        placeholder: props.search.label,
        ...(props.search.testID === undefined ? {} : { testID: props.search.testID }),
      } : null}
      {...(props.footer === undefined ? {} : { footer: <NavigationListFootRow footer={props.footer} /> })}
      {...(props.items === undefined ? {} : {
        scrollContent: <List
          items={props.items}
          keyForItem={props.keyForItem}
          renderItem={props.renderItem}
          rovingFocus={rovingFocus}
          accessibilityLabel={title}
          density="flush"
          style={virtualizedListStyle}
          contentContainerStyle={virtualizedListContentStyle}
          empty={props.empty}
          {...(props.testID === undefined ? {} : { testID: `${props.testID}-rows` })}
        />,
      })}
    >
      {props.rovingFocus ? <NavigationListTraversal>{props.children}</NavigationListTraversal> : props.children}
    </HappierCollectionList>
  );
}

const STATUS_ICON: Readonly<Record<NavigationListStatus['kind'], Readonly<{ name: IconName; tone: 'warning' | 'muted' }>>> = {
  attention: { name: 'warning', tone: 'warning' },
  paused: { name: 'pause', tone: 'muted' },
};

const groupStatusStyle: ViewStyle = { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 };
const footStyle: ViewStyle = { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 6 };

function NavigationListGroupStatus(props: Readonly<{ status: NavigationListStatus }>): ReactElement {
  const theme = usePluginTheme();
  const typography = useOptionalHappierUiTypography();
  const icon = STATUS_ICON[props.status.kind];
  return (
    <View style={groupStatusStyle}>
      <Icon name={icon.name} size="small" tone={icon.tone} />
      <HappierText
        numberOfLines={1}
        style={{
          ...resolveHappierTextStepStyle(HAPPIER_COLLECTION_LIST_TEXT.groupCount, typography),
          color: props.status.kind === 'attention' ? theme.statusText?.attention ?? theme.colors.attention : theme.colors.mutedText,
        }}
      >
        {props.status.label}
      </HappierText>
    </View>
  );
}

function NavigationListFootRow(props: Readonly<{ footer: NavigationListFooter }>): ReactElement {
  const theme = usePluginTheme();
  return (
    <View style={[footStyle, { borderTopColor: theme.colors.divider }]}>
      <HappierListItem
        rowRole="item"
        title={props.footer.title}
        titleNumberOfLines={1}
        icon={<Icon name={props.footer.icon} tone="secondary" />}
        accessory={<HappierChevron direction="right" color={theme.colors.secondaryText} size={resolveHappierIconSize('small')} />}
        accessibilityRole="button"
        onPress={() => props.footer.onPress()}
        showDivider={false}
        {...(props.footer.testID === undefined ? {} : { testID: props.footer.testID })}
      />
    </View>
  );
}

function NavigationListGroup(props: NavigationListGroupProps): ReactElement {
  const translate = usePluginTranslation();
  const title = resolveAuthorText(translate, props.title, props.titleKey);
  const roving = useMountedRowTraversalItem(false);
  const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion ?? false;
  const theme = usePluginTheme();
  return (
    <>
      {title ? (
        <HappierCollectionListGroupLabel
          host={props.presentation === 'section' ? NAVIGATION_LIST_SECTION_HOST : NAVIGATION_LIST_HOST}
          title={title}
          {...(props.presentation === undefined ? {} : { presentation: props.presentation })}
          {...(props.count === undefined ? {} : { count: props.count })}
          {...(props.first === undefined ? {} : { first: props.first })}
          {...(props.mark === undefined ? {} : { mark: props.mark })}
          {...(props.detail === undefined ? {} : { detail: props.detail })}
          {...(props.detailEnd === undefined ? {} : { detailEnd: props.detailEnd })}
          {...(props.status === undefined ? {} : { trailing: <NavigationListGroupStatus status={props.status} /> })}
          {...(props.expanded === undefined || props.onExpandedChange === undefined ? {} : {
            disclosure: { expanded: props.expanded, onToggle: () => props.onExpandedChange?.(!props.expanded),
              ...(props.presentation === 'section' ? { reducedMotion } : {}),
              ...(roving === undefined ? {} : { roving }) },
          })}
        />
      ) : null}
      {props.empty === undefined ? null : (
        <View style={groupEmptyStyle}>
          <HappierText variant="meta" style={{ color: theme.colors.secondaryText }}>{props.empty}</HappierText>
        </View>
      )}
      {props.children}
    </>
  );
}

function NavigationListRow(props: NavigationListRowProps): ReactElement {
  const host = useOptionalPluginUiPresentationHost();
  const translate = usePluginTranslation();
  const theme = usePluginTheme();
  // The column is the whole page (a phone): the row pushes what it opens, so it ends with the chevron and nothing
  // stays selected under the page it opened (lab dbBrowse/tablesp, phone lists).
  const pushes = useHappierListPanePushes();
  const listRoving = useListRowRoving();
  const mountedRoving = useMountedRowTraversalItem(props.selected === true);
  const roving = listRoving ?? mountedRoving;
  const title = resolveAuthorText(translate, props.title, props.titleKey) ?? '';
  const status = props.status === undefined ? undefined : STATUS_ICON[props.status.kind];
  const accessibilityLabel = props.status === undefined
    ? props.accessibilityLabel
    : `${props.accessibilityLabel ?? title}, ${props.status.label}`;
  const row = (
    <HappierListItem
      // A column that is the whole page is a phone's collection page: its rows take that page's row pitch, the
      // described column row's, rather than the dense pointer column's (lab dbBrowse/tablesp).
      rowRole={pushes ? 'catalogRow' : 'item'}
      title={title}
      titleNumberOfLines={pushes && props.description !== undefined ? 2 : 1}
      icon={props.icon !== undefined ? <Icon name={props.icon} tone="secondary" /> : props.mark}
      detail={props.detail}
      {...(props.description === undefined ? {} : { subtitle: props.description, subtitleNumberOfLines: 1 })}
      {...(status !== undefined ? { accessory: <Icon name={status.name} size="small" tone={status.tone} /> }
        : pushes ? { accessory: <HappierChevron direction="right" color={theme.colors.secondaryText} size={resolveHappierIconSize('small')}
          {...(props.testID === undefined ? {} : { testID: `${props.testID}-chevron` })} /> }
          : {})}
      selected={props.selected === true && !pushes}
      accessibilityRole="button"
      onPress={() => props.onPress()}
      showDivider={false}
      {...(roving === undefined ? {} : { rovingCollectionItem: roving })}
      {...(props.disabled === undefined ? {} : { disabled: props.disabled })}
      {...(accessibilityLabel === undefined ? {} : { accessibilityLabel })}
      {...(props.testID === undefined ? {} : { testID: props.testID })}
    />
  );
  return <>{props.destination && !props.disabled && host?.renderDestinationRow
    ? host.renderDestinationRow({ ...props.destination, title, children: row }) : row}</>;
}

/**
 * A plugin's navigation column, drawn with the shell's own column anatomy (the Sessions, Projects,
 * Plugins and Settings columns): a title with a quiet count and one header action, search only
 * when the list is long, quiet group labels and flat rows with the plane's selected chip. The plane
 * behind it is the host's; a plugin cannot restyle the plane or the rows.
 *
 * ```tsx
 * <NavigationList title="Views" count={views.length} headerAction={<NewViewButton />}>
 *   {views.map((v) => (
 *     <NavigationList.Row key={v.id} title={v.name} selected={v.path === subPath}
 *       onPress={() => host.openSurface(PAGE, { subPath: v.path })} />
 *   ))}
 * </NavigationList>
 * ```
 */
export const NavigationList = Object.assign(NavigationListRoot, {
  Group: NavigationListGroup,
  Row: NavigationListRow,
});
