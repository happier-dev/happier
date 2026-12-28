import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
  MachineMaintenanceGetResultV1Schema,
  MachineMaintenanceSetResultV1Schema,
  MaintenanceWindowV1Schema,
  type MachineMaintenanceJobKindV1,
  type MachineMaintenancePolicyModeV1,
  type MachineMaintenancePolicyV1,
  type MachineMaintenanceSetInputV1,
  type MaintenanceWindowV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { LocalTimeField, useWeekdayLabels, WeekdaysField } from '@/components/ui/dateTime/LocalScheduleFields';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
  SegmentedChoiceItem,
  type SegmentedChoiceOption,
} from '@/components/ui/lists/SegmentedChoiceItem';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ScheduleTimeZoneField } from '@/components/workflows/triggers/ScheduleTimeZoneField';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';
import { readCachedDeviceTimeZone } from '@/utils/datetime/cachedIntlFormatters';

type WindowKindChoice = 'off' | MaintenanceWindowV1['schedule']['kind'];

type MaintenanceState = Readonly<{
  targetKey: string | null;
  policy: MachineMaintenancePolicyV1 | null;
  loading: boolean;
  saving: boolean;
  loadFailed: boolean;
  saveError: string | null;
}>;

const INITIAL_STATE: MaintenanceState = Object.freeze({
  targetKey: null,
  policy: null,
  loading: true,
  saving: false,
  loadFailed: false,
  saveError: null,
});

const DEFAULT_START_TIME = '02:00';
const DEFAULT_END_TIME = '04:00';

function resolveLocalTimeZone(): string {
  return readCachedDeviceTimeZone() ?? 'UTC';
}

function readWindowKind(window: MaintenanceWindowV1 | null): WindowKindChoice {
  return window?.schedule.kind ?? 'off';
}

function buildWindowForChoice(
  choice: Exclude<WindowKindChoice, 'once'>,
  current: MaintenanceWindowV1 | null,
): MaintenanceWindowV1 | null {
  if (choice === 'off') return null;
  const startTime = current?.schedule.startTime ?? DEFAULT_START_TIME;
  const endTime = current?.schedule.endTime ?? DEFAULT_END_TIME;
  const timeZone = current?.schedule.timeZone ?? resolveLocalTimeZone();
  if (choice === 'weekly') {
    const daysOfWeek =
      current?.schedule.kind === 'weekly' && current.schedule.daysOfWeek.length > 0
        ? current.schedule.daysOfWeek
        : (['sun'] as const);
    return {
      v: 1,
      schedule: { kind: 'weekly', daysOfWeek: [...daysOfWeek], startTime, endTime, timeZone },
    };
  }
  return {
    v: 1,
    schedule: { kind: 'daily', startTime, endTime, timeZone },
  };
}

function describeWindowSchedule(window: MaintenanceWindowV1, weekdays: ReturnType<typeof useWeekdayLabels>): string {
  const { schedule } = window;
  const timeRange = `${schedule.startTime}–${schedule.endTime} (${schedule.timeZone})`;
  if (schedule.kind === 'weekly') {
    return `${weekdays.filter(({ day }) => schedule.daysOfWeek.includes(day)).map(({ title }) => title).join(', ')} · ${timeRange}`;
  }
  if (schedule.kind === 'once') {
    return `${schedule.date} · ${timeRange}`;
  }
  return timeRange;
}

/** The days, times and time zone of the window; a draft until it is saved. */
function MaintenanceWindowEditor(props: Readonly<{
  initial: MaintenanceWindowV1;
  testIDPrefix: string;
  onSave: (window: MaintenanceWindowV1) => Promise<boolean>;
  onCancel: () => void;
}>): React.ReactElement {
  const [draft, setDraft] = React.useState(props.initial.schedule);
  const [submitted, setSubmitted] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const prefix = props.testIDPrefix;
  const parsed = MaintenanceWindowV1Schema.safeParse({ v: 1, schedule: draft });
  const invalid = (field: 'startTime' | 'endTime') =>
    submitted && !parsed.success && parsed.error.issues.some((issue) => issue.path.at(-1) === field);
  const save = async () => {
    setSubmitted(true);
    if (!parsed.success || pending) return;
    setPending(true);
    try { await props.onSave(parsed.data); }
    finally { setPending(false); }
  };
  return (
    <>
      {draft.kind === 'once' ? null : (
        <WeekdaysField
          testID={`${prefix}-days`}
          days={draft.kind === 'weekly' ? draft.daysOfWeek : []}
          disabled={pending}
          onChange={(days) => setDraft(({ startTime, endTime, timeZone }) => days.length > 0
            ? { kind: 'weekly', daysOfWeek: days, startTime, endTime, timeZone }
            : { kind: 'daily', startTime, endTime, timeZone })}
        />
      )}
      <LocalTimeField
        testID={`${prefix}-start`}
        title={t('settingsNotifications.quietHours.startTime')}
        value={draft.startTime}
        disabled={pending}
        invalid={invalid('startTime')}
        onChange={(startTime) => setDraft((current) => ({ ...current, startTime }))}
      />
      <LocalTimeField
        testID={`${prefix}-end`}
        title={t('settingsNotifications.quietHours.endTime')}
        value={draft.endTime}
        disabled={pending}
        invalid={invalid('endTime')}
        onChange={(endTime) => setDraft((current) => ({ ...current, endTime }))}
      />
      <Item
        title={t('workflows.triggers.popover.timezone')}
        showChevron={false}
        accessoryLayout="stacked"
        rightElement={(
          <ScheduleTimeZoneField
            testID={`${prefix}-time-zone`}
            value={draft.timeZone}
            onChange={(timeZone) => setDraft((current) => ({ ...current, timeZone }))}
          />
        )}
      />
      <SectionContentRow>
        <View style={styles.actions}>
          <RoundButton testID={`${prefix}-save`} size="small" title={t('common.save')} disabled={pending} onPress={() => { void save(); }} />
          <RoundButton testID={`${prefix}-cancel`} size="small" display="inverted" title={t('common.cancel')} disabled={pending} onPress={props.onCancel} />
        </View>
      </SectionContentRow>
    </>
  );
}

const GRANT_KINDS: readonly MachineMaintenanceJobKindV1[] = Object.freeze([
  'osUpdates',
  'happierUpdates',
  'reboot',
]);

const GRANT_LABEL_KEY: Readonly<Record<MachineMaintenanceJobKindV1, 'machineMaintenance.grantOsUpdates' | 'machineMaintenance.grantHappierUpdates' | 'machineMaintenance.grantReboot'>> = Object.freeze({
  osUpdates: 'machineMaintenance.grantOsUpdates',
  happierUpdates: 'machineMaintenance.grantHappierUpdates',
  reboot: 'machineMaintenance.grantReboot',
});

/**
 * Machine → Security → Maintenance window: reads and updates the Machine's persisted
 * maintenance window and standing update/reboot grants through the canonical
 * `machines.maintenance.get` / `machines.maintenance.set` Home Actions.
 */
export const MachineMaintenanceSection = React.memo(function MachineMaintenanceSection(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    canManage: boolean;
  }>,
) {
  const { binding: credentialBinding } = useServerCredentialAccountScopeBinding(props.serverId);
  const activeLifetime = useActiveServerAccountScopeLifetime();
  const binding =
    credentialBinding ??
    (activeLifetime &&
    areServerProfileIdentifiersEquivalent(activeLifetime.scope.serverId, props.serverId)
      ? activeLifetime
      : null);
  const bindingRef = React.useRef(binding);
  bindingRef.current = binding;
  const scopeServerId = binding?.scope.serverId ?? null;
  const scopeAccountId = binding?.scope.accountId ?? null;
  const targetKey =
    scopeServerId && scopeAccountId
      ? `${scopeServerId}\u0000${scopeAccountId}\u0000${props.machineId}`
      : null;
  const [state, setState] = React.useState<MaintenanceState>(INITIAL_STATE);
  const [editing, setEditing] = React.useState(false);
  const weekdays = useWeekdayLabels();
  const [reloadToken, bumpReload] = React.useReducer((value: number) => value + 1, 0);
  const effectiveState = state.targetKey === targetKey ? state : INITIAL_STATE;
  const latestPolicy = React.useRef<MachineMaintenancePolicyV1 | null>(null);
  latestPolicy.current = effectiveState.policy;
  const lastTargetKeyRef = React.useRef<string | null>(targetKey);
  const saveAbortRef = React.useRef<AbortController | null>(null);
  const readingRef = React.useRef(false);
  const reloadAfterSaveRef = React.useRef(false);

  React.useEffect(() => {
    const targetChanged = lastTargetKeyRef.current !== targetKey;
    lastTargetKeyRef.current = targetKey;
    if (targetChanged) {
      saveAbortRef.current?.abort();
      saveAbortRef.current = null;
      reloadAfterSaveRef.current = false;
    }
    const activeBinding = bindingRef.current;
    if (!activeBinding || !scopeServerId || !scopeAccountId || !targetKey) {
      if (targetChanged) {
        setState(INITIAL_STATE);
      }
      return;
    }
    const controller = new AbortController();
    const retirement = activeBinding.onRetire(() => controller.abort());
    const execute = scopedHomeActionExecutor(activeBinding.scope);
    readingRef.current = true;
    setState((previous) =>
      !targetChanged && previous.targetKey === targetKey
        ? {
            ...previous,
            // A choice made elsewhere is read quietly; the settings on screen stay usable.
            loading: previous.policy === null,
            loadFailed: false,
          }
        : {
            ...INITIAL_STATE,
            targetKey,
          },
    );

    void (async () => {
      try {
        const result = await execute(
          MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
          { machineId: props.machineId },
          {
            surface: 'ui',
            authority: 'present_user',
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted || !activeBinding.isCurrent()) return;
        const parsed = result.ok
          ? MachineMaintenanceGetResultV1Schema.safeParse(result.result)
          : null;
        if (!parsed?.success) {
          setState((previous) =>
            previous.targetKey === targetKey
              ? {
                  ...previous,
                  loading: false,
                  loadFailed: true,
                }
              : previous,
          );
          return;
        }
        setState((previous) => previous.targetKey === targetKey
          ? { ...previous, policy: parsed.data.policy, loading: false, loadFailed: false }
          : previous);
      } catch {
        if (controller.signal.aborted || !activeBinding.isCurrent()) return;
        setState((previous) =>
          previous.targetKey === targetKey
            ? {
                ...previous,
                loading: false,
                loadFailed: true,
              }
            : previous,
        );
      } finally {
        if (!controller.signal.aborted) readingRef.current = false;
      }
    })();

    return () => {
      retirement.dispose();
      controller.abort();
      readingRef.current = false;
    };
  }, [scopeServerId, scopeAccountId, props.machineId, targetKey, reloadToken]);

  React.useEffect(() => {
    if (!scopeServerId || !targetKey) return;
    return subscribeHomeAccountChange((event) => {
      if (!bindingRef.current?.isCurrent()) return;
      if (event.changeKinds && !event.changeKinds.includes('machine')) return;
      if (event.entityIds && !event.entityIds.includes(props.machineId)) return;
      // Re-read after the save so an older GET cannot replace its response.
      if (saveAbortRef.current) {
        reloadAfterSaveRef.current = true;
      } else {
        bumpReload();
      }
    }, { serverIds: [scopeServerId], includeCatchUpPending: 'recovery' });
  }, [scopeServerId, targetKey, props.machineId]);

  React.useEffect(
    () => () => {
      saveAbortRef.current?.abort();
    },
    [],
  );

  const persist = React.useCallback(
    async (edit: Omit<MachineMaintenanceSetInputV1, 'machineId'>): Promise<boolean> => {
      if (!binding || !binding.isCurrent() || !props.canManage || !targetKey) return false;
      saveAbortRef.current?.abort();
      const controller = new AbortController();
      saveAbortRef.current = controller;
      if (readingRef.current) reloadAfterSaveRef.current = true;
      const retirement = binding.onRetire(() => controller.abort());
      const execute = scopedHomeActionExecutor(binding.scope);
      setState((previous) =>
        previous.targetKey === targetKey
          ? { ...previous, saving: true, saveError: null }
          : previous,
      );

      return (async () => {
        try {
          const result = await execute(
            MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
            {
              machineId: props.machineId,
              ...edit,
            },
            {
              surface: 'ui',
              authority: 'present_user',
              signal: controller.signal,
            },
          );
          if (controller.signal.aborted || !binding.isCurrent()) return false;
          const parsed = result.ok
            ? MachineMaintenanceSetResultV1Schema.safeParse(result.result)
            : null;
          if (!parsed?.success) {
            const message = result.ok
              ? t('machineMaintenance.saveFailed')
              : resolveActionExecutionErrorMessage(
                  result,
                  t('machineMaintenance.saveFailed'),
                );
            setState((previous) =>
              previous.targetKey === targetKey
                ? {
                    ...previous,
                    saving: false,
                    saveError: message,
                  }
                : previous,
            );
            return false;
          }
          setState({
            targetKey,
            policy: parsed.data.policy,
            loading: false,
            saving: false,
            loadFailed: false,
            saveError: null,
          });
          return true;
        } catch {
          if (controller.signal.aborted || !binding.isCurrent()) return false;
          setState((previous) =>
            previous.targetKey === targetKey
              ? {
                  ...previous,
                  saving: false,
                  saveError: t('machineMaintenance.saveFailed'),
                }
              : previous,
          );
          return false;
        } finally {
          retirement.dispose();
          if (saveAbortRef.current === controller) {
            saveAbortRef.current = null;
            if (reloadAfterSaveRef.current && !controller.signal.aborted && binding.isCurrent()) {
              reloadAfterSaveRef.current = false;
              bumpReload();
            }
          }
        }
      })();
    },
    [binding, props.canManage, props.machineId, targetKey],
  );

  const handleWindowKind = React.useCallback(
    (choice: WindowKindChoice) => {
      const current = latestPolicy.current;
      if (!current || choice === 'once' || choice === readWindowKind(current.window)) return;
      setEditing(false);
      void persist({ window: buildWindowForChoice(choice, current.window) });
    },
    [persist],
  );

  const handleGrant = React.useCallback(
    (kind: MachineMaintenanceJobKindV1, mode: MachineMaintenancePolicyModeV1) => {
      const current = latestPolicy.current;
      if (!current || current.grants[kind] === mode) return;
      void persist({ grants: { [kind]: mode } });
    },
    [persist],
  );

  const hasOnceWindow = effectiveState.policy?.window?.schedule.kind === 'once';
  const windowOptions = React.useMemo(
    (): ReadonlyArray<SegmentedChoiceOption<WindowKindChoice>> => [
      { id: 'off', label: t('machineMaintenance.windowOff') },
      { id: 'daily', label: t('machineMaintenance.windowDaily') },
      { id: 'weekly', label: t('machineMaintenance.windowWeekly') },
      ...(hasOnceWindow ? [{ id: 'once' as const, label: t('bugReports.composer.frequencySeverity.frequency.once') }] : []),
    ],
    [hasOnceWindow],
  );

  const grantOptions = React.useMemo(
    (): ReadonlyArray<SegmentedChoiceOption<MachineMaintenancePolicyModeV1>> => [
      { id: 'automatic', label: t('machineMaintenance.modeAutomatic') },
      { id: 'ask', label: t('machineMaintenance.modeAsk') },
      { id: 'off', label: t('machineMaintenance.modeOff') },
    ],
    [],
  );

  if (!binding) return null;

  const testID = 'machine-security-maintenance';
  if (!effectiveState.policy) {
    return (
      <ItemGroup
        testID={testID}
        title={t('machineMaintenance.title')}
        description={t('machineMaintenance.description', { machine: props.machineName })}
      >
        <Item
          testID={effectiveState.loadFailed ? `${testID}:retry` : `${testID}:loading`}
          title={t(effectiveState.loadFailed ? 'common.retry' : 'common.loading')}
          showChevron={false}
          onPress={effectiveState.loadFailed ? bumpReload : undefined}
        />
      </ItemGroup>
    );
  }

  const disabled = !props.canManage || effectiveState.loading || effectiveState.saving;
  const windowKind = readWindowKind(effectiveState.policy.window);

  return (
    <ItemGroup
      testID={testID}
      title={t('machineMaintenance.title')}
      description={t('machineMaintenance.description', { machine: props.machineName })}
    >
      <SegmentedChoiceItem
        testID={`${testID}:window-kind`}
        testIDPrefix={`${testID}:window-kind-choice`}
        title={t('machineMaintenance.windowTitle')}
        options={windowOptions}
        value={windowKind}
        disabled={disabled}
        onChange={handleWindowKind}
      />
      {effectiveState.policy.window ? (
        <ExpandableItem
          expanded={editing && !effectiveState.loading && props.canManage}
          onExpandedChange={setEditing}
          header={({ headerProps }) => (
            <Item
              {...headerProps}
              disabled={disabled}
              testID={`${testID}:window-schedule`}
              title={t('machineMaintenance.windowScheduleTitle')}
              subtitle={describeWindowSchedule(effectiveState.policy!.window!, weekdays)}
            />
          )}
        >
          <MaintenanceWindowEditor
            key={targetKey}
            testIDPrefix={`${testID}:window-editor`}
            initial={effectiveState.policy.window}
            onCancel={() => setEditing(false)}
            onSave={async (window) => {
              const saved = await persist({ window });
              if (saved) setEditing(false);
              return saved;
            }}
          />
        </ExpandableItem>
      ) : null}
      {GRANT_KINDS.map((kind) => (
        <SegmentedChoiceItem
          key={kind}
          testID={`${testID}:grant-${kind}`}
          testIDPrefix={`${testID}:grant-${kind}-choice`}
          title={t(GRANT_LABEL_KEY[kind])}
          options={grantOptions}
          value={effectiveState.policy!.grants[kind]}
          disabled={disabled}
          onChange={(mode) => handleGrant(kind, mode)}
        />
      ))}
      {effectiveState.saveError ? (
        <SurfaceStateCard
          testID={`${testID}:save-error`}
          kind="error"
          size="line"
          title={effectiveState.saveError}
        />
      ) : null}
    </ItemGroup>
  );
});

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, alignItems: 'center' },
}));
