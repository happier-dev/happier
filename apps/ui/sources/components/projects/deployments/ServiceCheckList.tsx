import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { DetailsPaneOpenAsPageButton } from '@happier-dev/plugin-ui/components';
import { HAPPIER_DATA_METRICS, HAPPIER_TYPE_SCALE, isHappierFocusVisible } from '@happier-dev/plugin-ui/presentation';
import {
  Status,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionRowActions,
} from '@happier-dev/plugin-ui';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RowMark } from '@/components/store/inventory/ManagedInventoryDirectory';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Text } from '@/components/ui/text/Text';
import { useIsWidgetFrameBody } from '@/components/widgets/frame/widgetFrameBody';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import {
  SERVICES_ONE_SHEET,
  ServicesPageList,
} from './DeploymentEnvironmentRows';
import { ServiceCheckBars, type ServiceCheckBarCell } from './ServiceCheckBars';
import { ServiceCheckDetail, useServiceCheckMeta } from './ServiceCheckDetail';
import { ServiceCheckResponseTrend, serviceCheckHasResponseTrend } from './ServiceCheckResponseTrend';
import { MetricCheckActionsContext, metricCheckByline, metricCheckListFacts, metricCheckRests, metricCheckState, metricCheckSummary, type MetricCheckListRow } from './metricCheckRows';
import { useMetricCheckNow, useMetricCheckRowActions } from './useMetricCheckRowActions';
import { SharedServiceCheckDetail, sharedServiceCheckMeta } from './SharedServiceCheckDetail';
import { serviceCheckRowHref, type ServiceCheckRow } from './sharedServiceChecks';
import { formatServiceCheckMoment } from './formatServiceCheckMoment';
import { useServiceCheckIdleObservers, useServiceCheckRoleOffName } from './useServiceCheckOfflineObservers';
import { sharedCheckWatcherMachineId, useServiceCheckActions } from './useServiceCheckActions';
import {
  SERVICE_CHECK_ROW_BARS,
  formatServiceCheckLatency,
  checkStaleStateLabel,
  serviceCheckListFacts,
  serviceCheckMonitorSummary,
  serviceCheckStale,
  serviceCheckStatusTone,
  serviceCheckStatusWord,
  serviceCheckUptimeText,
  type ServiceCheckListFacts,
  serviceCheckEnabled,
} from './serviceCheckPresentation';

const k = 'projects.deployments.services' as const;
const m = 'projects.deployments.monitoring' as const;

const formatClock = (ms: number) =>
  formatWithCachedDateTimeFormatter(ms, undefined, { hour: 'numeric', minute: '2-digit' });
/** One row of the Checks list: a check of an address or a job, or (Monitoring) a check of a number. */
type ListedRow = ServiceCheckRow | MetricCheckListRow;
const NO_METRICS: readonly MetricCheckListRow[] = Object.freeze([]);
const listFacts = (row: ListedRow): ServiceCheckListFacts =>
  row.kind === 'metricCheck' ? metricCheckListFacts(row) : serviceCheckListFacts(row);

export type ServiceCheckSelection = Readonly<{
  selectedKey: string | null;
  onSelect: (row: ServiceCheckRow) => void;
  /** The selected Check's current row (its results move on), for the details pane the page hosts. */
  onSelectedRow: (row: ServiceCheckRow | null) => void;
}>;

/**
 * Where a Check opens (Services and Monitoring): beside the page where a details pane fits (one body for pane and
 * page), otherwise as its own page, which is also the pane's Open as page. `active` says whether the page's checks are
 * the ones on screen, so a pane never shows a Check the page no longer lists.
 */
export function useServiceCheckSelection(active: boolean) {
  const router = useRouter();
  const besidePage = useDetailsPaneAvailable();
  const [checkKey, setCheckKey] = React.useState<string | null>(null);
  const [checkRow, setCheckRow] =
    React.useState<ServiceCheckRow | null>(null);
  const openCheckPage = React.useCallback(
    (row: ServiceCheckRow) => {
      router.push(serviceCheckRowHref(row) as never);
    },
    [router],
  );
  const selectCheck = React.useCallback(
    (row: ServiceCheckRow) => {
      if (besidePage) setCheckKey(row.key);
      else openCheckPage(row);
    },
    [besidePage, openCheckPage],
  );
  const closeCheck = React.useCallback(() => setCheckKey(null), []);
  const selection = React.useMemo<ServiceCheckSelection>(
    () => ({
      selectedKey: checkKey,
      onSelect: selectCheck,
      onSelectedRow: setCheckRow,
    }),
    [checkKey, selectCheck],
  );
  const shown =
    active && checkKey !== null && checkRow !== null && besidePage
      ? checkRow
      : null;
  // What the Check is stands under its name in the pane's band, as on its page (lab A3), not as the body's first line.
  const savedMeta = useServiceCheckMeta(shown?.kind === 'configuredCheck' ? shown : null);
  const meta = shown?.kind === 'sharedCheck' ? sharedServiceCheckMeta(shown) : savedMeta;
  const details = React.useMemo(
    () =>
      shown
        ? {
            header: {
              title: serviceCheckListFacts(shown).title,
              ...(meta ? { subtitle: meta } : {}),
              actions: (
                <CorePluginUiPresentationScope>
                  <DetailsPaneOpenAsPageButton
                    testID="services.checks.detailPane.openAsPage"
                    accessibilityLabel={t('capabilities.store.openAsPage')}
                    onPress={() => openCheckPage(shown)}
                  />
                </CorePluginUiPresentationScope>
              ),
            },
            content: (
              <ItemList testID="services.checks.detail">
                {shown.kind === 'sharedCheck' ? <SharedServiceCheckDetail key={shown.key} row={shown} /> : (
                  <ServiceCheckDetail key={shown.key} row={shown} {...(shown.checkId === undefined ? {} : { checkId: shown.checkId })} metaInHeader />
                )}
              </ItemList>
            ),
          }
        : null,
    [meta, openCheckPage, shown],
  );
  return { selection, details, closeCheck };
}

/** The saved sources that hold more than one of the listed checks. */
const SharedSourcesContext = React.createContext<ReadonlySet<string>>(new Set());
const sourceKeyOf = (row: ListedRow) => `${row.automationId}\n${row.triggerId}`;
const NO_ROW_ACTIONS: CollectionRowActions = Object.freeze({});
/** The row whose menu acted last by keyboard, and the section it stood in: when it moves, the keyboard moves along. */
type ActedRow = Readonly<{ key: string; group: string }>;
const ActedRowContext = React.createContext<((row: ListedRow) => void) | null>(null);

/** A saved check's row menu: the pause and delete its page has. A colleague's check offers neither. */
function useCheckRowActions(row: ListedRow): CollectionRowActions {
  const saved = row.kind === 'configuredCheck' ? row : null;
  const { busy, enabled, pauseLabel, setPaused, remove } = useServiceCheckActions(saved, { checkId: saved?.checkId });
  const inSharedSource = React.useContext(SharedSourcesContext).has(sourceKeyOf(row));
  const metricActions = useMetricCheckRowActions(row.kind === 'metricCheck' ? row : null);
  const onActed = React.useContext(ActedRowContext);
  if (row.kind === 'metricCheck') {
    const { onSecondaryAction } = metricActions;
    if (!onSecondaryAction) return metricActions;
    return { ...metricActions, onSecondaryAction: (...pressed: Parameters<typeof onSecondaryAction>) => { onActed?.(row); onSecondaryAction(...pressed); } };
  }
  if (!saved) return NO_ROW_ACTIONS;
  return {
    busy,
    secondaryActions: [
      { id: 'pause', label: pauseLabel, disabled: busy },
      { id: 'delete', label: t(`${k}.deleteCheck`), destructive: true,
        disabled: busy || saved.definitionFacts.kind !== 'available' || (inSharedSource && !sharedCheckWatcherMachineId(saved)) },
    ],
    onSecondaryAction: id => void (id === 'pause' ? setPaused(enabled) : remove()),
  };
}

type RowInput = Readonly<{
  scope: ServerAccountScope | null;
  machine: null;
  projectKey: null;
}>;
const keyOfCheck = (row: ListedRow) => row.key;
/** The columns a Home card keeps (lab Checks): the last checks and the result. */
const CARD_FIELD_KEYS: ReadonlySet<string> = new Set(['recent', 'response']);
/** A card's result column holds the value alone ("1.4 s", "41 days left"); the trend stays on the page. */
const CARD_VALUE_MIN_WIDTH_PX = 88;
type CheckFields = NonNullable<CollectionAnatomy<ListedRow>['fields']>;
const cardFields = (inCard: boolean, fields: CheckFields): CheckFields =>
  inCard ? fields.filter((field) => CARD_FIELD_KEYS.has(field.key)) : fields;

type ServiceCheckListProps = Readonly<{
  rows: readonly ServiceCheckRow[];
  /** Checks of numbers beside them, in their own group (Monitoring). */
  metrics?: readonly MetricCheckListRow[];
  scope: ServerAccountScope | null;
  /** The Machines that check nothing now, from a parent that already read them for these rows. */
  offlineObservers?: ReadonlySet<string>;
  selection: ServiceCheckSelection;
  testID: string;
  accessibilityLabel: string;
  grouping?: 'attention';
  presentation?: 'list' | 'grid';
  /** The Check whose cause the surface above already states: its row says what it is instead of the cause again. */
  causeStatedFor?: string;
}>;

/**
 * The Checks collection (lab svcChk with MONITOR-LAB-1115 A1/B1): one row per saved Check, named by what it checks,
 * with its last 30 checks as bars, its response, its 30-day uptime and its state when it speaks; healthy says nothing.
 * Services → Checks lists them; Monitoring groups the ones that need the person first (`grouping="attention"`) and can
 * show them as cards. Every fact comes from the Check presentation owner.
 */
export function ServiceCheckList(props: ServiceCheckListProps) {
  if (props.offlineObservers !== undefined) {
    return <ServiceCheckListBody {...props} offlineObservers={props.offlineObservers} />;
  }
  return <ObservedServiceCheckList {...props} />;
}

function ObservedServiceCheckList(props: ServiceCheckListProps) {
  const offlineObservers = useServiceCheckIdleObservers(props.rows, props.scope);
  return <ServiceCheckListBody {...props} offlineObservers={offlineObservers} />;
}

function ServiceCheckListBody(
  props: Omit<ServiceCheckListProps, 'offlineObservers'> & Readonly<{
    offlineObservers: ReadonlySet<string>;
  }>,
) {
  const { rows, metrics = NO_METRICS, selection, offlineObservers, causeStatedFor } = props;
  const listed = React.useMemo<readonly ListedRow[]>(() => metrics.length > 0 ? [...rows, ...metrics] : rows, [metrics, rows]);
  const metricActions = React.useContext(MetricCheckActionsContext);
  const { theme } = useUnistyles();
  const { onSelect, onSelectedRow } = selection;
  const input = React.useMemo<RowInput>(
    () => ({ scope: props.scope, machine: null, projectKey: null }),
    [props.scope],
  );
  // Results arrive for every check in one read: until they do, each row reserves its title and bars (lab B5 loading),
  // and no section is decided, so nothing is renamed or moved when they land.
  const settling = rows.some((row) => row.lastResults.kind === 'loading');
  const facts = React.useMemo(
    () => new Map(listed.map((row) => [row.key, listFacts(row)])),
    [listed],
  );
  const selected = selection.selectedKey
    ? (rows.find((candidate) => candidate.key === selection.selectedKey) ??
      null)
    : null;
  React.useEffect(() => {
    onSelectedRow(selected);
  }, [onSelectedRow, selected]);
  React.useEffect(() => () => onSelectedRow(null), [onSelectedRow]);
  const open = React.useCallback(
    (key: string | number | null) => {
      const row =
        key === null
          ? undefined
          : listed.find((candidate) => candidate.key === String(key));
      if (row?.kind === 'metricCheck') metricActions?.openDetails(row.metric);
      else if (row) onSelect(row);
    },
    [listed, metricActions, onSelect],
  );
  // What needs the person, decided once results are in: Monitoring stands it in its own section; a list without
  // sections (Services → Checks, lab A1) leads with it.
  const attention = React.useMemo(
    () => {
      if (settling) return null;
      const { needsYou } = serviceCheckMonitorSummary(rows, offlineObservers);
      return metrics.length === 0 ? needsYou : new Set([...needsYou, ...metricCheckSummary(metrics).needsYou]);
    },
    [metrics, rows, settling, offlineObservers],
  );
  // A colleague's check is not the person's to fix: it keeps its own section, its failing ones first, and never moves
  // the sections above it when its watcher answers.
  const shared = listed.some(isSomebodyElses);
  const sharedNumbers = metrics.some(isSomebodyElses);
  const numbers = metrics.some((row) => row.metric.canChange && row.metric.state.kind !== 'stopped');
  const stopped = metrics.some((row) => row.metric.canChange && row.metric.state.kind === 'stopped');
  const needsYou = props.grouping === 'attention' ? attention : null;
  const items = React.useMemo(
    () =>
      (props.grouping === 'attention' && !shared) || !attention || attention.size === 0
        ? listed
        : [...listed.filter((row) => attention.has(row.key)), ...listed.filter((row) => !attention.has(row.key))],
    [attention, props.grouping, listed, shared],
  );
  const groups = React.useMemo(
    () =>
      needsYou
        ? {
            axis: [
              {
                key: 'needsYou',
                title: t(`${m}.needsYou`),
                section: SERVICES_ONE_SHEET,
              },
              {
                key: 'checks',
                title: t(`${m}.checks`),
                section: SERVICES_ONE_SHEET,
              },
              ...(numbers ? [{ key: 'numbers', title: t(`${m}.metric.group`), section: SERVICES_ONE_SHEET }] : []),
              ...(shared ? [{ key: 'shared', title: t(sharedNumbers ? `${m}.metric.byOthers` : `${m}.sharedChecks`), section: SERVICES_ONE_SHEET }] : []),
              ...(stopped ? [{ key: 'stopped', title: t(`${m}.metric.stopped`), section: SERVICES_ONE_SHEET }] : []),
            ],
            groupOf: (row: ListedRow) =>
              isSomebodyElses(row) ? 'shared' : needsYou.has(row.key) ? 'needsYou'
                : row.kind !== 'metricCheck' ? 'checks' : row.metric.state.kind === 'stopped' ? 'stopped' : 'numbers',
          }
        : undefined,
    [needsYou, numbers, shared, sharedNumbers, stopped],
  );
  const model = useHappierCollection<ListedRow>({
    items,
    keyOf: keyOfCheck,
    ...(groups ? { groups } : {}),
    openKey: selection.selectedKey,
    onOpenChange: open,
  });
  // Stopping, pausing or bringing back a check moves its row to another section: it is drawn anew there, and the
  // keyboard would be left on nothing. Its row takes it along; a pointer keeps the person where they pressed.
  const acted = React.useRef<ActedRow | null>(null);
  const groupOf = groups?.groupOf;
  const onActed = React.useCallback((row: ListedRow) => {
    acted.current = groupOf && isHappierFocusVisible() ? { key: row.key, group: groupOf(row) } : null;
  }, [groupOf]);
  const { requestFocus } = model.actions;
  React.useEffect(() => {
    const row = acted.current && items.find((candidate) => candidate.key === acted.current?.key);
    const group = row && groupOf?.(row);
    if (!row || !group || group === acted.current?.group) return;
    acted.current = { key: row.key, group };
    if (Platform.OS === 'web' && document.activeElement === document.body) requestFocus(row.key);
  }, [groupOf, items, requestFocus]);
  const scope = props.scope;
  // A Home card (lab Checks) shows each Check's last checks and its result beside its name; uptime and the state
  // column stay on the page, and a state that speaks colours the row's own line.
  const inCard = useIsWidgetFrameBody();
  const anatomy = React.useMemo<
    CollectionAnatomy<ListedRow>
  >(() => {
    const factsOf = (row: ListedRow) => facts.get(row.key)!;
    const staleOf = (row: ListedRow) => row.kind !== 'metricCheck' && serviceCheckStale(row, offlineObservers);
    const state = (row: ListedRow) =>
      settling ? null : <CheckState row={row} facts={factsOf(row)} stale={staleOf(row)} />;
    const bars = (row: ListedRow) => (
      row.kind === 'metricCheck' && row.readings.length === 0 ? null
        : <CheckRowBars facts={factsOf(row)} stale={staleOf(row)} loading={settling && row.kind !== 'metricCheck'} />
    );
    return {
      // The Check's own page, which a narrow press and the pane's Open as page open: open-in-tab/split and drag carry it.
      destination: (row) => row.kind === 'metricCheck' ? null : { href: serviceCheckRowHref(row) },
      // One mark for every check, whoever set it up (RowMark's own for a saved check).
      glyph: (row) => row.kind !== 'configuredCheck' ? <Icon name="pulse" size={ICON_SIZE.md} color={theme.colors.text.secondary} />
        : <RowMark row={row} title={row.native.name} input={input} />,
      title: (row) => factsOf(row).title,
      // A host or path: one line, ending in an ellipsis, never broken mid-word (the full title is the row's label).
      // A name (a named Key flow, a saved name) wraps as a name.
      titleIdentifier: (row) => factsOf(row).titleIdentifier,
      // A number's check is named by the person, often in a whole phrase: it keeps to its line (Agents at Work story 9).
      titleTruncates: (row) => row.kind === 'metricCheck',
      // Its target arrives with its definition: until then the title's place holds the loading bar, never the saved
      // automation's name it would then flip from.
      titlePending: (row) => (settling && row.kind !== 'metricCheck') || (row.kind !== 'metricCheck' && row.definitionFacts.kind === 'loading'),
      // Line 2 says what the check is, or why it fails when it does; a phone (no columns) also draws its bars there.
      // A row with nothing to say on line 2 passes no line, so a speaking state word stands alone instead of
      // trailing a separator before an empty element (PAGE-ACCEPT-176 R3-D7).
      byline: (row, layout) => row.kind === 'metricCheck' ? (
        <MetricCheckByline row={row} facts={factsOf(row)} columns={layout?.fieldColumns === true} />
      ) : checkBylineEmpty(row, factsOf(row), staleOf(row), layout?.fieldColumns === true, row.key === causeStatedFor) ? null : (
        <CheckByline
          row={row}
          facts={factsOf(row)}
          scope={scope}
          stale={staleOf(row)}
          loading={settling}
          columns={layout?.fieldColumns === true}
          resultInColumn={layout?.shownColumnKeys?.has('response') === true}
          causeStated={row.key === causeStatedFor}
        />
      ),
      bylineLead: (row, layout) =>
        layout?.fieldColumns !== true && (row.kind === 'metricCheck' ? metricCheckSpeaks(row)
          : checkStateSpeaks(row, factsOf(row), staleOf(row)) && sharedQuietState(row, factsOf(row), staleOf(row)) === null) && (inCard || !staleOf(row))
          ? state(row)
          : null,
      fields: cardFields(inCard, [
        {
          key: 'recent',
          title: t(`${m}.columnRecent`, { count: SERVICE_CHECK_ROW_BARS }),
          minWidth: 172,
          priority: 3,
          listColumn: true,
          render: bars,
        },
        {
          key: 'response',
          title: t(`${m}.columnResult`),
          minWidth: 152,
          priority: 1,
          align: 'end',
          listColumn: true,
          control: true,
          ...(inCard ? { minWidth: CARD_VALUE_MIN_WIDTH_PX, render: (row: ListedRow) => <CheckValue facts={factsOf(row)} /> }
            : { render: (row: ListedRow) => <CheckResponse facts={factsOf(row)} scope={row.scope} /> }),
        },
        {
          key: 'uptime',
          title: t(`${k}.columnUptime`),
          minWidth: 96,
          priority: 2,
          align: 'end',
          listColumn: true,
          // A number whose looks don't reach back a month says nothing here, not a dash.
          render: (row) => row.kind === 'metricCheck' && factsOf(row).uptimePercent === null ? null : <CheckUptime facts={factsOf(row)} />,
        },
        {
          key: 'state',
          title: t(`${k}.columnState`),
          minWidth: 152,
          priority: 4,
          align: 'end',
          listColumn: true,
          // A long state ("Not checked since Nov 15, 4:26 PM") takes the row's second line, never an ellipsis (R2-D13).
          render: (row) => settling ? null : <CheckState row={row} facts={factsOf(row)} stale={staleOf(row)} column />,
        },
      ]),
      card: {
        headerRight: state,
        // D36 2B: the response area and its latest value with 30-day uptime, then the last checks.
        body: {
          render: (row) => <CheckCardBody facts={factsOf(row)} stale={staleOf(row)} scope={row.scope} bars={bars(row)} />,
          // The cards share one height: they keep a plot's room while any of them can draw one.
          heightAtNormalText: (listed.some((row) => cardPlots(factsOf(row), staleOf(row))) ? HAPPIER_DATA_METRICS.plotHeightPx
            : HAPPIER_TYPE_SCALE.meta.lineHeight) + HAPPIER_DATA_METRICS.blockGapPx + 24,
        },
        // The value and uptime sit beside the trend in the body, so the card has no facts line. Without this the
        // card falls back to its byline as the foot and says line 2 twice.
        facts: () => null,
        // What it is, or why it fails (lab B2): the row's line 2 without its phone bars; the body states the result.
        description: (row) => row.kind === 'metricCheck' ? <MetricCheckByline row={row} facts={factsOf(row)} columns /> : (
          <CheckByline row={row} facts={factsOf(row)} scope={scope} stale={staleOf(row)} loading={settling} columns resultInColumn />
        ),
      },
      accessibilityLabel: (row) => {
        const facts = factsOf(row);
        const { title, status, valueText, ruleText } = facts;
        if (row.kind === 'metricCheck') {
          return [title, valueText, metricCheckState(row.metric, row.readings.at(-1))?.label, metricCheckByline(row)].filter(Boolean).join(', ');
        }
        const result = !serviceCheckEnabled(row) ? [t(`${k}.paused`)]
          : staleOf(row) ? [checkStaleStateLabel(facts)]
          : [serviceCheckStatusWord(status), valueText, ruleText];
        return [title, ...result,
          row.kind === 'sharedCheck' ? sharedServiceCheckMeta(row) : null].filter(Boolean).join(', ');
      },
      testID: (row) => {
        if (row.kind === 'metricCheck') return `monitoring.metric.row.${row.automationId}.${row.triggerId}`;
        const checkId = row.kind === 'configuredCheck' ? row.checkId : undefined;
        return `services.checks.row.${row.automationId}.${row.triggerId}${checkId === undefined ? '' : `.${checkId}`}`;
      },
      columnTitles: { title: t(`${k}.columnCheck`) },
    };
  }, [causeStatedFor, facts, inCard, input, listed, scope, offlineObservers, settling, theme]);
  const sharedSources = React.useMemo(() => {
    const seen = new Set<string>();
    const several = new Set<string>();
    for (const row of rows) (seen.has(sourceKeyOf(row)) ? several : seen).add(sourceKeyOf(row));
    return several;
  }, [rows]);
  return (
    <SharedSourcesContext.Provider value={sharedSources}>
    <ActedRowContext.Provider value={onActed}>
    <ServicesPageList<ListedRow>
      testID={props.testID}
      model={model}
      anatomy={anatomy}
      accessibilityLabel={props.accessibilityLabel}
      presentation={props.presentation ?? 'list'}
      // A Home card only shows its checks; the list and the check's page act on them.
      {...(inCard ? {} : { useRowActions: useCheckRowActions, rowActionsAtRest: props.grouping === 'attention' })}
    />
    </ActedRowContext.Provider>
    </SharedSourcesContext.Provider>
  );
}

/** A check somebody else set up: read here, changed by them. */
const isSomebodyElses = (row: ListedRow): boolean =>
  row.kind === 'sharedCheck' || (row.kind === 'metricCheck' && !row.metric.canChange);

/** Whether the State says something: paused, failing, degraded, waiting or stale. Healthy says nothing. */
function checkStateSpeaks(
  row: ServiceCheckRow,
  facts: ServiceCheckListFacts,
  stale: boolean,
): boolean {
  return (
    !serviceCheckEnabled(row) ||
    stale ||
    serviceCheckStatusTone(facts.status) !== null ||
    facts.status === 'notChecked' ||
    facts.status === 'unknown' ||
    facts.observationDisclosure !== null
  );
}

/** A phone's line holds its figures beside the bars, so it draws fewer of them (lab B3). */
const PHONE_ROW_BARS = 24;

/** A row's last checks as bars; dimmed while its observing Machine is offline (lab "stale observer"). */
const CheckRowBars = React.memo(function CheckRowBars(
  props: Readonly<{
    facts: ServiceCheckListFacts;
    stale: boolean;
    loading: boolean;
    slots?: number;
  }>,
) {
  const { slots = SERVICE_CHECK_ROW_BARS } = props;
  const loading = props.loading || props.facts.status === 'loading';
  const cells = React.useMemo(
    (): readonly ServiceCheckBarCell[] =>
      props.facts.recent.bars.slice(-slots).map((bar) => ({
        key: bar.key,
        tone: bar.tone,
        label: '',
      })),
    [props.facts.recent.bars, slots],
  );
  return (
    <ServiceCheckBars
      cells={loading ? 'loading' : cells}
      slots={slots}
      size="inline"
      label={t(`${m}.columnRecent`, { count: slots })}
      partialLead={props.facts.recent.partialLead}
      stale={props.stale}
    />
  );
});

/**
 * The saved check's own result, as Monitoring states it: its value (a Key flow's measured value in the unit of its
 * measure), the colour of a failing result, the window and limit it was judged on, and what the line beside it shows —
 * a Key flow's separately windowed collector history, or the check's own retained responses.
 */
/** Whether the measured value is the failure itself (a Key flow over its limit), not a status failure beside it (D8). */
function valueIsTheFailure(facts: ServiceCheckListFacts): boolean {
  // Only a Key flow has a rule; its measured value is what the rule judged.
  return facts.ruleText !== null && facts.valueText !== null;
}

function useCheckResult(facts: ServiceCheckListFacts) {
  const { theme } = useUnistyles();
  const value = facts.valueText ?? (facts.latencyMs === null ? null : formatServiceCheckLatency(facts.latencyMs));
  // Only a failing rule that measures the response tones it; a status failure (a 502) leaves a normal latency ink (D8).
  const tone = !valueIsTheFailure(facts) ? null : facts.lastTone === 'danger' ? theme.colors.state.danger.textForeground
    : facts.lastTone === 'warning' ? theme.colors.state.warning.textForeground : null;
  const history = facts.historyLabel ?? (facts.collectorTrend ? t(`${m}.collectorHistory24h`) : t(`${m}.columnResponse24h`));
  const displayValue = value && facts.valueLabel ? `${facts.valueLabel} ${value}` : value;
  return { value: displayValue, tone, history, readout: [value, facts.ruleText, history].filter(Boolean).join(' · ') };
}

/** The saved result and a small line for the separately windowed history. */
function CheckResponse(props: Readonly<{ facts: ServiceCheckListFacts; scope: ServiceCheckRow['scope'] }>) {
  const { theme } = useUnistyles();
  const { collectorTrend, latencyMs } = props.facts;
  const result = useCheckResult(props.facts);
  // A saved route check can measure error rate and still have a collector latency series for Response.
  if (latencyMs === null && result.value === null && collectorTrend?.config.measure.kind !== 'route') return null;
  const value = result.value === null ? null : (
    <Text
      style={{
        ...Typography.variant('meta'),
        color: result.tone ?? theme.colors.text.secondary,
        fontVariant: ['tabular-nums'],
      }}
      numberOfLines={1}
    >
      {result.value}
    </Text>
  );
  return (
    <ServiceCheckResponseTrend facts={props.facts} scope={props.scope} form="line" label={result.history}
      inlineReadout={{ label: result.readout, value }} />
  );
}

/** The result's value alone, in its tone, for a card's narrow result column. */
function CheckValue(props: Readonly<{ facts: ServiceCheckListFacts }>) {
  const { theme } = useUnistyles();
  const result = useCheckResult(props.facts);
  if (result.value === null) return null;
  return (
    <Text style={{ ...Typography.variant('meta'), color: result.tone ?? theme.colors.text.secondary, fontVariant: ['tabular-nums'] }}
      numberOfLines={1}>
      {result.value}
    </Text>
  );
}

/** The 30-day uptime stays ink: the State column and the bars say a failure; the figure is history, not an alarm. */
function CheckUptime(props: Readonly<{ facts: ServiceCheckListFacts }>) {
  const { theme } = useUnistyles();
  const text = serviceCheckUptimeText(props.facts.uptimePercent) ?? '—';
  return (
    <Text
      style={{
        ...Typography.variant('label'),
        fontVariant: ['tabular-nums'],
        color: theme.colors.text.primary,
      }}
      numberOfLines={1}
    >
      {text}
    </Text>
  );
}

/** A card's response area beside its latest value and 30-day uptime (D36 2B); a kind without response times keeps the facts. */
function CheckCardBody(props: Readonly<{ facts: ServiceCheckListFacts; stale: boolean; scope: ServiceCheckRow['scope']; bars: React.ReactNode }>) {
  return (
    <View style={{ gap: HAPPIER_DATA_METRICS.blockGapPx }}>
      <CheckCardFacts facts={props.facts} stale={props.stale} scope={props.scope} />
      {props.bars}
    </View>
  );
}

/** A check nobody runs any more draws a trend only when it has one. */
function cardPlots(facts: ServiceCheckListFacts, stale: boolean): boolean {
  return !stale || serviceCheckHasResponseTrend(facts);
}

/** A check that stopped being checked says its last figure as the last one, quietly, and keeps no room for a trend it hasn't. */
function CheckCardFacts(props: Readonly<{ facts: ServiceCheckListFacts; stale: boolean; scope: ServiceCheckRow['scope'] }>) {
  const { theme } = useUnistyles();
  const uptime = serviceCheckUptimeText(props.facts.uptimePercent);
  const result = useCheckResult(props.facts);
  if (!uptime && !result.value) return null;
  // Only a response time answers "how fast"; a certificate's days or a flow's error rate is a result.
  const value = result.value && props.stale
    ? t(props.facts.valueLabel === null ? `${m}.lastResponse` : `${m}.lastResult`, { value: result.value }) : result.value;
  const plot = cardPlots(props.facts, props.stale);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: theme.space.s12, ...(plot ? { minHeight: HAPPIER_DATA_METRICS.plotHeightPx } : null) }}>
      {plot ? <View style={{ flex: 1, minWidth: 0 }}>
        <ServiceCheckResponseTrend facts={props.facts} scope={props.scope} form="area" label={result.history} />
      </View> : null}
      {/* The saved result leads the card's figures; the description above says the window and limit it was judged on. */}
      <View style={{ alignItems: plot ? 'flex-end' : 'flex-start' }} accessible accessibilityLabel={[props.stale ? value : result.readout, uptime ? t(`${m}.uptimeOverDays`, { percent: uptime }) : null].filter(Boolean).join(' · ')}>
        {value ? (
          <Text style={{ ...(props.stale ? { ...Typography.variant('meta'), color: theme.colors.text.secondary }
            : { ...Typography.variant('label', 'semiBold'), color: result.tone ?? theme.colors.text.primary }), fontVariant: ['tabular-nums'] }} numberOfLines={1}>
            {value}
          </Text>
        ) : null}
        {uptime ? (
          <Text style={{ ...Typography.variant('meta'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] }} numberOfLines={1}>
            {t(`${m}.uptimeOverDays`, { percent: uptime })}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const CheckState = React.memo(function CheckState(
  props: Readonly<{
    row: ListedRow;
    facts: ServiceCheckListFacts;
    stale: boolean;
    /** In the State column, which has the row's two lines to hold it. */
    column?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const { stale } = props;
  const quiet = (label: string) => (
    <Text
      style={{
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        ...(props.column ? { textAlign: 'right' as const } : null),
      }}
      numberOfLines={props.column ? 2 : 1}
    >
      {label}
    </Text>
  );
  if (props.row.kind === 'metricCheck') {
    const said = metricCheckState(props.row.metric, props.row.readings.at(-1));
    return !said ? null : said.tone === null ? quiet(said.label)
      : <Status tone={said.tone} label={said.label} presentation="inline" />;
  }
  if (!serviceCheckEnabled(props.row))
    return quiet(t(`${k}.paused`));
  if (stale) return quiet(checkStaleStateLabel(props.facts));
  const tone = serviceCheckStatusTone(props.facts.status);
  if (tone)
    return (
      <Status
        tone={tone}
        label={serviceCheckStatusWord(props.facts.status)}
        presentation="inline"
      />
    );
  if (props.facts.status === 'notChecked') return quiet(t(`${m}.waiting`));
  if (props.facts.status === 'unknown') return quiet(serviceCheckStatusWord(props.facts.status));
  return null;
});

/** Whether {@link CheckByline} would draw nothing: the same branches, decided before it mounts. */
function checkBylineEmpty(row: ServiceCheckRow, facts: ServiceCheckListFacts, stale: boolean, columns: boolean, causeStated: boolean): boolean {
  if (!columns && !checkStateSpeaks(row, facts, stale)) return false;
  // It always says whose it is.
  if (row.kind === 'sharedCheck') return false;
  if (stale && facts.observerMachineId) return false;
  if (serviceCheckEnabled(row) && facts.observationDisclosure) return false;
  const failing = !causeStated && serviceCheckEnabled(row) && (facts.status === 'down' || (facts.status === 'degraded' && facts.causeText !== null));
  if (failing) return !facts.causeText && facts.failingSince === null;
  const slow = !causeStated && serviceCheckEnabled(row) && facts.status === 'degraded' && facts.latencyMs !== null && facts.usualMs !== null;
  return !slow && !facts.kind && !facts.every;
}

/** The state of a colleague's check that carries no tone: on a phone it runs in the line, which also says whose the check is. */
function sharedQuietState(row: ServiceCheckRow, facts: ServiceCheckListFacts, stale: boolean): string | null {
  if (row.kind !== 'sharedCheck' || stale) return null;
  return !serviceCheckEnabled(row) ? t(`${k}.paused`) : facts.status === 'notChecked' ? t(`${m}.waiting`)
    : facts.status === 'unknown' ? serviceCheckStatusWord(facts.status) : null;
}

/** A state with a tone stands before the line on a phone; a quiet one (not looked yet, not shown here) runs in it. */
const metricCheckSpeaks = (row: MetricCheckListRow): boolean => Boolean(metricCheckState(row.metric, row.readings.at(-1))?.tone);

/**
 * Line 2 of a check of a number: its limit and how often it looks, else since when it is past it, until when it is
 * paused or why it can't be read. A phone has no columns: a fine one draws its last looks and figures there, as an
 * address does.
 */
const MetricCheckByline = React.memo(function MetricCheckByline(
  props: Readonly<{ row: MetricCheckListRow; facts: ServiceCheckListFacts; columns: boolean }>,
) {
  const { theme } = useUnistyles();
  const { row, facts, columns } = props;
  const meta = { ...Typography.variant('meta'), color: theme.colors.text.secondary, flexShrink: 1 } as const;
  const now = useMetricCheckNow(row.metric).words;
  const words = metricCheckByline(row, now);
  const speaks = metricCheckSpeaks(row);
  const quietState = speaks ? null : metricCheckState(row.metric, row.readings.at(-1))?.label;
  // Why one of the person's own needs them stands in its tone, as a failing address says it.
  const tone = !row.metric.canChange ? null : facts.lastTone === 'danger' ? theme.colors.state.danger.textForeground
    : facts.lastTone === 'warning' ? theme.colors.state.warning.textForeground : null;
  // Beside its state word a phone's line is narrow: it wraps rather than hide why.
  const line = (text: string) => text ? <Text style={tone ? { ...meta, color: tone } : meta}
    numberOfLines={speaks && !columns ? undefined : 2}>{text}</Text> : null;
  if (columns || speaks) return line(words);
  // A fine one shows what an address's row shows there: its looks and its figures.
  const figures = [serviceCheckUptimeText(facts.uptimePercent), facts.valueText].filter(Boolean).join(' · ');
  // Nobody looks at a paused or stopped one: it says so and what it would look for, not its old looks.
  if (now && row.readings.length === 0) return line(words);
  if (metricCheckRests(row.metric)) return line([quietState, words].filter(Boolean).join(' · '));
  const fineAlone = row.metric.state.kind === 'fine' && quietState === null && row.metric.canChange && row.readings.length > 0;
  return (
    <View style={{ gap: theme.space.s4, minWidth: 0, flexShrink: 1 }}>
      {row.readings.length > 0 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minWidth: 0 }}>
          <CheckRowBars facts={facts} stale={false} loading={false} slots={PHONE_ROW_BARS} />
          <Text style={{ ...meta, fontVariant: ['tabular-nums'] }} numberOfLines={1}>{now ?? figures}</Text>
        </View>
      ) : null}
      {fineAlone ? null : line([quietState, row.readings.length > 0 ? null : facts.valueText, words].filter(Boolean).join(' · '))}
    </View>
  );
});

/**
 * Line 2: why it fails while it does (cause and since when, or how much slower than usual), which Machine stopped
 * checking it, else what it is (kind, cadence, from where). A phone has no columns, so a healthy row's line 2 draws the
 * bars and the uptime and response beside them (lab B3).
 */
const CheckByline = React.memo(function CheckByline(
  props: Readonly<{
    row: ServiceCheckRow;
    facts: ServiceCheckListFacts;
    scope: ServerAccountScope | null;
    stale: boolean;
    loading: boolean;
    columns: boolean;
    /** The Response column states the saved result: line 2 then says what it was judged on, not the value again. */
    resultInColumn?: boolean;
    /** The card's summary already says this Check's cause. */
    causeStated?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  // A card fits each row at one row height; its failing cause ellipsizes there and the Check page carries it whole.
  const inCard = useIsWidgetFrameBody();
  const { facts, row, stale } = props;
  const observer = useServerScopedMachineLabel(
    props.scope?.serverId ?? null,
    facts.observerMachineId,
  );
  const checksOffOn = useServiceCheckRoleOffName(props.scope?.serverId ?? null, stale ? facts.observerMachineId : null);
  const every = facts.every
    ? observer
      ? t(`${k}.checkEvery`, { period: facts.every, machine: observer })
      : t(`${k}.checkEveryAnywhere`, { period: facts.every })
    : null;
  // A failing row says why: its cause (a Key flow's measurement) and since when. A degraded row without a cause says
  // how much slower it answers than usual.
  // A colleague's failing check has no cause to name here: it still says since when.
  const failing = !props.causeStated && serviceCheckEnabled(row) && (facts.status === 'down'
    || (facts.status === 'degraded' && (facts.causeText !== null || row.kind === 'sharedCheck')));
  const slow =
    serviceCheckEnabled(row) &&
    !failing &&
    !props.causeStated &&
    facts.status === 'degraded' &&
    facts.latencyMs !== null &&
    facts.usualMs !== null;
  const line =
    checksOffOn ? t(`${m}.roleOffByline`, { machine: checksOffOn })
      : stale && observer
      ? t(`${m}.staleByline`, { machine: observer })
      : failing
        ? [
            // With a Key flow's value in its column, line 2 names the rule the way a healthy Key flow names itself
            // (D9); any other failure says its cause, its title already naming its kind.
            props.resultInColumn && valueIsTheFailure(facts)
              ? [facts.kind, facts.ruleText ?? facts.causeText].filter(Boolean).join(' · ') : facts.causeText,
            facts.failingSince === null
              ? null
              : t(`${m}.failingSince`, {
                  time: formatServiceCheckMoment(facts.failingSince),
                }),
          ]
            .filter(Boolean)
            .join(' · ') || null
        : slow
          ? t(`${m}.answersIn`, {
              latency: formatServiceCheckLatency(facts.latencyMs!),
              usual: formatServiceCheckLatency(facts.usualMs!),
            })
          : row.kind === 'sharedCheck' ? null
          // What it reaches is meta beside how often (R12-D5); a title that is the address, or already says the kind, is
          // not repeated. How often stays whole; the address ends the line, where an ellipsis cuts only its tail.
          : (serviceCheckEnabled(row) ? facts.observationDisclosure : null)
            ?? ([facts.kind && !facts.title.startsWith(facts.kind) ? facts.kind : null,
              every, facts.targetMeta].filter(Boolean).join(' · ') || null);
  // A colleague's check also says what it is and whose, in every state, and when it was last observed: the reader can't
  // run it again to find out.
  const observedAt = facts.recent.bars.at(-1)?.observedAt ?? null;
  const shared = row.kind === 'sharedCheck';
  const said = !shared ? line : [props.columns ? null : sharedQuietState(row, facts, stale), line, sharedServiceCheckMeta(row),
    // A state that names the time itself (stale) does not say it twice.
    observedAt === null || stale ? null : t(`${m}.checkedAt`, { time: formatServiceCheckMoment(observedAt) }),
  ].filter(Boolean).join(' · ');
  const meta = {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
    flexShrink: 1,
  } as const;
  // A phone row draws its bars and figures only while its state is silent (healthy); a row whose state speaks says why
  // on line 2 instead (lab B3 / A1p): both never fit one phone line.
  if (!props.columns && !checkStateSpeaks(row, facts, stale)) {
    const uptime = serviceCheckUptimeText(facts.uptimePercent);
    const figures = [
      uptime,
      facts.latencyMs === null
        ? null
        : formatServiceCheckLatency(facts.latencyMs),
    ]
      .filter(Boolean)
      .join(' · ');
    const history = (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space.s8,
          minWidth: 0,
        }}
      >
        <CheckRowBars facts={facts} stale={stale} loading={props.loading} slots={PHONE_ROW_BARS} />
        {figures ? (
          <Text
            style={{ ...meta, fontVariant: ['tabular-nums'] }}
            numberOfLines={1}
          >
            {figures}
          </Text>
        ) : null}
      </View>
    );
    return shared ? (
      <View style={{ gap: theme.space.s4, minWidth: 0, flexShrink: 1 }}>
        {history}
        <Text style={meta} numberOfLines={2}>{said}</Text>
      </View>
    ) : history;
  }
  // Why a check fails is the row's message, so it wraps whole and its row or tile grows: a cut cause ("checked from the
  // Machine it …") leaves its reader guessing what the check reaches. What a healthy check is stays one line.
  // A failure the Response column does not state (a 502, a timeout) speaks here, in its tone; only a Key flow's
  // measured value, which is its failure, carries the tone in its column instead (D8, as `useCheckResult` decides).
  // A colleague's line says whose it is, not why it fails: its state word carries the tone.
  const causeTone = failing && !shared && !(props.resultInColumn && valueIsTheFailure(facts))
    ? facts.lastTone === 'danger' ? theme.colors.state.danger.textForeground
      : facts.lastTone === 'warning' ? theme.colors.state.warning.textForeground : null : null;
  const words = said ? (
    <Text style={causeTone ? { ...meta, color: causeTone } : meta} numberOfLines={inCard ? 1 : failing ? undefined : (stale && observer) || (shared && !props.columns) ? 2 : 1}>
      {said}
    </Text>
  ) : null;
  // A check that stopped being checked says two whole sentences; on a phone the second starts its own line.
  return stale && !props.columns && !inCard ? (
    <View style={{ minWidth: 0, flexShrink: 1 }}>
      <CheckState row={row} facts={facts} stale />
      {words}
    </View>
  ) : words;
});
