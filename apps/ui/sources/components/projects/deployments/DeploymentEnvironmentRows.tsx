import * as React from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  Collection,
  ContextMenu,
  List,
  type CollectionAnatomy,
  type CollectionGroupAction,
  type CollectionRowActions,
  type HappierCollectionModel,
} from '@happier-dev/plugin-ui';
import { resolveCollectionShownFields } from '@happier-dev/plugin-ui/hostApi';
import {
  HAPPIER_PAGE_METRICS,
  HappierColumnEdgeContext,
  resolveHappierCollectionTableColumns,
} from '@happier-dev/plugin-ui/presentation';
import type { DeploymentEnvironmentCollectionV1, DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentSavedCheckSummaryV1 } from '@happier-dev/protocol/deployments/environmentHealthV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ItemGroup, ItemGroupDefaultSurfaceProvider } from '@/components/ui/lists/ItemGroup';
import { useItemGroupRowPosition } from '@/components/ui/lists/ItemGroupRowPosition';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { useCollectionShownFieldKeys } from '@/components/ui/lists/collection/useCollectionColumnPreferences';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { useCompactRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Typography } from '@/constants/Typography';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { useDeploymentEnvironmentRowParts } from './DeploymentEnvironmentCollection';
import { currentStep } from './DeploymentStepStrip';
import { deploymentActorIsViewer, deploymentActorLabel } from './deploymentPresentation';
import { useDeploymentActorPresentations, type DeploymentActorPresentation } from './useDeploymentActorPresentations';
import { formatDeploymentLiveAddress } from './deploymentLiveAddressFacts';
import { buildServiceCheckHref, deploymentEnvironmentRoute } from './deploymentNavigation';
import { deploymentProjectBands } from './deploymentProjectGroups';
import { DeploymentEnvironmentMark, DeploymentEnvironmentStateMark } from './rows/DeploymentEnvironmentRow';

import { deploymentEnvironmentFields, type DeploymentEnvironmentColumn } from './deploymentEnvironmentColumns';
import { useAppShellPluginUiDeclarationSources, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { ServiceColumnResources } from './ServiceColumnResources';
import { ServiceBylineFact, ServiceColumnCell } from './ServiceColumnCell';
export { deploymentEnvironmentColumns } from './deploymentEnvironmentColumns';

type EnvironmentItem = DeploymentEnvironmentCollectionV1['items'][number];
type RowParts = ReturnType<typeof useDeploymentEnvironmentRowParts>[number];
/** Row-local presentation facts keep the collection anatomy stable when one Environment changes. */
type Row = RowParts & Readonly<{ author: string | null; collectorMachineId: string | null }>;

/** Whether a row needs the person: a failed or unconfirmed deploy (the readiness owner's tone), never one at work. */
export function deploymentEnvironmentRowNeedsYou(
  row: Pick<Row, 'state'>,
): boolean {
  return row.state?.tone === 'danger' || row.state?.tone === 'warning';
}

type BandRow = Pick<Row, 'projectSourceId' | 'projectName' | 'title' | 'state'>;

/**
 * The Apps list's bands (lab envList) through the one Services band rule (deploymentProjectBands): Projects in the
 * page's own order, each a band on the list's one sheet that says how many of its Environments need the person; a
 * list of one Project stands unbanded.
 */
export function deploymentEnvironmentBands<T extends BandRow>(rows: readonly T[]) {
  const { banded, groups, groupOf } = deploymentProjectBands(rows, t('projects.deployments.allOtherProject'));
  const axis = groups.map((group) => {
    // The band's line says how many of its Environments need the person when that is more than one. One is said by its
    // own row right beneath ("Staging · Failed"), so the band naming it again says it twice (R16-D10).
    const speaking = banded && group.rows.length > 1 ? group.rows.filter(deploymentEnvironmentRowNeedsYou) : [];
    return {
      key: group.key,
      title: group.title,
      section: SERVICES_ONE_SHEET,
      ...(speaking.length > 1
        ? { description: t('projects.deployments.services.needYou', { count: speaking.length }), tone: 'danger' as const }
        : {}),
    };
  });
  return { axis, groupOf };
}

type DeploymentEnvironmentRowsProps = Readonly<{
  items: readonly EnvironmentItem[];
  serverId: string;
  lifetime: ServerAccountScopeLifetime | null;
  testID: string;
  accessibilityLabel: string;
  /** Rows shown for "Not backed up" open where that Environment's backups are set up. */
  openBackups?: boolean;
  /** On a Machine's own page: rows leave out the Machine they all run on (lab hereMachine). */
  hereMachine?: boolean;
  /** Explicitly opt in to the Services Apps columns. Machine rows leave this unset. */
  columns?: DeploymentEnvironmentColumnsBinding;
}>;

/**
 * The Environment rows shared by Services Apps, Project deployments and Machine What runs here.
 * Only callers with a Columns binding follow app-shell declarations and mount field Resources.
 */
export function DeploymentEnvironmentRows(props: DeploymentEnvironmentRowsProps) {
  return props.columns
    ? <DeploymentEnvironmentRowsWithColumns {...props} />
    : <DeploymentEnvironmentRowsBody {...props} />;
}

function DeploymentEnvironmentRowsWithColumns(props: DeploymentEnvironmentRowsProps) {
  const { projection, accountLifetime } = useAppShellPluginUiDeclarationSources();
  const localize = useProjectedPluginLocalizedTextResolver();
  const hereMachine = props.hereMachine === true;
  const contributed = React.useMemo(() => deploymentEnvironmentFields(hereMachine, projection, localize),
    [hereMachine, projection, localize]);
  const preferenceFields = React.useMemo(
    () => contributed.columns.map((column) => ({ key: column.key, defaultHidden: 'defaultHidden' in column && column.defaultHidden === true })),
    [contributed.columns],
  );
  const { shownKeys } = useCollectionShownFieldKeys({
    collectionId: props.columns!.collectionId,
    fields: preferenceFields,
  });
  const lifetime = areServerAccountScopesEqual(props.lifetime?.scope, accountLifetime?.scope) ? accountLifetime : null;
  return (
    <DeploymentEnvironmentRowsBody
      {...props}
      contributed={contributed}
      shownColumnKeys={shownKeys}
      resourceScope={{ projection, lifetime }}
    />
  );
}

/** Formats a running step's elapsed time as `m:ss` (lab f-a1 "Build · 0:52"). */
function formatDeployingStepDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

/** Running step caption for a flat Deployments row ("Build · 0:52"). */
function formatDeployingRowStepCaption(steps: readonly DeploymentStepV1[] | null, fallback: string | null): string | null {
  if (!steps || steps.length === 0) return fallback;
  const active = currentStep(steps);
  if (!active) return fallback;
  return active.durationMs !== undefined
    ? `${active.label} · ${formatDeployingStepDuration(active.durationMs)}`
    : active.label;
}

/** Compact step dots for a deploying row in the Last deploy slot (lab f-a1 `.fd3`). */
const DeploymentRowStepDots = React.memo(function DeploymentRowStepDots(
  props: Readonly<{ steps: readonly DeploymentStepV1[]; testID: string }>,
) {
  const { theme } = useUnistyles();
  return (
    <View
      testID={props.testID}
      accessibilityRole="list"
      accessibilityLabel={t('projects.deployments.steps')}
      style={flatStyles.stepDots}
    >
      {props.steps.map((step) => {
        const isRunning = step.state === 'running';
        const isDone = step.state === 'succeeded';
        const isFailed = step.state === 'failed' || step.state === 'outcome_unknown';
        const backgroundColor = isFailed
          ? theme.colors.status.error
          : isRunning
            ? theme.colors.text.primary
            : isDone
              ? theme.colors.text.secondary
              : theme.colors.border.strong;
        return (
          <View
            key={step.id}
            style={[
              flatStyles.stepDot,
              isRunning ? flatStyles.stepDotNow : null,
              { backgroundColor },
            ]}
          />
        );
      })}
    </View>
  );
});

const ROW_SECONDARY_ACTIONS = Object.freeze([
  { id: 'variables', labelKey: 'projects.deployments.tabVariables' as const },
  { id: 'settings', labelKey: 'projects.deployments.menuEdit' as const },
]);

type FlatRowProps = Readonly<{
  row: Row;
  index: number;
  testID: string;
  accessibilityLabel: string;
  secondaryActions: readonly Readonly<{ id: string; label: string }>[];
  hereMachine: boolean;
  showColumns: boolean;
  visibleColumns: readonly DeploymentEnvironmentColumn[];
  shownColumnKeySet: ReadonlySet<string>;
  contributedByline: ReturnType<typeof deploymentEnvironmentFields>['byline'];
  highlighted?: boolean;
  onPress: (environmentId: string) => void;
  onOpenCheck: (check: DeploymentSavedCheckSummaryV1) => void;
  onSecondaryAction: (row: Row, tab: EnvironmentRowMenuTab) => void;
}>;

const DeploymentEnvironmentFlatRow = React.memo(function DeploymentEnvironmentFlatRow(props: FlatRowProps) {
  const { theme } = useUnistyles();
  const { row, showColumns, hereMachine, visibleColumns, shownColumnKeySet, contributedByline, testID, onPress, onOpenCheck, onSecondaryAction } = props;
  const [menuOpen, setMenuOpen] = React.useState(false);

  const handlePress = React.useCallback(() => onPress(row.environmentId), [onPress, row.environmentId]);
  const handleOpenCheck = React.useCallback(() => {
    if (row.primarySavedCheck) onOpenCheck(row.primarySavedCheck);
  }, [onOpenCheck, row.primarySavedCheck]);
  const handleSelectAction = React.useCallback((id: string) => {
    setMenuOpen(false);
    onSecondaryAction(row, id === 'variables' ? 'variables' : 'settings');
  }, [onSecondaryAction, row]);

  const qualified = row.titleQualifier ? `${row.title} · ${row.titleQualifier}` : row.title;
  const displayTitle = row.projectName ? `${row.projectName} · ${qualified}` : qualified;

  const isRunningDeploy = row.steps !== null && row.steps.some((step) => step.state === 'running');
  const deployingStepCaption = isRunningDeploy ? formatDeployingRowStepCaption(row.steps, row.stepCaption) : row.stepCaption;
  const deployingAuthor = isRunningDeploy && row.author === t('projects.deployments.byYou')
    ? `started ${row.author}`
    : row.author;
  const lineRow = React.useMemo(
    () => (deployingStepCaption === row.stepCaption ? row : { ...row, stepCaption: deployingStepCaption }),
    [deployingStepCaption, row],
  );
  const line = deploymentEnvironmentRowLine(lineRow, deployingAuthor, { columns: showColumns, hereMachine });
  // On narrow/phone rows, status renders in its own trailing column (R3 fix 10), never inline in the subtitle.
  const phoneStateNode = !showColumns
    ? (row.stateWord ? (
        <DeploymentEnvironmentStateMark state={row.stateWord} variant="list" testID={`${testID}.stateWord`} />
      ) : row.removedAtMs !== undefined ? (
        <DeploymentRemovedState atMs={row.removedAtMs} testID={`${testID}.stateWord`} />
      ) : row.state ? (
        <EnvironmentStateWord row={row} />
      ) : null)
    : null;

  const metaStyle = React.useMemo(() => ({
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  }), [theme.colors.text.secondary]);

  const ageNode = !showColumns && !row.steps && row.lastDeployAtMs !== null
    ? <DeploymentRowAge atMs={row.lastDeployAtMs} prefix={[line, row.lastDeployVersion].filter(Boolean).join(' · ')} style={metaStyle} />
    : null;
  const facts = showColumns
    ? contributedByline.filter((fact) => !shownColumnKeySet.has(fact.field.id))
    : contributedByline.slice(0, 2);
  const hasByline = Boolean(ageNode || line || facts.length > 0);

  return (
    <View>
      {props.index > 0 ? (
        <View style={[flatStyles.divider, { backgroundColor: theme.colors.border.divider }]} />
      ) : null}
      <View
        testID={props.highlighted ? `${testID}.highlighted` : undefined}
        style={[
          flatStyles.row,
          hasByline ? flatStyles.rowTwoLine : flatStyles.rowOneLine,
          props.highlighted ? [
            flatStyles.rowHighlighted,
            { backgroundColor: theme.colors.surface.elevated, borderColor: theme.colors.border.strong },
          ] : null,
        ]}
      >
        <Pressable
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={props.accessibilityLabel}
          accessibilityState={props.highlighted ? { selected: true } : undefined}
          onPress={handlePress}
          style={({ pressed }) => [
            flatStyles.rowMain,
            pressed ? { backgroundColor: theme.colors.surface.pressed } : null,
          ]}
        >
          <View style={flatStyles.markSlot}>
            <DeploymentEnvironmentMark platform={row.platformMark} unlinked={row.unlinked} />
          </View>
          <View style={flatStyles.textColumn}>
            <Text variant="label" numberOfLines={showColumns ? 1 : 2} style={[flatStyles.title, { color: theme.colors.text.primary }]}>
              {displayTitle}
            </Text>
            {hasByline ? (
              <View style={flatStyles.bylineRow}>
                {ageNode ? (
                  <View style={flatStyles.bylineTextWrap}>{ageNode}</View>
                ) : line ? (
                  <Text variant="meta" numberOfLines={1} style={metaStyle}>
                    {line}
                  </Text>
                ) : null}
                {facts.map((fact) => (
                  <ServiceBylineFact
                    key={fact.field.id}
                    fact={fact}
                    environmentId={row.environmentId}
                    collectorMachineId={row.collectorMachineId}
                    testID={`${testID}:byline:${fact.field.id}`}
                  />
                ))}
              </View>
            ) : null}
          </View>
          {phoneStateNode ? (
            <View testID={`${testID}:column:state`} style={flatStyles.phoneStateCell}>
              {phoneStateNode}
            </View>
          ) : null}
          {showColumns ? visibleColumns.map((column) => {
            const isEnd = column.align === 'end';
            const isState = !('field' in column) && column.key === 'state';
            let cell: React.ReactNode = null;
            if ('field' in column) {
              cell = <ServiceColumnCell column={column} environmentId={row.environmentId} collectorMachineId={row.collectorMachineId} />;
            } else if (column.key === 'lastDeploy') {
              cell = row.steps ? (
                <DeploymentRowStepDots
                  steps={row.steps}
                  testID={`${testID}.steps`}
                />
              ) : row.lastDeployAtMs === null ? null : (
                <DeploymentRowAge atMs={row.lastDeployAtMs} prefix={row.lastDeployVersion} style={metaStyle} />
              );
            } else if (column.key === 'runsOn') {
              cell = row.runsOn ? <MiddleEllipsisText value={row.runsOn} style={metaStyle} /> : null;
            } else if (column.key === 'state') {
              cell = row.stateWord ? (
                <DeploymentEnvironmentStateMark state={row.stateWord} variant="list" testID={`${testID}.stateWord`} />
              ) : row.removedAtMs === undefined ? null : (
                <DeploymentRemovedState atMs={row.removedAtMs} testID={`${testID}.stateWord`} />
              );
            }
            return (
              <View
                key={column.key}
                testID={`${testID}:column:${column.key}`}
                style={[
                  flatStyles.columnCell,
                  { width: column.minWidth },
                  isState
                    ? flatStyles.stateCell
                    : isEnd
                      ? flatStyles.columnCellEnd
                      : flatStyles.columnCellStart,
                ]}
              >
                {cell}
              </View>
            );
          }) : null}
        </Pressable>
        {row.primarySavedCheck ? (
          <View style={flatStyles.menuSlot}>
            <IconButton
              testID={`${testID}.monitoring`}
              iconName="pulse"
              variant="plain"
              tone={row.primarySavedCheck.status === 'down' ? 'danger' : 'default'}
              accessibilityLabel={`${t('projects.deployments.overviewStatus.openCheck')}: ${row.primarySavedCheck.name}`}
              tooltip={row.primarySavedCheck.name}
              onPress={handleOpenCheck}
            />
          </View>
        ) : null}
        {showColumns ? (
          <View style={flatStyles.menuSlot}>
            <ContextMenu
              open={menuOpen}
              onOpenChange={setMenuOpen}
              trigger=""
              triggerIcon="more"
              triggerTextTone="secondary"
              triggerSize="small"
              triggerAccessibilityLabel={t('common.more')}
              testID={`${testID}.menu`}
              items={props.secondaryActions}
              onSelect={handleSelectAction}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
});

function DeploymentEnvironmentRowsBody(props: DeploymentEnvironmentRowsProps & Readonly<{
  contributed?: ReturnType<typeof deploymentEnvironmentFields>;
  shownColumnKeys?: readonly string[];
  resourceScope?: Omit<React.ComponentProps<typeof ServiceColumnResources>, 'children'>;
}>) {
  const { theme } = useUnistyles();
  const hereMachine = props.hereMachine === true;
  const phone = useDeviceType() === 'phone';
  const [measuredWidth, setMeasuredWidth] = React.useState<number | null>(null);
  const contributed = React.useMemo(() => props.contributed ?? deploymentEnvironmentFields(hereMachine),
    [hereMachine, props.contributed]);
  const router = useRouter();
  const parts = useDeploymentEnvironmentRowParts(
    props.items,
    `${props.testID}.row`,
    props.lifetime,
    'row',
  );
  // Who did each latest deploy: its captured actor through the one actor display owner ("by you", a name, an agent
  // and whose session, a workflow). The requester is an audit fact and never names the row.
  const accountId = props.lifetime?.scope.accountId ?? null;
  const actors = React.useMemo(() => parts.map((row) => row.actor), [parts]);
  const presentations = useDeploymentActorPresentations({ actors, scope: props.lifetime?.scope ?? NO_SCOPE,
    accountLifetime: props.lifetime, active: props.lifetime !== null });
  const rows = useAuthoredRows(props.items, parts, presentations, accountId);
  const { serverId } = props;
  const openBackups = props.openBackups === true;
  const byId = React.useMemo(
    () => new Map(rows.map((row) => [row.environmentId, row])),
    [rows],
  );
  const open = React.useCallback(
    (key: string | number | null) => {
      const row = key === null ? undefined : byId.get(String(key));
      if (!row) return;
      router.push(
        deploymentEnvironmentRoute({
          serverId,
          projectSourceId: row.projectSourceId,
          environmentId: row.environmentId,
          ...(openBackups
            ? {
                tab: 'settings' as const,
                section: 'backups' as const,
                setup: 'backups' as const,
              }
            : {}),
        }),
      );
    },
    [byId, openBackups, router, serverId],
  );
  const openRow = useEventCallback((environmentId: string) => open(environmentId));
  const openCheck = React.useCallback((check: DeploymentSavedCheckSummaryV1) => {
    router.push(
      buildServiceCheckHref({
        automationId: check.automationId,
        triggerId: check.triggerId,
        checkId: check.checkId,
      }) as never,
    );
  }, [router]);
  const openTab = React.useCallback((row: Row, tab: EnvironmentRowMenuTab) => {
    router.push(deploymentEnvironmentRoute({ serverId, projectSourceId: row.projectSourceId, environmentId: row.environmentId, tab }));
  }, [router, serverId]);

  const showColumns = !phone && (measuredWidth === null || measuredWidth >= 520);
  const candidateColumns = React.useMemo(
    () => resolveCollectionShownFields(contributed.columns, props.shownColumnKeys ?? null),
    [contributed.columns, props.shownColumnKeys],
  );
  const visibleColumns = React.useMemo(() => {
    if (!showColumns) return EMPTY_COLUMNS;
    if (measuredWidth === null) return candidateColumns;
    const availableWidth = Math.max(0, measuredWidth - HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx * 2 - HAPPIER_PAGE_METRICS.rowLeadingColumnPx - 40);
    const resolved = resolveHappierCollectionTableColumns({
      columns: [
        { key: 'title', minWidth: DEPLOYMENT_ENVIRONMENT_TITLE_MIN_WIDTH, priority: 0, flex: true },
        ...candidateColumns,
      ],
      availableWidth,
      gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx,
    });
    const resolvedKeys = new Set(resolved.map((col) => col.key));
    return candidateColumns.filter((col) => resolvedKeys.has(col.key));
  }, [candidateColumns, measuredWidth, showColumns]);

  const shownColumnKeySet = React.useMemo(
    () => new Set(visibleColumns.map((col) => col.key)),
    [visibleColumns],
  );

  const onColumnsFit = props.columns?.onColumnsFit;
  React.useEffect(() => {
    if (!onColumnsFit) return;
    onColumnsFit(showColumns ? visibleColumns.map((col) => col.key) : null);
  }, [onColumnsFit, showColumns, visibleColumns]);

  const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
    const width = event.nativeEvent.layout.width;
    if (width > 0) setMeasuredWidth((prev) => (prev === width ? prev : width));
  }, []);

  const secondaryActions = React.useMemo(
    () => ROW_SECONDARY_ACTIONS.map((action) => ({ id: action.id, label: t(action.labelKey) })),
    [],
  );

  const inSection = useItemGroupRowPosition() !== null;
  const enclosingEdgePx = React.useContext(HappierColumnEdgeContext);
  const sheetAfter = React.useContext(ServicesPageSheetAfterContext);
  const highlightedEnvironmentId = React.useContext(DeploymentEnvironmentHighlightedIdContext);
  const sheetMarginTop = sheetAfter === 'purpose'
    ? HAPPIER_PAGE_METRICS.sectionGapPx
    : sheetAfter === 'line'
      ? HAPPIER_PAGE_METRICS.collectionLineSheetGapPx
      : 0;

  const renderRow = (row: Row, index: number) => {
    const rowTestID = `${props.testID}.row.${row.environmentId}`;
    const accessibilityLabel = [
      row.projectName,
      row.title,
      row.titleQualifier,
      row.state?.text,
      row.state?.causeTitle,
      row.runsOn,
    ].filter(Boolean).join(', ');
    return (
      <DeploymentEnvironmentFlatRow
        key={row.environmentId}
        row={row}
        index={index}
        testID={rowTestID}
        accessibilityLabel={accessibilityLabel}
        secondaryActions={secondaryActions}
        hereMachine={hereMachine}
        showColumns={showColumns}
        visibleColumns={visibleColumns}
        shownColumnKeySet={shownColumnKeySet}
        contributedByline={contributed.byline}
        highlighted={highlightedEnvironmentId === row.environmentId}
        onPress={openRow}
        onOpenCheck={openCheck}
        onSecondaryAction={openTab}
      />
    );
  };

  const flatList = (
    <CoreCollectionScope>
      <View
        testID={`${props.testID}.table`}
        accessibilityLabel={props.accessibilityLabel}
        onLayout={handleLayout}
        style={[
          flatStyles.sheet,
          {
            backgroundColor: theme.colors.surface.base,
            borderColor: theme.colors.border.surface,
            marginTop: sheetMarginTop,
          },
        ]}
      >
        {props.columns ? (
          <List
            density="flush"
            items={rows}
            keyForItem={row => row.environmentId}
            pageLayout={APPS_ROW_LAYOUT}
            renderItem={renderRow}
          />
        ) : rows.map(renderRow)}
      </View>
    </CoreCollectionScope>
  );

  const list = (
    <HappierColumnEdgeContext.Provider value={inSection ? HAPPIER_PAGE_METRICS.sheetInsetPx : enclosingEdgePx}>
      <ListPresentationProvider value="page" pageInsets="contained">
        {inSection ? (
          <ItemGroupDefaultSurfaceProvider value="flat">
            <ItemGroup header="none" surface="none" testID={props.testID}>{flatList}</ItemGroup>
          </ItemGroupDefaultSurfaceProvider>
        ) : <PageContentColumn testID={props.testID} style={phone ? flatStyles.phoneGutter : undefined}>{flatList}</PageContentColumn>}
      </ListPresentationProvider>
    </HappierColumnEdgeContext.Provider>
  );

  return (
    <EnvironmentRowMenuContext.Provider value={openTab}>
      {props.resourceScope?.lifetime ? <ServiceColumnResources {...props.resourceScope}>
        {list}
      </ServiceColumnResources> : list}
    </EnvironmentRowMenuContext.Provider>
  );
}

const EMPTY_COLUMNS: readonly DeploymentEnvironmentColumn[] = Object.freeze([]);
const TWO_LINE_ROW_HEIGHT = 54;
const APPS_ROW_LAYOUT = { estimatedRowHeight: TWO_LINE_ROW_HEIGHT };

type EnvironmentRowMenuTab = 'variables' | 'settings';
const EnvironmentRowMenuContext = React.createContext<((row: Row, tab: EnvironmentRowMenuTab) => void) | null>(null);

const NO_SCOPE: ServerAccountScope = Object.freeze({ serverId: '', accountId: '' });

/**
 * Each row with its author, keeping the row's identity while its parts and author are unchanged: a name that resolves
 * (a Session's Agent, a Workflow's title, a person) redraws only the rows it names.
 */
function useAuthoredRows(items: readonly EnvironmentItem[], parts: readonly RowParts[],
  presentations: readonly DeploymentActorPresentation[], accountId: string | null): readonly Row[] {
  const authored = React.useRef(new WeakMap<RowParts, Row>());
  const previous = React.useRef<readonly Row[]>([]);
  return React.useMemo(() => {
    const rows = parts.map((part, index) => {
      const presentation = presentations[index];
      const author = deploymentActorIsViewer(part.actor, accountId) ? t('projects.deployments.byYou')
        : presentation ? deploymentActorLabel(presentation, part.actor, accountId) : null;
      const collectorMachineId = items[index]!.environment.telemetryMachineId ?? null;
      const known = authored.current.get(part);
      if (known && known.author === author && known.collectorMachineId === collectorMachineId) return known;
      const row = { ...part, author, collectorMachineId };
      authored.current.set(part, row);
      return row;
    });
    const same = rows.length === previous.current.length && rows.every((row, index) => row === previous.current[index]);
    if (!same) previous.current = rows;
    return previous.current;
  }, [accountId, items, parts, presentations]);
}

function DeploymentRowAge(props: Readonly<{
  atMs: number;
  prefix: string | null;
  style: React.ComponentProps<typeof Text>['style'];
}>) {
  const age = useCompactRelativeTime(props.atMs);
  return <Text variant="meta" style={props.style} numberOfLines={1}>
    {props.prefix ? `${props.prefix} · ${age}` : age}
  </Text>;
}

function DeploymentRemovedState(props: Readonly<{ atMs: number; testID: string }>) {
  const when = useCompactRelativeTime(props.atMs);
  return <DeploymentEnvironmentStateMark testID={props.testID} variant="list"
    state={{ tone: 'quiet', text: t('projects.deployments.removedOn', { when }) }} />;
}

type LineRow = Pick<Row, 'deploymentTitle' | 'runsOn' | 'steps' | 'stepCaption' | 'liveAddress'>
  & { lastDeploy?: string | null }
  & Partial<Pick<Row, 'state'>>;

/**
 * An Environment row's second line (lab envRow): what was deployed and who asked for it. Where the columns are not
 * drawn (a phone) it folds them in, most important first: the step at work, what, who, where, when. How it runs
 * ("Compose") is never the line; nothing known draws no line.
 */
export function deploymentEnvironmentRowLine(row: LineRow, author: string | null,
  layout: Readonly<{ columns: boolean; hereMachine: boolean }>): string | null {
  // Where it answers (its live address's host) leads: no Address column is drawn for the few rows that have one
  // (UI refinements 11-16).
  const address = row.liveAddress ? formatDeploymentLiveAddress(row.liveAddress) : null;
  const cause = row.state?.causeTitle;
  const facts = layout.columns
    ? [cause, row.steps ? row.stepCaption : null, address, row.deploymentTitle, author]
    : [cause, row.steps ? row.stepCaption : null, address, row.deploymentTitle, author,
        layout.hereMachine ? null : row.runsOn, row.steps ? null : row.lastDeploy];
  const line = facts.filter(Boolean).join(' · ');
  return line === '' ? null : line;
}

/** The state that leads a phone row's line 2 (it speaks: a failure, an unconfirmed or running deploy); none beside columns. */
export function deploymentEnvironmentRowLeadState<T extends Pick<Row, 'state'>>(row: T, layout: Readonly<{ columns: boolean }>): T['state'] {
  return layout.columns ? null : row.state;
}

/** Services → Apps's table kind for the Columns choice: one id on every client, never a Project or Environment. */
export const SERVICES_APPS_COLLECTION_ID = 'happier.services.apps';

export type DeploymentEnvironmentColumnsBinding = Readonly<{
  collectionId: string;
  /** The columns the width admits now, for the Columns menu's "too narrow". */
  onColumnsFit?: (fieldKeys: readonly string[] | null) => void;
}>;

export const SERVICES_APPS_COLUMNS_BINDING: DeploymentEnvironmentColumnsBinding = { collectionId: SERVICES_APPS_COLLECTION_ID };

/** The Environment name's floor before a chosen column gives way. */
const DEPLOYMENT_ENVIRONMENT_TITLE_MIN_WIDTH = 200;

/**
 * What stands right above a Services page list's table: the page head's count line or band (Collection `sheetAfter`).
 * The Services page states it once for every view; a list elsewhere (a section, Monitoring) states nothing.
 */
export const ServicesPageSheetAfterContext = React.createContext<'purpose' | 'line' | undefined>(undefined);

/** Optional Environment ID to highlight with the "it keeps going" outline emphasis (deploy-flow-final f-e4). */
export const DeploymentEnvironmentHighlightedIdContext = React.createContext<string | null>(null);

/** Every band of a Services list stands on its one sheet, under the one bar that names the columns (lab envList). */
export const SERVICES_ONE_SHEET = { key: 'services', title: '' } as const;

/**
 * The Services page's list shell: a page-scrolling Collection list that lies flat on the page (DESIGN "browse flat";
 * owner rule 11-15 "no card chrome on lists", lab monitoring-1115): the bar that names its columns, then each group's
 * title with its count over its rows, recomposing into two-line rows on a phone. Apps, Databases, Domains, Checks,
 * Watched and Monitoring draw their rows through it.
 */
export function ServicesPageList<Item>(props: Readonly<{
  testID: string;
  model: HappierCollectionModel<Item>;
  anatomy: CollectionAnatomy<Item>;
  accessibilityLabel: string;
  /** A band's one action (Watched: Retry a Machine whose services couldn't be read). */
  groupAction?: (groupKey: string) => CollectionGroupAction | null;
  /** A row's ⋯ (Collection `useRowActions`: one stable module-level hook). */
  useRowActions?: (item: Item) => CollectionRowActions;
  /** A row's current facts at the row boundary (Collection `useRowItem`: one stable module-level hook). */
  useRowItem?: (item: Item) => Item;
  /** Rows by default; Monitoring can show its checks as the Collection's cards. */
  presentation?: 'list' | 'grid';
  /** The table's Columns choice and the columns its width admits (Services → Apps). */
  columns?: DeploymentEnvironmentColumnsBinding;
}>) {
  // Inside a page section's body (an Environment's Domains under "1 domain") the section already stands its content on
  // the sheet edge, so the list's sheet takes that edge; on the Services page the list is the page's own flat list.
  const inSection = useItemGroupRowPosition() !== null;
  const enclosingEdgePx = React.useContext(HappierColumnEdgeContext);
  const sheetAfter = React.useContext(ServicesPageSheetAfterContext);
  const collection = (
    <CoreCollectionScope>
      <Collection<Item>
        testID={`${props.testID}.table`}
        {...(sheetAfter === undefined ? {} : { sheetAfter })}
        model={props.model}
        anatomy={props.anatomy}
        accessibilityLabel={props.accessibilityLabel}
        presentation={props.presentation ?? 'list'}
        detail="none"
        scroll="page"
        minListWidth={0}
        minDetailWidth={0}
        preferredListRatio={1}
        {...(props.groupAction ? { groupAction: props.groupAction } : {})}
        {...(props.useRowActions ? { useRowActions: props.useRowActions } : {})}
        {...(props.useRowItem ? { useRowItem: props.useRowItem } : {})}
        {...(props.columns ? { columns: { collectionId: props.columns.collectionId } } : {})}
        {...(props.columns?.onColumnsFit ? { onColumnsFit: props.columns.onColumnsFit } : {})}
      />
    </CoreCollectionScope>
  );
  return (
    <HappierColumnEdgeContext.Provider value={inSection ? HAPPIER_PAGE_METRICS.sheetInsetPx : enclosingEdgePx}>
    <ListPresentationProvider value="page" pageInsets="contained">
      {/* On the page the Collection is the flat page list itself in the page's column, so its marks, section titles and
          column bar stand on the header's edges (monitoring-1115 B1); inside a page section it takes that section's sheet. */}
      {inSection ? (
        <ItemGroupDefaultSurfaceProvider value="flat">
          <ItemGroup header="none" surface="none" testID={props.testID}>{collection}</ItemGroup>
        </ItemGroupDefaultSurfaceProvider>
      ) : <PageContentColumn testID={props.testID}>{collection}</PageContentColumn>}
    </ListPresentationProvider>
    </HappierColumnEdgeContext.Provider>
  );
}

/** The state word that needs the person (Failed, Running, not verified) or the work in progress; healthy says nothing. */
function EnvironmentStateWord(props: Readonly<{ row: Row }>) {
  return props.row.state ? <DeploymentEnvironmentStateMark state={props.row.state} /> : null;
}

const flatStyles = StyleSheet.create((theme) => ({
  sheet: {
    borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx,
    borderWidth: 1,
    overflow: 'hidden',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 18,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx,
    gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx,
  },
  rowHighlighted: {
    borderWidth: 1,
    borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: HAPPIER_PAGE_METRICS.rowLeadingGapPx,
  },
  rowOneLine: {
    minHeight: HAPPIER_PAGE_METRICS.rowMinHeightPx,
    paddingVertical: theme.space.s8,
  },
  rowTwoLine: {
    minHeight: TWO_LINE_ROW_HEIGHT,
    paddingVertical: 7,
  },
  markSlot: {
    width: HAPPIER_PAGE_METRICS.rowLeadingColumnPx,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
    gap: theme.space.s2,
  },
  title: {
    ...Typography.variant('label'),
  },
  bylineRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    flexShrink: 1,
    columnGap: theme.space.s8,
  },
  bylineTextWrap: {
    flexShrink: 1,
    minWidth: 0,
  },
  columnCell: {
    flexShrink: 0,
    alignSelf: 'center',
  },
  columnCellStart: {
    alignItems: 'flex-start',
  },
  columnCellEnd: {
    alignItems: 'flex-end',
  },
  // Row-direction end-aligned container prevents RNW shrink-wrap ellipsis clipping on "• Deployed".
  stateCell: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    flexShrink: 0,
  },
  phoneStateCell: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    flexShrink: 0,
    marginLeft: theme.space.s8,
  },
  phoneGutter: {
    paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
  },
  menuSlot: {
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  stepDot: {
    width: 5,
    height: 5,
    borderRadius: 999,
  },
  stepDotNow: {
    width: 12,
  },
}));
