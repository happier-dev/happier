import * as React from 'react';
import { useIsAppDestinationRootPath } from '@/components/appShell/destinations/useCompactAppDestinations';
import { Stack, usePathname } from '@/components/appShell/workspace/destinationRoute';
import { Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  CollectionFoldedSearchContext,
  formatHappierPageCount,
  HAPPIER_COLLECTION_LIST_METRICS,
  HappierPageCountLine,
  type HappierPageCountLineTextRender,
  type HappierPageCountPart,
  type HappierSearchDisclosure,
  SEARCH_FOCUS_KEY,
  useCollectionShortcut,
  useHappierSearchDisclosure,
} from '@happier-dev/plugin-ui/presentation';

import {
  usePublishPageCreateAction,
  type PageCreateAction,
} from '@/components/navigation/mobile/chrome/pageCreateAction';
import { COMPACT_SEARCH_FIELD_CLOSE_BUTTON_SIZE_PX, CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Text, type TextInput } from '@/components/ui/text/Text';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import {
  PageHeader,
  type PageHeaderProps,
} from '@/components/ui/layout/PageHeader';
import { NavigationLargeTitleProvider, NavigationPageTopTaken, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { NavigationHeaderActions } from '@/components/ui/layout/NavigationHeaderActions';
import {
  CollectionCreateButton,
  CollectionSearchToggle,
} from '@/components/ui/lists/collection/CollectionList';
import { useDeviceType } from '@/utils/platform/responsive';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

const LazyPhoneMainTabLine = retryableLazy(
  () => import('./PhoneMainTabLine').then((module) => ({ default: module.PhoneMainTabLine })),
);

export function PhoneMainScreenLine() {
  return (
    <React.Suspense fallback={null}>
      <LazyPhoneMainTabLine />
    </React.Suspense>
  );
}

/** Spaces supply their tab inset. The header seats the strip on the same gutter as a column. */
export function MainScreenHeaderStrip({ children }: Readonly<{ children: React.ReactNode }>) {
  return <View style={{
    marginStart: HAPPIER_COLLECTION_LIST_METRICS.rowInset - resolveItemGroupContentHorizontalInsetPx(),
  }}>{children}</View>;
}

/** The search a main screen keeps behind the magnifier on its title row, or stands open across its column. */
export type MainScreenSearch = Readonly<{
  value: string;
  onChangeText: (query: string) => void;
  placeholder: string;
  testID: string;
  /** Ends the field (a saved space's filter funnel, as the Sessions field ends with it). */
  trailing?: React.ReactNode;
  /** A field that hands its query on (Discover opens the Search page with it) rather than filtering in place. */
  onSubmitEditing?: () => void;
  /**
   * The field stands open across the top of the column, first under the head, with no magnifier and nothing to
   * close; Escape clears it. Only the Store's pages, which are search-first (owner 12-19, DESIGN.md Catalogs §2);
   * every other main page keeps its search behind the magnifier (ruling 11-13).
   */
  open?: boolean;
  /** Reuse the controller of the toolbar that can also open or close this field. */
  disclosure?: HappierSearchDisclosure;
}>;

export type MainScreenHeaderProps = Readonly<{
  testID?: string;
  title: string;
  /** The title as a control ("Artifacts ⌄", a saved space's "All workflows ⌄"): its scope and filters. */
  titleControl?: React.ReactNode;
  alwaysShowTitle?: boolean;
  /** The page's purpose: words, or a sentence that carries an inline link. */
  description?: PageHeaderProps['description'];
  details?: React.ReactNode;
  meta?: PageHeaderProps['meta'];
  /** The page's identity mark (`PageHeaderMarkIcon`) before the title; the purpose and facts start on the content edge. */
  leading?: React.ReactNode;
  /** Title-row controls after the magnifier, before the "+" (a "⋯"). */
  actions?: React.ReactNode;
  search?: MainScreenSearch | null;
  /** The page's create action: the title row's "+" and, on a phone, the bar's "+" beside the tabs. */
  create?: PageCreateAction | null;
  /**
   * Replaces the title row's "+" when there is more than one way to add (a menu whose trigger is a "+"); `null`
   * when `actions` already draws it. `create` still lends the bar its "+".
   */
  createTrigger?: React.ReactNode;
  /** What stands right under the title: a view switch, a saved space's strip, navigating chips. */
  band?: React.ReactNode;
  /**
   * The list's filter tokens, only while something is on: one quiet line under the search field it narrows (or under
   * the band while the field is closed), never above it (DESIGN.md "One filter pattern").
   */
  conditions?: React.ReactNode;
  /** The page's count line ("40 artifacts · 1 saved today"), last before the body: the owner's counts, one per part. */
  count?: readonly HappierPageCountPart[];
  /** The counts are still being read: the line keeps its place, empty, so nothing moves when they arrive. */
  countPending?: boolean;
  /** What the open search reports (its scope, "Search everything"), under the field. Never a count. */
  status?: React.ReactNode;
  /** A quiet action right after the count line's words (a Retry). Drawn only with the line. */
  countAction?: React.ReactNode;
  /** A control at the count line's end (a phone's view switch). Drawn only with the line, so it never takes a row alone. */
  countTrailing?: React.ReactNode;
}>;

/**
 * A main screen's head (owner 11-10/11-11): on a phone, the Home line above it; the title (or the title as its scope control), then on the same row
 * the magnifier that opens the search field and the "+" that runs the page's create action; the bar's "+" runs
 * the same action on a phone. What the title scopes (chips, a view switch, a count) sits right under it. The one
 * owner every main screen that is a page draws; a column-headed list draws the Collection's own header.
 */
export const MainScreenHeader = React.memo(function MainScreenHeader(
  props: MainScreenHeaderProps,
) {
  const phone = useDeviceType() === 'phone';
  // A main screen (a rail destination's own route) has no bar above it on a phone: the tab bar is its way around and
  // this head is its title row. A page pushed over it keeps its bar and Back.
  const mainScreen = useIsAppDestinationRootPath(usePathname());
  // A page pushed on a phone keeps that bar (Back, Side Chat). Its title keeps the magnifier alone: the page's other
  // controls and its "+" fold into the bar's one "⋯" as rows in their own words, as every phone page's actions do
  // (lab board-phone: the title with search alone). A "+" that opens an add menu stays at the bar's trailing edge.
  const barShown = useNavigationTitleChromeShowsTitle();
  const foldsIntoBar = phone && !mainScreen && barShown;
  const create = props.create ?? null;
  usePublishPageCreateAction(create);
  const search = props.search ?? null;
  const localSearchState = useMainScreenSearch(search?.disclosure === undefined ? search : null);
  const searchState = search?.disclosure ?? localSearchState;
  const standingOpen = search?.open === true;
  const searchOpen = standingOpen || searchState.open;
  const headRef = React.useRef<View>(null);
  const searchInputRef = React.useRef<React.ElementRef<typeof TextInput>>(null);
  // A search-first page puts the cursor in its field on `/` (DESIGN.md Catalogs §2).
  useCollectionShortcut(SEARCH_FOCUS_KEY, standingOpen, () => searchInputRef.current, () => {
    searchInputRef.current?.focus();
    return searchInputRef.current !== null;
  });
  const revealSearch = searchState.reveal;
  const foldedSearch = React.useMemo(() => ({ listRef: headRef, reveal: revealSearch }), [revealSearch]);
  // The funnel that ends the field draws the list's one filter menu, so it stays mounted behind closed search: Filter in
  // the title's menu opens it from there. On the web the whole field waits folded (F reveals it). A native field takes
  // the keyboard as it mounts, so it waits for the magnifier and only its funnel is retained.
  const retainSearchAction = search?.trailing != null;
  const retainSearchField = retainSearchAction && Platform.OS === 'web';
  const columnMaxWidth = useLayoutMaxWidth();
  // The count line's one owner (shared with a plugin page header's `count`) formats, draws and reserves it.
  const hasCount = props.countPending === true || (props.count !== undefined && formatHappierPageCount(props.count) !== null);
  const countLine = hasCount ? (
    <HappierPageCountLine parts={props.count ?? NO_COUNT} {...(props.countPending === true ? { pending: true } : {})}
      {...(props.testID === undefined ? {} : { testID: `${props.testID}:count` })} renderText={renderCountText} />
  ) : null;
  const createControl =
    props.createTrigger !== undefined
      ? props.createTrigger
      : create
        ? <CollectionCreateButton create={create} />
        : null;
  const searchToggle = search && !standingOpen ? (
    <CollectionSearchToggle
      testID={`${search.testID}:toggle`}
      controlRef={searchState.toggleRef}
      open={searchState.open}
      onPress={searchState.toggle}
      accessibilityLabel={search.placeholder}
    />
  ) : null;
  // Built only when the page's own controls or create change, so the bar is not re-published on every keystroke.
  const { actions, createTrigger } = props;
  const barActions = React.useMemo(() => {
    const foldedCreate = foldsIntoBar && createTrigger === undefined && create ? <CollectionCreateButton create={create} /> : null;
    return foldsIntoBar && (actions != null || foldedCreate !== null) ? <>{actions}{foldedCreate}</> : null;
  }, [actions, create, createTrigger, foldsIntoBar]);
  const barTrailing = foldsIntoBar && props.createTrigger != null ? props.createTrigger : null;
  const pageActions = foldsIntoBar ? searchToggle ?? undefined
    : props.actions != null || search !== null || createControl !== null
      ? <>{searchToggle}{props.actions}{createControl}</> : undefined;
  const showUnderBand = props.band != null || (search !== null && searchOpen)
    || props.conditions != null || props.status != null || hasCount;
  const searchField = search && (searchOpen || retainSearchField) ? (
    <CompactSearchField
      testID={search.testID}
      inputRef={searchInputRef}
      value={search.value}
      onChangeText={search.onChangeText}
      placeholder={search.placeholder}
      autoFocus={!standingOpen && searchState.focusOnOpen}
      onKeyPress={searchState.onKeyPress}
      onBlur={standingOpen ? undefined : (event) => searchState.onBlur(event, headRef.current)}
      {...(search.onSubmitEditing === undefined ? {} : { onSubmitEditing: search.onSubmitEditing })}
      // The field ends with what narrows it (a funnel), then its close (My work's field, owner 11-11). A field that
      // stands open has nothing to close: empty, it says the key that reaches it, as a Collection's field does; with
      // a query the shared field offers to clear it instead.
      trailing={standingOpen ? search.value.length > 0 ? search.trailing : (
        <>
          <KeyboardShortcutHint label={SEARCH_FOCUS_KEY} testID={`${search.testID}:shortcut`} />
          {search.trailing}
        </>
      ) : (
        <>
          {search.trailing}
          <IconButton
            testID={`${search.testID}:close`}
            accessibilityLabel={t('sessionsList.closeSearch')}
            variant="plain"
            size={COMPACT_SEARCH_FIELD_CLOSE_BUTTON_SIZE_PX}
            iconSize={ICON_SIZE.xs}
            iconName="x"
            onPress={searchState.close}
          />
        </>
      )}
    />
  ) : null;
  return (
    // One piece: a host that spaces its header's pieces (a Collection's header stack) never splits the title from
    // the chips under it, so the band stands at the same step under the title on every main screen.
    <View ref={headRef} style={styles.head}>
      {phone && mainScreen ? <Stack.Screen options={MAIN_SCREEN_BAR} /> : null}
      {/* Every phone main screen opens on the same line: the Home it is on, Activity and the avatar (F2, owner Q4). */}
      {phone && mainScreen ? <PhoneMainScreenLine /> : null}
      <NavigationPageTopTaken taken={phone && mainScreen}>
      <NavigationLargeTitleProvider largeTitle={phone}>
        <PageHeader
          {...(props.testID === undefined ? {} : { testID: props.testID })}
          title={props.title}
          {...(props.titleControl == null
            ? {}
            : { titleControl: props.titleControl })}
          {...(props.alwaysShowTitle ? { alwaysShowTitle: true } : {})}
          {...(props.description === undefined
            ? {}
            : { description: props.description })}
          {...(props.details == null ? {} : { details: props.details })}
          {...(props.meta === undefined ? {} : { meta: props.meta })}
          {...(props.leading == null ? {} : { leading: props.leading, markSpan: 'title' as const })}
          actionsPlacement="page"
          // The controls hang from the title's line; the description takes the page's whole width beneath (F2).
          actionsLayout="hang"
          actions={pageActions}
        />
        {barActions !== null || barTrailing !== null ? (
          <NavigationHeaderActions primary={null} actions={barActions ?? undefined} trailing={barTrailing ?? undefined} />
        ) : null}
      </NavigationLargeTitleProvider>
      </NavigationPageTopTaken>
      {showUnderBand || retainSearchField ? (
        // The sheets' measure (capped and centred like `ItemGroup`), so the rows stand on the cards' edge at any width.
        <View style={[styles.underBand, !showUnderBand && { display: 'none' }]}>
          <View style={[styles.under, { maxWidth: columnMaxWidth, paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() }]}>
          {standingOpen ? searchField : null}
          {props.band}
          {standingOpen ? null : retainSearchField ? (
            <CollectionFoldedSearchContext.Provider value={searchOpen ? null : foldedSearch}>
              <View style={{ display: searchOpen ? 'contents' : 'none' }}>{searchField}</View>
            </CollectionFoldedSearchContext.Provider>
          ) : searchField}
          {props.conditions}
          {props.status}
          {countLine === null ? null : props.countTrailing == null && props.countAction == null
            ? <View style={styles.countLineText}>{countLine}</View> : (
            <View style={styles.countLine} {...(props.testID === undefined ? {} : { testID: `${props.testID}:countLine` })}>
              <View style={styles.countLineText}>{countLine}</View>
              {props.countAction}
              {/* The end control stands at the line's end whatever the words' length. */}
              {props.countTrailing == null ? null : <View style={styles.countLineEnd}>{props.countTrailing}</View>}
            </View>
          )}
          </View>
        </View>
      ) : null}
      {retainSearchAction && !retainSearchField && !searchOpen ? (
        <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          style={styles.retainedSearchAction}>{search?.trailing}</View>
      ) : null}
    </View>
  );
});

/**
 * The magnifier's field: the one search-behind-a-magnifier rule (`useHappierSearchDisclosure`), shared with a plugin
 * collection page's large title. Only an explicit open focuses, so a retained query restoring the page does not steal
 * focus.
 */
export function useMainScreenSearch(search: MainScreenSearch | null): HappierSearchDisclosure {
  const onChangeText = search?.onChangeText;
  const clear = React.useCallback(() => onChangeText?.(''), [onChangeText]);
  return useHappierSearchDisclosure(search?.value ?? '', onChangeText === undefined ? undefined : clear);
}

const MAIN_SCREEN_BAR = Object.freeze({ headerShown: false });
const NO_COUNT: readonly string[] = Object.freeze([]);
// Core's own text owner draws the shared count line's words (its type scale and font scaling).
// A part that needs the person speaks in its state's ink, as Monitoring's glance counts do.
const renderCountText: HappierPageCountLineTextRender = (input) => input.tone ? (
  <Text style={input.tone === 'danger' ? styles.countDanger : styles.countWarning}>{input.text}</Text>
) : (
  <Text testID={input.testID} variant="meta" numberOfLines={1} style={styles.count}>{input.text}</Text>
);

const styles = StyleSheet.create((theme) => ({
  head: {
    alignSelf: 'stretch',
  },
  // Right under the title (owner 11-11), on the sheets' edge: the header's own bottom padding is the gap above; the
  // band, the open field and the count line sit one small step apart. The band adds nothing under itself: the pause
  // above the page's first group is the group pause, as between groups (DESIGN.md "Shell grid"; UI refinements
  // 21:29Z), so the chips sit on the title and the count line on what it counts.
  underBand: {
    alignSelf: 'stretch',
    alignItems: 'center',
  },
  // Out of the layout and unseen, yet measured: a wide native window hangs the menu from it (a phone opens a sheet).
  retainedSearchAction: {
    position: 'absolute',
    end: PAGE_LIST_METRICS.headingOpticalInsetPx,
    bottom: 0,
    opacity: 0,
  },
  count: {
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  countLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  // Words on the page stand under its title, a step in from the sheets and controls.
  countLineText: {
    flexShrink: 1,
    minWidth: 0,
    paddingLeft: PAGE_LIST_METRICS.headingOpticalInsetPx,
  },
  countLineEnd: {
    marginLeft: 'auto',
  },
  countDanger: {
    color: theme.colors.state.danger.textForeground,
  },
  countWarning: {
    color: theme.colors.state.warning.textForeground,
  },
  under: {
    width: '100%',
    // The controls under the purpose (tabs, chips, the open field, the count) are their own group: one step
    // from the purpose, wider than the title-to-purpose air (OWNER-UI-1115B A1).
    paddingTop: theme.space.s12,
    gap: theme.space.s8,
  },
}));
