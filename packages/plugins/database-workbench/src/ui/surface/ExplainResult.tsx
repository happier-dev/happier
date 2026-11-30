import * as React from 'react';
import type { DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import {
  CodeBlock,
  Item,
  ItemGroup,
  Metric,
  Row,
  ScrollArea,
  Select,
  Stack,
  Text,
  usePluginTheme,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { CapacityBar } from '@happier-dev/plugin-ui/components';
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
/** A step's share bar keeps a readable length beside a wide pane instead of running across it (lab dbConsole/explain). */
const SHARE_BAR_STYLE = { maxWidth: 320, paddingTop: 6 } as const;
/** Each level of the plan sits one step in from the step it feeds (lab "└ Hash Join"). */
const DEPTH_INDENT = 16;

function stepFigure(
  step: ExplainPlanStep,
  plan: ExplainPlan,
  translate: PluginTranslate,
): string {
  return plan.measured
    ? (formatDuration(step.own) ?? '')
    : translate('plugins.database.console.explainCost', 'cost {cost}', {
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
  const share = (step: ExplainPlanStep) => (whole > 0 ? step.own / whole : 0);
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
  return (
    <Stack gap="large">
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
      <ItemGroup
        surface="none"
        title={translate('plugins.database.console.explainSteps', 'Steps')}
      >
        {plan.steps.map((step, index) => (
          <Item
            key={index}
            title={step.operation}
            subtitle={[
              step.object,
              stepRows(step, translate),
              step.details[0] ?? null,
            ]
              .filter((part): part is string => part !== null)
              .join(' · ')}
            subtitleNumberOfLines={1}
            detail={stepFigure(step, plan, translate)}
            accessibilityLabel={`${stepName(step)}, ${stepFigure(step, plan, translate)}, ${formatPercent(share(step)) ?? ''}`}
            style={{ paddingLeft: Math.min(step.depth, 6) * DEPTH_INDENT }}
          >
            <Stack style={SHARE_BAR_STYLE}>
              <CapacityBar
                theme={theme}
                size="inline"
                showCaption={false}
                label={translate(
                  'plugins.database.console.explainShare',
                  '{share} of the plan',
                  {
                    share: formatPercent(share(step)) ?? '',
                  },
                )}
                value={Math.round(share(step) * 1000) / 10}
                capacity={100}
                {...(step === lead
                  ? {}
                  : { color: theme.colors.secondaryText })}
              />
            </Stack>
          </Item>
        ))}
      </ItemGroup>
    </Stack>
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
  // The answer scrolls in the Console's result pane, under the editor that keeps its place.
  return (
    <ScrollArea>
      {view === 'plan' ? <PlanSteps plan={plan} translate={translate} viewChoice={choice} /> : (
        <Stack gap="medium">
          <Row justify="flex-end">{choice}</Row>
          {raw}
        </Stack>
      )}
    </ScrollArea>
  );
}
