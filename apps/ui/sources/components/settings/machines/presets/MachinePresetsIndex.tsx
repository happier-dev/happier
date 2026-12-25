import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { Collection, useHappierCollection, type CollectionRowActions } from '@happier-dev/plugin-ui';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { PageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { Item } from '@/components/ui/lists/Item';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { machinesIndexHref } from '@/components/machines/page/machinePageHref';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useDeviceType } from '@/utils/platform/responsive';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useReconciledStableRows } from '@/hooks/session/reconcileStableRows';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type {
  MachinePresetCollectionRow,
  MachinePresetCollectionSection,
} from '../collection/machineCollectionModel';
import {
  buildMachinePresetCollectionSections,
  machinePresetCollectionHref,
  machinePresetCollectionRowKey,
} from '../collection/machineCollectionModel';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMachinesSettingsInventory } from '../machinesSettingsViewModel';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachinePresetsMissingAccount } from '../managed/useMachinePresetsUsingAccount';
import { useMachinePresetsWithoutCloudRuns } from '../managed/usePresetsWithoutCloudRuns';
import { useMachinePresets, useMachinePresetRowCommands, type MachinePresetQueryState } from '../managed/useMachinePresets';
import { buildManagedMachineConfigurationRoute } from '../managed/managedMachineConfigurationRoute';
import { hasOpenedManagedMachinePresetCreationV1, isOpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1, type MachinePresetCollectionSettledResult, type OpenedMachinePresetActionOutputV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { presetTableNeedsNextStep, readPresetTableMenuStep, usePresetTableAnatomy, type PresetNeed, type PresetTableItem } from './presetTable';
import { projectManagedPresetAllocationCounts } from '../managed/hostMachineSandboxes';
import { projectSandboxPresetHostCounts } from '@/sync/domains/machines/machineIsolationPolicy';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

const NO_MANAGED: readonly ManagedMachineV1[] = Object.freeze([]);

function presentPresetWriteFailure(result: MachinePresetCollectionSettledResult<OpenedMachinePresetActionOutputV1<'machines.presets.archive'>>) {
  const failure = result.kind === 'failed' ? { ...result.failure, code: result.code }
    : result.value.kind === 'conflict' ? { code: 'revision_conflict' } : result.value;
  return alertActionFailure({
    reason: resolveActionExecutionErrorMessage(failure, t('errors.tryAgain')),
    code: 'code' in failure ? failure.code : null,
    ...(result.kind === 'failed' && result.failure ? {
      context: readSafeFailureDetails(result.failure.details),
      failureCause: result.failure.failureCause,
    } : {}),
  });
}

/**
 * Machines → Presets (lab ideas-1118-platform scene 7): what Happier creates a cloud machine or a sandbox from, as one
 * browse-and-act table in the Services shape (bare, ruled; REFERENCE-MAP `machines`). Each Home's presets are one
 * titled group when several Homes show; archived presets fold under Archive below the table. Rows open the preset's
 * page; the only button a row carries is its image's next step (lab review 4–5).
 */
export function MachinePresetsIndex() {
  const { visibleMachineGroups, showMachinesGroupedByServer, visibleServerIds, activeServerId,
    managedInventory, managedByServerId } = useMachinesSettingsInventory();
  const presetInventory = useMachinePresets(visibleServerIds);
  const teamNamesByServerId = useMachinePresetTeamNames(
    presetInventory.presetsByServerId,
  );
  const language = usePreferredLanguage();
  const sections = React.useMemo(() => buildMachinePresetCollectionSections({
    groups: visibleMachineGroups,
    groupedByHome: showMachinesGroupedByServer,
    presetsByServerId: presetInventory.presetsByServerId,
    teamNamesByServerId,
  }), [language, visibleMachineGroups, showMachinesGroupedByServer, presetInventory.presetsByServerId, teamNamesByServerId]);
  // In use (MACH-PRESETS-DATA-1119): machines Happier created from a cloud preset, plus the hosts whose Isolation added
  // a sandbox preset, each from its Home's existing inventory in one pass. Zero is said only from a settled, complete read.
  const managedEntries = managedInventory?.entries;
  const inUseByKey = React.useMemo(() => {
    const result = new Map<string, number>();
    for (const group of visibleMachineGroups) {
      const managedSettled = managedEntries?.[group.serverId]?.status === 'ready';
      const cloud = projectManagedPresetAllocationCounts(managedByServerId?.[group.serverId] ?? NO_MANAGED);
      const sandboxes = projectSandboxPresetHostCounts(group.machines);
      for (const preset of presetInventory.presetsByServerId?.[group.serverId] ?? []) {
        const count = (cloud.get(preset.id)?.allocated ?? 0) + (sandboxes.counts.get(preset.id) ?? 0);
        if (count > 0 || (managedSettled && sandboxes.complete)) result.set(machinePresetCollectionRowKey({ serverId: group.serverId, presetId: preset.id }), count);
      }
    }
    return result;
  }, [managedEntries, managedByServerId, presetInventory.presetsByServerId, visibleMachineGroups]);
  // Only the Home in focus keeps its connected accounts at hand; another Home's presets say it on their own page.
  const activePresets = activeServerId ? presetInventory.presetsByServerId[activeServerId] : undefined;
  const missingAccount = useMachinePresetsMissingAccount(activeServerId, activePresets);
  const { binding } = useServerCredentialAccountScopeBinding(activeServerId);
  const withoutCloudRuns = useMachinePresetsWithoutCloudRuns(binding?.scope ?? null, activePresets);
  // Without its account it creates nothing at all, so that is said first.
  const needsByKey = React.useMemo(() => new Map(([['cloudRuns', withoutCloudRuns], ['account', missingAccount]] as const)
    .flatMap(([need, presetIds]) => [...presetIds].map(presetId =>
      [machinePresetCollectionRowKey({ serverId: activeServerId!, presetId }), need] as const))), [activeServerId, missingAccount, withoutCloudRuns]);
  return (
    <MachinePresetsPage
      inUseByKey={inUseByKey}
      needsByKey={needsByKey}
      sections={sections}
      states={presetInventory.statesByServerId}
      grouped={showMachinesGroupedByServer}
      activeServerId={activeServerId}
      refresh={presetInventory.refresh}
    />
  );
}

/** The page over its Homes' preset sections (the read owners above supply them). */
export function MachinePresetsPage(props: Readonly<{
  sections: readonly MachinePresetCollectionSection[];
  states?: Readonly<Record<string, MachinePresetQueryState<readonly ManagedMachinePresetListEntryV1[]> | undefined>>;
  grouped: boolean;
  activeServerId: string | null | undefined;
  /** Each preset's In use count, keyed as its row; absent while its inventory hasn't settled. */
  inUseByKey?: ReadonlyMap<string, number>;
  /** What a preset's page asks for, keyed as its row. */
  needsByKey?: ReadonlyMap<string, PresetNeed>;
  refresh?: () => void;
}>) {
  const router = useRouter();
  const { sections, states } = props;
  // Machines opens this page, so on a phone, which has no list beside it, it carries its own way back (as a Machine's
  // page does). A Back it inherits (the Settings door's) keeps its place.
  const phone = useDeviceType() === 'phone';
  const door = useMachinesDoor();
  const inheritedBack = useNavigationBackControl();
  const goToMachines = React.useCallback(() => safeRouterBack({ router, fallbackHref: machinesIndexHref(door) }), [router, door]);
  const pageBack = usePageBackControl('machine-presets.back', goToMachines);
  const back = inheritedBack ?? (phone ? pageBack : null);
  const open = React.useCallback(
    (serverId: string, presetId: string) => {
      const result = runGuardedNavigation(() =>
        router.push(
          machinePresetCollectionHref({ serverId, presetId }) as never,
        ),
      );
      if (result !== true)
        fireAndForget(result, { tag: 'MachinePresetsIndex.open' });
    },
    [router],
  );
  // A row's next step (Rebuild, Retry) runs where its builder and approval live: the preset's page.
  const onNextStep = React.useCallback(
    (item: PresetTableItem) => {
      if (item.preset) open(item.serverId, item.preset.id);
    },
    [open],
  );
  // The row "…" (lab scene 7): its image step, Create machine, Duplicate and Archive, through the preset page's own
  // Actions and routes. Archive and Duplicate are offered on presets this Account owns.
  const serverIds = React.useMemo(() => [...new Set(sections.map((section) => section.serverId))], [sections]);
  const commands = useMachinePresetRowCommands(serverIds);
  const navigate = React.useCallback((href: string, tag: string) => {
    const result = runGuardedNavigation(() => router.push(href as never));
    if (result !== true) fireAndForget(result, { tag });
  }, [router]);
  const menu = React.useMemo<PresetRowMenu>(() => ({
    onNextStep,
    canWrite: (serverId, preset) => commands.canWrite(serverId, preset),
    createMachine: (serverId, preset) => {
      if (!hasOpenedManagedMachinePresetCreationV1(preset)) return;
      navigate(buildManagedMachineConfigurationRoute({ serverId, presetId: preset.id,
        provisioner: buildQualifiedPluginContributionKey(preset.launch.provider) }), 'MachinePresetsIndex.createMachine');
    },
    duplicate: (serverId, preset) => fireAndForget((async () => {
      const result = await commands.duplicate(serverId, preset, t('machinePresets.copyName', { name: preset.name }));
      if (result.kind === 'approval_pending') navigate(approvalHref(result.approval.artifactId, serverId), 'MachinePresetsIndex.duplicateApproval');
      else if (result.kind === 'succeeded' && result.value.kind === 'saved') open(serverId, result.value.preset.id);
      else await presentPresetWriteFailure(result);
    })(), { tag: 'MachinePresetsIndex.duplicate' }),
    archive: (serverId, preset) => fireAndForget((async () => {
      const result = await commands.archive(serverId, preset);
      if (result.kind === 'approval_pending') navigate(approvalHref(result.approval.artifactId, serverId), 'MachinePresetsIndex.archiveApproval');
      else if (result.kind !== 'succeeded' || result.value.kind !== 'saved') await presentPresetWriteFailure(result);
    })(), { tag: 'MachinePresetsIndex.archive' }),
  }), [commands, navigate, onNextStep, open]);
  // New presets go to the Home in focus, else the first Home listed (each Home keeps its own presets).
  const activeServerId = props.activeServerId || sections[0]?.serverId;
  const createLabel = t('machinePresets.newPreset');
  const create = React.useMemo<PageCreateAction | null>(
    () =>
      activeServerId
        ? {
            label: createLabel,
            testID: 'machine-presets.new',
            onPress: () => {
              const result = runGuardedNavigation(() =>
                router.push(
                  `/settings/machines/presets/new?serverId=${encodeURIComponent(activeServerId)}` as never,
                ),
              );
              if (result !== true)
                fireAndForget(result, { tag: 'MachinePresetsIndex.new' });
            },
          }
        : null,
    [activeServerId, createLabel, router],
  );

  const items = useReconciledStableRows(
    React.useMemo(
      () =>
        sections.flatMap((section) =>
          section.rows.map((row) => toItem(row, section.key, props.inUseByKey, props.needsByKey)),
        ),
      [props.inUseByKey, props.needsByKey, sections],
    ),
    readKey,
  );
  const archived = useReconciledStableRows(
    React.useMemo(
      () =>
        sections.flatMap((section) =>
          section.archivedRows.map((row) => toItem(row, section.key, props.inUseByKey)),
        ),
      [props.inUseByKey, sections],
    ),
    readKey,
  );
  // In use and Last used are delivered (MACH-PRESETS-DATA-1119); the step column stands only while a row needs it.
  const nextStep = presetTableNeedsNextStep(items) || presetTableNeedsNextStep(archived);
  const anatomy = usePresetTableAnatomy({
    host: 'presets',
    facts: { inUse: true, lastUsed: true, nextStep },
    onNextStep,
  });
  // The first read reserves rows; a re-read keeps what is shown (TH D12).
  const loading =
    items.length === 0 &&
    archived.length === 0 &&
    sections.some(
      (section) =>
        states?.[section.serverId]?.loading === true &&
        states[section.serverId]?.value == null,
    );
  const grouped = props.grouped;
  const groupAxis = useReconciledStableRows(
    sections.map((section) => ({
      key: section.key,
      title: grouped ? (section.title ?? '') : '',
    })),
    (group) => group.key,
  );
  const groups = React.useMemo(
    () => ({
      axis: groupAxis,
      groupOf: (item: PresetTableItem & { sectionKey: string }) =>
        item.sectionKey,
    }),
    [groupAxis],
  );
  const model = useHappierCollection({
    items,
    keyOf: readKey,
    groups,
    openKey: null,
    onOpenChange: (key: string | number | null) => {
      const item =
        key === null ? null : items.find((candidate) => candidate.key === key);
      if (item?.preset) open(item.serverId, item.preset.id);
    },
  });
  const archivedModel = useHappierCollection({
    items: archived,
    keyOf: readKey,
    openKey: null,
    onOpenChange: (key: string | number | null) => {
      const item =
        key === null
          ? null
          : archived.find((candidate) => candidate.key === key);
      if (item?.preset) open(item.serverId, item.preset.id);
    },
  });

  const blocked = sections.some((section) => states?.[section.serverId]?.error != null || states?.[section.serverId]?.approval != null);
  const header = (
    <NavigationBackChromeProvider control={back}>
      <MainScreenHeader
        testID="machine-presets.header"
        alwaysShowTitle
        title={t('machinePresets.short')}
        description={t('machinePresets.indexLead')}
        create={create}
      />
      {/* What each Home says before its rows: a read waiting for approval, or why it couldn't be read. */}
      {sections.map((section) => (
        <MachinePresetHomeNotices
          key={section.key}
          section={section}
          state={states?.[section.serverId]}
          refresh={props.refresh}
          named={grouped}
        />
      ))}
    </NavigationBackChromeProvider>
  );
  // Nothing saved yet is the page's own state, not a table with no rows; a Home that couldn't be read has said so.
  if (!loading && items.length === 0 && archived.length === 0) {
    return (
      <ItemList pageColumn="wide">
        {header}
        {blocked ? null : (
          <EmptyState
            testID="machine-presets.empty"
            layout="page"
            scene="noMachines"
            title={t('machinePresets.emptyTitle')}
            subtitle={t('machinePresets.empty')}
            {...(create ? { primaryAction: { label: create.label, onPress: create.onPress, testID: 'machine-presets.empty.new' } } : {})}
          />
        )}
      </ItemList>
    );
  }
  return (
    <PresetRowMenuContext.Provider value={menu}>
    <ItemList pageColumn="wide">
      <CoreCollectionScope renderPageScroller={passThroughPageScroller}>
        <PageContentColumn>
          <Collection<PresetTableItem & { sectionKey: string }>
            testID="machine-presets.table"
            useRowActions={usePresetRowActions}
            model={model}
            anatomy={anatomy}
            accessibilityLabel={t('machinePresets.short')}
            presentation="list"
            detail="none"
            scroll="page"
            minListWidth={0}
            minDetailWidth={0}
            preferredListRatio={1}
            header={header}
            // The purpose line ends the head (no count or band); a Home's notice section brings its own space.
            {...(blocked ? {} : { sheetAfter: 'purpose' as const })}
            loading={loading}
            loadingRows={3}
          />
          {archived.length > 0 ? (
            <ItemGroup header="none" surface="none" style={styles.after}>
              <CountedDisclosureItem
                testID="machine-presets.archived"
                title={t('managedCleanup.archiveTitle')}
                count={archived.length}
              >
                <Collection<PresetTableItem & { sectionKey: string }>
                  testID="machine-presets.archived.table"
                  useRowActions={usePresetRowActions}
                  model={archivedModel}
                  anatomy={anatomy}
                  accessibilityLabel={t('managedCleanup.archiveTitle')}
                  presentation="list"
                  detail="none"
                  scroll="page"
                  minListWidth={0}
                  minDetailWidth={0}
                  preferredListRatio={1}
                />
              </CountedDisclosureItem>
            </ItemGroup>
          ) : null}
        </PageContentColumn>
      </CoreCollectionScope>
    </ItemList>
    </PresetRowMenuContext.Provider>
  );
}

/** A Home's pending read approval (opens Inbox) and its read failure (Access lost, Couldn't load) with Retry. */
function MachinePresetHomeNotices(
  props: Readonly<{
    section: MachinePresetCollectionSection;
    state?: MachinePresetQueryState<readonly ManagedMachinePresetListEntryV1[]>;
    refresh?: () => void;
    named: boolean;
  }>,
) {
  const router = useRouter();
  const serverId = props.section.serverId;
  const approval = useActionApprovalContinuation({
    scopeKey: JSON.stringify([serverId, props.state?.approval]),
    serverId,
    onExecuted: () => {},
  });
  React.useEffect(() => {
    if (props.state?.approval) approval.requestApproval(props.state.approval);
  }, [props.state?.approval, approval.requestApproval]);
  const error = props.state?.error;
  if (!approval.approvalId && !error) return null;
  const denied = error === 'permission_denied' || error === 'signed_out';
  return (
    <ItemGroup header="none" surface="none">
      {approval.approvalId ? (
        <Item
          testID={`machine-presets.approval.${serverId}`}
          title={t('approvals.status.open')}
          subtitle={
            props.named ? (props.section.title ?? undefined) : undefined
          }
          onPress={() => {
            const result = runGuardedNavigation(() =>
              router.push(
                `/inbox/approvals/${encodeURIComponent(approval.approvalId!)}?serverId=${encodeURIComponent(serverId)}` as never,
              ),
            );
            if (result !== true)
              fireAndForget(result, { tag: 'MachinePresetsIndex.approval' });
          }}
        />
      ) : null}
      {error ? (
        <SurfaceStateCard
          testID={`machine-presets.error.${serverId}`}
          size="line"
          kind={denied ? 'denied' : 'unavailable'}
          title={
            denied
              ? t('machinePresets.accessLost')
              : t('machinePresets.loadFailed')
          }
          detail={props.named ? (props.section.title ?? undefined) : undefined}
          diagnosticCode={error}
          action={
            props.refresh
              ? { label: t('common.retry'), onPress: props.refresh }
              : undefined
          }
        />
      ) : null}
    </ItemGroup>
  );
}

/** Team names for the Homes whose presets a Team owns, from the Teams directory the collection already reads. */
export function useMachinePresetTeamNames(
  presetsByServerId:
    | Readonly<Record<string, readonly ManagedMachinePresetListEntryV1[]>>
    | undefined,
) {
  const teamServerIds = React.useMemo(
    () =>
      Object.entries(presetsByServerId ?? {})
        .filter(([, presets]) =>
          presets.some((preset) => preset.owner.kind === 'team'),
        )
        .map(([serverId]) => serverId),
    [presetsByServerId],
  );
  const teams = useTeamsDirectory({
    serverIds: teamServerIds,
    enabled: teamServerIds.length > 0,
    archived: 'all',
  });
  return React.useMemo(() => {
    const names: Record<string, Record<string, string>> = {};
    for (const row of [...teams.rows, ...teams.archivedRows])
      (names[row.address.serverId] ??= {})[row.team.id] = row.team.name;
    return names;
  }, [teams.rows, teams.archivedRows]);
}

function toItem(
  row: MachinePresetCollectionRow,
  sectionKey: string,
  inUseByKey: ReadonlyMap<string, number> | undefined,
  needsByKey?: ReadonlyMap<string, PresetNeed>,
): PresetTableItem & { sectionKey: string } {
  const key = machinePresetCollectionRowKey(row);
  const inUse = inUseByKey?.get(key);
  const needs = needsByKey?.get(key);
  return {
    key,
    ...(inUse === undefined ? {} : { inUse }),
    ...(needs ? { needs } : {}),
    sectionKey,
    serverId: row.serverId,
    preset: row.preset,
    title: row.title,
    audience:
      row.preset.owner.kind === 'team'
        ? {
            kind: 'team',
            teamId: row.preset.owner.teamId,
            ...(row.teamName ? { knownName: row.teamName } : {}),
          }
        : { kind: 'account', label: row.audience },
  };
}

function readKey(item: PresetTableItem): string {
  return item.key;
}

function passThroughPageScroller(children: React.ReactNode): React.ReactNode {
  return children;
}

const styles = StyleSheet.create(() => ({
  after: {
    paddingTop: PAGE_LIST_METRICS.sectionGapPx,
  },
}));

type PresetRowMenu = Readonly<{
  onNextStep: (item: PresetTableItem) => void;
  canWrite: (serverId: string, preset: OpenedManagedMachinePresetV1) => boolean;
  createMachine: (serverId: string, preset: OpenedManagedMachinePresetV1) => void;
  duplicate: (serverId: string, preset: OpenedManagedMachinePresetV1) => void;
  archive: (serverId: string, preset: OpenedManagedMachinePresetV1) => void;
}>;
type PresetRowMenuId = 'build' | 'rebuild' | 'retry' | 'createMachine' | 'duplicate' | 'archive';

/** Each row's "…" holds its image step (Rebuild, Retry, Build now), reachable at every width, then what the preset makes. */
const PresetRowMenuContext = React.createContext<PresetRowMenu | null>(null);

function approvalHref(artifactId: string, serverId: string) {
  return `/inbox/approvals/${encodeURIComponent(artifactId)}?serverId=${encodeURIComponent(serverId)}`;
}

function usePresetRowActions(item: PresetTableItem): CollectionRowActions {
  const menu = React.useContext(PresetRowMenuContext);
  const step = readPresetTableMenuStep(item);
  const preset = item.preset && isOpenedManagedMachinePresetV1(item.preset) ? item.preset : null;
  const active = preset !== null && preset.archivedAt === undefined;
  const creates = active && hasOpenedManagedMachinePresetCreationV1(preset);
  const writable = active && menu !== null && menu.canWrite(item.serverId, preset);
  return React.useMemo(() => {
    if (menu === null) return {};
    const actions: Array<{ id: PresetRowMenuId; label: string }> = [
      ...(step ? [{ id: step.id, label: step.label }] : []),
      ...(creates ? [{ id: 'createMachine' as const, label: t('managedMachines.creation.create') }] : []),
      ...(writable ? [{ id: 'duplicate' as const, label: t('common.duplicate') },
        { id: 'archive' as const, label: t('managedCleanup.archiveTitle') }] : []),
    ];
    if (actions.length === 0) return {};
    return {
      secondaryActions: actions,
      secondaryActionAccessibilityLabel: t('common.more'),
      onSecondaryAction: (id: string) => {
        if (id === 'createMachine' && preset) menu.createMachine(item.serverId, preset);
        else if (id === 'duplicate' && preset) menu.duplicate(item.serverId, preset);
        else if (id === 'archive' && preset) menu.archive(item.serverId, preset);
        else if (id === step?.id) menu.onNextStep(item);
      },
    };
  }, [creates, item, menu, preset, step?.id, step?.label, writable]);
}
