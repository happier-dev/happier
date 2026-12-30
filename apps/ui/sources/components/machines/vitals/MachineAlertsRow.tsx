import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { t } from '@/text';

import { describeMachineAlertsFoot } from './machineAlertsPresentation';

/**
 * The Overview's Alerts line, in the vitals sheet's foot (lab b1 `vitfoot`): the state and what is watched, and Edit,
 * which opens the machine's Alerts page in the same door. A host without the sheet sets it in a sheet of its own.
 */
export const MachineAlertsRow = React.memo(function MachineAlertsRow(
  props: Readonly<{ serverId: string; machineId: string; machineName: string }>,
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
  );
});

const styles = StyleSheet.create((theme) => ({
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
