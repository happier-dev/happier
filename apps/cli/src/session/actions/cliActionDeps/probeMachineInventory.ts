import type { ActionExecutorContext, ActionExecutorDeps, BackendTargetRefV2 } from '@happier-dev/protocol';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildBackendTargetKeyV2, convertBackendTargetRefV2ToV1 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readCapabilityInvokeFailure } from '@happier-dev/protocol/capabilities';
import { NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1, type NativeInventoryCapabilityProbeV1 } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { z } from 'zod/mini';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import type { createCliActionInventoryDeps } from './createCliActionInventoryDeps';
import { projectObservedNativeModelCatalog } from '@/providers/modelManagement/nativeModelObservation';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { resolveModelProbeRuntimeTarget } from '@/capabilities/probes/resolveModelProbeRuntimeTarget';


/** The selected Machine owns native inventory. */
export function createMachineInventoryProbe(params: Pick<Parameters<typeof createCliActionInventoryDeps>[0], 'callMachineAction' | 'serverId' | 'localMachineId'>) {
  return async <T extends { agentId?: string; source?: 'static' | 'dynamic' | 'unavailable'; runtimeDescriptorV1Accepted?: boolean }>(input: Readonly<{
    args: Parameters<NonNullable<ActionExecutorDeps['agentsModelsList']>>[0];
    context?: ActionExecutorContext;
    agentId: string;
    backendTarget: BackendTargetRefV2 | null;
    method: NativeInventoryCapabilityProbeV1;
    schema: z.ZodMiniType<T>;
  }>): Promise<T | ActionExecuteFailure | null> => {
    if (!input.args.machineId) return null;
    const { transportTimeoutMs, ...probe } = input.args.probe ?? {};
    const modelTarget = input.method === 'probeModels' ? resolveModelProbeRuntimeTarget(input.agentId, probe) : null;
    if (modelTarget?.kind === 'invalid') {
      return { ok: false, errorCode: 'invalid_params', error: modelTarget.message };
    }
    const cloud = modelTarget?.kind === 'cloud' ? modelTarget : null;
    const callMachineAction = params.callMachineAction;
    if (!cloud && !callMachineAction) return null;
    const signal = input.args.signal ?? input.context?.signal;
    const failed = (error: unknown): ActionExecuteFailure => {
      const failure = readCapabilityInvokeFailure(error);
      const errorCode = failure?.errorCode ?? 'agent_inventory_probe_failed';
      return { ok: false, errorCode, error: errorCode,
        ...(failure?.retryable === undefined && !failure?.failureCause ? {} : { details: {
          ...(failure?.retryable === undefined ? {} : { retryable: failure.retryable }),
          ...(failure?.failureCause ? { failureCause: failure.failureCause } : {}),
        } }) };
    };
    try {
      const request = {
        ...probe,
        ...(input.backendTarget ? { backendTarget: convertBackendTargetRefV2ToV1(input.backendTarget) } : {}),
      };
      const readHosted = async (target: NonNullable<typeof cloud>) => {
        const requester = readRequesterAccountActionContext(input.context?.externalActionExecutionAuthorization);
        if (!requester || params.localMachineId !== input.args.machineId || requester.authorization.binding.machineId !== input.args.machineId) {
          return { ok: false as const, error: { code: 'requester_account_context_unavailable', message: 'Requester Connected Account custody is unavailable.' } };
        }
        const { invokeCliProbeOrInstallMethod } = await import('@/rpc/handlers/capabilities');
        return invokeCliProbeOrInstallMethod(input.agentId, input.method, request, {}, { signal, cloudModelAdmission: { target, requester } });
      };
      // Selected Accounts use the same catalog owner as the shared picker.
      // Native preparation may require a model before it can create config;
      // the source observation already owns membership independently of that config.
      if (callMachineAction && input.method === 'probeModels' && probe.connectedServices && !probe.runtimeDescriptorV1) {
        try {
          const agentTargetKey = input.args.backendTargetKey || buildBackendTargetKeyV2({
            kind: 'backend', backendId: input.agentId, sourceKind: 'built_in',
          });
          const projected = DaemonProviderModelProjectionResponseV1Schema.safeParse(await callMachineAction({
            machineId: input.args.machineId, serverId: input.args.serverId ?? input.context?.serverId ?? params.serverId,
            method: RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION,
            request: { machineId: input.args.machineId, agentTargetKey, connectedServices: probe.connectedServices,
              ...(probe.bypassCache ? { forceRefresh: true } : {}), mode: 'native_inventory' },
            context: input.context, effectActionId: 'agents.models.list', ...(signal ? { signal } : {}),
            ...(transportTimeoutMs === undefined ? {} : { timeoutMs: transportTimeoutMs }),
          }));
          signal?.throwIfAborted();
          const catalog = projected.success ? projectObservedNativeModelCatalog(projected.data, agentTargetKey) : null;
          if (catalog) {
            const observation = input.schema.safeParse({ agentId: input.agentId, source: 'dynamic', ...catalog });
            if (observation.success) return observation.data;
          }
        } catch {
          signal?.throwIfAborted();
          // Keep the native observer's typed refusal when no source catalog is available.
        }
      }
      const response = cloud ? await readHosted(cloud) : await callMachineAction?.({ machineId: input.args.machineId,
        serverId: input.args.serverId ?? input.context?.serverId ?? params.serverId, method: RPC_METHODS.CAPABILITIES_INVOKE,
        request: { id: `cli.${input.agentId}`, method: input.method, params: request }, context: input.context,
        effectActionId: NATIVE_INVENTORY_ACTION_BY_CAPABILITY_PROBE_V1[input.method],
        ...(signal ? { signal } : {}),
        ...(transportTimeoutMs === undefined ? {} : { timeoutMs: transportTimeoutMs }),
      });
      if (!response || typeof response !== 'object' || !('ok' in response)) return null;
      if (response.ok === false) {
        const error = 'error' in response ? response.error : null;
        return failed(error && typeof error === 'object' ? { ...error, errorCode: 'code' in error ? error.code : undefined } : error);
      }
      if (response.ok !== true || !('result' in response)) return null;
      const observation = input.schema.safeParse(response.result);
      if (!observation.success || observation.data.agentId && observation.data.agentId !== input.agentId
        || input.method === 'probeModels' && input.args.probe?.runtimeDescriptorV1 && observation.data.runtimeDescriptorV1Accepted !== true) return null;
      return { ...observation.data, source: observation.data.source ?? 'dynamic' };
    } catch (error) {
      signal?.throwIfAborted();
      const failure = parseActionExecuteFailure(error)
        ?? (error instanceof Error ? parseActionExecuteFailure(error.cause) : null);
      return failure ?? failed(error);
    }
  };
}
