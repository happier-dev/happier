import * as React from 'react';
import { readAutomationRunSummaryAutomationIdV1 } from '@happier-dev/protocol/changes';
import { useShallow } from 'zustand/react/shallow';
import type { SessionTriggerPullRequestLinksV1, WorkflowAttachedTriggerPageV1, WorkflowTriggerHealthSourceV1, WorkflowTriggerListRequestV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { getStorage, useStorage, useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { applyWorkflowTriggerSnapshotReceipt, createWorkflowTriggerChangeSelector, createWorkflowTriggerSetSelector, EMPTY_WORKFLOW_TRIGGER_CHANGE_SIGNAL, type AutomationsDomain } from '@/sync/store/domains/automations';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { listWorkflowTriggerPage } from '@/sync/domains/workflows/workflowTriggerActions';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { workflowTriggerQueryKey, workflowTriggerRequestForQueryKey, matchesWorkflowTriggerQuery } from '@/sync/domains/workflows/workflowTriggerQuery';
import { readHomeAccountReadRevision, subscribeHomeAccountChange, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveHomeSettling } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { sync } from '@/sync/sync';

import { isSpentOnceSchedule } from './triggerSchedule';

const EMPTY_SETS: readonly WorkflowTriggerSetV1[] = [];
const EMPTY_TRIGGER_IDS: readonly string[] = Object.freeze([]);
const EMPTY_TRIGGER_SCOPE: StorageSubscriptionScope = Object.freeze({});
const EMPTY_HEALTH_SOURCES: readonly WorkflowTriggerHealthSourceV1[] = [];
const noRetry = () => {};
const selectNoSets = () => EMPTY_SETS;

/**
 * Read lifecycle only; the existing Account Automation projection remains the row owner.
 * Hidden addressed queries retain their rows and release Home wake observation.
 * Returning demand reads again to reconcile the interval without observation.
 */
export type AttachedTriggerPage = Readonly<Omit<WorkflowAttachedTriggerPageV1, 'attached'> & {
    attached: Readonly<WorkflowAttachedTriggerPageV1['attached']>;
}>;

function affectsTriggerRunOutcome(event: HomeAccountChangeEvent, page: AttachedTriggerPage | undefined, accountId: string,
    sets: readonly WorkflowTriggerSetV1[] = EMPTY_SETS): boolean {
    if ((!page?.attached.length && sets.length === 0) || !event.changeKinds?.includes('automation')) return false;
    return event.entityIds?.some(entityId => {
        const automationId = readAutomationRunSummaryAutomationIdV1(entityId);
        if (automationId === null) return false;
        return sets.find(set => set.automationId === automationId)?.triggers.some(isSpentOnceSchedule)
            || page?.attached.some(row =>
                row.automationId === automationId && row.setUpBy.accountId === accountId && row.relation !== 'context');
    }) ?? false;
}

type SharedAttachedEntry = {
    page: AttachedTriggerPage | undefined;
    settled?: Readonly<{ changeSignal: object | number; readRevision: number; pullRequestLinks?: SessionTriggerPullRequestLinksV1 }>;
    stale: boolean;
    inFlight: {
        promise: Promise<Awaited<ReturnType<typeof listWorkflowTriggerPage>>>;
        controller: AbortController;
        subscribers: number;
        forceRefresh: boolean;
        readRevision: number;
        changeSignal: object | number;
    } | null;
    listeners: Set<(page: AttachedTriggerPage) => void>;
};

const sharedAttachedPagesByLifetime = new WeakMap<ServerAccountScopeLifetime, Map<string, SharedAttachedEntry>>();

function getSharedAttachedEntry(lifetime: ServerAccountScopeLifetime, queryKey: string): SharedAttachedEntry {
    let byQuery = sharedAttachedPagesByLifetime.get(lifetime);
    if (!byQuery) {
        byQuery = new Map();
        sharedAttachedPagesByLifetime.set(lifetime, byQuery);
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)) return;
            const entries = sharedAttachedPagesByLifetime.get(lifetime);
            if (!entries) return;
            for (const entry of entries.values()) {
                if (event.workflowTriggersAffect === false && !affectsTriggerRunOutcome(event, entry.page, lifetime.scope.accountId)) continue;
                entry.stale = true;
                entry.settled = undefined;
            }
        });
        lifetime.onRetire(() => {
            unsubscribe();
            const entries = sharedAttachedPagesByLifetime.get(lifetime);
            if (entries) {
                for (const entry of entries.values()) {
                    entry.inFlight?.controller.abort();
                    entry.inFlight = null;
                }
                sharedAttachedPagesByLifetime.delete(lifetime);
            }
        });
    }
    let entry = byQuery.get(queryKey);
    if (!entry) {
        entry = { page: undefined, stale: false, inFlight: null, listeners: new Set() };
        byQuery.set(queryKey, entry);
    }
    return entry;
}

function mergeAttachedPage(
    previous: AttachedTriggerPage | undefined,
    result: Awaited<ReturnType<typeof listWorkflowTriggerPage>>,
    cursor: string | undefined,
): AttachedTriggerPage {
    const page: AttachedTriggerPage = {
        attached: retainKeyedRows(previous?.attached,
            [...(cursor ? previous?.attached ?? [] : []), ...(result.attached ?? [])],
            row => JSON.stringify([row.automationId, row.triggerId, row.relation])),
        nextCursor: result.nextCursor ?? null,
        // Continuation pages skip rescanning prior pages; retain the page-1 denied count when higher.
        skippedNotSharedCount: cursor
            ? Math.max(previous?.skippedNotSharedCount ?? 0, result.skippedNotSharedCount ?? 0)
            : (result.skippedNotSharedCount ?? 0),
    };
    return retainDeep(previous, page);
}

export function useWorkflowTriggerSets(request: WorkflowTriggerListRequestV1 | null, accountLifetime?: ServerAccountScopeLifetime | null,
    options?: Readonly<{
        demanded?: boolean;
        context?: NonNullable<Parameters<typeof listWorkflowTriggerPage>[1]>['context'];
        /** A settled exact Home binding failure; while resolving, the caller leaves this absent. */
        unavailableAccount?: Readonly<{ retry?: () => void; failure?: unknown }>;
    }>): {
    sets: readonly WorkflowTriggerSetV1[];
    focused: boolean;
    healthSources: readonly WorkflowTriggerHealthSourceV1[];
    attachedPage: AttachedTriggerPage | undefined;
    /** Session context from the same admitted lifetime page, never a second list read. */
    pullRequestLinks?: SessionTriggerPullRequestLinksV1;
    loadMore: () => void;
    status: 'loading' | 'ready' | 'failed';
    failure?: unknown;
    retry: () => void;
    retryable?: boolean;
    acknowledge: (written: WorkflowTriggerSetV1) => void;
    readCurrentSets: () => readonly WorkflowTriggerSetV1[];
} {
    const addressed = accountLifetime !== undefined;
    const demanded = options?.demanded !== false;
    const context = options?.context;
    const unavailableAccount = options?.unavailableAccount;
    const activeLifetime = useActiveServerAccountScopeLifetime();
    // A withdrawn addressed lifetime (its Account is being rechecked) holds no read authority:
    // like an absent one it reads as loading, never as a retirement failure, until the settled lifetime arrives.
    const lifetime = addressed ? accountLifetime?.isCurrent() ? accountLifetime : null : activeLifetime;
    const scope = lifetime?.scope ?? null;
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
    const workflow = request && 'workflow' in request ? request.workflow : null;
    const sessionId = request && 'lifetimeSession' in request ? request.lifetimeSession.sessionId : null;
    const requestedScope = request && 'scope' in request ? request.scope : 'account_inline';
    const queryKey = request === null ? '' : workflowTriggerQueryKey(request);
    const selected = request !== null && ('subject' in request || 'actionId' in request);
    const health = request !== null && 'healthSource' in request;
    const exactAutomation = queryKey.startsWith('automation:') ? queryKey.slice('automation:'.length) : null;
    const snapshotOnly = exactAutomation !== null || queryKey.startsWith('home-view-check:');
    // Addressed reads for the focused Account share its canonical Automation
    // projection, including local Action receipts before a socket wake arrives.
    const focused = !addressed || Boolean(scope && activeLifetime?.isCurrent()
        && activeLifetime.scope.accountId === scope.accountId
        && areServerProfileIdentifiersEquivalent(activeLifetime.scope.serverId, scope.serverId));
    // Equivalent bindings for the focused Account share its canonical active lifetime, so one
    // per-lifetime inFlight owner serves every mounted surface and outlives local binding unmounts.
    const sharedLifetime = focused && activeLifetime?.isCurrent() ? activeLifetime : lifetime;
    const retainFocusedSettlement = focused && context === undefined && queryKey === 'account_all';
    const shareInFlight = context === undefined && queryKey !== '';
    const shareAttachedPage = selected && shareInFlight;
    const shareSettledRead = !snapshotOnly && !selected && !health && !retainFocusedSettlement && focused && shareInFlight;
    // The semantic query, not a caller's object allocation, owns the read lifetime.
    const readRequest = React.useMemo(() => workflowTriggerRequestForQueryKey(queryKey), [queryKey]);
    const readDemanded = demanded && readRequest !== null;
    const identity = React.useMemo(() => ({}), [queryKey, scopeKey, lifetime]);
    const committedIdentity = React.useRef(identity);
    React.useLayoutEffect(() => { committedIdentity.current = identity; }, [identity]);
    const readSets = focused && !health && !snapshotOnly;
    const triggerQueryKeys = React.useMemo<readonly string[]>(() => {
        if (!readSets) return EMPTY_TRIGGER_IDS;
        return queryKey.startsWith('session:') && queryKey !== 'account_all'
            ? [queryKey, 'account_all']
            : [queryKey];
    }, [queryKey, readSets]);
    const triggerMemberIdsScope = React.useMemo<StorageSubscriptionScope>(() => (
        readSets ? { workflowTriggerSetIdsByQuery: triggerQueryKeys } : EMPTY_TRIGGER_SCOPE
    ), [readSets, triggerQueryKeys]);
    const triggerMemberIds = useStorage(useShallow((state) => {
        if (!readSets) return EMPTY_TRIGGER_IDS;
        const seen = new Set<string>();
        const ids: string[] = [];
        for (const key of triggerQueryKeys) {
            for (const id of state.workflowTriggerSetIdsByQuery[key] ?? EMPTY_TRIGGER_IDS) {
                if (seen.has(id)) continue;
                seen.add(id);
                ids.push(id);
            }
        }
        return ids.length === 0 ? EMPTY_TRIGGER_IDS : ids;
    }), triggerMemberIdsScope);
    const triggerSetsScope = React.useMemo<StorageSubscriptionScope>(() => (
        readSets
            ? { workflowTriggerSetIdsByQuery: triggerQueryKeys, workflowTriggerSetsById: triggerMemberIds }
            : EMPTY_TRIGGER_SCOPE
    ), [readSets, triggerMemberIds, triggerQueryKeys]);
    const selector = React.useMemo(() => createWorkflowTriggerSetSelector(queryKey, workflow !== null), [queryKey, workflow]);
    const sets = useStorage(readSets ? selector : selectNoSets, triggerSetsScope);
    const readChangeSignal = readDemanded && (retainFocusedSettlement || (!snapshotOnly && !selected && !health && focused && queryKey !== ''));
    const changeSelector = React.useMemo<(state: AutomationsDomain) => object | number>(() => {
        if (!readDemanded) return () => EMPTY_WORKFLOW_TRIGGER_CHANGE_SIGNAL;
        if (retainFocusedSettlement) return getStorage().getState().selectFocusedAccountTriggerRevision;
        if (snapshotOnly || selected || health || !focused || queryKey === '') return () => EMPTY_WORKFLOW_TRIGGER_CHANGE_SIGNAL;
        return createWorkflowTriggerChangeSelector(sessionId, workflow, requestedScope,
            readRequest && 'managedTarget' in readRequest ? readRequest.managedTarget : undefined);
    }, [readDemanded, retainFocusedSettlement, snapshotOnly, selected, health, focused, queryKey, sessionId, workflow, requestedScope, readRequest]);
    const changeSignal = useStorage(changeSelector, readChangeSignal ? undefined : EMPTY_TRIGGER_SCOPE);
    // Start from the held rows while any refresh required by the query owner runs.
    const [state, setState] = React.useState<{ identity: object; status: 'loading' | 'ready' | 'failed'; failure?: unknown }>(
        () => ({ identity, status: request === null
            || (readSets && getStorage().getState().workflowTriggerSetIdsByQuery[queryKey] !== undefined) ? 'ready' : 'loading' }),
    );
    const snapshot = React.useRef<Readonly<{ identity: object; sets: readonly WorkflowTriggerSetV1[] }> | null>(null);
    const [healthSnapshot, setHealthSnapshot] = React.useState<Readonly<{
        identity: object; sources: readonly WorkflowTriggerHealthSourceV1[];
    }> | null>(null);
    const [attachments, setAttachments] = React.useState<Readonly<{ identity: object; page: AttachedTriggerPage }> | null>(() => {
        if (!shareAttachedPage || !sharedLifetime?.isCurrent()) return null;
        const cached = sharedAttachedPagesByLifetime.get(sharedLifetime)?.get(queryKey)?.page;
        return cached ? { identity, page: cached } : null;
    });
    const currentSets = request === null ? EMPTY_SETS : addressed || snapshotOnly ? state.identity === identity && lifetime?.isCurrent()
        ? readSets ? sets : snapshot.current?.identity === identity ? snapshot.current.sets : EMPTY_SETS
        : EMPTY_SETS : sets;
    const attachedPage = attachments?.identity === identity && lifetime?.isCurrent() ? attachments.page : undefined;
    const displayed = React.useRef({ sets: currentSets, attachedPage, readSets });
    displayed.current = { sets: currentSets, attachedPage, readSets };
    const readCurrentSets = React.useCallback(() => {
        if (queryKey === '' || committedIdentity.current !== identity || !lifetime?.isCurrent()) return EMPTY_SETS;
        if (displayed.current.readSets) return selector(getStorage().getState());
        return snapshot.current?.identity === identity ? snapshot.current.sets : EMPTY_SETS;
    }, [identity, lifetime, queryKey, selector]);
    React.useEffect(() => {
        if (!shareAttachedPage || !sharedLifetime?.isCurrent()) return;
        const entry = getSharedAttachedEntry(sharedLifetime, queryKey);
        if (entry.page) {
            const cachedPage = entry.page;
            setAttachments(current => current?.identity === identity && current.page === cachedPage
                ? current : { identity, page: cachedPage });
        }
        const listener = (page: AttachedTriggerPage) => {
            setAttachments(current => current?.identity === identity && current.page === page
                ? current : { identity, page });
            setState(current => current.identity === identity && current.status === 'ready'
                ? current : { identity, status: 'ready' });
        };
        entry.listeners.add(listener);
        return () => { entry.listeners.delete(listener); };
    }, [shareAttachedPage, sharedLifetime, queryKey, identity]);
    const [sessionContext, setSessionContext] = React.useState<Readonly<{
        identity: object; pullRequestLinks: SessionTriggerPullRequestLinksV1;
    }> | null>(null);
    const pendingRead = React.useRef<Readonly<{ identity: object; controller: AbortController }> | null>(null);
    const acknowledge = React.useCallback((written: WorkflowTriggerSetV1) => {
        if (queryKey === '' || committedIdentity.current !== identity || !lifetime?.isCurrent()) return;
        if (!addressed && !snapshotOnly) {
            // A workflow has at most one trigger set per Account (U1): an acknowledged write
            // for this exact workflow supersedes a prior failed or in-flight read.
            if (workflow === null || matchesWorkflowTriggerQuery(queryKey, written) === false) return;
            if (pendingRead.current?.identity === identity) pendingRead.current.controller.abort();
            setState(current => current.identity === identity && current.status === 'ready'
                ? current : { identity, status: 'ready' });
            return;
        }
        const previous = snapshot.current?.identity === identity ? snapshot.current.sets : EMPTY_SETS;
        const next = applyWorkflowTriggerSnapshotReceipt(previous, queryKey, written);
        if (next === null) return;
        // This consumer's pending answer predates the receipt. Shared readers keep
        // their transport; this read must not replace its acknowledgement with it.
        if (pendingRead.current?.identity === identity) pendingRead.current.controller.abort();
        snapshot.current = { identity, sets: next };
        setState(current => next === previous && current.identity === identity && current.status === 'ready'
            ? current : { identity, status: 'ready' });
    }, [addressed, identity, lifetime, queryKey, snapshotOnly, workflow]);
    React.useLayoutEffect(() => {
        // When focus moves, retain this Account's last committed projection, including
        // local write receipts. The earlier HTTP answer must not replace that view.
        if (addressed && readSets && state.identity === identity && lifetime?.isCurrent()) {
            snapshot.current = { identity, sets };
        }
    }, [addressed, readSets, identity, lifetime, sets, state]);
    const [attempt, setAttempt] = React.useState<Readonly<{ revision: number; cursor?: string; identity?: object }>>({ revision: 0 });
    const retryRead = React.useCallback(() => {
        const retryList = () => setAttempt(current => ({ revision: current.revision + 1 }));
        if (retainFocusedSettlement && lifetime) {
            void sync.ensureCompleteFocusedAutomationDetails(lifetime, { forceRefresh: true }).then(retryList, (failure: unknown) => {
                setState(current => current.identity === identity ? { identity, status: 'failed', failure } : current);
            });
        } else {
            retryList();
        }
    }, [retainFocusedSettlement, lifetime, identity]);
    const retry = unavailableAccount ? unavailableAccount.retry ?? noRetry : retryRead;
    // The last settled answer covers the read inputs while the addressed query has demand.
    const settledRead = React.useRef<readonly unknown[] | null>(null);
    const readNotCurrent = React.useRef(false);
    readNotCurrent.current = state.identity !== identity || state.status !== 'ready';
    React.useEffect(() => {
        if (!readDemanded || !lifetime?.isCurrent() || retainFocusedSettlement || (!addressed && !snapshotOnly && workflow === null)) return;
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)) return;
            if (event.workflowTriggersAffect === false) {
                // A spent schedule still reads the outcome of its admitted occurrence.
                const { sets, attachedPage } = displayed.current;
                if (!affectsTriggerRunOutcome(event, attachedPage, lifetime.scope.accountId, sets)) return;
            } else {
                if (!addressed && !snapshotOnly) return;
                if (exactAutomation !== null && event.changeKinds?.length === 1 && event.changeKinds[0] === 'automation'
                    && event.entityIds?.length && !event.entityIds.includes(exactAutomation)) return;
            }
            retry();
        }, { reconnect: { readNotCurrent: () => readNotCurrent.current } });
        const retirement = lifetime.onRetire(unsubscribe);
        return () => { retirement.dispose(); unsubscribe(); };
    }, [readDemanded, addressed, exactAutomation, snapshotOnly, workflow, lifetime, retainFocusedSettlement, retry]);
    React.useEffect(() => {
        if (!readDemanded) {
            if (addressed && !retainFocusedSettlement) settledRead.current = null;
            return;
        }
        if (addressed && !accountLifetime?.isCurrent()) return;
        const inputs = [attempt, changeSignal, identity, readRequest, accountLifetime, lifetime, context];
        const covered = settledRead.current;
        if (covered && covered.length === inputs.length && covered.every((value, index) => value === inputs[index])) return;
        // No Account scope yet is not a failed read: right after sign-in the page mounts before its Account
        // is established. The lifetime is a dependency, so the read starts, and settles, once it arrives.
        if (!lifetime) {
            setState(current => current.identity === identity ? current : { identity, status: 'loading' });
            return;
        }
        if (retainFocusedSettlement && attempt.revision === 0 && getStorage().getState().hasSettledFocusedAccountTriggerRead(lifetime)) {
            settledRead.current = inputs;
            setState(current => current.identity === identity && current.status === 'ready' ? current : { identity, status: 'ready' });
            return;
        }
        const cursor = attempt.identity === identity ? attempt.cursor : undefined;
        const sharedEntry = shareInFlight && sharedLifetime?.isCurrent() ? getSharedAttachedEntry(sharedLifetime, queryKey) : null;
        if (shareAttachedPage && sharedEntry && cursor === undefined && attempt.revision === 0 && sharedEntry.page !== undefined && !sharedEntry.stale && !sharedEntry.inFlight) {
            const warmPage = sharedEntry.page;
            setAttachments(current => current?.identity === identity && current.page === warmPage ? current : { identity, page: warmPage });
            settledRead.current = inputs;
            setState(current => current.identity === identity && current.status === 'ready' ? current : { identity, status: 'ready' });
            return;
        }
        const publishSessionContext = (links: SessionTriggerPullRequestLinksV1 | undefined) => {
            if (!('lifetimeSession' in readRequest)) return;
            setSessionContext(current => {
                const previous = current?.identity === identity ? current.pullRequestLinks : undefined;
                const pullRequestLinks = retainDeep(previous, links ?? { status: 'unavailable', code: 'target_unavailable' } satisfies SessionTriggerPullRequestLinksV1);
                return current?.identity === identity && pullRequestLinks === previous ? current : { identity, pullRequestLinks };
            });
        };
        const sharedServerId = (sharedLifetime ?? lifetime).scope.serverId;
        const currentReadRevision = sharedEntry ? readHomeAccountReadRevision(sharedServerId) : 0;
        if (shareSettledRead && sharedEntry && cursor === undefined && attempt.revision === 0
            && sharedEntry.settled !== undefined && !sharedEntry.stale && !sharedEntry.inFlight
            && sharedEntry.settled.changeSignal === changeSignal
            && sharedEntry.settled.readRevision === currentReadRevision) {
            publishSessionContext(sharedEntry.settled.pullRequestLinks);
            settledRead.current = inputs;
            setState(current => current.identity === identity && current.status === 'ready' ? current : { identity, status: 'ready' });
            return;
        }
        const controller = new AbortController();
        const pending = { identity, controller };
        pendingRead.current = pending;
        const retirement = lifetime.onRetire(() => { controller.abort(); setState({ identity, status: 'failed' }); });
        // A settled read keeps its answer while it refreshes (a change signal or a retry after
        // success): the store still holds the last-known sets, so nothing reverts to loading.
        setState((current) => current.identity === identity
            ? current.status === 'ready' ? current : { ...current, status: 'loading' }
            : { identity, status: 'loading' });
        const pageRequest = selected && cursor ? { ...readRequest, cursor } : readRequest;
        let joinedInFlight: NonNullable<SharedAttachedEntry['inFlight']> | null = null;
        let readPromise: Promise<Awaited<ReturnType<typeof listWorkflowTriggerPage>>>;
        if (sharedEntry && cursor === undefined) {
            const forceRefresh = attempt.revision > 0 || (shareAttachedPage && sharedEntry.stale);
            if (sharedEntry.inFlight
                && sharedEntry.inFlight.readRevision === currentReadRevision
                && sharedEntry.inFlight.changeSignal === changeSignal
                && (!forceRefresh || sharedEntry.inFlight.forceRefresh)) {
                joinedInFlight = sharedEntry.inFlight;
                joinedInFlight.subscribers += 1;
                readPromise = joinedInFlight.promise;
            } else {
                const sharedController = new AbortController();
                const inFlight: NonNullable<SharedAttachedEntry['inFlight']> = {
                    controller: sharedController,
                    subscribers: 1,
                    forceRefresh,
                    readRevision: currentReadRevision,
                    changeSignal,
                    promise: listWorkflowTriggerPage(pageRequest, { signal: sharedController.signal, context, accountLifetime: sharedLifetime ?? lifetime, retainFocusedSettlement }),
                };
                sharedEntry.inFlight = inFlight;
                inFlight.promise.finally(() => {
                    if (sharedEntry.inFlight === inFlight) sharedEntry.inFlight = null;
                }).catch(() => {});
                joinedInFlight = inFlight;
                readPromise = inFlight.promise;
            }
        } else {
            readPromise = listWorkflowTriggerPage(pageRequest, { signal: controller.signal, context, accountLifetime: lifetime, retainFocusedSettlement });
        }
        readPromise.then(result => {
            if (!controller.signal.aborted && lifetime.isCurrent()) {
                let snapshotChanged = false;
                if ((addressed || snapshotOnly) && !health) {
                    const previous = snapshot.current?.identity === identity ? snapshot.current.sets : undefined;
                    const sets = retainKeyedRows(previous, result.sets, set => set.automationId);
                    snapshotChanged = sets !== previous;
                    snapshot.current = { identity, sets };
                }
                if (health) setHealthSnapshot(current => {
                    const previous = current?.identity === identity ? current.sources : undefined;
                    const sources = retainKeyedRows(previous, result.healthSources ?? EMPTY_HEALTH_SOURCES,
                        row => JSON.stringify([row.automationId, row.triggerId]));
                    return current?.identity === identity && sources === previous ? current : { identity, sources };
                });
                if (selected) {
                    if (sharedEntry) {
                        const retained = mergeAttachedPage(sharedEntry.page, result, cursor);
                        sharedEntry.page = retained;
                        sharedEntry.stale = false;
                        for (const listener of sharedEntry.listeners) listener(retained);
                        setAttachments(current => current?.identity === identity && current.page === retained
                            ? current : { identity, page: retained });
                    } else {
                        setAttachments(current => {
                            const previous = current?.identity === identity ? current.page : undefined;
                            const retained = mergeAttachedPage(previous, result, cursor);
                            return current?.identity === identity && retained === previous ? current : { identity, page: retained };
                        });
                    }
                } else if (sharedEntry) {
                    const startReadRevision = joinedInFlight?.readRevision ?? currentReadRevision;
                    if (readHomeAccountReadRevision(sharedServerId) === startReadRevision) {
                        sharedEntry.stale = false;
                        if (shareSettledRead) {
                            sharedEntry.settled = {
                                changeSignal,
                                readRevision: startReadRevision,
                                pullRequestLinks: result.pullRequestLinks,
                            };
                        }
                    }
                }
                publishSessionContext(result.pullRequestLinks);
                settledRead.current = inputs;
                setState(current => !snapshotChanged && current.identity === identity && current.status === 'ready'
                    ? current : { identity, status: 'ready' });
            }
        }).catch(failure => {
            if (!controller.signal.aborted && lifetime.isCurrent()) {
                publishSessionContext(undefined);
                if (exactAutomation !== null && failure instanceof WorkflowActionError && failure.rawCode === 'content_unavailable') {
                    snapshot.current = { identity, sets: EMPTY_SETS };
                    setState({ identity, status: 'ready' });
                } else {
                    setState({ identity, status: 'failed', failure });
                }
            }
        });
        return () => {
            controller.abort(); retirement.dispose();
            if (joinedInFlight) {
                const releasing = joinedInFlight;
                releasing.subscribers -= 1;
                if (releasing.subscribers <= 0) {
                    // Defer the last-subscriber abort by one microtask so a synchronous React
                    // effect re-run (same query & lifetime) re-joins the in-flight walk instead
                    // of aborting and restarting from page 1. Real unmounts still abort on the
                    // deferred tick.
                    queueMicrotask(() => {
                        if (releasing.subscribers <= 0) {
                            releasing.controller.abort();
                            if (sharedEntry?.inFlight === releasing) sharedEntry.inFlight = null;
                        }
                    });
                }
            }
            if (pendingRead.current === pending) pendingRead.current = null;
        };
    }, [attempt, changeSignal, readDemanded, identity, readRequest, addressed, accountLifetime, lifetime, sharedLifetime, selected, health, context, retainFocusedSettlement, shareInFlight, shareAttachedPage, shareSettledRead, queryKey, snapshotOnly, exactAutomation]);
    // A settled failure stays actionable even while realtime reconnects. Home recovery
    // still retries the read automatically without turning its failed answer into loading.
    // The focused Account read is the active Home's own read: nothing else retries it when the Home answers again.
    const homeSettling = useActiveHomeSettling() && (!addressed || retainFocusedSettlement);
    const failedRef = React.useRef(false);
    failedRef.current = state.identity === identity && state.status === 'failed';
    const wasSettling = React.useRef(false);
    React.useEffect(() => {
        if (wasSettling.current && !homeSettling && failedRef.current) retry();
        wasSettling.current = homeSettling;
    }, [homeSettling, retry]);
    const status = unavailableAccount ? 'failed' as const : state.identity !== identity ? 'loading' as const : state.status;
    const loadMore = React.useCallback(() => {
        const cursor = attachedPage?.nextCursor;
        if (cursor) setAttempt(current => ({ revision: current.revision + 1, cursor, identity }));
    }, [attachedPage, identity]);
    const retryPage = React.useCallback(() => {
        setAttempt(current => ({ ...current, revision: current.revision + 1 }));
    }, []);
    return { sets: currentSets, focused, attachedPage,
        healthSources: healthSnapshot?.identity === identity && lifetime?.isCurrent() ? healthSnapshot.sources : EMPTY_HEALTH_SOURCES,
        failure: unavailableAccount ? unavailableAccount.failure : state.identity === identity && status === 'failed' ? state.failure : undefined,
        pullRequestLinks: sessionContext?.identity === identity && lifetime?.isCurrent() ? sessionContext.pullRequestLinks : undefined,
        loadMore, status: request === null ? 'ready' as const : status,
        retry: !unavailableAccount && status === 'failed' && attempt.identity === identity && attempt.cursor ? retryPage : retry,
        retryable: unavailableAccount === undefined || unavailableAccount.retry !== undefined, acknowledge, readCurrentSets };
}
