import * as React from 'react';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useDeploymentPlatformTargetTitles } from './DeploymentPlatformTargetSheet';
import { keepNamesWhole } from '@/utils/text/keepNamesWhole';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';

import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { IconButton } from '@/components/ui/buttons/IconButton';
import {
  CollectionDraftRow,
  CollectionList,
  CollectionListGroupLabel,
  CollectionNavigationRow,
} from '@/components/ui/lists/collection/CollectionList';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { DeploymentEnvironmentMark, DeploymentEnvironmentStateMark, type DeploymentPlatformIdentity } from './rows/DeploymentEnvironmentRow';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard, type SurfaceStateAction } from '@/components/ui/surfaces/SurfaceStateCard';
import { selectDeploymentSingleDataMachineV1, type DeploymentReadControllerV1 } from '@happier-dev/deployments';

import { deploymentActionRefusalRemedy, deploymentEnvironmentRunsVersion, deploymentReceiptAtMs, deploymentRevisionLabel, deploymentSettledStateLabel, deploymentStrategyLabel, deploymentEnvironmentRowState, deploymentServerJoinTitle, deploymentServerRemovalTitle } from './deploymentPresentation';
import { useDeploymentCollection } from './useDeploymentReads';
import { deploymentStepCaption } from './DeploymentStepStrip';
import { formatDeploymentLiveAddress } from './deploymentLiveAddressFacts';

type EnvironmentItem = DeploymentEnvironmentCollectionV1['items'][number];
const EMPTY_ENVIRONMENTS: readonly EnvironmentItem[] = [];

/**
 * A removed Environment keeps its record and its page, where its removal Receipt stays (R20-D4). A Project read that asks
 * for it (`includeDeleted`) lists it under its own Removed group, never among the Environments it counts.
 */
export function isDeploymentEnvironmentRemoved(item: Pick<EnvironmentItem, 'environment'>): boolean {
  return item.environment.deletedAtMs !== undefined;
}

/** Selection belongs to the keyed row producer: unchanged rows keep their handler, changed rows select current data. */
export function useDeploymentEnvironmentRowSelection<T extends object>(items: readonly T[],
  keyOf: (item: T) => string, onSelect: (item: T) => void): Array<T & { onPress: () => void }> {
  type Entry = { source: T; value: T & { onPress: () => void } };
  const previous = React.useRef<{ entries: Map<string, Entry>; onSelect: typeof onSelect; rows: Entry['value'][] } | null>(null);
  const entries = new Map<string, Entry>();
  const rows = items.map(item => {
    const key = keyOf(item);
    const old = previous.current?.entries.get(key);
    const entry = old?.source === item && previous.current?.onSelect === onSelect
      ? old : { source: item, value: { ...item, onPress: () => onSelect(item) } };
    entries.set(key, entry);
    return entry.value;
  });
  const retained = retainShallow(previous.current?.rows, rows);
  previous.current = { entries, onSelect, rows: retained };
  return retained;
}

/**
 * The Environments rail (lab d1 `rail`): one row per Environment with its name, where it runs and how long ago
 * it last changed. The latest attempt's trouble (or the work in progress) leads the second line; a settled
 * success says nothing more.
 */
export const DeploymentEnvironmentCollection = React.memo(
  function DeploymentEnvironmentCollection(
    props: Readonly<{
      /** Null while the collection has no settled value. */
      items: readonly EnvironmentItem[] | null;
      selectedId: string | null;
      /** Retained rows while the Home is not answering: the reason and Retry. */
      stale: Readonly<{ reason: string; onRetry: () => void }> | null;
      onSelect: (environmentId: string) => void;
      /** A new Environment's editor is open: its draft row leads the rail, selected. */
      drafting: boolean;
      /** Opens that editor; absent while the Action owner is not reachable. */
      onAdd: (() => void) | null;
      onSettings?: () => void;
      preparation?: React.ReactNode;
      /** The read's finite pages: one page at a time, moved only by the person. */
      paging?: Readonly<{ hasPrevious: boolean; hasNext: boolean; previous: () => void; next: () => void }> | null;
      /** The Home/Account whose plugins name a platform Environment's target. */
      lifetime?: ServerAccountScopeLifetime | null;
    }>,
  ) {
    const { theme } = useUnistyles();
    const draftTitle = useCollectionDraftTitle();
    const parts = useDeploymentEnvironmentRowParts(props.items ?? EMPTY_ENVIRONMENTS, 'project-deployments.rail.row', props.lifetime ?? null, 'rail');
    const onSelect = props.onSelect;
    const selectRow = React.useCallback((row: typeof parts[number]) => onSelect(row.environmentId), [onSelect]);
    const rows = useDeploymentEnvironmentRowSelection(parts, row => row.environmentId, selectRow);
    // Preview Environments (one per pull request) follow the Environments under their own group (lab d5), from the
    // same collection read: the rail counts Environments, the group counts previews.
    const environmentRows = React.useMemo(() => rows.filter(row => !row.preview && !row.removed), [rows]);
    const previewRows = React.useMemo(() => rows.filter(row => row.preview && !row.removed), [rows]);
    const removedRows = React.useMemo(() => rows.filter(row => row.removed), [rows]);
    const renderRow = (row: typeof rows[number]) => (
      <DeploymentEnvironmentRailRow key={row.environmentId} row={row}
        selected={!props.drafting && props.selectedId === row.environmentId} />
    );
    return (
      <CollectionList
        testID="project-deployments.rail"
        title={t('projects.deployments.environments')}
        count={props.items === null ? null : environmentRows.length}
        headerAction={props.onAdd || props.onSettings ? <View style={{ flexDirection: 'row' }}>
          {props.onSettings ? <IconButton testID="project-deployments.rail.settings" iconName="sliders-horizontal" variant="plain"
            accessibilityLabel={t('projects.deployments.defaultsEditor.projectTitle')}
            tooltip={t('projects.deployments.defaultsEditor.projectTitle')} onPress={props.onSettings} /> : null}
          {props.onAdd ? (
          <IconButton
            testID="project-deployments.rail.add"
            iconName="plus"
            variant="plain"
            accessibilityLabel={t('projects.deployments.add')}
            tooltip={t('projects.deployments.add')}
            disabled={props.drafting}
            onPress={props.onAdd}
          />
        ) : null}</View> : undefined}
      >
        {props.stale ? (
          <SurfaceFreshnessLine
            testID="project-deployments.rail.stale"
            reason={props.stale.reason}
            action={{ label: t('common.retry'), onPress: props.stale.onRetry }}
          />
        ) : null}
        {props.drafting ? (
          <CollectionDraftRow
            testID="project-deployments.rail.draft"
            titles={draftTitle}
            placeholder={t('projects.deployments.newEnvironment')}
            mark={<Icon name="plus" color={theme.colors.text.secondary} />}
          />
        ) : null}
        {environmentRows.map(renderRow)}
        {previewRows.length > 0 ? <>
          <CollectionListGroupLabel testID="project-deployments.rail.previews" title={t('projects.deployments.previewsTitle')}
            count={previewRows.length} mark={<Icon name="eye" size={16} color={theme.colors.text.secondary} />} />
          {previewRows.map(renderRow)}
        </> : null}
        {removedRows.length > 0 ? <>
          <CollectionListGroupLabel testID="project-deployments.rail.removed" title={t('projects.deployments.removedGroup')}
            count={removedRows.length} mark={<Icon name="cloud-slash" size={16} color={theme.colors.text.secondary} />} />
          {removedRows.map(renderRow)}
        </> : null}
        {props.preparation ? <View style={styles.preparation}>{props.preparation}</View> : null}
        {props.paging && (props.paging.hasPrevious || props.paging.hasNext) ? (
          <View style={styles.paging}>
            {props.paging.hasPrevious ? (
              <SectionActionButton testID="project-deployments.rail.newer" title={t('projects.deployments.pageNewer')}
                icon="caret-left" onPress={props.paging.previous} />
            ) : null}
            {props.paging.hasNext ? (
              <SectionActionButton testID="project-deployments.rail.older" title={t('projects.deployments.pageOlder')} icon="caret-right"
                onPress={props.paging.next} />
            ) : null}
          </View>
        ) : null}
      </CollectionList>
    );
  },
);

const DeploymentEnvironmentRailRow = React.memo(function DeploymentEnvironmentRailRow(props: Readonly<{
  row: ReturnType<typeof useDeploymentEnvironmentRowParts>[number] & { onPress(): void };
  selected: boolean;
}>) {
  const { row, selected } = props;
  const age = useRelativeTime(row.changedAtMs);
  return <CollectionNavigationRow surface="page" testID={`project-deployments.rail.row.${row.environmentId}`}
    title={row.title} titleQualifier={row.titleQualifier} subtitle={row.subtitle}
    subtitleLeading={row.subtitleLeading} needsYou={Boolean(row.state?.tone)} detail={age}
    icon={<DeploymentEnvironmentMark platform={row.platformMark} unlinked={row.unlinked} catalog={row.catalog} />}
    selected={selected} onPress={row.onPress} />;
});

/**
 * Which Environment the page opens once one is deleted: the nearest sibling of the same Project in the rail's
 * order (the next one, else the previous one), or none for the empty state. Never another Project's Environment.
 */
export function environmentAfterDelete(items: readonly Pick<EnvironmentItem, 'environment'>[], deletedId: string,
  projectSourceId: string): string | null {
  const siblings = items.filter((item) => item.environment.projectSourceId === projectSourceId || item.environment.id === deletedId);
  const index = siblings.findIndex((item) => item.environment.id === deletedId);
  if (index === -1) return null;
  return siblings[index + 1]?.environment.id ?? siblings[index - 1]?.environment.id ?? null;
}

/** Production is said once: a name that already says it ("Production API") needs no qualifier repeating it. */
function productionQualifier(protection: EnvironmentItem['environment']['protection'], title: string): string | null {
  if (protection !== 'production') return null;
  const word = t('projects.deployments.production');
  return title.toLocaleLowerCase().includes(word.toLocaleLowerCase()) ? null : word;
}

/**
 * What one Environment row says (lab d1 `rail`), for the Project's rail and Projects → All deployments alike:
 * its name and Production, then the latest attempt's trouble or its running steps, else where it runs; and
 * how long ago it last changed.
 */
/** Two names a person reads as one: a sibling that says the same name says nothing new. */
export function isSameDeploymentName(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();
}

export function useDeploymentEnvironmentRowParts(items: readonly EnvironmentItem[], testIDPrefix: string,
  lifetime: ServerAccountScopeLifetime | null = null,
  /**
   * `rail` stands beside the selected Environment, which names its Machine and live version, and is a phone's row,
   * whose Environment page names them: two short lines.
   */
  presentation: 'row' | 'rail' = 'row') {
  const machineIds = React.useMemo(() => items.flatMap((item) => {
    const member = selectDeploymentSingleDataMachineV1(item.runtimeTargetLink ?? null);
    const { serverJoin, serverRemovalMachineIds } = item.currentDeployment ?? {};
    return [...(member ? [member.machineId] : []), ...(serverJoin?.machineIds ?? []), ...(serverRemovalMachineIds ?? [])];
  }), [items]);
  const machineNames = useMachineDisplayNamesById(machineIds, { serverId: lifetime?.scope.serverId });
  // A platform Environment says which platform it runs on (lab d4), read once for every row.
  const anyPlatform = React.useMemo(() => items.some(item => item.runtimeTargetLink?.source.kind === 'plugin' || item.intendedPlatform), [items]);
  const platformTitle = useDeploymentPlatformTargetTitles(lifetime, anyPlatform);
  const scope = lifetime?.scope;
  const incoming = React.useMemo(() => items.map(item => {
      const { environment, title, currentDeployment, projectSourceName, liveVersionTitle, runtimeTargetLink, liveAddress } = item;
      // An unknown Machine drops out of the line rather than reading "a machine".
      const member = selectDeploymentSingleDataMachineV1(runtimeTargetLink ?? null);
      const name = member ? machineNames[member.machineId] ?? null : null;
      // Machine names wrap between words, never at their own hyphens (lab K12-5).
      const machine = name ? keepNamesWhole(name) : null;
      const removed = isDeploymentEnvironmentRemoved(item);
      // Live health and the latest attempt through the one Environment state rule the page also reads (D11). A removed
      // Environment runs nothing: it never needs the person, and its state says when it went.
      const latest = removed ? null : deploymentEnvironmentRowState(item);
      const join = currentDeployment?.serverJoin;
      const joinedTitle = !removed && join?.outcome === 'succeeded' && join.sameRelease
        ? deploymentServerJoinTitle(join, id => machineNames[id] ?? null) : null;
      const removedServerTitle = !removed
        ? deploymentServerRemovalTitle(currentDeployment?.serverRemovalMachineIds, id => machineNames[id] ?? null) : null;
      // Compose and runtime Machine names belong to native runtime membership, never to its controller.
      const strategy = runtimeTargetLink?.targetKind === 'ownServer' ? deploymentStrategyLabel(item.railpack === true) : null;
      const platform = runtimeTargetLink?.source.kind === 'plugin' ? platformTitle(runtimeTargetLink.source) : null;
      const intended = item.intendedPlatform ? platformTitle({ contribution: item.intendedPlatform }) : null;
      const runsOn = platform ?? machine ?? intended;
      const where = (platform ?? intended ?? [machine, strategy].filter(Boolean).join(' · ')) || undefined;
      // While a deploy works, the step it waits on speaks: that step's own glyph, then "Deploying · Build · 48s".
      // A glyph for every step is too fine to read at row size (lab d1 keeps the full strip for wider boxes).
      const working = currentDeployment && (currentDeployment.state === 'queued' || currentDeployment.state === 'running')
        && currentDeployment.steps && currentDeployment.steps.length > 0 ? currentDeployment.steps : null;
      const caption = working ? deploymentStepCaption(working) : null;
      // A failed deploy keeps its steps beside the row, so the step that stopped it shows (lab svcApps Staging).
      const steps = working ?? (currentDeployment?.state === 'failed' && currentDeployment.steps && currentDeployment.steps.length > 0
        ? currentDeployment.steps : null);
      return {
        environmentId: environment.id,
        projectSourceId: environment.projectSourceId,
        /** The admitted Source name the read carries; null when unavailable or withdrawn. */
        projectName: projectSourceName ?? null,
        title,
        titleQualifier: productionQualifier(environment.protection, title),
        // The table's facts, one per column (Services, a Machine's What runs here): where it runs, what was deployed
        // last, the state word that needs the person and the steps of a deploy at work or stopped.
        runsOn: platform ?? machine,
        platform: platform !== null,
        /** A pull request's preview of a template Environment: listed under the rail's Previews group. */
        preview: environment.purpose === 'preview',
        /** Removed, its page and Receipts kept: listed under the Removed group. */
        removed,
        /** A platform Environment's identity for its mark, known from the link before the platform's name is read. */
        platformMark: runtimeTargetLink?.source.kind === 'plugin' ? { pluginId: runtimeTargetLink.source.contribution.pluginId,
          title: platform ?? t('projects.deployments.platformLink.platform') } satisfies DeploymentPlatformIdentity : null,
        catalog: scope && item.catalogTemplate ? { scope, pin: item.catalogTemplate } : null,
        unlinked: runtimeTargetLink === null || (runtimeTargetLink === undefined && !environment.runtimeTargetLinkId),
        /** How it runs on a Machine target ("Compose" or "Railpack"); a platform names itself in Runs on. */
        runtimeKind: strategy,
        /** Where it runs in one line ("Machine · Compose", or its platform): a chooser row's distinguishing fact. */
        where: where ?? null,
        /** The address it serves at (the collection's resolved live address); null when none or not known. */
        liveAddress: liveAddress ?? null,
        /** Who did the latest deploy (its captured actor) for the row's who-and-what line; null when none was captured. */
        actor: currentDeployment?.actor ?? null,
        // Server membership changes name the affected server. Other attempts show the first distinguishing version title.
        deploymentTitle: joinedTitle ?? removedServerTitle ?? [currentDeployment?.commitSubject, currentDeployment?.title, liveVersionTitle]
          .find((candidate): candidate is string => !!candidate && !isSameDeploymentName(candidate, title)) ?? null,
        state: latest,
        primarySavedCheck: removed
          ? null
          : item.healthAggregate?.primarySavedCheck ?? item.healthAggregate?.failingSavedChecks?.[0] ?? null,
        // The State column: the state that speaks, else the latest deploy's own settled word, quiet; never deployed says so,
        // quietly, in the word its filter uses (PAGE-ACCEPT-176 R12-D8: it read "—").
        stateWord: latest ?? (environment.deletedAtMs !== undefined ? null : {
          tone: 'quiet' as const, text: currentDeployment && deploymentEnvironmentRunsVersion(item) ? deploymentSettledStateLabel(currentDeployment.state)
            : t('projects.deployments.services.filterNotDeployed'),
        }),
        removedAtMs: environment.deletedAtMs,
        steps,
        stepCaption: steps ? deploymentStepCaption(steps) : null,
        // The state word is the leading state mark's (`subtitleLeading`), so the line never repeats it: a running deploy's
        // line names the step it waits on.
        subtitle: working
          ? caption ?? undefined
          // The state mark draws only beside text, so a state keeps where it runs after it (lab d1 `mixed`: "Failed", then
          // "Vercel"): the rail names the target, a row its Machine or platform.
          : latest ? latest.causeTitle ?? (presentation === 'row' ? platform ?? machine : where) ?? undefined
          // Healthy says where it runs and, with room, what is live there (lab d1 `d1r`: the rail leaves that to the detail).
          // A live version titled like its Environment (a Store app, a Compose service) would only repeat the row's name.
          : liveVersionTitle && presentation === 'row' && !isSameDeploymentName(liveVersionTitle, title)
            ? [platform ?? machine, liveVersionTitle].filter(Boolean).join(' · ')
            // A preview names where it runs and the address it serves at (lab d5 `vps-1 · pr-142.preview…`).
            : environment.purpose === 'preview' && liveAddress
              ? [platform ?? machine, formatDeploymentLiveAddress(liveAddress)].filter(Boolean).join(' · ') : where,
        leading: latest ? { state: latest, testID: `${testIDPrefix}.${environment.id}.state` } : null,
        changedAtMs: environment.deletedAtMs ?? environment.updatedAtMs,
        lastDeployAtMs: currentDeployment ? deploymentReceiptAtMs(currentDeployment) : null,
        lastDeployVersion: currentDeployment?.source ? deploymentRevisionLabel(currentDeployment.source) : null,
      };
  }), [items, machineNames, platformTitle, presentation, scope, testIDPrefix]);
  type Fact = typeof incoming[number];
  type Row = Omit<Fact, 'leading'> & { subtitleLeading: React.ReactNode };
  const previous = React.useRef<{ facts: readonly Fact[]; rows: Row[] } | null>(null);
  return React.useMemo(() => {
    // Reconcile display facts before creating React elements, whose renderer-owned fields are not JSON data.
    const facts = retainKeyedRows(previous.current?.facts, incoming, row => row.environmentId);
    if (facts === previous.current?.facts) return previous.current.rows;
    const byId = new Map(previous.current?.facts.map((fact, index) => [fact.environmentId, { fact, row: previous.current!.rows[index] }]));
    const rows = facts.map(fact => {
      const old = byId.get(fact.environmentId);
      if (old?.fact === fact) return old.row;
      const { leading, ...parts } = fact;
      // The one Environment state mark (UI refinements ruling 2026-11-15 08:57Z) leads the line while a state speaks.
      const subtitleLeading = old?.fact.leading === leading ? old.row.subtitleLeading
        : leading ? <DeploymentEnvironmentStateMark state={leading.state} testID={leading.testID} /> : undefined;
      return { ...parts, subtitleLeading };
    });
    previous.current = { facts, rows };
    return rows;
  }, [incoming]);
}

/**
 * Choose one destination Environment (Promote to, Connect to an app): the Account's collection read, demanded only
 * while this chooser is open, one radio row per eligible Environment, its finite pages and its load states.
 */
export function DeploymentEnvironmentChooser(props: Readonly<{
  controller: DeploymentReadControllerV1 | null;
  testID: string;
  title: string;
  /** Which Environments can be the destination: the caller's capability rule (and never the source itself). */
  eligible: (item: EnvironmentItem) => boolean;
  includeDatabaseMoveCandidates?: true;
  selectedId: string | null;
  onSelect: (item: EnvironmentItem) => void;
  disabled: boolean;
  loadFailedTitle: string;
  emptyTitle: string;
  emptyBody?: string;
  /** Where an empty list leads to meet its prerequisite (Move: Store databases). */
  emptyAction?: SurfaceStateAction;
  /** The Home/Account whose plugins name a platform Environment's target in its row. */
  lifetime?: ServerAccountScopeLifetime | null;
  /**
   * The caller's decision about one listed row, from its own destination owner: unavailable with the reason it shows
   * in place of where it runs, or the chosen row's own read still working.
   */
  rowStatus?: (item: EnvironmentItem) => Readonly<{ unavailable: string } | { working: true }> | null;
  /** What the caller says about the chosen row (its refusal), shown directly under it so it never speaks out of view. */
  selectedNotice?: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const collection = useDeploymentCollection(props.controller, { mounted: true, visible: true, focused: true },
    { includeDatabaseMoveCandidates: props.includeDatabaseMoveCandidates });
  const items = (collection.snapshot.value?.items ?? EMPTY_ENVIRONMENTS).filter(props.eligible);
  const rows = useDeploymentEnvironmentRowSelection(items, row => row.environment.id, props.onSelect);
  // The rail's identity mark and where-it-runs fact, so two destinations never read the same (one row anatomy).
  const parts = useDeploymentEnvironmentRowParts(items, `${props.testID}.row`, props.lifetime ?? null);
  const partsById = new Map(parts.map(part => [part.environmentId, part]));
  const failure = collection.snapshot.failure;
  // Rows from more than one Project say which Project they belong to, so two "Production" rows never read the same.
  const acrossProjects = new Set(items.map(item => item.environment.projectSourceId)).size > 1;
  const rowFacts = (part: (typeof parts)[number] | undefined, title: string) => {
    const project = acrossProjects && part?.projectName && !title.startsWith(part.projectName) ? part.projectName : null;
    return [project, part?.where].filter(Boolean).join(' · ') || undefined;
  };
  // Choosable rows lead; rows the caller refuses follow in their own group, their shared reason said once above them.
  const statuses = rows.map(row => ({ row, status: props.rowStatus?.(row) ?? null }));
  const open = statuses.filter(entry => !(entry.status && 'unavailable' in entry.status));
  const closed = statuses.flatMap(entry => entry.status && 'unavailable' in entry.status
    ? [{ row: entry.row, reason: entry.status.unavailable }] : []);
  const sharedReason = closed.length > 1 && closed.every(entry => entry.reason === closed[0]!.reason) ? closed[0]!.reason : null;
  return (
    <>
    <ItemGroup title={props.title}>
      {/* The chosen destination carries its check, so a lone option still reads as chosen or not (D23); no selection fill,
          which read as a disabled row (R14-D11). */}
      {open.map(({ row, status }) => {
        const part = partsById.get(row.environment.id);
        const selected = props.selectedId === row.environment.id;
        return <React.Fragment key={row.environment.id}>
          <Item testID={`${props.testID}:${row.environment.id}`}
            title={row.title} subtitle={rowFacts(part, row.title)}
            icon={<DeploymentEnvironmentMark platform={part?.platformMark ?? null} unlinked={part?.unlinked} catalog={part?.catalog} />}
            accessibilityRole="radio" accessibilityChecked={selected}
            disabled={props.disabled} loading={status !== null && 'working' in status}
            showChevron={false} onPress={row.onPress}
            rightElement={selected ? <Icon name="check" size={ICON_SIZE.md} color={theme.colors.text.primary} /> : undefined} />
          {selected ? props.selectedNotice : null}
        </React.Fragment>;
      })}
      {/* A chosen row no longer listed (refreshed away, or chosen before its read) keeps its notice in this group. */}
      {props.selectedId !== null && !open.some(({ row }) => row.environment.id === props.selectedId) ? props.selectedNotice : null}
      {collection.hasPreviousPage ? <SectionActionButton testID={`${props.testID}.previous`}
        icon="caret-left" title={t('common.previous')} disabled={props.disabled} onPress={collection.previousPage} /> : null}
      {collection.hasNextPage ? <SectionActionButton testID={`${props.testID}.next`}
        icon="caret-right" title={t('common.next')} disabled={props.disabled} onPress={() => collection.nextPage()} /> : null}
      {collection.snapshot.status === 'unavailable' ? <SurfaceStateCard testID={`${props.testID}.loadFailed`}
        size="line" kind="error" title={props.loadFailedTitle}
        reason={deploymentActionRefusalRemedy(failure?.code ?? 'deployment_unavailable')}
        diagnosticCode={failure?.code ?? null}
        {...(failure?.retryable ? { action: { label: t('common.retry'), onPress: () => { void collection.refresh(); } } } : {})} />
        : collection.snapshot.status !== 'ready' && rows.length === 0 ? <SurfaceStateCard size="line" kind="loading"
            testID={`${props.testID}.loading`} title={t('projects.deployments.loading')} />
        // Only refused rows listed: nothing can be chosen yet, so the empty state still leads to its prerequisite.
        : open.length === 0 ? <SurfaceStateCard size="line" kind="empty" testID={`${props.testID}.empty`}
            title={props.emptyTitle} reason={props.emptyBody}
            {...(props.emptyAction && !collection.hasNextPage
              ? { action: { ...props.emptyAction, testID: `${props.testID}.empty.action` } } : {})} /> : null}
    </ItemGroup>
    {closed.length > 0 ? <ItemGroup testID={`${props.testID}.unavailable`} title={t('projects.deployments.chooserUnavailable')}
      {...(sharedReason ? { description: sharedReason } : {})}>
      {closed.map(({ row, reason }) => {
        const part = partsById.get(row.environment.id);
        return <Item key={row.environment.id} testID={`${props.testID}:${row.environment.id}`}
          title={row.title} subtitle={sharedReason ? rowFacts(part, row.title) : reason}
          icon={<DeploymentEnvironmentMark platform={part?.platformMark ?? null} unlinked={part?.unlinked} catalog={part?.catalog} />}
          accessibilityRole="radio" accessibilityChecked={false} disabled showChevron={false} />;
      })}
    </ItemGroup> : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  preparation: { alignItems: 'flex-start', gap: theme.space.s8, padding: theme.space.s16 },
  paging: { flexDirection: 'row', justifyContent: 'center', gap: theme.space.s8, paddingVertical: theme.space.s8 },
}));
