import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskWorkflowPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { WorkflowActionPolicyContextFields } from '@/daemon/workflows/workflowActionContext';
import { isTodoWorkSpendingTakerV1, todoWorkSpendingNoticeV1 } from '@happier-dev/protocol/todos/todoWorkSpendingV1';
import type { CliActionDepsParams } from './types';
import { applyTodoSessionLinkV1, TodoSessionLinkErrorV1, TodoSessionLinkInputV1Schema, resolveTodoSessionLinkInputV1, projectTodoSessionLinkFailureV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { executeInternalTaskAction, executeInternalTaskReorder } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { randomUUID } from 'node:crypto';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { configuration } from '@/configuration';
import { REVIEW_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readInitiatingActionCallerV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { readAdmittedActionRequesterAccountId } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readRequesterTokenAccountKvCredentials, requireSignedRequesterAccountContentCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliTaskResourceOptions, createCliTaskResourceClient } from '@/api/client/taskResourceTransport';
import { createTaskResourceSessionLinkPortV1 } from '@happier-dev/protocol/todos/todoActionOperationsV1';
export function createCliTasksActionDeps(
  params: Pick<CliActionDepsParams, 'credentials' | 'serverId'>,
  { homeAccountId, resolveServerRequestHeaders, todoHomeBaseUrl, todoHomeServerId, actionHomeId, readWorkflowActionReplayPolicy, readDeps }: Readonly<{
    homeAccountId: string | null;
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    todoHomeBaseUrl: string;
    todoHomeServerId: string;
    actionHomeId: string;
    readWorkflowActionReplayPolicy: (context: ActionExecutorContext) => Promise<WorkflowActionPolicyContextFields | null>;
    readDeps: () => ActionExecutorDeps;
  }>,
): Pick<ActionExecutorDeps, 'internalTaskAction' | 'listReorder' | 'todoSessionLink'> {
  return {
    internalTaskAction: async ({ actionId, input, context, claimant, acceptanceAuthor, linkedEvidence, readOutsideBlockers, shares, signal, workflowTakeRunId }) => {
      const savesWorkflowPlan = actionId === INTERNAL_TASK_CREATE_ACTION_ID_V1
        && InternalTaskWorkflowPlanCreateInputSchema.safeParse(input).success;
      const workflowPlanSave = savesWorkflowPlan && (context.workflowPlanSave ?? (context.approvedActionReplay
        ? (await readWorkflowActionReplayPolicy(context))?.workflowPlanSave : undefined));
      if (savesWorkflowPlan && !workflowPlanSave) return { status: 'refused', reason: 'invalid_input' };
      const authorization = context?.externalActionExecutionAuthorization;
      const tokenCreate = !workflowPlanSave && actionId === INTERNAL_TASK_CREATE_ACTION_ID_V1 && authorization && 'credentialId' in authorization.binding
        ? authorization : undefined;
      const requesterAccountId = workflowPlanSave ? workflowPlanSave.requesterAccountId
        : readAdmittedActionRequesterAccountId(context) ?? context?.expectedAccountId;
      const otherRequester = !tokenCreate && requesterAccountId !== undefined && requesterAccountId !== homeAccountId;
      const custody = otherRequester && authorization?.binding.accountId === requesterAccountId && authorization
        ? requireSignedRequesterAccountContentCredentials(authorization) : undefined;
      if (otherRequester && (!custody?.ok || authorization?.binding.serverIdentityId !== actionHomeId)) {
        return { status: 'refused', reason: 'task_scope_mismatch' };
      }
      const credentials = tokenCreate ? readRequesterTokenAccountKvCredentials(tokenCreate)
        : custody?.ok ? custody.credentials : params.credentials;
      const accountId = tokenCreate ? tokenCreate.binding.accountId : requesterAccountId ?? homeAccountId;
      const reviewFix = authorization?.binding.actionId === REVIEW_APPLY_ACTION_ID_V1 && authorization.binding.sessionActionOrigin
        ? authorization : undefined;
      const requesterHttp = tokenCreate?.requesterHttpProjection ?? reviewFix?.requesterHttpProjection;
      const authorize = async (request: Readonly<{ method: string; path: string; body?: unknown }>) => {
        if (!requesterHttp) return resolveServerRequestHeaders(context, actionId, request);
        if (!await requesterHttp.isCurrent()) return null;
        return requesterHttp.createRequestHeaders({ ...request, effectActionId: actionId, ...(signal ? { signal } : {}) });
      };
      if (!credentials || !accountId || tokenCreate && (!requesterHttp || requesterHttp.accountId !== accountId
        || requesterHttp.serverIdentityId !== actionHomeId
        || requesterHttp.serverHttpBaseUrl.replace(/\/+$/, '') !== todoHomeBaseUrl.replace(/\/+$/, ''))) {
        return { status: 'unavailable' };
      }
      const shouldContinue = () => !signal?.aborted
        && (params.serverId !== undefined || configuration.activeServerId === todoHomeServerId);
      const requireCurrent = () => {
        if (!shouldContinue()) throw Object.assign(new Error('task_scope_mismatch'), { code: 'task_scope_mismatch' });
      };
      const { createCliAccountKvJsonCollectionTransport, withCliReadRecoveryHistory } = await import('@/api/client/accountKvJsonTransport');
      const caller = readInitiatingActionCallerV1(context?.actionCaller);
      const workflowAutomationCause = context?.workflowAutomationCause
        ?? (caller?.kind === 'workflowRun' && 'automation' in caller ? caller.automation?.cause
          : caller?.kind === 'automationRun' ? caller.cause : undefined);
      const run = (readHistory?: ResourceDataKeyHistory) => executeInternalTaskAction({
        actionId, input, scope: { serverId: actionHomeId, accountId }, requireCurrent, createId: randomUUID,
        ...(workflowPlanSave ? { workflowPlanOrigin: workflowPlanSave.origin } : {}),
        claimant, acceptanceAuthor, linkedEvidence, shares, admittedTaskStart: context?.admittedTaskStart, workflowAutomationCause, workflowTakeRunId,
        ...(!tokenCreate && readOutsideBlockers ? { readOutsideBlockers } : {}),
        ...(context && isTodoWorkSpendingTakerV1(acceptanceAuthor) && !tokenCreate ? {
          spending: {
            check: async request => await readDeps().usageActions?.checkWorkSpendingLimitV1?.(request, context)
              ?? { status: 'limit_not_known_here' },
            notice: async notice => {
              await readDeps().notificationsNotifyMe?.(todoWorkSpendingNoticeV1(notice), {
                surface: context.surface, serverId: context.serverId, serverIdentityId: notice.scope.serverId,
                runtimeAccountId: notice.scope.accountId,
              });
            },
          },
        } : {}),
        ...(!tokenCreate ? { resources: createCliTaskResourceOptions({ credentials, accountId, serverBaseUrl: todoHomeBaseUrl,
          requireCurrent, signal, readHistory, resolveAuthorizationHeaders: authorize }) } : {}),
        port: createCliAccountKvJsonCollectionTransport({ credentials, serverBaseUrl: todoHomeBaseUrl, signal, shouldContinue,
          readHistory: readHistory ?? null,
          resolveAuthorizationHeaders: async request => {
            requireCurrent();
            return authorize(request);
          },
        }),
      });
      // A shared Task's key can still be sealed for a recovery key its owner has replaced. The Home decides which writes need the refreshed copy.
      if (tokenCreate) return run();
      return withCliReadRecoveryHistory({ credentials, serverBaseUrl: todoHomeBaseUrl, signal, shouldContinue,
        allowUnavailableHistory: actionId === 'tasks.internal.list',
        resolveAuthorizationHeaders: () => authorize({
          method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
        }),
      }, run);
    },
    listReorder: async ({ actionId, input, context, signal }) => {
      if (actionId !== 'tasks.internal.reorder' || !params.credentials || !homeAccountId) return { status: 'unavailable' };
      const requireCurrent = () => {
        if (signal?.aborted || (params.serverId === undefined && configuration.activeServerId !== todoHomeServerId)) {
          throw Object.assign(new Error('task_scope_mismatch'), { code: 'task_scope_mismatch' });
        }
      };
      const { createCliAccountKvJsonCollectionTransport } = await import("@/api/client/accountKvJsonTransport");
      return executeInternalTaskReorder({ input, scope: { serverId: actionHomeId, accountId: homeAccountId }, requireCurrent,
        resources: createCliTaskResourceOptions({ credentials: params.credentials, accountId: homeAccountId, serverBaseUrl: todoHomeBaseUrl,
          requireCurrent, signal, resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, actionId, request) }),
        port: createCliAccountKvJsonCollectionTransport({ credentials: params.credentials, serverBaseUrl: todoHomeBaseUrl, signal,
          shouldContinue: () => !signal?.aborted && (params.serverId !== undefined || configuration.activeServerId === todoHomeServerId),
          resolveAuthorizationHeaders: request => { requireCurrent(); return resolveServerRequestHeaders(context, actionId, request); },
        }),
      });
    },
    todoSessionLink: async ({ input, context, signal }) => {
      const parsed = TodoSessionLinkInputV1Schema.safeParse(input);
      if (!parsed.success) return { status: 'refused', reason: 'invalid_input' };
      if (!params.credentials || !homeAccountId) return { status: 'unavailable' };
      // The executor's captured Home/credentials are the Account authority, not a caller-supplied URL.
      const requireCurrent = () => {
        if (signal?.aborted || (params.serverId === undefined && configuration.activeServerId !== todoHomeServerId)) {
          throw new TodoSessionLinkErrorV1('task_scope_mismatch');
        }
      };
      try {
        const intent = resolveTodoSessionLinkInputV1(parsed.data, { serverId: actionHomeId, accountId: homeAccountId });
        requireCurrent();
        const { createCliAccountKvJsonTransport } = await import("@/api/client/accountKvJsonTransport");
        const personalPort = createCliAccountKvJsonTransport({
          credentials: params.credentials, key: `todo.${intent.taskId}`,
          serverBaseUrl: todoHomeBaseUrl,
          ...(signal ? { signal } : {}),
          resolveAuthorizationHeaders: request => {
            requireCurrent();
            return resolveServerRequestHeaders(context, 'tasks.internal.session.link', request);
          },
        });
        const client = createCliTaskResourceClient({ credentials: params.credentials, accountId: homeAccountId,
          serverBaseUrl: todoHomeBaseUrl, requireCurrent, signal,
          resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, 'tasks.internal.session.link', request) });
        await applyTodoSessionLinkV1(intent, createTaskResourceSessionLinkPortV1(client,
          { ownerAccountId: intent.ownerAccountId ?? homeAccountId, taskId: intent.taskId },
          { accountId: homeAccountId, port: personalPort }), { requireCurrent });
        return { status: intent.linked === false ? 'unlinked' : 'linked' };
      } catch (error) { return projectTodoSessionLinkFailureV1(error); }
    },
  };
}
