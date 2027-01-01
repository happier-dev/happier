import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import type { CliActionDepsParams } from './types';
import type { CliMachineActionCall, CliOriginalAccountMachineActionDispatch } from './machineTransport';
import type { CliProjectAdmission } from './projectAdmission';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { hasStoredSessionCredentialProvenance } from '@/persistence';
import { WorkspaceSyncRelationshipsListRpcResultV1Schema, WorkspaceSyncConflictPageV1Schema, WorkspaceSyncConflictInspectRpcResultV1Schema, WorkspaceSyncConflictResolutionResultV1Schema, WorkspaceSyncRelationshipDisableActionOutputV1Schema, WorkspaceSyncRelationshipEnableActionOutputV1Schema, WorkspaceSyncRelationshipFlushActionOutputV1Schema, WorkspaceSyncRelationshipIdV1Schema, WorkspaceSyncRelationshipTerminateActionOutputV1Schema, WorkspaceSyncRelationshipTerminateRpcResultV1Schema, WorkspaceSyncStatusV1Schema } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { resolveWorkspaceSyncExecutionMachineIdV1, resolveWorkspaceSyncReadControllerV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ActionApprovalRequestCreatedResultAnswerSchema, ActionOperationAcceptedResultSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { forwardHandoffTargetReplacementApprovalV1 } from '@happier-dev/protocol/sessions/control/handoff/handoffTargetReplacementApprovalV1';
import type { resolveWorkspaceRefById } from '@/workspaces/workspaceRefsV1';
import { readRequesterWorkspaceSyncRows } from '@/daemon/sessionEncryption/requesterAccountActionContext';

/** The computer answers a tool caller with the receipt of its running work, or with the question it asks first. */
const ConflictResolveAnswerSchema = z.union([WorkspaceSyncConflictResolutionResultV1Schema,
  ActionOperationAcceptedResultSchema, ActionApprovalRequestCreatedResultAnswerSchema]);

export function createCliWorkspaceSyncActionDeps(
  params: Pick<CliActionDepsParams, 'credentials' | 'serverIdentityId' | 'machineActionDirectTargetTransport'>,
  { actionHomeId, callMachineAction, dispatchOriginalAccountMachineAction, normalizeStringValue, notSupported, projectHomeAdmission, projectHomeId, readProjectRows, readRecord, resolveProjectHomeIdentity }: Readonly<{
    actionHomeId: string;
    callMachineAction: CliMachineActionCall;
    dispatchOriginalAccountMachineAction: CliOriginalAccountMachineActionDispatch;
    normalizeStringValue: (value: unknown) => string | null;
    notSupported: () => never;
    projectHomeAdmission: CliProjectAdmission['projectHomeAdmission'];
    projectHomeId: string;
    readProjectRows: CliProjectAdmission['readProjectRows'];
    readRecord: (value: unknown) => Record<string, unknown>;
    resolveProjectHomeIdentity: CliProjectAdmission['resolveProjectHomeIdentity'];
  }>,
): Pick<ActionExecutorDeps, 'workspaceSyncRelationshipObserveCreation' | 'workspaceSyncRelationshipCreate' | 'workspaceSyncRelationshipTerminate' | 'workspaceSyncRelationshipDisable' | 'workspaceSyncRelationshipEnable' | 'workspaceSyncRelationshipFlush' | 'workspaceSyncConflictResolve' | 'workspaceSyncRelationshipsList' | 'workspaceSyncConflictsList' | 'workspaceSyncConflictInspect'> {

  const resolveWorkspaceSyncReadController = async (input: Readonly<{
    controllerMachineId?: string;
    workspaceRefId?: string;
    relationshipId?: string;
  }>, signal?: AbortSignal): Promise<string> => {
    if (!params.credentials) {
      throw Object.assign(new Error('Workspace sync read requires an authenticated Account'), { code: 'not_authenticated' });
    }
    const { workspaceRefs, relationships } = input.workspaceRefId || input.relationshipId
      ? await readProjectRows({ kinds: ['workspace-ref', 'relationship-graph'] }, signal)
      : { workspaceRefs: [], relationships: [] };
    const relationship = input.relationshipId ? relationships.find(entry => entry.relationshipId === input.relationshipId) : undefined;
    const selectedRefId = input.workspaceRefId ?? relationship?.alphaWorkspaceRefId;
    const { resolveWorkspaceRefById } = await import("@/workspaces/workspaceRefsV1");
    const selectedRef = selectedRefId ? resolveWorkspaceRefById(workspaceRefs, selectedRefId, params.serverIdentityId ?? projectHomeId)
      ?? resolveWorkspaceRefById(workspaceRefs, selectedRefId) : null;
    const currentServerId = selectedRef?.serverId ?? params.serverIdentityId ?? projectHomeId;
    const denied = await projectHomeAdmission(currentServerId);
    if (denied) throw Object.assign(new Error(denied.errorCode), { code: denied.errorCode });
    return resolveWorkspaceSyncReadControllerV1({ ...input, workspaceRefs, relationships, serverId: currentServerId });
  };
  const dispatchOriginalControllerAction = async <T>(
    actionId:
      | 'workspace.sync.relationship.terminate'
      | 'workspace.sync.relationship.disable'
      | 'workspace.sync.relationship.enable'
      | 'workspace.sync.relationship.flush'
      | 'workspace.sync.conflict.resolve'
      | typeof WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1,
    input: Readonly<{ controllerMachineId: string }>,
    outputSchema: Readonly<{ parse: (value: unknown) => T }>,
    context: ActionExecutorContext | undefined,
    signal?: AbortSignal,
  ): Promise<T | { ok: false; errorCode: string; error: string } | null> => {
    if (
      !context
      || !params.credentials
      || !hasStoredSessionCredentialProvenance(params.credentials)
      || (context.actionCaller && context.actionCaller.kind !== 'host')
      || context.externalActionExecutionAuthorization
      || context.externalActionCredential
      || params.machineActionDirectTargetTransport?.machineId === input.controllerMachineId
    ) {
      return null;
    }
    const execution = await dispatchOriginalAccountMachineAction({
      actionId,
      machineId: input.controllerMachineId,
      input,
      context: context.actionRequestId ? context : { ...context, actionRequestId: randomUUID() },
      ...(signal ? { signal } : {}),
    });
    if (!execution) return null;
    return execution.ok ? outputSchema.parse(execution.result) : execution;
  };
  return {
    workspaceSyncRelationshipObserveCreation: async ({ input, operationId, serverId, signal }) => {
      const denied = await projectHomeAdmission(serverId);
      if (denied) throw Object.assign(new Error(denied.errorCode), { code: denied.errorCode });
      const homeIdentityId = await resolveProjectHomeIdentity();
      const rows = await readProjectRows({ kinds: ['workspace-ref'], serverId: homeIdentityId }, signal);
      const { resolveWorkspaceRefById } = await import('@/workspaces/workspaceRefsV1');
      const source = resolveWorkspaceRefById(rows.workspaceRefs, input.sourceWorkspaceRefId, homeIdentityId);
      if (!source) throw Object.assign(new Error('workspace_ref_not_ready'), { code: 'workspace_ref_not_ready' });
      const { WorkspaceSyncRelationshipCreationObservationV1Schema } = await import('@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas');
      return WorkspaceSyncRelationshipCreationObservationV1Schema.parse(await callMachineAction({ machineId: resolveWorkspaceSyncExecutionMachineIdV1(source),
        serverId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATION_OBSERVE,
        request: { v: 1, operationId, actionInput: input }, exactMachine: true, ...(signal ? { signal } : {}) }));
    },
    workspaceSyncRelationshipCreate: async ({
      input,
      operationId,
      serverIdentityId,
      serverId,
      targetReplacementApproval,
      targetReplacementApprovalReceiptId,
      context,
      signal,
    }) => {
      if (!params.credentials) return notSupported();
      // Linking runs on the machine that hosts the selected source Workspace.
      // Its address comes from current Account rows, never from the caller.
      const requestedServerId = normalizeStringValue(serverId);
      const denied = await projectHomeAdmission(requestedServerId ?? actionHomeId);
      if (denied) return denied;
      // Action contexts carry a device-local profile in `serverId`, while
      // WorkspaceRefs are keyed by the stable Home identity when available.
      // Admission accepts either identifier; domain lookup must use the Home.
      const currentServerId = normalizeStringValue(serverIdentityId) ?? await resolveProjectHomeIdentity();
      // An encrypted guest's device sent this link's folders; this computer can't read them from that Account.
      const rows = readRequesterWorkspaceSyncRows(context?.externalActionExecutionAuthorization)
        ?? await readProjectRows({ kinds: ['workspace-ref'], serverId: currentServerId }, signal);
      const { resolveWorkspaceRefById } = await import('@/workspaces/workspaceRefsV1');
      const source = resolveWorkspaceRefById(rows.workspaceRefs, input.sourceWorkspaceRefId, currentServerId)
        ?? (serverId === undefined && params.serverIdentityId === undefined
          ? resolveWorkspaceRefById(rows.workspaceRefs, input.sourceWorkspaceRefId) : null);
      if (!source) {
        return { ok: false, errorCode: 'workspace_ref_not_ready', error: 'workspace_ref_not_ready' };
      }
      const sourceDenied = await projectHomeAdmission(source.serverId);
      if (sourceDenied) return sourceDenied;
      return await callMachineAction({
        machineId: resolveWorkspaceSyncExecutionMachineIdV1(source),
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIP_CREATE,
        request: {
          v: 1,
          operationId,
          actionInput: input,
          ...forwardHandoffTargetReplacementApprovalV1({ targetReplacementApproval, targetReplacementApprovalReceiptId }),
        },
        context,
        effectActionId: 'replaceRelationshipId' in input ? 'workspace.sync.relationship.replace' : 'workspace.sync.relationship.create',
        exactMachine: true,
        ...(signal ? { signal } : {}),
      });
    },
    workspaceSyncRelationshipTerminate: async ({ input, serverId, context, signal }) => {
      if (!params.credentials) return notSupported();
      const denied = await projectHomeAdmission(serverId ?? actionHomeId);
      if (denied) return denied;
      const dispatched = await dispatchOriginalControllerAction(
        'workspace.sync.relationship.terminate',
        input,
        WorkspaceSyncRelationshipTerminateActionOutputV1Schema,
        context,
        signal,
      );
      if (dispatched !== null) return dispatched;
      const response = await callMachineAction({
        machineId: input.controllerMachineId,
        serverId: actionHomeId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_TERMINATE,
        context, effectActionId: 'workspace.sync.relationship.terminate',
        request: WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: input.relationshipId }),
        exactMachine: true,
        ...(signal ? { signal } : {}),
      });
      const parsed = WorkspaceSyncRelationshipTerminateRpcResultV1Schema.safeParse(response);
      if (!parsed.success) throw Object.assign(new Error('Invalid Workspace Sync terminate response'), { code: 'action_failed' });
      const { uncheckedMachineIds } = parsed.data;
      return { v: 1 as const, relationshipId: input.relationshipId, terminated: true as const,
        ...(uncheckedMachineIds ? { uncheckedMachineIds } : {}) };
    },
    workspaceSyncRelationshipDisable: async ({ input, serverId, context, signal }) => {
      if (!params.credentials) return notSupported();
      const denied = await projectHomeAdmission(serverId ?? actionHomeId);
      if (denied) return denied;
      const dispatched = await dispatchOriginalControllerAction(
        'workspace.sync.relationship.disable',
        input,
        WorkspaceSyncRelationshipDisableActionOutputV1Schema,
        context,
        signal,
      );
      if (dispatched !== null) return dispatched;
      const response = await callMachineAction({
        machineId: input.controllerMachineId,
        serverId: actionHomeId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_PAUSE,
        context, effectActionId: 'workspace.sync.relationship.disable',
        request: WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: input.relationshipId }),
        exactMachine: true,
        ...(signal ? { signal } : {}),
      });
      if (readRecord(response).ok !== true) throw Object.assign(new Error('Invalid Workspace Sync pause response'), { code: 'action_failed' });
      return { v: 1 as const, relationshipId: input.relationshipId, enabled: false as const };
    },
    workspaceSyncRelationshipEnable: async ({ input, serverId, context, signal }) => {
      if (!params.credentials) return notSupported();
      const denied = await projectHomeAdmission(serverId ?? actionHomeId);
      if (denied) return denied;
      const dispatched = await dispatchOriginalControllerAction(
        'workspace.sync.relationship.enable',
        input,
        WorkspaceSyncRelationshipEnableActionOutputV1Schema,
        context,
        signal,
      );
      if (dispatched !== null) return dispatched;
      const response = await callMachineAction({
        machineId: input.controllerMachineId,
        serverId: actionHomeId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_RESUME,
        context, effectActionId: 'workspace.sync.relationship.enable',
        request: WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: input.relationshipId }),
        exactMachine: true,
        ...(signal ? { signal } : {}),
      });
      if (readRecord(response).ok !== true) throw Object.assign(new Error('Invalid Workspace Sync resume response'), { code: 'action_failed' });
      return { v: 1 as const, relationshipId: input.relationshipId, enabled: true as const };
    },
    workspaceSyncRelationshipFlush: async ({ input, serverId, context, signal }) => {
      if (!params.credentials) return notSupported();
      const denied = await projectHomeAdmission(serverId ?? actionHomeId);
      if (denied) return denied;
      const dispatched = await dispatchOriginalControllerAction(
        'workspace.sync.relationship.flush',
        input,
        WorkspaceSyncRelationshipFlushActionOutputV1Schema,
        context,
        signal,
      );
      if (dispatched !== null) return dispatched;
      const response = await callMachineAction({
        machineId: input.controllerMachineId,
        serverId: actionHomeId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_FLUSH,
        context, effectActionId: 'workspace.sync.relationship.flush',
        request: WorkspaceSyncRelationshipIdV1Schema.parse({ relationshipId: input.relationshipId }),
        exactMachine: true,
        ...(signal ? { signal } : {}),
      });
      return { v: 1 as const, relationshipId: input.relationshipId,
        status: WorkspaceSyncStatusV1Schema.parse(readRecord(response).status) };
    },
    workspaceSyncConflictResolve: async ({ actionReceiptId, input, context, signal }) => {
      if (!params.credentials) {
        throw Object.assign(new Error('Workspace sync resolution requires an authenticated Account'), { code: 'not_authenticated' });
      }
      const dispatched = await dispatchOriginalControllerAction('workspace.sync.conflict.resolve', input,
        ConflictResolveAnswerSchema, context, signal);
      if (dispatched && 'ok' in dispatched) throw createActionExecuteFailureError(dispatched);
      if (dispatched) return dispatched;
      return WorkspaceSyncConflictResolutionResultV1Schema.parse(await callMachineAction({
        machineId: input.controllerMachineId,
        context, effectActionId: 'workspace.sync.conflict.resolve',
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_RESOLVE,
        request: { actionReceiptId, actionInput: input },
        ...(signal ? { signal } : {}),
      }));
    },
    workspaceSyncRelationshipsList: async ({ input, context, signal }) => {
      const machineId = await resolveWorkspaceSyncReadController(input, signal);
      return WorkspaceSyncRelationshipsListRpcResultV1Schema.parse(await callMachineAction({
        machineId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST,
        context, effectActionId: 'workspace.sync.relationships.list',
        request: { ...(input.workspaceRefId ? { workspaceRefId: input.workspaceRefId } : {}),
          ...(input.relationshipIds === undefined ? {} : { relationshipIds: input.relationshipIds }) },
        ...(signal ? { signal } : {}),
      }));
    },
    workspaceSyncConflictsList: async ({ input, context, signal }) => {
      const machineId = await resolveWorkspaceSyncReadController(input, signal);
      return WorkspaceSyncConflictPageV1Schema.parse(await callMachineAction({
        machineId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICTS_LIST,
        context, effectActionId: 'workspace.sync.conflicts.list',
        request: { relationshipId: input.relationshipId, limit: input.limit, ...(input.cursor ? { cursor: input.cursor } : {}) },
        ...(signal ? { signal } : {}),
      }));
    },
    workspaceSyncConflictInspect: async ({ input, context, signal }) => {
      // A signed request already runs on the computer it names; the asking person's folder list is not this Account's.
      const signedHere = context?.externalActionExecutionAuthorization !== undefined && input.controllerMachineId !== undefined
        && params.machineActionDirectTargetTransport?.machineId === input.controllerMachineId;
      const machineId = signedHere ? input.controllerMachineId! : await resolveWorkspaceSyncReadController(input, signal);
      const dispatched = await dispatchOriginalControllerAction(WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1,
        { ...input, controllerMachineId: machineId }, WorkspaceSyncConflictInspectRpcResultV1Schema, context, signal);
      if (dispatched && 'ok' in dispatched) throw createActionExecuteFailureError(dispatched);
      if (dispatched) return dispatched;
      return WorkspaceSyncConflictInspectRpcResultV1Schema.parse(await callMachineAction({
        machineId,
        method: RPC_METHODS.DAEMON_WORKSPACE_SYNC_CONFLICT_INSPECT,
        context, effectActionId: WORKSPACE_SYNC_CONFLICT_INSPECT_ACTION_ID_V1,
        request: {
          workspaceRefId: input.workspaceRefId,
          path: input.path,
          ...(input.preview ? { preview: input.preview } : {}),
        },
        ...(signal ? { signal } : {}),
      }));
    },
  };
}
