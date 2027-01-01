import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { enrollBrokerMachineRepairPermission, withdrawBrokerMachineRepairPermission } from '@/sync/api/machines/brokerMachineRepairSetup';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierValidationMessage } from '@happier-dev/plugin-ui/presentation';
import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { MachineRepairRefusalV1Schema, MachineRepairStateV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import {
  DEFAULT_MACHINE_MAINTENANCE_MODE_V1,
  MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
  MachineMaintenanceGetResultV1Schema,
  MachineMaintenanceSetResultV1Schema,
  MaintenanceWindowV1Schema,
  type MachineMaintenanceJobKindV1,
  type MachineMaintenancePolicyModeV1,
  type MachineMaintenancePolicyV1,
  type MachineMaintenanceSetInputV1,
  evaluateMaintenanceWindowV1,
  type MaintenanceWindowV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';

import { readMachineRepairFailureCode } from '@/components/machines/repair/useMachineRepair';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { LocalDateTimeEditor } from '@/components/ui/dateTime/LocalDateTimeEditor';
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
import { t, type TranslationKey } from '@/text';
import { formatCalendarDate, readDeviceTimeZone } from '@/utils/datetime/cachedIntlFormatters';

type WindowKindChoice = 'off' | MaintenanceWindowV1['schedule']['kind'];

type MaintenanceState = Readonly<{
  targetKey: string | null;
  policy: MachineMaintenancePolicyV1 | null;
  repair: ReturnType<typeof MachineRepairStateV1Schema.parse> | null;
  loading: boolean;
  saving: boolean;
  loadFailed: boolean;
  saveError: string | null;
}>;

const INITIAL_STATE: MaintenanceState = Object.freeze({
  targetKey: null,
  policy: null,
  repair: null,
  loading: true,
  saving: false,
  loadFailed: false,
  saveError: null,
});

function supportsServiceRestartGrant(repair: MaintenanceState['repair']): boolean {
  return repair?.state === 'ready';
}

const DEFAULT_START_TIME = '02:00';
const DEFAULT_END_TIME = '04:00';

function readWindowKind(window: MaintenanceWindowV1 | null): WindowKindChoice {
  return window?.schedule.kind ?? 'off';
}

/** The next day this window can still start on, by the clock of its own time zone. */
function readNextStartDate(schedule: Readonly<{ startTime: string; endTime: string; timeZone: string }>): string {
  const { localDate, localTime } = evaluateMaintenanceWindowV1({ v: 1, schedule: { kind: 'daily', ...schedule } }, Date.now());
  if (localTime < schedule.startTime) return localDate;
  const next = new Date(`${localDate}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** Whether a one-time window is over, by the clock of its own time zone. One that is running isn't. */
function hasOncePassed(window: MaintenanceWindowV1): boolean {
  const { schedule } = window;
  if (schedule.kind !== 'once') return false;
  const now = evaluateMaintenanceWindowV1(window, Date.now());
  return !now.inWindow && `${now.localDate} ${now.localTime}` >= `${schedule.date} ${schedule.startTime}`;
}

function buildWindowForChoice(
  choice: WindowKindChoice,
  current: MaintenanceWindowV1 | null,
): MaintenanceWindowV1 | null {
  if (choice === 'off') return null;
  const startTime = current?.schedule.startTime ?? DEFAULT_START_TIME;
  const endTime = current?.schedule.endTime ?? DEFAULT_END_TIME;
  const timeZone = current?.schedule.timeZone ?? readDeviceTimeZone() ?? 'UTC';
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
  if (choice === 'once') {
    return { v: 1, schedule: { kind: 'once', date: readNextStartDate({ startTime, endTime, timeZone }), startTime, endTime, timeZone } };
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
    return `${formatCalendarDate(new Date(`${schedule.date}T12:00:00`))} · ${timeRange}`;
  }
  return timeRange;
}

/** The day or days, times and time zone of the window; a draft until it is saved. */
function MaintenanceWindowEditor(props: Readonly<{
  initial: MaintenanceWindowV1;
  testIDPrefix: string;
  onSave: (window: MaintenanceWindowV1) => Promise<boolean>;
  onCancel: () => void;
}>): React.ReactElement {
  const [draft, setDraft] = React.useState(props.initial.schedule);
  const [submitted, setSubmitted] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const { theme } = useUnistyles();
  const fieldTheme = usePluginUiTheme(theme);
  const prefix = props.testIDPrefix;
  const parsed = MaintenanceWindowV1Schema.safeParse({ v: 1, schedule: draft });
  const invalid = (field: 'date' | 'startTime' | 'endTime') =>
    submitted && !parsed.success && parsed.error.issues.some((issue) => issue.path.at(-1) === field);
  const passed = parsed.success && hasOncePassed(parsed.data);
  const save = async () => {
    setSubmitted(true);
    if (!parsed.success || pending || hasOncePassed(parsed.data)) return;
    setPending(true);
    try { await props.onSave(parsed.data); }
    finally { setPending(false); }
  };
  return (
    <>
      {draft.kind === 'once' ? (
        <SectionContentRow>
          <View style={styles.date}>
            <LocalDateTimeEditor
              parts="date"
              testIDPrefix={`${prefix}-once`}
              value={{ date: draft.date, time: draft.startTime }}
              disabled={pending}
              labels={{
                date: t('sessionsList.reminders.dateLabel'),
                time: t('sessionsList.reminders.timeLabel'),
                pastInstant: t('sessionsList.reminders.futureTimeRequired'),
              }}
              onChange={({ date }) => setDraft((current) => current.kind === 'once' ? { ...current, date } : current)}
            />
            {passed || invalid('date') ? (
              <HappierValidationMessage
                testID={`${prefix}-once-past`}
                message={t('sessionsList.reminders.futureTimeRequired')}
                theme={fieldTheme}
                accessibilityLiveRegion="polite"
              />
            ) : null}
          </View>
        </SectionContentRow>
      ) : (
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

const GRANT_LABEL_KEY = {
  osUpdates: 'machineMaintenance.grantOsUpdates',
  happierUpdates: 'machineMaintenance.grantHappierUpdates',
  serviceRestart: 'machineMaintenance.grantServiceRestart',
  reboot: 'machineMaintenance.grantReboot',
} as const satisfies Record<MachineMaintenanceJobKindV1, Extract<TranslationKey, `machineMaintenance.grant${string}`>>;

const GRANT_KINDS = Object.keys(GRANT_LABEL_KEY) as MachineMaintenanceJobKindV1[];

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
  // "Once" needs a date the person chose, so it is only a proposal in the editor until they save it.
  const [onceProposal, setOnceProposal] = React.useState<Readonly<{ targetKey: string | null; window: MaintenanceWindowV1 | null }> | null>(null);
  const proposedOnce = onceProposal?.targetKey === targetKey ? onceProposal.window : null;
  const weekdays = useWeekdayLabels();
  const [reloadToken, bumpReload] = React.useReducer((value: number) => value + 1, 0);
  const effectiveState = state.targetKey === targetKey ? state : INITIAL_STATE;
  const serviceRestartGrantAvailable = supportsServiceRestartGrant(effectiveState.repair);
  const brokerRepair = effectiveState.repair?.broker;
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
        const context = { surface: 'ui', authority: 'present_user', signal: controller.signal } as const;
        let repair: MaintenanceState['repair'] = null;
        if (props.canManage) {
          const repairResult = await execute(MACHINE_REPAIR_ACTION_IDS_V1.get, { machineId: props.machineId }, context);
          if (controller.signal.aborted || !activeBinding.isCurrent()) return;
          if (repairResult.ok) {
            repair = MachineRepairStateV1Schema.parse(repairResult.result);
          } else {
            const code = readMachineRepairFailureCode(repairResult);
            if (!MachineRepairRefusalV1Schema.safeParse({ ok: false, error: code }).success) throw repairResult;
          }
        }

        const result = await execute(
          MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
          { machineId: props.machineId, ...(supportsServiceRestartGrant(repair) ? { includeServiceRestart: true } : {}) },
          context,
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
                  repair,
                  loading: false,
                  loadFailed: true,
                }
              : previous,
          );
          return;
        }
        setState((previous) => previous.targetKey === targetKey
          ? { ...previous, policy: parsed.data.policy, repair, loading: false, loadFailed: false }
          : previous);
      } catch {
        if (controller.signal.aborted || !activeBinding.isCurrent()) return;
        setState((previous) =>
          previous.targetKey === targetKey
            ? {
                ...previous,
                policy: null,
                repair: null,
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
  }, [scopeServerId, scopeAccountId, props.machineId, props.canManage, targetKey, reloadToken]);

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
          const policy = latestPolicy.current;
          const previous = policy?.repairPermission;
          const restartMode = edit.grants?.serviceRestart ?? policy?.grants.serviceRestart;
          let repairPermission: MachineMaintenanceSetInputV1['repairPermission'];
          if (brokerRepair?.target && (edit.grants?.serviceRestart !== undefined || edit.window !== undefined)) {
            const window = edit.window === undefined ? policy?.window ?? null : edit.window;
            if (restartMode === 'automatic' && window) {
              repairPermission = await enrollBrokerMachineRepairPermission(binding.scope, {
                machineId: props.machineId, installationId: brokerRepair.installationId, target: brokerRepair.target,
                window, previous,
              }, controller.signal);
            } else if (previous) {
              repairPermission = null;
            }
          }
          const result = await execute(
            MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
            {
              machineId: props.machineId,
              ...(serviceRestartGrantAvailable ? { includeServiceRestart: true } : {}),
              ...edit,
              ...(repairPermission !== undefined ? { repairPermission } : {}),
            },
            {
              surface: 'ui',
              authority: 'present_user',
              signal: controller.signal,
            },
          );
          // The choice also holds on a device that can't sign, or while the private service is away.
          if (result.ok && previous && repairPermission === null) {
            void withdrawBrokerMachineRepairPermission(binding.scope, previous, new AbortController().signal).catch(() => {});
          }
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
          setState((previous) => previous.targetKey === targetKey
            ? { ...previous, policy: parsed.data.policy, loading: false, saving: false, loadFailed: false, saveError: null }
            : previous);
          return true;
        } catch (error) {
          if (controller.signal.aborted || !binding.isCurrent()) return false;
          const result = normalizeActionExecutorThrownError(error, MACHINE_MAINTENANCE_SET_ACTION_ID_V1);
          setState((previous) =>
            previous.targetKey === targetKey
              ? {
                  ...previous,
                  saving: false,
                  saveError: resolveActionExecutionErrorMessage({ ok: false, ...result }, t('machineMaintenance.saveFailed')),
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
    [binding, brokerRepair, props.canManage, props.machineId, serviceRestartGrantAvailable, targetKey],
  );

  const closeEditor = React.useCallback(() => {
    setEditing(false);
    setOnceProposal(null);
  }, []);

  const handleWindowKind = React.useCallback(
    (kind: WindowKindChoice) => {
      const current = latestPolicy.current;
      if (!current) return;
      const saved = kind === readWindowKind(current.window);
      if (saved && !proposedOnce) return;
      if (kind === 'once' && !saved) {
        setOnceProposal({ targetKey, window: buildWindowForChoice(kind, current.window) });
        setEditing(true);
        return;
      }
      closeEditor();
      if (!saved) void persist({ window: buildWindowForChoice(kind, current.window) });
    },
    [closeEditor, persist, proposedOnce, targetKey],
  );

  const handleGrant = React.useCallback(
    (kind: MachineMaintenanceJobKindV1, mode: MachineMaintenancePolicyModeV1) => {
      const current = latestPolicy.current;
      if (!current || (current.grants[kind] ?? DEFAULT_MACHINE_MAINTENANCE_MODE_V1) === mode) return;
      void persist({ grants: { [kind]: mode } });
    },
    [persist],
  );

  const windowOptions = React.useMemo(
    (): ReadonlyArray<SegmentedChoiceOption<WindowKindChoice>> => [
      { id: 'off', label: t('machineMaintenance.windowOff') },
      { id: 'daily', label: t('machineMaintenance.windowDaily') },
      { id: 'weekly', label: t('machineMaintenance.windowWeekly') },
      { id: 'once', label: t('bugReports.composer.frequencySeverity.frequency.once') },
    ],
    [],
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
  const savedWindow = effectiveState.policy.window;
  const editedWindow = proposedOnce ?? savedWindow;
  const editorOpen = editing && !effectiveState.loading && props.canManage;
  const savedSchedule = savedWindow ? describeWindowSchedule(savedWindow, weekdays) : t('machineMaintenance.windowOff');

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
        value={readWindowKind(editedWindow)}
        disabled={disabled}
        onChange={handleWindowKind}
      />
      {editedWindow ? (
        <ExpandableItem
          expanded={editorOpen}
          onExpandedChange={(expanded) => expanded ? setEditing(true) : closeEditor()}
          header={({ headerProps }) => (
            <Item
              {...headerProps}
              disabled={disabled}
              testID={`${testID}:window-schedule`}
              title={t('machineMaintenance.windowScheduleTitle')}
              // What is in force, also while another window is only proposed: beside the fields of a draft it says so.
              subtitle={editorOpen ? t('machineMaintenance.windowInEffect', { schedule: savedSchedule }) : savedSchedule}
            />
          )}
        >
          <MaintenanceWindowEditor
            // Each opening starts from the window itself, also while the last editor is still closing.
            key={`${targetKey}:${proposedOnce ? 'proposal' : editing ? 'saved' : 'closed'}`}
            testIDPrefix={`${testID}:window-editor`}
            initial={editedWindow}
            onCancel={closeEditor}
            onSave={async (window) => {
              const saved = await persist({ window });
              if (saved) closeEditor();
              return saved;
            }}
          />
        </ExpandableItem>
      ) : null}
      {GRANT_KINDS.filter((kind) => kind !== 'serviceRestart' || serviceRestartGrantAvailable).map((kind) => (
        <SegmentedChoiceItem
          key={kind}
          testID={`${testID}:grant-${kind}`}
          testIDPrefix={`${testID}:grant-${kind}-choice`}
          title={t(GRANT_LABEL_KEY[kind])}
          options={grantOptions}
          value={effectiveState.policy!.grants[kind] ?? DEFAULT_MACHINE_MAINTENANCE_MODE_V1}
          disabled={disabled}
          onChange={(mode) => handleGrant(kind, mode)}
        />
      ))}
      {effectiveState.repair?.state === 'authentication_failed' ? (
        <SurfaceStateCard
          testID={`${testID}:repair-authentication-failed`}
          kind="error"
          size="line"
          title={t('machineMaintenance.repairAuthenticationFailed')}
        />
      ) : null}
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
  date: { gap: theme.space.s4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, alignItems: 'center' },
}));
