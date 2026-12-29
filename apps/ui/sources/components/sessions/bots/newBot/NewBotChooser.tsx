import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierListDetailLayout, useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';
import type { BotTemplateReleaseSourceV2 } from '@happier-dev/protocol/bots/templates/botTemplateV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { openNewBotDraft } from '@/components/sessions/bots/newBotDraft';
import { useAskHappierOpener } from '@/components/sessions/bots/useAskHappierOffer';
import { SessionBotFace } from '@/components/sessions/bots/face/SessionBotFace';
import { BotTemplateRecipientContent } from '@/components/sessions/bots/templates/BotTemplateRecipientScreen';
import { useBundledBotTemplates } from '@/components/store/BundledBotTemplateSection';
import { storeKinds, storeRegistryPointer } from '@/components/store/catalog/storeKinds';
import { useReceivedBotTemplates } from '@/components/store/catalog/useReceivedBotTemplates';
import {
  useStoreBotTemplateItem,
  type StoreBotTemplateItemRef,
} from '@/components/store/catalog/useStoreBotTemplateItem';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';
import type { VirtualizedListRenderItem } from '@/components/ui/lists/virtualized/virtualizedListTypes';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { useRegistryItems } from '@/registries/useRegistryItems';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useBotNewWorkEnabled } from '@/hooks/server/useFeatureDecision';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

/** A template's mark in the list: the face it will wear, at the list's identity size (lab N1). */
const ROW_MARK_PX = 28;
/** The list column (lab N1: search, the two ways in, then every template) and the details beside it. */
const LIST_MIN_WIDTH_PX = 300;
const DETAIL_MIN_WIDTH_PX = 420;
const LIST_RATIO = 0.4;

type Choice =
  | Readonly<{ kind: 'store'; key: string; item: StoreBotTemplateItemRef }>
  | Readonly<{
      kind: 'source';
      key: string;
      source: BotTemplateReleaseSourceV2;
    }>;

type CatalogRow =
  | Readonly<{ key: string; content: React.ReactElement }>
  | Readonly<{ key: string; choice: Choice; title: string; description?: string; mark: React.ReactElement }>;

const rowKey = (row: CatalogRow) => 'content' in row ? row.key : `template.${row.key}`;

export type NewBotChooserProps = CustomModalInjectedProps;

/**
 * New bot: one card for every way in (lab session-orchestration N1, owner R6). Edge to edge with no title band and a
 * quiet × in the corner. Left: search, Blank bot and Ask Happier, then every template people can copy. Right: the
 * chosen template's own page, whose Make your own form creates the Bot. Nothing is created from this card itself.
 */
export function NewBotChooser(props: NewBotChooserProps) {
  const { theme } = useUnistyles();
  const scope = useAccountSettingsScope();
  const canCreateBot = useBotNewWorkEnabled();
  const [query, setQuery] = React.useState('');
  const store = useRegistryItems(
    { kind: 'plugin', contributionFamily: 'botTemplates', query },
    true,
  );
  const standalone = storeKinds.botTemplate.useList({ query }, { presented: true });
  const received = useReceivedBotTemplates(query, true);
  const bundled = useBundledBotTemplates(query);
  const [choice, setChoice] = React.useState<Choice | null>(null);
  const firstBundled = bundled[0];
  const { onClose } = props;
  const backToList = React.useCallback(() => setChoice(null), []);
  // The same owners the roster's New bot and Ask Happier use, mounted here so they outlive the roster that opened
  // this card: Blank bot opens the ordinary Bot draft (the composer's Send creates it), Ask Happier its guide.
  const { execute: executeAuthoring } = useMountedActionExecution(scope);
  const openAskHappier = useAskHappierOpener();
  const blank = React.useCallback(() => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) return;
    fireAndForget(
      openNewBotDraft(lifetime, executeAuthoring).then((result) => {
        if (result.kind === 'opened') onClose();
      }),
      { tag: 'NewBot.blank' },
    );
  }, [executeAuthoring, onClose]);
  const ask = React.useCallback(() => {
    fireAndForget(
      openAskHappier().then((result) => {
        if (result.kind === 'opened' || result.kind === 'authenticationRequired') onClose();
      }),
      { tag: 'NewBot.ask' },
    );
  }, [onClose, openAskHappier]);
  const close = (
    <View style={styles.close}>
      <IconButton
        testID="new-bot.close"
        iconName="x"
        variant="plain"
        accessibilityLabel={t('common.close')}
        tooltip={t('common.close')}
        onPress={onClose}
      />
    </View>
  );

  const listHeader = (
    <View style={styles.listHeader}>
      <CompactSearchField
        testID="new-bot.search"
        value={query}
        onChangeText={setQuery}
        placeholder={t('botTemplates.newBotSearch')}
        placement="inline"
      />
      {canCreateBot ? <ItemGroup surface="none">
        <Item
          testID="new-bot.blank"
          title={t('botTemplates.blankBot')}
          subtitle={t('botTemplates.blankBotHint')}
          icon={<Icon name="plus" color={theme.colors.text.secondary} />}
          showChevron={false}
          onPress={blank}
        />
        <Item
          testID="new-bot.ask"
          title={t('bots.guide.offer')}
          subtitle={t('botTemplates.askHappierHint')}
          icon={<Icon name="sparkle" color={theme.colors.text.secondary} />}
          showChevron={false}
          onPress={ask}
        />
      </ItemGroup> : null}
    </View>
  );
  const bundledRows = React.useMemo<readonly CatalogRow[]>(() => bundled.map(({ source, identity }) => {
    const key = `bundled.${source.contributionId}`;
    return {
      key,
      choice: { kind: 'source', key, source },
      title: identity.name,
      description: identity.description,
      mark: <SessionBotFace facts={{ seed: source.contributionId, face: identity.face ?? null }} size={ROW_MARK_PX} motion={false} />,
    };
  }), [bundled]);
  const receivedRows = React.useMemo<readonly CatalogRow[]>(() => received.items.map(({ source, identity }) => {
    const key = source.artifactId;
    return {
      key,
      choice: { kind: 'source', key, source },
      title: identity.name,
      description: identity.description,
      mark: <SessionBotFace facts={{ seed: key, face: identity.face ?? null }} size={ROW_MARK_PX} motion={false} />,
    };
  }), [received.items]);
  const storeRows = React.useMemo<readonly CatalogRow[]>(() => store.items.map((item) => {
    const key = `plugin|${item.sourceId}|${item.itemId}`;
    return {
      key,
      choice: {
        kind: 'store',
        key,
        item: { sourceId: item.sourceId, itemId: item.itemId, ...(item.version ? { version: item.version } : {}) },
      },
      title: item.title,
      description: item.description ?? undefined,
      mark: item.brandMark ? <HappierBrandMark brand={item.brandMark} pixelSize={ROW_MARK_PX} />
        : <SessionBotFace facts={{ seed: item.itemId, face: null }} size={ROW_MARK_PX} motion={false} />,
    };
  }), [store.items]);

  const standaloneRows = React.useMemo<readonly CatalogRow[]>(() => standalone.items.flatMap(item => {
    const registryItem = storeRegistryPointer(item);
    if (!registryItem) return [];
    const key = `botTemplate|${item.sourceId}|${item.itemId}`;
    return [{
      key,
      choice: { kind: 'source' as const, key, source: { kind: 'registry' as const, registryItem } },
      title: item.title,
      description: item.description ?? undefined,
      mark: <SessionBotFace facts={{ seed: item.itemId, face: null }} size={ROW_MARK_PX} motion={false} />,
    }];
  }), [standalone.items]);

  const rows = React.useMemo<readonly CatalogRow[]>(() => {
    const next: CatalogRow[] = [];
    if (bundledRows.length > 0) {
      next.push({ key: 'bundled', content: <ItemGroup testID="new-bot.bundled" title={t('botTemplates.fromHappier')}
        titleLeading={<Icon name="seal-check" size={ICON_SIZE.sm} color={theme.colors.accent.blue} />}
        action={<Text variant="meta" emphasis="medium" style={styles.count}>{bundledRows.length}</Text>}
        surface="none">{null}</ItemGroup> }, ...bundledRows);
    }
    if (receivedRows.length > 0 || received.hasNextPage || received.error) {
      next.push({ key: 'received', content: <ItemGroup title={t('botTemplates.sharedWithYou')} surface="none">{null}</ItemGroup> },
        ...receivedRows);
      if (received.error) {
        next.push({ key: 'received-error', content: <SurfaceStateCard kind="error" size="line" title={t('botTemplates.unavailable')}
          action={{ testID: 'new-bot.received.retry', label: t('common.retry'), onPress: received.refresh }} /> });
      }
      if (received.hasNextPage) {
        next.push({ key: 'received-more', content: <RoundButton testID="new-bot.received.more" size="small" display="secondary"
          title={t('capabilities.store.loadMore')} action={received.nextPage} loading={received.loading} /> });
      }
    }
    next.push({ key: 'store', content: <ItemGroup title={t('botTemplates.fromStore')} surface="none">{null}</ItemGroup> },
      ...standaloneRows, ...storeRows);
    if (storeRows.length === 0 && standaloneRows.length === 0) {
      if (store.loading || standalone.loading) {
        next.push({ key: 'store-loading', content: <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} /> });
      } else if (store.error || standalone.error) {
        next.push({ key: 'store-error', content: <SurfaceStateCard kind="error" size="line" title={t('botTemplates.unavailable')}
          action={{ label: t('common.retry'), onPress: () => { store.refresh(); standalone.refresh(); } }} /> });
      }
    }
    if (store.hasNextPage || standalone.hasNextPage) {
      next.push({ key: 'store-more', content: <RoundButton testID="new-bot.store.more" size="small" display="secondary"
        title={t('capabilities.store.loadMore')} action={async () => {
          await Promise.all([store.hasNextPage && store.nextPage(), standalone.hasNextPage && standalone.nextPage()]);
        }} /> });
    }
    return next;
  }, [bundledRows, receivedRows, received.hasNextPage, received.nextPage, received.loading, received.error, received.refresh,
    storeRows, store.loading, store.error, store.refresh, store.hasNextPage, store.nextPage,
    standaloneRows, standalone.loading, standalone.error, standalone.refresh, standalone.hasNextPage, standalone.nextPage,
    theme.colors.accent.blue]);
  const firstBundledKey = firstBundled ? `bundled.${firstBundled.source.contributionId}` : undefined;
  const list = <TemplateCatalog
    header={listHeader}
    rows={rows}
    selectedKey={choice?.key}
    firstBundledKey={firstBundledKey}
    onChoose={setChoice}
  />;

  const detail = choice && scope ? (choice.kind === 'source' ? (
    <ChooserDetail onBack={backToList}>
      <BotTemplateRecipientContent key={choice.key} source={choice.source} serverId={scope.serverId} />
    </ChooserDetail>
  ) : (
    <StoreTemplateDetail key={choice.key} item={choice.item} serverId={scope.serverId} onBack={backToList} />
  )) : null;

  // The split owner mounts this preview only when both panes fit. A stacked chooser opens on its list.
  const idleDetail = firstBundled && scope ? (
    <ChooserDetail onBack={backToList}>
      <BotTemplateRecipientContent key={firstBundledKey} source={firstBundled.source} serverId={scope.serverId} />
    </ChooserDetail>
  ) : (
    <View testID="new-bot.idle" style={styles.idle}>
      <Icon name={BOTS_GLYPH} color={theme.colors.text.secondary} />
      <Text variant="body" style={styles.idleText}>{t('botTemplates.newBotIdle')}</Text>
    </View>
  );

  return (
    <View testID="new-bot" style={styles.root}>
      <HappierListDetailLayout
        testID="new-bot.split"
        listTestID="new-bot.list-pane"
        minListWidth={LIST_MIN_WIDTH_PX}
        minDetailWidth={DETAIL_MIN_WIDTH_PX}
        preferredListRatio={LIST_RATIO}
        stackedPane={detail ? 'detail' : 'list'}
        list={list}
        detail={detail}
        idleDetail={idleDetail}
        style={styles.fill}
        listStyle={styles.listPane}
        detailStyle={styles.detailPane}
      />
      {close}
    </View>
  );
}

function TemplateCatalog(props: Readonly<{
  header: React.ReactElement;
  rows: readonly CatalogRow[];
  selectedKey?: string;
  firstBundledKey?: string;
  onChoose: (choice: Choice) => void;
}>) {
  const { theme } = useUnistyles();
  const layout = useHappierCollectionLayout();
  const fades = useScrollEdgeFades({ enabledEdges: { bottom: true }, overflowThreshold: 2, edgeThreshold: 2 });
  const { onChoose } = props;
  const selectedKey = props.selectedKey ?? (layout?.mode === 'split' ? props.firstBundledKey : undefined);
  const renderRow = React.useCallback<VirtualizedListRenderItem<CatalogRow>>(({ item }) => {
    if ('content' in item) return item.content;
    return <TemplateRow rowKey={item.key} title={item.title} description={item.description} mark={item.mark}
      selected={selectedKey === item.key} onPress={() => onChoose(item.choice)} />;
  }, [onChoose, selectedKey]);
  return <View style={styles.fill}>
    <VirtualizedList testID="new-bot.list" style={styles.fill} contentContainerStyle={styles.listContent}
      keyboardShouldPersistTaps="handled" ListHeaderComponent={props.header} data={props.rows} keyExtractor={rowKey}
      renderItem={renderRow} extraData={selectedKey}
      scrollEventThrottle={16} onLayout={fades.onViewportLayout}
      onContentSizeChange={fades.onContentSizeChange} onScroll={fades.onScroll} />
    <ScrollEdgeFades color={theme.colors.surface.inset} size={32} edges={{ bottom: fades.visibility.bottom }} />
  </View>;
}

/** One template in the list, whichever source it comes from: its face, name and job on one line (lab N1). */
function TemplateRow(props: Readonly<{
  rowKey: string; title: string; description?: string; mark: React.ReactNode; selected: boolean; onPress: () => void;
}>) {
  return (
    <Item testID={`new-bot.template.${props.rowKey}`} title={props.title} subtitle={props.description} subtitleLines={1}
      showChevron={false} selected={props.selected} icon={props.mark} onPress={props.onPress} />
  );
}

function ChooserDetail(props: Readonly<{
  children: React.ReactNode;
  onBack: () => void;
  onBackWithinDetail?: () => void;
}>) {
  const layout = useHappierCollectionLayout();
  const back = props.onBackWithinDetail ?? (layout?.mode === 'stacked' ? props.onBack : null);
  return <View style={styles.fill}>
    {back ? <View style={styles.back}>
      <IconButton testID="new-bot.back" iconName="caret-left" variant="plain"
        accessibilityLabel={t('common.back')} onPress={back} />
    </View> : null}
    <NavigationBackChromeProvider control={null}>{props.children}</NavigationBackChromeProvider>
  </View>;
}

/** Pick a contribution using the same exact Store read that the Bots directory uses. */
function StoreTemplateDetail(props: Readonly<{
  item: StoreBotTemplateItemRef;
  serverId: string;
  onBack: () => void;
}>) {
  const { read, templates, sourceOf, onlySource } = useStoreBotTemplateItem(props.item, true);
  const [contributionId, setContributionId] = React.useState<string | null>(null);
  const backToContributions = React.useCallback(() => setContributionId(null), []);
  const renderContribution = React.useCallback<VirtualizedListRenderItem<(typeof templates)[number]>>(({ item }) => (
    <Item testID={`new-bot.contribution.${item.id}`} title={item.id} onPress={() => setContributionId(item.id)} />
  ), []);
  const contributionHeaderTitle = read.item?.summary.title;
  const contributionListHeader = React.useMemo(
    () => <ItemGroup title={contributionHeaderTitle} surface="none">{null}</ItemGroup>,
    [contributionHeaderTitle],
  );
  const source = onlySource ?? (contributionId === null ? null : sourceOf(contributionId));
  if (source) {
    return <ChooserDetail onBack={props.onBack} onBackWithinDetail={onlySource ? undefined : backToContributions}>
      <BotTemplateRecipientContent source={source} serverId={props.serverId} />
    </ChooserDetail>;
  }
  return <ChooserDetail onBack={props.onBack}>
    {templates.length > 1 ? (
      <VirtualizedList style={styles.fill} contentContainerStyle={styles.listContent} data={templates}
        ListHeaderComponent={contributionListHeader}
        keyExtractor={contributionKey} renderItem={renderContribution} />
    ) : read.error || (!read.loading && !read.stale) ? (
      <SurfaceStateCard kind="error" size="line" title={t('botTemplates.unavailable')}
        action={{ label: t('common.retry'), onPress: read.refresh }} />
    ) : (
      <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
    )}
  </ChooserDetail>;
}

const contributionKey = (value: Readonly<{ id: string }>) => value.id;

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    minHeight: 0,
  },
  fill: {
    flex: 1,
    minHeight: 0,
  },
  // The list stands on the inset plane; the details are the paper it lifts onto (lab N1).
  listPane: {
    backgroundColor: theme.colors.surface.inset,
  },
  detailPane: {
    backgroundColor: theme.colors.surface.elevated,
  },
  listContent: {
    padding: theme.space.s12,
  },
  listHeader: {
    gap: theme.space.s8,
  },
  // The × floats over whatever scrolls beneath it, so it carries the floating fill (lab N1 `.x7`).
  close: {
    position: 'absolute',
    top: theme.space.s10,
    right: theme.space.s10,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.edge.floatingFill,
  },
  count: {
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
  back: {
    paddingHorizontal: theme.space.s8,
    paddingTop: theme.space.s8,
  },
  idle: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: theme.space.s8,
    padding: theme.space.s24,
  },
  idleText: {
    color: theme.colors.text.secondary,
    textAlign: 'center',
    maxWidth: 280,
  },
}));
