import { createUnavailableRuntimeActionExecutor, resolveRuntimeActionExecutionFamily } from '@happier-dev/protocol/actions/executor/dispatch';
import { DaemonLocalServicePreviewOpenOrCreateResponseV1Schema, DaemonLocalServicePreviewRevokeResponseV1Schema, type LocalServicePreviewSnapshotV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema, DaemonLocalServicePublicPreviewCreateRequestV1Schema, DaemonLocalServicePublicPreviewRevokeRequestV1Schema, DaemonLocalServicePublicPreviewStatusRequestV1Schema, redactLocalServicePublicPreviewCreateResponseForAgentEgress, redactLocalServicePublicPreviewRevokeResponseForAgentEgress, redactLocalServicePublicPreviewSnapshotForAgentEgress, type LocalServicePublicPreviewSnapshotV1 } from '@happier-dev/protocol/local/services/public/v1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectMachineActionRpcFailure } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { projectUnexpectedActionFailureV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { LocalServiceActionRequestV1Schema, LocalServiceActionResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { projectLocalServiceSessionProgramsActionResultV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { fetchLocalServiceInventorySummaryViaMachineRpc, watchLocalServiceSessionProgramSummaryViaMachineRpc } from '../inventory/machineRpc';
import type { LocalServiceRpcFailureMetadata } from '../rpcFailure';
import { DaemonLocalServiceLauncherLeafRequestV1Schema, DaemonLocalServiceLauncherSnapshotRequestV1Schema, DaemonLocalServiceLauncherStartRequestV1Schema, DaemonLocalServiceLauncherStartResponseV1Schema, type DaemonLocalServiceLauncherLeafRequestV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { requiresAgentEgressRedaction } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { LocalServiceInventorySessionProgramsInputV1Schema, parseLocalServiceDomainActionRpcRequest, resolveLocalServiceActionKindForRuntimeActionId } from '@happier-dev/protocol/actions/specs/localServices';
import type { RuntimeActionExecute, RuntimeActionExecuteArgs } from '@happier-dev/protocol/actions/executor/types';
import { ProjectServiceRelocateInputV1Schema, ProjectServiceRelocateResultV1Schema, type ProjectServiceRelocateInputV1 } from '@happier-dev/protocol/workspaces/projectServiceRelocationV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';

import {
    fetchLocalServiceInventorySnapshot,
    type LocalServiceInventorySnapshotClientInput,
    type LocalServiceInventorySnapshotClientResult,
    type LocalServiceInventorySnapshotRequest,
} from '../inventory/api';
import { invalidateLocalServiceInventoryStore, publishLocalServiceInventorySnapshot, publishLocalServiceInventorySummary } from '../inventory/sharedStore';
import type { LocalServiceInventorySnapshot } from '../inventory/store';
import {
    fetchLocalServiceLauncherSnapshot,
    type LocalServiceLauncherSnapshotClientInput,
    type LocalServiceLauncherSnapshotClientResult,
    type LocalServiceLauncherSnapshotRequest,
} from '../launch/api';
import type {
    LocalServiceLauncherHistoryClearClientInput,
    LocalServiceLauncherHistoryClearClientResult,
    LocalServiceLauncherLeafTargetClientInput,
    LocalServiceLauncherOpenPreviewClientResult,
    LocalServiceLauncherRegisterPreviewClientResult,
    LocalServiceLauncherStartClientInput,
    LocalServiceLauncherStartClientResult,
} from '../launch/types';
import { invalidateLocalServiceLauncherStores, publishLocalServiceLauncherSnapshot, recoverLocalServiceLauncherStores } from '../launch/sharedStore';
import type { LocalServiceLauncherSnapshot } from '../launch/types';
import {
    clearLocalServiceLauncherHistoryViaMachineRpc,
    openLocalServiceLauncherPreviewViaMachineRpc,
    registerLocalServiceLauncherPreviewViaMachineRpc,
} from '../launch/machineRpc';
import {
    normalizeLocalServicePreviewSnapshotPayload,
    type LocalServicePreviewSnapshotClientInput,
} from '../preview/api';
import {
    fetchLocalServicePreviewSnapshotViaMachineRpc,
    type LocalServicePreviewSnapshotRpcResult,
} from '../preview/machineRpc';
import { publishLocalServicePreviewSnapshot } from '../preview/sharedStore';
import type { LocalServicePreviewSnapshot } from '../preview/store';
import type {
    LocalServicePublicPreviewCopyUrlClientInput,
    LocalServicePublicPreviewCopyUrlClientResult,
    LocalServicePublicPreviewCreateClientInput,
    LocalServicePublicPreviewCreateClientResult,
    LocalServicePublicPreviewRevokeClientInput,
    LocalServicePublicPreviewRevokeClientResult,
    LocalServicePublicPreviewStatusClientInput,
    LocalServicePublicPreviewStatusClientResult,
    LocalServicePublicPreviewFailureReason,
} from '../publicPreview/api';
import { publishLocalServicePublicPreviewCreation, publishLocalServicePublicPreviewSnapshot } from '../publicPreview/sharedStore';

export type CreateLocalServicesRuntimeActionExecutorInput = Readonly<{
    /** Captured by the existing UI Action Account owner, never resolved from ambient state on reply. */
    catalogBinding?: Readonly<{ lifetime: ServerAccountScopeLifetime; credentialKey: string }>;
    executeOnMachine?: RuntimeActionExecute;
    isForeignMachine?: (machineId: string) => boolean;
    /** Null when a computer hosts this Move, as it does everywhere but on somebody else's with an encrypted Account. */
    moveServiceFromDevice?: (move: ProjectServiceRelocateInputV1, context: RuntimeActionExecuteArgs['context']) => Promise<unknown>;
    resolveMachineId?: (args: RuntimeActionExecuteArgs) => string | null | undefined;
    readWorkspaceRefs?: () => Readonly<{ serverId: string; accountId: string; refs: readonly WorkspaceRefV1[] }> | null;
    request?: LocalServiceInventorySnapshotRequest
        | LocalServiceLauncherSnapshotRequest;
    fetchInventorySnapshot?: (
        input: LocalServiceInventorySnapshotClientInput,
    ) => Promise<LocalServiceInventorySnapshotClientResult>;
    onInventorySnapshot?: (input: Readonly<{
        machineId: string;
        serverId?: string;
        sessionId?: string;
        snapshot: LocalServiceInventorySnapshot;
    }>) => void;
    fetchLauncherSnapshot?: (
        input: LocalServiceLauncherSnapshotClientInput,
    ) => Promise<LocalServiceLauncherSnapshotClientResult>;
    onLauncherSnapshot?: (input: Pick<DaemonLocalServiceLauncherLeafRequestV1, 'scope' | 'workspaceRoot'> & Readonly<{
        machineId: string;
        serverId?: string;
        sessionId?: string;
        snapshot: LocalServiceLauncherSnapshot;
    }>) => void;
    startLauncherTarget?: (
        input: LocalServiceLauncherStartClientInput,
    ) => Promise<LocalServiceLauncherStartClientResult>;
    // LSV-1 launcher leaves. Default to the canonical UI→daemon machine-RPC transport (mirroring
    // the preview openOrCreate/revoke pattern) so a bare executor is executor-backed, never
    // `local_services_runtime_action_unbacked`; injectable for isolated unit tests.
    openLauncherPreview?: (
        input: LocalServiceLauncherLeafTargetClientInput,
    ) => Promise<LocalServiceLauncherOpenPreviewClientResult>;
    registerLauncherPreview?: (
        input: LocalServiceLauncherLeafTargetClientInput,
    ) => Promise<LocalServiceLauncherRegisterPreviewClientResult>;
    clearLauncherHistory?: (
        input: LocalServiceLauncherHistoryClearClientInput,
    ) => Promise<LocalServiceLauncherHistoryClearClientResult>;
    fetchPreviewSnapshot?: (
        input: LocalServicePreviewSnapshotClientInput,
    ) => Promise<LocalServicePreviewSnapshotRpcResult>;
    // Action-driven invalidation sink: each preview lifecycle/status snapshot is published into
    // the shared preview-status store (PRV-4) so an open pane refreshes immediately. Defaults to
    // the singleton store; injectable for isolated unit tests.
    onPreviewSnapshot?: (input: Readonly<{
        machineId: string;
        serverId?: string;
        snapshot: LocalServicePreviewSnapshot;
    }>) => void;
    onPublicPreviewSnapshot?: (input: Readonly<{
        machineId: string;
        serverId?: string;
        sessionId?: string;
        previewId?: string;
        exposureId?: string;
        snapshot: LocalServicePublicPreviewSnapshotV1;
    }>) => void;
    fetchPublicPreviewStatus?: (
        input: LocalServicePublicPreviewStatusClientInput,
    ) => Promise<LocalServicePublicPreviewStatusClientResult>;
    createPublicPreviewExposure?: (
        input: LocalServicePublicPreviewCreateClientInput,
    ) => Promise<LocalServicePublicPreviewCreateClientResult>;
    revokePublicPreviewExposure?: (
        input: LocalServicePublicPreviewRevokeClientInput,
    ) => Promise<LocalServicePublicPreviewRevokeClientResult>;
    copyPublicPreviewUrl?: (
        input: LocalServicePublicPreviewCopyUrlClientInput,
    ) => Promise<LocalServicePublicPreviewCopyUrlClientResult>;
    fallback?: RuntimeActionExecute;
}>;

type LocalServicesRouteKind = 'inventory' | 'launcher' | 'preview' | 'public_preview' | 'action';
type LocalServicesRouteFailureReason = LocalServicePublicPreviewFailureReason;
type LocalServicesRuntimeActionDisabledReason =
    | 'local_services_machine_unavailable'
    | 'local_services_runtime_action_unbacked'
    | `local_services_${LocalServicesRouteKind}_${LocalServicesRouteFailureReason}`
    | `local_services_preview_refused:${string}`;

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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeNonEmptyString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function isLocalServicesRuntimeAction(actionId: RuntimeActionExecuteArgs['actionId']): boolean {
    return resolveRuntimeActionExecutionFamily(actionId) === 'localServices';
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

function readMachineIdFromInput(input: unknown): string | null {
    if (!isRecord(input)) return null;
    const directMachineId = normalizeNonEmptyString(input.machineId);
    if (directMachineId) return directMachineId;
    return isRecord(input.target) ? normalizeNonEmptyString(input.target.machineId) : null;
}

function readSessionIdFromInput(input: unknown): string | null {
    return isRecord(input) ? normalizeNonEmptyString(input.sessionId) : null;
}

function readWorkspaceIdFromInput(input: unknown): string | null {
    return isRecord(input) ? normalizeNonEmptyString(input.workspaceId) : null;
}

function readTargetIdFromInput(input: unknown): string | null {
    return isRecord(input) ? normalizeNonEmptyString(input.targetId) : null;
}

function publishLifecycleSnapshot(
    sink: (input: Readonly<{ machineId: string; serverId?: string; snapshot: LocalServicePreviewSnapshot }>) => void,
    machineId: string,
    serverId: string | undefined,
    snapshot: LocalServicePreviewSnapshotV1,
): void {
    const normalized = normalizeLocalServicePreviewSnapshotPayload(snapshot, machineId);
    if (normalized) {
        sink({ machineId, serverId, snapshot: normalized });
    }
}

function publishPublicPreviewSnapshot(
    sink: NonNullable<CreateLocalServicesRuntimeActionExecutorInput['onPublicPreviewSnapshot']>,
    input: Readonly<{
        machineId: string;
        serverId?: string;
        sessionId?: string;
        previewId?: string;
        exposureId?: string;
        snapshot?: LocalServicePublicPreviewSnapshotV1;
    }>,
): void {
    if (!input.snapshot) {
        return;
    }
    sink({
        machineId: input.machineId,
        serverId: input.serverId,
        sessionId: input.sessionId,
        previewId: input.previewId,
        exposureId: input.exposureId,
        snapshot: input.snapshot,
    });
}

function resolveMachineId(input: Readonly<{
    parsedInput: unknown;
    args: RuntimeActionExecuteArgs;
    fallback?: (args: RuntimeActionExecuteArgs) => string | null | undefined;
}>): string | null {
    return readMachineIdFromInput(input.parsedInput)
        ?? normalizeNonEmptyString(input.fallback?.(input.args));
}

function routeFailureResult(
    context: RuntimeActionExecuteArgs['context'],
    kind: LocalServicesRouteKind,
    reason: LocalServicesRouteFailureReason,
    failure?: LocalServiceRpcFailureMetadata,
) {
    return failure?.failure ? (requiresAgentEgressRedaction(context)
        ? projectMachineActionRpcFailure(failure.failure) : failure.failure) : { ...disabledResult(`local_services_${kind}_${reason}`),
        ...(failure?.reasonCode ? { details: { reasonCode: failure.reasonCode } } : {}) };
}

export function createLocalServicesRuntimeActionExecutor(
    input: CreateLocalServicesRuntimeActionExecutorInput = {},
): RuntimeActionExecute {
    const fallback = input.fallback ?? createUnavailableRuntimeActionExecutor();
    const catalogBinding = input.catalogBinding;
    const catalogScope = catalogBinding ? { serverId: catalogBinding.lifetime.scope.serverId,
        accountId: catalogBinding.lifetime.scope.accountId, credentialKey: catalogBinding.credentialKey } : {};
    const mayPublishCatalog = (serverId: string | null | undefined) => !catalogBinding || (
        catalogBinding.lifetime.isCurrent() && (!serverId
            || areServerProfileIdentifiersEquivalent(serverId, catalogBinding.lifetime.scope.serverId)));
    const invalidateServiceStores = (target: Parameters<typeof invalidateLocalServiceInventoryStore>[0]) => {
        if (mayPublishCatalog(target.serverId)) {
            invalidateLocalServiceInventoryStore({ ...target, ...catalogScope });
            invalidateLocalServiceLauncherStores({ ...target, ...catalogScope });
        }
    };
    const fetchInventorySnapshot = input.fetchInventorySnapshot ?? fetchLocalServiceInventorySnapshot;
    const onInventorySnapshot: NonNullable<CreateLocalServicesRuntimeActionExecutorInput['onInventorySnapshot']> = published => {
        if (mayPublishCatalog(published.serverId)) {
            if (input.onInventorySnapshot) input.onInventorySnapshot(published);
            else publishLocalServiceInventorySnapshot({ ...published, ...catalogScope }, published.snapshot);
        }
    };
    const fetchLauncherSnapshot = input.fetchLauncherSnapshot ?? fetchLocalServiceLauncherSnapshot;
    const onLauncherSnapshot: NonNullable<CreateLocalServicesRuntimeActionExecutorInput['onLauncherSnapshot']> = published => {
        if (mayPublishCatalog(published.serverId)) {
            if (input.onLauncherSnapshot) input.onLauncherSnapshot(published);
            else publishLocalServiceLauncherSnapshot({ ...published, ...catalogScope }, published.snapshot);
        }
    };
    const startLauncherTarget = input.startLauncherTarget;
    const openLauncherPreview = input.openLauncherPreview ?? openLocalServiceLauncherPreviewViaMachineRpc;
    const registerLauncherPreview = input.registerLauncherPreview ?? registerLocalServiceLauncherPreviewViaMachineRpc;
    const clearLauncherHistory = input.clearLauncherHistory ?? clearLocalServiceLauncherHistoryViaMachineRpc;
    const fetchPreviewSnapshot = input.fetchPreviewSnapshot ?? fetchLocalServicePreviewSnapshotViaMachineRpc;
    const onPreviewSnapshot: NonNullable<CreateLocalServicesRuntimeActionExecutorInput['onPreviewSnapshot']> = published => {
        if (!mayPublishCatalog(published.serverId)) return;
        if (input.onPreviewSnapshot) input.onPreviewSnapshot(published);
        else publishLocalServicePreviewSnapshot({ machineId: published.machineId, serverId: published.serverId,
            ...catalogScope }, published.snapshot);
    };
    const onPublicPreviewSnapshot: NonNullable<CreateLocalServicesRuntimeActionExecutorInput['onPublicPreviewSnapshot']> = published => {
        if (!mayPublishCatalog(published.serverId)) return;
        if (input.onPublicPreviewSnapshot) input.onPublicPreviewSnapshot(published);
        else publishLocalServicePublicPreviewSnapshot(
            {
                machineId: published.machineId,
                serverId: published.serverId,
                sessionId: published.sessionId,
                previewId: published.previewId,
                exposureId: published.exposureId,
                ...catalogScope,
            },
            published.snapshot,
        );
    };
    const fetchPublicPreviewStatus = input.fetchPublicPreviewStatus;
    const createPublicPreviewExposure = input.createPublicPreviewExposure;
    const revokePublicPreviewExposure = input.revokePublicPreviewExposure;
    const copyPublicPreviewUrl = input.copyPublicPreviewUrl;

    return async (args) => {
        if (!isLocalServicesRuntimeAction(args.actionId)) {
            return await fallback(args);
        }

        const parsed = parseRuntimeActionInput(args);
        if (!parsed.ok) return parsed.result;

        if (args.actionId === 'projects.service.relocate') {
            const request = ProjectServiceRelocateInputV1Schema.parse(parsed.input);
            const refuse = (reasonCode: string) => ({ status: 'refused' as const, reasonCode });
            if (args.context.serverId && !areServerProfileIdentifiersEquivalent(args.context.serverId, request.workspace.serverId)) {
                return refuse('workspace_ref_wrong_home');
            }
            const accepted = input.readWorkspaceRefs?.();
            if (!accepted || (args.context.runtimeAccountId && args.context.runtimeAccountId !== accepted.accountId)) {
                return refuse('workspace_refs_unavailable');
            }
            if (!areServerProfileIdentifiersEquivalent(accepted.serverId, request.workspace.serverId)) {
                return refuse('workspace_ref_wrong_home');
            }
            const source = resolveWorkspaceRefById(accepted.refs, request.workspace.refId, request.workspace.serverId);
            if (source.kind !== 'resolved') {
                return refuse(source.kind === 'missing' ? 'workspace_ref_not_accepted' : `workspace_ref_${source.kind}`);
            }
            // A remote Workspace is on no computer, so no computer can move its service.
            const sourceMachineId = source.ref.machineId;
            if (!sourceMachineId) return refuse('target_unavailable');
            const target = args.context.externalActionTarget;
            if (target && (target.kind !== 'machine' || target.machineId !== sourceMachineId)) {
                return refuse('target_unavailable');
            }
            if (!input.executeOnMachine) return disabledResult('local_services_runtime_action_unbacked');
            const result = await input.moveServiceFromDevice?.(request, args.context) ?? await input.executeOnMachine({ ...args, input: request, context: {
                ...args.context,
                externalActionTarget: target ?? { kind: 'machine', machineId: sourceMachineId },
            } });
            const outcome = ProjectServiceRelocateResultV1Schema.safeParse(result);
            if (outcome.success && ['accepted', 'moved', 'unchanged'].includes(outcome.data.status)) {
                for (const machineId of new Set([sourceMachineId, request.currentTarget.machineId, request.selectedTarget.machineId])) {
                    invalidateServiceStores({ machineId, serverId: request.workspace.serverId });
                }
            }
            return result;
        }

        const machineId = resolveMachineId({
            parsedInput: parsed.input,
            args,
            fallback: input.resolveMachineId,
        });
        const serverId = normalizeNonEmptyString(args.context.serverId) ?? undefined;
        const sessionId = readSessionIdFromInput(parsed.input) ?? normalizeNonEmptyString(args.context.defaultSessionId) ?? undefined;
        const workspaceId = readWorkspaceIdFromInput(parsed.input) ?? undefined;

        if (args.actionId === 'localServices.inventory.list' || args.actionId === 'localServices.inventory.refresh') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            if (args.actionId === 'localServices.inventory.list') {
                const sessionPrograms = LocalServiceInventorySessionProgramsInputV1Schema.safeParse(parsed.input);
                if (sessionPrograms.success) {
                    const scope = catalogBinding?.lifetime.scope;
                    if (!scope) return disabledResult('local_services_runtime_action_unbacked');
                    const summary = await watchLocalServiceSessionProgramSummaryViaMachineRpc({
                        serverId: serverId ?? scope.serverId, accountId: scope.accountId, machineId,
                        projection: { sessionId: sessionPrograms.data.sessionId, includePrograms: true },
                        signal: args.context.signal,
                    });
                    if (!summary?.programs) return routeFailureResult(args.context, 'inventory', 'request_failed');
                    return projectLocalServiceSessionProgramsActionResultV1(summary);
                }
            }
            if (args.actionId === 'localServices.inventory.list' && isRecord(parsed.input) && parsed.input.projection === 'count') {
                const result = await fetchLocalServiceInventorySummaryViaMachineRpc({ machineId, serverId,
                    ...(catalogBinding ? { accountId: catalogBinding.lifetime.scope.accountId } : {}), signal: args.context.signal });
                if (!result.ok) return routeFailureResult(args.context, 'inventory', result.reason, result);
                const summary = result.summary;
                if (mayPublishCatalog(serverId)) publishLocalServiceInventorySummary({ machineId, serverId, ...catalogScope }, summary);
                return { summary };
            }
            const result = await fetchInventorySnapshot({
                machineId,
                serverId,
                ...(catalogBinding ? { accountId: catalogBinding.lifetime.scope.accountId } : {}),
                sessionId,
                refresh: args.actionId === 'localServices.inventory.refresh',
                signal: args.context.signal,
                request: input.request,
            });
            if (!result.ok) return routeFailureResult(args.context, 'inventory', result.reason, result);
            onInventorySnapshot({ machineId, serverId, sessionId, snapshot: result.snapshot });
            if (args.actionId === 'localServices.inventory.refresh' && mayPublishCatalog(serverId)) {
                recoverLocalServiceLauncherStores({ machineId, serverId, ...catalogScope });
            }
            return result.snapshot;
        }

        if (args.actionId === 'localServices.launcher.snapshot') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const request = DaemonLocalServiceLauncherSnapshotRequestV1Schema.safeParse({
                machineId, sessionId,
                ...(isRecord(parsed.input) && parsed.input.scope !== undefined ? { scope: parsed.input.scope } : {}),
                ...(isRecord(parsed.input) && parsed.input.workspaceRoot !== undefined ? { workspaceRoot: parsed.input.workspaceRoot } : {}),
            });
            if (!request.success) return invalidParametersResult;
            const result = await fetchLauncherSnapshot({
                ...request.data,
                serverId,
                ...(catalogBinding ? { accountId: catalogBinding.lifetime.scope.accountId } : {}),
                signal: args.context.signal,
                request: input.request,
            });
            if (!result.ok) return routeFailureResult(args.context, 'launcher', result.reason, result);
            onLauncherSnapshot({ ...request.data, serverId, snapshot: result.snapshot });
            return result.snapshot;
        }

        if (args.actionId === 'localServices.launcher.start') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const targetId = readTargetIdFromInput(parsed.input);
            if (!targetId) return invalidParametersResult;
            const request = DaemonLocalServiceLauncherStartRequestV1Schema.parse(parsed.input);
            // Another person's computer starts it for the caller, with the folders and saved setup their device sends along.
            if (input.isForeignMachine?.(machineId) && input.executeOnMachine) {
                const result = await input.executeOnMachine({ ...args, input: request, context: {
                    ...args.context, externalActionTarget: args.context.externalActionTarget ?? { kind: 'machine', machineId },
                } });
                const response = DaemonLocalServiceLauncherStartResponseV1Schema.safeParse(result);
                if (response.success && response.data.status === 'succeeded') invalidateServiceStores({ machineId, serverId });
                return result;
            }
            if (!startLauncherTarget) return routeFailureResult(args.context, 'launcher', 'unavailable');
            const result = await startLauncherTarget({
                machineId,
                targetId,
                serverId,
                sessionId,
                workspaceId,
                ...(request.choice ? { choice: request.choice } : {}),
                ...(request.workspace ? { workspace: request.workspace } : {}),
                ...(request.declaration ? { declaration: request.declaration } : {}),
                ...(request.expectedEffectDigest ? { expectedEffectDigest: request.expectedEffectDigest } : {}),
                ...(args.context.signal ? { signal: args.context.signal } : {}),
            });
            if (!result.ok) {
                if (result.reason !== 'outcome_unknown' && result.reason !== 'invalid_response') {
                    return routeFailureResult(args.context, 'launcher', result.reason, result);
                }
                // The launcher owns whether its reply proves settlement. Keep the transport evidence alongside that outcome.
                const requestId = result.failure?.requestId ?? args.context.actionRequestId;
                return { ...(result.failure ? (requiresAgentEgressRedaction(args.context)
                    ? projectMachineActionRpcFailure(result.failure) : result.failure) : {}), ...projectUnexpectedActionFailureV1(null),
                    ...(requestId ? { requestId } : {}) };
            }
            onLauncherSnapshot({ machineId, serverId, sessionId,
                ...(request.workspace ? { scope: 'workspace' as const, workspaceRoot: request.workspace.rootPath } : {}),
                snapshot: result.response.snapshot });
            // The receipt above already publishes the scoped launcher projection and
            // refreshes its other mounted projections. Only inventory still needs a read.
            if (result.response.status === 'succeeded' && mayPublishCatalog(serverId)) {
                invalidateLocalServiceInventoryStore({ machineId, serverId, ...catalogScope });
            }
            return result.response;
        }

        if (args.actionId === 'localServices.launcher.openPreview') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const targetId = readTargetIdFromInput(parsed.input);
            if (!targetId) return invalidParametersResult;
            const result = await openLauncherPreview({ machineId, targetId, serverId, sessionId, signal: args.context.signal });
            return result.ok ? result.response : routeFailureResult(args.context, 'launcher', result.reason, result);
        }

        if (args.actionId === 'localServices.launcher.registerPreview') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const targetId = readTargetIdFromInput(parsed.input);
            if (!targetId) return invalidParametersResult;
            const result = await registerLauncherPreview({ machineId, targetId, serverId, sessionId, signal: args.context.signal });
            return result.ok ? result.response : routeFailureResult(args.context, 'launcher', result.reason, result);
        }

        if (args.actionId === 'localServices.launcher.history.clear') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const request = DaemonLocalServiceLauncherLeafRequestV1Schema.parse({
                machineId,
                ...(sessionId ? { sessionId } : {}),
                ...(isRecord(parsed.input) && parsed.input.scope ? { scope: parsed.input.scope } : {}),
                ...(isRecord(parsed.input) && parsed.input.workspaceRoot ? { workspaceRoot: parsed.input.workspaceRoot } : {}),
                ...(readTargetIdFromInput(parsed.input) ? { targetId: readTargetIdFromInput(parsed.input) } : {}),
            });
            const context: UiActionExecutorContext = args.context;
            const accountId = context.expectedAccountId ?? context.runtimeAccountId;
            const result = await clearLauncherHistory({ ...request, serverId,
                ...(accountId ? { accountId } : {}),
                ...(context.signal ? { signal: context.signal } : {}),
            });
            if (!result.ok) return routeFailureResult(args.context, 'launcher', result.reason, result);
            onLauncherSnapshot({ ...request, serverId, snapshot: result.response.snapshot });
            return result.response;
        }

        if (args.actionId === 'localServices.preview.status') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const result = await fetchPreviewSnapshot({
                machineId,
                serverId,
                signal: args.context.signal,
            });
            if (!result.ok) return routeFailureResult(args.context, 'preview', result.reason, result);
            // Converge the action read into the shared store so the status truth and the open pane
            // do not diverge (DUP-6).
            onPreviewSnapshot({ machineId, serverId, snapshot: result.snapshot });
            return result.protocolSnapshot;
        }

        if (args.actionId === 'localServices.preview.openOrCreate' || args.actionId === 'localServices.preview.revoke') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const request = parseLocalServiceDomainActionRpcRequest(args.actionId, {
                ...(isRecord(parsed.input) ? parsed.input : {}), machineId,
            });
            if (!request?.success) return invalidParametersResult;
            if (!input.executeOnMachine) return routeFailureResult(args.context, 'preview', 'unavailable');
            // UI review already admitted this intent. Use the incumbent Account Action
            // transport so the receiving Machine gets the requester's private carrier.
            const result = await input.executeOnMachine({ ...args, input: request.data, context: {
                ...args.context, externalActionTarget: args.context.externalActionTarget ?? { kind: 'machine', machineId },
            } });
            const response = args.actionId === 'localServices.preview.openOrCreate'
                ? DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.safeParse(result)
                : DaemonLocalServicePreviewRevokeResponseV1Schema.safeParse(result);
            if (response.success) publishLifecycleSnapshot(onPreviewSnapshot, machineId, serverId, response.data.snapshot);
            return result;
        }

        if (args.actionId === 'localServices.publicPreview.status') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const request = DaemonLocalServicePublicPreviewStatusRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            if (!fetchPublicPreviewStatus) return routeFailureResult(args.context, 'public_preview', 'unavailable');
            const result = await fetchPublicPreviewStatus({
                request: request.data,
                serverId,
                signal: args.context.signal,
            });
            if (!result.ok) return routeFailureResult(args.context, 'public_preview', result.reason, result);
            publishPublicPreviewSnapshot(onPublicPreviewSnapshot, {
                machineId,
                serverId,
                sessionId: request.data.sessionId,
                previewId: request.data.previewId,
                exposureId: request.data.exposureId,
                snapshot: result.snapshot,
            });
            return requiresAgentEgressRedaction(args.context)
                ? redactLocalServicePublicPreviewSnapshotForAgentEgress(result.snapshot)
                : result.snapshot;
        }

        if (args.actionId === 'localServices.publicPreview.create') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const request = DaemonLocalServicePublicPreviewCreateRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            if (!createPublicPreviewExposure) return routeFailureResult(args.context, 'public_preview', 'unavailable');
            const result = await createPublicPreviewExposure({
                request: request.data,
                serverId,
                signal: args.context.signal,
            });
            if (!result.ok) return routeFailureResult(args.context, 'public_preview', result.reason, result);
            if (result.response.snapshot) {
                publishPublicPreviewSnapshot(onPublicPreviewSnapshot, {
                    machineId,
                    serverId,
                    sessionId: request.data.sessionId,
                    previewId: request.data.previewId,
                    snapshot: result.response.snapshot,
                });
            } else if (mayPublishCatalog(serverId)) {
                publishLocalServicePublicPreviewCreation({ serverId, ...catalogScope }, result.response.exposure);
            }
            return requiresAgentEgressRedaction(args.context)
                ? redactLocalServicePublicPreviewCreateResponseForAgentEgress(result.response)
                : result.response;
        }

        if (args.actionId === 'localServices.publicPreview.revoke') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const request = DaemonLocalServicePublicPreviewRevokeRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            if (!revokePublicPreviewExposure) return routeFailureResult(args.context, 'public_preview', 'unavailable');
            const result = await revokePublicPreviewExposure({
                request: request.data,
                serverId,
                signal: args.context.signal,
            });
            if (!result.ok) return routeFailureResult(args.context, 'public_preview', result.reason, result);
            publishPublicPreviewSnapshot(onPublicPreviewSnapshot, {
                machineId,
                serverId,
                sessionId: request.data.sessionId,
                previewId: request.data.previewId,
                exposureId: request.data.exposureId,
                snapshot: result.response.snapshot,
            });
            return requiresAgentEgressRedaction(args.context)
                ? redactLocalServicePublicPreviewRevokeResponseForAgentEgress(result.response)
                : result.response;
        }

        if (args.actionId === 'localServices.publicPreview.copyUrl') {
            if (!machineId) return disabledResult('local_services_machine_unavailable');
            const request = DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema.safeParse(parsed.input);
            if (!request.success) return invalidParametersResult;
            if (!copyPublicPreviewUrl) return routeFailureResult(args.context, 'public_preview', 'unavailable');
            const result = await copyPublicPreviewUrl({
                request: request.data,
                serverId,
                signal: args.context.signal,
            });
            return result.ok ? result.response : routeFailureResult(args.context, 'public_preview', result.reason, result);
        }

        if (args.actionId.startsWith('localServices.actions.')) {
            const request = LocalServiceActionRequestV1Schema.safeParse(parsed.input);
            if (
                !request.success
                || resolveLocalServiceActionKindForRuntimeActionId(args.actionId) !== request.data.action
            ) {
                return invalidParametersResult;
            }
            const target = args.context.externalActionTarget;
            if (target && (target.kind !== 'machine' || target.machineId !== request.data.target.machineId)) {
                return invalidParametersResult;
            }
            if (!input.executeOnMachine) return routeFailureResult(args.context, 'action', 'unavailable');
            const result = await input.executeOnMachine({ ...args, input: request.data, context: {
                ...args.context, externalActionTarget: target ?? { kind: 'machine', machineId: request.data.target.machineId },
            } });
            if (args.actionId === 'localServices.actions.openPreview') {
                // Preview Open shares the lifecycle DTO, rather than the legacy audited-control envelope.
                const response = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.safeParse(result);
                if (response.success) publishLifecycleSnapshot(onPreviewSnapshot, request.data.target.machineId, serverId, response.data.snapshot);
                return result;
            }
            const response = LocalServiceActionResultV1Schema.safeParse(result);
            // Mutation settlement is shared by every UI entry point. A successful write
            // also recovers retired inventory and requester-scoped launcher watches.
            if (response.success && response.data.status === 'succeeded'
                && request.data.action !== 'copy_url' && request.data.action !== 'open_preview') {
                invalidateServiceStores({ machineId: request.data.target.machineId, serverId });
            }
            return result;
        }

        return disabledResult('local_services_runtime_action_unbacked');
    };
}
