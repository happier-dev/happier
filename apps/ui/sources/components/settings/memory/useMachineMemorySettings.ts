import * as React from 'react';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import {
  DEFAULT_MEMORY_SETTINGS,
  MemorySettingsV1Schema,
  type MemoryHintRunnerPatchRequestV1,
  type MemorySettingsV1,
} from '@happier-dev/protocol/memory/memorySettings';
import type { MemoryStatusV1 } from '@happier-dev/protocol/memory/memoryStatus';

import { fetchDaemonMemorySettings } from '@/sync/domains/memory/fetchDaemonMemorySettings';
import { fetchDaemonMemoryStatus } from '@/sync/domains/memory/fetchDaemonMemoryStatus';
import type { ArchivedMemoryStatusRequestState } from '@/sync/domains/memory/resolveArchivedMemoryEligibilityControl';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import {
  useMachineAdministrationTargetSelection,
  type FreshMachineAdministrationExecutionTargetV1,
} from '@/sync/domains/machines/administration/useTargetSelection';
import { isMachineAdministrationExecutionTargetCurrent } from '@/sync/domains/machines/administration/operationCurrentness';

/**
 * Whether the managed machine's memory settings can be shown and changed. Every memory setting
 * lives on the machine, so without a reachable, current daemon the page says why instead of
 * presenting defaults as the machine's settings.
 */
export type MachineMemorySettingsAccess =
  | 'noMachine'
  | 'pending'
  | 'ready'
  | 'updateRequired'
  | 'unreachable';

export type MachineMemorySettingsWriter = (update: (current: MemorySettingsV1) => MemorySettingsV1) => Promise<boolean>;

/** The outcome of the last settled settings read, for the machine it was read from. */
type SettledMachineRead = Readonly<{
  targetKey: string;
  access: 'ready' | 'updateRequired' | 'unreachable';
}>;

function resolveExecutionTargetKey(
  target: FreshMachineAdministrationExecutionTargetV1 | null,
): string | null {
  return target
    ? [
        target.target.serverIdentityId,
        target.target.machineId,
        target.serverId,
      ].join('\u0000')
    : null;
}

/**
 * The one reader and writer of a machine's `MemorySettingsV1` for settings pages (Memory, Search).
 * Both pages manage the same machine-local settings, so they share the machine choice as well.
 */
export function useMachineMemorySettings(
  options: Readonly<{ enabled: boolean }>,
) {
  const presented = useLayoutPresentationActive();
  const enabled = options.enabled && presented;
  const administrationTargetSelection = useMachineAdministrationTargetSelection(
    MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.memory,
    { machines: 'own' },
  );
  const { resolveExecutionTarget } = administrationTargetSelection;
  const executionTarget = resolveExecutionTarget();
  const executionTargetKey = resolveExecutionTargetKey(executionTarget);
  const hasExecutionTarget = executionTarget !== null;
  const action = useMountedActionExecution(enabled ? executionTarget?.serverId : null);
  const { executeForPresentation } = action;
  const isExecutionTargetCurrent = React.useCallback(
    (target: FreshMachineAdministrationExecutionTargetV1) => {
      return isMachineAdministrationExecutionTargetCurrent({
        expectedTarget: target,
        resolveCurrentTarget: resolveExecutionTarget,
      });
    },
    [resolveExecutionTarget],
  );

  const [settings, setSettings] = React.useState<MemorySettingsV1>(
    () => DEFAULT_MEMORY_SETTINGS,
  );
  // Settings are writable only after a read settled for the machine being managed. Until then the
  // page holds defaults (or another machine's values), and a write would post them over the machine.
  const [settledRead, setSettledRead] =
    React.useState<SettledMachineRead | null>(null);
  const settledReadRef = React.useRef<SettledMachineRead | null>(null);
  const settleRead = React.useCallback((next: SettledMachineRead | null) => {
    settledReadRef.current = next;
    setSettledRead(next);
  }, []);
  const [memoryStatus, setMemoryStatus] = React.useState<MemoryStatusV1 | null>(
    null,
  );
  const [memoryStatusRequestState, setMemoryStatusRequestState] =
    React.useState<ArchivedMemoryStatusRequestState>('unresolved');
  const [loading, setLoading] = React.useState(false);
  const scopeController = React.useRef<AbortController | null>(null);
  const readController = React.useRef<AbortController | null>(null);
  const pendingWrite = React.useRef<Promise<unknown>>(Promise.resolve());
  React.useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    scopeController.current = controller;
    return () => {
      controller.abort();
      readController.current?.abort();
      readController.current = null;
      if (scopeController.current === controller) scopeController.current = null;
    };
  }, [enabled, executionTargetKey]);

  const refreshStatus = React.useCallback(
    async (target: FreshMachineAdministrationExecutionTargetV1) => {
      const signal = scopeController.current?.signal;
      if (!signal || signal.aborted) return;
      setMemoryStatusRequestState('loading');
      const statusResult = await fetchDaemonMemoryStatus({
        machineId: target.machine.id,
        serverId: target.serverId,
        signal,
      })
        .then((status) => ({ status, requestState: 'resolved' as const }))
        .catch(() => ({ status: null, requestState: 'unreachable' as const }));
      if (signal.aborted || !isExecutionTargetCurrent(target)) return;
      setMemoryStatus(statusResult.status);
      setMemoryStatusRequestState(statusResult.requestState);
    },
    [isExecutionTargetCurrent],
  );

  const fetchSettings = React.useCallback(async () => {
    if (!enabled) return;
    if (!scopeController.current || scopeController.current.signal.aborted) return;
    const target = resolveExecutionTarget();
    if (!target) return;
    readController.current?.abort();
    const controller = new AbortController();
    readController.current = controller;
    setLoading(true);
    settleRead(null);
    setMemoryStatus(null);
    setMemoryStatusRequestState('loading');
    try {
      const [settingsResult, statusResult] = await Promise.all([
        fetchDaemonMemorySettings({
          machineId: target.machine.id,
          serverId: target.serverId,
          signal: controller.signal,
        })
          .then((result) => ({ result, unreachable: false as const }))
          .catch(() => ({ result: null, unreachable: true as const })),
        fetchDaemonMemoryStatus({
          machineId: target.machine.id,
          serverId: target.serverId,
          signal: controller.signal,
        })
          .then((status) => ({ status, requestState: 'resolved' as const }))
          .catch(() => ({
            status: null,
            requestState: 'unreachable' as const,
          })),
      ]);
      if (controller.signal.aborted || !isExecutionTargetCurrent(target)) return;
      const targetKey = resolveExecutionTargetKey(target)!;
      if (settingsResult.result) {
        setSettings(settingsResult.result.settings);
        settleRead({
          targetKey,
          access: settingsResult.result.supported ? 'ready' : 'updateRequired',
        });
      } else {
        settleRead({ targetKey, access: 'unreachable' });
      }
      setMemoryStatus(statusResult.status);
      setMemoryStatusRequestState(statusResult.requestState);
    } finally {
      if (readController.current === controller) {
        readController.current = null;
        if (isExecutionTargetCurrent(target)) setLoading(false);
      }
    }
  }, [
    resolveExecutionTarget,
    enabled,
    isExecutionTargetCurrent,
    settleRead,
  ]);

  React.useEffect(() => {
    if (!enabled) { setLoading(false); return; }
    if (!hasExecutionTarget) {
      setSettings(DEFAULT_MEMORY_SETTINGS);
      settleRead(null);
      setMemoryStatus(null);
      setMemoryStatusRequestState('unresolved');
      setLoading(false);
      return;
    }
    void fetchSettings();
  }, [
    enabled,
    executionTargetKey,
    fetchSettings,
    hasExecutionTarget,
    settleRead,
  ]);

  /** The managed machine, only once its settings were read from it and may be written back. */
  const resolveWritableTarget =
    React.useCallback((): FreshMachineAdministrationExecutionTargetV1 | null => {
      if (!enabled) return null;
      const target = resolveExecutionTarget();
      if (!target) return null;
      const read = settledReadRef.current;
      return read?.targetKey === resolveExecutionTargetKey(target) &&
        read.access === 'ready'
        ? target
        : null;
    }, [resolveExecutionTarget, enabled]);

  const saveSettings = React.useCallback(async (
    target: FreshMachineAdministrationExecutionTargetV1,
    signal: AbortSignal,
    request: Readonly<{ settings: MemorySettingsV1 }> | MemoryHintRunnerPatchRequestV1,
  ) => {
    const isCurrent = () => !signal.aborted && isExecutionTargetCurrent(target);
    const presentFailure = (failure: unknown) => {
      if (readActionErrorCodeV1(failure) === RPC_ERROR_CODES.METHOD_NOT_FOUND) {
        settleRead({ targetKey: resolveExecutionTargetKey(target)!, access: 'updateRequired' });
      } else {
        presentSettingWriteFailure(failure, 'search.settings.set');
      }
    };
    try {
      const result = await executeForPresentation('search.settings.set', { machineId: target.machine.id, ...request }, { signal });
      if (!result || !isCurrent()) return false;
      if (!result.ok) {
        presentFailure(result);
        return false;
      }
      setSettings(MemorySettingsV1Schema.parse(result.result));
      return true;
    } catch (error) {
      if (isCurrent()) presentFailure(error);
      return false;
    }
  }, [executeForPresentation, isExecutionTargetCurrent, settleRead]);

  const writeSettings = React.useCallback<MachineMemorySettingsWriter>(
    async (update) => {
      const target = resolveWritableTarget();
      const signal = scopeController.current?.signal;
      if (!target || !signal || signal.aborted) return false;
      const isCurrent = () => !signal.aborted && isExecutionTargetCurrent(target);
      const request = { machineId: target.machine.id, serverId: target.serverId, signal };
      // Each edit reads after the preceding edit has settled on this screen.
      const write = pendingWrite.current.then(async () => {
        if (!isCurrent()) return false;
        try {
          const current = await fetchDaemonMemorySettings(request);
          if (!isCurrent()) return false;
          if (!current.supported) {
            settleRead({ targetKey: resolveExecutionTargetKey(target)!, access: 'updateRequired' });
            return false;
          }
          const next = update(current.settings);
          if (next === current.settings) return false;
          const saved = await saveSettings(target, signal, { settings: next });
          if (!saved || !isCurrent()) return false;
          await refreshStatus(target);
          return isCurrent();
        } catch (error) {
          if (isCurrent()) presentSettingWriteFailure(error, 'search.settings.set');
          return false;
        }
      });
      pendingWrite.current = write;
      return write;
    },
    [
      isExecutionTargetCurrent,
      refreshStatus,
      resolveWritableTarget,
      saveSettings,
      settleRead,
    ],
  );

  const writeHintRunner = React.useCallback(async (
    summarizerRunner: MemorySettingsV1['hints']['summarizerRunner'],
  ) => {
    const target = resolveWritableTarget();
    const signal = scopeController.current?.signal;
    if (!target || !signal || signal.aborted) return;
    await saveSettings(target, signal, {
      patch: { hints: { summarizerRunner: summarizerRunner === undefined ? 'inherit' : summarizerRunner } },
    });
  }, [resolveWritableTarget, saveSettings]);

  const access: MachineMemorySettingsAccess = !hasExecutionTarget
    ? 'noMachine'
    : settledRead?.targetKey === executionTargetKey
      ? settledRead.access
      : 'pending';

  return {
    administrationTargetSelection,
    executionTarget,
    access,
    loading,
    settings,
    memoryStatus,
    memoryStatusRequestState,
    fetchSettings,
    writeSettings,
    writeHintRunner,
    action,
    resolveWritableTarget,
    refreshStatus,
  };
}
