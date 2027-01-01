import * as React from 'react';

import type { WorkflowRunSourceSummariesResultV1, WorkflowRunAutomationSummariesResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { isWorkflowNotSetUpCodeV1, WORKFLOW_TESTS_FAILED } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { summarizeRepositoryWorkflowRuns, summarizeWorkflowRuns, summarizeWorkflowAutomationRuns, summarizeWorkflowCombinedRuns,
    summarizeWorkflowTestRuns, type WorkflowTestRunSummary, type RepositoryWorkflowRunSource, type RepositoryWorkflowRunSummary } from '@/sync/domains/workflows/workflowRunListActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { resolveWorkflowProblemPresentation, type WorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';

import { WORKFLOW_RUN_STRIP_LENGTH } from './workflowRunStrip';

type SourceSummary = WorkflowRunSourceSummariesResultV1['summaries'][number];
/** Why a test's or a suite's Run did not pass, once {@link useWorkflowTestRunSummaries} has read it. */
export type WorkflowTestRunStop = Pick<WorkflowTestRunSummary, 'errorCode' | 'failedStepTitle'>;
export type WorkflowLibraryRunSummary = Omit<SourceSummary, 'recent'> & Readonly<{ recent: readonly (SourceSummary['recent'][number] & WorkflowTestRunStop)[] }>;
export type RepositoryWorkflowTestSummary = Readonly<{
    source: RepositoryWorkflowRunSource;
    lastRun: (NonNullable<RepositoryWorkflowRunSummary['lastRun']> & Pick<WorkflowTestRunSummary, 'failedStepTitle'>) | null;
}>;
export type WorkflowAutomationRunSummary = WorkflowRunAutomationSummariesResultV1['automationSummaries'][number];
type SummaryKind = 'source' | 'automation' | 'repository' | 'run';
type Summary = WorkflowLibraryRunSummary | WorkflowAutomationRunSummary | RepositoryWorkflowRunSummary | WorkflowTestRunSummary;
type SummaryMap<T> = ReadonlyMap<string, T>;
export type SummaryRead<T> = Readonly<{
    summaries: SummaryMap<T> | null;
    failuresById: SummaryMap<WorkflowProblemPresentation>;
    failed: boolean;
    failedIds: ReadonlySet<string>;
    retry: () => void;
}>;
type SummarySelection<T> = Readonly<{ kind: SummaryKind; empty: SummaryMap<T>; select: (summary: Summary) => T | undefined }>;
const EMPTY_SUMMARIES: SummaryMap<WorkflowLibraryRunSummary> = new Map();
const SOURCE_SELECTION: SummarySelection<WorkflowLibraryRunSummary> = {
    kind: 'source', empty: EMPTY_SUMMARIES,
    select: summary => 'sourceArtifactId' in summary ? summary : undefined,
};
const AUTOMATION_SELECTION: SummarySelection<WorkflowAutomationRunSummary> = {
    kind: 'automation', empty: new Map(),
    select: summary => 'automationId' in summary ? summary : undefined,
};
const REPOSITORY_SELECTION: SummarySelection<RepositoryWorkflowRunSummary> = {
    kind: 'repository', empty: new Map(),
    select: summary => 'source' in summary ? summary : undefined,
};
const RUN_SELECTION: SummarySelection<WorkflowTestRunSummary> = {
    kind: 'run', empty: new Map(),
    select: summary => 'runId' in summary ? summary : undefined,
};

/** Names one repository Workflow in {@link useRepositoryWorkflowSummaries}: its Project, branch and file reference. */
export function repositoryWorkflowSummaryId({ projectIdentity, branch, normalizedRef }: RepositoryWorkflowRunSource): string {
    return JSON.stringify([projectIdentity, branch, normalizedRef]);
}
function readRepositoryWorkflowSource(id: string): RepositoryWorkflowRunSource {
    // Encoded by repositoryWorkflowSummaryId above.
    const [projectIdentity, branch, normalizedRef] = JSON.parse(id) as [string, string | null, string];
    return { projectIdentity, branch, normalizedRef };
}
const subscribeInactive = (_listener: () => void) => () => {};

function isCombinedSummaryValidationRefusal(error: unknown): boolean {
    return error instanceof WorkflowActionError
        && (error.failure?.failureCause?.httpStatus === 400 || error.rawCode === 'invalid_input');
}

/** One scoped request owner for library rows, Board cards and chrome. It holds summaries, never
 * Runs; the existing Run store remains authoritative for Run records. */
function createSummaryOwner(lifetime: ActiveServerAccountScopeLifetime) {
    let summaries: SummaryMap<Summary> = EMPTY_SUMMARIES;
    const failures = new Map<string, WorkflowProblemPresentation>();
    const listeners = new Set<() => void>();
    const demands = new Map<string, number>();
    const pending = new Set<string>();
    const inFlight = new Map<string, AbortController>();
    let supportsCombined = true;
    let queued = false;
    let unsubscribeWake: (() => void) | null = null;
    const publish = () => { for (const listener of listeners) listener(); };

    function schedule() {
        if (queued || !lifetime.isCurrent()) return;
        queued = true;
        queueMicrotask(() => {
            queued = false;
            if (!lifetime.isCurrent()) return;
            for (const key of pending) if (!demands.has(key)) pending.delete(key);
            const keys = [...pending].filter(key => !inFlight.has(key));
            let sourceKeys = keys.filter(key => key.startsWith('source:'));
            let automationKeys = keys.filter(key => key.startsWith('automation:'));
            if (supportsCombined && sourceKeys.length > 0 && automationKeys.length > 0) {
                const controller = new AbortController();
                for (const key of [...sourceKeys, ...automationKeys]) { pending.delete(key); inFlight.set(key, controller); }
                void readCombined(sourceKeys, automationKeys, controller);
                sourceKeys = [];
                automationKeys = [];
            }
            const repositoryKeys = keys.filter(key => key.startsWith('repository:'));
            const runKeys = keys.filter(key => key.startsWith('run:'));
            for (const [kind, selected] of [['source', sourceKeys], ['automation', automationKeys], ['repository', repositoryKeys], ['run', runKeys]] as const) {
                if (selected.length === 0) continue;
                const controller = new AbortController();
                for (const key of selected) { pending.delete(key); inFlight.set(key, controller); }
                void read(kind, selected, controller);
            }
        });
    }

    async function collectSingleKind(
        kind: SummaryKind,
        initialIds: readonly string[],
        controller: AbortController,
        collected: Map<string, Summary>,
    ): Promise<void> {
        if (kind === 'repository') {
            const read = await summarizeRepositoryWorkflowRuns({ sources: initialIds.map(readRepositoryWorkflowSource),
                signal: controller.signal, accountLifetime: lifetime });
            for (const summary of read) collected.set(`repository:${repositoryWorkflowSummaryId(summary.source)}`, summary);
            return;
        }
        if (kind === 'run') {
            const read = await summarizeWorkflowTestRuns({ runIds: initialIds, signal: controller.signal, accountLifetime: lifetime });
            for (const summary of read) collected.set(`run:${summary.runId}`, summary);
            return;
        }
        let remaining = [...initialIds];
        while (remaining.length > 0) {
            const page = kind === 'source'
                ? await summarizeWorkflowRuns({ sourceArtifactIds: remaining, recent: WORKFLOW_RUN_STRIP_LENGTH, signal: controller.signal, accountLifetime: lifetime })
                : await summarizeWorkflowAutomationRuns({ automationIds: remaining, signal: controller.signal, accountLifetime: lifetime });
            if (!lifetime.isCurrent() || controller.signal.aborted) return;
            if ('summaries' in page) {
                for (const summary of page.summaries) collected.set(`source:${summary.sourceArtifactId}`, summary);
                if (page.summaries.length === 0) break;
                remaining = page.remainingSourceArtifactIds;
            } else {
                for (const summary of page.automationSummaries) collected.set(`automation:${summary.automationId}`, summary);
                if (page.automationSummaries.length === 0) break;
                remaining = page.remainingAutomationIds;
            }
        }
    }

    function settleBatch(
        keys: readonly string[],
        collected: ReadonlyMap<string, Summary>,
        keyFailures: ReadonlyMap<string, WorkflowProblemPresentation>,
        fallbackFailure: WorkflowProblemPresentation | null,
        controller: AbortController,
    ): void {
        if (lifetime.isCurrent() && !controller.signal.aborted) {
            const next = new Map(summaries);
            let changed = false;
            for (const key of keys) {
                const incoming = collected.get(key);
                if (incoming) {
                    const stored = summaries.get(key);
                    const retained = retainDeep(stored, incoming);
                    if (retained !== stored) { next.set(key, retained); changed = true; }
                    if (failures.delete(key)) changed = true;
                } else {
                    // Missing, empty and failed continuations never establish lastRun:null.
                    const failure = keyFailures.get(key) ?? (fallbackFailure ??= resolveWorkflowProblemPresentation(undefined));
                    const stored = failures.get(key);
                    if (!stored || !sameStrictJsonValue(stored, failure)) {
                        failures.set(key, failure); changed = true;
                    }
                }
            }
            if (changed) { summaries = next; publish(); }
        }
        for (const key of keys) if (inFlight.get(key) === controller) inFlight.delete(key);
        if (pending.size > 0) schedule();
    }

    async function read(kind: SummaryKind, keys: readonly string[], controller: AbortController) {
        const collected = new Map<string, Summary>();
        let failure: WorkflowProblemPresentation | null = null;
        try {
            await collectSingleKind(kind, keys.map(key => key.slice(kind.length + 1)), controller, collected);
        } catch (error) {
            // Retain admitted page facts and last-known answers; unanswered ids fail below.
            failure = resolveWorkflowProblemPresentation(error);
        } finally {
            settleBatch(keys, collected, new Map(), failure, controller);
        }
    }

    async function readCombined(sourceKeys: readonly string[], automationKeys: readonly string[], controller: AbortController) {
        const allKeys = [...sourceKeys, ...automationKeys];
        const collected = new Map<string, Summary>();
        const keyFailures = new Map<string, WorkflowProblemPresentation>();
        let sharedFailure: WorkflowProblemPresentation | null = null;
        try {
            let remainingSources = sourceKeys.map(key => key.slice('source:'.length));
            let remainingAutomations = automationKeys.map(key => key.slice('automation:'.length));
            let stalled = false;
            try {
                while (supportsCombined && remainingSources.length > 0 && remainingAutomations.length > 0) {
                    const page = await summarizeWorkflowCombinedRuns({
                        sourceArtifactIds: remainingSources,
                        recent: WORKFLOW_RUN_STRIP_LENGTH,
                        automationIds: remainingAutomations,
                        signal: controller.signal,
                        accountLifetime: lifetime,
                    });
                    if (!lifetime.isCurrent() || controller.signal.aborted) return;
                    for (const summary of page.summaries) collected.set(`source:${summary.sourceArtifactId}`, summary);
                    for (const summary of page.automationSummaries) collected.set(`automation:${summary.automationId}`, summary);
                    if (page.summaries.length === 0 && page.automationSummaries.length === 0) {
                        stalled = true;
                        break;
                    }
                    remainingSources = page.remainingSourceArtifactIds;
                    remainingAutomations = page.remainingAutomationIds;
                }
            } catch (error) {
                if (!isCombinedSummaryValidationRefusal(error)) throw error;
                supportsCombined = false;
            }
            if (!stalled && lifetime.isCurrent() && !controller.signal.aborted) {
                const followUps: Promise<void>[] = [];
                if (remainingSources.length > 0) {
                    followUps.push(collectSingleKind('source', remainingSources, controller, collected).catch(error => {
                        const failure = resolveWorkflowProblemPresentation(error);
                        for (const id of remainingSources) keyFailures.set(`source:${id}`, failure);
                    }));
                }
                if (remainingAutomations.length > 0) {
                    followUps.push(collectSingleKind('automation', remainingAutomations, controller, collected).catch(error => {
                        const failure = resolveWorkflowProblemPresentation(error);
                        for (const id of remainingAutomations) keyFailures.set(`automation:${id}`, failure);
                    }));
                }
                if (followUps.length > 0) await Promise.all(followUps);
            }
        } catch (error) {
            sharedFailure = resolveWorkflowProblemPresentation(error);
        } finally {
            settleBatch(allKeys, collected, keyFailures, sharedFailure, controller);
        }
    }

    lifetime.onRetire(() => {
        unsubscribeWake?.(); unsubscribeWake = null;
        for (const controller of inFlight.values()) controller.abort();
        inFlight.clear();
        demands.clear(); pending.clear(); failures.clear();
        summaries = EMPTY_SUMMARIES;
        // Capturing a replacement scope can retire this lifetime during another consumer's render.
        queueMicrotask(publish);
    });
    return {
        subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        get: () => summaries,
        getFailure: (key: string) => failures.get(key),
        retry(keys: readonly string[]) {
            const superseded = new Set(keys.flatMap(key => {
                const controller = inFlight.get(key);
                return controller ? [controller] : [];
            }));
            for (const [key, controller] of inFlight) {
                if (!superseded.has(controller)) continue;
                controller.abort();
                inFlight.delete(key);
                // Cancelling one shared batch also releases its other current borrowers.
                if (demands.has(key)) pending.add(key);
            }
            for (const key of keys) pending.add(key);
            schedule();
        },
        demand(keys: readonly string[]) {
            for (const key of keys) {
                const borrowers = demands.get(key) ?? 0;
                demands.set(key, borrowers + 1);
                // New demand may have missed wakes even if a sibling stayed visible.
                if (borrowers === 0) pending.add(key);
            }
            if (!unsubscribeWake) unsubscribeWake = subscribeVisibleWorkflowRunListInvalidation({
                lifetime, retainDemand: false, isVisibleWindowLoaded: () => true,
                sourceArtifactIds: () => [...demands.keys()].flatMap(key => key.startsWith('source:') ? [key.slice('source:'.length)] : []),
                invalidate: change => {
                    const demandTarget = (kind: SummaryKind, id: string | null) => {
                        if (id === null) return;
                        const key = `${kind}:${id}`;
                        if (demands.has(key)) pending.add(key);
                    };
                    if (change.summaryTargets !== undefined) {
                        for (const target of change.summaryTargets) {
                            demandTarget('source', target.sourceArtifactId);
                            demandTarget('automation', target.automationId);
                            // A Run of a repository file names no saved Workflow, and the Home can't say which file it was.
                            if (target.sourceArtifactId === null) {
                                for (const key of demands.keys()) if (key.startsWith('repository:')) pending.add(key);
                            }
                        }
                    } else if (change.sourceArtifactIds) {
                        for (const id of change.sourceArtifactIds) demandTarget('source', id);
                    } else {
                        for (const key of demands.keys()) pending.add(key);
                    }
                    if (pending.size > 0) schedule();
                },
            });
            schedule();
            return () => {
                for (const key of keys) {
                    const borrowers = demands.get(key);
                    if (borrowers === undefined || borrowers === 1) demands.delete(key);
                    else demands.set(key, borrowers - 1);
                }
                if (demands.size === 0) {
                    unsubscribeWake?.(); unsubscribeWake = null; pending.clear();
                    for (const controller of inFlight.values()) controller.abort();
                    inFlight.clear();
                }
            };
        },
    };
}

const owners = new WeakMap<ActiveServerAccountScopeLifetime, ReturnType<typeof createSummaryOwner>>();

/** Concurrent mounts union their ids before transport; later mounts join in-flight ids. A single
 * Account wake refreshes current demand and equal replies retain row/map identities. An undemanded
 * reader keeps selecting the held summaries for its ids without demanding them. */
function useWorkflowSummaries<T>(requestedIds: readonly string[], selector: SummarySelection<T>, explicitLifetime?: ServerAccountScopeLifetime | null,
    demanded = true, observed = true): SummaryRead<T> {
    const activeLifetime = useActiveServerAccountScopeLifetime(observed);
    const addressedLifetime = useWorkflowAccountLifetime(explicitLifetime);
    const selectedLifetime = addressedLifetime === undefined ? activeLifetime : addressedLifetime;
    const uniqueIds = observed ? [...new Set(requestedIds)] : [];
    // Source rows retain their incumbent canonical ordering; Automation demand and all
    // server continuations preserve input order.
    const key = JSON.stringify(selector.kind === 'source' ? uniqueIds.sort() : uniqueIds);
    const lifetime = uniqueIds.length > 0 && selectedLifetime ? readServerAccountScopeOwnerLifetime(selectedLifetime) : null;
    const selection = React.useMemo(() => {
        // The key is encoded immediately above; JSON preserves opaque ids and their boundaries.
        const ids = JSON.parse(key) as string[];
        const keys = ids.map(id => `${selector.kind}:${id}`);
        let owner = lifetime ? owners.get(lifetime) : undefined;
        if (lifetime && !owner) { owner = createSummaryOwner(lifetime); owners.set(lifetime, owner); }
        const retry = () => owner?.retry(keys);
        let selected: SummaryMap<T> | null = null;
        let snapshot: SummaryRead<T> | undefined;
        const get = (): SummaryRead<T> => {
            const current = owner?.get() ?? EMPTY_SUMMARIES;
            const readable = owner && lifetime?.isCurrent();
            const failureEntries = readable ? ids.flatMap((id, index) => {
                const failure = owner?.getFailure(keys[index]!);
                return failure ? [[id, failure] as const] : [];
            }) : [];
            const failuresById = snapshot && snapshot.failuresById.size === failureEntries.length
                && failureEntries.every(([id, failure]) => snapshot!.failuresById.get(id) === failure)
                ? snapshot.failuresById : new Map(failureEntries);
            const nextFailedIds = failureEntries.map(([id]) => id);
            const failedIds = snapshot && snapshot.failedIds.size === nextFailedIds.length
                && nextFailedIds.every(id => snapshot!.failedIds.has(id)) ? snapshot.failedIds : new Set(nextFailedIds);
            if (ids.length === 0) selected = selector.empty;
            else if (!readable || keys.every(key => !current.has(key))) selected = null;
            else if (!selected || !ids.every((id, index) => {
                const value = current.get(keys[index]!);
                return selected!.get(id) === (value ? selector.select(value) : undefined);
            })) {
                selected = new Map(ids.flatMap((id, index) => {
                    const value = current.get(keys[index]!);
                    const summary = value ? selector.select(value) : undefined;
                    return summary ? [[id, summary] as const] : [];
                }));
            }
            if (!snapshot || snapshot.summaries !== selected || snapshot.failedIds !== failedIds || snapshot.failuresById !== failuresById) {
                snapshot = { summaries: selected, failuresById, failed: failedIds.size > 0, failedIds, retry };
            }
            return snapshot;
        };
        return { owner, keys, get };
    }, [key, lifetime, selector]);
    React.useEffect(() => demanded ? selection.owner?.demand(selection.keys) : undefined, [demanded, selection]);
    return React.useSyncExternalStore(selection.owner?.subscribe ?? subscribeInactive, selection.get, selection.get);
}

export function useWorkflowLibrarySummaries(sourceArtifactIds: readonly string[], options?: Readonly<{ accountLifetime?: ServerAccountScopeLifetime | null; demanded?: boolean; observed?: boolean }>): SummaryRead<WorkflowLibraryRunSummary> {
    return useWorkflowSummaries(sourceArtifactIds, SOURCE_SELECTION, options?.accountLifetime, options?.demanded !== false, options?.observed !== false);
}

/**
 * The newest settled Run of each repository Workflow on screen, keyed by {@link repositoryWorkflowSummaryId}. One read
 * answers every mounted consumer. `lastRun: null` is "no result yet"; an absent id is still unread or failed.
 */
export function useRepositoryWorkflowSummaries(sources: readonly RepositoryWorkflowRunSource[],
    options?: Readonly<{ accountLifetime?: ServerAccountScopeLifetime | null; demanded?: boolean }>): SummaryRead<RepositoryWorkflowTestSummary> {
    const read = useWorkflowSummaries(sources.map(repositoryWorkflowSummaryId), REPOSITORY_SELECTION, options?.accountLifetime, options?.demanded !== false);
    // Only a stopped test names its step; the Home can't, so that is read on this device.
    const { summaries: stops } = useWorkflowTestRunSummaries([...read.summaries?.values() ?? []].flatMap(({ lastRun }) =>
        lastRun?.state === 'failed' && isWorkflowTestStopCode(lastRun.errorCode) ? [lastRun.runId] : []), options);
    return React.useMemo(() => read.summaries === null ? { ...read, summaries: null } : { ...read, summaries: new Map([...read.summaries].map(([id, summary]) => {
        const failedStepTitle = summary.lastRun ? stops?.get(summary.lastRun.runId)?.failedStepTitle : undefined;
        return [id, summary.lastRun && failedStepTitle ? { ...summary, lastRun: { ...summary.lastRun, failedStepTitle } } : summary] as const;
    })) }, [read, stops]);
}

const isWorkflowTestStopCode = (code: string | null) => code === WORKFLOW_TESTS_FAILED || isWorkflowNotSetUpCodeV1(code);

/** How the named Runs of tests and suites ended. Ask only for those that failed: a passed one has nothing more to say. */
export function useWorkflowTestRunSummaries(runIds: readonly string[],
    options?: Readonly<{ accountLifetime?: ServerAccountScopeLifetime | null; demanded?: boolean; observed?: boolean }>): SummaryRead<WorkflowTestRunSummary> {
    return useWorkflowSummaries(runIds, RUN_SELECTION, options?.accountLifetime, options?.demanded !== false, options?.observed !== false);
}

export function useWorkflowAutomationSummaries(automationIds: readonly string[], options?: Readonly<{ accountLifetime?: ServerAccountScopeLifetime | null; demanded?: boolean; observed?: boolean }>): SummaryRead<WorkflowAutomationRunSummary> {
    return useWorkflowSummaries(automationIds, AUTOMATION_SELECTION, options?.accountLifetime, options?.demanded !== false, options?.observed !== false);
}
