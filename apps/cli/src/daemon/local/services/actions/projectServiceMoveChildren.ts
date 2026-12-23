import { createHash } from 'node:crypto';
import { createProjectServiceDeclarationTargetIdV1, isLocalServiceActionConfirmationNonceV1,
    LocalServiceActionRequestV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { ProjectServiceRelocateInputV1Schema, type ProjectServiceRelocateInputV1 } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { ProjectDefinitionInspectInputSchema, ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { LOCAL_SERVICES_RUNTIME_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/localServices';
import { ProjectServicePlacementActionInputSchemasV1 } from '@happier-dev/protocol/actions/specs/projectServicePlacement';
import { ProjectWorkerStatusInputV1Schema } from '@happier-dev/protocol/actions/specs/projectWorkers';
import type { ActionExecutorContext, HostReviewedChildrenPlanV1, HostReviewedChildrenPreparationV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { StoredCredentials } from '@/persistence';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readWorkspaceSyncWorkerTargetSnapshot, resolveWorkspaceSyncWorkerTarget } from '@/workspaces/sync/workspaceSyncPreparation';

/** One producer for the operands reviewed at SOURCE and later executed by Move. */
export function projectServiceMoveStatusInput(request: ProjectServiceRelocateInputV1, machineId: string) {
    return { workspace: request.workspace, destination: { kind: 'machine' as const, machineId }, purpose: 'service-start' as const };
}

export function projectServiceMoveSnapshotInput(request: ProjectServiceRelocateInputV1, workspace: WorkspaceRefV1) {
    return { machineId: request.currentTarget.machineId, projection: 'managed_bindings' as const,
        scope: 'workspace' as const, workspaceRoot: workspace.rootPath };
}

export function projectServiceMoveStopInput(request: ProjectServiceRelocateInputV1) {
    // Parent ids permit 2,000 characters; native control ids permit 256.
    return { requestId: createHash('sha256').update(request.requestId).digest('hex'),
        action: 'stop_managed' as const, force: false, target: request.currentTarget };
}

export function projectServiceMoveInspectionInput(workspace: WorkspaceRefV1, reviewSetupConsent?: true) {
    return { workspace: workspaceAddressFromRefV1(workspace), read: { kind: 'setup' as const },
        ...(reviewSetupConsent ? { reviewSetupConsent } : {}) };
}

export function projectServiceMoveStartInput(request: ProjectServiceRelocateInputV1, destination: WorkspaceRefV1) {
    const selection = request.currentTarget.declaration!.selection;
    return { machineId: destination.machineId,
        targetId: createProjectServiceDeclarationTargetIdV1(destination, selection), workspaceId: destination.id,
        workspace: { serverId: destination.serverId, machineId: destination.machineId,
            workspaceId: destination.id, rootPath: destination.rootPath },
        declaration: { workspaceRefId: destination.id, selection },
        ...(request.setupReview ? { setupReview: request.setupReview } : {}),
        choice: request.destination.kind === 'primary' ? { kind: 'primary' as const }
            : { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: destination.machineId } } };
}

type ProjectServiceMoveChild = HostReviewedChildrenPlanV1['children'][number];

export type ProjectServiceMoveChildActionId =
    | 'localServices.launcher.snapshot'
    | 'localServices.launcher.start'
    | 'localServices.actions.stopManaged'
    | 'projects.service.placement.set'
    | 'projects.worker.status'
    | 'projects.inspect';

function projectServiceMoveChildInputSchema(action: ProjectServiceMoveChildActionId) {
    switch (action) {
        case 'localServices.launcher.snapshot':
        case 'localServices.launcher.start':
        case 'localServices.actions.stopManaged':
            return LOCAL_SERVICES_RUNTIME_ACTION_INPUT_SCHEMAS[action];
        case 'projects.service.placement.set':
            return ProjectServicePlacementActionInputSchemasV1[action];
        case 'projects.worker.status':
            return ProjectWorkerStatusInputV1Schema;
        case 'projects.inspect':
            return ProjectDefinitionInspectInputSchema;
    }
}

export function normalizeProjectServiceMoveChildInput(action: ProjectServiceMoveChildActionId, value: unknown) {
    return projectNativeJsonValueForTransport(projectServiceMoveChildInputSchema(action).parse(value));
}

function projectServiceMoveChild(action: ProjectServiceMoveChildActionId, value: unknown): ProjectServiceMoveChild {
    const normalized = normalizeProjectServiceMoveChildInput(action, value);
    return { action, role: projectServiceMoveChildRole(action, normalized), input: normalized };
}

/** The reviewed children an incumbent receives as this Account's own Stop; derived from the parent alone. */
export function projectServiceMoveOriginalAccountChildren(parentInput: unknown): ProjectServiceMoveChild[] {
    const request = ProjectServiceRelocateInputV1Schema.safeParse(parentInput);
    return request.success ? [projectServiceMoveChild('localServices.actions.stopManaged', projectServiceMoveStopInput(request.data))] : [];
}

/** Execution stamps Stop's derived confirmation nonce after review; drop it only when it binds this exact request. */
export function readProjectServiceMoveReviewedStopInput(value: unknown): unknown {
    const request = LocalServiceActionRequestV1Schema.safeParse(value);
    if (!request.success || !request.data.confirmationNonce || !isLocalServiceActionConfirmationNonceV1(request.data)) return value;
    const { confirmationNonce: _derived, ...reviewed } = value as Readonly<Record<string, unknown>>;
    return reviewed;
}

export function projectServiceMoveChildRole(actionId: string, input: unknown): string {
    return actionId === 'projects.inspect'
        ? input && typeof input === 'object' && 'reviewSetupConsent' in input && input.reviewSetupConsent === true
            ? 'service.inspect.setup' : 'service.inspect.source'
        : `service.${actionId}`;
}

/** Prepare the exact demanded operands once, before the parent policy review. */
export async function prepareProjectServiceMoveChildren(input: Readonly<{
    request: ProjectServiceRelocateInputV1;
    context: ActionExecutorContext;
    credentials?: StoredCredentials;
    serverBaseUrl: string;
    readRelationshipStatuses?: Parameters<typeof readWorkspaceSyncWorkerTargetSnapshot>[0]['readRelationshipStatuses'];
    inspectSetup(workspace: WorkspaceRefV1): Promise<unknown>;
}>) {
    const fail = (code: string, reason?: 'transport_only_root' | 'requester_not_current') =>
        ({ ok: false as const, errorCode: code, error: code, ...(reason ? { details: { reason } } : {}) });
    const { request, context } = input;
    const root = context.externalActionExecutionAuthorization;
    const requester = readRequesterAccountActionContext(root);
    // A Session's root carries transport custody only; an Agent-asked Move is
    // refused here, before any Ask, with that typed reason.
    if (root && !requester) {
        return fail('project_requester_authority_unavailable',
            readRequesterAccountActionTransportContext(root) ? 'transport_only_root' : undefined);
    }
    const credentials = requester?.credentials ?? input.credentials;
    if (!credentials) return fail('project_requester_authority_unavailable');
    if (requester && !await requester.isCurrent()) return fail('project_requester_authority_unavailable', 'requester_not_current');
    // The approval owner retained this exact parent plan. Replay consumes its
    // selected copy; it must not select again from native availability.
    const retained = context.approvedActionReplay?.hostReviewedChildren;
    if (retained) return retained;
    if (!request.currentTarget.declaration) return fail('service_inputs_changed');
    const snapshot = await readWorkspaceSyncWorkerTargetSnapshot({ serverId: request.workspace.serverId,
        serverHttpBaseUrl: input.serverBaseUrl, sourceWorkspaceRefId: request.workspace.refId,
        targetMachineId: request.selectedTarget.machineId, credentials,
        readRelationshipStatuses: input.readRelationshipStatuses,
        ...(root ? { authorization: root } : {}),
        ...(context.signal ? { signal: context.signal } : {}) });
    const basis = resolveWorkspaceSyncWorkerTarget({ serverId: request.workspace.serverId,
        sourceWorkspaceRefId: request.workspace.refId, targetMachineId: request.selectedTarget.machineId,
        workspaceRefs: snapshot.workspaceRefs, relationships: snapshot.relationships, childMachines: snapshot.childMachines,
        relationshipStatuses: snapshot.relationshipStatuses }, snapshot.topology);
    if (!basis.ok) return fail(basis.errorCode);
    const incumbent = snapshot.workspaceRefs.find(workspace => workspace.serverId === request.workspace.serverId
        && workspace.machineId === request.currentTarget.machineId && workspace.id === request.currentTarget.workspaceId);
    if (!incumbent) return fail('service_inputs_changed');
    const relocates = basis.target.machineId !== incumbent.machineId || basis.target.id !== incumbent.id;
    const inspection = relocates ? ProjectDefinitionInspectOutputSchema.safeParse(await input.inspectSetup(basis.source)) : undefined;
    if (inspection && (!inspection.success || !inspection.data.setupReview)) return fail('project_setup_review_unavailable');
    const setup = inspection?.success ? inspection.data : undefined;
    if (request.setupReview && setup?.setupReview && request.setupReview.reviewedEffectDigest !== setup.setupReview.reviewedEffectDigest) {
        return fail('project_setup_effect_changed');
    }
    const preparedInput = setup?.setupReview ? { ...request, setupReview: setup.setupReview } : request;
    const children: ProjectServiceMoveChild[] = [];
    const add = (action: ProjectServiceMoveChildActionId, value: unknown) => { children.push(projectServiceMoveChild(action, value)); };
    add('localServices.launcher.snapshot', projectServiceMoveSnapshotInput(request, incumbent));
    add('projects.service.placement.set', request.desiredPlacement);
    if (relocates) {
        // Policy is reviewed by the parent; the starter alone executes setup after Sync.
        if (setup?.setupReadiness?.kind !== 'notRequired') {
            children.push({ action: 'projects.prepare', role: 'service.setup', scopeInput: {
                workspace: workspaceAddressFromRefV1(basis.target), phase: 'setup' } });
        }
        add('projects.worker.status', projectServiceMoveStatusInput(request, request.selectedTarget.machineId));
        add('projects.inspect', projectServiceMoveInspectionInput(basis.source, true));
        children.push(...projectServiceMoveOriginalAccountChildren(request));
        add('localServices.launcher.start', projectServiceMoveStartInput(preparedInput, basis.target));
    }
    return { children, input: projectNativeJsonValueForTransport(preparedInput) } satisfies HostReviewedChildrenPreparationV1;
}
