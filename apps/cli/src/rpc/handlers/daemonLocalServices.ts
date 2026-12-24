import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { LocalServiceInventoryCountResponseV1Schema, type LocalServiceInventoryCountResponseV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema, type DaemonLocalServiceSessionProgramSummaryWatchResponseV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { DaemonLocalServiceInventoryLauncherWatchResponseV1Schema, type DaemonLocalServiceInventoryLauncherWatchResponseV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { DaemonLocalServiceActionExecuteRequestV1Schema, DaemonLocalServiceActionExecuteResponseV1Schema, LocalServiceCopyUrlResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import { DaemonLocalServiceInventoryRefreshRequestV1Schema, DaemonLocalServiceInventoryRefreshResponseV1Schema, DaemonLocalServiceInventorySnapshotRequestV1Schema, DaemonLocalServiceInventorySnapshotResponseV1Schema, DaemonLocalServiceInventoryWatchRequestV1Schema, DaemonLocalServiceInventoryWatchResponseV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { DaemonLocalServiceLauncherHistoryClearResponseV1Schema, DaemonLocalServiceLauncherLeafRequestV1Schema, DaemonLocalServiceLauncherOpenPreviewResponseV1Schema, DaemonLocalServiceLauncherRegisterPreviewResponseV1Schema, DaemonLocalServiceLauncherSnapshotRequestV1Schema, DaemonLocalServiceLauncherSnapshotResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema, DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema, DaemonLocalServicePublicPreviewCreateRequestV1Schema, DaemonLocalServicePublicPreviewCreateResponseV1Schema, DaemonLocalServicePublicPreviewRevokeRequestV1Schema, DaemonLocalServicePublicPreviewRevokeResponseV1Schema, DaemonLocalServicePublicPreviewStatusRequestV1Schema, DaemonLocalServicePublicPreviewStatusResponseV1Schema, isLocalServicePublicPreviewCreateConfirmed } from '@happier-dev/protocol/local/services/public/v1';
import type { DaemonLocalServiceInventoryRefreshResponseV1, DaemonLocalServiceInventorySnapshotResponseV1, DaemonLocalServiceInventoryWatchResponseV1, DaemonLocalServiceLauncherHistoryClearResponseV1, DaemonLocalServiceLauncherOpenPreviewResponseV1, DaemonLocalServiceLauncherRegisterPreviewResponseV1, DaemonLocalServiceLauncherSnapshotResponseV1, DaemonLocalServicePublicPreviewCopyUrlResponseV1, DaemonLocalServicePublicPreviewCreateResponseV1, DaemonLocalServicePublicPreviewRevokeResponseV1, DaemonLocalServicePublicPreviewStatusResponseV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS, resolveLocalServiceActionKindForRuntimeActionId } from '@happier-dev/protocol/actions/specs/localServices';
import type { RuntimeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RpcHandler } from '@/api/rpc/types';

import type { LocalServiceActionRoutes } from '@/daemon/local/services/actions/routes';
import type { LocalServiceInventoryRoutes } from '@/daemon/local/services/inventory/routes';
import { projectLocalServiceInventorySnapshotDeltaV1, projectLocalServiceInventorySnapshotV1 } from '@/daemon/local/services/inventory/wire';
import type { LocalServiceLauncherRoutes } from '@/daemon/local/services/launch/routes';
import type { LocalServicePreviewRoutes } from '@/daemon/local/services/preview/routes';
import type { LocalServicePublicPreviewRoutes } from '@/daemon/local/services/public/routes';
import { registerDaemonLocalServicePreviewSnapshotHandler, type DaemonLocalServicePreviewSnapshotHandlerOptions } from './daemonLocalServicePreviewSnapshot';
import { registerActionSpecRpcHandlers, type RegisterActionSpecRpcHandlersParams } from './registerActionSpecRpcHandlers';
import { MACHINE_SERVICE_FRONTDOOR_ACTION_IDS } from '@happier-dev/protocol/local/services/actionIdsV1';
import { assertLocalServiceReadCustody } from '@/daemon/local/services/credentialAdmission';
import { buildActionExecutorContextForRpc } from './_actionDispatchAdapter';
import { createLocalServiceLauncherSnapshotReader } from '@/daemon/local/services/launch/snapshotReader';
import { readRequesterSessionPlacement } from '@/daemon/sessionRegistry';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import type { RequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { retainRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionRuntimeContextLifetime';
import { readDefaultSessionIdFromRpcInput } from './registerActionSpecRpcHandlers';

export type DaemonLocalServicesMachineRpcRoutes = Pick<DaemonLocalServicePreviewSnapshotHandlerOptions,
    'projectManagedServices' | 'machineId' | 'serverId'> & Readonly<{
    /** Actual Account of this connection's daemon credential, never a caller-supplied actor. */
    accountId?: string;
    localServicesInventory?:
        & Pick<LocalServiceInventoryRoutes, 'getSnapshot' | 'refreshSnapshot'>
        & Partial<Pick<LocalServiceInventoryRoutes, 'watchSnapshot' | 'watchLauncherSnapshot' | 'watchSessionProgramSummary' | 'getSummary'>>
        | null;
    localServicesLauncher?: Pick<LocalServiceLauncherRoutes, 'getSnapshot'> & Partial<Pick<LocalServiceLauncherRoutes, 'startTarget' | 'leaves' | 'prepareStartApproval' | 'bindStartOperations'>> | null;
    localServicesPreview?: LocalServicePreviewRoutes | null;
    localServicesActions?: Pick<LocalServiceActionRoutes, 'execute'> | null;
    localServicesPublicPreview?: LocalServicePublicPreviewRoutes | null;
    /** Receiving host constructs the full credential-scoped policy executor with genuine ingress. */
    resolveLauncherActionExecutor?: RegisterActionSpecRpcHandlersParams['resolveActionExecutor'];
    /** Machine core's Session custody, lent to an admitted guest's own Session (see withGuestSession). */
    sessionAccounts?: Pick<RequesterSessionAccountContextCustody, 'resolveSessionAccountContext' | 'releaseSessionAccountContext'>;
}>;

type LocalServiceStartReview = Awaited<ReturnType<NonNullable<LocalServiceLauncherRoutes['prepareStartApproval']>>>;

/** The Session a Services call names: an Action's own `sessionId` or invoking Session, a launcher read's or
 * watch's Session scope, or its Start review's request. */
function readServiceCallSessionId(raw: unknown): string | undefined {
    const targeted = TargetedActionRpcRequestV1Schema.safeParse(raw);
    if (targeted.success) return readDefaultSessionIdFromRpcInput(targeted.data.input) ?? targeted.data.defaultSessionId;
    const field = (value: unknown, key: string): unknown => value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
    return readDefaultSessionIdFromRpcInput(field(field(raw, 'launcherProjection'), 'request'))
        ?? readDefaultSessionIdFromRpcInput(field(field(raw, 'startReview'), 'request'))
        ?? readDefaultSessionIdFromRpcInput(raw);
}

/**
 * The one admission of a guest's Services call on this Machine (owner rulings 2026-11-23 "A guest
 * with Use on a shared Machine can start Services there" and "tell once, never block"). A person
 * Home admitted to this Machine (its `machineAdmission`: Use or higher) whose personal call names a
 * Session running here as them acts with the custody that Session already holds; nothing new
 * travels. A Session that runs here without their sign-in lends nothing to act with; its person still
 * reads its Services, by this Machine's own record of whom it ran for. Everyone else is left exactly as
 * received, so the executor's existing refusal (`custodian_only`) and its cause stand.
 */
async function withGuestSession<TRequest, TResponse>(
    accounts: DaemonLocalServicesMachineRpcRoutes['sessionAccounts'],
    raw: TRequest, context: RpcHandlerContext | undefined,
    handler: RpcHandler<TRequest, TResponse>,
): Promise<TResponse> {
    const admission = context?.machineAdmission;
    const sessionId = accounts && admission && admission.actorAccountId !== admission.custodianAccountId
        && !context?.callerInputAuthorization && !context?.requesterSessionBootstrap ? readServiceCallSessionId(raw) : undefined;
    if (!accounts || !context || !admission || !sessionId) return await handler(raw, context);
    const held = await accounts.resolveSessionAccountContext(sessionId, undefined, context.signal).catch(() => null);
    if (held?.bootstrap.attribution.accountId !== admission.actorAccountId) {
        await accounts.releaseSessionAccountContext(held);
        const placement = await readRequesterSessionPlacement(sessionId, admission.actorAccountId);
        return await handler(raw, placement && !placement.requiresManagedTarget ? { ...context, ownSessionReadId: sessionId } : context);
    }
    const releaseOperation = retainRequesterSessionRuntimeContext(held);
    try {
        return await handler(raw, { ...context, requesterSessionBootstrap: held.bootstrap });
    } finally {
        releaseOperation();
        await accounts.releaseSessionAccountContext(held);
    }
}

function requireInventoryRoutes(
    options: DaemonLocalServicesMachineRpcRoutes,
): NonNullable<DaemonLocalServicesMachineRpcRoutes['localServicesInventory']> {
    if (!options.localServicesInventory) {
        throw new Error('Local service inventory runtime is unavailable');
    }
    return options.localServicesInventory;
}

function requireLauncherRoutes(
    options: DaemonLocalServicesMachineRpcRoutes,
): Pick<LocalServiceLauncherRoutes, 'getSnapshot'> {
    if (!options.localServicesLauncher) {
        throw new Error('Local service launcher runtime is unavailable');
    }
    return options.localServicesLauncher;
}

function requireLauncherLeafRoutes(
    options: DaemonLocalServicesMachineRpcRoutes,
): NonNullable<LocalServiceLauncherRoutes['leaves']> {
    if (!options.localServicesLauncher?.leaves) {
        throw new Error('Local service launcher leaf runtime is unavailable');
    }
    return options.localServicesLauncher.leaves;
}

function requirePublicPreviewRoutes(
    options: DaemonLocalServicesMachineRpcRoutes,
): LocalServicePublicPreviewRoutes {
    if (!options.localServicesPublicPreview) {
        throw new Error('Local service public-preview runtime is unavailable');
    }
    return options.localServicesPublicPreview;
}

export function registerDaemonLocalServicesMachineRpcHandlers(
    rpc: RpcHandlerRegistrar,
    options: DaemonLocalServicesMachineRpcRoutes = {},
): void {
    const assertRequesterRead = (context?: RpcHandlerContext) => assertLocalServiceReadCustody({
        accountId: options.accountId, machineId: options.machineId ?? '', context,
    }, 'machine_inventory');
    const guestSessionRpc: RpcHandlerRegistrar = { registerHandler: (method, handler) => rpc.registerHandler(method,
        (raw, context) => withGuestSession(options.sessionAccounts, raw, context, handler)) };
    const readLauncher = (ingress?: RpcHandlerContext, requesterOnly?: true) => createLocalServiceLauncherSnapshotReader({
        feed: requireLauncherRoutes(options), accountId: options.accountId, machineId: options.machineId ?? '',
        serverId: options.serverId, ingress, ...(requesterOnly ? { readScope: 'requester_managed_services' as const } : {}),
    });
    if (options.projectManagedServices && options.machineId && options.serverId && options.resolveLauncherActionExecutor) {
        registerActionSpecRpcHandlers({
            rpcHandlerManager: rpc, actionIds: [...MACHINE_SERVICE_FRONTDOOR_ACTION_IDS, 'machines.services.logs.read', 'machines.services.control', 'machines.services.exec'],
            resolveActionExecutor: options.resolveLauncherActionExecutor,
            targetMachineId: options.machineId, defaultMachineTarget: true,
        });
    }
    if (options.localServicesInventory) {
        rpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT,
            async (raw: unknown, context): Promise<DaemonLocalServiceInventorySnapshotResponseV1 | LocalServiceInventoryCountResponseV1> => {
                const request = DaemonLocalServiceInventorySnapshotRequestV1Schema.parse(raw);
                await assertRequesterRead(context);
                const routes = requireInventoryRoutes(options);
                if (options.machineId && request.machineId !== options.machineId) throw new Error('Local service inventory Machine target does not match');
                if (request.projection === 'count') return LocalServiceInventoryCountResponseV1Schema.parse({
                    summary: routes.getSummary?.() ?? { v: 1, state: 'unknown' },
                });
                const snapshot = await routes.getSnapshot();
                await assertRequesterRead(context);
                return DaemonLocalServiceInventorySnapshotResponseV1Schema.parse({
                    protocolVersion: 1,
                    snapshot: projectLocalServiceInventorySnapshotV1(snapshot),
                });
            },
        );

        rpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH,
            async (raw: unknown, context): Promise<DaemonLocalServiceInventoryRefreshResponseV1> => {
                DaemonLocalServiceInventoryRefreshRequestV1Schema.parse(raw);
                await assertRequesterRead(context);
                const routes = requireInventoryRoutes(options);
                const snapshot = await routes.refreshSnapshot();
                await assertRequesterRead(context);
                return DaemonLocalServiceInventoryRefreshResponseV1Schema.parse({
                    protocolVersion: 1,
                    snapshot: projectLocalServiceInventorySnapshotV1(snapshot),
                });
            },
        );

        // The push half of local-service freshness (G10): a parked read that answers when the
        // daemon's inventory registry actually changes. Clients share one observation lifetime
        // per Machine and re-arm snapshot reads on each answer, so nothing polls.
        if (options.localServicesInventory.watchSnapshot) {
            guestSessionRpc.registerHandler(
                RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH,
                async (raw: unknown, context): Promise<DaemonLocalServiceInventoryWatchResponseV1 | DaemonLocalServiceInventoryLauncherWatchResponseV1 | DaemonLocalServiceSessionProgramSummaryWatchResponseV1> => {
                    const request = DaemonLocalServiceInventoryWatchRequestV1Schema.parse(raw);
                    if (request.sessionProgramSummary) {
                        await assertRequesterRead(context);
                        if (request.machineId !== options.machineId) throw new Error('Local service inventory Machine target does not match');
                        const watch = requireInventoryRoutes(options).watchSessionProgramSummary;
                        if (!watch) throw new Error('Local service Session summary is unavailable');
                        const result = await watch({ ...request.sessionProgramSummary, signal: context?.signal });
                        const response = result.changed
                            ? { protocolVersion: 1, changed: true, summary: result.snapshot }
                            : { protocolVersion: 1, changed: false };
                        return DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema.parse(response);
                    }
                    if (request.launcherProjection) {
                        const reader = await readLauncher(context, true);
                        if (request.machineId !== options.machineId) throw new Error('Local service inventory Machine target does not match');
                        const watchLauncherSnapshot = requireInventoryRoutes(options).watchLauncherSnapshot;
                        if (!watchLauncherSnapshot) throw new Error('Local service inventory watch runtime is unavailable');
                        const projection = request.launcherProjection;
                        const result = await watchLauncherSnapshot({ targets: projection.targets, worktreePorts: projection.worktreePorts,
                            readSnapshot: () => reader.getSnapshot({ ...projection.request, discovery: 'cached',
                                ...(context ? { signal: context.signal } : {}) }),
                            // A guest's own Session enrolls only that Session's workspace (the reader's
                            // pin); other guest projections hold their installed managed bindings and
                            // cannot enroll the custodian's declaration discovery roots.
                            ...(reader.ownSessionId ? { launcherScopes: [{ sessionId: reader.ownSessionId }] }
                                : !reader.requesterOnly && projection.request.projection !== 'managed_bindings'
                                && projection.request.scope !== 'machine'
                                && (projection.request.sessionId || projection.request.workspaceRoot)
                                ? { launcherScopes: [{ ...(projection.request.sessionId ? { sessionId: projection.request.sessionId } : {}),
                                    ...(projection.request.workspaceRoot ? { workspaceRoot: projection.request.workspaceRoot } : {}) }] } : {}),
                            ...(context ? { signal: context.signal } : {}),
                        });
                        return DaemonLocalServiceInventoryLauncherWatchResponseV1Schema.parse({ protocolVersion: 1, ...result });
                    }
                    await assertRequesterRead(context);
                    const watchSnapshot = requireInventoryRoutes(options).watchSnapshot;
                    if (!watchSnapshot) {
                        throw new Error('Local service inventory watch runtime is unavailable');
                    }
                    const result = await watchSnapshot({
                        ...(request.observationOnly ? { observationOnly: true } : {}),
                        ...(request.launcherScopes ? { launcherScopes: request.launcherScopes } : {}),
                        ...(request.sinceGeneratedAt === undefined ? {} : { sinceGeneratedAt: request.sinceGeneratedAt }),
                        ...(context ? { signal: context.signal } : {}),
                    });
                    await assertRequesterRead(context);
                    // A caller that holds the base snapshot receives only the entries that changed.
                    return DaemonLocalServiceInventoryWatchResponseV1Schema.parse(
                        !result.changed ? { protocolVersion: 1, changed: false }
                            : result.base && result.base.machineId === result.snapshot.machineId
                                ? { protocolVersion: 1, changed: true, delta: projectLocalServiceInventorySnapshotDeltaV1(result.base, result.snapshot) }
                                : { protocolVersion: 1, changed: true, snapshot: projectLocalServiceInventorySnapshotV1(result.snapshot) },
                    );
                },
            );
        }
    }

    if (options.localServicesLauncher) {
        guestSessionRpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT,
            async (raw: unknown, context): Promise<DaemonLocalServiceLauncherSnapshotResponseV1> => {
                const request = DaemonLocalServiceLauncherSnapshotRequestV1Schema.parse(raw);
                const reader = await readLauncher(context, request.startReview ? undefined : true);
                const review = request.startReview;
                const prepare = options.localServicesLauncher?.prepareStartApproval;
                let startReview: LocalServiceStartReview | undefined;
                if (review) {
                    if (request.machineId !== review.request.machineId || request.machineId !== options.machineId
                        || !prepare || !context || !options.resolveLauncherActionExecutor) startReview = {
                        ok: false, errorCode: 'approval_context_unavailable', error: 'approval_context_unavailable',
                    };
                    else {
                        const actionContext = { ...buildActionExecutorContextForRpc({ ...context, serverId: options.serverId,
                            actionId: 'localServices.launcher.start', runtimeAccountId: context.machineAdmission?.actorAccountId,
                            ...(context.callerInputAuthorization ? { externalActionExecutionAuthorization: context.callerInputAuthorization } : {}) }),
                            surface: review.surface };
                        const executor = await options.resolveLauncherActionExecutor({ actionId: 'localServices.launcher.start',
                            method: RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT, isAlias: false, input: raw, ingress: context });
                        startReview = await prepare(review.request, context, actionContext,
                            (actionId, input) => executor.execute(actionId, input, actionContext));
                        context.signal.throwIfAborted();
                    }
                }
                // Forward sessionId + explicit scope/workspaceRoot so the feed scopes to the
                // session's workspace PATH (D1), the requested machine view, or a session-less
                // project root. Dropping these here was the precise plumbing break that made
                // per-request scope structurally impossible.
                const feedRequest = {
                    ...(context?.signal ? { signal: context.signal } : {}),
                    ...(request.projection ? { projection: request.projection } : {}),
                    ...(request.sessionId ? { sessionId: request.sessionId } : {}),
                    ...(request.scope ? { scope: request.scope } : {}),
                    ...(request.workspaceRoot ? { workspaceRoot: request.workspaceRoot } : {}),
                };
                const snapshot = await reader.getSnapshot(
                    Object.keys(feedRequest).length > 0 ? feedRequest : undefined,
                );
                context?.signal.throwIfAborted();
                return DaemonLocalServiceLauncherSnapshotResponseV1Schema.parse({
                    protocolVersion: 1,
                    snapshot,
                    ...(startReview ? { startReview } : {}),
                });
            },
        );

        if (options.localServicesLauncher.startTarget && options.resolveLauncherActionExecutor) {
            registerActionSpecRpcHandlers({
                rpcHandlerManager: guestSessionRpc,
                actionIds: ['localServices.launcher.start'],
                resolveActionExecutor: options.resolveLauncherActionExecutor,
                ...(options.machineId ? { targetMachineId: options.machineId, defaultMachineTarget: true } : {}),
            });
        }

        // LSV-1 launcher leaves: openPreview (safe "open in browser"), registerPreview (persist a
        // loopback launch target as a private preview), and history.clear (dismiss the launcher
        // feed). Exposed only when the daemon-owned leaf routes are available; each delegates
        // through the shared leaf request.
        if (options.localServicesLauncher.leaves) {
            rpc.registerHandler(
                RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_OPEN_PREVIEW,
                async (raw: unknown, context): Promise<DaemonLocalServiceLauncherOpenPreviewResponseV1> => {
                    const request = DaemonLocalServiceLauncherLeafRequestV1Schema.parse(raw);
                    const leaves = requireLauncherLeafRoutes(options);
                    return DaemonLocalServiceLauncherOpenPreviewResponseV1Schema.parse(
                        await leaves.openPreview(request, context),
                    );
                },
            );

            rpc.registerHandler(
                RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_REGISTER_PREVIEW,
                async (raw: unknown, context): Promise<DaemonLocalServiceLauncherRegisterPreviewResponseV1> => {
                    const request = DaemonLocalServiceLauncherLeafRequestV1Schema.parse(raw);
                    const leaves = requireLauncherLeafRoutes(options);
                    return DaemonLocalServiceLauncherRegisterPreviewResponseV1Schema.parse(
                        await leaves.registerPreview(request, context?.signal, context),
                    );
                },
            );

            rpc.registerHandler(
                RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_HISTORY_CLEAR,
                async (raw: unknown, context): Promise<DaemonLocalServiceLauncherHistoryClearResponseV1> => {
                    const request = DaemonLocalServiceLauncherLeafRequestV1Schema.parse(raw);
                    const leaves = requireLauncherLeafRoutes(options);
                    return DaemonLocalServiceLauncherHistoryClearResponseV1Schema.parse(
                        await leaves.clearHistory(request, context),
                    );
                },
            );
        }
    }

    if (options.localServicesPreview || options.projectManagedServices) {
        registerDaemonLocalServicePreviewSnapshotHandler(rpc, {
            localServicesPreview: options.localServicesPreview,
            projectManagedServices: options.projectManagedServices,
            machineId: options.machineId,
            serverId: options.serverId,
        });
    }

    if (options.localServicesActions) {
        // The legacy aggregate is only a shape adapter to the same policy-admitted
        // handlers. It must not become a second, unapproved control executor.
        const controlHandlers = new Map<string, RpcHandler<unknown, unknown>>();
        if (options.resolveLauncherActionExecutor) registerActionSpecRpcHandlers({
            rpcHandlerManager: {
                registerHandler(method, handler) {
                    const admitted: typeof handler = (raw, context) => withGuestSession(options.sessionAccounts, raw, context, handler);
                    controlHandlers.set(method, admitted);
                    rpc.registerHandler(method, admitted);
                },
            },
            actionIds: Object.keys(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS),
            resolveActionExecutor: options.resolveLauncherActionExecutor,
            ...(options.machineId ? { targetMachineId: options.machineId, defaultMachineTarget: true } : {}),
        });
        rpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_ACTIONS_EXECUTE,
            async (raw: unknown, context) => {
                const request = DaemonLocalServiceActionExecuteRequestV1Schema.parse(raw);
                const binding = Object.entries(LOCAL_SERVICE_CONTROL_ACTION_RPC_METHODS).find(
                    ([actionId]) => resolveLocalServiceActionKindForRuntimeActionId(actionId as RuntimeActionIdV1) === request.action,
                );
                const handler = binding ? controlHandlers.get(binding[1]) : undefined;
                if (!handler) return { ok: false, errorCode: 'local_service_action_executor_unavailable',
                    error: 'Local service Action policy executor is unavailable' };
                const result = await handler(request, context);
                if (result && typeof result === 'object' && 'ok' in result && result.ok === false) return result;
                const deferredApproval = ActionApprovalRequestCreatedResultSchema.safeParse(result);
                if (deferredApproval.success) return deferredApproval.data;
                if (request.action === 'copy_url') {
                    // The aggregate's original receipt predates presentation destinations.
                    const { destinationUrl: _destination, ...receipt } = LocalServiceCopyUrlResultV1Schema.parse(result);
                    return DaemonLocalServiceActionExecuteResponseV1Schema.parse({ protocolVersion: 1, result: receipt });
                }
                return DaemonLocalServiceActionExecuteResponseV1Schema.parse({
                    protocolVersion: 1,
                    result,
                });
            },
        );
    }

    if (options.localServicesPublicPreview) {
        rpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS,
            async (raw: unknown, context): Promise<DaemonLocalServicePublicPreviewStatusResponseV1> => {
                const request = DaemonLocalServicePublicPreviewStatusRequestV1Schema.parse(raw);
                const routes = requirePublicPreviewRoutes(options);
                return DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse({
                    protocolVersion: 1,
                    snapshot: await routes.getStatus(request, context),
                });
            },
        );

        rpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE,
            async (raw: unknown, context): Promise<DaemonLocalServicePublicPreviewCreateResponseV1> => {
                const request = DaemonLocalServicePublicPreviewCreateRequestV1Schema.parse(raw);
                const routes = requirePublicPreviewRoutes(options);
                // UX-5: daemon-enforced consent. Exposing a local service to the internet requires an
                // explicit acknowledged confirmation. This direct RPC chokepoint enforces the SAME rule
                // as the runtime-action executor (`isLocalServicePublicPreviewCreateConfirmed`) so a
                // scripted/non-UI client cannot bypass the consent gate by calling this route directly.
                if (!isLocalServicePublicPreviewCreateConfirmed(request)) {
                    throw new Error('local_services_public_preview_confirmation_required');
                }
                return DaemonLocalServicePublicPreviewCreateResponseV1Schema.parse(
                    await routes.createExposure(request, context),
                );
            },
        );

        rpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_REVOKE,
            async (raw: unknown, context): Promise<DaemonLocalServicePublicPreviewRevokeResponseV1> => {
                const request = DaemonLocalServicePublicPreviewRevokeRequestV1Schema.parse(raw);
                const routes = requirePublicPreviewRoutes(options);
                return DaemonLocalServicePublicPreviewRevokeResponseV1Schema.parse(
                    await routes.revokeExposure(request, context),
                );
            },
        );

        rpc.registerHandler(
            RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_COPY_URL,
            async (raw: unknown, context): Promise<DaemonLocalServicePublicPreviewCopyUrlResponseV1> => {
                const request = DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema.parse(raw);
                const routes = requirePublicPreviewRoutes(options);
                return DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema.parse(
                    await routes.copyUrl(request, context),
                );
            },
        );
    }
}
