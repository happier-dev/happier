import { homedir } from 'node:os';
import type { InteractiveSystemTaskContext } from '@happier-dev/cli-common/systemTasks/interactiveTaskKinds';
import { getLiveSystemTasksRunnerAdapter } from '@/capabilities/systemTasks/liveSystemTasksRunner';
import { assertMachineSystemTaskResponseCurrent } from '@/capabilities/service';
import { MachineSudoPasswordPromptV1Schema, type MachineSudoPasswordPromptV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { configuration } from '@/configuration';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { doesMachineRpcTargetMatchAdmission } from '@/api/machine/machineRpcAuthorization';
import { buildActionExecutorContextForRpc, type RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { registerActionSpecRpcHandlers, type RegisterActionSpecRpcHandlersParams } from '@/rpc/handlers/registerActionSpecRpcHandlers';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { getMachineAdminAccessV1, type MachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import { MACHINE_REACHABILITY_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/reachability/actionIdsV1';
import { MACHINE_REACHABILITY_ACTION_INPUT_SCHEMAS_V1, MACHINE_REACHABILITY_ACTION_OUTPUT_SCHEMAS_V1,
  type MachineReachabilityInspectInputV1 } from '@happier-dev/protocol/machines/reachability/actionsV1';
import type { MachineMetadataFieldPortV1 } from '@happier-dev/protocol/machines/machineMetadataFieldV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { resolveMachineEffectCli } from '../adminAccess/machineEffectCli';
import type { DaemonMachineAdminAccessRoutes } from '@/rpc/handlers/daemonMachineAdminAccess';
import { inspectMachineReachability, executeMachineReachabilityTransition, type MachineReachabilityHostDependencies } from './machineReachabilityHost';
import { projectMachineReachabilityObservation, readMachineReachabilityMetadata } from './readMachineReachability';
import { prepareReachabilityReviewedChildrenForHost } from './reachabilityProviderHost';
import { readMachineHomeRelayDemand, readMachineHomeRelayTarget } from './machineHomeRelayAccess';
import { logger } from '@/ui/logger';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProjectNativeInvocationCustody } from '@/workspaces/projectSetup/projectSetupExecution';
import { observeOwnDaemonReachability } from './observeOwnDaemonReachability';
import type { OwnerRemainderPort } from '@/daemon/processes/endOwnerRemainder';

type Target = Readonly<{ serverId: string; machineId: string; installationId: string; custodianAccountId: string }>;
export type DaemonMachineReachabilityRoutes = Readonly<{
  target(): Target | null;
  homeIdentity?(): string | null;
  agentIsolation: HostAgentIsolationLaunchContext;
  adminAccess: Pick<DaemonMachineAdminAccessRoutes, 'observer'>;
  ownerRemainder?: OwnerRemainderPort;
  getMachineClient(): Pick<ApiMachineClient, 'updateDaemonState' | 'resolveMachineSetupRuntime'
    | 'callConnectedClientRpc' | 'isMachineControlRegistrationReady'> & Partial<Pick<ApiMachineClient,
      'getMachineReachabilitySnapshot' | 'admitTailnetMembershipReconnect'>> | null;
}>;

/** The current daemon's existing authorities are captured on each admitted call. */
export function createDaemonMachineReachabilityRoutes(input: DaemonMachineReachabilityRoutes): DaemonMachineReachabilityRoutes {
  return input;
}

export function registerDaemonMachineReachabilityRpcHandlers(rpc: RpcHandlerRegistrar, options: DaemonMachineReachabilityRoutes & Readonly<{
  captureMetadataPort(): MachineMetadataFieldPortV1;
  resolveActionExecutor: NonNullable<RegisterActionSpecRpcHandlersParams['resolveActionExecutor']>;
  observeExecution: NonNullable<RegisterActionSpecRpcHandlersParams['observeExecution']>;
}>): void {
  const target = options.target();
  registerActionSpecRpcHandlers({ rpcHandlerManager: rpc, actionIds: MACHINE_REACHABILITY_ACTION_IDS_V1,
    resolveActionExecutor: options.resolveActionExecutor, observeExecution: options.observeExecution,
    ...(target ? { targetMachineId: target.machineId } : {}), defaultMachineTarget: true });
}

type MetadataRoutes = DaemonMachineReachabilityRoutes & Readonly<{
  captureMetadataPort(): MachineMetadataFieldPortV1;
}>;
type ReachabilityInvocation = Readonly<{
  actionId: Parameters<NonNullable<ActionExecutorDeps['machineReachabilityAction']>>[0]['actionId'];
  input: unknown;
}>;

async function captureHomeRelay(options: MetadataRoutes, input: MachineReachabilityInspectInputV1, signal?: AbortSignal) {
  const demand = readMachineHomeRelayDemand(input);
  if (!demand) return undefined;
  return await readMachineHomeRelayTarget({ demand, homeDir: configuration.happyHomeDir,
    homeIdentity: options.homeIdentity?.() ?? null, signal });
}

/** The same received Machine binding serves review preparation and native execution. */
function captureMachineReachabilityTarget(options: MetadataRoutes, invocation: ReachabilityInvocation, ingress: RpcHandlerContext) {
  const { actionId, input: request } = invocation;
  const target = options.target();
  if (!target || !ingress) throw new RpcError('Current Machine admission is required', RPC_ERROR_CODES.FORBIDDEN);
  const matches = () => {
    const current = options.target();
    return !!target && !!current && !ingress?.signal.aborted
      && current.serverId === target.serverId && current.machineId === target.machineId
      && current.installationId === target.installationId && current.custodianAccountId === target.custodianAccountId
      && (actionId !== 'machines.reachability.configure' || ingress?.machineAdmission?.role === 'manage')
      && doesMachineRpcTargetMatchAdmission(request, ingress?.machineAdmission, current);
  };
  return { target, matches };
}

/** Review reads captured local state/catalog only; ingress already owns Machine admission. */
export async function prepareDaemonMachineReachabilityReviewedChildren(options: MetadataRoutes,
  invocation: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0],
  ingress: RpcHandlerContext): ReturnType<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>> {
  if (invocation.actionId !== 'machines.reachability.inspect' && invocation.actionId !== 'machines.reachability.configure') return null;
  try {
    const { matches } = captureMachineReachabilityTarget(options,
      { actionId: invocation.actionId, input: invocation.input }, ingress);
    if (!matches()) throw new RpcError('Current Machine admission is required', RPC_ERROR_CODES.FORBIDDEN);
    const request = MACHINE_REACHABILITY_ACTION_INPUT_SCHEMAS_V1[invocation.actionId].safeParse(invocation.input);
    const leasePromise = acquireAuthoritativePluginRuntimeRegistryLease();
    const metadataPromise = readMachineReachabilityMetadata(options.captureMetadataPort());
    const homeRelayPromise = request.success ? captureHomeRelay(options, request.data, ingress.signal) : Promise.resolve(undefined);
    const [lease, homeRelayResult, stateResult] = await Promise.all([
      leasePromise,
      homeRelayPromise.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
      metadataPromise.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
    ]);
    try {
      if (!homeRelayResult.ok) throw homeRelayResult.error;
      const homeRelay = homeRelayResult.value;
      if (homeRelay === null) return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
      if (!stateResult.ok) throw stateResult.error;
      const state = stateResult.value;
      const ingress = state.posture?.defaultServiceIngress;
      return await prepareReachabilityReviewedChildrenForHost({ ...invocation,
        runtimeRegistry: lease.registry,
        selections: [...state.selections, ...(state.posture?.management.providers ?? [])],
        ...(homeRelay ? { homeRelay } : {}),
        ...(ingress?.kind === 'provider' ? { currentIngress: ingress.selection } : {}) });
    } finally { await lease.release(); }
  } catch (error) { throwMachineReachabilityRpcError(error); }
}

/** Native effect port reached only beneath the credentialed canonical Action executor. */
export async function executeDaemonMachineReachabilityAction(options: MetadataRoutes,
  invocation: Parameters<NonNullable<ActionExecutorDeps['machineReachabilityAction']>>[0], ingress: RpcHandlerContext): Promise<unknown> {
    const { actionId, input: raw } = invocation;
    const request = MACHINE_REACHABILITY_ACTION_INPUT_SCHEMAS_V1[actionId].parse(raw);
    const { target, matches } = captureMachineReachabilityTarget(options, { actionId, input: request }, ingress);
    if (!matches()) throw new RpcError('Current Machine admission is required', RPC_ERROR_CODES.FORBIDDEN);
    const homeRelay = await captureHomeRelay(options, request, ingress.signal);
    if (homeRelay === null) throw new RpcError('Relay is unavailable on the selected hosting Machine', 'target_unavailable');
    const port = options.captureMetadataPort();
    const client = options.getMachineClient();
    const identity = readInstallationIdentityIfExistsSync();
    if (!client || !identity || identity.installationId !== target.installationId) throw new RpcError('Current Machine runtime is required', RPC_ERROR_CODES.FORBIDDEN);
    const projected = buildActionExecutorContextForRpc({ ...ingress, actionId, serverId: target.serverId,
      externalActionTarget: { kind: 'machine', machineId: target.machineId } });
    const context = { ...projected, ...invocation.context,
      actionRequestId: invocation.context.actionRequestId ?? projected.actionRequestId ?? ingress.transportRequestId };
    if (!context.actionRequestId) throw new RpcError('Current Action correlation is required', RPC_ERROR_CODES.FORBIDDEN);
    const execute = async (context: RpcActionExecutorContext, taskContext: InteractiveSystemTaskContext): Promise<unknown> => {
      const runtimePromise = actionId === 'machines.reachability.configure' && !homeRelay
        ? client.resolveMachineSetupRuntime(ingress).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }))
        : Promise.resolve({ ok: true as const, value: null });
      const [lease, runtimeResult] = await Promise.all([
        acquireAuthoritativePluginRuntimeRegistryLease(),
        runtimePromise,
      ]);
      if (!runtimeResult.ok) {
        await lease.release();
        throw runtimeResult.error;
      }
      const runtime = runtimeResult.value;
      const signal = context.signal ?? ingress.signal;
      const isCurrent = async () => matches() && (!runtime || !!runtime.isCurrent && await runtime.isCurrent());
      // The first P10 stage admits this finite original Action. Cleanup and
      // later stages reuse its policy; local cancellation and root native
      // verification remain owned by the existing elevation interpreter.
      let admittedAdminPolicy: Promise<MachineAdminAccessV1> | undefined;
      const custody = createProjectNativeInvocationCustody({ signal });
      try {
      const deps: MachineReachabilityHostDependencies = { target, port, context, runtimeRegistry: lease.registry, isCurrent,
        ...(homeRelay ? { homeRelay } : {}),
        admitTailnetMembershipReconnect: () => client.admitTailnetMembershipReconnect?.(ingress, signal),
        readPublishedReachability: () => client.getMachineReachabilitySnapshot?.(),
        readDaemonProof: () => observeOwnDaemonReachability({ client, custodianAccountId: target.custodianAccountId, signal }),
        happyHomeDir: configuration.happyHomeDir, agentIsolation: options.agentIsolation,
        nativeEffects: {
          userHomeDirectory: homedir(),
          hostEnvironment: { ...process.env },
          environmentIo: createProjectNativeIo({ ownerRemainder: options.ownerRemainder }).environmentIo.createInvocation({
            signal, retainCapture: custody.retain,
          }),
          resolveSetupScriptServiceEffects: (serviceIds: readonly string[]) => lease.registry.projectManagedServices.resolveSetupScriptServiceEffects({
            serverId: target.serverId, machineId: target.machineId, serviceIds, signal,
          }),
        },
        settleNative: () => custody.release(),
        ...(runtime ? { runtime } : {}), ...(ingress.machineAdmission ? { machineAdmission: ingress.machineAdmission } : {}),
        installationIdentityFile: configuration.installationIdentityFile,
        elevation: { installationId: target.installationId, ...resolveMachineEffectCli(),
          prompt: question => taskContext.prompt({ ...question, validateResponse: async authorization => {
            await assertMachineSystemTaskResponseCurrent(authorization, {
              admission: ingress.machineAdmission!, verifyCurrent: isCurrent,
            });
            await question.validateResponse?.(authorization);
          } }),
          readPolicy: () => admittedAdminPolicy ??= (async () => {
            const policy = await getMachineAdminAccessV1(port);
            if (policy.status !== 'ready') throw Object.assign(new Error('machine_admin_access_policy_unavailable'), { code: 'machine_admin_access_policy_unavailable' });
            return policy.policy;
          })(), observe: async () => (await options.adminAccess.observer.inspect()).observation,
          emit: (event: Parameters<NonNullable<import('@/machines/adminAccess/runElevatedEffect').MachineElevationDependencies['emit']>>[0]) => {
            taskContext.emit(event);
            if (event.data && typeof event.data === 'object' && 'phase' in event.data && typeof event.data.phase === 'string') {
              context.operationProgress?.update({ phase: event.data.phase });
            }
          },
        },
        publish: async (observation: import('@happier-dev/protocol').MachineReachabilityObservationV1) => {
          const current = options.getMachineClient();
          if (!current) throw new Error('machine_reachability_publication_unavailable');
          let published: import('@happier-dev/protocol').MachineReachabilityObservationV1 | undefined;
          const outcome = await current.updateDaemonState(state => {
            if (!state) throw new Error('machine_reachability_publication_unavailable');
            published = projectMachineReachabilityObservation(state.reachability, observation);
            return published === state.reachability ? state : { ...state, reachability: published };
          });
          if (outcome === 'suppressed' || !published) throw new Error('machine_reachability_publication_unavailable');
          return published;
        },
      };
      const result = actionId === 'machines.reachability.inspect'
        ? await inspectMachineReachability(request as ReturnType<typeof MACHINE_REACHABILITY_ACTION_INPUT_SCHEMAS_V1['machines.reachability.inspect']['parse']>, deps)
        : await executeMachineReachabilityTransition(request as ReturnType<typeof MACHINE_REACHABILITY_ACTION_INPUT_SCHEMAS_V1['machines.reachability.configure']['parse']>, deps);
        const failure = ActionExecuteFailureSchema.safeParse(result);
        if (failure.success) {
          // A provider or setup refusal settles the Action; keep its typed code in the daemon log too.
          logger.warn('[Machine reachability] Action refused', { actionId, errorCode: failure.data.errorCode });
          return failure.data;
        }
        return MACHINE_REACHABILITY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result);
      } finally {
        try { await custody.release(); }
        finally { custody.dispose(); await lease.release(); }
      }
    };
    try {
      const tasks = getLiveSystemTasksRunnerAdapter();
      const signal = context.signal ? AbortSignal.any([ingress.signal, context.signal]) : ingress.signal;
      const operationId = context.operationAcceptance?.operationId ?? context.actionRequestId;
      const domainServerId = options.homeIdentity?.()?.trim() || context.serverIdentityId?.trim() || target.serverId;
      const publishTask = (task: Readonly<{ taskId: string }>, prompt?: MachineSudoPasswordPromptV1) => {
        context.operationOwnerUpdate?.update({ cancellation: prompt ? 'supported' : 'unsupported',
          domainRef: { kind: 'machineSetup', serverId: domainServerId,
          machineId: target.machineId, setupTask: { id: task.taskId, taskKind: 'machine.setup.apply.v1', ...(prompt ? { prompt } : {}) } } });
      };
      let result: unknown;
      let failure: unknown;
      const task = await tasks.startAdmitted({ run: async taskContext => {
        try {
          result = await execute({ ...context, signal: taskContext.signal
            ? AbortSignal.any([signal, taskContext.signal]) : signal }, taskContext);
          return { operationId };
        } catch (error) { failure = error; throw error; }
      } }, 'machine.setup.apply.v1', { started: task => publishTask(task), prompt: (task, question) => {
        const data = question?.data;
        const prompt = question?.kind === 'sudo.password' && data && typeof data === 'object' && !Array.isArray(data)
          && 'machineId' in data && data.machineId === target.machineId
          && 'installationId' in data && data.installationId === target.installationId
          && 'operationId' in data && (data.operationId === operationId || data.operationId === context.actionRequestId)
          ? MachineSudoPasswordPromptV1Schema.safeParse({ kind: question.kind,
              adminUsername: 'administratorUsername' in data ? data.administratorUsername : undefined }) : null;
        publishTask(task, prompt?.success ? prompt.data : undefined);
      } });
      const cancel = () => { void tasks.cancel(task); };
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      try {
        const settled = await tasks.wait(task);
        if (failure) throw failure;
        return result ?? (settled.ok ? { ok: false, errorCode: 'machine_setup_operation_unavailable', error: 'machine_setup_operation_unavailable' }
          : { ok: false, errorCode: settled.error.code, error: settled.error.message });
      } finally { signal.removeEventListener('abort', cancel); }
    } catch (error) {
      throwMachineReachabilityRpcError(error);
    }
}

/** Preserve the owner's typed failure at the existing RPC boundary. */
function throwMachineReachabilityRpcError(error: unknown): never {
  const failure = readActionFailureEnvelope(error);
  if (failure) throw Object.assign(new RpcError(failure.error, failure.errorCode, failure.failureCause), failure);
  const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code : null;
  if (code) throw new RpcError(code, code);
  throw error;
}
