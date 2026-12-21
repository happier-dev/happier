import * as React from 'react';
import { useConversationProviderDisplayNameResolver } from '../providerDisplayName.js';
import type { RenderContext, RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  BrandMark,
  Button,
  Collection,
  type CollectionAnatomy,
  EmptyState,
  ErrorState,
  HappierBodyEdgeContext,
  HappierPressable,
  Icon,
  IconButton,
  LoadingState,
  NavigationList,
  Text,
  WidgetSummary,
  defineUiSurface,
  fitWidgetBodyRows,
  happierFocusRingStyle,
  resolveHappierWidgetSummaryHeightPx,
  useCollectionPreviewGeometry,
  useHappierCollection,
  usePluginHostApi,
  usePluginTheme,
  usePluginTranslation,
  useSurfaceContext,
  useWidgetPresentation,
} from '@happier-dev/plugin-ui';

import {
  CHANNELS_PAGE_VIEW_ID,
  CHANNELS_SETTINGS_PAGE_ID,
} from '../../sessionSurfaceIds.js';
import {
  buildChannelsConversationIndex,
  channelsConversationActivity,
  connectionLabel,
  formatConversationTime,
  connectionStatus,
  readChannelsPageLocation,
  useAccountConversationSnapshot,
  useDaemonConversationSnapshot,
  MountedConversationSessionsProvider,
  useConversationSessionStates,
  useMountedConversationSessionState,
  type ChannelsBinding,
  type ChannelsConversationIndexGroup,
  type ChannelsConversationIndexRow,
  type ChannelsConversationSnapshot,
  type Translate,
} from '../conversationRows.js';

/**
 * The Channels column and the Channels Home widget: the two small surfaces
 * that glance at the Account's linked conversations and send the reader to the
 * Channels page (lab `channels` C1 column, W1 widget).
 *
 * They share one artifact because they read the same rows and only navigate:
 * neither edits anything, so the page stays the one writer. The host mounts the
 * column beside the page (the page's own destination) and the widget on Home
 * (an embedded `widget` mount), which is how one render function tells them
 * apart.
 */

/** The column offers search only once scanning by eye gets slow (lab C1). */
export const CHANNELS_COLUMN_SEARCH_THRESHOLD = 8;
/** Without a frame allowance, the glance holds its existing four-row preview. */
export const CHANNELS_WIDGET_ROWS = 4;

function useProviderName(t: Translate): (providerPluginId: string) => string {
  const resolve = useConversationProviderDisplayNameResolver();
  return React.useCallback(
    (providerPluginId: string) => resolve(providerPluginId)
      ?? t('plugins.channels.surface.providerFallback', 'Integration provider'),
    [resolve, t],
  );
}

function useOpenChannels(): Readonly<{
  openConversation: (bindingId: string) => void;
  openPage: (subPath?: string) => void;
  openSettings: () => void;
}> {
  const hostApi = usePluginHostApi();
  return React.useMemo(() => ({
    openConversation: (bindingId: string) => {
      void hostApi.openSurface(CHANNELS_PAGE_VIEW_ID, undefined, { subPath: bindingId }).catch(() => undefined);
    },
    openPage: (subPath?: string) => {
      void hostApi.openSurface(CHANNELS_PAGE_VIEW_ID, undefined, subPath === undefined ? undefined : { subPath }).catch(() => undefined);
    },
    openSettings: () => {
      void hostApi.openSurface(CHANNELS_SETTINGS_PAGE_ID).catch(() => undefined);
    },
  }), [hostApi]);
}

function groupTitle(group: ChannelsConversationIndexGroup, providerName: (id: string) => string, t: Translate): string {
  if (group.connection !== undefined) return connectionLabel(group.connection);
  if (group.providerPluginId !== undefined) return providerName(group.providerPluginId);
  return t('plugins.channels.column.otherGroup', 'Other conversations');
}

function rowStatusLabel(row: ChannelsConversationIndexRow, t: Translate): string | undefined {
  if (row.status?.kind === 'paused') return t('plugins.channels.column.paused', 'Paused');
  if (row.status?.kind === 'deleting') return t('plugins.channels.surface.deleteFinalizing', 'Deletion cleanup in progress');
  return undefined;
}

type SelectedBindingStore = Readonly<{
  subscribe: (bindingId: string, listener: () => void) => () => void;
  isSelected: (bindingId: string) => boolean;
  setSelected: (bindingId: string | undefined) => void;
}>;

function createSelectedBindingStore(initial: string | undefined): SelectedBindingStore {
  let current = initial;
  const listenersByBindingId = new Map<string, Set<() => void>>();
  return {
    subscribe(bindingId, listener) {
      let set = listenersByBindingId.get(bindingId);
      if (set === undefined) {
        set = new Set();
        listenersByBindingId.set(bindingId, set);
      }
      set.add(listener);
      return () => {
        const existing = listenersByBindingId.get(bindingId);
        if (existing === undefined) return;
        existing.delete(listener);
        if (existing.size === 0) listenersByBindingId.delete(bindingId);
      };
    },
    isSelected(bindingId) {
      return current === bindingId;
    },
    setSelected(next) {
      if (current === next) return;
      const previous = current;
      current = next;
      if (previous !== undefined) {
        const listeners = listenersByBindingId.get(previous);
        if (listeners !== undefined) for (const listener of [...listeners]) listener();
      }
      if (next !== undefined) {
        const listeners = listenersByBindingId.get(next);
        if (listeners !== undefined) for (const listener of [...listeners]) listener();
      }
    },
  };
}

const SelectedBindingStoreContext = React.createContext<SelectedBindingStore | null>(null);

function useIsBindingSelected(bindingId: string): boolean {
  const store = React.useContext(SelectedBindingStoreContext);
  const subscribe = React.useCallback(
    (listener: () => void) => (store === null ? () => {} : store.subscribe(bindingId, listener)),
    [store, bindingId],
  );
  const getSnapshot = React.useCallback(
    () => (store === null ? false : store.isSelected(bindingId)),
    [store, bindingId],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const ChannelsColumnRow = React.memo(function ChannelsColumnRow(props: Readonly<{
  row: ChannelsConversationIndexRow;
  locale: string;
  onOpen: (bindingId: string) => void;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const row = props.row;
  const bindingId = row.binding.bindingId;
  const selected = useIsBindingSelected(bindingId);
  const sessionId = row.binding.target.kind === 'session' ? row.binding.target.sessionId : undefined;
  const session = useMountedConversationSessionState(sessionId);
  const activity = channelsConversationActivity(session);
  // Work that needs the reader is the row's state; otherwise its end says when the Session last replied.
  const workNeedsYou = activity?.work !== undefined && activity.work.tone !== 'neutral' ? activity.work : undefined;
  const statusLabel = rowStatusLabel(row, t) ?? workNeedsYou?.word;
  const time = activity?.preview?.kind === 'ready' ? formatConversationTime(activity.preview.createdAt, props.locale) : undefined;
  const onPress = React.useCallback(() => props.onOpen(bindingId), [props.onOpen, bindingId]);
  return (
    <NavigationList.Row
      testID={`channels-column-row-${bindingId}`}
      title={row.title}
      selected={selected}
      {...(time === undefined || statusLabel !== undefined ? {} : { detail: time })}
      {...(activity?.unread === true ? {
        accessibilityLabel: `${row.title}, ${t('plugins.channels.page.activityUnread', 'Unread')}`,
      } : {})}
      {...(statusLabel === undefined ? {} : {
        status: { kind: row.status?.kind === 'paused' ? 'paused' as const : 'attention' as const, label: statusLabel },
      })}
      // The same conversation page the press opens (`openConversation`), for the host's open-in and drag.
      destination={{ destination: CHANNELS_PAGE_VIEW_ID, subPath: bindingId }}
      onPress={onPress}
    />
  );
});

type ChannelsColumnEntry = Readonly<{ kind: 'group'; group: ChannelsConversationIndexGroup; first: boolean }>
  | Readonly<{ kind: 'row'; row: ChannelsConversationIndexRow }>;

function columnEntryKey(entry: ChannelsColumnEntry): string {
  return entry.kind === 'group' ? `group:${entry.group.key}` : `row:${entry.row.binding.bindingId}`;
}

function isColumnRow(entry: ChannelsColumnEntry): boolean {
  return entry.kind === 'row';
}

function ChannelsColumn(props: Readonly<{
  snapshot: ChannelsConversationSnapshot;
}>): React.ReactElement {
  const t = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const providerName = useProviderName(t);
  const navigation = useOpenChannels();
  const [query, setQuery] = React.useState('');
  const { bindings, connections } = props.snapshot;
  const groups = React.useMemo(
    () => buildChannelsConversationIndex({ bindings, connections, providerName, t }),
    [bindings, connections, providerName, t],
  );
  // A router's threads are listed on its own page, so only the rows the column shows count.
  const rowCount = groups.reduce((count, group) => count + group.rows.length, 0);
  const searchable = rowCount > CHANNELS_COLUMN_SEARCH_THRESHOLD;
  const needle = searchable ? query.trim().toLocaleLowerCase() : '';
  const visibleGroups = React.useMemo(() => (needle === ''
    ? groups
    : groups
      .map((group) => ({ ...group, rows: group.rows.filter((row) => row.title.toLocaleLowerCase().includes(needle)) }))
      .filter((group) => group.rows.length > 0)), [groups, needle]);
  const entries = React.useMemo(() => visibleGroups.flatMap<ChannelsColumnEntry>((group, index) => [
    { kind: 'group', group, first: index === 0 },
    ...group.rows.map((row): ChannelsColumnEntry => ({ kind: 'row', row })),
  ]), [visibleGroups]);
  const hasBots = connections.some((connection) => connection.deletionState === 'none');
  const openLinkPage = React.useCallback(() => navigation.openPage('link'), [navigation.openPage]);
  const headerAction = React.useMemo(() => (hasBots ? (
    <IconButton
      testID="channels-column-link"
      accessibilityLabel={t('plugins.channels.column.link', 'Link a conversation')}
      icon={<Icon name="add" size="small" tone="secondary" />}
      onPress={openLinkPage}
    />
  ) : undefined), [hasBots, openLinkPage, t]);
  const searchProp = React.useMemo(() => (searchable ? {
    value: query,
    onValueChange: setQuery,
    label: t('plugins.channels.column.search', 'Search conversations'),
    testID: 'channels-column-search',
  } : null), [searchable, query, t]);
  const footerProp = React.useMemo(() => ({
    title: t('plugins.channels.column.botsAndConnections', 'Bots & connections'),
    icon: 'settings' as const,
    onPress: navigation.openSettings,
    testID: 'channels-column-bots',
  }), [navigation.openSettings, t]);
  const renderItem = React.useCallback((entry: ChannelsColumnEntry) => entry.kind === 'row' ? (
    <ChannelsColumnRow
      row={entry.row}
      locale={locale}
      onOpen={navigation.openConversation}
    />
  ) : (
    <NavigationList.Group
      first={entry.first}
      title={groupTitle(entry.group, providerName, t)}
      {...(entry.group.providerPluginId === undefined ? {} : {
        mark: <BrandMark pluginId={entry.group.providerPluginId} size="small" externallyLabelled />,
      })}
      {...(entry.group.botAttention === undefined ? {} : {
        status: { kind: 'attention' as const, label: entry.group.botAttention.label },
      })}
    />
  ), [locale, navigation.openConversation, providerName, t]);

  return (
    <MountedConversationSessionsProvider>
      <NavigationList
      testID="channels-column"
      titleKey="plugins.channels.page.title"
      title="Channels"
      headerAction={headerAction}
      search={searchProp}
      footer={footerProp}
      items={entries}
      keyForItem={columnEntryKey}
      isItemRow={isColumnRow}
      renderItem={renderItem}
      empty={<>
      {props.snapshot.state === 'loading' ? (
        <LoadingState testID="channels-column-loading" title={t('plugins.channels.page.loadingTitle', 'Loading conversations')} rows={3} />
      ) : null}
      {/* Nothing linked yet: the page beside the column says so and offers the next step, once. */}
      {props.snapshot.state === 'error' && bindings.length === 0 ? (
        <EmptyState
          testID="channels-column-error"
          layout="line"
          title={t('plugins.channels.column.unavailable', 'Conversations can’t be read right now.')}
        />
      ) : null}
      {needle !== '' && visibleGroups.length === 0 ? (
        <EmptyState
          testID="channels-column-no-results"
          layout="line"
          title={t('plugins.channels.column.noResults', 'No conversation matches “{query}”.', { query: query.trim() })}
        />
      ) : null}
      </>}
    />
    </MountedConversationSessionsProvider>
  );
}

type WidgetRow = Readonly<{
  key: string;
  bindingId: string;
  title: string;
  subtitle: string;
  /** Only ordinary conversation rows consume the Session's latest reply. */
  binding?: ChannelsBinding;
  attention: boolean;
}>;

const widgetRowKey = (row: WidgetRow) => row.key;

/**
 * Home's rows (lab W1): a bot that needs you first — one row per cause, naming
 * the conversations it affects — then conversations paused for review, then
 * the rest by name. The frame fits a prefix of that order.
 */
function buildWidgetRows(
  groups: readonly ChannelsConversationIndexGroup[],
  providerName: (id: string) => string,
  t: Translate,
): readonly WidgetRow[] {
  const causes: WidgetRow[] = [];
  const paused: WidgetRow[] = [];
  const rest: WidgetRow[] = [];
  for (const group of groups) {
    const firstRow = group.rows[0];
    if (group.botAttention !== undefined && firstRow !== undefined && firstRow.connection !== undefined) {
      causes.push({
        key: `cause:${group.key}`,
        bindingId: firstRow.binding.bindingId,
        title: group.rows.map((row) => row.title).join(' · '),
        subtitle: connectionStatus(firstRow.connection, t).label,
        attention: true,
      });
    }
    for (const row of group.rows) {
      if (group.botAttention !== undefined) continue;
      const provider = row.connection === undefined
        ? t('plugins.channels.surface.providerFallback', 'Integration provider')
        : providerName(row.connection.providerPluginId);
      if (row.status?.kind === 'paused') {
        paused.push({
          key: row.binding.bindingId,
          bindingId: row.binding.bindingId,
          title: row.title,
          subtitle: t('plugins.channels.widget.paused', 'Paused · {provider}', { provider }),
          attention: false,
        });
      } else if (row.status === undefined) {
        rest.push({
          key: row.binding.bindingId,
          bindingId: row.binding.bindingId,
          title: row.title,
          subtitle: provider,
          binding: row.binding,
          attention: false,
        });
      }
    }
  }
  return [...causes, ...paused, ...rest];
}

function ChannelsWidgetRows({ rows, openConversation, label }: Readonly<{
  rows: readonly WidgetRow[];
  openConversation: (bindingId: string) => void;
  label: string;
}>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const visibleBindings = React.useMemo(() => rows.flatMap(row => row.binding === undefined ? [] : [row.binding]), [rows]);
  const sessionStates = useConversationSessionStates(visibleBindings);
  const previewOf = React.useCallback((row: WidgetRow) => channelsConversationActivity(
    row.binding?.target.kind === 'session' ? sessionStates.get(row.binding.target.sessionId ?? '') : undefined,
  )?.preview, [sessionStates]);
  const subtitleOf = React.useCallback((row: WidgetRow) => {
    const preview = previewOf(row);
    return preview?.kind === 'ready' ? preview.text : row.subtitle;
  }, [previewOf]);
  const anatomy = React.useMemo<CollectionAnatomy<WidgetRow>>(() => ({
    title: row => row.title,
    titleTruncates: true,
    byline: subtitleOf,
    age: row => {
      const preview = previewOf(row);
      return preview?.kind === 'ready' ? formatConversationTime(preview.createdAt, locale) : null;
    },
    glyph: row => row.attention ? <Icon name="warning" size="small" tone="attention" /> : null,
    accessibilityLabel: row => `${row.title}, ${subtitleOf(row)}`,
    columnTitles: { title: label },
    testID: row => `channels-widget-row-${row.key}`,
  }), [label, locale, previewOf, subtitleOf]);
  const openRow = React.useCallback((key: string | null) => {
    const row = rows.find(candidate => candidate.key === key);
    if (row !== undefined) openConversation(row.bindingId);
  }, [openConversation, rows]);
  const model = useHappierCollection({ items: rows, keyOf: widgetRowKey, openKey: null, onOpenChange: openRow });
  return (
    <HappierBodyEdgeContext.Provider value>
      <Collection model={model} anatomy={anatomy}
        presentation="list" titleKind="section" detail="none" scroll="page"
        minListWidth={0} minDetailWidth={0} preferredListRatio={1}
        accessibilityLabel={label} testID="channels-widget-rows" />
    </HappierBodyEdgeContext.Provider>
  );
}

function ChannelsHomeWidget(props: Readonly<{ snapshot: ChannelsConversationSnapshot }>): React.ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const providerName = useProviderName(t);
  const navigation = useOpenChannels();
  const { bindings, connections } = props.snapshot;
  const { textScale } = useSurfaceContext();
  const presentation = useWidgetPresentation();
  const index = React.useMemo(
    () => buildChannelsConversationIndex({ bindings, connections, providerName, t }),
    [bindings, connections, providerName, t],
  );
  const ranked = React.useMemo(() => buildWidgetRows(index, providerName, t), [index, providerName, t]);
  const conversationCount = index.reduce((count, group) => count + group.rows.length, 0);
  // The one sentence is the first bot that needs you, in tone; a calm list says nothing more (Home widgets r5).
  const cause = ranked[0]?.attention ? ranked[0] : undefined;
  const allowance = presentation?.bodyAllowance;
  const geometry = useCollectionPreviewGeometry(false);
  const fit = allowance === undefined ? CHANNELS_WIDGET_ROWS : fitWidgetBodyRows({
    count: ranked.length,
    allowance,
    rowHeight: geometry.listRow,
    leadingHeight: resolveHappierWidgetSummaryHeightPx({
      unit: true,
      sentence: Boolean(cause?.subtitle),
      widthPx: presentation?.geometry?.width,
      textScale,
    }),
    overflowHeight: geometry.metaLine,
  }).count;
  const rows = React.useMemo(() => ranked.slice(0, fit), [ranked, fit]);
  const hasOverflow = allowance !== undefined && rows.length < ranked.length;

  if (props.snapshot.state === 'loading' && bindings.length === 0) {
    return (
      <LoadingState
        testID="channels-widget-loading"
        title={t('plugins.channels.widget.loading', 'Loading conversations')}
        rows={3}
      />
    );
  }
  if (bindings.length === 0 && props.snapshot.state === 'error') {
    return (
      <ErrorState
        testID="channels-widget-empty"
        kind="unavailable"
        title={t('plugins.channels.column.unavailable', 'Conversations can’t be read right now.')}
      />
    );
  }
  if (bindings.length === 0) {
    const noBots = !connections.some((connection) => connection.deletionState === 'none');
    return (
      <EmptyState
        testID="channels-widget-empty"
        title={t('plugins.channels.column.empty', 'No conversations yet.')}
        description={noBots
          ? t('plugins.channels.widget.noBotsAnyProvider', 'Connect a bot to talk to your sessions from a chat, a mailbox, a channel or an issue.')
          : t('plugins.channels.widget.noConversations', 'Link a conversation to a session.')}
        action={<Button
          testID="channels-widget-open"
          title={t('plugins.channels.surface.setupGuidanceOpenHost', 'Open {host}', {
            host: t('plugins.channels.surface.title', 'Conversation Channels'),
          })}
          size="small"
          variant="secondary"
          onPress={() => navigation.openPage()}
        />}
      />
    );
  }
  const showAll = hasOverflow ? t('plugins.channels.page.showAll', 'Show all conversations') : null;
  return (
    <>
      <WidgetSummary testID="channels-widget-summary" figure={String(conversationCount)} hairline={rows.length > 0}
        unit={conversationCount === 1
          ? t('plugins.channels.widget.summaryOne', 'conversation linked')
          : t('plugins.channels.widget.summaryMany', 'conversations linked')}
        {...(cause?.subtitle ? { sentence: cause.subtitle, tone: 'warning' as const } : {})} />
      {rows.length === 0 ? null : <ChannelsWidgetRows rows={rows} openConversation={navigation.openConversation}
        label={t('plugins.channels.surface.title', 'Conversation Channels')} />}
      {showAll === null ? null : <HappierPressable
        testID="channels-widget-overflow"
        accessibilityRole="button"
        accessibilityLabel={showAll}
        onPress={() => navigation.openPage()}
        style={(state) => ({
          alignSelf: 'flex-start',
          maxWidth: '100%',
          ...happierFocusRingStyle({ visible: state.focused, color: theme.colors.focus }),
        })}
      >
        <Text tone="secondary" numberOfLines={1} value={showAll} />
      </HappierPressable>}
    </>
  );
}

type GlanceKind = 'column' | 'widget';

function GlanceBody(props: Readonly<{ kind: GlanceKind; snapshot: ChannelsConversationSnapshot }>): React.ReactElement {
  return props.kind === 'widget'
    ? <ChannelsHomeWidget snapshot={props.snapshot} />
    : <ChannelsColumn snapshot={props.snapshot} />;
}

const AccountGlance = React.memo(function AccountGlance(props: Readonly<{ kind: GlanceKind; signal: AbortSignal }>): React.ReactElement {
  const snapshot = useAccountConversationSnapshot(props.signal);
  return <GlanceBody kind={props.kind} snapshot={snapshot} />;
});

/**
 * A daemon outage demotes the mount to the direct Account read, exactly as the
 * Settings and Channels pages do; the live Resources stay subscribed so the
 * store's own watch retry brings the daemon read back.
 */
const DaemonGlance = React.memo(function DaemonGlance(props: Readonly<{ kind: GlanceKind; signal: AbortSignal }>): React.ReactElement {
  const { snapshot, unavailable } = useDaemonConversationSnapshot();
  return unavailable
    ? <AccountGlance kind={props.kind} signal={props.signal} />
    : <GlanceBody kind={props.kind} snapshot={snapshot} />;
});

export function ChannelsGlanceSurface(context: RenderContext): React.ReactElement {
  const kind: GlanceKind = context.surface.mount.kind === 'embedded' ? 'widget' : 'column';
  const selectedBindingId = kind === 'column' ? readChannelsPageLocation(context.subPath).bindingId : undefined;
  const selectedStoreRef = React.useRef<SelectedBindingStore | null>(null);
  if (selectedStoreRef.current === null) {
    selectedStoreRef.current = createSelectedBindingStore(selectedBindingId);
  }
  const selectedStore = selectedStoreRef.current;
  React.useLayoutEffect(() => {
    selectedStore.setSelected(selectedBindingId);
  }, [selectedStore, selectedBindingId]);
  const body = context.hostApi.version().methods.includes('readResource')
    ? <DaemonGlance kind={kind} signal={context.signal} />
    : <AccountGlance kind={kind} signal={context.signal} />;
  return (
    <SelectedBindingStoreContext.Provider value={selectedStore}>
      {body}
    </SelectedBindingStoreContext.Provider>
  );
}

export const renderSurface: RenderSurface = defineUiSurface(ChannelsGlanceSurface);
