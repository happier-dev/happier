import { MACHINE_ADMIN_ACCESS_ACTION_IDS } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import { MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/machine/adminAccess';
import { MachineAdminAccessInspectResultV1Schema, MachineAdminAccessMutationResultV1Schema, mutateMachineAdminAccessV1, readMachineAdminAccessV1, getMachineAdminAccessV1, MachineAdminAccessFieldV1, MachineSudoPasswordPromptV1Schema, type MachineAdminAccessV1, type MachineElevatedResultV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { doesMachineRpcTargetMatchAdmission } from '@/api/machine/machineRpcAuthorization';
import type { createMachineAdminAccessObserver } from '@/machines/adminAccess/observeMachineAdminAccess';
import type { MachineAdminAccessReconcileInput } from '@/machines/adminAccess/machineAdminAccessHost';
import type { MachineElevationDependencies } from '@/machines/adminAccess/runElevatedEffect';
import { resolveNativePreauthorization } from '@/machines/adminAccess/nativePreauthorization';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { assertMachineSystemTaskResponseCurrent } from '@/capabilities/service';
import { buildActionExecutorContextForRpc, type RpcActionExecutorContext } from './_actionDispatchAdapter';
import type { InteractiveSystemTaskContext } from '@happier-dev/cli-common/systemTasks/interactiveTaskKinds';

export type DaemonMachineAdminAccessRoutes = Readonly<{
  observer: ReturnType<typeof createMachineAdminAccessObserver>;
  target: () => Readonly<{ serverId: string; machineId: string; installationId: string; custodianAccountId: string }> | null;
  homeIdentity?: () => string | null;
  reconcile: (input: MachineAdminAccessReconcileInput & Readonly<{
    installationId: string; port: MachineMetadataFieldPortV1;
    inspect: ReturnType<typeof createMachineAdminAccessObserver>['inspect'];
    emit?: MachineElevationDependencies['emit'];
    prompt?: MachineElevationDependencies['prompt'];
  }>) => Promise<MachineElevatedResultV1>;
}>;

export function registerDaemonMachineAdminAccessRpcHandlers(rpc: RpcHandlerRegistrar, options: DaemonMachineAdminAccessRoutes & Readonly<{
  captureMetadataPort: () => MachineMetadataFieldPortV1;
  runActionOperation: NonNullable<ActionExecutorDeps['runActionOperation']>;
}>): void {
  let unsettledRevoke = false;
  for (const actionId of MACHINE_ADMIN_ACCESS_ACTION_IDS) {
    rpc.registerHandler(actionId, async (raw, ingress) => {
      const run = async (context?: RpcHandlerContext, preParsedRequest?: ReturnType<typeof MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS[typeof actionId]['parse']>) => {
      const request = preParsedRequest ?? MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS[actionId].parse(raw);
      const target = options.target();
      if (!context || context.signal.aborted || !target
        || (actionId === 'machines.setup.adminAccess.set' && context.machineAdmission?.role !== 'manage')
        || !doesMachineRpcTargetMatchAdmission(request, context.machineAdmission, target)) {
        throw new RpcError('Current Machine admission is required', RPC_ERROR_CODES.FORBIDDEN);
      }
      if (actionId === 'machines.setup.adminAccess.set') {
        const mutation = request as ReturnType<typeof MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS['machines.setup.adminAccess.set']['parse']>;
        const port = options.captureMetadataPort();
        // A signed creation child fills the initial field. A later Security edit owns any stored policy.
        const initializeIfAbsent = Boolean(context.localActionContext?.externalActionExecutionAuthorization?.binding.managedContinuation
          || context.callerInputAuthorization?.binding.managedContinuation);
        const captured: { previousPolicy: MachineAdminAccessV1 | null } = { previousPolicy: null };
        const result = await mutateMachineAdminAccessV1({ expectedMetadataVersion: mutation.expectedMetadataVersion,
          expectedAdminAccess: mutation.expectedAdminAccess, adminAccess: mutation.adminAccess, comparison: mutation.comparison }, {
          read: async () => {
            const snapshot = await port.read();
            if (captured.previousPolicy === null && snapshot.status === 'ready') {
              const previous = readMachineAdminAccessV1(snapshot.metadata);
              if (previous.status === 'ready') captured.previousPolicy = previous.policy;
            }
            return snapshot;
          },
          compareAndSwap: input => port.compareAndSwap(input),
        }, { signal: context.signal, initializeIfAbsent });
        const operation = context?.localActionContext;
        const accepted = operation?.operationAcceptance;
        const operationId = (accepted?.actionId === actionId ? accepted.operationId : undefined)
          ?? operation?.actionRequestId ?? context?.transportRequestId;
        const previousPolicy = captured.previousPolicy;
        const observed = options.observer.read();
        // A restarted daemon has no observation proving the previous grant is gone.
        const withdrawalConfirmed = !unsettledRevoke && observed?.managedDropIn === 'absent'
          && observed.reasonCode !== 'observationFailed';
        if (initializeIfAbsent && result.status !== 'applied'
          || previousPolicy?.mode === 'none' && 'policy' in result && result.policy?.mode === 'none' && withdrawalConfirmed) {
          return MachineAdminAccessMutationResultV1Schema.parse(result);
        }
        if (target && previousPolicy && operationId
          && (result.status === 'applied' || result.status === 'satisfied' || result.status === 'unchanged')) {
          const previous = previousPolicy;
          const verifyTransition = async () => {
            if (context.signal.aborted) return false;
            const current = await getMachineAdminAccessV1(port);
            return current.status === 'ready' && MachineAdminAccessFieldV1.equal(current.policy, result.policy);
          };
          const native: { observation?: Awaited<ReturnType<typeof options.observer.inspect>>['observation'] } = {};
          const inspect = async () => {
            const inspected = await options.observer.inspect();
            native.observation = inspected.observation;
            return inspected;
          };
          const reconcile = async (taskContext: InteractiveSystemTaskContext) => await options.reconcile({ machineId: target.machineId, installationId: target.installationId,
            operationId, previousPolicy: previous, policy: result.policy, port, inspect,
            signal: taskContext.signal ? AbortSignal.any([context!.signal, taskContext.signal]) : context!.signal,
            verifyCurrent: verifyTransition,
            prompt: async question => await taskContext.prompt({ ...question, validateResponse: async authorization => {
              await assertMachineSystemTaskResponseCurrent(authorization, {
                admission: context!.machineAdmission!,
                verifyCurrent: async () => doesMachineRpcTargetMatchAdmission(request, context.machineAdmission, options.target())
                  && await verifyTransition(),
              });
              await question.validateResponse?.(authorization);
            } }),
            emit: event => {
              taskContext.emit(event);
              const phase = event.data && typeof event.data === 'object' && 'phase' in event.data
                && typeof event.data.phase === 'string' ? event.data.phase : undefined;
              if (phase) context?.localActionContext?.operationProgress?.update({ phase });
            },
          });
          const tasks = getLiveSystemTasksRunnerAdapter();
          let effect: MachineElevatedResultV1 | undefined;
          const domainServerId = options.homeIdentity?.()?.trim()
            || operation?.externalActionExecutionAuthorization?.binding.serverIdentityId?.trim()
            || target.serverId;
          const publishTask = (task: Readonly<{ taskId: string }>, prompt?: import('@happier-dev/protocol').MachineSudoPasswordPromptV1) => {
            operation?.operationOwnerUpdate?.update({ domainRef: { kind: 'machineSetup', serverId: domainServerId,
              machineId: target.machineId, setupTask: { id: task.taskId, taskKind: 'machine.setup.apply.v1', ...(prompt ? { prompt } : {}) } } });
          };
          try {
          const task = await tasks.startAdmitted({ run: async taskContext => {
            effect = await reconcile(taskContext);
            return { operationId };
          } }, 'machine.setup.apply.v1', {
            started: task => publishTask(task),
            prompt: (task, question) => {
              const data = question?.data;
              const prompt = question?.kind === 'sudo.password' && data && typeof data === 'object' && !Array.isArray(data)
                && 'machineId' in data && data.machineId === target.machineId
                && 'installationId' in data && data.installationId === target.installationId
                && 'operationId' in data && data.operationId === operationId
                ? MachineSudoPasswordPromptV1Schema.safeParse({ kind: question.kind,
                    adminUsername: 'administratorUsername' in data ? data.administratorUsername : undefined }) : null;
              publishTask(task, prompt?.success ? prompt.data : undefined);
            },
          });
          const cancel = () => { void tasks.cancel(task); };
          context!.signal.addEventListener('abort', cancel, { once: true });
          if (context!.signal.aborted) cancel();
          try { await tasks.wait(task); }
          finally { context!.signal.removeEventListener('abort', cancel); }
          } catch {
            // The desired CAS is already acknowledged. Task/host uncertainty
            // cannot erase it or claim a successful native reconciliation.
            effect ??= { outcome: 'outcome_unknown' };
          }
          effect ??= context!.signal.aborted ? { outcome: 'not_applied', reasonCode: 'cancelled' } : { outcome: 'outcome_unknown' };
          if (effect.outcome === 'outcome_unknown') await inspect().catch(() => undefined);
          const observation = effect.outcome === 'applied' ? effect.observation : native.observation;
          if (result.policy.mode === 'none') {
            unsettledRevoke = effect.outcome !== 'applied' || observation?.managedDropIn !== 'absent';
          } else if (effect.outcome === 'applied') {
            unsettledRevoke = false;
          }
          const readiness = effect.outcome === 'not_applied' && effect.reasonCode === 'not_preauthorized'
            ? effect : observation && resolveNativePreauthorization(observation);
          return MachineAdminAccessMutationResultV1Schema.parse({
            ...result, effect, ...(observation ? { observation } : {}),
            ...(readiness && 'preauthorizationIssue' in readiness ? { preauthorizationIssue: readiness.preauthorizationIssue } : {}),
          });
        }
        // No correlation means no owned host operation, not a failed desired write.
        // An issued/acknowledged CAS keeps its settlement even if the caller retires.
        return MachineAdminAccessMutationResultV1Schema.parse(result.status === 'unavailable' && context?.signal.aborted
          ? { status: 'cancelled' } : result);
      }
      const port = options.captureMetadataPort();
      const result = await options.observer.inspect().catch(() => ({ status: 'unavailable' as const }));
      const current = 'observation' in result ? await getMachineAdminAccessV1(port) : null;
      context.signal.throwIfAborted();
      if (!('observation' in result) || current?.status !== 'ready') return MachineAdminAccessInspectResultV1Schema.parse(current ?? result);
      const readiness = resolveNativePreauthorization(result.observation);
      return MachineAdminAccessInspectResultV1Schema.parse({ ...result, adminAccess: current.policy, metadataVersion: current.metadataVersion,
        ...(readiness.kind === 'not_preauthorized' ? { preauthorizationIssue: readiness.preauthorizationIssue } : {}),
      });
      };
      if (actionId !== 'machines.setup.adminAccess.set') return await run(ingress);
      if (!ingress) throw new RpcError('Current Machine admission is required', RPC_ERROR_CODES.FORBIDDEN);
      // A host-private desired-only write has not requested a physical Action.
      // Only original correlation or this same admitted Action may own effects.
      if (!ingress.localActionContext?.actionRequestId && !ingress.transportRequestId
        && ingress.localActionContext?.operationAcceptance?.actionId !== actionId) return await run(ingress);
      const request = MACHINE_ADMIN_ACCESS_ACTION_INPUT_SCHEMAS[actionId].parse(raw);
      const context = buildActionExecutorContextForRpc({ ...ingress, actionId, serverId: request.serverId,
        localActionContext: { ...ingress.localActionContext,
          actionRequestId: ingress.localActionContext?.actionRequestId ?? ingress.transportRequestId } });
      let validatedResult: unknown;
      const result = await options.runActionOperation({ actionId, input: request, context,
        execute: async current => {
          const operation: RpcActionExecutorContext = current;
          validatedResult = await run({ ...ingress, signal: operation.signal
            ? AbortSignal.any([ingress.signal, operation.signal]) : ingress.signal,
            localActionContext: { ...ingress.localActionContext, ...operation } }, request);
          return { ok: true, result: validatedResult };
        } });
      if (!result.ok) throw new RpcError(result.error, result.errorCode);
      return validatedResult !== undefined && result.result === validatedResult
        ? validatedResult
        : MachineAdminAccessMutationResultV1Schema.parse(result.result);
    });
  }
}
