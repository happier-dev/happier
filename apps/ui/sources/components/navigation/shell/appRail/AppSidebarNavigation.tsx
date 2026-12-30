import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { HAPPIER_COLLECTION_LIST_METRICS, useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';

import {
  ColumnRow,
  ColumnRowGroup,
  useColumnRowHeight,
} from '@/components/appShell/destinations/ColumnDestinationRows';
import { isCompactAppDestinationInvokable } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { CompactAppDestinationBadge } from '@/components/appShell/destinations/CompactAppDestinationBadge';
import { CollectionShellColumnScope } from '@/components/ui/lists/collection/CollectionList';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import type { SidebarFooterPopoverTrigger } from '../sidebarFooter/SidebarFooterPopoverButton';

import {
  AppRailFooterItem,
  AppRailInboxRowSignal,
  AppRailItem,
  AppRailMore,
  describeUnavailableBuiltin,
  useAppRailBotNeighbors,
  useAppRailModel,
  useAppRailPlacement,
  useSeenAppRailBotIds,
  type AppRailModel,
  type AppRailTopItem,
} from './AppRail';
import { AppRailArrivals } from './AppRailArrivals';
import { AppShellThemeToggle } from './AppShellThemeToggle';
import { AppRailBotPin } from './AppRailBots';
import { AppRailSlot } from './AppRailSlot';
import { AppRailHoverScope } from './AppShellPeek';
import { APP_RAIL_ICON_GLYPH_SIZE_PX, APP_RAIL_ITEM_SIZE_PX, APP_RAIL_ITEM_SLOT_PX } from './appRailMetrics';
import { isActiveAppRailItem, type AppRailEntry, type AppRailPlacementItem } from './appRailModel';
import {
  AppRailPopoverSideContext,
  type AppRailPopoverSide,
} from './appRailPopoverSide';
import type { NavigationPresentation } from '@/sync/domains/settings/registry/local/localSettingDefinitions.layout';

/** The navigation column's two presentations of the app's destinations (owner 2026-12-10). */
export type SidebarNavigationPresentation = Exclude<
  NavigationPresentation,
  'rail'
>;

/**
 * The one model handed from the column's top (which mounts it) to its foot. The column's body stands between the two,
 * so neither can wrap it without remounting the open column when the presentation changes; the foot reads the
 * top's model here instead of mounting a second one.
 */
export type AppSidebarNavigationModelStore = Readonly<{
  get: () => AppRailModel | null;
  set: (model: AppRailModel | null) => void;
  subscribe: (listener: () => void) => () => void;
}>;

export function createAppSidebarNavigationModelStore(): AppSidebarNavigationModelStore {
  let model: AppRailModel | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => model,
    set: (next) => {
      if (Object.is(model, next)) return;
      model = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The column's top: mounts the one navigation model (`useAppRailModel`) for the column's presentations, draws the
 * destinations as rows above the column's own content (`sidebarTop`) and keeps the rail's arrival notices.
 */
export const AppSidebarNavigation = React.memo(function AppSidebarNavigation(
  props: Readonly<{
    presentation: SidebarNavigationPresentation;
    store: AppSidebarNavigationModelStore;
    /**
     * `false` while the open column draws the destination rows in its own scroll (`AppSidebarNavigationTop`, claimed
     * through the column's lead): they scroll away above its title there (owner 2026-12-10).
     */
    drawsTop?: boolean;
  }>,
) {
  const model = useAppRailModel();
  const { store } = props;
  React.useLayoutEffect(() => {
    store.set(model);
  }, [model, store]);
  React.useLayoutEffect(
    () => () => {
      store.set(null);
    },
    [store],
  );
  return (
    <>
      {props.presentation === 'sidebarTop' && props.drawsTop !== false ? (
        <AppSidebarNavigationPart
          model={model}
          presentation="sidebarTop"
          part="top"
        />
      ) : null}
      <AppRailArrivals
        scope={model.scope}
        arrived={model.arrived}
        preferences={model.preferences}
        titles={model.arrivalTitles}
      />
    </>
  );
});

/** The column's foot: the account controls (`sidebarTop`) or every destination as one row of icons (`sidebarBottom`). */
export const AppSidebarNavigationFoot = React.memo(
  function AppSidebarNavigationFoot(
    props: Readonly<{
      presentation: SidebarNavigationPresentation;
      store: AppSidebarNavigationModelStore;
    }>,
  ) {
    const { store } = props;
    const model = React.useSyncExternalStore(
      store.subscribe,
      store.get,
      store.get,
    );
    if (!model) return null;
    return (
      <AppSidebarNavigationPart
        model={model}
        presentation={props.presentation}
        part="bottom"
      />
    );
  },
);

/**
 * The destination rows (`sidebarTop`) drawn by the open column above its title, from the model the column's top mounted:
 * moving them into a column's scroll never mounts a second model.
 */
export const AppSidebarNavigationTop = React.memo(function AppSidebarNavigationTop(
  props: Readonly<{ store: AppSidebarNavigationModelStore }>,
) {
  const { store } = props;
  const model = React.useSyncExternalStore(store.subscribe, store.get, store.get);
  if (!model) return null;
  return <AppSidebarNavigationPart model={model} presentation="sidebarTop" part="top" />;
});

/** Rows open their menus below them; the foot's icons open theirs above. */
const SIDE_BY_PART: Readonly<Record<'top' | 'bottom', AppRailPopoverSide>> = {
  top: 'bottom',
  bottom: 'top',
};

/**
 * One part of the column's navigation, drawn from the rail's own placement (`useAppRailPlacement`) and the rail's own
 * controls: the same entries, order, More, badges and open entry in every presentation. Only the length differs: the
 * rows at the top take every pinned entry (`null`, unmeasured), the foot's row measures its width.
 */
const AppSidebarNavigationPart = React.memo(function AppSidebarNavigationPart(
  props: Readonly<{
    model: AppRailModel;
    presentation: SidebarNavigationPresentation;
    part: 'top' | 'bottom';
  }>,
) {
  const styles = stylesheet;
  const { model, presentation, part } = props;
  const { entries, activeId, open, customize } = model;
  const measured = presentation === 'sidebarBottom';
  const [availableWidth, setAvailableWidth] = React.useState<number | null>(
    null,
  );
  const onLayout = React.useCallback((event: LayoutChangeEvent) => {
    const width = Math.max(
      0,
      event.nativeEvent.layout.width - 2 * FOOT_PADDING_HORIZONTAL_PX,
    );
    setAvailableWidth((current) => (current === width ? current : width));
  }, []);
  const {
    fitted,
    shownTop,
    shownBottom,
    overflow,
    overflowBotSlots,
    overflowBots,
  } = useAppRailPlacement(entries, model.items, model.preferences, {
    availableSize: measured ? availableWidth : null,
    itemSize: APP_RAIL_ITEM_SLOT_PX,
    separatorSize: 0,
  });
  const botNeighbors = useAppRailBotNeighbors(entries.bots);
  const seenBotIds = useSeenAppRailBotIds(entries.bots);
  const renderFooter = React.useCallback(
    (item: AppRailPlacementItem, trigger?: SidebarFooterPopoverTrigger) => (
      <AppRailFooterItem
        item={item}
        renderTrigger={trigger}
        activeId={activeId}
        onOpen={open}
      />
    ),
    [activeId, open],
  );
  const rowHeight = useColumnRowHeight();
  const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
  if (model.waitingForPlacement) return null;
  // As rows, the Bots pinned to the rail stand in More beside the overflow ones: a strip of faces between the rows
  // reads as noise in a text column (owner, 2026-12-10). The foot keeps them as icons, like the rail.
  const rowBots =
    part === 'top'
      ? [
          ...shownTop.flatMap((item) =>
            item.kind === 'botPin' && item.bot.session !== null ? [item.bot] : [],
          ),
          ...overflowBots,
        ]
      : overflowBots;
  const showMore =
    overflow.length > 0 ||
    overflowBotSlots.length > 0 ||
    rowBots.length > 0 ||
    (fitted.shown.length === 0 && model.items.length > 0);
  const more = (trigger: 'icon' | 'row') =>
    showMore ? (
      <AppRailMore
        key="more"
        entries={overflow}
        bots={rowBots}
        botNeighbors={botNeighbors}
        active={overflow.some(item => isActiveAppRailItem(item, activeId))}
        onOpen={open}
        onCustomize={customize}
        renderFooter={renderFooter}
        trigger={trigger}
      />
    ) : null;
  const botPin = (item: Extract<AppRailTopItem, { kind: 'botPin' }>) =>
    item.bot.session === null ? (
      <AppRailSlot key={item.id}>{null}</AppRailSlot>
    ) : (
      <AppRailBotPin
        key={item.id}
        bot={item.bot}
        previousBotSessionId={botNeighbors.get(item.id)?.previous}
        nextBotSessionId={botNeighbors.get(item.id)?.next}
        animateEntry={seenBotIds !== null && !seenBotIds.has(item.id)}
      />
    );
  const icon = (item: AppRailTopItem | AppRailPlacementItem) =>
    item.kind === 'botPin' ? (
      botPin(item)
    ) : item.kind === 'destination' ? (
      <AppRailItem
        key={item.id}
        entry={item.entry}
        active={activeId === item.id}
        onOpen={open}
        onCustomize={customize}
      />
    ) : (
      <React.Fragment key={item.id}>{renderFooter(item)}</React.Fragment>
    );
  // Across the foot the rail's slots stand one rail step apart, the rail's vertical rhythm laid on its side: each
  // rail-wide slot centres in a step-wide box, so only the slots' empty sides overlap.
  const footSlot = (item: AppRailTopItem | AppRailPlacementItem) => (
    <View key={item.id} style={styles.footSlot}>
      {icon(item)}
    </View>
  );
  const contextMenu =
    Platform.OS === 'web'
      ? {
          onContextMenu: (event: { preventDefault: () => void }) => {
            event.preventDefault();
            customize();
          },
        }
      : null;

  // The column's foot reads: you, then the controls, then Theme, then Settings (design lab `shell-top-1212`).
  const accountItem =
    presentation === 'sidebarTop'
      ? shownBottom.find((item) => item.id === 'app-rail-account')
      : undefined;
  const settingsItem = shownBottom.find(
    (item) => item.kind === 'destination' && item.id === 'settings',
  );
  const footControls = shownBottom.filter(
    (item) => item !== accountItem && item !== settingsItem,
  );
  let content: React.ReactNode;
  if (part === 'top') {
    // Rows in the rail's order; the pinned Bots are in More.
    const nodes = shownTop.flatMap((item) =>
      item.kind === 'destination'
        ? [
            <AppSidebarDestinationRow
              key={item.id}
              entry={item.entry}
              active={activeId === item.id}
              onOpen={open}
              onCustomize={customize}
              rowHeight={rowHeight}
            />,
          ]
        : [],
    );
    content = (
      <View testID="app-sidebar-nav" {...{ dataSet: themeSurfaceDataSet('navigation', 'root', 'default') }} style={styles.top} {...contextMenu}>
        <View {...{ dataSet: themeSurfaceDataSet('navigation', 'destinations', 'default') }}>
          <CollectionShellColumnScope>
            <ColumnRowGroup>
              {nodes}
              {more('row')}
            </ColumnRowGroup>
          </CollectionShellColumnScope>
        </View>
      </View>
    );
  } else {
    content = (
      <View
        testID="app-sidebar-nav-foot"
        {...{ dataSet: themeSurfaceDataSet('sidebar', 'footer', 'default') }}
        style={[styles.foot, presentation === 'sidebarTop' ? styles.footPlain : null,
          themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'sidebar', part: 'footer' } : undefined)]}
        onLayout={measured ? onLayout : undefined}
        {...contextMenu}
      >
        {presentation === 'sidebarBottom' ? (
          <>
            {shownTop.map(footSlot)}
            {showMore ? (
              <View key="more" style={styles.footSlot}>
                {more('icon')}
              </View>
            ) : null}
            <View style={styles.spacer} />
          </>
        ) : accountItem ? (
          <>
            <AppRailFooterItem item={accountItem} activeId={activeId} onOpen={open} showAccountName />
            <View style={styles.spacer} />
          </>
        ) : null}
        {footControls.map(footSlot)}
        <View key="theme" style={styles.footSlot}>
          <AppShellThemeToggle
            buttonSize={APP_RAIL_ITEM_SIZE_PX}
            glyphSize={APP_RAIL_ICON_GLYPH_SIZE_PX}
            interactiveTargetGapPx={0}
            placement="top"
          />
        </View>
        {settingsItem ? footSlot(settingsItem) : null}
      </View>
    );
  }
  return (
    <AppRailPopoverSideContext.Provider value={SIDE_BY_PART[part]}>
      <AppRailHoverScope>{content}</AppRailHoverScope>
    </AppRailPopoverSideContext.Provider>
  );
});

/**
 * A destination as a column row: the rail entry's title, glyph, open state and press (`onOpen`, the model's one way to
 * open it), and its signal in the row's trailing slot (the Inbox's dot, a plugin's static badge as the column rows
 * draw it).
 */
const AppSidebarDestinationRow = React.memo(function AppSidebarDestinationRow(
  props: Readonly<{
    entry: AppRailEntry;
    active: boolean;
    onOpen: (entry: AppRailEntry) => void;
    onCustomize: () => void;
    rowHeight: number;
  }>,
) {
  const { entry, onOpen } = props;
  const invokable = isCompactAppDestinationInvokable(entry);
  const onPress = React.useCallback(() => onOpen(entry), [entry, onOpen]);
  const signal =
    entry.kind === 'builtin' &&
    entry.signal === 'inboxCount' &&
    entry.availability === 'available' ? (
      <AppRailInboxRowSignal testID={`app-sidebar-nav:${entry.id}-badge`} />
    ) : entry.kind === 'plugin' && entry.badge ? (
      <CompactAppDestinationBadge destination={entry} />
    ) : undefined;
  return (
    <ColumnRow
      testID={`app-sidebar-nav:${entry.id}`}
      href={
        invokable && entry.activation === 'navigate' ? entry.routePath : null
      }
      title={entry.title}
      icon={entry.icon}
      subtitle={describeUnavailableBuiltin(entry)}
      rightElement={signal}
      rowHeight={props.rowHeight}
      selected={props.active}
      disabled={!invokable}
      onPress={invokable ? onPress : undefined}
      onLongPress={props.onCustomize}
    />
  );
});

// The foot keeps the rows' gutter, so its controls stand on the same edges as the rows above (lab `shell-top-1212`).
const FOOT_PADDING_HORIZONTAL_PX = HAPPIER_COLLECTION_LIST_METRICS.rowInset;

const stylesheet = StyleSheet.create((theme) => ({
  top: {
    flexShrink: 0,
    paddingTop: theme.space.s2,
    paddingBottom: theme.space.s2,
  },
  foot: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
    minHeight: APP_RAIL_ITEM_SLOT_PX,
    paddingHorizontal: FOOT_PADDING_HORIZONTAL_PX,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  // The account foot is not parted from the list by a line (design lab `shell-top-1212`).
  footPlain: {
    borderTopWidth: 0,
  },
  footSlot: {
    width: APP_RAIL_ITEM_SLOT_PX,
    alignItems: 'center',
  },
  spacer: {
    flex: 1,
  },
}));
