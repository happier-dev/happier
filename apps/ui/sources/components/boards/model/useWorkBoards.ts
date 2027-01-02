import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { WORK_BOARD_ARTIFACT_KIND_V1, type WorkBoardArtifactTransportV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardActionOutputSchemasV1 } from '@happier-dev/protocol/boards/actionsV1';
import type { WorkBoardIntentV1, WorkBoardV1, WorkBoardsV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { useOptionalAuth } from '@/auth/context/AuthContext';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { storage, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { isCapturedActiveServerCredentialAdmitted } from '@/sync/runtime/orchestration/connectionManager';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { InvalidateSync } from '@/utils/sessions/sync';
import { parseToken } from '@/utils/auth/parseToken';
import { createLazyDefaultActionExecutor as createDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { classifyWidgetDefinitionCommandResult } from '@/components/widgets/definitions/widgetDefinitionCommands';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';
import { createWorkBoardUiActionPort, type WorkBoardEntityContext } from './workBoardEntityDrop';
import { createWorkBoardAccountStore, type WorkBoardRetainedSummaries } from './workBoardAccountStore';
import { loadWorkBoardSummariesWarmCache, saveWorkBoardSummariesWarmCache } from '@/sync/domains/state/warmCachePersistence';
import { isGoneBoardItem, projectDisplayedWorkBoards, type WorkBoardSaveFailure, type WorkBoardSaveOutcome, type WorkBoardSaveQueue, type WorkBoardSaveState } from './workBoardSaveQueue';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { presentDemoUnavailableNotice } from '@/components/ui/surfaces/demoUnavailablePresentation';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

export type WorkBoardUiSaveQueue = Omit<WorkBoardSaveQueue, 'dispatch' | 'retry'> & Readonly<{
    retry(failure?: WorkBoardSaveFailure): Promise<WorkBoardSaveOutcome | null>;
    dispatch(intent: WorkBoardIntentV1, operation?: Pick<UiActionOperation, 'confirmed'>): Promise<WorkBoardSaveOutcome>;
}>;

type MountedBoards = ReturnType<typeof createWorkBoardAccountStore> & Readonly<{
    retain(demand: string): () => void;
    isCurrent(): boolean;
    acceptActionAcknowledgement?: (board: WorkBoardV1) => void;
}>;
const stores = new WeakMap<ActiveServerAccountScopeLifetime, WeakMap<AuthCredentials, MountedBoards>>();
const demoStores = new WeakMap<ActiveServerAccountScopeLifetime, MountedBoards>();
const refuse = async (): Promise<never> => { throw new Error('Board Account unavailable'); };
const unavailableTransport = { read: refuse, list: refuse, create: refuse, update: refuse, delete: refuse };
const unavailable = createWorkBoardAccountStore(unavailableTransport, () => false);

function getDemoBoardStore(lifetime: ActiveServerAccountScopeLifetime): MountedBoards {
    const existing = demoStores.get(lifetime);
    if (existing) return existing;
    const executor = createDefaultActionExecutor();
    const { serverId, accountId } = lifetime.scope;
    const domain = createWorkBoardAccountStore(unavailableTransport, lifetime.isCurrent, undefined, async () => {
        const result = await executor.execute('boards.list', {}, { serverId, expectedAccountId: accountId, surface: 'ui' });
        if (!result.ok) throw createActionExecuteFailureError(result);
        return WorkBoardActionOutputSchemasV1['boards.list'].parse(result.result).boards;
    });
    let reading: Promise<void> | undefined;
    const mounted: MountedBoards = { ...domain, isCurrent: lifetime.isCurrent, acceptActionAcknowledgement: domain.acknowledgeProjectedBoard, retain(demand) {
        const release = domain.retainView(() => () => {}, demand);
        if (!reading && domain.getReadState().status === 'loading') {
            reading = domain.refresh().finally(() => { reading = undefined; });
        }
        return release;
    } };
    lifetime.onRetire(domain.retire);
    demoStores.set(lifetime, mounted);
    return mounted;
}

/** The device's last-read Board headers for this Account, through the warm-cache owner. */
function retainedWorkBoardSummaries(serverId: string, accountId: string): WorkBoardRetainedSummaries {
    let cached: ReturnType<typeof loadWorkBoardSummariesWarmCache> = null;
    try { cached = loadWorkBoardSummariesWarmCache(serverId, accountId); } catch { /* Unreadable device storage: a cold read. */ }
    return {
        summaries: (cached?.boards ?? []).map(board => ({ id: board.id, name: board.name, pinnedInSessions: board.pinnedInSessions,
            source: { sections: board.readsNeedsYou ? ['needs_you' as const] : [] }, counts: board.counts ?? null })),
        remember: summaries => saveWorkBoardSummariesWarmCache(serverId, accountId, { boards: summaries.map(board => ({
            id: board.id, name: board.name, pinnedInSessions: board.pinnedInSessions,
            readsNeedsYou: board.source.sections.includes('needs_you'),
            counts: board.counts,
        })) }),
    };
}

/** All mounted Board surfaces share one projection/queue in the canonical active Account lifetime. */
function useBoardStore(bodyDemand = 'headers') {
    const credentials = useOptionalAuth()?.credentials ?? null;
    const lifetime = useActiveServerAccountScopeLifetime();
    const scope = lifetime?.scope ?? null;
    const server = useActiveServerSnapshot(credentials !== null);
    let store: MountedBoards | typeof unavailable = unavailable;
    let accountId: string | null = null;
    try { if (credentials) accountId = parseToken(credentials.token); } catch { /* No Account identity can be established. */ }
    // Session-index readiness does not govern this Account Artifact reader.
    if (lifetime && isDemoRuntimeInstalled()) {
        store = getDemoBoardStore(lifetime);
    } else if (credentials && scope && lifetime && accountId === scope.accountId
        && scope.serverId === server.serverId && server.serverUrl) {
        let byCredentials = stores.get(lifetime);
        if (!byCredentials) { byCredentials = new WeakMap(); stores.set(lifetime, byCredentials); }
        let mounted = byCredentials.get(credentials);
        if (!mounted || !mounted.isCurrent()) {
            const capturedCredentials = credentials;
            const carrier = getActiveServerHomeCarrier();
            const shouldContinue = () => {
                const current = getActiveServerSnapshot();
                return lifetime.isCurrent() && current.serverId === server.serverId
                    && current.generation === server.generation && current.serverUrl === server.serverUrl
                    && current.runtimeOrigin === server.runtimeOrigin && current.carrier === server.carrier
                    && getActiveServerHomeCarrier() === carrier;
            };
            // Reuse the Artifact host client and its credential/mode fence. Starting it is deferred to a real read.
            let context: ReturnType<typeof captureLazyActionAccountContext> | null = null;
            const getContext = async () => {
                if (!shouldContinue()) throw new Error('Board Account scope retired');
                context ??= captureLazyActionAccountContext(server.serverId);
                const account = await context;
                account.assertCurrent();
                if (!shouldContinue() || !isCapturedActiveServerCredentialAdmitted(server.serverId, account.credentials, capturedCredentials)) {
                    throw new Error('Board Account scope retired');
                }
                return account;
            };
            const transport: WorkBoardArtifactTransportV1 = {
                read: async (id, options) => { options?.signal?.throwIfAborted(); return (await getContext()).workflowArtifacts.read(id, options); },
                list: async options => { options.signal?.throwIfAborted(); return (await getContext()).workflowArtifacts.list(options); },
                create: async input => { input.signal?.throwIfAborted(); return (await getContext()).homeHubArtifactTransport.create(input); },
                update: async input => { input.signal?.throwIfAborted(); return (await getContext()).workflowArtifacts.update(input); },
                delete: async (id, options) => { options?.signal?.throwIfAborted(); return (await getContext()).workflowArtifacts.delete(id, options); },
            };
            const domain = createWorkBoardAccountStore(transport, shouldContinue, retainedWorkBoardSummaries(scope.serverId, scope.accountId));
            lifetime.onRetire(() => {
                domain.retire();
                if (context) void context.then(account => account.dispose(), () => {});
            });
            let refresh: (() => void) | null = null;
            let observedArtifacts = storage.getState().artifactWorkBoardArtifacts;
            mounted = { ...domain, isCurrent: shouldContinue, retain(demand) {
                // Another reader of a held demand shares its answer, a failure included: a page that swaps its
                // loading and failed scenes would otherwise read again on every swap. Retry and reconnect re-read.
                const held = domain.isDemanded(demand);
                const release = domain.retainView(() => {
                    let inventoryRequired = false;
                    const invalidation = new InvalidateSync(async () => {
                        const inventory = inventoryRequired;
                        inventoryRequired = false;
                        if (shouldContinue()) await domain.refresh({ inventory });
                    });
                    const invalidate = (inventory: boolean) => {
                        if (!shouldContinue()) return;
                        inventoryRequired ||= inventory;
                        invalidation.invalidate();
                    };
                    refresh = () => invalidate(false);
                    // Existing Artifact socket and catch-up materialization own publication; observe only the work-board projection.
                    const reconcileArtifacts = (nextArtifacts: typeof observedArtifacts) => {
                        if (!shouldContinue() || nextArtifacts === observedArtifacts) return;
                        const prevArtifacts = observedArtifacts;
                        observedArtifacts = nextArtifacts;
                        const changedBoards: string[] = [];
                        const changedHeaders: Parameters<typeof domain.applyArtifactHeaders>[0][number][] = [];
                        const observed = new Map<string, Readonly<{ headerVersion: number; bodyVersion: number }>>();
                        let structural = false;
                        const visitArtifactDelta = (id: string, next: typeof nextArtifacts[string] | undefined, old: typeof prevArtifacts[string] | undefined) => {
                            if (next === old) return;
                            const nextIsBoard = next?.header?.kind === WORK_BOARD_ARTIFACT_KIND_V1;
                            const oldIsBoard = old?.header?.kind === WORK_BOARD_ARTIFACT_KIND_V1;
                            if (!nextIsBoard && !oldIsBoard) return;
                            if (old === undefined && next && nextIsBoard) {
                                if (next.bodyVersion === undefined && domain.holdsHeaderVersion(id, next.headerVersion)) return;
                                if (next.bodyVersion !== undefined && domain.holdsRevision(id, next.headerVersion, next.bodyVersion)) return;
                            }
                            const membershipChanged = nextIsBoard !== oldIsBoard
                                && !(old === undefined && next && nextIsBoard && domain.holdsHeaderVersion(id, next.headerVersion));
                            structural ||= membershipChanged;
                            if (!membershipChanged && next?.headerVersion === old?.headerVersion
                                && (next?.bodyVersion === old?.bodyVersion || next?.bodyVersion === undefined)) return;
                            changedBoards.push(id);
                            if (next && next.bodyVersion !== undefined) observed.set(id, { headerVersion: next.headerVersion, bodyVersion: next.bodyVersion });
                            else if (next) observed.set(id, { headerVersion: next.headerVersion, bodyVersion: 0 });
                            if (next?.header?.kind === WORK_BOARD_ARTIFACT_KIND_V1) changedHeaders.push({ artifactId: id,
                                header: next.rawHeader ?? next.header, headerVersion: next.headerVersion });
                        };
                        for (const id in nextArtifacts) {
                            if (!Object.hasOwn(nextArtifacts, id)) continue;
                            visitArtifactDelta(id, nextArtifacts[id], prevArtifacts[id]);
                        }
                        for (const id in prevArtifacts) {
                            if (!Object.hasOwn(prevArtifacts, id) || Object.hasOwn(nextArtifacts, id)) continue;
                            visitArtifactDelta(id, undefined, prevArtifacts[id]);
                        }
                        if (changedBoards.length > 0) {
                            domain.applyArtifactHeaders(changedHeaders);
                            domain.invalidateBodies(changedBoards, observed);
                            invalidate(structural);
                        }
                    };
                    const unsubscribeArtifacts = storage.subscribe(state => reconcileArtifacts(state.artifactWorkBoardArtifacts),
                        { artifactWorkBoardArtifacts: true });
                    reconcileArtifacts(storage.getState().artifactWorkBoardArtifacts);
                    // Board changes made while the socket was down reach `storage.artifacts` through the changes
                    // catch-up above; a reconnect re-reads only a read that did not succeed.
                    const readNotCurrent = () => shouldContinue() && domain.hasUnreadyDemand();
                    const unsubscribeReconnect = subscribeHomeAccountChange(event => {
                        if (event.source === 'connected' && readNotCurrent()) invalidate(false);
                    }, { serverIds: [scope.serverId], reconnect: { readNotCurrent } });
                    return () => { invalidation.stop(); refresh = null; unsubscribeArtifacts(); unsubscribeReconnect(); };
                }, demand);
                if (!held) refresh?.();
                return release;
            } };
            byCredentials.set(credentials, mounted);
        }
        store = mounted;
    }
    React.useEffect(() => bodyDemand !== 'inactive' && 'retain' in store ? store.retain(bodyDemand) : undefined, [store, bodyDemand]);
    return store;
}

/** Present-user capability ingress; the Account's raw queue remains below Action admission. */
export function useWorkBoardSaveQueue(context?: Omit<WorkBoardEntityContext, 'scope'>): WorkBoardUiSaveQueue {
    const store = useBoardStore();
    const lifetime = useActiveServerAccountScopeLifetime();
    const scope = lifetime?.scope ?? null;
    const latestContext = React.useRef(context); latestContext.current = context;
    return React.useMemo(() => {
        const queue = store.queue;
        const isCurrent = () => Boolean(scope && lifetime?.isCurrent() && 'isCurrent' in store && store.isCurrent());
        const executor = createDefaultActionExecutor({ workBoardArtifacts: createWorkBoardUiActionPort(boardId => {
            const current = latestContext.current;
            return isCurrent() && scope && current && current.board.id === boardId ? { ...current, scope } : null;
        }, queue, store.readBoardAccess, () => isCurrent() ? projectDisplayedWorkBoards(store.getBoards(), queue.getState().pending) : null) });
        const dispatch: WorkBoardUiSaveQueue['dispatch'] = async (intent, operation) => {
            if (!isCurrent() || !scope) return { status: 'refused', code: 'board_scope_retired' };
            const previousFailure = queue.failureFor(intent);
            let result: Awaited<ReturnType<typeof executor.execute>>;
            try {
                const invoke = operation?.confirmed ? executor.executeConfirmed : executor.execute;
                result = intent.kind === 'widget_size'
                    ? await invoke('widgets.item.size.set', { ref: {
                        ...intent.ref, surface: { ...intent.ref.surface, serverId: scope.serverId },
                    }, size: intent.size }, {
                        serverId: scope.serverId, expectedAccountId: scope.accountId, surface: 'ui', authority: 'present_user',
                        actionCaller: { kind: 'host' }, actionRequestId: randomUUID(),
                    })
                    : await invoke('boards.apply', { intent }, { serverId: scope.serverId, expectedAccountId: scope.accountId, surface: 'ui' });
            } catch {
                if (isCurrent()) queue.recordFailure(intent, 'unavailable');
                return { status: 'refused', code: isCurrent() ? 'board_action_unavailable' : 'board_scope_retired' };
            }
            const sizeOutcome = intent.kind === 'widget_size' ? classifyWidgetDefinitionCommandResult('widgets.item.size.set', result) : null;
            if (sizeOutcome?.kind === 'approvalPending' || !sizeOutcome && result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
                if (previousFailure) queue.dismissFailure(previousFailure);
                publishPresentationNotice({ key: intent.kind === 'widget_size' ? `${intent.boardId}:${intent.ref.instanceId}:size` : 'board:approval', severity: 'info',
                    message: t('widgetAdd.areaApprovalPending') });
                // Approval owns the request now; no optimistic or persisted acknowledgement is fabricated.
                return { status: 'pending', code: 'approval_required' };
            }
            const applied = !sizeOutcome && result.ok ? WorkBoardActionOutputSchemasV1['boards.apply'].safeParse(result.result) : null;
            if (sizeOutcome?.kind === 'applied' || applied?.success) {
                // Action read-back can confirm a prior write without re-entering the queue.
                if (previousFailure) queue.dismissFailure(previousFailure);
                if (applied?.success && applied.data.board && isCurrent() && 'acceptActionAcknowledgement' in store)
                    store.acceptActionAcknowledgement?.(applied.data.board);
                return { status: 'applied', boards: store.getBoards() };
            }
            const code = sizeOutcome?.kind === 'refused' ? sizeOutcome.errorCode : result.ok ? 'approval_required' : result.errorCode ?? 'board_action_refused';
            if (isDemoUnavailable(code)) {
                if (isCurrent()) presentDemoUnavailableNotice();
                return { status: 'refused', code };
            }
            const unknown = code === 'outcome_unknown' || code === 'approval_execution_outcome_unknown';
            // The person's own No to the question is their answer, not a save that failed.
            if (code === 'approval_canceled') return { status: 'refused', code };
            if (isCurrent() && queue.failureFor(intent) === previousFailure) queue.recordFailure(intent, code === 'board_not_found' ? 'not_found'
                : isGoneBoardItem(code) ? 'item_gone'
                    : code === 'invalid_parameters' || code === 'widget_inputs_invalid' ? 'invalidValue' : 'unavailable');
            const details = !result.ok && !unknown ? result.details : undefined;
            return { status: unknown ? 'unknown' : 'refused', code: unknown ? 'board_write_unknown' : code, ...(details !== undefined ? { details } : {}) };
        };
        return { ...queue, dispatch, retry: failure => queue.retry(failure, dispatch) };
    }, [store, scope?.serverId, scope?.accountId, lifetime]);
}

export function useWorkBoardReadState(boardId?: string) {
    const store = useBoardStore();
    const snapshot = React.useCallback(() => boardId ? store.getBoardReadState(boardId) : store.getReadState(), [store, boardId]);
    const state = React.useSyncExternalStore(store.subscribe, snapshot, snapshot);
    const retry = React.useCallback(() => { store.invalidateBodies(boardId ? [boardId] : undefined); return store.refresh(); }, [store, boardId]);
    return { ...state, retry };
}

export function useWorkBoardSaveState(): WorkBoardSaveState {
    const queue = useBoardStore().queue;
    return React.useSyncExternalStore(queue.subscribe, queue.getState, queue.getState);
}

export function useWorkBoardSummaries(enabled = true) {
    const store = useBoardStore(enabled ? 'headers' : 'inactive');
    return React.useSyncExternalStore(store.subscribe, store.getSummaries, store.getSummaries);
}

/** Observe loaded bodies for collection previews; mounted exact-Board readers own body demand. */
export function useWorkBoards(): WorkBoardsV1 {
    const store = useBoardStore();
    const acknowledged = React.useSyncExternalStore(store.subscribe, store.getBoards, store.getBoards);
    const { pending } = React.useSyncExternalStore(store.queue.subscribe, store.queue.getState, store.queue.getState);
    return React.useMemo(() => pending.length === 0 ? acknowledged : projectDisplayedWorkBoards(acknowledged, pending), [acknowledged, pending]);
}

export function useWorkBoard(boardId: string | null): WorkBoardV1 | null {
    const presented = useLayoutPresentationActive();
    // Keep observing header revisions so an updated body is read when the Board reappears.
    const store = useBoardStore(boardId && presented ? `board:${boardId}` : 'headers');
    const snapshot = React.useCallback(() => boardId ? store.getDisplayedBoard(boardId) : null, [store, boardId]);
    const subscribe = React.useCallback((listener: () => void) => {
        const releaseBoard = store.subscribe(listener);
        const releaseQueue = store.queue.subscribe(listener);
        return () => { releaseBoard(); releaseQueue(); };
    }, [store]);
    return React.useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useDispatchWorkBoardIntent(context?: Omit<WorkBoardEntityContext, 'scope'>): WorkBoardUiSaveQueue['dispatch'] {
    return useWorkBoardSaveQueue(context).dispatch;
}

/**
 * One Board as the Account last acknowledged it, without this device's pending edits: what arrived
 * from elsewhere (an agent's Action) is read here, never an optimistic local write. It rides the
 * displayed Board's demand rather than retaining its own.
 */
export function useAcknowledgedWorkBoard(boardId: string): WorkBoardV1 | null {
    const store = useBoardStore('inactive');
    const snapshot = React.useCallback(() => store.getBoard(boardId), [store, boardId]);
    return React.useSyncExternalStore(store.subscribe, snapshot, snapshot);
}

/** Whether someone besides the owner can change this Board, from the read that delivered its body. */
export function useWorkBoardOthersCanWrite(boardId: string): boolean | undefined {
    const store = useBoardStore('inactive');
    const snapshot = React.useCallback(() => store.isBoardWritableByOthers(boardId), [store, boardId]);
    return React.useSyncExternalStore(store.subscribe, snapshot, snapshot);
}

/** Audience from the same Artifact read as the Board body, including view-only grants. */
export function useWorkBoardWidgetAudience(boardId: string): 'personal' | 'shared' {
    const store = useBoardStore('inactive');
    const snapshot = React.useCallback(() => store.isBoardShared(boardId), [store, boardId]);
    return React.useSyncExternalStore(store.subscribe, snapshot, snapshot) === false ? 'personal' : 'shared';
}
