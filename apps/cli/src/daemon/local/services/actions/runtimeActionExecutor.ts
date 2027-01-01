import { createLocalServiceLauncherSnapshotReader } from '../launch/snapshotReader';
import { createUnavailableRuntimeActionExecutor, resolveRuntimeActionExecutionFamily } from '@happier-dev/protocol/actions/executor/dispatch';
import { carryActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { requiresAgentEgressRedaction } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1 } from '@happier-dev/protocol/local/services/actionIdsV1';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { LocalServiceRunDatabaseStopInputV1Schema, LocalServiceInventorySessionProgramsInputV1Schema, parseLocalServiceDomainActionRpcRequest, readLocalServiceControlActionRequest } from '@happier-dev/protocol/actions/specs/localServices';
import { DaemonLocalServiceLauncherLeafRequestV1Schema, DaemonLocalServiceLauncherStartRequestV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { DaemonLocalServicePreviewOpenOrCreateRequestV1Schema, LocalServicePreviewServiceTargetV1Schema } from '@happier-dev/protocol/local/services/preview/v1';
import { DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema, DaemonLocalServicePublicPreviewCreateRequestV1Schema, DaemonLocalServicePublicPreviewRevokeRequestV1Schema, DaemonLocalServicePublicPreviewStatusRequestV1Schema, redactLocalServicePublicPreviewCreateResponseForAgentEgress, redactLocalServicePublicPreviewRevokeResponseForAgentEgress, redactLocalServicePublicPreviewSnapshotForAgentEgress } from '@happier-dev/protocol/local/services/public/v1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { LocalServiceActionRequestV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { LocalServiceInventoryCountResponseV1Schema, projectLocalServiceSessionProgramsActionResultV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { ProjectServiceRelocateInputV1Schema, type ProjectServiceRelocateInputV1 } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { RuntimeActionExecute, RuntimeActionExecuteArgs } from '@happier-dev/protocol';
import { PROJECT_SERVICE_PLACEMENT_UNAVAILABLE, PROJECT_SERVICE_PLACEMENT_UNAVAILABLE_MESSAGE } from '@/workspaces/execution/projectServicePlacement';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { resolveLocalServicePublicPreviewCreateFailureV1 } from '@happier-dev/protocol/local/services/public/v1';

import type { LocalServiceActionRoutes } from './routes';
import type { LocalServicesDaemonFeatureGate, LocalServicesDaemonFeatureGateId } from '../featureGate';
import type { LocalServiceInventoryRoutes } from '../inventory/routes';
import { projectLocalServiceInventorySnapshotV1 } from '../inventory/wire';
import type { LocalServiceLauncherRoutes } from '../launch/routes';
import type { LocalServicePreviewRoutes } from '../preview/routes';
import { LocalServicePublicPreviewCreateRefusal, type LocalServicePublicPreviewRoutes } from '../public/routes';

export type LocalServicesRuntimeActionRoutes = Readonly<{
    inventoryRoutes?: Pick<LocalServiceInventoryRoutes, 'getSnapshot' | 'refreshSnapshot'> & Partial<Pick<LocalServiceInventoryRoutes, 'getSummary' | 'watchSessionProgramSummary'>>;
    launcherRoutes?: Pick<LocalServiceLauncherRoutes, 'getSnapshot'> & Partial<Pick<LocalServiceLauncherRoutes, 'startTarget' | 'leaves' | 'stopRunDatabase'>>;
    previewRoutes?: Pick<LocalServicePreviewRoutes, 'getSnapshot'> & Partial<Pick<LocalServicePreviewRoutes, 'openOrCreate' | 'revoke'>>;
    actionRoutes?: Pick<LocalServiceActionRoutes, 'execute'> & Partial<Pick<LocalServiceActionRoutes, 'prepareRestart'>>;
    publicPreviewRoutes?: LocalServicePublicPreviewRoutes;
    relocateService?: (request: ProjectServiceRelocateInputV1, context: RuntimeActionExecuteArgs['context'],
        executeCanonicalAction?: RuntimeActionExecuteArgs['executeCanonicalAction'], ingress?: RpcHandlerContext) => Promise<ActionExecuteResult>;
}>;

type CreateLocalServicesDaemonRuntimeActionExecutorInput = Readonly<{
    routes: LocalServicesRuntimeActionRoutes;
    /** Captured by the receiving host, never reconstructed from Action input/context. */
    ingress?: RpcHandlerContext;
    fallback?: RuntimeActionExecute;
    // Single-owner daemon feature-gate (REQUIRED — mirrors the browser daemon executor). Each
    // local-service action family is refused at the execution boundary when its server feature
    // decision is disabled. Safety-critical params must not be optional: an omitted gate silently
    // disabled ALL family gating (the BRW-F3 optional-gate fail-open family), so untyped/stale
    // compiled callers that still omit it fall back to a fail-closed gate at runtime.
    featureGate: LocalServicesDaemonFeatureGate;
}>;

type LocalServicesRuntimeActionDisabledReason =
    | 'local_services_inventory_routes_unavailable'
    | 'local_services_launcher_routes_unavailable'
    | 'local_services_launcher_start_route_unavailable'
    | 'local_services_preview_routes_unavailable'
    | 'local_services_action_routes_unavailable'
    | 'local_services_public_preview_routes_unavailable'
    | 'local_services_runtime_action_unbacked';

const invalidParametersResult = {
    ok: false,
    errorCode: 'invalid_parameters',
    error: 'invalid_parameters',
} as const;

function disabledResult(reason: LocalServicesRuntimeActionDisabledReason) {
    return {
        ok: false as const,
        errorCode: 'runtime_action_disabled',
        error: `runtime_action_disabled:localServices:${reason}`,
    };
}

// A preview-lifecycle route refusal (e.g. unknown target, non-loopback) surfaced with its
// daemon reasonCode so the UI can present a precise cause rather than a generic disable.
function previewLifecycleDisabledResult(reasonCode: string) {
    return {
        ok: false as const,
        errorCode: reasonCode,
        error: `runtime_action_disabled:localServices:preview_${reasonCode}`,
    };
}

function readField(input: unknown, key: string): string | undefined {
    if (!input || typeof input !== 'object') return undefined;
    const value = (input as Record<string, unknown>)[key];
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function buildLauncherLeafRequest(input: unknown): Record<string, unknown> {
    const machineId = readField(input, 'machineId');
    const targetId = readField(input, 'targetId');
    const sessionId = readField(input, 'sessionId');
    const scope = readField(input, 'scope');
    const workspaceRoot = readField(input, 'workspaceRoot');
    return {
        ...(machineId ? { machineId } : {}),
        ...(targetId ? { targetId } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(scope ? { scope } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
    };
}

function isLocalServicesRuntimeAction(actionId: RuntimeActionExecuteArgs['actionId']): boolean {
    return resolveRuntimeActionExecutionFamily(actionId) === 'localServices';
}

function featureDisabledResult(featureId: LocalServicesDaemonFeatureGateId) {
    return {
        ok: false as const,
        errorCode: 'runtime_action_disabled',
        error: `runtime_action_disabled:localServices:feature_disabled:${featureId}`,
    };
}

/**
 * The server feature(s) that must be enabled for an action to execute. All listed features must
 * be enabled; the first disabled one fails the action closed. Detected termination's
 * narrower feature applies after the action route has resolved actual process custody.
 */
function requiredFeatureGateIds(
    actionId: RuntimeActionExecuteArgs['actionId'],
): readonly LocalServicesDaemonFeatureGateId[] {
    if (actionId === 'projects.service.relocate') {
        return ['localServices.launcher', 'localServices.actions', 'localServices.managed'];
    }
    if (actionId === 'localServices.inventory.list' || actionId === 'localServices.inventory.refresh') {
        return ['localServices.inventory'];
    }
    if (actionId.startsWith('localServices.launcher.')) {
        return ['localServices.launcher'];
    }
    if (actionId.startsWith('localServices.preview.')) {
        return ['localServices.preview'];
    }
    if (actionId.startsWith('localServices.actions.')) {
        if (actionId === 'localServices.actions.openPreview') {
            return ['localServices.actions', 'localServices.preview'];
        }
        if (actionId === 'localServices.actions.stopManaged' || actionId === 'localServices.actions.restartManaged') {
            return ['localServices.actions', 'localServices.managed'];
        }
        return ['localServices.actions'];
    }
    return [];
}

function resolveFeatureGateRefusal(
    gate: LocalServicesDaemonFeatureGate,
    actionId: RuntimeActionExecuteArgs['actionId'],
): LocalServicesDaemonFeatureGateId | null {
    if (actionId.startsWith('localServices.publicPreview.')) {
        return gate.isEnabled('localServices.publicPreview') || gate.isEnabled('localServices.temporaryPreview')
            ? null : 'localServices.publicPreview';
    }
    for (const featureId of requiredFeatureGateIds(actionId)) {
        if (!gate.isEnabled(featureId)) return featureId;
    }
    return null;
}

function parseRuntimeActionInput(args: RuntimeActionExecuteArgs): Readonly<
    | { ok: true; input: unknown }
    | { ok: false; result: typeof invalidParametersResult }
> {
    const spec = getActionSpec(args.actionId);
    const parsed = spec.inputSchema.safeParse(args.input ?? {});
    return parsed.success
        ? { ok: true, input: parsed.data }
        : { ok: false, result: invalidParametersResult };
}

// Runtime fallback for untyped/stale compiled callers that omit the required gate: every
// local-services feature reads disabled, so omission can never silently open all family gating.
const failClosedLocalServicesDaemonFeatureGate: LocalServicesDaemonFeatureGate = {
    isEnabled: () => false,
    refresh: async () => {},
};

/** Native Restart admission prepares its exact replacement before the parent review or Stop. */
export function createLocalServicesDaemonRestartPreparation(input: Pick<CreateLocalServicesDaemonRuntimeActionExecutorInput,
    'routes' | 'ingress' | 'featureGate'>): NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']> {
    return async request => {
        if (request.actionId !== 'localServices.actions.restartManaged') return null;
        const refusedFeatureId = resolveFeatureGateRefusal(input.featureGate, request.actionId);
        if (refusedFeatureId) return featureDisabledResult(refusedFeatureId);
        const prepare = input.routes.actionRoutes?.prepareRestart;
        if (!prepare) return { ok: false, errorCode: 'managed_service_restart_admission_required',
            error: 'managed_service_restart_admission_required' };
        return prepare(LocalServiceActionRequestV1Schema.parse(request.input), {
            ingress: input.ingress, actionContext: request.context,
        });
    };
}

export function createLocalServicesDaemonRuntimeActionExecutor(
    input: CreateLocalServicesDaemonRuntimeActionExecutorInput,
): RuntimeActionExecute {
    const fallback = input.fallback ?? createUnavailableRuntimeActionExecutor();
    const featureGate = input.featureGate ?? failClosedLocalServicesDaemonFeatureGate;

    return async (args) => {
        if (!isLocalServicesRuntimeAction(args.actionId)) {
            return await fallback(args);
        }

        // Execution-boundary gate: refuse disabled features before any route dispatch, so a
        // server-disabled launcher/managed/terminate/preview/publicPreview surface fails closed
        // at the daemon rather than relying on the UI to hide it.
        {
            const refusedFeatureId = resolveFeatureGateRefusal(featureGate, args.actionId);
            if (refusedFeatureId) return featureDisabledResult(refusedFeatureId);
        }

        if (args.actionId === LOCAL_SERVICE_STOP_MANAGED_ACTION_ID_V1) {
            const removal = LocalServiceRunDatabaseStopInputV1Schema.safeParse(args.input);
            if (removal.success) {
                const stop = input.routes.launcherRoutes?.stopRunDatabase;
                if (!stop) return disabledResult('local_services_launcher_routes_unavailable');
                try {
                    await stop(removal.data.correlation, removal.data.machineId, input.ingress, args.context);
                } catch (error) {
                    const code = isPluginError(error) ? error.code : 'test_database_cleanup_failed';
                    return { ok: false as const, errorCode: code,
                        error: isPluginError(error) ? error.message : 'Could not remove the Run database.' };
                }
                return { v: 1 as const, requestId: args.context.actionRequestId ?? removal.data.correlation.invocationId,
                    action: 'stop_managed' as const, status: 'succeeded' as const };
            }
        }

        if (args.actionId.startsWith('localServices.actions.')) {
            const request = readLocalServiceControlActionRequest(args.actionId, args.input ?? {});
            if (!request) return invalidParametersResult;
            const routes = input.routes.actionRoutes;
            if (!routes) {
                return disabledResult('local_services_action_routes_unavailable');
            }
            const result = await routes.execute(request, { ingress: input.ingress, actionContext: args.context });
            if (args.actionId !== 'localServices.actions.openPreview') return result;
            if (result.status !== 'succeeded') return carryActionFailureDiagnostic(previewLifecycleDisabledResult(result.reasonCode ?? 'action_not_allowed'), result);
            const previewRoutes = input.routes.previewRoutes;
            if (!previewRoutes?.openOrCreate) return disabledResult('local_services_preview_routes_unavailable');
            const target = request.target;
            const serviceTarget = LocalServicePreviewServiceTargetV1Schema.safeParse(target);
            const previewRequest = DaemonLocalServicePreviewOpenOrCreateRequestV1Schema.safeParse({
                machineId: target.machineId,
                ...(target.kind === 'inventory_entry'
                    ? { inventoryEntryId: target.inventoryEntryId, ...(target.sessionId ? { sessionId: target.sessionId } : {}) }
                    : serviceTarget.success ? { serviceTarget: serviceTarget.data }
                        : { managedServiceId: target.managedServiceId, ...(target.sessionId ? { sessionId: target.sessionId } : {}) }),
            });
            if (!previewRequest.success) return invalidParametersResult;
            const opened = await previewRoutes.openOrCreate(previewRequest.data, args.context.signal, input.ingress);
            return opened.ok ? opened.response : carryActionFailureDiagnostic(previewLifecycleDisabledResult(opened.reasonCode), opened);
        }

        const parsed = parseRuntimeActionInput(args);
        if (!parsed.ok) return parsed.result;

        if (args.actionId === 'projects.service.relocate') {
            const relocate = input.routes.relocateService;
            if (!relocate) return disabledResult('local_services_runtime_action_unbacked');
            const request = ProjectServiceRelocateInputV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            const result = await relocate(request.data, args.context, args.executeCanonicalAction, input.ingress);
            return result.ok ? result.result : result;
        }

        if (args.actionId === 'localServices.inventory.list') {
            const routes = input.routes.inventoryRoutes;
            const sessionPrograms = LocalServiceInventorySessionProgramsInputV1Schema.safeParse(parsed.input);
            if (sessionPrograms.success) {
                if (!routes?.watchSessionProgramSummary) return disabledResult('local_services_inventory_routes_unavailable');
                const result = await routes.watchSessionProgramSummary({
                    sessionId: sessionPrograms.data.sessionId, includePrograms: true,
                    signal: args.context.signal ?? input.ingress?.signal,
                }, input.ingress);
                if (!result.changed) return { ok: false, errorCode: 'request_cancelled', error: 'request_cancelled' };
                return projectLocalServiceSessionProgramsActionResultV1(result.snapshot);
            }
            if (routes && parsed.input && typeof parsed.input === 'object' && 'projection' in parsed.input && parsed.input.projection === 'count') {
                return LocalServiceInventoryCountResponseV1Schema.parse({ summary: await routes.getSummary?.(input.ingress) ?? { v: 1, state: 'unknown' } });
            }
            return routes
                ? projectLocalServiceInventorySnapshotV1(await routes.getSnapshot(input.ingress))
                : disabledResult('local_services_inventory_routes_unavailable');
        }

        if (args.actionId === 'localServices.inventory.refresh') {
            const routes = input.routes.inventoryRoutes;
            return routes
                ? projectLocalServiceInventorySnapshotV1(await routes.refreshSnapshot(input.ingress))
                : disabledResult('local_services_inventory_routes_unavailable');
        }

        if (args.actionId === 'localServices.launcher.snapshot') {
            const routes = input.routes.launcherRoutes;
            if (!routes) return disabledResult('local_services_launcher_routes_unavailable');
            const lowered = parseLocalServiceDomainActionRpcRequest(args.actionId, parsed.input);
            if (!lowered?.success) return invalidParametersResult;
            const { machineId, ...scope } = lowered.data;
            const reader = await createLocalServiceLauncherSnapshotReader({ feed: routes, machineId, ingress: input.ingress,
                serverId: args.context.serverId, readScope: 'requester_managed_services' });
            return await reader.getSnapshot(scope);
        }

        if (args.actionId === 'localServices.launcher.start') {
            const routes = input.routes.launcherRoutes;
            if (!routes) {
                return disabledResult('local_services_launcher_routes_unavailable');
            }
            if (!routes.startTarget) {
                return disabledResult('local_services_launcher_start_route_unavailable');
            }
            const request = DaemonLocalServiceLauncherStartRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            const started = await routes.startTarget(request.data, input.ingress, args.context, args.executeCanonicalAction);
            if (started.reasonCode === PROJECT_SERVICE_PLACEMENT_UNAVAILABLE) {
                return carryActionFailureDiagnostic({ ok: false as const, errorCode: started.reasonCode,
                    error: PROJECT_SERVICE_PLACEMENT_UNAVAILABLE_MESSAGE,
                    ...(started.failureCause ? { failureCause: started.failureCause } : {}) }, started);
            }
            if (request.data.runDatabase && started.status !== 'succeeded') {
                const code = started.reasonCode ?? 'test_database_start_failed';
                const message = code === 'test_database_storage_shared' ? 'The selected database service must use disposable Compose storage.'
                    : code === 'test_database_connection_unavailable' ? 'Select a Project connection variable that points to this database service.'
                    : code === 'test_database_unhealthy' ? 'The database started, but its Compose health check did not pass in time. On a busy computer, allow more retries or a start period.'
                    : code === 'action_forbidden' ? 'A disposable database can only be started by its Workflow Run.'
                    : 'The disposable database could not be started.';
                return carryActionFailureDiagnostic({ ok: false as const, errorCode: code, error: message }, started);
            }
            return started;
        }

        if (
            args.actionId === 'localServices.launcher.openPreview'
            || args.actionId === 'localServices.launcher.registerPreview'
            || args.actionId === 'localServices.launcher.history.clear'
        ) {
            const leaves = input.routes.launcherRoutes?.leaves;
            if (!leaves) {
                return disabledResult('local_services_launcher_routes_unavailable');
            }
            const request = args.actionId === 'localServices.launcher.openPreview'
                ? DaemonLocalServiceLauncherLeafRequestV1Schema.safeParse(buildLauncherLeafRequest(parsed.input))
                : parseLocalServiceDomainActionRpcRequest(args.actionId, parsed.input);
            if (!request?.success) return invalidParametersResult;
            if (args.actionId === 'localServices.launcher.openPreview') {
                return await leaves.openPreview(request.data, input.ingress);
            }
            if (args.actionId === 'localServices.launcher.registerPreview') {
                return await leaves.registerPreview(request.data, args.context.signal, input.ingress);
            }
            return await leaves.clearHistory(request.data, input.ingress);
        }

        if (args.actionId === 'localServices.preview.status') {
            const routes = input.routes.previewRoutes;
            return routes
                ? await routes.getSnapshot(input.ingress)
                : disabledResult('local_services_preview_routes_unavailable');
        }

        if (args.actionId === 'localServices.preview.openOrCreate') {
            const routes = input.routes.previewRoutes;
            if (!routes?.openOrCreate) {
                return disabledResult('local_services_preview_routes_unavailable');
            }
            const request = parseLocalServiceDomainActionRpcRequest(args.actionId, parsed.input);
            if (!request?.success) return invalidParametersResult;
            const result = await routes.openOrCreate(request.data, args.context.signal, input.ingress);
            return result.ok
                ? result.response
                : carryActionFailureDiagnostic(previewLifecycleDisabledResult(result.reasonCode), result);
        }

        if (args.actionId === 'localServices.preview.revoke') {
            const routes = input.routes.previewRoutes;
            if (!routes?.revoke) {
                return disabledResult('local_services_preview_routes_unavailable');
            }
            const request = parseLocalServiceDomainActionRpcRequest(args.actionId, parsed.input);
            if (!request?.success) return invalidParametersResult;
            const result = await routes.revoke(request.data, input.ingress);
            return result.ok
                ? result.response
                : carryActionFailureDiagnostic(previewLifecycleDisabledResult(result.reasonCode), result);
        }

        if (args.actionId === 'localServices.publicPreview.status') {
            const routes = input.routes.publicPreviewRoutes;
            if (!routes) {
                return disabledResult('local_services_public_preview_routes_unavailable');
            }
            const request = DaemonLocalServicePublicPreviewStatusRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            const snapshot = await routes.getStatus(request.data, input.ingress);
            return requiresAgentEgressRedaction(args.context)
                ? redactLocalServicePublicPreviewSnapshotForAgentEgress(snapshot)
                : snapshot;
        }

        if (args.actionId === 'localServices.publicPreview.create') {
            const routes = input.routes.publicPreviewRoutes;
            if (!routes) {
                return disabledResult('local_services_public_preview_routes_unavailable');
            }
            const request = DaemonLocalServicePublicPreviewCreateRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            try {
                const response = await routes.createExposure(request.data, input.ingress);
                return requiresAgentEgressRedaction(args.context)
                    ? redactLocalServicePublicPreviewCreateResponseForAgentEgress(response)
                    : response;
            } catch (error) {
                if (!(error instanceof LocalServicePublicPreviewCreateRefusal)) throw error;
                // Older development servers used 403 for unavailable prerequisites too.
                const failure = resolveLocalServicePublicPreviewCreateFailureV1(error.reasonCode);
                return { ok: false, errorCode: failure.error, error: `${failure.error}:${failure.reasonCode}`,
                    details: { reasonCode: failure.reasonCode, httpStatus: error.httpStatus } };
            }
        }

        if (args.actionId === 'localServices.publicPreview.revoke') {
            const routes = input.routes.publicPreviewRoutes;
            if (!routes) {
                return disabledResult('local_services_public_preview_routes_unavailable');
            }
            const request = DaemonLocalServicePublicPreviewRevokeRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            const response = await routes.revokeExposure(request.data, input.ingress);
            return requiresAgentEgressRedaction(args.context)
                ? redactLocalServicePublicPreviewRevokeResponseForAgentEgress(response)
                : response;
        }

        if (args.actionId === 'localServices.publicPreview.copyUrl') {
            const routes = input.routes.publicPreviewRoutes;
            if (!routes) {
                return disabledResult('local_services_public_preview_routes_unavailable');
            }
            const request = DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema.safeParse(parsed.input);
            return request.success ? await routes.copyUrl(request.data, input.ingress) : invalidParametersResult;
        }

        return disabledResult('local_services_runtime_action_unbacked');
    };
}
