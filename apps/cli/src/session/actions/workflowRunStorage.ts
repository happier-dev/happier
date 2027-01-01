import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { CliActionDepsParams } from './cliActionDeps/types';
import { isWorkflowRunExecutorStorageOperationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { readHostAdmittedReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { BACKUP_RECEIVER_SETUP_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createWorkflowRunStorageClient } from '@/daemon/workflows/workflowRunStorageClient';
import { readActiveMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import type { WorkflowAccountRunActionDeps } from '@happier-dev/protocol';
import type { ReadCombinedRunHostV1, WorkflowCombinedRunStartV1 } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';


export type CliWorkflowRequestHeaders = (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
export type CliWorkflowCurrentSessionValue = (key: 'path' | 'host' | 'machineId', signal?: AbortSignal) => Promise<string | null>;
export type CliWorkflowRunStorageFactory = (caller?: Readonly<{ actionId: string; context: ActionExecutorContext }>
  | (Pick<WorkflowCombinedRunStartV1, 'parent' | 'context'> & Readonly<{ start?: undefined }>) | WorkflowCombinedRunStartV1,
  retainedRequesterContext?: ActionExecutorContext, readHost?: ReadCombinedRunHostV1, approvalRunToken?: string) => WorkflowAccountRunActionDeps['storage'];
export type CliWorkflowRunStorage = Readonly<{
  workflowRunServerHttpBaseUrl: string;
  createWorkflowRunStorage: CliWorkflowRunStorageFactory;
  workflowRunStorage: WorkflowAccountRunActionDeps['storage'];
}>;
export async function readWorkflowRunCoordinator(params: Readonly<{
  token: string;
  serverHttpBaseUrl: string;
  runId: string;
  accountId: string;
  originSessionId?: string;
  signal?: AbortSignal;
}>) {
  const { token, serverHttpBaseUrl, runId, accountId, originSessionId, signal } = params;
  const raw = await createWorkflowRunStorageClient({ token, serverHttpBaseUrl })
    .execute({ operation: 'get', runId }, signal ? { signal } : undefined);
  const run = raw !== null && typeof raw === 'object' && 'run' in raw ? WorkflowRunSummaryV1Schema.safeParse(raw.run) : null;
  if (!run?.success || run.data.id !== runId || run.data.ownerAccountId !== accountId
    || (originSessionId && run.data.origin.originSessionId !== originSessionId)) return null;
  return run.data.machineId;
}

export function createCliWorkflowRunStorage(
  params: Pick<CliActionDepsParams, 'token' | 'serverHttpBaseUrl' | 'workflowHomeReadConnection'>,
  resolveCurrentSessionValue: CliWorkflowCurrentSessionValue,
  resolveServerRequestHeaders: CliWorkflowRequestHeaders,
  normalizeStringValue: (value: unknown) => string | null,
): CliWorkflowRunStorage {

  const workflowRunServerHttpBaseUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  const createWorkflowRunStorage: CliWorkflowRunStorageFactory = (caller, retainedRequesterContext, readHost, approvalRunToken) => {
    // Automatic checks retain the admitted parent's private Account/Home;
    // the internal Workflow child cannot spend the parent as a new effect.
    // Private Account custody retains ordinary Run access. HTTP-only callers
    // spend their admitted signed parent rather than the installed Account.
    const combined = caller && 'parent' in caller ? caller : undefined;
    const readCombinedPlacement = combined?.start
      ? async () => (await import('@happier-dev/protocol/actions/executor/workflowRunActions')).resolveWorkflowCombinedRunPlacementV1(
        combined, combined.start.runId, readHost, directory => resolveCanonicalAbsolutePath(directory)?.path ?? null)
      : undefined;
    let combinedPlacement: ReturnType<NonNullable<typeof readCombinedPlacement>> | undefined;
    const requester = retainedRequesterContext
      ? readRequesterAccountActionTransportContext(retainedRequesterContext.externalActionExecutionAuthorization)
      : combined ? readRequesterAccountActionContext(combined.context.externalActionExecutionAuthorization) : null;
    const backupReceiverSetup = combined?.parent.actionId === BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply.action
      && readHostAdmittedReviewedChildV1(combined.context)?.role === BACKUP_RECEIVER_SETUP_CHILDREN_V1.apply.role;
    const requesterHttp = backupReceiverSetup || !requester && !retainedRequesterContext
      ? combined?.context.externalActionExecutionAuthorization?.requesterHttpProjection : undefined;
    // The existing Account socket supplies content-free wakes only; every
    // signed request below retains its original requester effect authority.
    const token = approvalRunToken ?? requester?.credentials.token ?? params.token;
    const serverHttpBaseUrl = requester?.serverHttpBaseUrl ?? requesterHttp?.serverHttpBaseUrl ?? workflowRunServerHttpBaseUrl;
    // Select the admitted requester here; Home authorizes each storage request.
    // An observation gap cannot revoke the starter's already-admitted Run.
    // Content mode and keys remain the encryption owner's decision.
    const assertRetainedRequester = () => {
      const context = retainedRequesterContext ?? combined?.context;
      if (backupReceiverSetup ? !requesterHttp : context && (context.externalActionExecutionAuthorization || context.externalActionCredential)
        && !requester && !requesterHttp) {
        throw Object.assign(new Error('run_access_denied'), { code: 'run_access_denied' });
      }
    };
    const storage: WorkflowAccountRunActionDeps['storage'] = {
    supportsTestFilms: signal => {
      assertRetainedRequester();
      return createWorkflowRunStorageClient({ token, serverHttpBaseUrl }).supportsTestFilms(signal);
    },
    observeChanges: (runId, onChange, onError, options) => {
      if (!combined && !retainedRequesterContext) return createWorkflowRunStorageClient({ token, serverHttpBaseUrl }).observeChanges(runId, onChange, onError, options);
      let disposed = false;
      let observation: ReturnType<ReturnType<typeof createWorkflowRunStorageClient>['observeChanges']> | undefined;
      const failed = (error: unknown) => {
        if (disposed) return;
        disposed = true;
        void observation?.dispose().catch(onError);
        onError(error);
      };
      const started = (async () => {
        assertRetainedRequester();
        if (disposed) return;
        observation = createWorkflowRunStorageClient({ token, serverHttpBaseUrl }).observeChanges(runId, () => {
          if (!disposed) onChange();
        }, failed, options);
      })().catch(failed);
      return { dispose: async () => { disposed = true; await started; await observation?.dispose(); } };
    },
    execute: async (operation, options) => {
      assertRetainedRequester();
      let machineId: string | undefined;
      const placement = readCombinedPlacement && await (combinedPlacement ??= readCombinedPlacement());
      if (placement?.receiverRunId && placement.receiverRunId !== operation.runId) {
        throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable',
          details: { code: 'target_unavailable', reason: 'target_binding_mismatch' } });
      }
      const authorizationMachineId = placement?.receiverRunId ? placement.project.machineId
        : caller?.context.externalActionExecutionAuthorization?.binding.machineId;
      if (isWorkflowRunExecutorStorageOperationV1(operation.operation) || authorizationMachineId) {
        const publisherMachineId = normalizeStringValue(options?.publisherMachineId);
        const operationMachineId = publisherMachineId ?? (typeof operation.machineId === 'string' && operation.machineId.trim()
          ? operation.machineId.trim()
          : null);
        if (authorizationMachineId && operationMachineId && authorizationMachineId !== operationMachineId) {
          throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable',
            details: { code: 'target_unavailable', reason: 'target_binding_mismatch' } });
        }
        const resolvedMachineId = operationMachineId ?? authorizationMachineId ?? await readActiveMachineId() ?? await resolveCurrentSessionValue('machineId');
        if (!resolvedMachineId) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable',
          details: { code: 'target_unavailable', reason: 'publisher_machine_unavailable' } });
        machineId = resolvedMachineId;
      }
      return await createWorkflowRunStorageClient({
        token,
        ...(machineId ? { machineId } : {}),
        serverHttpBaseUrl,
        ...(serverHttpBaseUrl === workflowRunServerHttpBaseUrl ? { homeReadConnection: params.workflowHomeReadConnection } : {}),
        ...(!approvalRunToken && caller && 'actionId' in caller && !retainedRequesterContext ? { resolveAuthorizationHeaders: (request) => resolveServerRequestHeaders(caller.context, caller.actionId, request) }
          : combined && requesterHttp ? { resolveAuthorizationHeaders: (request) => backupReceiverSetup
            ? requesterHttp.createRequestHeaders({ ...request, effectActionId: combined.parent.actionId,
                ...(options?.signal ? { signal: options.signal } : {}) })
            : resolveServerRequestHeaders(combined.context, combined.parent.actionId, request) }
          : combined && combined.context.externalActionExecutionAuthorization
            && combined.context.externalActionExecutionAuthorization.binding.accountId
              !== combined.context.externalActionExecutionAuthorization.binding.custodianAccountId
            ? { resolveAuthorizationHeaders: (request) => resolveServerRequestHeaders(combined.context, combined.parent.actionId, request) } : {}),
      }).execute(
        operation as Parameters<ReturnType<typeof createWorkflowRunStorageClient>['execute']>[0],
        { ...(options?.signal ? { signal: options.signal } : {}),
          ...(operation.operation === 'wait' && options?.onTransportIssued ? { onTransportIssued: options.onTransportIssued } : {}),
          ...(authorizationMachineId ? { publisherMachineId: machineId } : {}) },
      );
    },
    };
    return storage;
  };
  const workflowRunStorage = createWorkflowRunStorage();
  return { workflowRunServerHttpBaseUrl, createWorkflowRunStorage, workflowRunStorage };
}
