import * as React from 'react';

import type {
    DaemonLocalServiceLauncherStartRequestV1,
} from '@happier-dev/protocol/local/services/launcher/v1';
import type { FrontDoorRuntimeActionExecute as RuntimeActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { DaemonLocalServiceLauncherStartResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import type { ProjectExecutionChoiceV1 } from '@happier-dev/protocol/workspaces/projectWorkerPreferencesV1';

import type {
    LocalServiceLauncherSnapshot,
    LocalServiceLaunchTarget,
} from '@/sync/domains/local/services/launch';
import { cancelLocalServiceAction, executeLocalServiceActionWithAdmission, isLocalServiceActionAdmissionCurrent, readLocalServiceSetupConsentReview, type LocalServiceActionAdmission } from './localServiceActionAdmission';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useProjectServiceStartDestination } from '@/components/projects/detail/services/projectServicePlacementObservation';
import { executeProjectWorkerActionV1, ProjectWorkerActionError } from '@/sync/ops/actions/projectWorkerActions';
import { resolveMachinePool } from '@/sync/ops/machinePools';
import { randomUUID } from '@/platform/randomUUID';

function normalizeNonEmptyString(value: string | null | undefined): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function hasStartAction(target: LocalServiceLaunchTarget): boolean {
    return target.actions.includes('start');
}

export function buildLocalServiceLauncherStartRequest(input: Readonly<{
    target: LocalServiceLaunchTarget;
    machineId?: string | null;
    sessionId?: string | null;
    workspaceId?: string | null;
    choice?: ProjectExecutionChoiceV1;
    expectedEffectDigest?: string;
}>): DaemonLocalServiceLauncherStartRequestV1 {
    const resolvedMachineId = input.choice?.kind === 'workers' && input.choice.destination.kind === 'machine'
        ? input.choice.destination.machineId
        : input.choice?.kind === 'primary' ? input.target.workspace?.machineId : undefined;
    const machineId = normalizeNonEmptyString(resolvedMachineId) ?? normalizeNonEmptyString(input.target.machineId)
        ?? normalizeNonEmptyString(input.machineId)
        ?? '';
    const sessionId = normalizeNonEmptyString(input.sessionId)
        ?? normalizeNonEmptyString(input.target.sessionId);
    const workspaceId = input.target.workspace?.workspaceId ?? normalizeNonEmptyString(input.workspaceId)
        ?? normalizeNonEmptyString(input.target.workspaceId);

    return {
        machineId,
        targetId: input.target.id,
        ...(sessionId ? { sessionId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(input.target.workspace ? { workspace: input.target.workspace } : {}),
        ...(input.target.declaration ? { declaration: input.target.declaration } : {}),
        ...(input.choice ? { choice: input.choice } : {}),
        ...(input.expectedEffectDigest ? { expectedEffectDigest: input.expectedEffectDigest } : {}),
    };
}

export function readSuccessfulLocalServiceLauncherStartSnapshot(
    value: unknown,
    request: DaemonLocalServiceLauncherStartRequestV1,
): LocalServiceLauncherSnapshot | null {
    const parsed = DaemonLocalServiceLauncherStartResponseV1Schema.safeParse(value);
    if (!parsed.success) return null;

    const response = parsed.data;
    if (
        response.status !== 'succeeded'
        || response.machineId !== request.machineId
        || response.targetId !== request.targetId
        || (request.sessionId && response.snapshot.sessionId !== request.sessionId)
    ) {
        return null;
    }

    return response.snapshot;
}

export type LocalServiceLauncherStartReviewContext = LocalServiceActionAdmission & Readonly<{
    runtimeActionExecute: RuntimeActionExecute;
    serverId?: string | null;
    applyLauncherSnapshot?: (snapshot: LocalServiceLauncherSnapshot) => void;
}>;

/** One native Setup/effect review continuation for every launcher Start consumer. */
export async function executeLocalServiceLauncherStartWithReview(input: Readonly<{
    request: DaemonLocalServiceLauncherStartRequestV1;
    target: LocalServiceLaunchTarget;
    context: LocalServiceLauncherStartReviewContext;
    initialResponse?: unknown;
    defaultSessionId?: string;
}>): Promise<unknown> {
    let request = input.request;
    const { target, context } = input;
    const requestServerId = target.workspace?.serverId ?? normalizeNonEmptyString(context.serverId);
    const dispatch = () => executeLocalServiceActionWithAdmission({ execute: context.runtimeActionExecute, admission: context, request: {
        actionId: 'localServices.launcher.start', input: request,
        context: { ...(input.defaultSessionId ? { defaultSessionId: input.defaultSessionId } : {}),
            ...(requestServerId ? { serverId: requestServerId } : {}), surface: 'ui' },
    } });
    let result = input.initialResponse === undefined ? await dispatch() : input.initialResponse;
    for (;;) {
        const review = DaemonLocalServiceLauncherStartResponseV1Schema.safeParse(result);
        const matchingResponse = review.success && review.data.machineId === request.machineId && review.data.targetId === request.targetId
            ? review.data : undefined;
        const consent = readLocalServiceSetupConsentReview(result, matchingResponse);
        if (consent && context.reviewSetupConsent && isLocalServiceActionAdmissionCurrent(context)) {
            const prepared = await context.reviewSetupConsent({ actionId: 'localServices.launcher.start', target, consent,
                ...(context.signal ? { signal: context.signal } : {}) });
            if (!isLocalServiceActionAdmissionCurrent(context)) break;
            if (prepared !== true) return prepared || cancelLocalServiceAction();
            result = await dispatch();
            continue;
        }
        if (!review.success || review.data.machineId !== request.machineId || review.data.targetId !== request.targetId
            || review.data.status !== 'denied' || !['project_service_effect_review_required', 'project_service_effect_changed'].includes(review.data.reasonCode ?? '')
            || review.data.reviewedEffect === undefined || !review.data.reviewedEffectDigest || !context.reviewEffect
            || !isLocalServiceActionAdmissionCurrent(context)) break;
        const accepted = await context.reviewEffect({ actionId: 'localServices.launcher.start', target,
            reviewedEffect: review.data.reviewedEffect, reviewedEffectDigest: review.data.reviewedEffectDigest,
            ...(context.signal ? { signal: context.signal } : {}),
        });
        if (!accepted || !isLocalServiceActionAdmissionCurrent(context)) break;
        request = { ...request, expectedEffectDigest: review.data.reviewedEffectDigest };
        result = await dispatch();
    }
    const snapshot = readSuccessfulLocalServiceLauncherStartSnapshot(result, request);
    if (snapshot && isLocalServiceActionAdmissionCurrent(context)) context.applyLauncherSnapshot?.(snapshot);
    return result;
}

export function useLocalServiceLauncherStartAction(
    context: Readonly<{
        runtimeActionExecute?: RuntimeActionExecute | null;
        machineId?: string | null;
        sessionId?: string | null;
        workspaceId?: string | null;
        serverId?: string | null;
        applyLauncherSnapshot?: (snapshot: LocalServiceLauncherSnapshot) => void;
    }> & LocalServiceActionAdmission,
): ((target: LocalServiceLaunchTarget, choice?: ProjectExecutionChoiceV1, expectedEffectDigest?: string) => Promise<unknown>) | undefined {
    const machineId = normalizeNonEmptyString(context.machineId);
    const sessionId = normalizeNonEmptyString(context.sessionId);
    const workspaceId = normalizeNonEmptyString(context.workspaceId);
    const serverId = normalizeNonEmptyString(context.serverId);
    const runtimeActionExecute = context.runtimeActionExecute ?? undefined;
    const applyLauncherSnapshot = context.applyLauncherSnapshot;
    const executeStart = useProjectServiceStartDestination();

    return React.useMemo(() => {
        if (!runtimeActionExecute) {
            return undefined;
        }
        return async (target: LocalServiceLaunchTarget, choice?: ProjectExecutionChoiceV1, expectedEffectDigest?: string) => {
            if (target.workspace && serverId && !areServerProfileIdentifiersEquivalent(target.workspace.serverId, serverId)) {
                return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
            }
            if (!hasStartAction(target)) {
                return undefined;
            }
            const resolveDestination = async (selected?: ProjectExecutionChoiceV1): Promise<ProjectExecutionChoiceV1 | undefined> => {
                if (selected || !target.workspace || target.declaration?.selection.kind !== 'manifest') return selected;
                // Every surface addresses the saved receiving Machine before
                // native Start. The Action owns credential admission, independent
                // of whether a placement observation provider has resolved yet.
                const workspace = { serverId: target.workspace.serverId, refId: target.declaration.workspaceRefId };
                const placement = await executeProjectWorkerActionV1('projects.service.placement.get', {
                    workspace, serviceName: target.declaration.selection.name,
                }, { expectedAccountId: context.expectedAccountId ?? undefined, signal: context.signal });
                if (placement.status !== 'ready') throw new ProjectWorkerActionError('project_service_placement_unavailable');
                const destination = placement.placement.runsOn;
                if (destination.kind !== 'workers' || destination.destination.kind !== 'pool') return destination;
                if (destination.destination.selection === 'ask') throw new Error('choice_required');
                const resolved = await resolveMachinePool(workspace.serverId, { poolId: destination.destination.poolId,
                    purpose: 'service-start', workspace, requestKey: randomUUID() }, context.expectedAccountId ? { expectedAccountId: context.expectedAccountId } : undefined);
                if (resolved.kind !== 'resolved') {
                    if (placement.placement.unavailable === 'primary') return { kind: 'primary' };
                    throw new Error(resolved.kind === 'unavailable' ? resolved.reason : 'no_available_machine');
                }
                return { kind: 'workers', destination: { kind: 'machine', machineId: resolved.machineId } };
            };
            const dispatch = async (choice?: ProjectExecutionChoiceV1) => {
                if (!isLocalServiceActionAdmissionCurrent(context)) return undefined;
                const request = buildLocalServiceLauncherStartRequest({
                    target,
                    machineId,
                    sessionId,
                    workspaceId,
                    choice,
                    expectedEffectDigest,
                });
                if (!normalizeNonEmptyString(request.machineId) || !normalizeNonEmptyString(request.targetId)) {
                    return undefined;
                }
                return executeLocalServiceLauncherStartWithReview({ request, target,
                    ...(sessionId ? { defaultSessionId: sessionId } : {}),
                    context: { ...context, runtimeActionExecute, serverId, applyLauncherSnapshot } });
            };
            return executeStart ? executeStart(target, choice, resolveDestination, dispatch, context.signal)
                : dispatch(await resolveDestination(choice));
        };
    }, [applyLauncherSnapshot, machineId, runtimeActionExecute, serverId, sessionId, workspaceId, executeStart,
        context.expectedAccountId, context.signal, context.isCurrent, context.reviewEffect, context.reviewSetupConsent, context.onApprovalPending]);
}
