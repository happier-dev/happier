import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { MachineResourceReasonV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import { resolveMachineVitalsNextStepsV1 } from '@happier-dev/protocol/machines/vitals/resolveMachineVitalsNextStepsV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useGuardPolicy } from '@/components/machines/guard/useGuardPolicy';
import { beginMachinePageTabIntent } from '@/components/machines/page/machinePageIntent';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { describeMachineReasonAction } from '@/components/machines/summary/machineResourceSentences';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { useMachineResourcesPolicy, type MachineResourcesPolicyState } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { t } from '@/text';

import { describeMachineAlertsFoot } from './machineAlertsPresentation';

/**
 * The Overview's Alerts line, in the vitals sheet's foot (lab b1 `vitfoot`): the state and what is watched, and Edit,
 * which opens the machine's Alerts page in the same door. A host without the sheet sets it in a sheet of its own.
 */
export const MachineAlertsRow = React.memo(function MachineAlertsRow(
  props: Readonly<{ serverId: string; machineId: string; machineName: string; attentionReason?: MachineResourceReasonV1 | null }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const door = useMachinesDoor();
  const policy = useMachineResourcesPolicy({
    serverId: props.serverId,
    machineId: props.machineId,
  });
  const alerts =
    policy.status === 'ready' ? (policy.policy?.alerts ?? null) : null;
  const line = describeMachineAlertsFoot({
    machineName: props.machineName,
    alerts,
    readOnlyReason: policy.readOnlyReason,
  });
  return (
    <>
      {props.attentionReason ? <MachineVitalsAttentionActions key={JSON.stringify([props.serverId, props.machineId])}
        target={{ serverId: props.serverId, machineId: props.machineId }} machineName={props.machineName}
        reason={props.attentionReason} policy={policy} /> : null}
      <View testID="machine-vitals-alerts-foot" style={styles.foot}>
        <Icon name="bell" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
        <Text variant="body" numberOfLines={2} style={[styles.line, { color: theme.colors.text.secondary }]}>{line}</Text>
        <SectionActionButton
          testID="machine-vitals-alerts-edit"
          destination
          title={t('common.edit')}
          accessibilityLabel={`${t('common.edit')}: ${t('machineVitals.alerts.title')}`}
          onPress={() =>
            router.push(
              machinePageHref({
                door,
                target: { machineId: props.machineId, serverId: props.serverId },
                page: 'alerts',
              }) as never,
            )
          }
        />
      </View>
    </>
  );
});

function MachineVitalsAttentionActions(props: Readonly<{
  target: { serverId: string; machineId: string };
  machineName: string;
  reason: MachineResourceReasonV1;
  policy: MachineResourcesPolicyState;
}>) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const door = useMachinesDoor();
  const guard = useGuardPolicy({ settings: props.policy, settingsPolicy: props.policy.policy?.guard ?? null });
  const [primary, enableGuard] = resolveMachineVitalsNextStepsV1(props.reason, {
    guardEnabled: guard.editable ? guard.policy?.memoryGuard.enabled : undefined,
  });
  const { label, tab } = describeMachineReasonAction(props.reason, primary);
  const guardLabel = t('machineGuard.memory.title');
  return (
    <View style={styles.actionFooter}>
      <SectionActionButton testID={`machine-vitals-step-${primary}`} title={label} destination onPress={() => {
        beginMachinePageTabIntent(props.target, tab);
        router.push(machinePageHref({ door, target: props.target, tab }) as never);
      }} />
      {enableGuard ? <View style={styles.guardAction}>
        <Text variant="body" style={{ color: theme.colors.text.secondary }}>{guardLabel}</Text>
        <SectionActionButton testID={`machine-vitals-step-${enableGuard}`} title={t('common.enable')}
          accessibilityLabel={`${t('common.enable')}: ${guardLabel}`}
          onPress={() => guard.save('memory', { memoryGuard: { enabled: true } })} />
      </View> : null}
      {guard.failed.has('memory') ? <Text style={{ color: theme.colors.text.secondary }}>
        {t('machineGuard.saveFailed', { machine: props.machineName })}
      </Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  actionFooter: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingTop: theme.space.s8,
  },
  guardAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  // On the tiles' text edge at both ends (the action's own padding stands past it); the small action sets the line's height.
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    paddingLeft: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
    paddingRight: theme.space.s14,
    paddingVertical: theme.space.s8,
  },
  line: {
    flex: 1,
    minWidth: 0,
  },
}));
