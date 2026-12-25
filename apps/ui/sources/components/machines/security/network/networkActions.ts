import type { MachineReachabilityChangeV1, MachineReachabilityPlanV1 } from '@happier-dev/protocol';
import type { MachineHomeRelayTargetV1 } from '@happier-dev/protocol/machines/reachability/actionsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { buildNetworkConfigureInput, buildNetworkInspectInput } from './networkSurface';

type Execute = ReturnType<typeof createFrontDoorActionExecute>;
type Context = Omit<NonNullable<Parameters<Execute>[2]>, 'surface' | 'serverId'>;
type Target = Readonly<{ serverId: string; machineId: string }>;

/** Preserve the public envelope, including pending approval, typed refusal and unknown outcomes. */
export async function inspectMachineNetwork(target: Target, change?: MachineReachabilityChangeV1, context?: Context): Promise<ActionExecuteResult> {
  const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
  return createFrontDoorActionExecute()('machines.reachability.inspect', buildNetworkInspectInput(target, change), {
    ...context, surface: 'ui', serverId: target.serverId,
  });
}

export async function inspectMachineNetworkCurrentPosture(target: Target, context?: Context): Promise<ActionExecuteResult> {
  const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
  return createFrontDoorActionExecute()('machines.reachability.inspect', { ...buildNetworkInspectInput(target), reviewCurrentPosture: true }, {
    ...context, surface: 'ui', serverId: target.serverId,
  });
}

export function buildHomeRelayInspectInput(target: Target, homeRelay: MachineHomeRelayTargetV1) {
  return { ...buildNetworkInspectInput(target), homeRelay };
}

export async function inspectMachineHomeRelay(target: Target, homeRelay: MachineHomeRelayTargetV1, context?: Context): Promise<ActionExecuteResult> {
  const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
  return createFrontDoorActionExecute()('machines.reachability.inspect', buildHomeRelayInspectInput(target, homeRelay), {
    ...context, surface: 'ui', serverId: target.serverId,
  });
}

/** Review, then Apply, is the person's yes to this exact change; only an Ask they saved themselves still asks. */
export async function configureMachineNetwork(serverId: string, plan: MachineReachabilityPlanV1, context?: Context): Promise<ActionExecuteResult> {
  const [{ createFrontDoorActionExecute }, { isActionApprovalSavedAsRequiredForHome }] = await Promise.all([
    import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'), import('@/sync/domains/settings/actionsSettings')]);
  const execute = createFrontDoorActionExecute();
  // Without readable settings the ordinary dispatch answers, with its own reason.
  const asks = await isActionApprovalSavedAsRequiredForHome('machines.reachability.configure', { surface: 'ui' }, serverId,
    { kind: 'machine', machineId: plan.basis.machineId }).catch(() => true);
  return (asks ? execute : execute.confirmed)('machines.reachability.configure', buildNetworkConfigureInput(serverId, plan), {
    ...context, surface: 'ui', serverId,
  });
}
