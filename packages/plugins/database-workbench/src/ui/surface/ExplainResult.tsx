import * as React from 'react';
import type { DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import {
  CodeBlock,
  ContentInset,
  Metric,
  Row,
  ScrollArea,
  Select,
  Stack,
  Text,
  usePluginTheme,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import {
  CapacityBar,
  Collection,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui/components';
import {
  parsePostgresqlTextPlan,
  type ExplainPlan,
  type ExplainPlanStep,
} from '../explainPlan.js';
import { formatCount } from './sizes.js';
import { formatDuration, formatPercent } from './insights/format.js';

type ExplainOutcome = Extract<
  DatabaseOperationResultV1,
  { ok: true; operation: 'statement.explain' }
>;

const cost = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const EMPTY_SET: ReadonlySet<string> = new Set();
const NO_OPEN = () => {};
const SPAN_CELL = { alignSelf: 'stretch' } as const;

/**
 * One plan step as a table row, in plan order. The plan stays flat rather than a Collection tree (`parentKey`): a
 * phone's list draws a tree's owners only, and a plan read on a phone needs every step (lab explainp).
 */
type StepRow = Readonly<{ key: string; step: ExplainPlanStep }>;

/** Each level sits one step in from the step it feeds, marked as the lab draws it ("└ Hash Join"). */
function stepTitle(step: ExplainPlanStep): string {
  return step.depth === 0 ? step.operation : `${'\u2003'.repeat(step.depth - 1)}\u2514 ${step.operation}`;
}

/** Where a step's name starts after its indent and mark, for what a phone's row draws under it. */
function stepNameInset(step: ExplainPlanStep): number {
  return step.depth === 0 ? 0 : (step.depth - 1) * 14 + 12;
}

function stepFigure(
  step: ExplainPlanStep,
  plan: ExplainPlan,
  translate: PluginTranslate,
): string {
  return plan.measured
    ? (formatDuration(step.own) ?? '')
    : translate('plugins.database.console.explainCostValue', 'cost {cost}', {
        cost: cost.format(step.own),
      });
}

function stepRows(step: ExplainPlanStep, translate: PluginTranslate): string {
  const rows = step.actual?.rows ?? step.estimate.rows;
  return rows === 1
    ? translate('plugins.database.console.explainOneRow', '1 row')
    : translate('plugins.database.console.explainRows', '{count} rows', {
        count: formatCount(rows) ?? String(rows),
      });
}

function stepName(step: ExplainPlanStep): string {
  return step.object ? `${step.operation} ${step.object}` : step.operation;
}

/**
 * Where the plan spends its cost (or, when it was run, its time): the headline, the step that leads with its share,
 * then every step in plan order, indented under the step it feeds, with its own share as a bar.
 */
function PlanSteps(
  props: Readonly<{
    plan: ExplainPlan;
    translate: PluginTranslate;
    /** Plan | Text, at the headline's end (lab dbConsole/explain). */
    viewChoice: React.ReactNode;
  }>,
) {
  const { plan, translate } = props;
  const theme = usePluginTheme();
  const root = plan.steps[0]!;
  const whole = plan.steps.reduce((sum, step) => sum + step.own, 0);
  const lead = plan.steps.reduce(
    (best, step) => (step.own > best.own ? step : best),
    root,
  );
  const share = React.useCallback((step: ExplainPlanStep) => (whole > 0 ? step.own / whole : 0), [whole]);
  const headline = plan.measured
    ? (formatDuration(plan.executionMs ?? root.actual?.ms) ?? '')
    : cost.format(root.estimate.cost);
  const caption = [
    plan.measured && plan.planningMs !== null
      ? translate(
          'plugins.database.console.explainPlanning',
          'planning {time}',
          { time: formatDuration(plan.planningMs) ?? '' },
        )
      : null,
    stepRows(root, translate),
    plan.measured
      ? translate(
          'plugins.database.console.explainMeasured',
          'measured by running it',
        )
      : translate(
          'plugins.database.console.explainEstimated',
          'estimated cost; nothing was run',
        ),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
  const items = React.useMemo(() => plan.steps.map((step, index): StepRow => ({ key: String(index), step })), [plan]);
  const model = useHappierCollection({
    items,
    keyOf: (row) => row.key,
    openKey: null,
    onOpenChange: NO_OPEN,
  });
  const anatomy = React.useMemo<CollectionAnatomy<StepRow>>(() => {
    const figure = (row: StepRow) => (
      // The column title says time or cost, so the cell is the number alone.
      <Text variant="body" value={plan.measured ? stepFigure(row.step, plan, translate) : cost.format(row.step.own)} />
    );
    const shareBar = (row: StepRow) => (
      <CapacityBar
        theme={theme}
        size="inline"
        showCaption={false}
        label={translate('plugins.database.console.explainShare', '{share} of the plan', {
          share: formatPercent(share(row.step)) ?? '',
        })}
        value={Math.round(share(row.step) * 1000) / 10}
        capacity={100}
        color={row.step === lead ? theme.colors.mutedText : theme.colors.secondaryText}
      />
    );
    const fields: CollectionField<StepRow>[] = [
      {
        key: 'share',
        title: plan.measured
          ? translate('plugins.database.console.explainShareTime', 'Time in this step')
          : translate('plugins.database.console.explainShareCost', 'Cost in this step'),
        minWidth: 160,
        maxWidth: 320,
        priority: 2,
        // The cell spans its column so the bar has the column's width to fill (as Insights' share bars).
        render: (row) => (
          <Stack align="stretch" style={SPAN_CELL}>{shareBar(row)}</Stack>
        ),
      },
      {
        key: 'figure',
        title: plan.measured
          ? translate('plugins.database.console.explainTime', 'Time')
          : translate('plugins.database.console.explainCost', 'Cost'),
        minWidth: 88,
        priority: 1,
        align: 'end',
        render: figure,
      },
      {
        key: 'rows',
        title: translate('plugins.database.console.explainRowsTitle', 'Rows'),
        minWidth: 72,
        priority: 1,
        align: 'end',
        render: (row) => (
          <Text variant="body" tone="secondary"
            value={formatCount(row.step.actual?.rows ?? row.step.estimate.rows) ?? ''} />
        ),
      },
    ];
    // What the step reads and its first condition, after its name (the table draws no second line).
    const suffix = (row: StepRow) =>
      [row.step.object, row.step.details[0] ?? null].filter((part): part is string => part !== null).join(' · ') || null;
    return {
      glyph: () => null,
      loadingGlyph: false,
      title: (row) => stepTitle(row.step),
      titleSuffix: suffix,
      byline: (row) => (
        <Stack gap="xsmall" style={{ marginLeft: stepNameInset(row.step) }}>
          <Text variant="meta" tone="secondary" numberOfLines={1}
            value={[suffix(row), stepRows(row.step, translate)].filter(Boolean).join(' · ')} />
          {shareBar(row)}
        </Stack>
      ),
      listFact: figure,
      fields,
      accessibilityLabel: (row) =>
        `${stepName(row.step)}, ${stepFigure(row.step, plan, translate)}, ${formatPercent(share(row.step)) ?? ''}`,
      columnTitles: { title: translate('plugins.database.console.explainStep', 'Step') },
    };
  }, [lead, plan, share, theme, translate]);
  // The headline and its share bar stand on the page's text edge, with the steps' column titles below them.
  const header = (
    <ContentInset>
      <Stack gap="small">
        <Row gap="medium" align="flex-start">
          <Stack grow>
            <Metric
              showLabel
              label={
                plan.measured
                  ? translate('plugins.database.console.explainTime', 'Time')
                  : translate(
                      'plugins.database.console.explainTotalCost',
                      'Estimated cost',
                    )
              }
              value={headline}
              caption={caption}
            />
          </Stack>
          {props.viewChoice}
        </Row>
        {plan.steps.length > 1 ? (
          <Stack gap="xsmall">
            <CapacityBar
              theme={theme}
              showCaption={false}
              label={translate(
                'plugins.database.console.explainLead',
                '{step} {share}',
                {
                  step: stepName(lead),
                  share: formatPercent(share(lead)) ?? '',
                },
              )}
              value={Math.round(share(lead) * 1000) / 10}
              capacity={100}
            />
            <Text
              variant="meta"
              tone="secondary"
              value={translate(
                'plugins.database.console.explainLeadLegend',
                '{step} {share} · other steps {rest}',
                {
                  step: stepName(lead),
                  share: formatPercent(share(lead)) ?? '',
                  rest: formatPercent(1 - share(lead)) ?? '',
                },
              )}
            />
          </Stack>
        ) : null}
      </Stack>
    </ContentInset>
  );
  return (
    <Collection
      accessibilityLabel={translate('plugins.database.console.explainSteps', 'Steps')}
      header={header}
      model={model}
      anatomy={anatomy}
      presentation="table"
      detail="none"
      collapsedGroups={EMPTY_SET}
      minListWidth={320}
      minDetailWidth={320}
      preferredListRatio={1}
    />
  );
}

/**
 * Explain's answer: PostgreSQL's plan as steps (lab dbConsole/explain), with the engine's own text one choice away and
 * copyable. A plan this cannot read as steps (another engine's) shows as its text.
 */
export function ExplainResult(
  props: Readonly<{ result: ExplainOutcome; translate: PluginTranslate }>,
) {
  const { result, translate } = props;
  const text =
    typeof result.plan === 'string'
      ? result.plan
      : JSON.stringify(result.plan, null, 2);
  const plan = React.useMemo(
    () =>
      typeof result.plan === 'string' && result.format === 'text'
        ? parsePostgresqlTextPlan(result.plan)
        : null,
    [result.format, result.plan],
  );
  const [view, setView] = React.useState<'plan' | 'text'>('plan');
  const raw = (
    <CodeBlock
      code={text}
      language={result.format === 'json' ? 'json' : undefined}
      copyLabel={translate('plugins.database.console.copyPlan', 'Copy plan')}
    />
  );
  if (!plan) return raw;
  const choice = (
    <Select
      label={translate('plugins.database.console.explainView', 'Show the plan as')}
      presentation="segmented"
      options={[
        { value: 'plan', label: translate('plugins.database.console.explainViewPlan', 'Plan') },
        { value: 'text', label: translate('plugins.database.console.explainViewText', 'Text') },
      ]}
      value={view}
      onChange={(value) => setView(value === 'text' ? 'text' : 'plan')}
    />
  );
  // The plan's steps are its own table, scrolling under the headline in the Console's result pane, edge to edge with
  // the editor above (lab dbConsole/explain). The engine's text scrolls in the same pane.
  return view === 'plan' ? (
    <Stack grow>
      <PlanSteps plan={plan} translate={translate} viewChoice={choice} />
    </Stack>
  ) : (
    <ScrollArea>
      <Stack gap="medium">
        <ContentInset><Row justify="flex-end">{choice}</Row></ContentInset>
        {raw}
      </Stack>
    </ScrollArea>
  );
}
