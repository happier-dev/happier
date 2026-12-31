import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { WorkflowRunIdV1Schema } from '@happier-dev/protocol/workflows/workflowIdsV1';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { readWorkflowActionInvocationV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';
import { HAPPIER_WORK_PAGE_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';

import { showPauseMetricCheckSheet } from '@/components/projects/deployments/PauseMetricCheckSheet';
import { openMetricCheckRow } from '@/components/projects/deployments/useMetricCheckRowActions';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { CheckToldChart, isToldPastLimit } from '@/components/workflows/checks/CheckToldChart';
import { findMonitoringMetricCheck, monitoringMetricCheckActions, projectMonitoringMetricChecks } from '@/components/workflows/checks/monitoringMetricChecks';
import { buildNumberCheckHref } from '@/components/workflows/checks/numberCheckRoute';
import { findHomeCheckLookSet } from '@/components/workflows/checks/homeCheckLook';
import { isLookRunFailed, useCrossingLooks, type MetricCheckCrossing } from '@/components/workflows/checks/useMetricCheckLooks';
import { useWorkflowRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { InboxRowControls } from '../InboxSelection';
import type { InvestigationSource } from '../investigation/investigation';
import { InvestigationStart } from '../investigation/InvestigationStart';

const n = 'projects.deployments.monitoring.metric' as const;
const ACCOUNT_CHECKS = { scope: 'account_all' } as const;

export function readNumberNoticeSource(header: AccountNoticeArtifactHeaderV1 | undefined) {
  const source = header?.source;
  return source?.kind === 'host' && source.topic === 'notify_me' && source.open?.kind === 'data_view' ? source : null;
}

/** This Home's own check behind a notice, once it is read; without it the notice still draws, only its check can't be changed here. */
function useNoticeCheck(identity: AutomationTriggerReferenceV1 | undefined, serverId: string) {
  const presented = useLayoutPresentationActive();
  const active = useActiveServerAccountScopeLifetime();
  const lifetime = active && areServerProfileIdentifiersEquivalent(active.scope.serverId, serverId) ? active : null;
  const { sets } = useWorkflowTriggerSets(lifetime && identity ? ACCOUNT_CHECKS : null, lifetime, { demanded: presented });
  const metric = React.useMemo(() => {
    if (!identity) return undefined;
    const set = sets.find(candidate => candidate.automationId === identity.automationId);
    const apart = findHomeCheckLookSet(sets, identity);
    return set && findMonitoringMetricCheck(projectMonitoringMetricChecks(apart ? [set, apart] : [set]), identity);
  }, [identity, sets]);
  const actions = React.useMemo(() => lifetime && monitoringMetricCheckActions(lifetime), [lifetime]);
  return metric?.canChange && actions && lifetime ? { metric, actions, lifetime, presented } : null;
}

/** The Run that wrote a notice: a check's own message names the Run, the step and the attempt it came from. */
function readNoticeRunId(actionRequestId: string | null): string | null {
  const runId = WorkflowRunIdV1Schema.safeParse(actionRequestId?.split('/')[0]);
  return runId.success && readWorkflowActionInvocationV1(runId.data, actionRequestId ?? undefined) ? runId.data : null;
}

/** A notice that is a card of its own among the rows: its row, then the picture and what can be done. */
export function InboxNumberCard(props: Readonly<{ children: React.ReactNode }>) {
  return <View style={styles.between}><SurfaceCard padding="none" style={styles.card}>{props.children}</SurfaceCard></View>;
}

export function InboxNumberMark() {
  const { theme } = useUnistyles();
  return <View style={styles.mark}><Icon name="bell" size={18} color={theme.colors.state.attention.foreground} /></View>;
}

/** What the Agent gets to look at: what the notice says, and the numbers and times it was written with. */
function noticeEvidence(sentence: string, curve: WorkflowMetricNoticeCurveV1, route: string): string {
  const at = (time: number) => new Date(time).toISOString();
  const told = curve.points[curve.pointIndex]!;
  return [sentence,
    `Reported: ${told.value} for ${at(told.periodStart)} to ${at(told.periodEnd)}`,
    ...(curve.limit ? [`Limit: ${curve.limit.side} ${curve.limit.value}`] : []),
    'Readings:', ...curve.points.map((point) => `${at(point.periodStart)} to ${at(point.periodEnd)}: ${point.value}`),
    `Chart: ${route}`].join('\n');
}

/**
 * Under the row of a number's notice: the numbers as they were read then, and what can be done with the check. The
 * numbers come with the notice, so nothing is asked of their source and a limit changed since changes nothing here.
 */
export const InboxNumberNotice = React.memo(function InboxNumberNotice(props: Readonly<{
  testID: string;
  title: string;
  curve: WorkflowMetricNoticeCurveV1;
  checkIdentity?: AutomationTriggerReferenceV1;
  serverId: string;
  phone: boolean;
  /** The Inbox row and stored notice an Agent is asked about, with what the notice says and where its chart is. */
  itemKey: string;
  noticeId: string;
  /** What its check sent it with; null for a notice no Run wrote. */
  actionRequestId: string | null;
  sentence: string;
  route: string;
  /** An Agent already looks into it, or has: its head stands above the row, so nothing is left to ask here. */
  asked: boolean;
  /** The notice's row. Its title leads to the check; without one to show here it opens the View. */
  row: (onPress: () => void) => React.ReactNode;
  onOpenCheck: (route: string) => void;
  /** The notice's own menu, at the start of the card's last line. */
  menu?: React.ReactNode;
  /** Opens the View. */
  onOpen: () => void;
}>) {
  const { onOpen, onOpenCheck, phone, testID } = props;
  const check = useNoticeCheck(props.checkIdentity, props.serverId);
  const [resuming, resume] = useHappyAction(async () => { if (check) await check.actions.resume(check.metric); });
  const metric = check?.metric;
  const kind = metric?.state.kind;
  const pause = check?.actions.pause;
  // The Home starts another Workflow for the crossing it told, and the Run keeps which one that was.
  const apart = metric?.looksInto?.automationId;
  const started = useWorkflowRunWindow(`automation:${apart ?? ''}`, { accountLifetime: check?.lifetime ?? null, enabled: apart !== undefined, demanded: check?.presented === true });
  const toldAt = props.curve.points[props.curve.pointIndex]?.periodEnd;
  const crossings = React.useMemo((): MetricCheckCrossing[] => {
    if (!metric?.looksInto) return [];
    if (metric.looksInto.automationId !== undefined) return started.rows.flatMap(({ id, summary }) =>
      summary?.origin.kind === 'automation' && summary.origin.cause && 'occurredAt' in summary.origin.cause && summary.origin.cause.occurredAt === toldAt
        ? [{ metric, runId: id, failed: isLookRunFailed(summary.state) }] : []);
    const runId = readNoticeRunId(props.actionRequestId);
    return runId === null ? [] : [{ metric, runId }];
  }, [metric, started.rows, toldAt, props.actionRequestId]);
  const looks = useCrossingLooks(crossings, check?.lifetime ?? null, check?.presented === true);
  const look = metric && looks.get(metric.key);
  // Its check already asked an Agent, so there is nothing left to ask here.
  const askable = !look && !props.asked && isToldPastLimit(props.curve);
  const { binding } = useServerCredentialAccountScopeBinding(askable ? props.serverId : null);
  const [asking, setAsking] = React.useState<Pick<React.ComponentProps<typeof InvestigationStart>, 'lifetime' | 'sources'> | null>(null);
  const endAsking = React.useCallback(() => setAsking(null), []);
  const ask = () => {
    if (!binding) return;
    const source: InvestigationSource = { kind: 'notice', id: props.itemKey, itemKey: props.itemKey, noticeId: props.noticeId, name: props.title,
      evidence: noticeEvidence(props.sentence, props.curve, props.route), route: props.route };
    setAsking({ lifetime: binding, sources: [source] });
  };
  const checkRoute = check ? buildNumberCheckHref({ automationId: check.metric.automationId, triggerId: check.metric.triggerId, serverId: props.serverId, crossing: toldAt }) : null;
  return <InboxNumberCard>
    {props.row(checkRoute === null ? onOpen : () => onOpenCheck(checkRoute))}
    <InboxRowControls style={styles.root}>
      {/* One number makes no line. */}
      {props.curve.points.length > 1 ? (
        <CheckToldChart testID={`${testID}.chart`} name={props.title} curve={props.curve} phone={phone} onPress={onOpen} />
      ) : null}
      {look ? <Text testID={`${testID}.look`} variant="meta" style={styles.look}>{look.words}</Text> : null}
      <View style={styles.actions}>
        <View style={styles.menu}>{props.menu}</View>
        {check ? <RoundButton testID={`${testID}.change`} size="small" display="inverted" title={t(`${n}.change`)}
          onPress={() => void openMetricCheckRow(check.actions, check.metric)} /> : null}
        {check && kind === 'paused' ? <RoundButton testID={`${testID}.resume`} size="small" display="inverted" title={t(`${n}.goOn`)}
          loading={resuming} onPress={resume} />
          : check && pause && kind !== 'stopped' ? <RoundButton testID={`${testID}.pause`} size="small" display="inverted" title={t(`${n}.pause`)}
            onPress={(event) => showPauseMetricCheckSheet({ onPause: (until) => pause(check.metric, until), anchor: resolvePressTriggerAnchor(event) })} /> : null}
        {look ? <RoundButton testID={`${testID}.see`} size="small" title={t(look.state === 'looked' ? 'viewChecks.seeFound' : `${n}.openIt`)} onPress={() => onOpenCheck(look.route)} />
          : askable ? <RoundButton testID={`${testID}.ask`} size="small" title={t(`${n}.askWhy`)} disabled={!binding} loading={asking !== null} onPress={ask} />
          : <RoundButton testID={`${testID}.open`} size="small" title={t(`${n}.openIt`)} onPress={onOpen} />}
      </View>
      {asking ? <InvestigationStart {...asking} onEnd={endAsking} /> : null}
    </InboxRowControls>
  </InboxNumberCard>;
});

const styles = StyleSheet.create((theme) => ({
  root: { paddingHorizontal: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx, paddingTop: theme.space.s8, },
  // The row and what is under it bring the page's own inset, so the card's edge stands on the column.
  between: { paddingVertical: theme.space.s8, paddingHorizontal: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx },
  card: { paddingTop: theme.space.s8, paddingBottom: theme.space.s16 },
  mark: { width: 28, height: 28, borderRadius: theme.borderRadius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.state.attention.background },
  menu: { marginRight: 'auto', marginLeft: -theme.space.s4 },
  look: { color: theme.colors.text.secondary, paddingTop: theme.space.s12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8, paddingTop: theme.space.s12 },
}));
