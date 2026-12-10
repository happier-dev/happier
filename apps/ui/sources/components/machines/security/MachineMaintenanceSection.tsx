import * as React from 'react';
import {
  MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
  MachineMaintenanceGetResultV1Schema,
  MachineMaintenanceSetResultV1Schema,
  type MachineMaintenanceGrantsV1,
  type MachineMaintenanceJobKindV1,
  type MachineMaintenancePolicyModeV1,
  type MachineMaintenancePolicyV1,
  type MaintenanceWindowV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import {
  SegmentedChoiceItem,
  type SegmentedChoiceOption,
} from '@/components/ui/lists/SegmentedChoiceItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

type WindowKindChoice = 'off' | 'daily' | 'weekly';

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
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved && resolved.trim().length > 0) return resolved;
  } catch {
    // Fall back to UTC when runtime Intl does not expose a time zone.
  }
  return 'UTC';
}

function readWindowKind(window: MaintenanceWindowV1 | null): WindowKindChoice {
  if (!window) return 'off';
  return window.schedule.kind === 'weekly' ? 'weekly' : 'daily';
}

function buildWindowForChoice(
  choice: WindowKindChoice,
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

function describeWindowSchedule(window: MaintenanceWindowV1): string {
  const { schedule } = window;
  const timeRange = `${schedule.startTime}–${schedule.endTime} (${schedule.timeZone})`;
  if (schedule.kind === 'weekly') {
    return `${schedule.daysOfWeek.join(', ')} · ${timeRange}`;
  }
  if (schedule.kind === 'once') {
    return `${schedule.date} · ${timeRange}`;
  }
  return timeRange;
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
  const [reloadToken, bumpReload] = React.useReducer((value: number) => value + 1, 0);
  const effectiveState = state.targetKey === targetKey ? state : INITIAL_STATE;
  const latestPolicy = React.useRef<MachineMaintenancePolicyV1 | null>(null);
  latestPolicy.current = effectiveState.policy;
  const lastTargetKeyRef = React.useRef<string | null>(targetKey);
  const saveAbortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    const targetChanged = lastTargetKeyRef.current !== targetKey;
    lastTargetKeyRef.current = targetKey;
    if (targetChanged) {
      saveAbortRef.current?.abort();
      saveAbortRef.current = null;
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
    setState((previous) =>
      !targetChanged && previous.targetKey === targetKey
        ? {
            ...previous,
            loading: true,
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
        setState({
          targetKey,
          policy: parsed.data.policy,
          loading: false,
          saving: false,
          loadFailed: false,
          saveError: null,
        });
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
      }
    })();

    return () => {
      retirement.dispose();
      controller.abort();
    };
  }, [scopeServerId, scopeAccountId, props.machineId, targetKey, reloadToken]);

  React.useEffect(
    () => () => {
      saveAbortRef.current?.abort();
    },
    [],
  );

  const persist = React.useCallback(
    (nextWindow: MaintenanceWindowV1 | null, nextGrants: MachineMaintenanceGrantsV1) => {
      if (!binding || !binding.isCurrent() || !props.canManage || !targetKey) return;
      saveAbortRef.current?.abort();
      const controller = new AbortController();
      saveAbortRef.current = controller;
      const retirement = binding.onRetire(() => controller.abort());
      const execute = scopedHomeActionExecutor(binding.scope);
      setState((previous) =>
        previous.targetKey === targetKey
          ? { ...previous, saving: true, saveError: null }
          : previous,
      );

      void (async () => {
        try {
          const result = await execute(
            MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
            {
              machineId: props.machineId,
              window: nextWindow,
              grants: nextGrants,
            },
            {
              surface: 'ui',
              authority: 'present_user',
              signal: controller.signal,
            },
          );
          if (controller.signal.aborted || !binding.isCurrent()) return;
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
            return;
          }
          setState({
            targetKey,
            policy: parsed.data.policy,
            loading: false,
            saving: false,
            loadFailed: false,
            saveError: null,
          });
        } catch {
          if (controller.signal.aborted || !binding.isCurrent()) return;
          setState((previous) =>
            previous.targetKey === targetKey
              ? {
                  ...previous,
                  saving: false,
                  saveError: t('machineMaintenance.saveFailed'),
                }
              : previous,
          );
        } finally {
          retirement.dispose();
          if (saveAbortRef.current === controller) {
            saveAbortRef.current = null;
          }
        }
      })();
    },
    [binding, props.canManage, props.machineId, targetKey],
  );

  const handleWindowKind = React.useCallback(
    (choice: WindowKindChoice) => {
      const current = latestPolicy.current;
      if (!current || choice === readWindowKind(current.window)) return;
      persist(buildWindowForChoice(choice, current.window), current.grants);
    },
    [persist],
  );

  const handleGrant = React.useCallback(
    (kind: MachineMaintenanceJobKindV1, mode: MachineMaintenancePolicyModeV1) => {
      const current = latestPolicy.current;
      if (!current || current.grants[kind] === mode) return;
      persist(current.window, { ...current.grants, [kind]: mode });
    },
    [persist],
  );

  const windowOptions = React.useMemo(
    (): ReadonlyArray<SegmentedChoiceOption<WindowKindChoice>> => [
      { id: 'off', label: t('machineMaintenance.windowOff') },
      { id: 'daily', label: t('machineMaintenance.windowDaily') },
      { id: 'weekly', label: t('machineMaintenance.windowWeekly') },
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
        <Item
          testID={`${testID}:window-schedule`}
          title={t('machineMaintenance.windowScheduleTitle')}
          subtitle={describeWindowSchedule(effectiveState.policy.window)}
          showChevron={false}
        />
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
