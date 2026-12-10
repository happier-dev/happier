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

/** The shared Action owner decides policy and progress for the exact reviewed change. */
export async function configureMachineNetwork(serverId: string, plan: MachineReachabilityPlanV1, context?: Context): Promise<ActionExecuteResult> {
  const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
  return createFrontDoorActionExecute()('machines.reachability.configure', buildNetworkConfigureInput(serverId, plan), {
    ...context, surface: 'ui', serverId,
  });
}
