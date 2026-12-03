import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { projectUsageCostBucket, resolveUsageCostForSelection, type UsagePageCostSelection } from '@happier-dev/protocol/usage/usageCostFacts';
import { compareUsageMeasurementsDescending } from '@happier-dev/protocol/usage/usageAggregation';
import { type UsageAnalyticsBreakdownDimension, type UsageAnalyticsBreakdownEntry } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import {
  HappierPressable,
  UsageBreakdownsBody,
  type UsageBreakdownBlock,
} from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { readUsageAppCallsEnvironmentIds, resolveUsageShownBreakdown } from '@/sync/domains/usage/usageAppCallsSource';
import { formatTokenCount, formatTokenCountLong, formatUsageCost } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import { useUsageAgentColor, usageMeterFill } from '../usageAccent';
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
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { usageCostBucketLabel, usagePageCostCaption, usageTokensFromPartsNote } from '../usageCostPresentation';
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

export function rankUsageBreakdownEntries(entries: readonly UsageAnalyticsBreakdownEntry[], metric: UsageQuery['metric'],
  selection: UsagePageCostSelection | null, dropUnmeasured = false) {
  return rankUsageBreakdownRows(entries, (entry, tokens) => ({
    entry, tokens, value: metric === 'cost' ? resolveUsageCostForSelection(entry.cost, selection) : tokens.total,
  }), dropUnmeasured);
}

/** One body per widget: its Style own-input picks the encoding of the same question. */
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
  const agentColor = useUsageAgentColor();
  const [expanded, setExpanded] = React.useState<readonly string[]>([]);
  const chartTheme = useUsagePluginTheme();
  const metric = props.query.metric;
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
  const selectedMachineNames = useAllMachines(React.useCallback(machines => {
    if (!dimensions.includes('machine')) return {};
    const listed = new Set(machines.map(machine => machine.id));
    const referenced = new Set((machineEntries ?? []).map(entry => entry.key));
    return Object.fromEntries([...resolveMachineDisplayNames([...machines,
      ...(machineEntries ?? []).filter(entry => !listed.has(entry.key)).map(entry => ({ id: entry.key, absence: 'unlisted' as const }))])]
      .filter(([id]) => referenced.has(id)));
  }, [dimensions, machineEntries]));
  const machineNames = React.useMemo(() => new Map(Object.entries(selectedMachineNames)), [selectedMachineNames]);
  // One ranked dimension is the card's own title (`readUsageBreakdownsInstanceTitle`); a heading would say it twice.
  const namedByCard = props.query.breakdown.length === 1;
  // The card that names Agents or Sources names the Environments it ranks in Your apps; a name the person gave still wins.
  const environmentsTitle = appsShown && namedByCard && dimensions[0] === 'source';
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
  // A row names its basis only where it differs from the card's, whether or not the view's chip already says the card's.
  const cardBasis = metric === 'cost' && view ? usagePageCostCaption(view.pageCost, props.query.sources) ?? null : null;
  useWidgetFrameBodyCaption(joinUsageCaption(period, metric === 'cost' && view
    ? usagePageCostCaption(view.pageCost, props.query.sources, basisSaid) : null));
  const currency = selection?.currency ?? 'USD';
  const total = accounting
    ? metric === 'cost'
      ? view?.pageCost.amountUsd ?? null
      : resolveUsageMeasuredTokens(accounting.totals.tokens).total
    : null;
  const rowBasis = (label: string | undefined) => label === cardBasis ? null : label;
  const blocks = dimensions.flatMap((dimension) => {
    const entries = accounting?.breakdowns?.[dimension];
    if (!entries?.length) return [];
    const rankedRows = rankUsageBreakdownRows(entries, (entry, tokens) => {
      const cost = metric === 'cost' ? projectUsageCostBucket(entry.cost, selection) : null;
      return { entry, tokens, cost, value: cost ? cost.amountUsd : tokens.total };
    }, dimension === 'model');
    const presentedRows = rankedRows.map(({ entry, tokens, cost, value }) => {
      const model = dimension === 'model' ? usageModelLabel(entry.key, entry.label) : null;
      return {
        id: entry.key,
        value,
        tokensFromParts: tokens.total === null ? null : tokens.fromParts,
        unattributedModel: model?.kind === 'unattributed',
        label: model?.label ?? usageDimensionLabel(dimension, entry.key, entry.label, machineNames),
        annotation:
          // Unknown tokens leave no "—" ahead of the basis (sweep 1110 N5); the basis still says why money is missing.
          cost ? [tokens.total === null ? null : formatTokenCount(tokens.total),
            rowBasis(usageCostBucketLabel(cost, appsShown))].filter(Boolean).join(' · ') : undefined,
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
    const showingAll = expanded.includes(dimension);
    return [
      {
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
    return <UsageBodyNoUsage slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />;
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
  // Token totals added up from their parts are qualified once for the rows on display.
  const fromPartsNote = usageTokensFromPartsNote(blocks.flatMap(block =>
    block.lead.rows.map(row => row.tokensFromParts)).filter(fromParts => fromParts !== null));
  return (
    <UsageBreakdownsBody theme={chartTheme} spacing={theme.space} testID={`${props.testID}.breakdowns`} model={{ namedByCard,
      blocks: blocks.map((block): UsageBreakdownBlock => {
        const { lead } = block;
        return {
            id: block.dimension,
            label: heading(block.dimension),
            rows: lead.rows.map(({ tokensFromParts: _tokensFromParts, unattributedModel, ...row }, index) => ({
              ...row,
              color: block.dimension === 'agent' ? agentColor(row.id)
                : usageMeterFill(theme, index === 0 && !unattributedModel),
            })),
            total,
            // An unmeasured value is a quiet dash in the figure column; the row's own line says why ("Without an API
            // price"). A bold word there read as the figure (unknowns stay quiet).
            unknownLabel: '—',
            testID: `${props.testID}.${block.dimension}`,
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
            ...(DRILL_FIELD[block.dimension] &&
            drill.available(DRILL_FIELD[block.dimension]!)
              ? {
                  // A row of a scope dimension is a drill: it adds that value to the one filter row.
                  renderIdentity: (row, visual) => {
                    const field = DRILL_FIELD[block.dimension]!;
                    const selected = drill.selected(field, row.id);
                    return (
                      <HappierPressable
                        accessibilityRole="button"
                        testID={`${props.testID}.${block.dimension}.drill.${row.id}`}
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
                          drill.toggle(field, row.id);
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
              : {}),
          footer: <UsageShowAllRows label={`${t(`usage.widgets.${props.id}`)}: ${heading(block.dimension)}`}
            total={block.rowCount} hidden={lead.hidden} expanded={block.showingAll}
            unlisted={block.truncated > 0 && lead.hidden === 0 ? t('usage.board.page.moreRows', { count: block.truncated }) : null}
            testID={`${props.testID}.${block.dimension}.more`}
            onToggle={() => setExpanded(current => current.includes(block.dimension)
              ? current.filter(entry => entry !== block.dimension) : [...current, block.dimension])} />,
        };
      }) }} coverage={<>
        {fromPartsNote ? <UsageBodyNote testID={`${props.testID}.fromParts`}>{fromPartsNote}</UsageBodyNote> : null}
        <UsageCoverageLine
          slice={props.slice}
          sources={['accounting']}
          onRetry={props.model.refresh}
          testID={`${props.testID}.coverage`}
        />
      </>} />
  );
}
