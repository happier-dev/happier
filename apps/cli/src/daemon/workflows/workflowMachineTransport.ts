import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { ScmComparisonCaptureActionInputSchema } from '@happier-dev/protocol/scm/diffSummary';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { SESSION_PROJECT_FILES_OPEN_CHILDREN_V1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { HostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/types';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions';
import type { RpcLocalActionContext } from '../../api/rpc/types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { StoredCredentials } from '../../persistence';
import type { MachineActionDirectTargetTransport } from '../../session/actions/createCliActionDeps';
import type { RequesterAccountActionContext } from '../sessionEncryption/requesterAccountActionContext';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { prepareRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { waitForObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { requiresWorkflowMachineActionAdmission } from '../../session/actions/cliActionDeps/machineTransport';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MachineSetupApplyInputV1Schema, readMachineSetupNativeTarget } from '@happier-dev/protocol/machines/managed/actionsV1';

/** The person who started the Workflow reads this on the step that couldn't run. */
export const WORKFLOW_REQUESTER_UNAVAILABLE_MESSAGE =
  "This computer can't use the sign-in of the person who started this Workflow.";

function isDetachedComparisonCapture(request: unknown, machineId: string): boolean {
  if (request && typeof request === 'object' && 'kind' in request && request.kind === 'targeted_action_rpc') {
    const envelope = TargetedActionRpcRequestV1Schema.safeParse(request);
    if (!envelope.success || envelope.data.target.kind !== 'machine' || envelope.data.target.machineId !== machineId
      || envelope.data.pluginCaller) return false;
    // defaultSessionId is invoking context (including this Run's origin), not
    // an execution target. The explicit Machine and capture source decide that.
    request = envelope.data.input;
  }
  const capture = ScmComparisonCaptureActionInputSchema.safeParse(request);
  if (!capture.success || capture.data.sessionId !== undefined) return false;
  const source = capture.data.source;
  return source?.kind !== 'session' && source?.kind !== 'turnCheckpoint';
}

/** One claimed Workflow retains requester custody through its installed Machine transport. */
export function createWorkflowRunMachineTransport(input: Readonly<{
  runId: string;
  credentials: StoredCredentials;
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  machineAdmission?: SocketRpcMachineAdmissionContextV1;
  boundary: Readonly<{
    serverId: string;
    serverHttpBaseUrl: string;
    happyHomeDir: string;
    getObservedServerIdentityId(): string | null | Promise<string | null>;
  }>;
  isCurrent(): Promise<boolean>;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
  transport: MachineActionDirectTargetTransport;
  runActionOperation?: ActionExecutorDeps['runActionOperation'];
}>): Readonly<{
  transport: MachineActionDirectTargetTransport;
  runActionOperation?: ActionExecutorDeps['runActionOperation'];
  resolveSavedSecretOperationContext(): Promise<import('@/settings/secrets/savedSecretOperationContext').SavedSecretOperationContextV1 | null>;
  resolveActionRequesterContext(): Promise<Pick<RpcActionExecutorContext,
    'machineAdmission' | 'requesterSessionBootstrap' | 'verifyMachineAdmissionCurrent'> | null>;
  invokeProjectFilesSource(child: Parameters<HostReviewedChildPortV1['invoke']>[0], signal: AbortSignal):
    ReturnType<HostReviewedChildPortV1['invoke']>;
  dispose(): Promise<void>;
}> {
  const { machineAdmission } = input;
  const lifetime = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, lifetime.signal]) : lifetime.signal;
  let requester: ReturnType<typeof prepareRequesterSessionBootstrap> | undefined;
  let admittedBootstrap: Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>> | undefined;
  let admitting: Promise<Awaited<ReturnType<typeof prepareRequesterSessionBootstrap>>> | undefined;
  const invalidate = () => {
    admittedBootstrap = undefined;
    admitting = undefined;
  };
  signal.addEventListener('abort', invalidate, { once: true });
  const loadRequester = (expected: RequesterWorkAttributionV1) => {
    const prepareRequester = async () => {
      const { prepareRequesterSessionBootstrap } = await import('../sessionEncryption/requesterSessionCredentials');
      // Null denotes an admitted assignment without a recorded role. The
      // settings bootstrap may not inherit a role from earlier custody.
      return await prepareRequesterSessionBootstrap({
        ownRequestEvidence: { kind: 'admitted' },
        credentials: input.credentials, attribution: expected, boundary: input.boundary,
        machineAdmission: machineAdmission ?? null,
        verifyMachineAdmissionCurrent: input.isCurrent, homeReadConnection: input.homeReadConnection,
        signal,
      });
    };
    requester ??= prepareRequester().catch(error => {
      requester = undefined;
      throw error;
    });
    return requester;
  };
  const prepare = async (local: Pick<RpcLocalActionContext, 'executionRunWorkflowRunId' | 'requesterWorkAttributionV1'>) => {
    const expected = input.requesterWorkAttributionV1;
    const stamp = local.requesterWorkAttributionV1;
    if (signal.aborted
      || !expected || local.executionRunWorkflowRunId !== input.runId
      || stamp?.accountId !== expected.accountId || stamp.serverId !== input.boundary.serverId
      || stamp.machineId !== input.transport.machineId || stamp.installationId !== expected.installationId
      || machineAdmission && (machineAdmission.actorAccountId !== expected.accountId
        || machineAdmission.machineId !== expected.machineId || machineAdmission.installationId !== expected.installationId)) {
      return null;
    }
    // A signal-bound claim checks admission once at initialization and stops
    // immediately when its storage or recovery lifetime ends, without per-call re-checks
    // or TTL caching.
    if (input.signal) {
      if (admittedBootstrap) return admittedBootstrap;
      admitting ??= (async () => {
        if (!await input.isCurrent()) return null;
        signal.throwIfAborted();
        const prepared = await loadRequester(expected);
        if (!prepared || signal.aborted || !await exchangeAfterHomeReconnect(input.homeReadConnection, signal,
          () => prepared.admitted.isCurrent(signal))) return null;
        return prepared;
      })().finally(() => {
        admitting = undefined;
      });
      const prepared = await waitForObservation(admitting, signal);
      if (!prepared || signal.aborted) return null;
      admittedBootstrap = prepared;
      return prepared;
    }
    if (!await input.isCurrent()) return null;
    const prepared = await loadRequester(expected);
    return prepared && !signal.aborted && await prepared.admitted.isCurrent(signal) ? prepared : null;
  };
  return {
    ...(input.runActionOperation ? { runActionOperation: async (request: Parameters<NonNullable<ActionExecutorDeps['runActionOperation']>>[0]) => {
      // The signed receiver owns this child's Operation. Opening it here makes
      // the receiver join the invocation that is waiting for its own response.
      if (requiresWorkflowMachineActionAdmission(request.actionId, request.context)) {
        const setup = request.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
          ? MachineSetupApplyInputV1Schema.parse(request.input) : undefined;
        if (!setup || readMachineSetupNativeTarget(setup)) return request.execute(request.context);
      }
      const prepared = await prepare(request.context);
      if (!prepared) return { ok: false as const, errorCode: 'project_requester_credentials_unavailable' as const,
        error: WORKFLOW_REQUESTER_UNAVAILABLE_MESSAGE };
      const context = { ...request.context, requesterSessionBootstrap: prepared.admitted,
        verifyMachineAdmissionCurrent: input.isCurrent };
      return await input.runActionOperation!({ ...request, context });
    } } : {}),
    resolveSavedSecretOperationContext: async () => {
      const prepared = await prepare({ executionRunWorkflowRunId: input.runId,
        requesterWorkAttributionV1: input.requesterWorkAttributionV1 });
      return prepared?.admitted.savedSecretOperationContext ?? null;
    },
    resolveActionRequesterContext: async () => {
      const prepared = await prepare({ executionRunWorkflowRunId: input.runId,
        requesterWorkAttributionV1: input.requesterWorkAttributionV1 });
      return prepared ? {
        machineAdmission,
        requesterSessionBootstrap: prepared.admitted,
        verifyMachineAdmissionCurrent: input.isCurrent,
      } : null;
    },
    invokeProjectFilesSource: async (child, signal) => {
      const { source, target } = SESSION_PROJECT_FILES_OPEN_CHILDREN_V1;
      const parsed = OpenProjectInputV1Schema.safeParse(child.input);
      const materialization = parsed.data?.materialization;
      const checkout = materialization?.kind === 'clone' && materialization.managedSessionCheckout ? materialization : undefined;
      // Either the folder that names a repository, or this Run's own checkout of one on this computer.
      const opensSource = child.action === source.action && child.role === source.role
        && parsed.data?.cloneSource && parsed.data.source.kind === 'folder';
      const opensCheckout = child.action === target.action && child.role === target.role
        && checkout && parsed.data?.machineId === input.transport.machineId;
      if (!parsed.success || !opensSource && !opensCheckout) {
        return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
      }
      const prepared = await prepare({ executionRunWorkflowRunId: input.runId,
        requesterWorkAttributionV1: input.requesterWorkAttributionV1 });
      if (!prepared || !machineAdmission) return { ok: false, errorCode: 'project_requester_credentials_unavailable',
        error: WORKFLOW_REQUESTER_UNAVAILABLE_MESSAGE };
      const requester = prepared.admitted;
      // Home admits a checkout for another person, or with a chosen App. The admission carries whose Git sign-in it uses.
      let requesterAccount: RequesterAccountActionContext | null | undefined;
      if (checkout && (checkout.gitHubApp || machineAdmission.actorAccountId !== machineAdmission.custodianAccountId)) {
        const { admitRunRepositoryOpen } = await import('@/providers/broker/githubAppCloneCredential');
        const opened = await admitRunRepositoryOpen({ credentials: input.credentials, requesterAccountId: requester.attribution.accountId,
          runId: input.runId, serverIdentityId: parsed.data.serverId, project: parsed.data, signal });
        if (!opened.ok) return opened;
        requesterAccount = await requester.projectRetainedActionAccountContext(opened.authorization, parsed.data.serverId, signal);
        if (!requesterAccount) return { ok: false, errorCode: 'project_requester_credentials_unavailable',
          error: WORKFLOW_REQUESTER_UNAVAILABLE_MESSAGE };
      }
      // This exact folder attachment belongs to the claimed Run. Project Open
      // still decides native folder access and owns the clone-source facts.
      try {
        const result = await input.transport.invoke(RPC_METHODS.PROJECTS_OPEN, parsed.data, {
          signal, admissionResult: { ok: true },
          localActionContext: { actionRequestId: input.runId, executionRunWorkflowRunId: input.runId,
            requesterWorkAttributionV1: requester.attribution,
            ...(requesterAccount ? { externalActionExecutionAuthorization: requesterAccount.authorization } : {}) },
          rpcContext: { requesterSessionBootstrap: requester, callerAuthority: 'account_automation',
            machineAdmission, verifyMachineAdmissionCurrent: input.isCurrent,
            sessionProjectOpenRows: { credentials: requester.credentials, serverId: parsed.data.serverId,
              sessionCustody: { serverId: requester.attribution.serverId, accountId: machineAdmission.actorAccountId,
                serverHttpBaseUrl: requester.serverHttpBaseUrl, isCurrent: () => requester.isCurrent(signal) } },
          },
        });
        return { ok: true, result };
      } finally { await requesterAccount?.dispose(); }
    },
    transport: {
      machineId: input.transport.machineId,
      workflowRunId: input.runId,
      ...(input.transport.prepareRequesterCredentials
        ? { prepareRequesterCredentials: input.transport.prepareRequesterCredentials } : {}),
      ...(input.transport.machineServiceAction ? { machineServiceAction: async request => {
        if (request.context.executionRunWorkflowRunId && !await prepare(request.context)) {
          return { kind: 'unavailable' as const, reason: 'admission_unavailable' as const };
        }
        return await input.transport.machineServiceAction!(request);
      } } : {}),
      // A Restart step reboots its own Machine at the installed lifecycle owner
      // with the Run's captured Home admission, as invoke does. Machine RPC would
      // drop the stamped Run id that excludes this Run's own live work.
      ...(input.transport.machineReboot ? { machineReboot: async request => {
        const prepared = await prepare(request.context);
        if (!prepared || !machineAdmission) return { kind: 'unavailable' as const, reason: 'admission_unavailable' as const };
        return await input.transport.machineReboot!({ ...request, context: { ...request.context,
          machineAdmission, verifyMachineAdmissionCurrent: input.isCurrent } });
      } } : {}),
      invoke: async (method, request, options) => {
        // Startup observation and retained-operation recovery already belong to
        // this captured Run, even when they have no local Action context.
        const local = options?.localActionContext ?? (input.requesterWorkAttributionV1 ? {
          executionRunWorkflowRunId: input.runId, requesterWorkAttributionV1: input.requesterWorkAttributionV1,
        } : undefined);
        const differentRun = options?.executionRunWorkflowRunId !== undefined
          && options.executionRunWorkflowRunId !== input.runId;
        if (!local && !differentRun) return await input.transport.invoke(method, request, options);
        const prepared = differentRun || !local ? null : await prepare(local);
        if (!prepared && method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE) {
          return { ok: false, code: 'project_requester_credentials_unavailable', actionHandlerInvocation: 'notStarted' };
        }
        if (!prepared) return { ok: false, errorCode: 'project_requester_credentials_unavailable',
          error: WORKFLOW_REQUESTER_UNAVAILABLE_MESSAGE,
          ...(method === SESSION_RPC_METHODS.EXECUTION_RUN_START
            ? { details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated') } : {}) };
        const caller = options?.localActionContext?.actionCaller;
        // The claimed host Run already owns this detached read on the custodian's
        // Machine. SCM still owns repository and native execution placement.
        const admittedComparison = method === RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE
          && caller?.kind === 'workflowRun' && caller.runId === input.runId && caller.authorization.principal.kind === 'host'
          && !options?.rpcContext?.sessionActionOrigin
          && machineAdmission?.role === 'manage'
          && machineAdmission.actorAccountId === machineAdmission.custodianAccountId
          && isDetachedComparisonCapture(request, input.transport.machineId);
        // Only this transport holds the active local claim validated by prepare.
        // The Run owner still selects records for the admitted requester and scope.
        const admittedDetachedRun = method.startsWith('execution.run.') && machineAdmission
          && !options?.rpcContext?.sessionActionOrigin;
        // The Run's captured Home admission is the receiving Machine admission
        // native owners require, as Home's stamp is for the same direct Action.
        return await input.transport.invoke(method, request, { ...options,
          ...(admittedDetachedRun ? { localActionContext: { ...options?.localActionContext, ...local } } : {}),
          ...(admittedComparison || admittedDetachedRun
            ? { admissionResult: { ok: true as const, admittedHostWorkflowRequester: machineAdmission } } : {}),
          rpcContext: { requesterSessionBootstrap: prepared.admitted, callerAuthority: 'account_automation',
            machineAdmission, verifyMachineAdmissionCurrent: input.isCurrent } });
      },
    },
    dispose: async () => {
      lifetime.abort();
      await (await requester)?.cleanupOnFailure();
    },
  };
}
