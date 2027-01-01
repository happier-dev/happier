import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { MachineResourcesPolicyPatchV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';

import { ReadOnlyValue } from '@/components/machines/guard/guardRows';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { FieldValueInput } from '@/components/ui/forms/FieldValueItem';
import { SettingCard, SettingCardRow } from '@/components/ui/lists/SettingCard';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { t } from '@/text';

type BusyLimit = 'maximumCpuBusyPercent' | 'minimumFreeMemoryPercent';
const BUSY_LIMITS: readonly BusyLimit[] = ['maximumCpuBusyPercent', 'minimumFreeMemoryPercent'];
/** Three digits and the percent sign. */
const PERCENT_FIELD_STYLE = { minWidth: 0, width: 88 } as const;

/**
 * When this machine counts as busy for work a machine pool places by itself: the machine's own two limits, in the
 * pool editor's words. A pool that sets a limit of its own uses that one instead.
 */
export const MachineBusyLimitsCard = React.memo(function MachineBusyLimitsCard(
  props: Readonly<{ serverId: string; machineId: string; showDivider?: boolean }>,
) {
  const { status, policy, editable, set } = useMachineResourcesPolicy({ serverId: props.serverId, machineId: props.machineId });
  const [errors, setErrors] = React.useState<Readonly<Partial<Record<BusyLimit, string>>>>({});
  const setError = (limit: BusyLimit, error?: string) => setErrors((current) => ({ ...current, [limit]: error }));
  const save = async (limit: BusyLimit, typed: string) => {
    const patch = MachineResourcesPolicyPatchV1Schema.safeParse({ capacity: { [limit]: Number(typed) } });
    if (!patch.success) {
      setError(limit, t('machinePools.busyLimitInvalid'));
      return false;
    }
    const { saved } = await set(patch.data);
    setError(limit, saved ? undefined : t('machineVitals.alerts.saveFailed'));
    return saved;
  };
  const capacity = status === 'ready' ? policy?.capacity : undefined;
  return (
    <SettingCard
      testID="machine-busy-limits"
      icon="speedometer"
      title={t('machineDetailPage.settingsTab.busyTitle')}
      subtitle={t('machineDetailPage.settingsTab.busy')}
      showDivider={props.showDivider}
      rowsEnd={editable ? 'select' : 'text'}
      rows={capacity ? BUSY_LIMITS.map((limit, index) => {
        const label = limit === 'maximumCpuBusyPercent' ? t('machinePools.cpuUseAbove') : t('machinePools.freeMemoryBelow');
        const testID = `machine-busy-limits-${limit}`;
        const error = errors[limit];
        return (
          <React.Fragment key={limit}>
            <SettingCardRow
              testID={testID}
              first={index === 0}
              label={label}
              control={editable ? (
                <FieldValueInput
                  fieldTestID={`${testID}.field`}
                  accessibilityLabel={`${label} (%)`}
                  accessibilityHint={error}
                  kind="integer"
                  unit="%"
                  value={String(capacity[limit])}
                  onDraftChange={() => { if (error) setError(limit); }}
                  onCommit={(typed) => save(limit, typed)}
                  invalid={error !== undefined}
                  fieldStyle={PERCENT_FIELD_STYLE}
                />
              ) : <ReadOnlyValue text={t('machineVitals.alerts.percent', { percent: capacity[limit] })} />}
            />
            {error ? <View style={styles.error}><FieldErrorText testID={`${testID}.error`}>{error}</FieldErrorText></View> : null}
          </React.Fragment>
        );
      }) : null}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  error: { paddingBottom: theme.space.s8 },
}));
