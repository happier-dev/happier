import * as React from 'react';
import { View } from 'react-native';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  Collection,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionGroupAction,
  type CollectionRowActions,
  type HappierCollectionModel,
} from '@happier-dev/plugin-ui';
import {
  HAPPIER_PAGE_METRICS,
  HappierColumnEdgeContext,
} from '@happier-dev/plugin-ui/presentation';
import type { DeploymentEnvironmentCollectionV1, DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentSavedCheckSummaryV1 } from '@happier-dev/protocol/deployments/environmentHealthV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ItemGroup, ItemGroupDefaultSurfaceProvider } from '@/components/ui/lists/ItemGroup';
import { useItemGroupRowPosition } from '@/components/ui/lists/ItemGroupRowPosition';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { useIsWidgetFrameBody } from '@/components/widgets/frame/widgetFrameBody';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { useCompactRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { Typography } from '@/constants/Typography';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { isSameDeploymentName, useDeploymentEnvironmentRowParts } from './DeploymentEnvironmentCollection';
import { currentStep } from './DeploymentStepStrip';
import { deploymentActorIsViewer, deploymentActorLabel } from './deploymentPresentation';
import { useDeploymentActorPresentations, type DeploymentActorPresentation } from './useDeploymentActorPresentations';
import { formatDeploymentLiveAddress } from './deploymentLiveAddressFacts';
import { buildServiceCheckHref, deploymentEnvironmentRoute } from './deploymentNavigation';
import { deploymentProjectBands } from './deploymentProjectGroups';
import { DeploymentEnvironmentMark, DeploymentEnvironmentStateMark } from './rows/DeploymentEnvironmentRow';

import { deploymentEnvironmentFields, type DeploymentEnvironmentColumn } from './deploymentEnvironmentColumns';
import { useAppShellPluginUiDeclarationSources, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { PluginSurfaceProjectionDemand } from '@/components/plugins/surfaces/PluginSurfaceProjectionDemand';
import { LIST_EXTENSION_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { renderServiceColumnRowPresentation, ServiceColumnResources } from './ServiceColumnResources';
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
  /** The page's primary collection acquires declarations on behalf of its sibling lists. */
  demandColumnProjection?: boolean;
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
  const lifetime = areServerAccountScopesEqual(props.lifetime?.scope, accountLifetime?.scope) ? accountLifetime : null;
  const body = <DeploymentEnvironmentRowsBody {...props} contributed={contributed} />;
  return <>
    {props.lifetime && props.demandColumnProjection ? <PluginSurfaceProjectionDemand accountScope={props.lifetime.scope}
      sections={LIST_EXTENSION_PROJECTION_SECTIONS} /> : null}
    {lifetime ? <ServiceColumnResources projection={projection} lifetime={lifetime}>{body}</ServiceColumnResources> : body}
  </>;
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
      style={rowStyles.stepDots}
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
              rowStyles.stepDot,
              isRunning ? rowStyles.stepDotNow : null,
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
  { id: 'settings', labelKey: 'projects.deployments.menuEdit' },
] as const);

type EnvironmentRowMenuTab = typeof ROW_SECONDARY_ACTIONS[number]['id'];
const EnvironmentRowActionsContext = React.createContext<Readonly<{
  testID(row: Row): string;
  openCheck(check: DeploymentSavedCheckSummaryV1): void;
  openTab(row: Row, tab: EnvironmentRowMenuTab): void;
  secondaryActions: NonNullable<CollectionRowActions['secondaryActions']>;
}> | null>(null);

function useEnvironmentRowActions(row: Row): CollectionRowActions {
  const actions = React.useContext(EnvironmentRowActionsContext)!;
  const check = row.primarySavedCheck;
  const accessory = check ? <IconButton
    testID={`${actions.testID(row)}.monitoring`}
    iconName="pulse"
    variant="plain"
    tone={check.status === 'down' ? 'danger' : 'default'}
    accessibilityLabel={`${t('projects.deployments.overviewStatus.openCheck')}: ${check.name}`}
    tooltip={check.name}
    onPress={() => actions.openCheck(check)}
  /> : null;
  if (actions.secondaryActions.length === 0) return { accessory };
  return {
    accessory,
    secondaryActions: actions.secondaryActions,
    onSecondaryAction: id => {
      const action = ROW_SECONDARY_ACTIONS.find(action => action.id === id);
      if (action) actions.openTab(row, action.id);
    },
  };
}

const environmentRowKey = (row: Row) => row.environmentId;

/** The Project's name before the Environment's, said once when both carry the same name. */
const rowProjectName = (row: Row) => row.projectName !== null && isSameDeploymentName(row.projectName, row.title) ? null : row.projectName;

function DeploymentEnvironmentRowsBody(props: DeploymentEnvironmentRowsProps & Readonly<{
  contributed?: ReturnType<typeof deploymentEnvironmentFields>;
}>) {
  const hereMachine = props.hereMachine === true;
  const phone = useDeviceType() === 'phone';
  const [truncateTitle, setTruncateTitle] = React.useState(!phone);
  const reportFit = props.columns?.onColumnsFit;
  const onColumnsFit = React.useCallback((keys: readonly string[] | null, emptyKeys: readonly string[]) => {
    setTruncateTitle((keys?.length ?? 0) > 0);
    reportFit?.(keys, emptyKeys);
  }, [reportFit]);
  const { theme } = useUnistyles();
  const contributed = React.useMemo(() => props.contributed ?? deploymentEnvironmentFields(hereMachine),
    [hereMachine, props.contributed]);
  const router = useRouter();
  const parts = useDeploymentEnvironmentRowParts(props.items, `${props.testID}.row`, props.lifetime, 'row');
  // The captured deploy actor supplies the byline. The requester is only an audit fact.
  const accountId = props.lifetime?.scope.accountId ?? null;
  const actors = React.useMemo(() => parts.map(row => row.actor), [parts]);
  const presentations = useDeploymentActorPresentations({ actors, scope: props.lifetime?.scope ?? NO_SCOPE,
    accountLifetime: props.lifetime, active: props.lifetime !== null });
  const rows = useAuthoredRows(props.items, parts, presentations, accountId);
  const { serverId, openBackups } = props;
  const byId = React.useMemo(() => new Map(rows.map(row => [row.environmentId, row])), [rows]);
  const addressOf = React.useCallback((row: Row) => ({
    serverId,
    projectSourceId: row.projectSourceId,
    environmentId: row.environmentId,
    ...(openBackups ? { tab: 'settings' as const, section: 'backups' as const, setup: 'backups' as const } : {}),
  }), [openBackups, serverId]);
  const openEnvironment = React.useCallback((row: Row) => router.push(deploymentEnvironmentRoute(addressOf(row))), [addressOf, router]);
  const open = React.useCallback((key: string | number | null) => {
    const row = key === null ? undefined : byId.get(String(key));
    if (row) openEnvironment(row);
  }, [byId, openEnvironment]);
  const testID = React.useCallback((row: Row) => `${props.testID}.row.${row.environmentId}`, [props.testID]);
  const actions = React.useMemo(() => ({
    testID,
    openCheck: (check: DeploymentSavedCheckSummaryV1) => router.push(buildServiceCheckHref({
      serverId, automationId: check.automationId, triggerId: check.triggerId, checkId: check.checkId,
    }) as never),
    openTab: (row: Row, tab: EnvironmentRowMenuTab) => router.push(deploymentEnvironmentRoute({
      serverId, projectSourceId: row.projectSourceId, environmentId: row.environmentId, tab,
    })),
    secondaryActions: phone ? [] : ROW_SECONDARY_ACTIONS.map(action => ({ id: action.id, label: t(action.labelKey) })),
  }), [phone, router, serverId, testID]);
  const model = useHappierCollection({ items: rows, keyOf: environmentRowKey, openKey: null, onOpenChange: open });
  const highlighted = React.useContext(DeploymentEnvironmentHighlightedIdContext);
  const anatomy = React.useMemo<CollectionAnatomy<Row>>(() => ({
    columnTitles: { title: t('projects.deployments.services.columnEnvironment') },
    titleMinWidth: DEPLOYMENT_ENVIRONMENT_TITLE_MIN_WIDTH,
    titleTruncates: truncateTitle,
    testID,
    title: row => [rowProjectName(row), row.title, row.titleQualifier].filter(Boolean).join(' · '),
    accessibilityLabel: row => [rowProjectName(row), row.title, row.titleQualifier, row.state?.text, row.state?.causeTitle, row.runsOn]
      .filter(Boolean).join(', '),
    glyph: row => <DeploymentEnvironmentMark platform={row.platformMark} unlinked={row.unlinked} catalog={row.catalog} />,
    titleMetaAlign: 'row',
    titleMeta: (row, layout) => {
      if (layout?.hiddenColumnKeys?.has('state')) return null;
      const state = renderDeploymentEnvironmentState(row, testID(row));
      return state ? <View testID={`${testID(row)}:column:state`}>{state}</View> : null;
    },
    byline: (row, layout) => {
      const columns = layout?.fieldColumns === true;
      const foldsColumn = (key: string) => !layout?.shownColumnKeys?.has(key) && !layout?.hiddenColumnKeys?.has(key);
      const foldedFacts = contributed.byline.filter(fact => foldsColumn(fact.field.id));
      const facts = columns ? foldedFacts : foldedFacts.slice(0, 2);
      const deploying = row.steps?.some(step => step.state === 'running') === true;
      const caption = deploying ? formatDeployingRowStepCaption(row.steps, row.stepCaption) : row.stepCaption;
      const author = deploying && row.author === t('projects.deployments.byYou') ? `started ${row.author}` : row.author;
      const separateCause = !columns || layout?.hiddenColumnKeys?.has('state');
      const cause = separateCause ? row.state?.causeTitle ?? null : null;
      const lineRow = caption === row.stepCaption ? row : { ...row, stepCaption: caption };
      const lastDeploy = foldsColumn('lastDeploy');
      const line = deploymentEnvironmentRowLine(lineRow, author, {
        cause: !separateCause,
        runsOn: !hereMachine && foldsColumn('runsOn'),
        lastDeploy,
      });
      const age = lastDeploy && !row.steps ? row.lastDeployAtMs : null;
      if (cause === null && age === null && line === null && facts.length === 0) return null;
      const rowId = testID(row);
      const onOpen = () => openEnvironment(row);
      const bylineReadout = { testID: `${rowId}.byline`, onOpen };
      return <View pointerEvents="box-none" style={rowStyles.byline}>
        {age !== null ? <DeploymentRowAge atMs={age} line={line} version={row.lastDeployVersion}
          readout={bylineReadout} /> : line !== null ? <DeploymentBylineText text={line} {...bylineReadout} /> : null}
        {facts.map(fact => <ServiceBylineFact key={fact.field.id} fact={fact}
          environmentId={row.environmentId} collectorMachineId={row.collectorMachineId} testID={`${rowId}:byline:${fact.field.id}`}
          onOpen={onOpen} />)}
        {cause !== null ? <Tooltip label={cause} onPress={onOpen} testID={`${rowId}.causeWrap`} style={rowStyles.bylineCauseControl}>
          <Text variant="meta" numberOfLines={2} style={rowStyles.meta} testID={`${rowId}.cause`}>{cause}</Text>
        </Tooltip> : null}
      </View>;
    },
    bylineHasControls: true,
    fields: contributed.columns.map(column => ({ ...column, listColumn: !phone,
      ...('field' in column ? { control: true } : {}),
      render: row => renderDeploymentEnvironmentColumn(column, row, testID(row), openEnvironment),
    })),
    ...(highlighted === null ? {} : { wrapItem: (row, content) => row.environmentId !== highlighted ? content : (
      <View testID={`${testID(row)}.highlighted`} style={[rowStyles.highlighted,
        { backgroundColor: theme.colors.surface.elevated, borderColor: theme.colors.border.strong }]}
        accessibilityState={{ selected: true }}>
        {content}
      </View>
    ) }),
  }), [contributed, hereMachine, highlighted, openEnvironment, phone, testID, theme.colors.border.strong, theme.colors.surface.elevated, truncateTitle]);
  return <EnvironmentRowActionsContext.Provider value={actions}>
    <ServicesPageList testID={props.testID} model={model} anatomy={anatomy}
      accessibilityLabel={props.accessibilityLabel} useRowActions={useEnvironmentRowActions}
      hideListColumnHeader onColumnsFit={onColumnsFit}
      {...(props.columns ? { columns: props.columns } : {})} />
  </EnvironmentRowActionsContext.Provider>;
}

function renderDeploymentEnvironmentState(row: Row, testID: string): React.ReactNode {
  if (row.stateWord) return <DeploymentEnvironmentStateMark state={row.stateWord} variant="list" testID={`${testID}.stateWord`} />;
  return row.removedAtMs === undefined ? null : <DeploymentRemovedState atMs={row.removedAtMs} testID={`${testID}.stateWord`} />;
}

// A built-in column keeps the chosen slot when the Environment has no value.
const EMPTY_ENVIRONMENT_COLUMN_VALUE = <></>;

function renderDeploymentEnvironmentColumn(column: DeploymentEnvironmentColumn, row: Row, testID: string,
  openEnvironment: (row: Row) => void): React.ReactNode {
  if ('field' in column) return <ServiceColumnCell column={column} environmentId={row.environmentId}
    collectorMachineId={row.collectorMachineId} onOpen={() => openEnvironment(row)} />;
  switch (column.key) {
    case 'lastDeploy':
      if (row.steps) return <DeploymentRowStepDots steps={row.steps} testID={`${testID}.steps`} />;
      return row.lastDeployAtMs === null ? EMPTY_ENVIRONMENT_COLUMN_VALUE : <DeploymentRowAge atMs={row.lastDeployAtMs} version={row.lastDeployVersion} />;
    case 'runsOn':
      return row.runsOn ? <MiddleEllipsisText value={row.runsOn} style={rowStyles.meta} /> : EMPTY_ENVIRONMENT_COLUMN_VALUE;
    case 'state':
      return renderDeploymentEnvironmentState(row, testID) ?? EMPTY_ENVIRONMENT_COLUMN_VALUE;
  }
}

const NO_SCOPE: ServerAccountScope = Object.freeze({ serverId: '', accountId: '' });

/**
 * Each row with its author, keeping the row's identity while its parts and author are unchanged: a name that resolves
 * (a Session's Agent, a Workflow's title, a person) redraws only the rows it names.
 */
function useAuthoredRows(items: readonly EnvironmentItem[], parts: readonly RowParts[],
  presentations: readonly DeploymentActorPresentation[], accountId: string | null): readonly Row[] {
  const [authored] = React.useState(() => ({ current: new WeakMap<RowParts, Row>() }));
  const previous = React.useRef<readonly Row[]>([]);
  return React.useMemo(() => {
    const rows = parts.map((part, index) => {
      const presentation = presentations[index];
      const author = deploymentActorIsViewer(part.actor, accountId) ? t('projects.deployments.byYou')
        : presentation ? deploymentActorLabel(presentation, part.actor, accountId) : null;
      const { environment } = items[index]!;
      // A shared app's issues are readable; the redacted Environment's traffic is not.
      const collectorMachineId = environment.contentRedacted === true ? null : environment.telemetryMachineId ?? null;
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

type DeploymentBylineReadout = Readonly<{ testID: string; onOpen: () => void }>;

function DeploymentBylineText(props: DeploymentBylineReadout & Readonly<{ text: string; children?: React.ReactNode }>) {
  return <Tooltip label={props.text} onPress={props.onOpen} testID={props.testID} style={rowStyles.bylineTextControl}>
    {props.children ?? <Text variant="meta" style={rowStyles.meta} numberOfLines={1}>{props.text}</Text>}
  </Tooltip>;
}

function DeploymentRowAge(props: Readonly<{
  atMs: number;
  line?: string | null;
  version: string | null;
  readout?: DeploymentBylineReadout;
}>) {
  const age = useCompactRelativeTime(props.atMs);
  const deployed = [props.version, age].filter(Boolean).join(' · ');
  const text = [props.line, deployed].filter(Boolean).join(' · ');
  if (!props.readout) return <Text variant="meta" style={rowStyles.meta} numberOfLines={1}>{text}</Text>;
  // A narrow row cuts what leads the line, never the version or the time (R6-LIVE N15).
  return <DeploymentBylineText text={text} {...props.readout}>
    {props.line ? (
      <View style={rowStyles.ageLine}>
        <Text variant="meta" style={rowStyles.meta} numberOfLines={1}>{props.line}</Text>
        <Text variant="meta" style={rowStyles.age} numberOfLines={1}>{` · ${deployed}`}</Text>
      </View>
    ) : undefined}
  </DeploymentBylineText>;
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
  layout: Readonly<{ cause: boolean; runsOn: boolean; lastDeploy: boolean }>): string | null {
  // Where it answers (its live address's host) leads: no Address column is drawn for the few rows that have one
  // (UI refinements 11-16).
  const address = row.liveAddress ? formatDeploymentLiveAddress(row.liveAddress) : null;
  const facts = [
    layout.cause ? row.state?.causeTitle : null,
    row.steps ? row.stepCaption : null,
    address,
    row.deploymentTitle,
    author,
    layout.runsOn ? row.runsOn : null,
    layout.lastDeploy && !row.steps ? row.lastDeploy : null,
  ];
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
  /** The columns the width admits now and those no row fills, for the Columns menu's reasons. */
  onColumnsFit?: (fieldKeys: readonly string[] | null, emptyFieldKeys: readonly string[]) => void;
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
  /** The ⋯ stands at rest beside the last column (Collection `rowActionsAtRest`: Monitoring's short list). */
  rowActionsAtRest?: boolean;
  /** A row's current facts at the row boundary (Collection `useRowItem`: one stable module-level hook). */
  useRowItem?: (item: Item) => Item;
  /** Rows by default; Monitoring can show its checks as the Collection's cards. */
  presentation?: 'list' | 'grid';
  /** The table's Columns choice and the columns its width admits (Services → Apps). */
  columns?: DeploymentEnvironmentColumnsBinding;
  hideListColumnHeader?: boolean;
  onColumnsFit?: DeploymentEnvironmentColumnsBinding['onColumnsFit'];
}>) {
  // Inside a page section's body (an Environment's Domains under "1 domain") the section already stands its content on
  // the sheet edge, so the list's sheet takes that edge; on the Services page the list is the page's own flat list.
  const inSection = useItemGroupRowPosition() !== null;
  const enclosingEdgePx = React.useContext(HappierColumnEdgeContext);
  const sheetAfter = React.useContext(ServicesPageSheetAfterContext);
  // A Home card's body is its own list scope (the frame starts it): the rows stand on the card's edges under its
  // summary, with no page column and no column bar (lab Checks and Status cards).
  const inCard = useIsWidgetFrameBody();
  const collection = (
    <CoreCollectionScope renderCollectionRowPresentation={props.columns ? renderServiceColumnRowPresentation : undefined}>
      <Collection<Item>
        testID={`${props.testID}.table`}
        {...(sheetAfter === undefined ? {} : { sheetAfter })}
        model={props.model}
        anatomy={props.anatomy}
        accessibilityLabel={props.accessibilityLabel}
        presentation={props.presentation ?? 'list'}
        {...(props.hideListColumnHeader || inCard ? { hideListColumnHeader: true } : {})}
        detail="none"
        scroll="page"
        minListWidth={0}
        minDetailWidth={0}
        preferredListRatio={1}
        {...(props.groupAction ? { groupAction: props.groupAction } : {})}
        {...(props.useRowActions ? { useRowActions: props.useRowActions } : {})}
        {...(props.rowActionsAtRest ? { rowActionsAtRest: true } : {})}
        {...(props.useRowItem ? { useRowItem: props.useRowItem } : {})}
        {...(props.columns ? { columns: { collectionId: props.columns.collectionId } } : {})}
        {...(props.onColumnsFit ? { onColumnsFit: props.onColumnsFit } : {})}
      />
    </CoreCollectionScope>
  );
  if (inCard) return collection;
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

const rowStyles = StyleSheet.create((theme) => ({
  highlighted: { borderWidth: 1, borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx },
  meta: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 },
  byline: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', flexShrink: 1, columnGap: theme.space.s8, rowGap: theme.space.s2,
  },
  bylineTextControl: { flexShrink: 1, minWidth: 0, pointerEvents: 'auto' },
  bylineCauseControl: { width: '100%', minWidth: 0, pointerEvents: 'auto' },
  ageLine: { flexDirection: 'row', minWidth: 0 },
  age: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 0 },
  stepDots: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  stepDot: { width: 5, height: 5, borderRadius: 999 },
  stepDotNow: { width: 12 },
}));
