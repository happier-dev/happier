import * as React from 'react';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import type { StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';

import { useMachineTabCompactLayout } from '@/components/machines/page/useMachineTabCompactLayout';
import { useMachineTabFacts } from '@/components/machines/page/useMachineTabFacts';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useMachineStorageItems, type MachineStorageItemsHookResult } from '@/sync/domains/machines/storage/useMachineStorageItems';
import { useMachineStorageSummary } from '@/sync/domains/machines/storage/useMachineStorageSummary';
import type { SessionDisplayNameSource } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { readableSessionDisplayTitle, useSessionDisplayTitles } from '@/utils/sessions/sessionDisplayTitle';
import { readSessionOwnTitle } from '@/utils/sessions/sessionUtils';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';

import { StorageSayLine } from '@/components/storage/StorageSayLine';
import { StoragePageHead } from './StoragePageHead';
import {
  StorageCollectToggle,
  useStorageCollect,
  type StorageCollectController,
} from './StorageCollectToggle';
import { StorageItemRow } from './StorageItemRow';
import { StoragePileDock } from './StoragePileDock';
import { renderStorageListState, StorageReadNotice } from './StorageReadNotice';
import { describeStorageVerdict, storageEvidenceLabel, storageWorktreeActivityLabel } from './storageReasonPresentation';
import { StorageVolumeRow } from './StorageVolumes';
import { describeStorageFailure, selectStorageHeadlineVolume } from './storageViewModel';

type Filter = 'all' | 'canDelete' | 'keep';
type Sort = 'size' | 'used' | 'name';
/** Rows shown per Project before "Show all"; the rest stay one press away. */
const GROUP_PREVIEW_ROWS = 12;

/** What a worktree is known by: its branch, which says more than that Git knows the folder; without that fact, its evidence. */
function worktreeEvidence(row: StorageItemV1): readonly string[] {
  return row.worktreeBranch === undefined ? row.evidence.map(storageEvidenceLabel) : [row.worktreeBranch ?? t('files.detachedHead')];
}

/** A worktree's Project: the repository its `.dev/worktree` folder sits in (the main checkout is itself). */
export function repositoryOf(path: string): string {
  const match = /^(.*?)[\\/]\.dev[\\/]worktree[\\/]/u.exec(path);
  return (match ? match[1]! : path).replace(/[\\/]+$/u, '');
}
function nameOf(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).pop() ?? path;
}
const canDelete = (item: StorageItemV1) =>
  item.verdict === 'safe' || item.verdict === 'caution';
const keep = (item: StorageItemV1) => item.verdict === 'keep';

/**
 * Worktrees (plan 40 STO-7/8, lab `rs` W / Wp): every Happier-created worktree grouped by Project,
 * largest first, each with exactly one reason — Keep (main checkout, in use, changed files, unpushed
 * commits, unsaved edits, open PR), Can delete, or Check first with "Check now". Ticking collects; a
 * Project header collects all that can go. The disk's bar stays above so its ghost is in view.
 */
export const StorageWorktreesPage = React.memo(function StorageWorktreesPage(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    onBack: () => void;
    onOpenAdminAccess?: () => void;
  }>,
) {
  const language = usePreferredLanguage();
  const layout = useMachineTabCompactLayout();
  const target = { machineId: props.machineId, serverId: props.serverId };
  const summary = useMachineStorageSummary(target);
  const list = useMachineStorageItems({ ...target, list: 'worktrees' });
  const collect = useStorageCollect({ ...target, readOnly: summary.offline });
  const { homeDir } = useMachineTabFacts(props.serverId, props.machineId);
  const [filter, setFilter] = React.useState<Filter>('all');
  const [sort, setSort] = React.useState<Sort>('size');
  const [query, setQuery] = React.useState('');
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(
    new Set(),
  );
  const items = list.page?.items ?? [];
  const counts = React.useMemo(
    () => ({
      all: items.length,
      canDelete: items.filter(canDelete).length,
      keep: items.filter(keep).length,
    }),
    [items],
  );
  const groups = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    const shown = items.filter(
      (item) =>
        (filter === 'all' || (filter === 'canDelete' ? canDelete(item) : keep(item))) &&
        (!needle ||
          item.title.toLowerCase().includes(needle) ||
          worktreeEvidence(item).some((line) => line.toLowerCase().includes(needle))),
    );
    const order = (a: StorageItemV1, b: StorageItemV1) =>
      sort === 'name'
        ? a.title.localeCompare(b.title)
        : sort === 'used'
          ? (a.lastUsedAt ?? a.lastChangedAt ?? 0) -
            (b.lastUsedAt ?? b.lastChangedAt ?? 0)
          : b.size.allocatedBytes - a.size.allocatedBytes;
    const byRepo = new Map<string, StorageItemV1[]>();
    for (const item of shown) {
      const key = repositoryOf(item.path);
      byRepo.set(key, [...(byRepo.get(key) ?? []), item]);
    }
    return [...byRepo.entries()]
      .map(([repo, rows]) => ({
        repo,
        rows: rows.sort(order),
        bytes: rows.reduce((sum, row) => sum + row.size.allocatedBytes, 0),
      }))
      .sort((a, b) => b.bytes - a.bytes);
  }, [filter, items, language, query, sort]);
  const largest = items.reduce(
    (max, item) => Math.max(max, item.size.allocatedBytes),
    0,
  );
  const total = items.reduce((sum, item) => sum + item.size.allocatedBytes, 0);
  const headline = summary.summary
    ? selectStorageHeadlineVolume(summary.summary)
    : null;
  const number = (value: number) =>
    formatWithCachedNumberFormatter(value);

  const order = (
    <PolicyValueSelect
      testID="machine-storage-worktrees-sort"
      label={t('machineStorage.worktrees.sortLabel')}
      value={t(`machineStorage.worktrees.sort.${sort}`)}
      selectedId={sort}
      choices={(['size', 'used', 'name'] as const).map((id) => ({
        id,
        title: t(`machineStorage.worktrees.sort.${id}`),
      }))}
      onSelect={(id) => setSort(id as Sort)}
    />
  );

  return (
    <View testID="machine-storage-worktrees" onLayout={layout.onLayout}>
      <StoragePageHead title={t('machineStorage.categories.worktrees.title')} onBack={props.onBack}>
        {list.page && items.length > 0 ? (
          <StorageSayLine
            testID="machine-storage-worktrees-sentence"
            lead={t('machineStorage.worktrees.lead', { size: formatMachineBytes(total, 'storage'), count: items.length })}
            text={t('machineStorage.worktrees.about', { count: counts.canDelete })}
          />
        ) : null}
      </StoragePageHead>
      <StorageReadNotice issues={list.page?.incomplete} onRetry={list.retry} onOpenRemedy={props.onOpenAdminAccess} />
      {headline ? (
        <ItemGroup header="none">
          <StorageVolumeRow volume={headline} capacityKey={summary.key} compact={layout.compact} />
        </ItemGroup>
      ) : null}
      {/* Nothing to search, filter or sort while the machine has no worktrees. */}
      {list.page && items.length === 0 ? null : <ItemGroup surface="none" header="none">
        <View
          style={[styles.tools, layout.compact ? styles.toolsCompact : null]}
        >
          {/* On a phone the search and the order share the first line and the filter spans the second. */}
          <View style={layout.compact ? styles.findRow : styles.find}>
            <View style={styles.find}>
              <CompactSearchField
                testID="machine-storage-worktrees-find"
                value={query}
                onChangeText={setQuery}
                placeholder={t('machineStorage.worktrees.find')}
              />
            </View>
            {layout.compact ? order : null}
          </View>
          <SegmentedTabBar<Filter>
            role="radiogroup"
            segmentSizing={layout.compact ? 'equal-or-label' : 'content'}
            accessibilityLabel={t('machineStorage.worktrees.filterLabel')}
            testIDPrefix="machine-storage-worktrees-filter"
            tabs={(['all', 'canDelete', 'keep'] as const).map((id) => ({
              id,
              label: t(`machineStorage.worktrees.filters.${id}`),
              count: number(counts[id]),
            }))}
            activeTabId={filter}
            onSelectTab={setFilter}
          />
          {layout.compact ? null : order}
        </View>
      </ItemGroup>}
      {!list.page ? renderStorageListState(list, props.machineName, 'machine-storage-worktrees') : groups.length === 0 ? (
        <ItemGroup>
          <SurfaceStateCard
            testID="machine-storage-worktrees-empty"
            kind="empty"
            size="line"
            title={t(items.length === 0 ? 'machineStorage.worktrees.empty' : 'machineStorage.worktrees.none')}
          />
        </ItemGroup>
      ) : (
        groups.map((group) => (
          <WorktreeGroup
            key={group.repo}
            repo={group.repo}
            rows={group.rows}
            bytes={group.bytes}
            largest={largest}
            collect={collect}
            compact={layout.compact}
            expanded={expanded.has(group.repo) || query.length > 0}
            onExpand={() =>
              setExpanded((current) => new Set([...current, group.repo]))
            }
            onCheckNow={list.checkItem}
            serverId={props.serverId}
            machineName={props.machineName}
            homeDir={homeDir}
          />
        ))
      )}
      {summary.summary && summary.status !== 'policy_unavailable' ? (
        <StoragePileDock
          capacityKey={summary.key}
          serverId={props.serverId}
          machineId={props.machineId}
          machineName={props.machineName}
          summary={summary.summary}
          compact={layout.compact}
          readOnly={summary.offline}
        />
      ) : null}
    </View>
  );
});

export const WorktreeGroup = React.memo(function WorktreeGroup(
  props: Readonly<{
    repo: string;
    rows: readonly StorageItemV1[];
    bytes: number;
    largest: number;
    collect: StorageCollectController;
    compact: boolean;
    expanded: boolean;
    onExpand: () => void;
    onCheckNow: MachineStorageItemsHookResult['checkItem'];
    serverId: string;
    machineName: string;
    homeDir: string | undefined;
  }>,
) {
  const { collect } = props;
  const name = nameOf(props.repo);
  const group = collect.groupOf(props.rows);
  const sweep = group?.availableCount ?? 0;
  const shown = props.expanded
    ? props.rows
    : props.rows.slice(0, GROUP_PREVIEW_ROWS);
  const hidden = props.rows.length - shown.length;
  const meta = t('machineStorage.worktrees.groupMeta', {
    count: props.rows.length,
    size: formatMachineBytes(props.bytes, 'storage'),
  });
  return (
    <ItemGroup
      title={name}
      titleLeading={
        group ? (
          <StorageCollectToggle
            state={`group-${group.state}`}
            label={t('machineStorage.worktrees.collectGroup', { name })}
            onPress={() => collect.collectAll(props.rows)}
            testID={`machine-storage-worktrees-group-${name}-collect`}
          />
        ) : undefined
      }
      titleAccessory={<Text style={styles.meta}>{meta}</Text>}
      action={
        !props.compact && sweep > 0 ? (
          <TextLinkButton
            testID={`machine-storage-worktrees-group-${name}-all`}
            tone="strong"
            label={t('machineStorage.worktrees.collectAll', { count: sweep })}
            onPress={() => collect.collectAll(props.rows)}
          />
        ) : undefined
      }
    >
      {shown.map((row, index) => (
        <WorktreeRow
          key={row.itemId}
          row={row}
          largest={props.largest}
          compact={props.compact}
          collect={collect.rowProps(row, shown)}
          showDivider={index < shown.length - 1 || hidden > 0}
          serverId={props.serverId}
          machineName={props.machineName}
          onCheckNow={props.onCheckNow}
        />
      ))}
      {hidden > 0 ? (
        <View style={styles.more}>
          <Text style={styles.meta}>
            {t('machineStorage.worktrees.more', { count: hidden, name })}
          </Text>
          <TextLinkButton
            testID={`machine-storage-worktrees-group-${name}-show-all`}
            tone="strong"
            label={t('machineStorage.worktrees.showAll')}
            onPress={props.onExpand}
          />
        </View>
      ) : null}
    </ItemGroup>
  );
});

/** A title the Session carries itself: a folder's name or "Untitled session" says less than the Agent at work. */
const workingSessionTitle = (source: SessionDisplayNameSource | null) =>
  source && readSessionOwnTitle(source) ? readableSessionDisplayTitle(source) : null;

/** The visible Session that holds a worktree in use, when it has a readable title of its own. */
function useWorkingSessionTitle(reason: StorageItemV1['reason'], serverId: string): string | null {
  const sessionId = reason.code === 'in_use' ? reason.detail?.sessionId : undefined;
  const isSessionVisible = useSessionRecordingVisibility(Boolean(sessionId));
  const addresses = React.useMemo(() => {
    if (typeof sessionId !== 'string' || !sessionId) return [];
    const address = { sessionId, serverId };
    return isSessionVisible(address) ? [address] : [];
  }, [isSessionVisible, serverId, sessionId]);
  return useSessionDisplayTitles(addresses, workingSessionTitle)[0] ?? null;
}

function WorktreeRow({ row, serverId, machineName, onCheckNow, ...layout }: Pick<
  React.ComponentProps<typeof StorageItemRow>, 'largest' | 'compact' | 'collect' | 'showDivider'
> & Readonly<{
  row: StorageItemV1;
  serverId: string;
  machineName: string;
  onCheckNow: MachineStorageItemsHookResult['checkItem'];
}>) {
  const [check, setCheck] = React.useState<'checking' | Awaited<ReturnType<typeof onCheckNow>>>();
  const pending = React.useRef(false);
  const checkNow = async () => {
    if (pending.current) return;
    pending.current = true;
    setCheck('checking');
    try {
      setCheck(await onCheckNow(row));
    } finally {
      pending.current = false;
    }
  };
  const checking = check === 'checking';
  const failure = check && check !== 'checking' ? check : undefined;
  const failureText = failure && (describeStorageFailure(failure, { machine: machineName, closedCopyOnly: true }).reason
    ?? t('machineStorage.states.error', { machine: machineName }));
  const reason = row.reason.code === 'facts_unavailable' && !row.reason.detail?.cause
    ? t('machineStorage.reasons.worktree_facts_unavailable') : undefined;
  // The chip keeps the short reason; the pull request and who is at work (the Session, else its Agent) stand on the row's line, where they fit.
  const working = storageWorktreeActivityLabel(row.reason);
  const mergedNumber = row.reason.code === 'merged_clean' ? row.reason.detail?.number : undefined;
  const merged = typeof mergedNumber === 'number' && mergedNumber > 0
    ? t('machineStorage.worktrees.mergedIn', { number: mergedNumber }) : undefined;
  const sessionTitle = useWorkingSessionTitle(row.reason, serverId);
  const workingHere = sessionTitle ? t('machineStorage.worktrees.workingSession', { title: sessionTitle })
    : row.reason.code === 'in_use' ? working : undefined;
  const chip = describeStorageVerdict(merged || workingHere ? { ...row, reason: { code: row.reason.code } } : row);
  const used = row.lastUsedAt ?? row.lastChangedAt;
  const evidence = [
    ...worktreeEvidence(row),
    ...(merged ? [merged] : []),
    ...(workingHere ? [workingHere] : used === undefined ? [] : [t('machineStorage.page.used', { when: formatShortRelativeTimeAt(used, Date.now(), 'long') })]),
  ].join(' · ');
  const needsCheck = row.verdict === 'check';
  const activity = workingHere ? undefined : working;
  const notice = needsCheck ? failureText || reason || chip.detail : activity ? evidence : undefined;
  return (
    <StorageItemRow
      {...layout}
      testID={`machine-storage-worktree-${row.itemId}`}
      title={row.title}
      qualifier={row.reason.code === 'main_checkout' ? t('machineStorage.reasons.main_checkout') : undefined}
      evidence={evidence}
      evidenceIcon={row.worktreeBranch === undefined ? undefined : 'git-branch'}
      notice={activity ? [activity, notice].filter(Boolean).join(' · ') : notice}
      bytes={row.size.allocatedBytes}
      atLeast={row.size.atLeast}
      freesBytes={row.size.freesBytes}
      chip={chip}
      trailing={needsCheck ? (
        <TextLinkButton
          testID={`machine-storage-worktree-${row.itemId}-check`}
          tone="strong"
          disabled={checking}
          label={checking ? t('machineVitals.checking') : t('machineStorage.worktrees.checkNow')}
          onPress={checkNow}
        />
      ) : undefined}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  tools: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    flexWrap: 'wrap',
  },
  toolsCompact: {
    flexDirection: 'column',
    flexWrap: 'nowrap',
    alignItems: 'stretch',
  },
  find: {
    flex: 1,
    minWidth: 200,
  },
  findRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  meta: {
    ...Typography.default(),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  more: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
    gap: theme.space.s12,
  },
}));
