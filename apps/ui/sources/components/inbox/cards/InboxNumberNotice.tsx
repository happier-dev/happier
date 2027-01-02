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
import { metricCheckLookAction, type MetricCheckLook } from '@/components/projects/deployments/metricCheckRows';
import { openMetricCheckRow } from '@/components/projects/deployments/useMetricCheckRowActions';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { writeCurveEvidence } from '@/components/workflows/checks/CheckAskWhy';
import { CheckToldChart, isToldPastLimit } from '@/components/workflows/checks/CheckToldChart';
import { findMonitoringMetricCheck, monitoringMetricCheckActions, projectMonitoringMetricChecks } from '@/components/workflows/checks/monitoringMetricChecks';
import { buildNumberCheckHref } from '@/components/workflows/checks/numberCheckRoute';
import { findHomeCheckLookSet } from '@/components/workflows/checks/homeCheckLook';
import { useOpenedMetricCheckLook } from '@/components/workflows/checks/useMetricCheckLooks';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { InboxRowControls } from '../InboxRowSelection';
import type { InvestigationSource } from '../investigation/investigation';
import { InvestigationStart } from '../investigation/InvestigationStart';

const n = 'projects.deployments.monitoring.metric' as const;
const ACCOUNT_CHECKS = { scope: 'account_all' } as const;

/** A notice about a number: from a check of the person's own, with the chart it reads if it reads one, or from somebody else's on a chart they both see. */
export function readNumberNoticeSource(header: AccountNoticeArtifactHeaderV1 | undefined) {
  const source = header?.source;
  if (source?.kind !== 'host') return null;
  if (source.topic === 'shared_chart_check') return { ownCheck: null, viewId: source.chartRef.artifactId };
  if (source.topic !== 'notify_me') return null;
  if (source.open) return source.open.kind === 'data_view' ? { ownCheck: source, viewId: source.open.artifactId } : null;
  return source.check ? { ownCheck: source, viewId: null } : null;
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
export function InboxNumberCard(props: Readonly<{ children: React.ReactNode; /** Its row is the card's head over a picture. */ headed?: boolean }>) {
  return <View style={styles.between}><SurfaceCard padding="none" style={[styles.card, props.headed && styles.headed]}>{props.children}</SurfaceCard></View>;
}

export function InboxNumberMark() {
  const { theme } = useUnistyles();
  return <View style={styles.mark}><Icon name="bell" size={18} color={theme.colors.state.attention.foreground} /></View>;
}

/** What became of the crossing, and what a Workflow of the person's own returned. */
export function InboxNumberLook({ testID, look }: Readonly<{ testID: string; look: MetricCheckLook }>) {
  return <View style={styles.look}>
    <Text testID={`${testID}.look`} variant="meta" style={styles.quiet}>{look.words}</Text>
    {look.own?.returned ? <Text testID={`${testID}.returned`} variant="body">{look.own.returned}</Text> : null}
  </View>;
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
  opened: boolean;
  /** The Inbox row and stored notice an Agent is asked about, with what the notice says and where its chart or check is. */
  itemKey: string;
  noticeId: string;
  /** What its check sent it with; null for a notice no Run wrote. */
  actionRequestId: string | null;
  sentence: string;
  route: string;
  /** False for a number of a plugin, a statement or a script: then everything here opens the check. */
  hasChart: boolean;
  /** Somebody else's check told it: only the chart is this person's to open. */
  shared: boolean;
  /** An Agent already looks into it, or has: its head stands above the row, so nothing is left to ask here. */
  asked: boolean;
  /** The notice's row. Its title leads to the check; without one to show here it opens the notice's page. */
  row: (onPress: () => void) => React.ReactNode;
  onOpenCheck: (route: string) => void;
  /** The notice's own menu, at the start of the card's last line. */
  menu?: React.ReactNode;
  /** Opens the notice's page: the View its number is from. */
  onOpen: () => void;
}>) {
  const { hasChart, onOpen, onOpenCheck, phone, testID } = props;
  const check = useNoticeCheck(props.checkIdentity, props.serverId);
  const [resuming, resume] = useHappyAction(async () => { if (check) await check.actions.resume(check.metric); });
  const metric = check?.metric;
  const kind = metric?.state.kind;
  const pause = check?.actions.pause;
  const toldAt = props.curve.points[props.curve.pointIndex]?.periodEnd;
  const followsOnHome = metric?.looksInto?.homeOccurrence !== undefined;
  const look = useOpenedMetricCheckLook(metric, toldAt ?? null, readNoticeRunId(props.actionRequestId),
    check?.lifetime ?? null, check?.presented === true && (!followsOnHome || props.opened));
  // Opening the check follows its configured investigation without asking for another one.
  const askable = !props.shared && !look && !followsOnHome && !props.asked && isToldPastLimit(props.curve);
  const { binding } = useServerCredentialAccountScopeBinding(askable ? props.serverId : null);
  const [asking, setAsking] = React.useState<Pick<React.ComponentProps<typeof InvestigationStart>, 'lifetime' | 'sources'> | null>(null);
  const endAsking = React.useCallback(() => setAsking(null), []);
  const checkRoute = props.checkIdentity && (check || !hasChart) ? buildNumberCheckHref({ ...props.checkIdentity, serverId: props.serverId, crossing: toldAt }) : null;
  const openCheck = checkRoute === null ? null : () => onOpenCheck(checkRoute);
  const ask = () => {
    if (!binding) return;
    const route = hasChart ? props.route : checkRoute ?? props.route;
    const source: InvestigationSource = { kind: 'notice', id: props.itemKey, itemKey: props.itemKey, noticeId: props.noticeId, name: props.title,
      evidence: writeCurveEvidence(props.sentence, props.curve, route, hasChart ? 'Chart' : 'Check'), route };
    setAsking({ lifetime: binding, sources: [source] });
  };
  // What looks into a check of the Home stands on the check's page, chart or not.
  const openInstead = (followsOnHome || !hasChart) && openCheck;
  return <InboxNumberCard headed>
    {props.row(openCheck ?? onOpen)}
    <InboxRowControls style={styles.root}>
      {/* One number makes no line. */}
      {props.curve.points.length > 1 ? (
        <CheckToldChart testID={`${testID}.chart`} name={props.title} curve={props.curve} phone={phone} onPress={hasChart ? onOpen : openCheck ?? onOpen} />
      ) : null}
      {look ? <InboxNumberLook testID={testID} look={look} /> : null}
      <View style={styles.actions}>
        <View style={styles.menu}>{props.menu}</View>
        {check ? <RoundButton testID={`${testID}.change`} size="small" display="inverted" title={t(`${n}.change`)}
          onPress={() => void openMetricCheckRow(check.actions, check.metric)} /> : null}
        {check && kind === 'paused' ? <RoundButton testID={`${testID}.resume`} size="small" display="inverted" title={t(`${n}.goOn`)}
          loading={resuming} onPress={resume} />
          : check && pause && kind !== 'stopped' ? <RoundButton testID={`${testID}.pause`} size="small" display="inverted" title={t(`${n}.pause`)}
            onPress={(event) => showPauseMetricCheckSheet({ onPause: (until) => pause(check.metric, until), anchor: resolvePressTriggerAnchor(event) })} /> : null}
        {look ? <RoundButton testID={`${testID}.see`} size="small" title={metricCheckLookAction(look)} onPress={() => onOpenCheck(look.route)} />
          : askable ? <RoundButton testID={`${testID}.ask`} size="small" title={t(`${n}.askWhy`)} disabled={!binding} loading={asking !== null} onPress={ask} />
          : <RoundButton testID={`${testID}.open`} size="small" title={t(openInstead ? `${n}.openCheck` : `${n}.openIt`)} onPress={openInstead || onOpen} />}
      </View>
      {asking ? <InvestigationStart {...asking} onEnd={endAsking} /> : null}
    </InboxRowControls>
  </InboxNumberCard>;
});

const styles = StyleSheet.create((theme) => ({
  root: { paddingHorizontal: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx, paddingTop: theme.space.s6 },
  // The row and what is under it bring the page's own inset, so the card's edge stands on the column.
  between: { paddingVertical: theme.space.s8, paddingHorizontal: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx },
  card: { paddingTop: theme.space.s8, paddingBottom: theme.space.s16 },
  headed: { paddingTop: theme.space.s4 },
  mark: { width: 28, height: 28, borderRadius: theme.borderRadius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.state.attention.background },
  menu: { marginRight: 'auto', marginLeft: -theme.space.s8 },
  look: { gap: theme.space.s4, paddingTop: theme.space.s12 },
  quiet: { color: theme.colors.text.secondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8, paddingTop: theme.space.s12 },
}));
