import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { UsageWorkFlow } from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { usageAgentTitle } from '@/sync/domains/usage/usageLabels';
import { t } from '@/text';
import { usageMeterFill, usageOtherColor, usageSeriesColor, usageSignatureAccent } from '../usageAccent';
import { UsageAgentMark, UsageBodyInsufficient, UsageCoverageLine, joinUsageCaption, useUsageCardCaptionFacts, type UsageBodyProps } from './usageBodyKit';
import { usageChartValuesLabels, useUsageChartHost } from './usageChartHost';
import { useUsageWork } from './useUsageWork';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetBatch';
import { projectUsageWorkFlowModel, type UsageWorkFlowNames } from './usageWorkFlowModel';
import type { UsageWorkPullRequestState } from './usageWorkPresentation';
import { UsageWorkUnpriced, UsageWorkUnread, usageWorkLinksNotice } from './UsageWorkParts';

const capitalized = (words: string) => `${words.charAt(0).toLocaleUpperCase()}${words.slice(1)}`;
/** Steps of the page's accent ramp behind the merged accent. */
const LINKED_OUTCOME_STEP: Readonly<Record<Exclude<UsageWorkPullRequestState, 'merged' | 'unknown'>, number>> = { open: 1, draft: 2, closed: 3 };

/** The Project ledger's sums from Agent to Project to outcome (lab `d2work` A): the same records, drawn instead of listed. */
export function UsageWorkFlowBody(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const host = useUsageChartHost(props.serverId);
  const { summary, format, captioned, basisLabel, projectLabel } = useUsageWork(props.slice, props.query, props.serverId);
  const cost = props.query.metric === 'cost';
  const { period, basisSaid } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period, cost && !basisSaid && summary ? basisLabel(summary.moneyBasis) : null));
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const linksNotice = usageWorkLinksNotice(props.slice, pageHasDetail);
  // Only a whole read can say that usage has no pull request; until then the last column says what the read says.
  const linksRead = props.slice.workSummary?.pullRequestsRead === true;
  const unlinked = linksRead ? t('usage.board.work.notLinked') : linksNotice.title;
  const model = React.useMemo(() => {
    if (!summary) return null;
    const other = usageOtherColor(theme), ink = usageMeterFill(theme, false);
    const names: UsageWorkFlowNames = {
      agent: id => id === null ? { label: t('usage.board.page.agentNotReported'), color: other } : { label: usageAgentTitle(id), color: host.agent(id).color },
      otherAgents: { label: t('usage.board.work.otherAgents'), color: other },
      project: key => ({ label: projectLabel(key), color: ink }),
      otherProjects: { label: t('usage.modelMix.other'), color: other },
      outcome: state => state === null ? { label: unlinked, color: other }
        : { label: capitalized(t(`usage.board.work.state_${state}`)), color: state === 'unknown' ? other : state === 'merged' ? usageSignatureAccent(theme) : usageSeriesColor(theme, LINKED_OUTCOME_STEP[state]) },
    };
    return projectUsageWorkFlowModel(summary, names);
  }, [host.agent, projectLabel, summary, theme, unlinked]);
  const marks = React.useMemo(() => new Map((summary?.agents ?? []).map(row => [`id:${row.agentId}`,
    <UsageAgentMark key={row.agentId} agentId={row.agentId} serverId={props.serverId} size={16} />] as const)), [props.serverId, summary]);
  if (!summary || !model) return <UsageWorkUnread {...props} />;
  // Without a total (nothing used, no price, or two currencies) there is no whole for the parts to add up to.
  if (summary.total === null || summary.total <= 0) return <View style={{ gap: 14 }}>
    <UsageBodyInsufficient testID={`${props.testID}.empty`} title={summary.projects.length === 0 ? t('usage.board.work.emptyTitle') : format(summary.total)}
      reason={summary.projects.length === 0 ? t('usage.board.work.emptyReason') : undefined} />
  </View>;
  return <View style={{ gap: 14, minWidth: 0 }} testID={`${props.testID}.flow`}>
    <UsageWorkFlow theme={host.theme} paint={host.paint} model={model} agentMarks={marks} testID={`${props.testID}.flowChart`}
      label={t('usage.board.work.flowTitle')}
      labels={{
        agentColumn: t('usage.board.charts.agentColumn'), projectColumn: t('usage.board.work.projectColumn'), outcomeColumn: t('usage.widgets.usage_outcomes'),
        amountColumn: t(cost ? 'usage.cost' : 'usage.tokens'), values: usageChartValuesLabels(),
        amount: (value, partial) => value === null ? format(null)
          : `${partial ? `${t('usage.board.page.atLeast')} ` : ''}${captioned(value, summary.moneyBasis)}`,
      }} />
    {summary.missingMoneyCount > 0 ? <UsageWorkUnpriced count={summary.missingMoneyCount} testID={`${props.testID}.unpriced`} /> : null}
    <UsageCoverageLine slice={props.slice} sources={['work', 'accounting']} onRetry={props.model.refresh} testID={`${props.testID}.coverage`} />
  </View>;
}
