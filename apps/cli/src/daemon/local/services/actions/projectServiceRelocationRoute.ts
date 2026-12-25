import { DaemonLocalServiceLauncherStartRequestV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { ProjectWorkerStatusResultV1Schema } from '@happier-dev/protocol/actions/specs/projectWorkers';
import type { ProjectServiceRelocateInputV1 } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import type { RuntimeActionExecuteArgs } from '@happier-dev/protocol/actions';

import type { StoredCredentials } from '@/persistence';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readRequesterAccountActionContext } from "@/daemon/sessionEncryption/requesterAccountActionContext";
import type { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import type { WorkspaceSyncHandoffAdapter } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import {
    readWorkspaceSyncWorkerTargetSnapshot, readWorkspaceSyncWorkerRouteSnapshot,
    resolveWorkspaceSyncWorkerTarget,
} from '@/workspaces/sync/workspaceSyncPreparation';
import { createProjectServiceMoveChildPorts, createProjectServiceRelocation, refuseProjectServiceMove,
    type ProjectServiceMoveChildActionId } from '@happier-dev/protocol/workspaces/projectServiceRelocationCoordinatorV1';
import { projectServiceMoveStatusInput, projectServiceMoveInspectionInput, projectServiceMoveChildRole,
    normalizeProjectServiceMoveChildInput } from './projectServiceMoveChildren';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

type CanonicalChildAction = NonNullable<RuntimeActionExecuteArgs['executeCanonicalAction']>;

/** Production composition for the source-daemon relocation coordinator. */
export function createProjectServiceRelocationRoute(input: Readonly<{
    serverBaseUrl: string;
    credentials: StoredCredentials;
    projectManagedServices: Pick<ReturnType<typeof createManagedServicesOwner>, 'resolveProjectService'>
        & Partial<Pick<ReturnType<typeof createManagedServicesOwner>, 'restoreProjectServices'>>;
    resolveWorkspaceSyncHandoffAdapter(): WorkspaceSyncHandoffAdapter | null;
}>) {
    return async (
        request: ProjectServiceRelocateInputV1,
        context: RuntimeActionExecuteArgs['context'],
        executeCanonicalAction?: RuntimeActionExecuteArgs['executeCanonicalAction'],
        ingress?: RpcHandlerContext,
    ) => {
        const requester = readRequesterAccountActionContext(context.externalActionExecutionAuthorization);
        if (context.externalActionExecutionAuthorization && (!requester || !await requester.isCurrent())) {
            return { ok: true as const, result: refuseProjectServiceMove('project_requester_authority_unavailable') };
        }
        const credentials = requester?.credentials ?? input.credentials;
        await input.projectManagedServices.restoreProjectServices?.();
        const execute: CanonicalChildAction | undefined = context.hostReviewedChild
            ? (action, childInput) => {
                const normalized = normalizeProjectServiceMoveChildInput(action as ProjectServiceMoveChildActionId, childInput);
                return context.hostReviewedChild!.invoke({ action, role: projectServiceMoveChildRole(action, normalized), input: normalized });
            } : context.externalActionExecutionAuthorization ? undefined : executeCanonicalAction;
        const resolveDestination = async (signal?: AbortSignal) => {
            const targetMachineId = request.selectedTarget.machineId;
            try {
                const start = context.hostReviewedChild?.preparedChildren
                    ?.find(child => child.action === 'localServices.launcher.start');
                const selected = start ? DaemonLocalServiceLauncherStartRequestV1Schema.parse(start.input).workspace?.workspaceId : undefined;
                const snapshot: Awaited<ReturnType<typeof readWorkspaceSyncWorkerRouteSnapshot>> & Partial<
                    Pick<Awaited<ReturnType<typeof readWorkspaceSyncWorkerTargetSnapshot>>, 'relationshipStatuses' | 'topology'>
                > = await (selected ? readWorkspaceSyncWorkerRouteSnapshot : readWorkspaceSyncWorkerTargetSnapshot)({
                    serverId: request.workspace.serverId,
                    serverHttpBaseUrl: input.serverBaseUrl,
                    targetMachineId,
                    sourceWorkspaceRefId: request.workspace.refId,
                    credentials,
                    authorization: context.externalActionExecutionAuthorization,
                    ...(signal ? { signal } : {}),
                });
                const basis = resolveWorkspaceSyncWorkerTarget({
                    serverId: request.workspace.serverId,
                    sourceWorkspaceRefId: request.workspace.refId,
                    targetMachineId,
                    ...(selected ? { targetWorkspaceRefId: selected } : {}),
                    workspaceRefs: snapshot.workspaceRefs,
                    relationships: snapshot.relationships,
                    childMachines: snapshot.childMachines,
                    relationshipStatuses: snapshot.relationshipStatuses ?? [],
                }, snapshot.topology);
                return basis.ok ? { status: 'resolved' as const, workspace: basis.target }
                    : refuseProjectServiceMove(basis.errorCode);
            } catch (error) {
                signal?.throwIfAborted();
                const { projectActionOperationFailure } = await import('@/daemon/actionOperations/actionOperationFailure');
                const failure = projectActionOperationFailure(error, 'workspace_sync_source_unavailable');
                return refuseProjectServiceMove(failure.errorCode, failure.error, failure.failureCause);
            }
        };
        const readRefs = async (targetMachineId: string, signal?: AbortSignal) => (await readWorkspaceSyncWorkerRouteSnapshot({
            serverId: request.workspace.serverId, serverHttpBaseUrl: input.serverBaseUrl, targetMachineId,
            sourceWorkspaceRefId: request.workspace.refId, credentials,
            authorization: context.externalActionExecutionAuthorization, ...(signal ? { signal } : {}),
        })).workspaceRefs.filter(ref => ref.serverId === request.workspace.serverId);
        const children = createProjectServiceMoveChildPorts(request, execute, {
            // The Account ref supplies the exact root; the custodian's complete
            // managed projection supplies native identity and admitted execution.
            readIncumbentWorkspace: async signal => (await readRefs(request.currentTarget.machineId, signal)).find(ref =>
                ref.machineId === request.currentTarget.machineId && ref.id === request.currentTarget.workspaceId),
            readSetupInspectionInput: async signal => {
                const prepared = context.hostReviewedChild?.preparedChildren
                    ?.find(child => child.action === 'projects.inspect' && child.role === 'service.inspect.setup');
                if (prepared?.input) return prepared.input;
                const source = (await readRefs(request.selectedTarget.machineId, signal)).find(ref => ref.id === request.workspace.refId);
                return source ? projectServiceMoveInspectionInput(source, true) : undefined;
            },
            onObservationFailure: error => logger.warnLocalFile('[local-service] Move observation failed',
                projectActionFailureCauseV1(error, 'local_service.move.observe', { allowUnknownErrorCode: false })),
        });
        const coordinator = createProjectServiceRelocation({
            readService: async (moved, signal) => {
                // The coordinator re-reads after placement persistence. Local
                // native custody must not outlive the original requester's root.
                if (requester && !await requester.isCurrent()) return refuseProjectServiceMove('project_requester_authority_unavailable');
                const resolved = input.projectManagedServices.resolveProjectService(request.currentTarget);
                if (resolved.status !== 'found') {
                    if (resolved.status === 'mismatch') return refuseProjectServiceMove('service_inputs_changed');
                    return await children.readService(moved, signal);
                }
                const handle = resolved.handle;
                if (handle.kind !== 'workspace') return refuseProjectServiceMove('workspace_service_required');
                if (!handle.execution) return refuseProjectServiceMove('service_execution_unavailable');
                return {
                    status: 'resolved' as const,
                    execution: handle.execution,
                    currentTarget: {
                        ...request.currentTarget,
                        machineId: handle.workspace.machineId,
                        workspaceId: handle.workspace.id,
                        cwd: handle.cwd,
                        declaration: handle.declaration,
                    },
                    workspace: handle.workspace,
                    instanceId: handle.instanceId,
                    snapshot: handle.snapshot(),
                };
            },
            resolveDestination: async (_request, signal) => {
                const selected = await resolveDestination(signal);
                if (selected.status === 'refused') return selected;
                const destination = selected.workspace;
                // An unchanged placement has no destination launch to admit.
                if (destination.machineId === request.currentTarget.machineId
                    && destination.id === request.currentTarget.workspaceId) return selected;
                if (!execute) return refuseProjectServiceMove('project_worker_status_unavailable');
                const result = await execute('projects.worker.status', projectServiceMoveStatusInput(request, request.selectedTarget.machineId));
                signal?.throwIfAborted();
                if (!result.ok) return refuseProjectServiceMove(result.errorCode ?? 'project_worker_status_unavailable', result.error, result.failureCause);
                const status = ProjectWorkerStatusResultV1Schema.safeParse(result.result);
                return status.success && status.data.eligible
                    && status.data.candidate.machineId === destination.machineId
                    ? selected
                    : refuseProjectServiceMove(status.success && !status.data.eligible
                        ? `project_worker_${status.data.explanation}` : 'project_worker_status_unavailable');
            },
            saveDesiredPlacement: children.saveDesiredPlacement,
            stopService: async (target, signal) => {
                const resolved = input.projectManagedServices.resolveProjectService(target);
                if (resolved.status === 'found') return await resolved.handle.stop(signal ? { signal } : undefined);
                if (resolved.status === 'mismatch') return { ok: false as const, errorCode: 'service_inputs_changed', error: 'service_inputs_changed' };
                return await children.stopService(target, signal);
            },
            reviewDestinationSetup: children.reviewDestinationSetup,
            handoffPrepareBetween: async (preparation, signal) => {
                const adapter = input.resolveWorkspaceSyncHandoffAdapter();
                if (!adapter) return { ok: false as const, errorCode: 'workspace_sync_unavailable', completed: [] };
                return await adapter.prepareBetween(preparation, signal, {
                    ...ingress,
                    signal: signal ?? context.signal ?? new AbortController().signal,
                    callerAuthority: context.authority,
                    callerInputAuthorization: context.externalActionExecutionAuthorization,
                    originalActionEnvelope: context.originalActionEnvelope,
                });
            },
            startService: children.startService,
        });
        return await coordinator(request, {
            signal: context.signal,
            updateProgress: context.operationProgress?.update,
            publishOwnerUpdate: context.operationOwnerUpdate?.update,
        });
    };
}
