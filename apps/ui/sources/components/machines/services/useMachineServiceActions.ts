import * as React from 'react';
import { MachineServiceWatchMutationResultV1Schema, type MachineServiceRowV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import { HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { daemonProjectionPluginSectionId } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useMountedClientActionDemand } from '@/components/appShell/plugins/mountedClientActionDemand';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { showMachineTerminalSheet } from '@/components/machines/terminal/MachineTerminalSheet';
import { useServiceCheckPlacement } from './useServiceCheckPlacement';

/** A project-level watch's own Compose members, only when there is a choice to make; one member needs no selector. */
const NO_MEMBERS: readonly string[] = Object.freeze([]);
const HEALTH_SETUP_SECTIONS = [
  daemonProjectionPluginSectionId('actionsById', HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1.pluginId),
  daemonProjectionPluginSectionId('familiesById.pluginUi', HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1.pluginId),
] as const;

type UnwatchOutcome = Readonly<{ kind: 'unwatched' }>
  | Readonly<{ kind: 'conflict' }>
  | Readonly<{ kind: 'failed'; code: string; failure?: ActionExecuteFailure }>;


/**
 * Bound Service entries consume the Machine's admitted role and the row's admitted exec capability (the handle that
 * runs the command decides it); the Actions still own authorization. `members` are the watch's own Compose services,
 * the set the exec owner validates a selection against.
 */
export function useMachineServiceActions(input: Readonly<{
  serverId: string; machineId: string; machineName: string; service: MachineServiceRowV1; offline: boolean; active: boolean;
}>) {
  const execution = useMountedActionExecution(input.serverId);
  const { service } = input;
  const offersCheck = input.active && !input.offline && execution.ready
    && (Boolean(service.watchId) || service.authority === 'infrastructure');
  const { canManage, place } = useServiceCheckPlacement(input.serverId, input.machineId, offersCheck);
  const key = JSON.stringify([input.serverId, input.machineId, service.serviceId, service.generation,
    service.watchId, service.watchRevision]);
  const currentKey = React.useRef(key);
  currentKey.current = key;
  const flight = React.useRef<string | null>(null);
  const [record, setRecord] = React.useState<Readonly<{
    key: string; binding: typeof execution.binding; pending: boolean; outcome: UnwatchOutcome | null;
  }> | null>(null);
  const current = record?.key === key && record.binding === execution.binding ? record : null;
  const enabled = canManage && !input.offline && execution.ready;
  const generation = service.generation;
  const command = enabled && service.capabilities.exec === true && generation !== null;
  const composeServices = service.native?.composeServices;
  const members = composeServices && composeServices.length > 1 ? composeServices : NO_MEMBERS;
  const shell = command && generation !== null ? (member?: string) => showMachineTerminalSheet({
    serverId: input.serverId, machineId: input.machineId, machineName: input.machineName,
    launch: { kind: 'service_shell', serviceId: service.serviceId, expectedGeneration: generation,
      ...(member ? { service: member } : {}) },
  }) : null;
  const watchId = service.watchId;
  const watchRevision = service.watchRevision;
  const placement = offersCheck ? place(service.baseUrl) : null;
  const addCheckRefusal = placement?.kind === 'refused' ? placement.reason : null;
  const canAddCheck = placement?.kind === 'open';
  const healthProjection = useDaemonMergedProjectionInputs({
    serverId: input.serverId, machineId: input.machineId, enabled: canAddCheck,
    accountLifetime: execution.binding, sections: HEALTH_SETUP_SECTIONS,
  });
  const healthUiProjection = healthProjection.phase === 'ready' ? healthProjection.inputs?.pluginUiProjection : null;
  const healthActionSource = React.useMemo(() => canAddCheck && healthUiProjection
    ? { projection: healthUiProjection,
      directMachineAuthority: { machineId: input.machineId, serverId: input.serverId } } : null,
  [canAddCheck, healthUiProjection, input.machineId, input.serverId]);
  useMountedClientActionDemand(execution.binding, healthActionSource);
  const unwatch = enabled && watchId && watchRevision ? async () => {
    if (flight.current === key) return;
    flight.current = key;
    const binding = execution.binding;
    setRecord({ key, binding, pending: true, outcome: null });
    let outcome: UnwatchOutcome;
    try {
      const result = await execution.execute('machines.services.unwatch', {
        serverId: input.serverId, machineId: input.machineId, watchId, expectedRevision: watchRevision,
      }, { confirmed: true });
      if (!result.ok) outcome = { kind: 'failed', code: result.errorCode, failure: result };
      else {
        const parsed = MachineServiceWatchMutationResultV1Schema.safeParse(result.result);
        outcome = !parsed.success ? { kind: 'failed', code: 'action_invalid_output' }
          : parsed.data.kind === 'unavailable' ? { kind: 'failed', code: parsed.data.reason }
            : parsed.data.kind === 'conflict' ? { kind: 'conflict' } : { kind: 'unwatched' };
      }
    } catch (error: unknown) {
      const failure: ActionExecuteFailure = {
        ok: false,
        ...normalizeActionExecutorThrownError(error, 'machines.services.unwatch'),
      };
      outcome = { kind: 'failed', code: failure.errorCode, failure };
    } finally {
      if (flight.current === key) flight.current = null;
    }
    if (currentKey.current === key && execution.isCurrent()) setRecord({ key, binding, pending: false, outcome });
  } : null;
  const addCheck = canAddCheck && healthProjection.phase !== 'idle' && healthProjection.phase !== 'loading' && execution.binding ? async () => {
    const binding = execution.binding;
    if (!binding?.isCurrent()) return;
    const outcome = await execution.executeForPresentation(ACTION_INVOKE_ACTION_ID_V1, {
      action: HEALTH_CHECK_SETUP_OPEN_ACTION_REF_V1,
      input: {
        subject: { kind: 'machineService', machineId: input.machineId, serviceId: service.serviceId },
        ...(placement.monitoringMachineId ? { monitoringMachineId: placement.monitoringMachineId } : {}),
        newSourceSetup: true,
      },
    }, { externalActionTarget: { kind: 'machine', machineId: input.machineId } });
    if (outcome && !outcome.ok && currentKey.current === key && execution.isCurrent()) {
      setRecord({
        key,
        binding,
        pending: false,
        outcome: { kind: 'failed', code: outcome.errorCode, failure: outcome },
      });
    }
  } : null;
  return { command, members, shell, unwatch, addCheck, addCheckRefusal, checkPlacement: placement, pending: current?.pending ?? false, outcome: current?.outcome ?? null };
}
