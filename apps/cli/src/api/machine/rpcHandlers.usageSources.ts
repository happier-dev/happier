import { USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_DISCOVER_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID, USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID, USAGE_SOURCE_ROOT_SET_ACTION_ID, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID } from '@happier-dev/protocol/usage/usageSourcesActionIdsV1';
import { USAGE_SOURCE_ACTION_IDS, USAGE_SOURCE_ACTION_INPUT_SCHEMAS, parseUsageSourceActionResult,
  type UsageSourceV1, type UsageSourceDateRangeV1 } from '@happier-dev/protocol/usage/usageSources';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '../rpc/types';
import { usageSourceMutationAcknowledgedScopeRetired } from '@happier-dev/protocol/actions/executor/usageSourceActions';
import { doesMachineRpcTargetMatchAdmission } from './machineRpcAuthorization';

/** Structural collector dependency: there is no second consent/source owner here. */
export type NativeUsageSourceService = Readonly<{
  discover(signal?: AbortSignal): Promise<readonly UsageSourceV1[]>;
  get(sourceId?: string, signal?: AbortSignal): Promise<readonly UsageSourceV1[]>;
  setConsent(sourceId: string, enabled: boolean, signal?: AbortSignal): Promise<UsageSourceV1>;
  stop(sourceId: string, signal?: AbortSignal): Promise<UsageSourceV1>;
  setRoot(sourceId: string, root: string | null, signal?: AbortSignal): Promise<UsageSourceV1>;
  deleteHistory(sourceId: string, dateRange?: UsageSourceDateRangeV1, signal?: AbortSignal): Promise<{ success: true; deletedEventCount: number } | ActionExecuteFailure>;
}>;
export type NativeUsageSourceRpcOwner = Readonly<{
  serverId: string; machineId: string; installationId: string; custodianAccountId: string;
  service: NativeUsageSourceService;
}>;

export function registerMachineUsageSourceRpcHandlers(params: NativeUsageSourceRpcOwner & Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
}>): void {
  const failure = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
  const current = async (context?: RpcHandlerContext, request?: unknown): Promise<boolean> => {
    const admission = context?.machineAdmission;
    if (!context || !admission || context.signal.aborted || !context.verifyMachineAdmissionCurrent
      || !doesMachineRpcTargetMatchAdmission(request, admission, params)
      // Source history belongs to the captured Account, even on a shared Machine.
      || admission.actorAccountId !== params.custodianAccountId) return false;
    try { return await context.verifyMachineAdmissionCurrent() && !context.signal.aborted; }
    catch { return false; }
  };
  for (const actionId of USAGE_SOURCE_ACTION_IDS) {
    if (actionId === USAGE_SOURCE_DISMISS_ACTION_ID) continue;
    params.rpcHandlerManager.registerHandler(actionId, async (raw: unknown, context) => {
      const parsed = USAGE_SOURCE_ACTION_INPUT_SCHEMAS[actionId].safeParse(raw);
      if (!parsed.success) return failure('invalid_parameters');
      const input = parsed.data;
      if (!context || !await current(context, input)) return failure('access_denied');
      try {
        let result: unknown;
        switch (actionId) {
          case USAGE_SOURCE_DISCOVER_ACTION_ID: result = { sources: await params.service.discover(context.signal) }; break;
          case USAGE_SOURCE_GET_ACTION_ID: {
            const request = input as unknown as Readonly<{ sourceId?: string }>;
            result = { sources: await params.service.get(request.sourceId, context.signal) }; break;
          }
          case USAGE_SOURCE_CONSENT_SET_ACTION_ID: {
            const request = input as unknown as Readonly<{ sourceId: string; enabled: boolean }>;
            result = { source: await params.service.setConsent(request.sourceId, request.enabled, context.signal) }; break;
          }
          case USAGE_SOURCE_STOP_ACTION_ID: {
            const request = input as unknown as Readonly<{ sourceId: string }>;
            result = { source: await params.service.stop(request.sourceId, context.signal) }; break;
          }
          case USAGE_SOURCE_ROOT_SET_ACTION_ID: {
            const request = input as unknown as Readonly<{ sourceId: string; root: string | null }>;
            result = { source: await params.service.setRoot(request.sourceId, request.root, context.signal) }; break;
          }
          case USAGE_SOURCE_HISTORY_DELETE_ACTION_ID: {
            const request = input as unknown as Readonly<{ sourceId: string; dateRange?: UsageSourceDateRangeV1 }>;
            const deletion = await params.service.deleteHistory(request.sourceId, request.dateRange, context.signal);
            if ('ok' in deletion) return await current(context) ? deletion : failure(deletion.errorCode);
            result = deletion;
            break;
          }
        }
        const read = actionId === USAGE_SOURCE_DISCOVER_ACTION_ID || actionId === USAGE_SOURCE_GET_ACTION_ID;
        // The collector owns durable custody under this daemon's Home label.
        // Validate there first; only served metadata uses the already-admitted
        // caller's routing label. Never rebind stored sources or relax the parser.
        const admitted = parseUsageSourceActionResult(actionId, { ...input, serverId: params.serverId }, result);
        if (!admitted) return failure(read ? 'usage_source_response_invalid' : 'usage_source_mutation_outcome_unknown');
        // Retirement cannot undo an admitted effect, but it must prevent late private-card disclosure.
        if (!await current(context)) return read ? failure('access_denied') : usageSourceMutationAcknowledgedScopeRetired();
        if ('sources' in admitted) return { sources: admitted.sources.map(source => ({ ...source, serverId: input.serverId })) };
        if ('source' in admitted) return { source: { ...admitted.source, serverId: input.serverId } };
        return admitted;
      } catch (error) {
        if (context.signal.aborted) return failure('cancelled');
        // Only owner-authored, content-free conditions cross the RPC boundary.
        if (error instanceof Error) {
          switch (error.message) {
            case 'usage_source_cancelled':
              return failure('cancelled');
            case 'usage_source_not_found':
            case 'usage_source_unavailable':
            case 'usage_source_root_override_unsupported':
            case 'usage_source_root_invalid':
              return failure(error.message);
          }
        }
        return failure('usage_source_operation_failed');
      }
    });
  }
}
