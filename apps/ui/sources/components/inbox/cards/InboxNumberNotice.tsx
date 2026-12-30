import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { AccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { HAPPIER_WORK_PAGE_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';

import { showPauseMetricCheckSheet } from '@/components/projects/deployments/PauseMetricCheckSheet';
import { metricCheckTitle } from '@/components/projects/deployments/metricCheckRows';
import { openMetricCheckRow } from '@/components/projects/deployments/useMetricCheckRowActions';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { CheckToldChart } from '@/components/workflows/checks/CheckToldChart';
import { monitoringMetricCheckActions, projectMonitoringMetricChecks } from '@/components/workflows/checks/monitoringMetricChecks';
import { readViewChecks } from '@/components/workflows/checks/viewCheck';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { InboxRowControls } from '../InboxSelection';

const n = 'projects.deployments.monitoring.metric' as const;
const ACCOUNT_CHECKS = { scope: 'account_all' } as const;

/** The View a notice of a number tells about; null for every other notice. */
export function readNumberNoticeView(header: AccountNoticeArtifactHeaderV1 | undefined): string | null {
  const source = header?.source;
  return source?.kind === 'host' && source.topic === 'notify_me' && source.open?.kind === 'data_view' ? source.open.artifactId : null;
}

/** This Home's own check behind a notice, once it is read; without it the notice still draws, only its check can't be changed here. */
function useNoticeCheck(artifactId: string, title: string, serverId: string) {
  const presented = useLayoutPresentationActive();
  const active = useActiveServerAccountScopeLifetime();
  const lifetime = active && areServerProfileIdentifiersEquivalent(active.scope.serverId, serverId) ? active : null;
  const { sets } = useWorkflowTriggerSets(lifetime ? ACCOUNT_CHECKS : null, lifetime, { demanded: presented });
  const metric = React.useMemo(() => {
    const checks = readViewChecks(sets, artifactId);
    const named = checks.filter((check) => (check.kind === 'window' ? check.value.title : check.set.name) === title);
    const check = named.length === 1 ? named[0] : checks.length === 1 ? checks[0] : undefined;
    return check && projectMonitoringMetricChecks([check.set]).find(({ triggerId }) => triggerId === check.triggerId);
  }, [artifactId, sets, title]);
  const actions = React.useMemo(() => lifetime && monitoringMetricCheckActions(lifetime), [lifetime]);
  return metric?.canChange && actions ? { metric, actions } : null;
}

/** A number's notice is a card of its own among the rows: its row, then the picture and what can be done. */
export function InboxNumberCard(props: Readonly<{ children: React.ReactNode }>) {
  return <View style={styles.between}><SurfaceCard padding="none" style={styles.card}>{props.children}</SurfaceCard></View>;
}

export function InboxNumberMark() {
  const { theme } = useUnistyles();
  return <View style={styles.mark}><Icon name="bell" size={18} color={theme.colors.state.attention.foreground} /></View>;
}

/**
 * Under the row of a number's notice: the numbers as they were read then, and what can be done with the check. The
 * numbers come with the notice, so nothing is asked of their source and a limit changed since changes nothing here.
 */
export const InboxNumberNotice = React.memo(function InboxNumberNotice(props: Readonly<{
  testID: string;
  title: string;
  curve: WorkflowMetricNoticeCurveV1;
  artifactId: string;
  serverId: string;
  phone: boolean;
  /** The notice's own menu, at the start of the card's last line. */
  menu?: React.ReactNode;
  /** The row's own press: both open the View. */
  onOpen: () => void;
}>) {
  const { onOpen, phone, testID } = props;
  const check = useNoticeCheck(props.artifactId, props.title, props.serverId);
  const [resuming, resume] = useHappyAction(async () => { if (check) await check.actions.resume(check.metric); });
  const kind = check?.metric.state.kind;
  const pause = check?.actions.pause;
  return (
    <InboxRowControls style={styles.root}>
      {/* One number makes no line. */}
      {props.curve.points.length > 1 ? (
        <CheckToldChart testID={`${testID}.chart`} name={props.title} curve={props.curve} phone={phone} onPress={onOpen} />
      ) : null}
      <View style={styles.actions}>
        <View style={styles.menu}>{props.menu}</View>
        {check ? <RoundButton testID={`${testID}.change`} size="small" display="inverted" title={t(`${n}.change`)}
          onPress={() => void openMetricCheckRow(check.actions, check.metric)} /> : null}
        {check && kind === 'paused' ? <RoundButton testID={`${testID}.resume`} size="small" display="inverted" title={t(`${n}.goOn`)}
          loading={resuming} onPress={resume} />
          : check && pause && kind !== 'stopped' ? <RoundButton testID={`${testID}.pause`} size="small" display="inverted" title={t(`${n}.pause`)}
            onPress={() => showPauseMetricCheckSheet({ name: metricCheckTitle(check.metric), onPause: (until) => pause(check.metric, until) })} /> : null}
        <RoundButton testID={`${testID}.open`} size="small" title={t(`${n}.openIt`)} onPress={onOpen} />
      </View>
    </InboxRowControls>
  );
});

const styles = StyleSheet.create((theme) => ({
  root: { paddingHorizontal: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx, paddingTop: theme.space.s8, },
  // The row and what is under it bring the page's own inset, so the card's edge stands on the column.
  between: { paddingVertical: theme.space.s8, paddingHorizontal: HAPPIER_WORK_PAGE_ROW_METRICS.trailingInsetPx },
  card: { paddingTop: theme.space.s8, paddingBottom: theme.space.s16 },
  mark: { width: 28, height: 28, borderRadius: theme.borderRadius.md, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.state.attention.background },
  menu: { marginRight: 'auto', marginLeft: -theme.space.s4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8, paddingTop: theme.space.s12 },
}));
