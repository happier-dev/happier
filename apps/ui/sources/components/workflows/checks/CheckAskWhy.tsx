import * as React from 'react';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';

import type { InvestigationSource } from '@/components/inbox/investigation/investigation';
import { InvestigationStart } from '@/components/inbox/investigation/InvestigationStart';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/** What the Agent gets to look at: what the notice or the check's page says, and the numbers and times it was written with, and what the link opens. */
export function writeCurveEvidence(sentence: string, curve: WorkflowMetricNoticeCurveV1 | null, route: string, opens: 'Chart' | 'Check' = 'Check'): string {
  const at = (time: number) => new Date(time).toISOString();
  if (!curve) return [sentence, `${opens}: ${route}`].join('\n');
  const told = curve.points[curve.pointIndex]!;
  return [sentence,
    `Reported: ${told.value} for ${at(told.periodStart)} to ${at(told.periodEnd)}`,
    ...(curve.limit ? [`Limit: ${curve.limit.side} ${curve.limit.value}`] : []),
    'Readings:', ...curve.points.map((point) => `${at(point.periodStart)} to ${at(point.periodEnd)}: ${point.value}`),
    `${opens}: ${route}`].join('\n');
}

/** Asks an Agent about a number past its limit from the check's own page, the way its message in the Inbox does. */
export function CheckAskWhy(props: Readonly<{ testID: string; lifetime: ServerAccountScopeLifetime; id: string; name: string; sentence: string; curve: WorkflowMetricNoticeCurveV1 | null; route: string }>) {
  const { testID, lifetime, id, name, sentence, curve, route } = props;
  const [sources, setSources] = React.useState<readonly InvestigationSource[] | null>(null);
  const end = React.useCallback(() => setSources(null), []);
  return <>
    <RoundButton testID={testID} size="small" title={t('projects.deployments.monitoring.metric.askWhy')} loading={sources !== null}
      onPress={() => setSources([{ kind: 'evidence', id, name, evidence: writeCurveEvidence(sentence, curve, route), route }])} />
    {sources ? <InvestigationStart lifetime={lifetime} sources={sources} onEnd={end} /> : null}
  </>;
}
