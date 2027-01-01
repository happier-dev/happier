import * as React from 'react';
import type { MachineMonitoringPolicyV1 } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';

import { ReadOnlyValue } from '@/components/machines/guard/guardRows';
import { formatMachineDuration } from '@/components/machines/durationWords';
import { askPolicyCustomValue } from '@/components/machines/policy/askPolicyCustomValue';
import { formatPolicyDurationInput, parsePolicyDuration } from '@/components/machines/policy/policyDuration';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SettingCard, SettingCardRow } from '@/components/ui/lists/SettingCard';
import { Icon } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMachineResourcesPolicy } from '@/sync/domains/machines/resources/useMachineResourcesPolicy';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

type MonitoringMode = MachineMonitoringPolicyV1['mode'];

const INTERVAL_PRESETS_MS = [
  1_000, 2_000, 5_000, 10_000, 30_000, 60_000,
] as const;

/**
 * Monitoring in the machine's Settings (machine-surfaces-1204 b5): how it reads its vitals (Off · While viewing · Always)
 * and, while it reads, how often, as the card's two rows. Saved through the one resources-policy Action; a save in flight
 * shows its value at once, and one that does not land says so on the card.
 */
export const MachineMonitoringCard = React.memo(function MachineMonitoringCard(
  props: Readonly<{ serverId: string; machineId: string; showDivider?: boolean }>,
) {
  const policy = useMachineResourcesPolicy({
    serverId: props.serverId,
    machineId: props.machineId,
  });
  const saved =
    policy.status === 'ready' ? (policy.policy?.monitoring ?? null) : null;
  const [pending, setPending] =
    React.useState<Partial<MachineMonitoringPolicyV1> | null>(null);
  const [failed, setFailed] = React.useState(false);
  // Saves made while an earlier one is in flight compose on it; the machine's answer decides once the last lands.
  const saving = React.useRef(0);
  const { set } = policy;
  const save = React.useCallback(
    (patch: Partial<MachineMonitoringPolicyV1>) => {
      setPending((previous) => ({ ...previous, ...patch }));
      setFailed(false);
      saving.current += 1;
      fireAndForget(
        (async () => {
          const result = await set({ monitoring: patch });
          saving.current -= 1;
          if (saving.current === 0) setPending(null);
          if (!result.saved) setFailed(true);
        })(),
        { tag: 'MachineMonitoringCard.save' },
      );
    },
    [set],
  );
  const shown = saved ? { ...saved, ...pending } : null;
  const shownIntervalMs = shown?.intervalMs ?? null;
  // "Custom…" takes any interval of a second or more (R43); the presets stay the quick choices.
  const customInterval = React.useCallback(() => {
    if (shownIntervalMs === null) return;
    fireAndForget(
      (async () => {
        const intervalMs = await askPolicyCustomValue({
          title: t('machineVitals.monitoring.interval'),
          body: t('machineGuard.tools.customIdle.body'),
          invalid: t('machineGuard.tools.customIdle.invalid'),
          defaultValue: formatPolicyDurationInput(shownIntervalMs),
          parse: (raw) => parsePolicyDuration(raw, { unit: 'ms', minimum: 1_000 }),
        });
        if (intervalMs !== null) save({ intervalMs });
      })(),
      { tag: 'MachineMonitoringCard.customInterval' },
    );
  }, [save, shownIntervalMs]);
  const modes: ReadonlyArray<Readonly<{ id: MonitoringMode; label: string }>> = [
    { id: 'off', label: t('machineVitals.monitoring.modes.off') },
    { id: 'while_viewing', label: t('machineVitals.monitoring.modes.whileViewing') },
    { id: 'always', label: t('machineVitals.monitoring.modes.always') },
  ];
  const seconds = (ms: number) =>
    t('machineVitals.monitoring.seconds', { count: Math.round(ms / 100) / 10 });
  const intervals = INTERVAL_PRESETS_MS.map((ms) => ({ id: String(ms), title: seconds(ms) }));
  // A custom interval reads in the largest unit that says it exactly ("90 s", "5 min", "1250 ms").
  const intervalLabel = (ms: number) =>
    ms > 60_000 && ms % 60_000 === 0 ? formatMachineDuration(ms)
      : ms % 100 === 0 ? seconds(ms)
        : t('machineGuard.tools.milliseconds', { milliseconds: ms });
  const editable = policy.editable;
  return (
    <SettingCard
      testID="machine-monitoring"
      icon="pulse"
      title={t('machineVitals.monitoring.title')}
      subtitle={failed ? t('machineVitals.alerts.saveFailed') : t('machineDetailPage.settingsTab.monitoring')}
      showDivider={props.showDivider}
      rowsEnd={shown && shown.mode !== 'off' ? 'select' : 'switch'}
      rows={shown ? (
        <>
          <SettingCardRow
            first
            controlIsField={editable}
            testID="machine-monitoring-mode"
            label={t('machineDetailPage.settingsTab.monitoringReads')}
            control={editable ? (
              <SegmentedTabBar<MonitoringMode>
                tabs={modes}
                activeTabId={shown.mode}
                onSelectTab={(mode) => save({ mode })}
                compact
                segmentSizing="content"
                role="radiogroup"
                accessibilityLabel={t('machineDetailPage.settingsTab.monitoringReads')}
                testIDPrefix="machine-monitoring-mode"
              />
            ) : <ReadOnlyValue text={modes.find((mode) => mode.id === shown.mode)?.label ?? ''} />}
          />
          {shown.mode === 'off' ? null : (
            <SettingCardRow
              controlIsField
              testID="machine-monitoring-interval"
              label={t('machineVitals.monitoring.interval')}
              control={editable ? (
                <PolicyValueSelect
                  testID="machine-monitoring-interval-select"
                  fieldSpan="content"
                  label={t('machineVitals.monitoring.interval')}
                  value={intervalLabel(shown.intervalMs)}
                  choices={intervals}
                  selectedId={intervals.some((choice) => choice.id === String(shown.intervalMs)) ? String(shown.intervalMs) : null}
                  onSelect={(id) => save({ intervalMs: Number(id) })}
                  onCustom={customInterval}
                />
              ) : <ReadOnlyValue text={intervalLabel(shown.intervalMs)} />}
            />
          )}
        </>
      ) : null}
    />
  );
});

/**
 * The Overview while monitoring is Off: one calm card that says so — never zeros, a skeleton or "unavailable" —
 * and, for whoever may change it, the way back on. What was read before stays below it, as of its time.
 */
export const MachineMonitoringOffCard = React.memo(function MachineMonitoringOffCard(
  props: Readonly<{ serverId: string; machineId: string; machineName: string; held: boolean }>,
) {
  const policy = useMachineResourcesPolicy({ serverId: props.serverId, machineId: props.machineId });
  const [failed, setFailed] = React.useState(false);
  const { set } = policy;
  // The returned promise keeps the action pending until the machine answers (the shared state owner's rule).
  const turnOn = React.useCallback(async () => {
    setFailed(false);
    const result = await set({ monitoring: { mode: 'always' } });
    if (!result.saved) setFailed(true);
  }, [set]);
  const reason = failed ? t('machineVitals.alerts.saveFailed')
    : props.held ? t('machineVitals.monitoring.offReasonHeld') : t('machineVitals.monitoring.offReason');
  return (
    <ItemGroup header="none">
      <SurfaceStateCard
        testID="machine-vitals-monitoring-off"
        size="details"
        kind="empty"
        title={t('machineVitals.monitoring.offTitle', { machine: props.machineName })}
        reason={policy.editable ? reason : `${reason} ${t('machineVitals.monitoring.offByOwner')}`}
        icon={<Icon name="pause-circle" />}
        {...(policy.editable ? { action: { label: t('machineVitals.monitoring.turnOn'), testID: 'machine-vitals-monitoring-on', onPress: turnOn } } : {})}
      />
    </ItemGroup>
  );
});
