import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  Collection,
  type CollectionAnatomy,
  type CollectionField,
  type CollectionRowActions,
} from '@happier-dev/plugin-ui';
import {
  CompositionStrip,
  happierPageTextMetrics,
  useHappierCollection,
  type CompositionSegment,
} from '@happier-dev/plugin-ui/presentation';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SelectionActionBar, SelectionActionBarReserve } from '@/components/ui/selection/SelectionActionBar';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { StorageInventoryKindV1Schema, type StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { PET_PACKAGE_LIMITS_V1 } from '@happier-dev/protocol/pets/constants';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildDiscussionRouteHref } from '@/components/discussions/discussionRoutes';
import { ArtifactQuotaNotice } from '@/components/artifacts/ArtifactQuotaNotice';
import { resolveInboxNoticePageRoute } from '@/components/inbox/inboxItemFocus';
import { sharedCheckNoticeText } from '@/components/inbox/sharedCheckNoticeText';
import { createArtifactActionsClient, createMountedArtifactActionExecute, useStorageInventoryRead, readArtifactActionFailure, type ArtifactActionFailure } from '@/components/artifacts/artifactActionsClient';
import { presentArtifactActionFailure } from '@/components/artifacts/artifactActionFailure';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { confirmTrimOldVersions } from '@/components/storage/storageConfirmations';
import { discussionFileRemovalKey, useRemoveDiscussionFile } from '@/components/storage/useRemoveDiscussionFile';
import { useArtifactRowActivity, useArtifactRowBusy, usePendingRows } from '@/components/artifacts/useArtifactRowActivity';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useStorageExactDemand, type StorageExactBatch } from '@/components/storage/useStorageExactDemand';
import {
  useDiscussionStorageAuthorLabel,
  useDiscussionStorageExactMessages,
  type DiscussionStorageMessage,
} from '@/components/storage/discussion/discussionStorageMessages';
import {
  classifyArtifactViewKind,
  artifactViewRoute,
  opensInArtifactView,
  readArtifactCodeLanguage,
  resolveArtifactOpenRoute,
} from '@/components/artifacts/artifactBrowserModel';
import { artifactKindFact } from '@/components/artifacts/artifactKindPresentation';
import { sync } from '@/sync/sync';
import { artifactRemovalWithdrawsPublicLink, confirmSelectedRemoval, describeSelectedArtifactRemoval } from '@/components/artifacts/confirmSelectedRemoval';
import { canRemoveArtifact, useArtifactOperations } from '@/components/artifacts/useArtifactOperations';
import { formatStorageDay } from '@/components/machines/storage/storageCategoryText';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { PlanHistorySection } from '@/components/settings/plans/PlanHistorySection';
import { usageSignatureAccent } from '@/components/settings/usage/usageAccent';
import {
  StorageBreakdownRow,
  StorageBreakdownTrailingText,
  StorageSizePending,
} from '@/components/storage/StorageBreakdownRow';
import {
  StorageCapacityNote,
  StorageCapacityRow,
} from '@/components/storage/StorageCapacityRow';
import { StorageFirstReadFailureSection, StorageReadRetryLine, StorageShowMoreLink } from '@/components/storage/StorageReadRetryLine';
import { StorageSaySection } from '@/components/storage/StorageSayLine';
import { StorageSizeCell, StorageSizeMeter } from '@/components/storage/StorageSizeBar';
import { useStorageKindMarks, type StorageKindMark } from '@/components/storage/storageKindMarks';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { Icon } from '@/components/ui/icons/Icon';
import type { IconName } from '@/components/ui/icons/iconRegistry.generated';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useArtifactRows } from '@/sync/store/hooks';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { usePromptLibraryCatalogSelection } from '@/sync/store/usePromptLibraryCatalog';
import type { PromptLibraryCatalogValueSnapshot } from '@/sync/store/settings/promptLibraryCatalogSnapshot';
import { t } from '@/text';
import { presentStorageFootprint } from '@/components/storage/storageFootprint';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { projectArtifactLimit, type ArtifactLimitStanding } from '@/components/storage/storageQuotaState';

import {
  describeAccountStorage,
  isAccountStorageEmpty,
  listAccountStorageItemKinds,
  parseAccountStorageItemFilter,
  projectAccountStorageItems,
  projectShownAccountStorageKinds,
  readAccountStorageItemArtifactIds,
  type AccountStorageArtifactHeader,
  type AccountStorageItem,
  type AccountStorageItemFilter,
  type AccountStorageKind,
  type AccountStorageKindId,
} from './accountStorageModel';
import { useAskAgentAboutStorage } from './useAskAgentAboutStorage';

const LazyAccountStorageTreemap = retryableLazy(() =>
  import('./AccountStorageTreemap').then((m) => ({ default: m.AccountStorageTreemap })),
);

/** The view's controls as current-context commands (the same path the Review view's Hide viewed uses). */
const STORAGE_SHAPE_COMMAND = 'storage.view.shape';
const STORAGE_FILTER_COMMAND = 'storage.view.filter';
/** Rows the items list reserves while the Account's Artifacts are first read (lab scene 2 "Loading"). */
const LOADING_ROWS = 6;
const MAP_HEIGHT = 280;
const LIST_MIN_WIDTH_PX = 560;

const KIND_ICONS: Readonly<Record<AccountStorageKindId, IconName>> = {
  artifacts: 'file-text',
  artifactOldVersions: 'clock-counter-clockwise',
  pluginArtifacts: 'puzzle-piece',
  discussionAttachments: 'paperclip',
  accountPets: 'paw-print',
  pluginCollections: 'database',
  profilePictures: 'user-circle',
  avatars: 'image',
  teamLogos: 'users',
};

const formatBytes = (bytes: number) =>
  formatAppDataBytes(bytes, { kind: 'storage' });

const selectFolders = (snapshot: PromptLibraryCatalogValueSnapshot<'folders'>) => snapshot.value;

async function readArtifactHeaders(
  _scope: ServerAccountScope,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<StorageExactBatch<never, ArtifactActionFailure>> {
  try {
    await sync.refreshArtifactsByIds(ids, { signal });
    return { kind: 'answered' };
  } catch (error) {
    return { kind: 'failed', failure: readArtifactActionFailure(error) };
  }
}

/**
 * The Account's Storage view (owner 11-19/11-20, lab `storage-view-1119` scenes 1–3): one view, built once, opened
 * from Settings with no filter and from the Artifacts page and the quota notices filtered to Artifacts. It binds the
 * storage read owner (`storage.inventory.read`) and the Artifacts read owner; the body draws only what they report.
 */
export function AccountStorageView(props: Readonly<{ initialFilter: AccountStorageItemFilter }>): React.ReactElement {
  const [filter, setFilter] = React.useState<AccountStorageItemFilter>(props.initialFilter);
  // The kind filter is the read's own selection: the owner pages that kind, largest first.
  // The inventory follows committed Home changes independently of the header reads for this page.
  const selection = React.useMemo(() => (filter === 'all' ? undefined : { kinds: [filter] }), [filter]);
  const read = useStorageInventoryRead(selection);
  const availableFilter = filter !== 'all' && read.inventory !== null
    && !listAccountStorageItemKinds(read.inventory).some(kind => kind.id === filter) ? 'all' : filter;
  // Correct the selection before committing this render so the chips and the next inventory page both use All.
  if (availableFilter !== filter) setFilter(availableFilter);
  // Titles live in each Artifact's header: read exactly the page's Artifacts, never the whole library.
  const artifactIds = React.useMemo(() => readAccountStorageItemArtifactIds(read.items), [read.items]);
  const rows = useArtifactRows(artifactIds);
  const folders = usePromptLibraryCatalogSelection('folders', selectFolders, undefined,
    { rowOnly: true, enabled: artifactIds.length > 0 });
  // One exact-id header batch for the page's Artifacts this device has not read yet (the Artifacts read owner's
  // `refreshArtifactsByIds`); rows already in the store are not read again.
  const missing = React.useMemo(() => artifactIds.filter((_, index) => rows[index] === null), [artifactIds, rows]);
  const scope = useActiveServerAccountScope();
  const presented = useLayoutPresentationActive();
  const hasPluginCollections = read.items.some(item => item.location.kind === 'pluginCollection');
  const availability = usePluginAccountAvailabilityReader(presented && hasPluginCollections ? scope : null);
  const pluginCatalog = availability?.readInstalledPlugins();
  const installedPlugins = pluginCatalog?.kind === 'available' ? pluginCatalog.plugins : undefined;
  const pluginCatalogComplete = pluginCatalog?.kind === 'available' && pluginCatalog.completeness === 'complete';
  const { answers: settledHeaders, failed: failedHeaders, failure: headerFailure, retry: retryHeaders } =
    useStorageExactDemand(scope, missing, readArtifactHeaders);
  // A Discussion file's name and where it lives are in its message: one exact read for the page's messages, never one
  // per file or per Discussion, and no Discussion is opened for it.
  const exact = useDiscussionStorageExactMessages(scope, read.items);
  const retryExact = exact.retry;
  const exactFailure = exact.failure;
  const retryNames = React.useCallback(() => {
    retryHeaders?.();
    retryExact?.();
  }, [retryExact, retryHeaders]);
  const authorLabel = useDiscussionStorageAuthorLabel(scope);
  const accountId = scope?.accountId ?? null;
  const files = React.useMemo(() => ({
    exact, accountId,
    from: (message: DiscussionStorageMessage, own: boolean) => own
      ? t('artifacts.browser.storageView.items.fromYou')
      : t('artifacts.browser.storageView.items.fromAuthor', { author: authorLabel(message) }),
  }), [accountId, authorLabel, exact]);
  const items = React.useMemo(() => {
    const headers = new Map<string, AccountStorageArtifactHeader>();
    for (const [index, id] of artifactIds.entries()) {
      const header = rows[index];
      // A settled missing header can be called Untitled. A failed read still has a Retry.
      if (header) headers.set(id, header);
      else if (settledHeaders.has(id)) headers.set(id, null);
      else if (failedHeaders.has(id)) headers.set(id, 'failed');
    }
    return projectAccountStorageItems(read.items, headers, folders, files, { plugins: installedPlugins, complete: pluginCatalogComplete });
  }, [artifactIds, failedHeaders, files, folders, installedPlugins, pluginCatalogComplete, read.items, rows, settledHeaders]);
  return (
    <AccountStorageBody inventory={read.inventory} status={read.status} failure={read.failure} onRetry={read.retry} items={items}
      filter={availableFilter} onFilter={setFilter} onMore={read.more} loadingMore={read.loadingMore}
      moreFailure={read.moreFailure} namesFailure={headerFailure ?? exactFailure} onRetryNames={retryNames} onChanged={read.retry}
      history={<PlanHistorySection />} />
  );
}

/** The view over the numbers and items it is given (the route binds the owners; `/dev/storage` binds fixtures). */
export function AccountStorageBody(
  props: Readonly<{
    inventory: StorageInventoryV1 | null;
    status: 'loading' | 'ready' | 'failed';
    failure?: ArtifactActionFailure | null;
    onRetry: () => void;
    /** The owner's page(s), in its order, joined with the Artifact headers this device read. */
    items: readonly AccountStorageItem[];
    filter: AccountStorageItemFilter;
    onFilter: (filter: AccountStorageItemFilter) => void;
    /** Reads the owner's next page; `null` when it has none. */
    onMore: (() => void) | null;
    loadingMore?: boolean;
    /** The owner refused the next page: the listed items stay, and the foot says so with Retry (`onMore` again). */
    moreFailure?: ArtifactActionFailure | null;
    /** A page's names could not be read: one line says so with Retry (`onRetryNames`). */
    namesFailure?: ArtifactActionFailure | null;
    onRetryNames?: (() => void) | null;
    /** A deletion from a row settled: the owner's numbers are read again. */
    onChanged?: () => void;
    /** The specimen's Map state; the person picks List or Map on a wide page. */
    initialShape?: 'list' | 'map';
    /** Your history on this server (sessions, pins and the way out), under the capacity it shares. */
    history?: React.ReactNode;
  }>,
): React.ReactElement {
  usePreferredLanguage();
  const router = useRouter();
  const phone = useDeviceType() === 'phone';
  const { inventory, status, filter, onFilter } = props;
  const [shape, setShape] = React.useState<'list' | 'map'>(props.initialShape ?? 'list');
  // The view's own controls are current-context commands, so an agent drives them the way a press does.
  const commands = useCurrentUiContextLocalCommands(React.useMemo(() => [
    ...(phone ? [] : [{
      key: STORAGE_SHAPE_COMMAND,
      title: t('artifacts.browser.storageView.items.shapeLabel'),
      description: 'Show the biggest stored items as {value: "list" | "map"}.',
      invoke(input: unknown) {
        const value = readRecord(input).value;
        if (value !== 'list' && value !== 'map') return false;
        setShape(value);
      },
    }]),
    {
      key: STORAGE_FILTER_COMMAND,
      title: t('artifacts.browser.storageView.items.filterLabel'),
      description: `Narrow the biggest stored items to one kind with {value: "all" | ${StorageInventoryKindV1Schema.options.map((kind) => `"${kind}"`).join(' | ')}}.`,
      invoke(input: unknown) {
        const value = readRecord(input).value;
        if (value !== 'all' && parseAccountStorageItemFilter(value) === 'all') return false;
        onFilter(value === 'all' ? 'all' : parseAccountStorageItemFilter(value));
      },
    },
  ], [onFilter, phone]), { unbound: 'local' });
  const chooseShape = React.useCallback((value: 'list' | 'map') => { void commands.invoke(STORAGE_SHAPE_COMMAND, { value }); }, [commands]);
  const chooseFilter = React.useCallback((value: AccountStorageItemFilter) => { void commands.invoke(STORAGE_FILTER_COMMAND, { value }); }, [commands]);
  const limit = projectArtifactLimit(inventory);
  const coldFailure = status === 'failed' && inventory === null;
  const empty = status === 'ready' && inventory !== null && isAccountStorageEmpty(inventory) && props.items.length === 0;
  const showBiggest = React.useCallback(() => chooseFilter('artifacts'), [chooseFilter]);
  // A kind's row narrows the list to it (lab: "A row filters the collection below").
  const openKind = chooseFilter;
  // The items' selection store, handed up so the bar stands in the page's frame, not in its scroll content.
  const [selectionStore, setSelectionStore] = React.useState<ListMultiSelectionStore | null>(null);
  return (
    <StorageItemCommandsProvider limit={limit} onChanged={props.onChanged}>
    <View style={stylesheet.frame}>
    <ItemList pageColumn="wide" style={stylesheet.list} testID="storage:view">
      <SettingsPageHeader
        title={t('artifacts.browser.storageView.title')}
        description={t('artifacts.browser.storageView.description')}
      />
      {/* Over the limit: the shipped notice says the cause once; its action lists the biggest Artifacts here. */}
      {limit?.state === 'full' ? (
        <ArtifactQuotaNotice
          testID="storage:quota"
          standing="full"
          placement="page-section"
          quota={{
            budget: 'account',
            usedBytes: limit.usedBytes,
            limitBytes: limit.limitBytes,
          }}
          usageAction={{
            label: t('artifacts.browser.storageView.showBiggest'),
            onPress: showBiggest,
          }}
        />
      ) : null}
      {coldFailure ? (
        <StorageFirstReadFailureSection testID="storage" failure={props.failure} onRetry={props.onRetry} />
      ) : <AccountStorageSay inventory={inventory} />}
      <ItemGroup testID="storage:capacity">
        {status === 'ready' && props.failure ? (
          <StorageReadRetryLine testID="storage:refresh-failed" failure={props.failure} onRetry={props.onRetry}
            reason={t('surfaceState.couldNotUpdate')} />
        ) : null}
        <AccountCapacityRow
          inventory={inventory}
          unread={coldFailure}
          showDivider={limit !== null}
        />
        {limit ? <ArtifactLimitRow limit={limit} /> : null}
      </ItemGroup>
      {props.history ?? null}
      {empty ? (
        <ItemGroup>
          <EmptyState
            testID="storage:empty"
            layout="inline"
            iconName="hard-drives"
            title={t('artifacts.browser.storageView.empty.title')}
            subtitle={t('artifacts.browser.storageView.empty.body')}
            primaryAction={{
              label: t('artifacts.browser.storageView.empty.action'),
              onPress: () => router.push('/artifacts' as never),
              testID: 'storage:empty:artifacts',
            }}
          />
        </ItemGroup>
      ) : (
        <>
          <AccountStorageKinds
            inventory={inventory}
            unread={coldFailure}
            compact={phone}
            filter={filter}
            onOpen={openKind}
          />
          {coldFailure ? null : <AccountStorageItems
            items={props.items}
            loading={status === 'loading'}
            readFailure={status === 'failed' ? props.failure ?? null : null}
            onRetry={props.onRetry}
            kinds={listAccountStorageItemKinds(inventory)}
            filter={filter}
            onFilter={chooseFilter}
            shape={phone ? 'list' : shape}
            onShape={phone ? undefined : chooseShape}
            onMore={props.onMore}
            loadingMore={props.loadingMore === true}
            moreFailure={props.moreFailure ?? null}
            namesFailure={props.namesFailure ?? null}
            onRetryNames={props.onRetryNames ?? null}
            compact={phone}
            onSelectionStore={setSelectionStore}
          />}
          <AccountStorageAsk />
        </>
      )}
      {selectionStore ? <SelectionActionBarReserve store={selectionStore} /> : null}
    </ItemList>
    {selectionStore ? <StorageItemSelection store={selectionStore} items={props.items} onChanged={props.onChanged} /> : null}
    </View>
    </StorageItemCommandsProvider>
  );
}

/** The opening sentence leads with the limit when it is near. */
function AccountStorageSay({ inventory }: Readonly<{ inventory: StorageInventoryV1 | null }>) {
  if (inventory === null) {
    // The sentence's line is reserved while the read is out, so nothing under it moves when it lands.
    return (
      <ItemGroup surface="none" header="none">
        <View
          style={stylesheet.sayPending}
          accessible
          accessibilityLabel={t('artifacts.browser.storageView.say.loading')}
          testID="storage:sayPending"
        >
          <StorageSizePending width={320} />
        </View>
      </ItemGroup>
    );
  }
  const say = describeAccountStorage(inventory);
  if (say.kind === 'none') return null;
  if (say.kind === 'near') {
    return (
      <StorageSaySection
        testID="storage:say"
        tone="warning"
        lead={t('artifacts.browser.storageView.say.nearlyFull')}
        text={t('artifacts.browser.storageView.say.nearBody', {
          used: formatBytes(say.limit.usedBytes),
          limit: formatBytes(say.limit.limitBytes),
        })}
      />
    );
  }
  if (say.largest === null) return null;
  const kind = t(`artifacts.browser.storageView.kinds.names.${say.largest}`);
  return (
    <StorageSaySection
      testID="storage:say"
      text={say.mostly
        ? t('artifacts.browser.storageView.say.mostly', { kind })
        : t('artifacts.browser.storageView.say.largest', { kind })}
    />
  );
}

/** A kind's legend entry: its mark (the shared storage owner's colour and pattern) beside its short name. */
function kindSegment(id: AccountStorageKindId, mark: StorageKindMark, label: string, value: number | null): CompositionSegment {
  return { id, label, value, color: mark.color, ...(mark.hatched ? { pattern: 'hatched' as const } : {}) };
}

/** Row 1 of the capacity sheet: the whole Account, always (owner Q1 = A). */
function AccountCapacityRow(
  props: Readonly<{
    inventory: StorageInventoryV1 | null;
    /** The read failed with nothing retained: the figure says it is not known, it does not shimmer on. */
    unread: boolean;
    showDivider: boolean;
  }>,
) {
  const marks = useStorageKindMarks();
  const kinds = projectShownAccountStorageKinds(props.inventory);
  const inventory = props.inventory;
  const legend = React.useMemo(
    (): CompositionSegment[] =>
      kinds.map((kind) => kindSegment(kind.id, marks[kind.id],
        // A kind the Home does not measure says so in its legend entry ("Picture size not recorded").
        kind.bytes === null
          ? `${t(`artifacts.browser.storageView.kinds.shortNames.${kind.id}`)} ${t('artifacts.browser.storageView.account.unmeasured')}`
          : t(`artifacts.browser.storageView.kinds.shortNames.${kind.id}`),
        kind.bytes)),
    [marks, kinds],
  );
  // The owner's total sums every measured kind, images included; only a kind whose size is not recorded stays off the bar.
  const bar = React.useMemo(
    () => legend.filter((segment) => segment.value !== null),
    [legend],
  );
  if (inventory === null) {
    return (
      <View style={stylesheet.capacityPending} testID="storage:account">
        <View style={stylesheet.capacityPendingHead}>
          <Text style={stylesheet.capacityTitle}>
            {t('artifacts.browser.storageView.account.title')}
          </Text>
          {props.unread ? <Text style={stylesheet.capacityTitle}>—</Text> : <StorageSizePending width={96} />}
        </View>
        <View style={stylesheet.capacityPendingBar} />
        {/* The legend's line and the note's line, so nothing under the row moves when the sizes land. */}
        {props.unread ? null : (
          <View style={stylesheet.capacityPendingLines}>
            <View style={stylesheet.capacityPendingLine}><StorageSizePending width={260} /></View>
            <View style={stylesheet.capacityPendingLine}><StorageSizePending width={210} /></View>
          </View>
        )}
      </View>
    );
  }
  const size = formatBytes(inventory.totalBytes);
  const atLeast = inventory.unmeasuredKinds.length > 0;
  return (
    <StorageCapacityRow
      testID="storage:account"
      showDivider={props.showDivider}
      title={t('artifacts.browser.storageView.account.title')}
      figure={{
        strong: size,
        rest: atLeast
          ? t('artifacts.browser.storageView.account.storedAtLeast')
          : t('artifacts.browser.storageView.account.stored'),
      }}
      label={t('artifacts.browser.storageView.account.barLabel', { size })}
      total={Math.max(1, inventory.totalBytes)}
      barSegments={bar}
      legendSegments={legend}
      formatValue={formatBytes}
    >
      {inventory.artifactLimitBytes === null ? (
        <StorageCapacityNote
          testID="storage:noLimit"
          text={t('artifacts.browser.storageView.account.noLimit')}
        />
      ) : null}
    </StorageCapacityRow>
  );
}

/** Row 2: the Artifact limit, only when the server reports one (owner Q1 = A); amber near and over it. */
function ArtifactLimitRow(props: Readonly<{ limit: ArtifactLimitStanding }>) {
  const { theme } = useUnistyles();
  const { limit } = props;
  const speaks = limit.state !== 'neutral';
  const fill = speaks
    ? theme.colors.state.warning.foreground
    : usageSignatureAccent(theme);
  const counted = Math.min(limit.usedBytes, limit.limitBytes);
  const bar = React.useMemo(
    (): CompositionSegment[] => [
      {
        id: 'artifacts',
        label: t('artifacts.browser.storageView.limit.counted'),
        value: counted,
        color: fill,
      },
      {
        id: 'free',
        label: t('artifacts.browser.storageView.limit.nothingLeft'),
        value: limit.leftBytes,
        color: theme.colors.border.default,
      },
    ],
    [counted, fill, limit.leftBytes, theme.colors.border.default],
  );
  const legend = React.useMemo(
    (): CompositionSegment[] => [
      {
        id: 'artifacts',
        label: t('artifacts.browser.storageView.limit.counted'),
        value: limit.usedBytes,
        color: fill,
      },
      {
        id: 'free',
        label:
          limit.leftBytes > 0
            ? t('artifacts.browser.storageView.limit.left', {
                size: formatBytes(limit.leftBytes),
              })
            : t('artifacts.browser.storageView.limit.nothingLeft'),
        value: null,
        color: theme.colors.border.default,
      },
    ],
    [fill, limit.leftBytes, limit.usedBytes, theme.colors.border.default],
  );
  const used = formatBytes(limit.usedBytes);
  const whole = formatBytes(limit.limitBytes);
  return (
    <StorageCapacityRow
      testID="storage:limit"
      title={t('artifacts.browser.storageView.limit.title')}
      figure={
        limit.state === 'full'
          ? {
              strong: used,
              rest: t('artifacts.browser.storageView.limit.fullOf', {
                limit: whole,
              }),
              tone: 'warning',
            }
          : {
              strong: formatBytes(limit.leftBytes),
              rest: t('artifacts.browser.storageView.limit.leftOf', {
                limit: whole,
              }),
              ...(speaks ? { tone: 'warning' as const } : {}),
            }
      }
      label={t('artifacts.browser.storageView.limit.barLabel', {
        used,
        limit: whole,
      })}
      total={Math.max(1, limit.limitBytes)}
      barSegments={bar}
      legendSegments={legend}
      formatValue={formatBytes}
    >
      <StorageCapacityNote
        text={t('artifacts.browser.storageView.limit.note')}
      />
    </StorageCapacityRow>
  );
}

/** What's stored: one breakdown row per kind (the shared Machines › Storage row), each a bar against the largest. */
function AccountStorageKinds(
  props: Readonly<{
    inventory: StorageInventoryV1 | null;
    unread: boolean;
    compact: boolean;
    filter: AccountStorageItemFilter;
    onOpen: (id: AccountStorageKindId) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const marks = useStorageKindMarks();
  // Kinds holding 0 B are left out; a kind whose size is not recorded stays and says so.
  const kinds = projectShownAccountStorageKinds(props.inventory);
  const largest = kinds.reduce(
    (max, kind) => Math.max(max, kind.bytes ?? 0),
    0,
  );
  return (
    <ItemGroup
      testID="storage:kinds"
      title={t('artifacts.browser.storageView.kinds.title')}
      titleAccessory={
        props.compact ? undefined : (
          <Text style={stylesheet.sectionNote}>
            {t('artifacts.browser.storageView.kinds.note')}
          </Text>
        )
      }
    >
      {kinds.map((kind, index) => (
        <AccountStorageKindRow
          key={kind.id}
          kind={kind}
          pending={props.inventory === null && !props.unread}
          unread={props.inventory === null && props.unread}
          largest={largest}
          mark={marks[kind.id]}
          compact={props.compact}
          selected={props.filter === kind.id}
          showDivider={index < kinds.length - 1}
          icon={
            <Icon
              name={KIND_ICONS[kind.id]}
              size={18}
              color={theme.colors.text.secondary}
            />
          }
          onOpen={kind.bytes !== null && kind.bytes > 0 ? props.onOpen : undefined}
        />
      ))}
    </ItemGroup>
  );
}

function AccountStorageKindRow(
  props: Readonly<{
    kind: AccountStorageKind;
    pending: boolean;
    /** The read failed: no size, and no claim that the Home does not record it. */
    unread: boolean;
    largest: number;
    mark: StorageKindMark;
    compact: boolean;
    selected: boolean;
    showDivider: boolean;
    icon: React.ReactNode;
    onOpen?: (id: AccountStorageKindId) => void;
  }>,
) {
  const { kind, onOpen } = props;
  const measured = !props.pending && !props.unread;
  const unmeasured = measured && kind.bytes === null;
  const footprint = measured && kind.id === 'discussionAttachments' && kind.bytes !== null
    ? presentStorageFootprint(kind.bytes)
    : null;
  const trailing = unmeasured ? (
    <StorageBreakdownTrailingText
      text={t('artifacts.browser.storageView.kinds.sizeNotRecorded')}
    />
  ) : footprint ? (
    <StorageBreakdownTrailingText text={footprint.overhead} />
  ) : kind.id === 'accountPets' && measured ? (
    <StorageBreakdownTrailingText
      text={t('artifacts.browser.storageView.kinds.petsLimit', {
        limit: formatBytes(PET_PACKAGE_LIMITS_V1.maxImportedPetBytesPerAccount),
      })}
    />
  ) : null;
  const open = React.useCallback(() => onOpen?.(kind.id), [kind.id, onOpen]);
  return (
    <StorageBreakdownRow
      testID={`storage:kind:${kind.id}`}
      icon={props.icon}
      title={t(`artifacts.browser.storageView.kinds.names.${kind.id}`)}
      facts={kindFacts(kind)}
      bytes={props.pending ? null : kind.bytes}
      largest={props.largest}
      barColor={props.mark.color}
      hatched={props.mark.hatched}
      size={
        props.pending
          ? null
          : kind.bytes === null
            ? '—'
            : footprint?.size ?? formatBytes(kind.bytes)
      }
      trailing={trailing}
      compact={props.compact}
      selected={props.selected}
      showDivider={props.showDivider}
      onPress={onOpen ? open : undefined}
    />
  );
}

/** A kind's line under its name, with its count where the owner reports one ("214 Artifacts · documents, boards and files"). */
function kindFacts(kind: AccountStorageKind): string {
  if (kind.count === null) return t(`artifacts.browser.storageView.kinds.facts.${kind.id}`);
  return t(`artifacts.browser.storageView.kinds.countedFacts.${kind.id}`, { count: kind.count });
}

const ItemCommandsContext = React.createContext<Readonly<{
  open: (item: AccountStorageItem) => void;
  openHistory: ReturnType<typeof useArtifactOperations>['openHistory'];
  deleteArtifact: ReturnType<typeof useArtifactOperations>['removeArtifact'];
  removeFile: ReturnType<typeof useRemoveDiscussionFile>['run'];
  trim: ReturnType<typeof useTrimOldVersions>['run'];
  activity: ReturnType<typeof useArtifactRowActivity>;
}> | null>(null);

/** The collection rows and the page-framed selection bar share one set of mounted operations. */
function StorageItemCommandsProvider({ children, limit, onChanged }: React.PropsWithChildren<{
  limit: ArtifactLimitStanding | null;
  onChanged?: () => void;
}>) {
  const router = useRouter();
  const scope = useActiveServerAccountScope();
  const serverId = scope?.serverId ?? null;
  const artifactOperations = useArtifactOperations(null);
  const removeFile = useRemoveDiscussionFile(scope, onChanged);
  const trim = useTrimOldVersions(limit);
  const open = React.useCallback((item: AccountStorageItem) => {
    const route = itemRoute(item, serverId);
    if (route) router.push(route as never);
  }, [router, serverId]);
  const pending = React.useMemo(() => new Set([
    ...[...artifactOperations.deletingArtifactIds].map(id => 'delete:' + id),
    ...[...trim.pendingRows].map(key => 'trim:' + key),
    ...[...removeFile.pendingFiles].map(key => 'remove:' + key),
  ]), [artifactOperations.deletingArtifactIds, trim.pendingRows, removeFile.pendingFiles]);
  const activity = useArtifactRowActivity(pending);
  const openHistory = useEventCallback(artifactOperations.openHistory);
  const deleteArtifact = useEventCallback(artifactOperations.removeArtifact);
  const remove = useEventCallback(removeFile.run);
  const trimVersions = useEventCallback(trim.run);
  const commands = React.useMemo(() => ({ open, openHistory, deleteArtifact, removeFile: remove, trim: trimVersions, activity }),
    [open, openHistory, deleteArtifact, remove, trimVersions, activity]);
  return <ItemCommandsContext.Provider value={commands}>{children}</ItemCommandsContext.Provider>;
}

/** Biggest items: the shared Collection table in its rounded sheet; rows on a phone; the treemap as a desktop option. */
function AccountStorageItems(
  props: Readonly<{
    items: readonly AccountStorageItem[];
    loading: boolean;
    readFailure: ArtifactActionFailure | null;
    onRetry: () => void;
    /** The kinds the owner reports holding anything, with their counts: the filter's choices. */
    kinds: readonly AccountStorageKind[];
    filter: AccountStorageItemFilter;
    onFilter: (filter: AccountStorageItemFilter) => void;
    shape: 'list' | 'map';
    onShape?: (shape: 'list' | 'map') => void;
    onMore: (() => void) | null;
    loadingMore: boolean;
    moreFailure: ArtifactActionFailure | null;
    namesFailure: ArtifactActionFailure | null;
    onRetryNames: (() => void) | null;
    compact: boolean;
    /** Receives the items' selection store; the page draws its bar in its own frame. */
    onSelectionStore: (store: ListMultiSelectionStore | null) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const marks = useStorageKindMarks();
  const { open } = React.useContext(ItemCommandsContext)!;
  // The owner's pages as they are: already narrowed to the chosen kind and in its order.
  const page = props.items;
  const largest = page.reduce((max, item) => Math.max(max, item.listedBytes ?? 0), 0);
  const pageRef = React.useRef(page);
  pageRef.current = page;
  const model = useHappierCollection<AccountStorageItem>({
    items: page,
    keyOf: readItemKey,
    selection: 'multiple',
    openKey: null,
    onOpenChange: React.useCallback(
      (key: string | null) => {
        const item = key
          ? pageRef.current.find((entry) => entry.key === key)
          : undefined;
        if (item) open(item);
      },
      [open],
    ),
  });
  const { onSelectionStore } = props;
  const selectionStore = model.selectionStore ?? null;
  React.useLayoutEffect(() => {
    onSelectionStore(selectionStore);
    return () => onSelectionStore(null);
  }, [onSelectionStore, selectionStore]);
  // Kind tells rows apart only where they can differ: All, and Artifacts (a document, a board, a video). A filter to one
  // single-item kind (Old versions, Attachments) would say the same word on every row.
  const kindVaries = props.filter === 'all' || props.filter === 'artifacts';
  // One name per item, on the table, the phone list and the Map alike.
  const rowTitle = React.useCallback((item: AccountStorageItem) =>
    kindVaries && item.artifactFallback ? artifactFallbackTitle(item.artifactFallback) : itemTitle(item, false),
  [kindVaries]);
  const fields = React.useMemo(
    (): CollectionField<AccountStorageItem>[] => [
      ...(kindVaries ? [{
        key: 'kind',
        title: t('artifacts.browser.storageView.items.kind'),
        minWidth: 110,
        priority: 1,
        render: (item: AccountStorageItem) => (
          <Text style={stylesheet.cell} numberOfLines={1}>
            {itemKindSaid(item, rowTitle(item)) ? null : itemKindLabel(item)}
          </Text>
        ),
      }] : []),
      {
        key: 'changed',
        title: t('artifacts.browser.storageView.items.changed'),
        minWidth: 90,
        priority: 2,
        render: (item) => (
          <Text style={stylesheet.cell} numberOfLines={1}>
            {item.createdAt ? formatStorageDay(item.createdAt) : ''}
          </Text>
        ),
      },
      {
        key: 'size',
        title: t('artifacts.browser.storageView.items.size'),
        minWidth: 170,
        priority: 3,
        align: 'end',
        render: (item) => <ItemSize item={item} bar largest={largest} mark={marks[item.kind]} />,
      },
    ],
    [kindVaries, largest, marks, rowTitle],
  );
  const anatomy = React.useMemo(
    (): CollectionAnatomy<AccountStorageItem> => ({
      glyph: (item) => (
        <Icon name={itemIcon(item)} size={16} color={theme.colors.text.secondary} />
      ),
      title: rowTitle,
      // An Artifact's header is still being read for this page: its name shimmers in place.
      titlePending: (item) => item.pending,
      titleTruncates: !props.compact,
      titleSuffix: (item) => itemLocation(item),
      byline: (item) => props.compact ? (
        <View style={stylesheet.phoneLine}>
          <View style={stylesheet.phoneFacts}>
            <Text testID={`storage:item:${item.key}:line`} style={[stylesheet.where, stylesheet.grow]} numberOfLines={1}>
              {[itemKindSaid(item, rowTitle(item)) ? null : itemKindLabel(item), itemLocation(item)].filter(Boolean).join(' · ')}
            </Text>
            <ItemSize item={item} />
          </View>
          {item.listedBytes === undefined ? null : (
            <StorageSizeMeter label={rowTitle(item)} bytes={item.listedBytes} largest={largest}
              hatched={marks[item.kind].hatched} color={marks[item.kind].color} />
          )}
        </View>
      ) : itemLocation(item) === null ? null : (
        <Text testID={`storage:item:${item.key}:line`} style={stylesheet.where} numberOfLines={1}>{itemLocation(item)}</Text>
      ),
      fields,
      accessibilityLabel: (item) =>
        t('artifacts.browser.storageView.items.rowLabel', {
          name: item.pluginCollectionName ? itemTitle(item) : rowTitle(item),
          kind: itemKindLabel(item),
          size:
            item.listedBytes === undefined
              ? t('artifacts.browser.storage.sizeUnknown')
              : formatBytes(item.listedBytes),
        }),
      testID: (item) => `storage:item:${item.key}`,
      columnTitles: { title: t('artifacts.browser.storageView.items.name') },
    }),
    [fields, largest, marks, props.compact, rowTitle, theme.colors.text.secondary],
  );
  const kinds = props.kinds;
  return (
    <>
      <ItemGroup
        testID="storage:items"
        surface="none"
        title={t('artifacts.browser.storageView.items.title')}
        titleAccessory={
          props.compact ? undefined : (
            <Text style={stylesheet.sectionNote}>
              {t('artifacts.browser.storageView.items.note')}
            </Text>
          )
        }
      >
        {kinds.length > 1 || props.onShape ? (
          <View style={stylesheet.tools}>
            {kinds.length > 1 ? (
              <SegmentedTabBar<AccountStorageItemFilter>
                role="tablist"
                presentation="pills"
                segmentSizing="content"
                accessibilityLabel={t(
                  'artifacts.browser.storageView.items.filterLabel',
                )}
                testIDPrefix="storage:filter"
                // A phone keeps the chips on one line that scrolls sideways, never a chip alone on a second line.
                {...(props.compact ? { overflow: 'scroll' as const } : {})}
                tabs={[
                  {
                    id: 'all',
                    label: t('artifacts.browser.storageView.items.all'),
                  },
                  // Each chip counts its kind across the inventory (lab "Artifacts 214"); no count when the owner omits it.
                  ...kinds.map((kind) => ({
                    id: kind.id,
                    label: t(
                      `artifacts.browser.storageView.kinds.shortNames.${kind.id}`,
                    ),
                    ...(kind.count === null ? {} : { count: String(kind.count) }),
                  })),
                ]}
                activeTabId={props.filter}
                onSelectTab={props.onFilter}
              />
            ) : null}
            <View style={stylesheet.grow} />
            {props.onShape ? (
              <SegmentedTabBar<'list' | 'map'>
                role="radiogroup"
                segmentSizing="content"
                iconPlacement="leading"
                accessibilityLabel={t(
                  'artifacts.browser.storageView.items.shapeLabel',
                )}
                testIDPrefix="storage:shape"
                tabs={(
                  [
                    ['list', 'list-bullets'],
                    ['map', 'squares-four'],
                  ] as const
                ).map(([id, icon]) => ({
                  id,
                  label: t(`artifacts.browser.storageView.items.${id}`),
                  icon: (
                    <Icon
                      name={icon}
                      size={14}
                      color={theme.colors.text.secondary}
                    />
                  ),
                }))}
                activeTabId={props.shape}
                onSelectTab={props.onShape}
              />
            ) : null}
          </View>
        ) : null}
      </ItemGroup>
      {/* The filter's first read lists nothing yet: the page's quiet failure line in the sheet's place, not the
          stale-content line, whose contract is a read that failed while what it read stays listed. */}
      {props.readFailure ? (
        <StorageFirstReadFailureSection testID="storage:items:read-failed" failure={props.readFailure} onRetry={props.onRetry}
          reason={t('artifacts.browser.storageView.items.readFailed')} />
      ) : (
      /* The Map and the table share one sheet (lab scene 1 Map): the picture, its key, then the same rows. */
      <ItemGroup header="none">
        {/* A failed name read heads the rows it leaves on the kind's label, on their sheet, as the foot's line does. */}
        {props.namesFailure && props.onRetryNames ? (
          <StorageReadRetryLine testID="storage:items:names-failed" failure={props.namesFailure} onRetry={props.onRetryNames}
            reason={t('artifacts.browser.storageView.items.namesFailed')} />
        ) : null}
        {props.shape === 'map' && page.length > 0 ? (
          <React.Suspense fallback={<View style={{ height: MAP_HEIGHT }} />}>
            <LazyAccountStorageTreemap items={page} onOpen={open} itemTitle={rowTitle} kindSegment={kindSegment} />
          </React.Suspense>
        ) : null}
          <CoreCollectionScope>
            <Collection<AccountStorageItem>
              testID="storage:collection"
              model={model}
              selection={{ multiple: { store: model.selectionStore! } }}
              anatomy={anatomy}
              useRowActions={useStorageItemRowActions}
              // The owner asked for delete from this view: each row's "…" shows at rest, at both widths.
              rowActionsAtRest
              accessibilityLabel={t(
                'artifacts.browser.storageView.items.listLabel',
              )}
              presentation={props.compact ? 'list' : 'table'}
              detail="none"
              scroll="page"
              minListWidth={LIST_MIN_WIDTH_PX}
              minDetailWidth={LIST_MIN_WIDTH_PX}
              preferredListRatio={1}
              loading={props.loading}
              loadingRows={LOADING_ROWS}
              empty={
                <EmptyState
                  testID="storage:items:none"
                  layout="line"
                  title={t('artifacts.browser.storageView.items.none')}
                />
              }
            />
          </CoreCollectionScope>
        {props.onMore && props.moreFailure ? (
          <StorageReadRetryLine testID="storage:items:more-failed" failure={props.moreFailure} onRetry={props.onMore}
            busy={props.loadingMore} reason={t('artifacts.browser.storageView.items.moreFailed')} />
        ) : props.onMore ? (
          <StorageShowMoreLink testID="storage:items:more" onPress={props.onMore} disabled={props.loadingMore} />
        ) : null}
      </ItemGroup>
      )}
    </>
  );
}

const NO_ITEM_ROW_COMMANDS = Object.freeze([]);

/**
 * A row's "…" (lab scenes 1 and 3), each through its Action and offered only where its owner admits it:
 * - an Artifact: Open, Show old versions, Delete (the Artifact operations owner's access decides; shipped confirmation);
 * - its old versions: Delete old versions (`artifact.revisions.trim`) only where the item's `viewerMayTrim` admits it;
 * - a Discussion file: Remove file (`discussion.attachment.remove`) only where the item's `viewerMayRemove` admits it
 *   (owner ruling Q2: the message's author or the Discussion's owner). The storage read owner decides both; the view
 *   never re-decides them.
 */
function useStorageItemRowActions(item: AccountStorageItem): CollectionRowActions {
  const commands = React.useContext(ItemCommandsContext);
  const artifact = item.row?.artifact ?? null;
  const canRead = artifact !== null && artifact.isDecrypted !== false;
  const canRemove = canRemoveArtifact(artifact);
  const location = item.location;
  const activityKey = location.kind === 'discussion' ? 'remove:' + discussionFileRemovalKey({
    discussionId: location.discussionId, messageId: location.messageId, blobId: location.attachmentId ?? item.id,
  }) : location.kind === 'artifact' ? item.kind === 'artifactOldVersions' ? 'trim:' + item.key : 'delete:' + location.artifactId : null;
  const busy = useArtifactRowBusy(commands?.activity, activityKey);
  const show = location.kind === 'discussion' && commands ? {
    key: 'storage.item.show_in_message',
    title: t('artifacts.browser.storageView.discussion.showInMessage'),
    description: itemTitle(item).trim() || undefined,
    invoke: () => commands.open(item),
  } : null;
  const history = location.kind !== 'discussion' && artifact && canRead && commands ? {
    key: 'storage.item.show_old_versions',
    title: t('artifacts.browser.storageView.items.showOldVersions'),
    description: itemTitle(item).trim() || undefined,
    invoke: () => commands.openHistory(artifact),
  } : null;
  const command = show ?? history;
  useCurrentUiContextLocalCommands(command ? [command] : NO_ITEM_ROW_COMMANDS, { contextKey: item.key });
  if (location.kind === 'discussion') {
    // Show in the message opens the file where it lives, for anyone who can see it; Remove only where the server admits it.
    return {
      busy,
      secondaryActions: [
        ...(show ? [{ id: 'show', label: show.title }] : []),
        ...(item.viewerMayRemove ? [{ id: 'remove', label: t('artifacts.browser.storageView.discussion.removeFile'), destructive: true, disabled: busy }] : []),
      ],
      onSecondaryAction: (id) => {
        if (id === 'show') show?.invoke();
        else if (id === 'remove') return commands?.removeFile({ discussionId: location.discussionId, messageId: location.messageId,
          blobId: location.attachmentId ?? item.id, name: itemTitle(item), bytes: item.bytes ?? 0,
          discussionTitle: item.discussionFile?.discussionTitle ?? null, own: item.discussionFile?.own === true });
      },
    };
  }
  if (item.kind === 'artifactOldVersions') {
    if (!history && !item.viewerMayTrim) return {};
    return {
      busy,
      secondaryActions: [
        ...(history ? [{ id: 'history', label: history.title }] : []),
        ...(item.viewerMayTrim ? [{ id: 'trim', label: t('artifacts.browser.storageView.items.deleteOldVersions'), destructive: true, disabled: busy }] : []),
      ],
      onSecondaryAction: (id) => {
        if (id === 'history') history?.invoke();
        else if (id === 'trim') return commands?.trim(item);
      },
    };
  }
  if (!artifact || (!history && !canRemove)) return {};
  return {
    busy,
    secondaryActions: [
      ...(history ? [{ id: 'open', label: t('common.open') }, { id: 'history', label: history.title }] : []),
      ...(canRemove ? [{ id: 'delete', label: t('artifacts.browser.storageView.items.deleteEllipsis'), destructive: true, disabled: busy }] : []),
    ],
    onSecondaryAction: (id) => {
      if (id === 'open') commands?.open(item);
      else if (id === 'history') history?.invoke();
      else if (id === 'delete') return commands?.deleteArtifact(artifact, true, false);
    },
  };
}

/** Selected cleanup delegates dispatch and per-row typed failures to the catalog's existing target path. */
function StorageItemSelection(props: Readonly<{ store: ListMultiSelectionStore; items: readonly AccountStorageItem[]; onChanged?: () => void }>) {
  const selected = useListMultiSelectionStoreSnapshot(props.store);
  useListSelectionBarPresence(props.store);
  const scope = useActiveServerAccountScope();
  const scopeKey = JSON.stringify([scope?.serverId, scope?.accountId]);
  React.useEffect(() => {
    const current = props.store.getSnapshot();
    props.store.updateScope({ scopeKey, visibleOrderedKeys: current.visibleOrderedKeys, eligibleKeys: current.eligibleKeys });
  }, [props.store, scopeKey]);
  const [running, setRunning] = React.useState(false);
  const commands = React.useContext(ItemCommandsContext);
  const forget = (key: string) => props.store.setSelectedKeys([...props.store.getSnapshot().selectedKeys].filter(value => value !== key));
  const rows = props.items.filter(item => selected.selectedKeys.has(item.key));
  const artifacts = rows.flatMap(item => {
    const artifact = item.row?.artifact ?? null;
    return item.kind === 'artifacts' && canRemoveArtifact(artifact) ? [{ item, artifact }] : [];
  });
  const versions = rows.filter(item => item.kind === 'artifactOldVersions' && item.viewerMayTrim);
  const files = rows.flatMap(item => item.location.kind === 'discussion' && item.viewerMayRemove ? [{ item, location: item.location }] : []);
  const run = async (verb: 'delete' | 'trim' | 'remove') => {
    if (running || !commands) return;
    let changedCount = 0;
    const target = (item: AccountStorageItem, mutate: () => Promise<ActionExecuteResult | null>) => ({
      label: itemTitle(item),
      execute: async () => {
        const result = await mutate();
        if (result?.ok) {
          changedCount += 1;
          forget(item.key);
        }
        return result;
      },
    });
    const targets = verb === 'delete'
      ? artifacts.map(({ item, artifact }) => target(item, () => commands.deleteArtifact(artifact, false, false, 'bulk')))
      : verb === 'trim' ? versions.map(item => target(item, () => commands.trim(item, false, 'bulk')))
        : files.map(({ item, location }) => target(item, () => commands.removeFile({
          discussionId: location.discussionId, messageId: location.messageId, blobId: location.attachmentId ?? item.id,
          name: itemTitle(item), bytes: item.bytes ?? 0, discussionTitle: item.discussionFile?.discussionTitle ?? null,
          own: item.discussionFile?.own === true,
        }, false, false, 'bulk')));
    if (!targets.length) return;
    setRunning(true);
    try {
      const lines = verb === 'delete'
        ? await Promise.all(artifacts.map(({ item, artifact }) => describeSelectedArtifactRemoval(itemTitle(item), artifact)))
        : targets.map(({ label }) => label);
      if (!await confirmSelectedRemoval(lines, verb === 'trim' ? t('artifacts.browser.storageView.confirm.trimConfirm')
        : verb === 'remove' ? t('artifacts.browser.storageView.confirm.removeConfirm') : t('artifacts.delete'),
        verb === 'delete' && artifacts.some(({ artifact }) => artifactRemovalWithdrawsPublicLink(artifact)))) return;
      const { executeCatalogActionTargets } = await import('@/components/sessions/actions/openCatalogAction');
      await executeCatalogActionTargets(targets);
      if (verb === 'remove' && changedCount > 0) props.onChanged?.();
    } catch (error) {
      alertActionFailure(presentArtifactActionFailure(readArtifactActionFailure(error), t('artifacts.deleteError')));
    } finally { setRunning(false); }
  };
  return <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.accountStorage} testID="storage:selection" visible={selected.count > 0}
    label={t('sessionsList.selectionSelectedCount', { count: selected.count })} count={selected.count}
    actions={[
      { id: 'delete', label: t('artifacts.delete'), testID: 'storage:selection:delete', emphasis: 'destructive', disabled: running || !artifacts.length,
        renderIcon: (color: string, size: number) => <Icon name="trash" size={size} color={color} />,
        busy: running, onPress: () => fireAndForget(run('delete'), { tag: 'StorageSelection.delete' }) },
      { id: 'trim', label: t('artifacts.browser.storageView.items.deleteOldVersions'), testID: 'storage:selection:trim', emphasis: 'destructive', disabled: running || !versions.length,
        renderIcon: (color: string, size: number) => <Icon name="clock-counter-clockwise" size={size} color={color} />,
        onPress: () => fireAndForget(run('trim'), { tag: 'StorageSelection.trim' }) },
      { id: 'remove', label: t('artifacts.browser.storageView.discussion.removeFile'), testID: 'storage:selection:remove', emphasis: 'destructive', disabled: running || !files.length,
        renderIcon: (color: string, size: number) => <Icon name="file-minus" size={size} color={color} />,
        onPress: () => fireAndForget(run('remove'), { tag: 'StorageSelection.remove' }) },
    ]} dismiss={{ label: t('common.cancel'), testID: 'storage:selection:dismiss', disabled: running, onPress: () => props.store.exit() }} />;
}

/** Clear an Artifact's retained versions through the mounted `artifact.revisions.trim`, after its confirmation. */
function useTrimOldVersions(limit: ArtifactLimitStanding | null) {
  const scope = useActiveServerAccountScope();
  const mounted = useMountedActionExecution(scope, { retainInvocation: true });
  const client = React.useMemo(() => scope ? createArtifactActionsClient(scope, createMountedArtifactActionExecute(mounted.execute)) : null,
    [scope, mounted.execute]);
  const trims = usePendingRows();
  const run = React.useCallback(async (target: AccountStorageItem, presentFailure = true,
    confirmation?: 'bulk'): Promise<ActionExecuteResult | null> => {
    const location = target?.location;
    if (!client || !target || location?.kind !== 'artifact' || target.kind !== 'artifactOldVersions' || trims.has(target.key)) return null;
    const { trimPreviewBytes, billedTrimPreviewBytes } = target;
    const limitAfter = limit && billedTrimPreviewBytes !== undefined
      ? { limitBytes: limit.limitBytes, leftBytes: Math.max(0, limit.limitBytes - Math.max(0, limit.usedBytes - billedTrimPreviewBytes)) }
      : null;
    const confirmed = confirmation === 'bulk' || await confirmTrimOldVersions({ title: itemTitle(target), freesBytes: trimPreviewBytes, limitAfter });
    if (!confirmed || !trims.begin(target.key)) return null;
    try {
      const outcome = await client.trimRevisions({ artifactId: location.artifactId }, { confirmed: true });
      if ('approvalId' in outcome) return null;
      if (!outcome.ok) {
        if (presentFailure) alertActionFailure(presentArtifactActionFailure(outcome.failure, t('artifacts.deleteError')));
        return { ...outcome.failure, ok: false, error: outcome.failure.error ?? outcome.failure.code, errorCode: outcome.failure.code };
      }
      return { ok: true, result: outcome.value };
    } finally { trims.end(target.key); }
  }, [trims, client, limit]);
  return { pendingRows: trims.pending, run };
}

/** The item's listed size through the size cell shared with the Artifacts table. */
function ItemSize(props: Readonly<{ item: AccountStorageItem; bar?: boolean; largest?: number; mark?: StorageKindMark }>) {
  return (
    <StorageSizeCell label={itemTitle(props.item)} bytes={props.item.listedBytes} largest={props.largest ?? 0} bar={props.bar === true}
      color={props.mark?.color} hatched={props.mark?.hatched === true} testID={`storage:item:${props.item.key}:size`}
      unknownLabel={t('artifacts.browser.storage.sizeUnknown')} />
  );
}

function readItemKey(item: AccountStorageItem): string {
  return item.key;
}

/** A name this device cannot decrypt says so; size, kind and date still come from the server (lab scene 2). */
function itemTitle(item: AccountStorageItem, includeCollectionQualifier = true): string {
  const collection = item.pluginCollectionName;
  if (collection) return includeCollectionQualifier && collection.qualifier ? `${collection.title} · ${collection.qualifier}` : collection.title;
  const artifact = item.row?.artifact;
  if (artifact) return artifact.isDecrypted === false ? t('artifacts.browser.storageView.items.nameNotReadable') : artifact.title || t('artifacts.untitled');
  if (item.location.kind === 'artifact' && !item.pending) return itemKindLabel(item);
  // A Discussion file is named in its message; one the Home left out says what it is.
  if (item.discussionFile?.name) return item.discussionFile.name;
  // The owner reports no name for these kinds: the row says what it is.
  switch (item.kind) {
    case 'discussionAttachments': case 'accountPets': case 'pluginCollections': case 'profilePictures': case 'avatars': case 'teamLogos':
      return t(`artifacts.browser.storageView.items.titles.${item.kind}`);
    default:
      return t('artifacts.untitled');
  }
}

function artifactFallbackTitle(fallback: NonNullable<AccountStorageItem['artifactFallback']>): string {
  if (!fallback.readable) return t('artifacts.browser.storageView.items.nameNotReadable');
  // The Home's words on a shared chart's notice are the check owner's.
  const source = fallback.notice?.source;
  const shared = source?.kind === 'host' && source.topic === 'shared_chart_check' ? sharedCheckNoticeText({ sharedChartCheck: source }, null) : null;
  return shared?.title ?? (fallback.title || t('artifacts.untitled'));
}

function itemKindLabel(item: AccountStorageItem): string {
  const row = item.row;
  if (item.kind === 'artifacts' && row && row.artifact.isDecrypted !== false) return artifactKindFact(classifyArtifactViewKind(row.artifact), readArtifactCodeLanguage(row.artifact)).label;
  // One item is one of its kind: "Attachment", not the kind's plural name the chips use.
  return t(`artifacts.browser.storageView.kinds.itemNames.${item.kind}`);
}

/** A row whose displayed title is already its kind says that kind once. */
function itemKindSaid(item: AccountStorageItem, title = itemTitle(item)): boolean {
  return !item.pending && title === itemKindLabel(item);
}

function itemIcon(item: AccountStorageItem): IconName {
  const row = item.row;
  if (item.kind === 'artifacts' && row) return artifactKindFact(classifyArtifactViewKind(row.artifact), readArtifactCodeLanguage(row.artifact)).icon;
  return KIND_ICONS[item.kind];
}

/**
 * Where an item lives, never its kind again: an Artifact and its old versions live in Artifacts (› its folder); a
 * Discussion file in its Discussion, from whoever sent it ("Checkout bug triage · from Mika Tanaka"). A file whose
 * message the Home left out says only that it is not available to the viewer, never why.
 */
function itemLocation(item: AccountStorageItem): string | null {
  if (item.pluginCollectionName?.qualifier) return item.pluginCollectionName.qualifier;
  if (item.messageUnavailable) return t('artifacts.browser.storageView.items.messageUnavailable');
  if (item.discussionFile) return [item.discussionFile.discussionTitle, item.discussionFile.from].filter(Boolean).join(' · ');
  if (item.location.kind === 'artifact' && item.folderName) {
    return `${t('artifacts.browser.storageView.items.where')} › ${item.folderName}`;
  }
  return null;
}

/** Where an item lives: its Artifact's own page, or its Discussion at its message. */
function itemRoute(item: AccountStorageItem, serverId: string | null): string | null {
  const artifact = item.row?.artifact;
  if (artifact) return opensInArtifactView(artifact) ? artifactViewRoute(artifact.id) : resolveArtifactOpenRoute(artifact);
  const location = item.location;
  if (location.kind === 'artifact' && item.artifactFallback?.notice) {
    return resolveInboxNoticePageRoute(location.artifactId, item.artifactFallback.notice, serverId ?? undefined);
  }
  // An approval request lives in the Inbox; the open route names its page there.
  const unlisted = item.artifactFallback?.artifact;
  if (unlisted?.isDecrypted && !opensInArtifactView(unlisted)) return resolveArtifactOpenRoute(unlisted);
  if (location.kind === 'discussion' && serverId !== null) {
    return buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId },
      discussionId: location.discussionId, messageId: location.messageId } });
  }
  return null;
}

const ASK_CARDS = ['free', 'artifacts', 'attachments'] as const;
const ASK_ICONS: Readonly<Record<(typeof ASK_CARDS)[number], IconName>> = {
  free: 'sparkle',
  artifacts: 'file-text',
  attachments: 'paperclip',
};

/** Ask an agent: three prompts that open an ordinary Session; the agent works through the same storage Actions. */
function AccountStorageAsk() {
  const ask = useAskAgentAboutStorage();
  return (
    <ItemGroup
      testID="storage:ask"
      surface="none"
      title={t('artifacts.browser.storageView.ask.title')}
      description={t('artifacts.browser.storageView.ask.note')}
    >
      <SelectionTiles
        variant="action"
        testIdPrefix="storage:ask"
        accessibilityLabel={t('artifacts.browser.storageView.ask.title')}
        options={ASK_CARDS.map((id) => ({
          id,
          icon: ASK_ICONS[id],
          title: t(`artifacts.browser.storageView.ask.${id}.title`),
          subtitle: t(`artifacts.browser.storageView.ask.${id}.body`),
        }))}
        onPress={(id) =>
          fireAndForget(
            ask(t(`artifacts.browser.storageView.ask.${id}.prompt`)),
          )
        }
      />
    </ItemGroup>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  frame: { flex: 1, minHeight: 0 },
  list: {
    paddingTop: 0,
  },
  sayPending: {
    marginTop: theme.space.s6,
    paddingVertical: theme.space.s4,
  },
  capacityPending: {
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s16,
    gap: theme.space.s10,
  },
  capacityPendingHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  capacityTitle: {
    ...Typography.default('semiBold'),
    ...happierPageTextMetrics('rowTitle'),
    color: theme.colors.text.primary,
  },
  capacityPendingBar: {
    height: theme.space.s10,
    borderRadius: theme.space.s4,
    backgroundColor: theme.colors.border.default,
  },
  capacityPendingLines: {
    marginTop: theme.space.s8 - theme.space.s10,
    gap: theme.space.s6,
  },
  capacityPendingLine: {
    height: happierPageTextMetrics('meta').lineHeight,
    justifyContent: 'center',
  },
  sectionNote: {
    ...Typography.default(),
    ...happierPageTextMetrics('sectionDescription'),
    color: theme.colors.text.secondary,
  },
  tools: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    flexWrap: 'wrap',
  },
  grow: {
    flex: 1,
  },
  cell: {
    ...Typography.default(),
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.secondary,
  },
  where: {
    ...Typography.default(),
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.secondary,
  },
  phoneLine: {
    gap: theme.space.s6,
  },
  phoneFacts: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
}));
