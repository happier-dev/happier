import { randomUUID } from 'node:crypto';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import type { ActivityLog, ActivityLogListInput } from '@/daemon/guard/activityLog';
import { parkWatch } from '@/daemon/lifecycle/parkWatch';
import type { createGuardWatch, GuardViewRequester } from '@/daemon/guard/view/guardWatch';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecuteResult, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import type { RpcActionExecutorContext } from './_actionDispatchAdapter';
import { ActionExecuteFailureAnswerSchema, ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserCommandDispatchResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { DaemonLocalServiceLauncherStartResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { MachineProcessesStartAgainResultV1Schema } from '@happier-dev/protocol/machines/processes/machineProcessesV1';
import { TrashRestoreResultV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { MachineGuardKeepRunningInputV1Schema,
  MachineGuardSessionCeilingSetInputV1Schema,
  type MachineGuardSessionCeilingSetResultV1 } from '@happier-dev/protocol/actions/specs/machineGuard';
import { MachineGuardActivityListInputV1Schema, MachineGuardActivityUndoInputV1Schema } from '@happier-dev/protocol/actions/specs/machineGuardActivity';
import { isMachineGuardRestorationWayBackV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import { MachineGuardGetInputV1Schema, MachineGuardWatchInputV1Schema,
  MachineGuardWarningsWatchInputV1Schema,
  MachineGuardActivityWatchInputV1Schema, type MachineGuardActivityWatchResultV1 } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { logger } from '@/ui/logger';
import { bindMachineResourceRpcAdmission, type MachineResourceRpcTarget } from './machineResourceRpcAdmission';

export type DaemonMachineGuardRoutes = Readonly<{
  target: () => MachineResourceRpcTarget | null;
  guard: Pick<ReturnType<typeof createGuardWatch>, 'readView' | 'watch' | 'watchWarnings'>;
  activity: ActivityLog;
  shutdownSignal?: AbortSignal;
  keepRunning: (input: Readonly<{ sessionId?: string; terminalId?: string }>, requester: GuardViewRequester,
    signal?: AbortSignal) => Promise<Readonly<{ status: 'kept' | 'not_pending' }>>;
  /** The existing Session metadata owner and native scope owner apply one override together. */
  setSessionCeiling?: (input: Readonly<{ sessionId: string; bytes: number | null }>, requester: GuardViewRequester,
    signal?: AbortSignal) => Promise<MachineGuardSessionCeilingSetResultV1>;
  /** Receiving-host outer Action dispatch; never accepted from transported input. */
  dispatchUndoAction?: (input: unknown, context: RpcHandlerContext) => Promise<ActionExecuteResult>;
  nowMs?: () => number;
}>;
type GuardRestorationExecute = NonNullable<Parameters<NonNullable<ActionExecutorDeps['machineGuardAction']>>[0]['executeCanonicalAction']>;

export function registerDaemonMachineGuardRpcHandlers(rpc: RpcHandlerRegistrar, options: DaemonMachineGuardRoutes): NonNullable<ActionExecutorDeps['machineGuardAction']> {
  const bindAdmission = (request: Readonly<{ serverId?: string; machineId: string }>, context: RpcHandlerContext | undefined, manage: boolean) => {
    const admitted = bindMachineResourceRpcAdmission({ request, context, readTarget: options.target, manageOnly: manage });
    const requester: GuardViewRequester = {
      serverId: admitted.target.serverId,
      accountId: admitted.accountId,
      machineId: admitted.target.machineId,
      installationId: admitted.target.installationId,
      isCustodian: admitted.isCustodian,
    };
    return { target: admitted.target, context: admitted.context, requester, assertCurrent: admitted.assertCurrent };
  };
  // Reads and finite effects consume dispatcher admission. Keep local
  // cancellation/target binding and the original child Action's admission.
  rpc.registerHandler(RPC_METHODS.MACHINES_GUARD_GET, async (raw: unknown, context?: RpcHandlerContext) => {
    const admitted = bindAdmission(MachineGuardGetInputV1Schema.parse(raw), context, false);
    const result = await options.guard.readView(admitted.requester, context?.signal);
    await admitted.assertCurrent();
    return result;
  });
  rpc.registerHandler(RPC_METHODS.DAEMON_GUARD_WATCH, async (raw: unknown, context?: RpcHandlerContext) => {
    const request = MachineGuardWatchInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, false);
    const result = await options.guard.watch({ ...request, serverId: admitted.target.serverId }, admitted.requester, context?.signal);
    await admitted.assertCurrent();
    return result;
  });
  rpc.registerHandler(RPC_METHODS.DAEMON_GUARD_WARNINGS_WATCH, async (raw: unknown, context?: RpcHandlerContext) => {
    const request = MachineGuardWarningsWatchInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, false);
    const result = await options.guard.watchWarnings(request.cursor, admitted.requester, context?.signal);
    await admitted.assertCurrent();
    return result;
  });
  const readActivity = (request: Pick<ActivityLogListInput, 'range' | 'filter' | 'dayStartMs'>, requester: GuardViewRequester) => options.activity.list({
    range: request.range, ...(request.filter ? { filter: request.filter } : {}),
    ...(request.dayStartMs === undefined ? {} : { dayStartMs: request.dayStartMs }),
    ...(!requester.isCustodian ? { requester: { serverId: requester.serverId, accountId: requester.accountId,
      machineId: requester.machineId, installationId: requester.installationId } } : {}),
  });
  rpc.registerHandler(RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST, async (raw: unknown, context?: RpcHandlerContext) => {
    const request = MachineGuardActivityListInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, false);
    const result = await readActivity(request, admitted.requester);
    await admitted.assertCurrent();
    return result;
  });
  rpc.registerHandler(RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH, async (raw: unknown, context?: RpcHandlerContext) => {
    const request = MachineGuardActivityWatchInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, false);
    const signal = options.shutdownSignal ? AbortSignal.any([options.shutdownSignal, admitted.context.signal]) : admitted.context.signal;
    const answer = await parkWatch({ signal,
      isNewer: () => request.since !== options.activity.revision(),
      subscribe: options.activity.subscribe, read: options.activity.revision });
    const result: MachineGuardActivityWatchResultV1 = answer.changed ? {
      changed: true, since: answer.snapshot, list: await readActivity(request, admitted.requester),
    } : { changed: false };
    await admitted.assertCurrent();
    return result;
  });
  rpc.registerHandler(RPC_METHODS.MACHINES_GUARD_IDLE_STOP_KEEP_RUNNING, async (raw: unknown, context?: RpcHandlerContext) => {
    const request = MachineGuardKeepRunningInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, false);
    const result = await options.keepRunning(request, admitted.requester, context?.signal);
    await admitted.assertCurrent();
    return result;
  });
  rpc.registerHandler(RPC_METHODS.MACHINES_GUARD_SESSION_CEILING_SET, async (raw: unknown, context?: RpcHandlerContext) => {
    const request = MachineGuardSessionCeilingSetInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, true);
    if (!options.setSessionCeiling) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const result = await options.setSessionCeiling({ sessionId: request.sessionId, bytes: request.bytes }, admitted.requester,
      context?.signal);
    await admitted.assertCurrent();
    return result;
  });
  const undo = async (raw: unknown, context: RpcHandlerContext, executeCanonicalAction: GuardRestorationExecute) => {
    const request = MachineGuardActivityUndoInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, true);
    const entry = await options.activity.read(request.entryId);
    await admitted.assertCurrent();
    const wayBack = entry?.undoneAt === undefined ? entry?.wayBack?.find(isMachineGuardRestorationWayBackV1) : undefined;
    const failure = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });
    if (!wayBack) return failure('activity_entry_unavailable');
    const spec = getActionSpec(wayBack.actionId);
    const recordedInput = wayBack.input;
    // Activity omits local Home aliases; terminal reopening needs the currently admitted target.
    const boundInput = wayBack.actionId === 'machines.terminal.open'
      && recordedInput !== null && typeof recordedInput === 'object' && !Array.isArray(recordedInput)
      && !('serverId' in recordedInput)
      ? { ...recordedInput, serverId: admitted.target.serverId }
      : recordedInput;
    const input = spec.inputSchema.safeParse(boundInput);
    if (!input.success) return failure('invalid_action_input');
    const result = await executeCanonicalAction(wayBack.actionId, input.data);
    await admitted.assertCurrent();
    if (!result.ok) return result;
    const nestedFailure = ActionExecuteFailureAnswerSchema.safeParse(result.result);
    if (nestedFailure.success) return nestedFailure.data;
    const deferred = ActionApprovalRequestCreatedResultSchema.safeParse(result.result);
    if (deferred.success) return deferred.data.actionId === wayBack.actionId
      ? deferred.data : failure('invalid_action_output');
    const output = spec.outputSchema?.safeParse(result.result);
    if (!output?.success) return failure('invalid_action_output');
    // These original owners encode native refusal inside a valid result, not an Action failure envelope.
    if (wayBack.actionId === 'browser.view.open'
      && BrowserCommandDispatchResultV1Schema.parse(output.data).status !== 'dispatched') return output.data;
    if (wayBack.actionId === 'localServices.launcher.start') {
      const { status, reasonCode, failureCause } = DaemonLocalServiceLauncherStartResponseV1Schema.parse(output.data);
      if (status !== 'succeeded' && reasonCode) {
        return { ...failure(reasonCode), details: { status, reasonCode }, ...(failureCause ? { failureCause } : {}) };
      }
    }
    if (wayBack.actionId === 'machines.storage.trash.restore') {
      const restore = TrashRestoreResultV1Schema.parse(output.data);
      const declined = restore.outcomes.find(outcome => outcome.status !== 'restored');
      // Trash writes the same Activity receipt after the native restore, including on reconciliation.
      return declined ? { ...failure(declined.reason?.code ?? 'operation_failed'), details: declined } : restore;
    }
    if (wayBack.actionId === 'machines.processes.startAgain') {
      const restart = MachineProcessesStartAgainResultV1Schema.parse(output.data);
      if (restart.status === 'already_wakes_on_next_message') return restart;
      if (restart.status !== 'started') {
        const { failureCause } = restart.serviceStart?.response ?? {};
        return { ...failure(restart.reasonCode ?? restart.status), details: restart, ...(failureCause ? { failureCause } : {}) };
      }
    }
    try {
      await options.activity.markUndone({ id: randomUUID(), at: (options.nowMs ?? Date.now)(), ref: entry!.id,
        attribution: { serverId: admitted.target.serverId, accountId: admitted.requester.accountId,
          machineId: admitted.target.machineId, installationId: admitted.target.installationId } });
    } catch (error) {
      // The restoration already happened; only its Activity entry stays open.
      logger.warn('[guard] Undo finished, but Activity could not save it', { entryId: entry!.id, error });
    }
    await admitted.assertCurrent();
    return output.data;
  };
  rpc.registerHandler(RPC_METHODS.MACHINES_GUARD_ACTIVITY_UNDO, async (raw: unknown, context?: RpcHandlerContext) => {
    const request = MachineGuardActivityUndoInputV1Schema.parse(raw);
    const admitted = bindAdmission(request, context, true);
    if (!options.dispatchUndoAction) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    const result = await options.dispatchUndoAction(request, admitted.context);
    await admitted.assertCurrent();
    return result.ok ? result.result : result;
  });
  return async args => {
    if (args.actionId !== 'machines.guard.activity.undo' || !args.executeCanonicalAction) {
      return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' };
    }
    // The receiving host retains these private ingress facts; domain admission validates them before use.
    const context = args.context as RpcActionExecutorContext;
    return undo(args.input, { ...context, signal: args.signal ?? context.signal ?? new AbortController().signal }, args.executeCanonicalAction);
  };
}
