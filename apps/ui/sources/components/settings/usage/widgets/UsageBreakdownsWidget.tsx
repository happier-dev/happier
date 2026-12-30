import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { projectUsageCostBucket } from '@happier-dev/protocol/usage/usageCostFacts';
import { compareUsageMeasurementsDescending } from '@happier-dev/protocol/usage/usageAggregation';
import { type UsageAnalyticsBreakdownDimension, type UsageAnalyticsBreakdownEntry } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import {
  HappierPressable,
  UsageBreakdownsBody,
  type UsageBreakdownBlock,
} from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { readUsageAppCallsEnvironmentIds, resolveUsageShownBreakdown } from '@/sync/domains/usage/usageAppCallsSource';
import { formatTokenCount, formatTokenCountLong, formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import { usageMeterFill } from '../usageAccent';
import { USAGE_BREAKDOWN_DIMENSION_HEADING } from '../usageBreakdownTitle';
import { useUsageDrill, type UsageDrillField } from '../usageDrill';
import {
  UsageAgentMark,
  UsageBodyInsufficient,
  UsageCoverageLine,
  usageDimensionLabel,
  useUsageSessionRecipient,
  usageQuerySingleSession,
  useUsageAnalyticsView,
  useUsagePluginTheme,
  type UsageBodyProps,
  leadingUsageRows,
  UsageShowAllRows,
  UsageBodyNoUsage,
  UsageBodyNote,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import { useAllMachines } from '@/sync/domains/state/storage';
import { useUsageReadsShown } from '../useUsageWidgetResource';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { usageCostBucketLabel, usagePageCostCaption } from '../usageCostPresentation';
import { UsageCrewBody } from './UsageChartStyleBodies';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { usageModelLabel } from '@/sync/domains/usage/usageLabels';

const DEFAULT_DIMENSIONS: readonly UsageAnalyticsBreakdownDimension[] = [
  'agent',
  'model',
];

/** The dimensions that are also scope filters: choosing one of their rows narrows to it. */
const DRILL_FIELD: Readonly<
  Partial<Record<UsageAnalyticsBreakdownDimension, UsageDrillField>>
> = {
  agent: 'agents',
  project: 'projects',
  machine: 'machines',
  source: 'sources',
};

/**
 * A breakdown's rows in the measure the card draws, largest first: the one order every ranking of Usage facts shows, so
 * a row's bar, figure and place agree. Leaders arrive ordered by tokens (their frontier); this orders what is drawn.
 */
function rankUsageBreakdownRows<Row extends { value: number | null }>(entries: readonly UsageAnalyticsBreakdownEntry[],
  project: (entry: UsageAnalyticsBreakdownEntry, tokens: ReturnType<typeof resolveUsageMeasuredTokens>) => Row,
  dropUnmeasured: boolean) {
  return entries.map(entry => project(entry, resolveUsageMeasuredTokens(entry.tokens)))
    .filter(({ value }) => !dropUnmeasured || value !== null)
    .sort((left, right) => compareUsageMeasurementsDescending(left.value, right.value));
}

/** One body per widget: its Style own-input picks the encoding of the same question. */
/** While accounting is read the list holds its first row, as its first read does (`usageWidgetFirstRead`). */
const BREAKDOWN_READING_SHAPE = Object.freeze({ kind: 'ranked' as const, size: 'full' as const });

export function UsageBreakdownsWidget(props: UsageBodyProps) {
  const style = props.presentation?.style;
  if (style === 'crew') return <UsageCrewBody {...props} />;
  return <UsageBreakdownsWidgetOriginal {...props} />;
}

/**
 * "Breakdowns": the widget's own breakdown dimensions as ranked rows, in the shown metric. Rows are
 * the server's ranked entries; a truncated ranking says so instead of implying the rest is zero.
 */
function UsageBreakdownsWidgetOriginal(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const [expanded, setExpanded] = React.useState<readonly string[]>([]);
  const chartTheme = useUsagePluginTheme();
  const metric = props.query.metric;
  const supplied = props.suppliedBreakdown;
  // In Your apps the sources are the Environments, and a ranking by agent ranks them (`resolveUsageShownBreakdown`).
  const appsShown = readUsageAppCallsEnvironmentIds(props.query.sources) !== null;
  const dimensions = React.useMemo(() => resolveUsageShownBreakdown(
    props.query.breakdown.length ? props.query.breakdown : DEFAULT_DIMENSIONS, props.query.sources),
  [props.query.breakdown, props.query.sources]);
  const heading = (dimension: UsageAnalyticsBreakdownDimension) => appsShown && dimension === 'source'
    ? t('usage.board.page.filterEnvironments') : t(USAGE_BREAKDOWN_DIMENSION_HEADING[dimension]);
  const machineEntries = props.slice.accounting?.breakdowns?.machine;
  // Rankings consume display names, never daemon runtime/presence. The store's
  // selector retains equal names before those publications reach React.
  const readsShown = useUsageReadsShown();
  const selectedMachineNames = useAllMachines(React.useCallback(machines => {
    if (!dimensions.includes('machine')) return {};
    const listed = new Set(machines.map(machine => machine.id));
    const referenced = new Set((machineEntries ?? []).map(entry => entry.key));
    return Object.fromEntries([...resolveMachineDisplayNames([...machines,
      ...(machineEntries ?? []).filter(entry => !listed.has(entry.key)).map(entry => ({ id: entry.key, absence: 'unlisted' as const }))])]
      .filter(([id]) => referenced.has(id)));
  }, [dimensions, machineEntries]), readsShown);
  const machinePlatforms: Readonly<Record<string, string | null>> = useAllMachines(React.useCallback(machines =>
    dimensions.includes('machine') ? Object.fromEntries(machines.map(machine => [machine.id, machine.metadata?.platform ?? null])) : {},
  [dimensions]), readsShown);
  const thisComputerId = useThisComputerMachineId();
  const machineNames = React.useMemo(() => new Map(Object.entries(selectedMachineNames)), [selectedMachineNames]);
  // One ranked dimension is the card's own title (`readUsageBreakdownsInstanceTitle`); a heading would say it twice.
  const namedByCard = supplied !== undefined || props.query.breakdown.length === 1;
  // The card that names Agents or Sources names the Environments it ranks in Your apps; a name the person gave still wins.
  const environmentsTitle = !supplied && appsShown && namedByCard && dimensions[0] === 'source';
  const identity = React.useMemo(() => environmentsTitle ? { title: t('usage.board.page.filterEnvironments') } : null, [environmentsTitle]);
  useWidgetFrameBodyIdentity(identity);
  const drill = useUsageDrill(props.query);
  const view = useUsageAnalyticsView(props.slice, props.query);
  const accounting = metric === 'cost' ? view?.pageCost.accounting : props.slice.accounting;
  const selection = view?.pageCost.selection ?? null;
  // The money basis is the card's: said once beside its period, and on a row only where that row's differs.
  // On a Session page opened through a share the rows are the viewer's own usage in it (r226 #62).
  const viewerOwn = useUsageSessionRecipient(usageQuerySingleSession(props.query), props.serverId);
  const { period, basisSaid } = useUsageCardCaptionFacts(props.query, { viewerOwn });
  const cardBasis = metric === 'cost' && view ? usagePageCostCaption(view.pageCost, props.query.sources) ?? null : null;
  useWidgetFrameBodyCaption(joinUsageCaption(period, metric === 'cost' && view
    ? usagePageCostCaption(view.pageCost, props.query.sources, basisSaid) : null));
  const currency = selection?.currency ?? 'USD';
  const total = accounting
    ? metric === 'cost'
      ? view?.pageCost.amountUsd ?? null
      : resolveUsageMeasuredTokens(accounting.totals.tokens).total
    : null;
  const rankings = supplied ? [{ ...supplied, dimension: undefined }] : dimensions.map(dimension => ({
    id: dimension, label: heading(dimension), entries: accounting?.breakdowns?.[dimension], dimension,
  }));
  const blocks = rankings.flatMap(({ id, label, entries, dimension }) => {
    if (!entries?.length) return [];
    const rankedRows = rankUsageBreakdownRows(entries, (entry, tokens) => {
      const cost = metric === 'cost' ? projectUsageCostBucket(entry.cost, selection) : null;
      return { entry, tokens, cost, value: cost ? cost.amountUsd : tokens.total };
    }, dimension === 'model');
    const presentedRows = rankedRows.map(({ entry, tokens, cost, value }) => {
      const model = dimension === 'model' ? usageModelLabel(entry.key, entry.label) : null;
      // The Costs total carries the coverage bound. A partly priced row keeps its measured amount and tokens.
      const costQualifier = cost && cost.unavailableReason !== 'part_unpriced' ? usageCostBucketLabel(cost, appsShown) : undefined;
      return {
        id: entry.key,
        value,
        tokensFromParts: tokens.total === null ? null : tokens.fromParts,
        unattributedModel: model?.kind === 'unattributed',
        label: model?.label ?? (dimension ? usageDimensionLabel(dimension, entry.key, entry.label, machineNames)
          : entry.label ?? t('usage.board.plans.cellUnknown')),
        annotation: cost ? [tokens.total === null ? null : formatTokenCount(tokens.total),
          costQualifier === cardBasis ? null : costQualifier].filter(Boolean).join(' · ') : undefined,
      };
    });
    // Keep measured order within each group, with every named model ahead of unattributed usage.
    const rows = dimension === 'model'
      ? [...presentedRows.filter(row => !row.unattributedModel), ...presentedRows.filter(row => row.unattributedModel)]
      : presentedRows;
    if (rows.length === 0) return [];
    const ranked = accounting?.coverage?.ranked.find(
      (row) => row.dimension === dimension,
    );
    const showingAll = expanded.includes(id);
    return [
      {
        id,
        label,
        dimension,
        showingAll,
        rowCount: rows.length,
        lead: leadingUsageRows(rows, showingAll),
        truncated:
          ranked && !ranked.complete
            ? Math.max(0, ranked.totalEntries - entries.length)
            : 0,
      },
    ];
  });
  if (!accounting)
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} readingShape={BREAKDOWN_READING_SHAPE} />;
  // Nothing recorded in the period: the ranking waits for usage, it is not missing a choice.
  if (blocks.length === 0 && accounting.totals.eventCount === 0)
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />;
  if (blocks.length === 0)
    return (
      <UsageBodyInsufficient
        testID={`${props.testID}.noRows`}
        title={t('usage.board.page.breakdownEmptyTitle')}
        reason={t('usage.board.page.breakdownEmptyReason')}
      />
    );
  return (
    <UsageBreakdownsBody theme={chartTheme} spacing={theme.space} testID={`${props.testID}.breakdowns`} model={{ namedByCard,
      blocks: blocks.map((block): UsageBreakdownBlock => {
        const { id, label, lead } = block;
        const appEnvironmentDrill = appsShown && block.dimension === 'source' && drill.available('environments');
        const field = appEnvironmentDrill ? 'environments' : block.dimension ? DRILL_FIELD[block.dimension] : undefined;
        return {
            id,
            label,
            rows: lead.rows.map(({ tokensFromParts: _tokensFromParts, unattributedModel, ...row }, index) => ({
              ...row,
              color: usageMeterFill(theme, index === 0 && !unattributedModel),
            })),
            total,
            // A dash marks an unmeasured value in the figure column; the row can say why that number is missing.
            unknownLabel: '—',
            testID: `${props.testID}.${id}`,
            valueFormatter:
              metric === 'cost'
                ? (value) => formatUsageCost(value, currency)
                : formatTokenCount,
            rowDatums: metric === 'cost' ? undefined : lead.rows.map(row => {
              if (row.value === null) return null;
              const exact = formatTokenCountLong(row.value);
              return formatTokenCount(row.value).includes(exact) ? null : {
                label: row.label, value: `${exact} ${t('usage.board.page.tokensUnit')}`,
              };
            }),
            ...(field && (appEnvironmentDrill || drill.available(field))
              ? {
                  // A row of a scope dimension is a drill: it adds that value to the one filter row.
                  renderIdentity: (row, visual) => {
                    const drillId = appEnvironmentDrill ? readUsageAppCallsEnvironmentIds([row.id])?.[0] : row.id;
                    if (drillId === undefined) return visual;
                    const selected = drill.selected(field, drillId);
                    return (
                      <HappierPressable
                        accessibilityRole="button"
                        testID={`${props.testID}.${id}.drill.${row.id}`}
                        selected={selected}
                        accessibilityLabel={
                          selected
                            ? t('usage.board.page.drillRemove', {
                                name: row.label,
                              })
                            : t('usage.board.page.drillFilterTo', {
                                name: row.label,
                              })
                        }
                        onPress={() => {
                          drill.toggle(field, drillId);
                        }}
                      >
                        {visual}
                      </HappierPressable>
                    );
                  },
                }
              : {}),
            ...(block.dimension === 'agent'
              ? {
                  leads: Object.fromEntries(
                    lead.rows.map((row) => [
                      row.id,
                      <UsageAgentMark
                        key={row.id}
                        agentId={row.id}
                        serverId={props.serverId}
                      />,
                    ]),
                  ),
                }
              : block.dimension === 'machine'
                ? {
                    leads: Object.fromEntries(
                      lead.rows.map((row) => [
                        row.id,
                        <Icon key={row.id} name={resolveMachineKindGlyph({ isThisComputer: row.id === thisComputerId, platform: machinePlatforms[row.id] })}
                          size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                      ]),
                    ),
                  }
                : {}),
          footer: <UsageShowAllRows label={`${t(`usage.widgets.${props.id}`)}: ${label}`}
            total={block.rowCount} hidden={lead.hidden} expanded={block.showingAll}
            unlisted={block.truncated > 0 && lead.hidden === 0 ? t('usage.board.page.moreRows', { count: block.truncated }) : null}
            testID={`${props.testID}.${id}.more`}
            onToggle={() => setExpanded(current => current.includes(id)
              ? current.filter(entry => entry !== id) : [...current, id])} />,
        };
      }) }} coverage={props.coveragePresentation === 'elsewhere' ? undefined : <UsageCoverageLine
          slice={props.slice}
          sources={['accounting']}
          onRetry={props.model.refresh}
          testID={`${props.testID}.coverage`}
        />} />
  );
}
