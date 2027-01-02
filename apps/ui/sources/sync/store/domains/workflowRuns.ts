import { WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1, mergeWorkflowNotificationConditionV1, workflowRunPresentedFailureAt, type WorkflowRunInvocationIndexV1, type WorkflowRunSummaryV1, type WorkflowNotificationConditionV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowRunPrivateMetadataV1, WorkflowRunGetResultV1, WorkflowInvocationGetResultV1, WorkflowRunReadStateSetRequestV1Schema, WorkflowRunReadStateSetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { z } from 'zod';

import type { AutomationDefinitionRun } from '@/sync/domains/automations/automationTypes';

import type { StoreGet, StoreSet } from './_shared';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/** Run ids are opaque within a Home/Account, including when another Home is active. */
export function workflowRunStoreKey(id: string, scope: ServerAccountScope | null = getActiveServerAccountScope()): string {
    return scope ? serverAccountScopedResourceKey(scope, id) : id;
}

/** A query's membership and opaque cursor belong to the same Home/Account as its Run bodies. */
export function workflowRunListWindowStoreKey(id: WorkflowRunListWindowId, scope: ServerAccountScope): `account:${string}` {
    return `account:${serverAccountScopedResourceKey(scope, id)}`;
}
export type WorkflowRunListWindowStoreId = WorkflowRunListWindowId | `account:${string}`;

/** Complete contextual relations include finished Runs, unlike the active destination chip. */
export type SessionWorkflowRunListRelation = 'origin' | 'destination' | 'work';

export function sessionWorkflowRunListFilterId(sessionId: string, relation: SessionWorkflowRunListRelation): `session-${SessionWorkflowRunListRelation}:${string}` {
    return `session-${relation}:${sessionId}`;
}

/** The storage owner's complete Discussion provenance relation, including finished Runs. */
export function discussionWorkflowRunListFilterId(discussionId: string): `discussion-origin:${string}` {
    return `discussion-origin:${discussionId}`;
}

/**
 * One Run, including an Automation failure before Session creation, as this Account can read it.
 *
 * A Run is identified by its own `runId`, never by the Automation that happened
 * to admit it, so an exact read, an invalidation or a deep link reaches the row
 * with no list loaded.
 *
 * Two transports produce Runs and neither is a downgrade of the other:
 *
 * - `workflow.run.*` Actions return `WorkflowRunSummaryV1` — origin, custody,
 *   frozen machine and the canonical availability of each control.
 * - the incumbent `/v3/automations/:automationId/runs` REST route returns the
 *   Automation projection — trigger cause, dispatch state and reply handoff.
 *
 * Their state vocabularies are genuinely different contracts, so this row keeps
 * both projections side by side instead of flattening them into one guessed
 * enum. Each projection carries its own `revision`, which is the Run's exact
 * persisted currentness counter, so each slot knows independently how fresh it
 * is and a read from one transport never blanks what the other observed.
 */
export type WorkflowRunListRow = Readonly<{
    id: string;
    /** The newest Run revision observed through any transport. */
    revision: number;
    /** Epoch milliseconds, normalized across both transports for ordering. */
    updatedAt: number;
    summary: WorkflowRunSummaryV1 | null;
    /** Account-private accepted display metadata, never sourced from the public summary. */
    metadata: WorkflowRunPrivateMetadataV1 | null;
    automation: AutomationDefinitionRun | null;
    /** Authored support, opened by the list owner; lifecycle and permission stay separate. */
    supportsAnotherRound?: boolean;
    callerAccess?: WorkflowRunGetResultV1['callerAccess'];
}>;

export type WorkflowRunRow = WorkflowRunListRow & Readonly<{ detail?: WorkflowRunGetResultV1 }>;
export type WorkflowRunsById = Record<string, WorkflowRunListRow>;
type WorkflowRunDetailsById = Partial<Record<string, WorkflowRunGetResultV1>>;

export type WorkflowReviewDraft = Readonly<{ text: string; contentRevision: string; editedAt?: number; rawTextValues?: Readonly<Record<string, string>>; note?: string }>;
export type WorkflowReviewReading = Readonly<{ value: JsonValue | undefined; revision: string }>;
export type WorkflowInvocationReviewBuffers = Readonly<{
    drafts: Map<string, WorkflowReviewDraft>;
    readings: Map<string, WorkflowReviewReading>;
}>;

/**
 * Account-scoped Run facts share the same identity and merge owner. Collections
 * subscribe to list facts, while exact reads also observe the opened content.
 */
export type WorkflowRunsDomain = {
    workflowRunsById: WorkflowRunsById;
    /** Opened exact content; list/control projections never erase this observation. */
    workflowRunDetailsById: WorkflowRunDetailsById;
    /** Unsaved review values live with their Account/Run, across Discuss and Back. */
    workflowRunReviewBuffers: Map<string, WorkflowInvocationReviewBuffers>;
    getWorkflowRunReviewBuffers: (runId: string, scope?: ServerAccountScope | null) => WorkflowInvocationReviewBuffers;
    workflowRunListWindows: Partial<Record<WorkflowRunListWindowStoreId, WorkflowRunListWindow>>;
    /** Per Run: the one invocation fact map plus the windows and evidence that reference it. */
    workflowRunInvocationsByRunId: Record<string, WorkflowRunInvocations>;
    /**
     * Merge exact Run bodies by `runId`. This is the entry point an exact read,
     * a list page or an invalidation uses; it joins no window, because a Run is
     * discoverable by identity whether or not a list containing it is loaded.
     */
    upsertWorkflowRuns: (runs: readonly WorkflowRunRow[], scope?: ServerAccountScope | null) => void;
    applyWorkflowRunFailureSeenReceipt: (
        scope: ServerAccountScope,
        request: z.infer<typeof WorkflowRunReadStateSetRequestV1Schema>,
        receipt: z.infer<typeof WorkflowRunReadStateSetResultV1Schema>,
    ) => void;
    removeWorkflowRun: (runId: string, scope?: ServerAccountScope | null) => void;
    removeWorkflowRuns: (runIds: readonly string[], scope?: ServerAccountScope | null) => void;
    /**
     * Restate one loaded window's membership after a row-level change: the entered rows' bodies
     * merge into the Run map and the window keeps its cursor and traversed frontier, so a Run
     * entering or leaving a paged window never re-reads the span the person already loaded.
     */
    applyWorkflowRunListMembershipPatch: (input: Readonly<{
        scope?: ServerAccountScope | null;
        windowId: WorkflowRunListWindowStoreId;
        runIds: readonly string[];
        entered: readonly WorkflowRunRow[];
        sourceArtifactIdsByRunId: Readonly<Record<string, string>>;
        activeWaits?: WorkflowRunListWindow['activeWaits'];
    }>) => void;
    applyWorkflowRunListPage: (input: Readonly<{
        scope?: ServerAccountScope | null;
        windowId: WorkflowRunListWindowStoreId;
        runs: readonly WorkflowRunSummaryV1[];
        projection?: 'membership';
        automationRuns?: readonly AutomationDefinitionRun[];
        metadataByRunId?: Readonly<Record<string, WorkflowRunPrivateMetadataV1 | null>>;
        supportsAnotherRoundByRunId?: Readonly<Record<string, boolean>>;
        callerAccessByRunId?: Readonly<Record<string, WorkflowRunGetResultV1['callerAccess']>>;
        nextCursor: string | null;
        /** Refresh readers collect their loaded span before replacing it atomically. */
        mode: 'replace' | 'append';
        attentionRunIds?: readonly string[];
        activeWaits?: WorkflowRunListWindow['activeWaits'];
        answeredReviews?: WorkflowRunListWindow['answeredReviews'];
        answeredReviewsIncomplete?: true;
        triggerDispositions?: WorkflowRunListWindow['triggerDispositions'];
        lastSuccessfulReadAt?: number;
    }>) => void;
    /**
     * Merge a page into the Run's fact map and restate one window's membership.
     * `history` (the default) is the unfiltered traversal; `attention` is the
     * filter-bound actionable window, whose `refresh` restates the complete
     * loaded span (`refreshLoadedAttentionSpan`) so its cursor is authoritative.
     */
    applyWorkflowRunInvocationPage: (input: Readonly<{
        scope?: ServerAccountScope | null;
        runId: string;
        window?: WorkflowRunInvocationWindowId;
        invocations: readonly WorkflowRunInvocationIndexV1[];
        /** Same-page opened observations land with their indices in one publication. */
        invocationDetails?: readonly WorkflowInvocationGetResultV1['invocation'][];
        nextCursor: string | null;
        parentRevision: number;
        /** A completed delta covers history, retaining known records. */
        mode: WorkflowLoadedSpanMode | 'delta';
    }>) => void;
    /**
     * Merge one exact row without disturbing the currently loaded page. Its
     * fresh lifecycle decides its attention membership: a settled row leaves
     * the actionable window while history keeps it.
     */
    upsertWorkflowRunInvocation: (input: Readonly<{
        scope?: ServerAccountScope | null;
        runId: string;
        invocation: WorkflowRunInvocationObservation;
        parentRevision?: number;
    }>) => void;
    /** Merge exact observations together without opening or moving a traversal. */
    upsertWorkflowRunInvocations: (input: Readonly<{
        scope?: ServerAccountScope | null;
        runId: string;
        invocations: readonly WorkflowRunInvocationObservation[];
        parentRevision?: number;
    }>) => void;
    /** Record the exact first-failure evidence (`null`: the Run has none). */
    setWorkflowRunFirstFailedInvocation: (input: Readonly<{
        scope?: ServerAccountScope | null;
        runId: string;
        invocation: WorkflowRunInvocationObservation | null;
    }>) => void;
};

/**
 * How a page lands in a window that may already hold a loaded traversal.
 *
 * - `replace` publishes a complete freshly read span: a first page or the
 *   previously loaded ordering frontier collected by the reader on refresh.
 * - `append` extends the traversal with the continuation the window's cursor
 *   asked for.
 * - Invocation-only `refresh` merges a leading page with retained invocation
 *   history. Run-list windows instead restate their loaded frontier through
 *   the list reader; retaining an old end cursor can skip newly inserted Runs.
 */
export type WorkflowLoadedSpanMode = 'replace' | 'append' | 'refresh';

export type WorkflowRunListWindowId = import('@/sync/domains/workflows/workflowRunListActions').WorkflowRunListFilterId | 'automationAttention' | 'automationLatest';
export type WorkflowRunListWindow = Readonly<{
    /** Also binds nextCursor; promotion must restart with a full first page. */
    projection?: 'membership';
    /** Oldest traversed list position, including when membership has never opened a body. */
    frontier?: WorkflowRunListFrontier;
    runIds: readonly string[];
    /** Listed Runs whose only claim is a failure not seen yet: news, not a request. Known without opening a body. */
    failureNewsRunIds?: readonly string[];
    /** Source access routing from the list projection, even before a body is opened. */
    sourceArtifactIdsByRunId?: Readonly<Record<string, string>>;
    nextCursor: string | null;
    loaded: boolean;
    /** Explicitly scoped windows can outlive the consumer that queried them. */
    scope?: ServerAccountScope;
    attentionRunIds?: readonly string[];
    /** Opened, access-filtered Wait facts from the same authorized page as these Runs. */
    activeWaits?: readonly import('@happier-dev/protocol/workflows/workflowProgressV1').WorkflowInvocationDetailV1[];
    answeredReviews?: readonly import('@happier-dev/protocol/workflows/actionsV1').WorkflowAnsweredReviewV1[];
    answeredReviewsIncomplete?: true;
    triggerDispositions?: readonly AutomationTriggerDispositionEntryV1[];
    lastSuccessfulReadAt?: number;
}>;

export type WorkflowRunInvocationWindowId = 'history' | 'attention';

export type WorkflowRunInvocationFact = WorkflowRunInvocationIndexV1 & Readonly<{
    /** Authored display number from the frozen definition, not the sibling ordinal or event sequence. */
    stepOrdinal?: string;
    /** Actual Notify me condition on this physical result; absence is unknown, not quiet. */
    notificationCondition?: WorkflowNotificationConditionV1;
    /** This exact private display sidecar was opened, including when no condition has evaluated yet. */
    provenanceLoaded?: true;
    /** The private observation retains its own index token; a newer index cannot arm it. */
    opened?: Omit<WorkflowInvocationGetResultV1['invocation'], 'parentRevision' | 'recoveryAvailability'>;
}>;

/** Transport read metadata is admitted alongside content, outside the immutable row fact. */
export type WorkflowRunInvocationObservation = Omit<WorkflowRunInvocationFact, 'opened'> & Readonly<{
    opened?: WorkflowInvocationGetResultV1['invocation'];
}>;

/** A window owns filter-bound ordered ids and its cursor; the facts live in the Run's one map. */
export type WorkflowRunInvocationWindow = Readonly<{
    invocationIds: readonly string[];
    nextCursor: string | null;
    /** The parent revision the page was read at, so a stale control can be refused. */
    parentRevision: number | null;
    loaded: boolean;
}>;

type WorkflowInvocationReadMetadata = Pick<WorkflowInvocationGetResultV1['invocation'], 'parentRevision' | 'recoveryAvailability'>;

export type WorkflowRunInvocations = Readonly<{
    /**
     * The one row map (03 §6.2). History pages, attention pages, exact reads and
     * first-failure evidence all merge here; the row's `contentRevision` owns
     * freshness, so no window can hold a second, diverging copy.
     */
    factsById: Readonly<Record<string, WorkflowRunInvocationFact>>;
    /** Exact parent token and recovery projection of each admitted private read; absent until opened. */
    openedReadMetadataById?: Readonly<Record<string, WorkflowInvocationReadMetadata>>;
    history: WorkflowRunInvocationWindow;
    attention: WorkflowRunInvocationWindow;
    /** Exact first-failure evidence; `null` when none is known. */
    firstFailedId: string | null;
}>;

/** Rebuild the Action shape only for consumers that need private read/control evidence. */
export function selectWorkflowInvocationOpened(invocations: WorkflowRunInvocations | null | undefined, id: string): WorkflowInvocationGetResultV1['invocation'] | undefined {
    const opened = invocations?.factsById[id]?.opened;
    const metadata = invocations?.openedReadMetadataById?.[id];
    return opened && metadata ? { ...opened, ...metadata } : undefined;
}

/** Current content follows the retained fact token; historical reads keep their last-known observation. */
export function selectWorkflowInvocationCurrentOpened(invocations: WorkflowRunInvocations | null | undefined, id: string): WorkflowInvocationGetResultV1['invocation'] | undefined {
    const fact = invocations?.factsById[id];
    return fact?.opened?.index.contentRevision === fact?.contentRevision
        ? selectWorkflowInvocationOpened(invocations, id) : undefined;
}

type WorkflowRecoveryRun = Pick<WorkflowRunSummaryV1, 'state' | 'revision'>;

/** The exact Action reads the Run and row separately. A current row can arrive with an earlier Run's decision. */
export function readWorkflowInvocationRecoveryAvailability(run: WorkflowRecoveryRun, read: WorkflowInvocationReadMetadata | undefined): WorkflowInvocationReadMetadata['recoveryAvailability'] {
    if (read?.parentRevision !== run.revision) return undefined;
    const availability = read.recoveryAvailability;
    if (availability === undefined) return undefined;
    const retry = availability.retry;
    const assessedInterrupted = !(retry.kind === 'unavailable' && retry.reason === 'run_not_interrupted');
    return assessedInterrupted === (run.state === 'interrupted') ? availability : undefined;
}

export function selectWorkflowInvocationRecoveryAvailability(invocations: WorkflowRunInvocations | null | undefined, id: string, run: WorkflowRecoveryRun): WorkflowInvocationReadMetadata['recoveryAvailability'] {
    const fact = invocations?.factsById[id];
    if (fact?.opened === undefined || fact.opened.index.contentRevision !== fact.contentRevision) return undefined;
    return readWorkflowInvocationRecoveryAvailability(run, invocations?.openedReadMetadataById?.[id]);
}

const EMPTY_INVOCATION_WINDOW: WorkflowRunInvocationWindow = { invocationIds: [], nextCursor: null, parentRevision: null, loaded: false };
const EMPTY_RUN_INVOCATIONS: WorkflowRunInvocations = {
    factsById: {}, history: EMPTY_INVOCATION_WINDOW, attention: EMPTY_INVOCATION_WINDOW, firstFailedId: null,
};
const EMPTY_INVOCATION_LIST: readonly WorkflowRunInvocationIndexV1[] = [];

/** Merge facts by row token; an older response never replaces a newer fact. Preserves content and read-metadata identities when their facts are unchanged. */
function mergeInvocationFacts(
    previous: Pick<WorkflowRunInvocations, 'factsById' | 'openedReadMetadataById'>,
    incoming: readonly (Omit<WorkflowRunInvocationFact, 'opened'> & Readonly<{
        opened?: WorkflowRunInvocationFact['opened'] & Partial<WorkflowInvocationReadMetadata>;
    }>)[],
): Pick<WorkflowRunInvocations, 'factsById' | 'openedReadMetadataById'> {
    const { factsById } = previous;
    let openedReadMetadataById: Record<string, WorkflowInvocationReadMetadata> | null = null;
    let next: Record<string, WorkflowRunInvocationFact> | null = null;
    for (const invocation of incoming) {
        const known = (next ?? factsById)[invocation.id];
        if (known === invocation) continue;
        const older = known && isWorkflowInvocationFactOlder(invocation, known);
        const incomingOpened = invocation.opened;
        const incomingParentRevision = incomingOpened?.parentRevision;
        let content: WorkflowRunInvocationFact = invocation;
        if (incomingOpened && incomingParentRevision !== undefined) {
            const { parentRevision: _parentRevision, recoveryAvailability: _recoveryAvailability, ...opened } = incomingOpened;
            content = { ...invocation, opened };
        }
        // Numbering is immutable in the accepted definition. A late display-only read can
        // fill it while retaining every newer lifecycle/content token and opened observation.
        let candidate = older && known ? known : known?.opened && !content.opened
            ? { ...content, opened: known.opened }
            : content;
        if (known?.stepOrdinal && !candidate.stepOrdinal) candidate = { ...candidate, stepOrdinal: known.stepOrdinal };
        if (!candidate.stepOrdinal && invocation.stepOrdinal) candidate = { ...candidate, stepOrdinal: invocation.stepOrdinal };
        // The source row stays immutable; the root's evaluated conditions are monotone
        // across consumers. Do not erase them with a lean source index or a late response.
        const notificationCondition = mergeWorkflowNotificationConditionV1(known?.notificationCondition, invocation.notificationCondition);
        if (notificationCondition && candidate.notificationCondition !== notificationCondition) candidate = { ...candidate, notificationCondition };
        if ((known?.provenanceLoaded || invocation.provenanceLoaded) && !candidate.provenanceLoaded) candidate = { ...candidate, provenanceLoaded: true };
        // A content-only page is not a new recovery decision. An older parent
        // read cannot replace newer recovery evidence for the same row token.
        if (!older && incomingOpened && incomingParentRevision !== undefined) {
            const previousMetadata = (openedReadMetadataById ?? previous.openedReadMetadataById)?.[invocation.id];
            const sameRowToken = known?.opened?.index.id === incomingOpened.index.id
                && known.opened.index.contentRevision === incomingOpened.index.contentRevision;
            const recoveryAvailability = incomingOpened.recoveryAvailability ?? (
                sameRowToken && incomingParentRevision === previousMetadata?.parentRevision
                    ? previousMetadata.recoveryAvailability : undefined);
            const metadata: WorkflowInvocationReadMetadata = sameRowToken && previousMetadata
                && incomingParentRevision < previousMetadata.parentRevision
                ? previousMetadata
                : { parentRevision: incomingParentRevision,
                    ...(recoveryAvailability === undefined ? {} : { recoveryAvailability }) };
            // Content and read projections partition the admitted value; neither
            // comparison traverses the other's fields.
            if (!previousMetadata || !sameStrictJsonValue(previousMetadata, metadata)) {
                openedReadMetadataById ??= { ...previous.openedReadMetadataById };
                openedReadMetadataById[invocation.id] = metadata;
            }
        }
        if (known && sameStrictJsonValue(known, candidate)) continue;
        next ??= { ...factsById };
        next[invocation.id] = candidate;
    }
    return { factsById: next ?? factsById,
        openedReadMetadataById: openedReadMetadataById ?? previous.openedReadMetadataById };
}

function appendUniqueInvocationIds(existing: readonly string[], incoming: readonly string[]): readonly string[] {
    const known = new Set(existing);
    const added = incoming.filter((id) => {
        if (known.has(id)) return false;
        known.add(id);
        return true;
    });
    return added.length === 0 ? existing : [...existing, ...added];
}

/** Accepted row observations use the same freshness rule for actionable membership. */
function mergeInvocationAttention(
    previous: WorkflowRunInvocationWindow,
    factsById: WorkflowRunInvocations['factsById'],
    incoming: readonly WorkflowRunInvocationFact[],
): WorkflowRunInvocationWindow {
    if (!previous.loaded) return previous;
    let invocationIds = previous.invocationIds;
    for (const invocation of incoming) {
        const current = factsById[invocation.id];
        // Membership follows the accepted fact, including when a delayed page
        // still names a hold the newer observation has already resolved.
        if (!current) continue;
        const needsYou = WORKFLOW_ATTENTION_INVOCATION_LIFECYCLES_V1.some((lifecycle) => lifecycle === current.lifecycle);
        if (needsYou) invocationIds = appendUniqueInvocationIds(invocationIds, [invocation.id]);
        else if (invocationIds.includes(invocation.id)) invocationIds = invocationIds.filter((id) => id !== invocation.id);
    }
    return invocationIds === previous.invocationIds ? previous : { ...previous, invocationIds };
}

/** Root progress carries exact child facts too; keep them in the same row owner as pages and exact reads. */
function reconcileInvocationObservations(
    previous: WorkflowRunInvocations,
    summary: WorkflowRunSummaryV1 | null | undefined,
): WorkflowRunInvocations {
    const observations: WorkflowRunInvocationFact[] = [];
    for (const destination of summary?.stepProgress?.destinations ?? []) {
        const observation = destination.observation;
        if (!observation) continue;
        const known = previous.factsById[observation.recordId];
        // A summary is not a complete index row. It can advance a known exact
        // attempt, but cannot invent ancestry, timestamps or another attempt.
        if (!known || known.sequence !== observation.sequence || known.attempt !== observation.attempt
            || compareDecimalStrings(observation.contentRevision, known.contentRevision) <= 0) continue;
        observations.push({ ...known, contentRevision: observation.contentRevision, lifecycle: observation.lifecycle });
    }
    if (observations.length === 0) return previous;
    const merged = mergeInvocationFacts(previous, observations);
    const { factsById } = merged;
    // A row loaded only through attention remains visible after it settles.
    const historyIds = appendUniqueInvocationIds(previous.history.invocationIds, observations.map((row) => row.id));
    const history = historyIds === previous.history.invocationIds ? previous.history : { ...previous.history,
        invocationIds: factsFor(factsById, historyIds).sort(compareInvocationOrder).map((row) => row.id) };
    return { ...previous, ...merged, history, attention: mergeInvocationAttention(previous.attention, factsById, observations) };
}

function reconcileRunInvocationObservations(
    previous: WorkflowRunsDomain['workflowRunInvocationsByRunId'],
    rows: readonly WorkflowRunRow[],
    scope: ServerAccountScope | null | undefined,
): WorkflowRunsDomain['workflowRunInvocationsByRunId'] {
    let next: WorkflowRunsDomain['workflowRunInvocationsByRunId'] | null = null;
    for (const row of rows) {
        const key = workflowRunStoreKey(row.id, scope);
        const known = (next ?? previous)[key];
        if (!known) continue;
        const current = reconcileInvocationObservations(known, row.summary);
        if (current === known) continue;
        next ??= { ...previous };
        next[key] = current;
    }
    return next ?? previous;
}

function factsFor(factsById: WorkflowRunInvocations['factsById'], ids: readonly string[]): WorkflowRunInvocationIndexV1[] {
    return ids.flatMap((id) => {
        const fact = factsById[id];
        return fact === undefined ? [] : [fact];
    });
}

const windowProjectionCache = new WeakMap<WorkflowRunInvocationWindow, Readonly<{
    factsById: WorkflowRunInvocations['factsById'];
    invocations: readonly WorkflowRunInvocationIndexV1[];
}>>();

/** One window's rows as current facts; unrelated facts do not invalidate its projection. */
export function selectWorkflowRunWindowInvocations(
    invocations: WorkflowRunInvocations | null | undefined,
    windowId: WorkflowRunInvocationWindowId,
): readonly WorkflowRunInvocationIndexV1[] {
    if (!invocations) return EMPTY_INVOCATION_LIST;
    const window = invocations[windowId];
    if (window.invocationIds.length === 0) return EMPTY_INVOCATION_LIST;
    const cached = windowProjectionCache.get(window);
    if (cached?.factsById === invocations.factsById) return cached.invocations;
    const rows = factsFor(invocations.factsById, window.invocationIds);
    const projected = cached && rows.length === cached.invocations.length
        && rows.every((row, index) => row === cached.invocations[index]) ? cached.invocations : rows;
    windowProjectionCache.set(window, { factsById: invocations.factsById, invocations: projected });
    return projected;
}

export function selectWorkflowRunFirstFailedInvocation(
    invocations: WorkflowRunInvocations | null | undefined,
): WorkflowRunInvocationIndexV1 | null {
    if (!invocations || invocations.firstFailedId === null) return null;
    return invocations.factsById[invocations.firstFailedId] ?? null;
}

/** Exact member queries can publish facts beyond the loaded history window. */
export function selectWorkflowRunMemberInvocation(
    facts: Readonly<Record<string, WorkflowRunInvocationFact>> | null | undefined,
    parentRecordId: string,
    memberOrdinal: string,
): WorkflowRunInvocationFact | null {
    let newest: WorkflowRunInvocationFact | null = null;
    for (const fact of Object.values(facts ?? {})) {
        if (fact.parentRecordId === parentRecordId && fact.memberOrdinal === memberOrdinal
            && (newest === null || compareInvocationOrder(fact, newest) > 0)) newest = fact;
    }
    return newest;
}

function compareDecimalStrings(left: string, right: string): number {
    // Both are canonical nonnegative decimals, so length orders magnitude and
    // a lexicographic compare orders equal magnitudes. This avoids `BigInt` on
    // a hot merge path while staying exact for the server's real values.
    if (left.length !== right.length) return left.length - right.length;
    return left < right ? -1 : left > right ? 1 : 0;
}

/** Compare row facts independently of the parent Run's control revision. */
export function isWorkflowInvocationFactOlder(
    candidate: Pick<WorkflowRunInvocationIndexV1, 'id' | 'contentRevision'>,
    known: Pick<WorkflowRunInvocationIndexV1, 'id' | 'contentRevision'>,
): boolean {
    return candidate.id !== known.id || compareDecimalStrings(candidate.contentRevision, known.contentRevision) < 0;
}

function retainNewerInvocationFacts(
    existing: readonly WorkflowRunInvocationIndexV1[],
    incoming: readonly WorkflowRunInvocationIndexV1[],
): WorkflowRunInvocationIndexV1[] {
    const byId = new Map(existing.map(entry => [entry.id, entry]));
    return incoming.map(entry => {
        const known = byId.get(entry.id);
        return known && isWorkflowInvocationFactOlder(entry, known) ? known : entry;
    });
}

/**
 * The server's total invocation order: `sequence` then `id`, both ascending.
 * The window is a projection of that order, so a refreshed page merged into a
 * longer traversal is re-sorted by the same key rather than appended at the end
 * — otherwise a newly reported attempt would read as the newest work when it
 * belongs beside the step it retried.
 */
export function compareInvocationOrder(
    left: WorkflowRunInvocationIndexV1,
    right: WorkflowRunInvocationIndexV1,
): number {
    const bySequence = compareDecimalStrings(left.sequence, right.sequence);
    if (bySequence !== 0) return bySequence;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

/**
 * Restate the leading page of a **lifecycle-filtered** invocation window.
 *
 * Unlike the unfiltered history, membership here is a live predicate: an
 * approval the person answered stops needing them. The refreshed page is
 * therefore authoritative for the span it covers — every row up to and
 * including its last — so a retained row inside that span which the page did
 * not return has left the filter and is dropped, while rows beyond it keep the
 * traversal the reader paged to.
 *
 * The store's attention window applies it to ids over the one fact map; this is
 * the one merge rule, not a second one.
 */
export function mergeRefreshedInvocationFilterSpan(
    existing: readonly WorkflowRunInvocationIndexV1[],
    incoming: readonly WorkflowRunInvocationIndexV1[],
    nextCursor?: string | null,
): WorkflowRunInvocationIndexV1[] {
    const boundary = incoming[incoming.length - 1];
    if (boundary === undefined) return [...incoming];
    // A refreshed span that exhausted the filter is the complete truth: every
    // loaded row the fresh pages did not return has left the filter, including
    // a settled tail beyond the refreshed boundary. Retaining beyond would keep
    // offering a row nobody can act on and keep a stale continuation.
    const refreshed = retainNewerInvocationFacts(existing, incoming);
    if (nextCursor === null) return refreshed.sort(compareInvocationOrder);
    const incomingIds = new Set(incoming.map((entry) => entry.id));
    const retained = existing.filter((entry) => (
        !incomingIds.has(entry.id) && compareInvocationOrder(entry, boundary) > 0
    ));
    return [...refreshed, ...retained].sort(compareInvocationOrder);
}

/**
 * Refetch the complete currently loaded lifecycle-filtered span through the
 * existing invocation pagination API.
 *
 * A background refresh must not restate only the first page: a settled tail
 * beyond it would survive the merge and keep a stale continuation. This
 * replays the traversal the reader already paid for — the same number of
 * pages that produced the loaded span, bounded by that frontier — so rows
 * that left the filter are removed across the span, additions inside it merge,
 * and the returned cursor is the current truth for its end. It keeps no cache:
 * the caller merges the returned pages with the one span rule above.
 */
export async function refreshLoadedAttentionSpan(params: Readonly<{
    listPage: (input: Readonly<{ cursor?: string; signal?: AbortSignal }>) => Promise<Readonly<{
        invocations: readonly WorkflowRunInvocationIndexV1[];
        invocationDetails?: readonly WorkflowInvocationGetResultV1['invocation'][];
        nextCursor?: string | null;
        parentRevision: number;
    }>>;
    previousPageCount: number;
    signal?: AbortSignal;
}>): Promise<Readonly<{
    invocations: readonly WorkflowRunInvocationIndexV1[];
    invocationDetails: readonly WorkflowInvocationGetResultV1['invocation'][];
    nextCursor: string | null;
    parentRevision: number | null;
}>> {
    const targetPages = Math.max(1, Math.floor(params.previousPageCount) || 1);
    const accumulated: WorkflowRunInvocationIndexV1[] = [];
    const invocationDetails: WorkflowInvocationGetResultV1['invocation'][] = [];
    let cursor: string | undefined;
    let nextCursor: string | null = null;
    let parentRevision: number | null = null;
    for (let page = 0; page < targetPages; page += 1) {
        const result = await params.listPage({
            ...(cursor === undefined ? {} : { cursor }),
            ...(params.signal === undefined ? {} : { signal: params.signal }),
        });
        for (const entry of result.invocations) accumulated.push(entry);
        invocationDetails.push(...(result.invocationDetails ?? []));
        parentRevision = parentRevision === null ? result.parentRevision : Math.max(parentRevision, result.parentRevision);
        const pageCursor = result.nextCursor ?? null;
        nextCursor = pageCursor;
        if (pageCursor === null) break;
        cursor = pageCursor;
    }
    return { invocations: accumulated, invocationDetails, nextCursor, parentRevision };
}

const visibleProjectionCache = new WeakMap<WorkflowRunInvocations, readonly WorkflowRunInvocationIndexV1[]>();

/**
 * The visible union for detail: attention rows history has not paged to yet,
 * the history traversal, and the exact first-failure row when it lies beyond
 * both. Every id reads the one fact map, so no window takes precedence and a
 * settled selection stays visible through history once it leaves attention.
 */
export function resolveVisibleWorkflowInvocations(
    invocations: WorkflowRunInvocations | null | undefined,
): readonly WorkflowRunInvocationIndexV1[] {
    if (!invocations) return EMPTY_INVOCATION_LIST;
    const cached = visibleProjectionCache.get(invocations);
    if (cached) return cached;
    const ids = appendUniqueInvocationIds(
        appendUniqueInvocationIds(invocations.attention.invocationIds, invocations.history.invocationIds),
        invocations.firstFailedId === null ? [] : [invocations.firstFailedId],
    );
    const visible = ids.length === 0 ? EMPTY_INVOCATION_LIST : factsFor(invocations.factsById, ids);
    visibleProjectionCache.set(invocations, visible);
    return visible;
}

/**
 * Whether `candidate` sorts strictly after `boundary` in the Run list's
 * newest-first `(createdAt desc, id desc)` order.
 */
export type WorkflowRunListFrontier = Readonly<{ id: string; createdAt: number }>;

export function workflowRunListFrontier(row: WorkflowRunRow): WorkflowRunListFrontier | undefined {
    const createdAt = row.summary ? toEpochMilliseconds(row.summary.createdAt) : row.automation?.createdAt;
    return createdAt === undefined ? undefined : { id: row.id, createdAt };
}

export function isBeyondWorkflowRunListSpan(candidate: WorkflowRunRow | WorkflowRunListFrontier | undefined,
    boundary: WorkflowRunRow | WorkflowRunListFrontier): boolean {
    if (candidate === undefined) return false;
    const candidateCreatedAt = 'createdAt' in candidate ? candidate.createdAt : workflowRunListFrontier(candidate)?.createdAt;
    const boundaryCreatedAt = 'createdAt' in boundary ? boundary.createdAt : workflowRunListFrontier(boundary)?.createdAt;
    if (candidateCreatedAt === undefined || boundaryCreatedAt === undefined) return false;
    if (candidateCreatedAt !== boundaryCreatedAt) return candidateCreatedAt < boundaryCreatedAt;
    return candidate.id < boundary.id;
}

function appendUniqueIds(existing: readonly string[], incoming: readonly string[]): string[] {
    const seen = new Set(existing);
    const next = [...existing];
    for (const id of incoming) {
        if (seen.has(id)) continue;
        seen.add(id);
        next.push(id);
    }
    return next;
}

function toEpochMilliseconds(value: string): number {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

/** Normalize the workflow Action projection into a shared row. */
export function workflowRunRowFromSummary(
    summary: WorkflowRunSummaryV1,
    metadata: WorkflowRunPrivateMetadataV1 | null = null,
    supportsAnotherRound?: boolean,
    callerAccess?: WorkflowRunGetResultV1['callerAccess'],
): WorkflowRunListRow {
    return {
        id: summary.id,
        revision: summary.revision,
        updatedAt: toEpochMilliseconds(summary.updatedAt),
        summary,
        metadata,
        automation: null,
        ...(supportsAnotherRound === undefined ? {} : { supportsAnotherRound }),
        ...(callerAccess === undefined ? {} : { callerAccess }),
    };
}

/** Normalize the incumbent Automation REST projection into a shared row. */
export function workflowRunRowFromAutomationRun(run: AutomationDefinitionRun): WorkflowRunListRow {
    return {
        id: run.id,
        revision: run.revision,
        updatedAt: run.updatedAt,
        summary: null,
        metadata: null,
        automation: run,
    };
}

/**
 * Which of two reads of one projection slot is authoritative.
 *
 * The server increments `revision` on operational Run mutations, so a strictly older
 * revision is a delayed page and must not regress the row it lands on. Within
 * one revision the newer `updatedAt` still wins, which is the incumbent
 * last-write rule and keeps a transport that reports progress without a
 * revision bump from being ignored. Only a fully identical read keeps the
 * stored reference, so an idle refresh does not invalidate every subscriber of
 * an unchanged row.
 */
function selectCurrentProjection<T extends Readonly<{ revision: number }>>(
    stored: T | null,
    incoming: T | null,
    updatedAtOf: (value: T) => number,
): T | null {
    if (!incoming) return stored;
    if (!stored) return incoming;
    if (incoming.revision !== stored.revision) {
        return incoming.revision > stored.revision ? incoming : stored;
    }
    return updatedAtOf(incoming) > updatedAtOf(stored) ? incoming : stored;
}

function selectCurrentSummaryProjection(
    stored: Pick<WorkflowRunListRow, 'summary' | 'metadata'>,
    incoming: Pick<WorkflowRunListRow, 'summary' | 'metadata'>,
): Pick<WorkflowRunListRow, 'summary' | 'metadata'> {
    if (!incoming.summary) return stored;
    if (!stored.summary) return incoming;
    let incomingSummary = incoming.summary;
    for (const key of ['where', 'startedBy', 'sourceSavedBy', 'sourceWorkflow', 'heldStep', 'heldCount', 'stepProgress', 'stepProgressCurrentness', 'usageSummary',
        'resultRecipientSessionId', 'resultOutstanding', 'resultFollowsRun', 'assignmentLink'] as const) {
        if (incomingSummary[key] === undefined && stored.summary[key] !== undefined) {
            incomingSummary = { ...incomingSummary, [key]: stored.summary[key] };
        }
    }
    const parentCurrent = incoming.summary.revision >= stored.summary.revision;
    let summary = incoming.summary.revision > stored.summary.revision
        || (incoming.summary.revision === stored.summary.revision
            && toEpochMilliseconds(incoming.summary.updatedAt) > toEpochMilliseconds(stored.summary.updatedAt))
        ? incomingSummary : stored.summary;
    // A completed delivery advances independently of the Run's operational revision.
    if (incomingSummary.revision === stored.summary.revision
        && incomingSummary.originDeliveryAckRevision !== null && stored.summary.originDeliveryAckRevision !== null) {
        const acknowledgedRevision = Math.max(incomingSummary.originDeliveryAckRevision, stored.summary.originDeliveryAckRevision);
        if (summary.originDeliveryAckRevision !== acknowledgedRevision) {
            summary = { ...summary, originDeliveryAckRevision: acknowledgedRevision };
        }
    }
    const starterOrigin = stored.summary.starterOrigin ?? incoming.summary.starterOrigin;
    if (summary.starterOrigin !== starterOrigin) summary = { ...summary, starterOrigin };
    // Accepted Discussion routing is immutable and opened by the Action host.
    // Raw control rows omit it; equal-revision full reads can first reveal it.
    if (summary.origin.kind === 'direct') {
        const discussion = parentCurrent && incoming.summary.origin.kind === 'direct' && incoming.summary.origin.discussion
            ? incoming.summary.origin.discussion
            : stored.summary.origin.kind === 'direct' ? stored.summary.origin.discussion : undefined;
        if (discussion && !sameStrictJsonValue(summary.origin.discussion, discussion)) {
            summary = { ...summary, origin: { ...summary.origin, discussion } };
        }
    }
    // Seen is monotonic for one failure occurrence, independently of operational
    // revision. A delayed pre-acknowledgement read cannot undo the committed fact.
    const storedSeen = stored.summary.attentionSeenFailureAt;
    const incomingSeen = incoming.summary.attentionSeenFailureAt;
    const storedFailure = workflowRunPresentedFailureAt(stored.summary);
    const incomingFailure = workflowRunPresentedFailureAt(incoming.summary);
    const sameFailure = stored.summary.state === incoming.summary.state && storedFailure === incomingFailure
        && (stored.summary.state === 'failed' || storedFailure !== null);
    const incomingAckNewer = sameFailure && incomingSeen !== null && (storedSeen === null || incomingSeen > storedSeen);
    const storedAckNewer = sameFailure && storedSeen !== null && (incomingSeen === null || incomingSeen < storedSeen);
    const olderInterruptedRead = incoming.summary.revision === stored.summary.revision && stored.summary.state === 'interrupted'
        && incoming.summary.state === 'interrupted' && storedFailure !== null && (incomingFailure === null || incomingFailure < storedFailure);
    const failureSource = incomingAckNewer ? incoming.summary
        : !parentCurrent || storedAckNewer || olderInterruptedRead ? stored.summary : incoming.summary;
    const invocationAttentionRequired = parentCurrent ? incoming.summary.invocationAttentionRequired : stored.summary.invocationAttentionRequired;
    const attentionRequired = failureSource.failureUnseen || invocationAttentionRequired;
    if (summary.failureUnseen !== failureSource.failureUnseen || summary.attentionSeenFailureAt !== failureSource.attentionSeenFailureAt
        || summary.interruptedFailureAt !== failureSource.interruptedFailureAt
        || summary.invocationAttentionRequired !== invocationAttentionRequired || summary.attentionRequired !== attentionRequired) {
        const { interruptedFailureAt: _previousFailure, ...rest } = summary;
        summary = { ...rest, failureUnseen: failureSource.failureUnseen,
            ...(failureSource.interruptedFailureAt ? { interruptedFailureAt: failureSource.interruptedFailureAt } : {}),
            attentionSeenFailureAt: failureSource.attentionSeenFailureAt, invocationAttentionRequired, attentionRequired };
    }
    // Private list projections are opened by the authorized list host, including
    // progress which can advance without a parent control revision. Omission by
    // a control operation preserves the observation; explicit unreadability clears it.
    for (const key of ['where', 'startedBy', 'sourceSavedBy', 'sourceWorkflow', 'heldStep', 'heldCount', 'usageSummary',
        'resultRecipientSessionId', 'resultOutstanding', 'resultFollowsRun', 'assignmentLink'] as const) {
        const value = incomingSummary[key];
        if (parentCurrent && value !== undefined && (summary[key] === undefined || !sameStrictJsonValue(summary[key], value))) {
            summary = { ...summary, [key]: value };
        }
    }
    // Encrypted root progress has its own currentness. A parent control read can
    // arrive later while carrying an older observation (or no observation at all).
    const nextToken = incoming.summary.stepProgressCurrentness;
    const previousToken = stored.summary.stepProgressCurrentness;
    let acceptProgress = parentCurrent && incoming.summary.stepProgress !== undefined;
    if (nextToken && previousToken) {
        acceptProgress = BigInt(nextToken.attempt) > BigInt(previousToken.attempt)
            || (nextToken.attempt === previousToken.attempt && nextToken.recordId === previousToken.recordId
                && BigInt(nextToken.contentRevision) >= BigInt(previousToken.contentRevision));
    } else if (previousToken && !nextToken && incoming.summary.stepProgress !== null) {
        acceptProgress = false;
    } else if (nextToken) {
        acceptProgress = true;
    }
    const progressSource = acceptProgress ? incoming.summary : stored.summary;
    for (const key of ['stepProgress', 'stepProgressCurrentness', 'answerRecording', 'startWaitReason'] as const) {
        if (!sameStrictJsonValue(summary[key], progressSource[key])) {
            summary = { ...summary, [key]: progressSource[key] };
        }
    }
    const outsideServiceOrigins = retainIfEqual(stored.summary.outsideServiceOrigins, progressSource.outsideServiceOrigins);
    if (summary.outsideServiceOrigins !== outsideServiceOrigins) {
        summary = { ...summary, outsideServiceOrigins };
    }
    const { observedAgentTurns, skippedSummary } = progressSource;
    if (summary.observedAgentTurns !== observedAgentTurns || summary.skippedSummary !== skippedSummary) {
        const { observedAgentTurns: _previousTurns, skippedSummary: _previousSummary, ...rest } = summary;
        summary = { ...rest,
            ...(observedAgentTurns === undefined ? {} : { observedAgentTurns }),
            ...(skippedSummary === undefined ? {} : { skippedSummary }) };
    }
    // Opening private content can recover without advancing the server-owned
    // Run revision. At the same accepted revision an available projection is
    // strictly more informative than unavailable, regardless of read order.
    const repositoryRefusal = incoming.summary.revision >= stored.summary.revision
        && incoming.metadata?.kind === 'repository_source_refusal' && stored.metadata?.kind !== 'available'
        ? (stored.metadata?.kind === 'repository_source_refusal' && stored.metadata.file === incoming.metadata.file
            ? stored.metadata : incoming.metadata)
        : undefined;
    const metadata = repositoryRefusal ?? (incoming.summary.revision > stored.summary.revision
        ? incoming.metadata ?? stored.metadata
        : stored.metadata?.kind === 'available'
        ? stored.metadata
        : incoming.metadata?.kind === 'available'
            ? incoming.metadata
            : summary === incoming.summary
                ? incoming.metadata ?? stored.metadata
                : stored.metadata ?? incoming.metadata);
    return { summary, metadata };
}

function mergeListRow(stored: WorkflowRunListRow, incoming: WorkflowRunListRow): WorkflowRunListRow {
    const summaryProjection = selectCurrentSummaryProjection(stored, incoming);
    const { summary, metadata } = summaryProjection;
    const automation = selectCurrentProjection(
        stored.automation,
        incoming.automation,
        (value) => value.updatedAt,
    );
    const supportsAnotherRound = incoming.supportsAnotherRound ?? stored.supportsAnotherRound;
    const callerAccess = incoming.callerAccess === undefined ? stored.callerAccess
        : incoming.callerAccess.canEdit === stored.callerAccess?.canEdit
            && incoming.callerAccess.historyOnly === stored.callerAccess?.historyOnly ? stored.callerAccess : incoming.callerAccess;
    if (summary === stored.summary && automation === stored.automation && metadata === stored.metadata
        && supportsAnotherRound === stored.supportsAnotherRound && callerAccess === stored.callerAccess) return stored;
    const revision = Math.max(summary?.revision ?? 0, automation?.revision ?? 0);
    // `updatedAt` follows whichever projection carries the newest revision, so
    // list ordering never regresses when only the other transport refreshes.
    const updatedAt = summary && summary.revision === revision
        ? toEpochMilliseconds(summary.updatedAt)
        : automation && automation.revision === revision
            ? automation.updatedAt
            : stored.updatedAt;
    return { id: stored.id, revision, updatedAt, summary, metadata, automation,
        ...(supportsAnotherRound === undefined ? {} : { supportsAnotherRound }),
        ...(callerAccess === undefined ? {} : { callerAccess }) };
}

/**
 * Merge rows into the shared map, returning the previous map unchanged when
 * nothing advanced so an unrelated store update does not rerender every Run row
 * on the screen.
 */
export function mergeWorkflowRunBodies(
    previous: WorkflowRunsById,
    incoming: readonly WorkflowRunRow[],
    scope: ServerAccountScope | null = getActiveServerAccountScope(),
): WorkflowRunsById {
    let next: WorkflowRunsById | null = null;
    const changedKeys: string[] = [];
    for (const row of incoming) {
        const key = workflowRunStoreKey(row.id, scope);
        const stored = (next ?? previous)[key];
        const current = stored ? mergeListRow(stored, row) : runListFacts(row);
        if (current === stored) continue;
        next = next ?? { ...previous };
        next[key] = current;
        changedKeys.push(key);
    }
    return next ? markChangedStorageKeys(next, previous, changedKeys) : previous;
}

function runListFacts(row: WorkflowRunRow): WorkflowRunListRow {
    if (row.detail === undefined) return row;
    const { detail: _detail, ...facts } = row;
    return facts;
}

function mergeOpenedRunDetails(
    previous: WorkflowRunDetailsById,
    runs: readonly WorkflowRunRow[],
    scope: ServerAccountScope | null,
): WorkflowRunDetailsById {
    let next: WorkflowRunDetailsById | undefined;
    const changedKeys: string[] = [];
    for (const { id, detail } of runs) {
        if (detail === undefined) continue;
        const key = workflowRunStoreKey(id, scope);
        const stored = (next ?? previous)[key];
        if (stored && detail.run.revision < stored.run.revision) continue;
        const usage = stored?.run.revision === detail.run.revision && detail.usage === undefined ? stored.usage : undefined;
        // Only a reader that asks for the Run's step changes gets them; the others don't take them away.
        const definitionRevisionHistory = detail.definitionRevisionHistory === undefined ? stored?.definitionRevisionHistory : undefined;
        const opened = usage === undefined && definitionRevisionHistory === undefined ? detail : {
            ...detail,
            ...(usage === undefined ? {} : { usage }),
            ...(definitionRevisionHistory === undefined ? {} : { definitionRevisionHistory }),
        };
        if (stored && sameStrictJsonValue(stored, opened)) continue;
        next ??= { ...previous };
        next[key] = opened;
        changedKeys.push(key);
    }
    return next ? markChangedStorageKeys(next, previous, changedKeys) : previous;
}

/**
 * Drop the bodies a window just stopped referencing.
 *
 * Retention is per-adapter on purpose: a caller releases only the ids its own
 * windows referenced, and only when no window it knows about still holds them.
 * A row reached by identity instead — a deep link, a notification, a Run whose
 * list was never opened — is in neither set and is therefore untouched.
 */
export function releaseWorkflowRunBodies(params: Readonly<{
    runsById: WorkflowRunsById;
    releasedRunIds: Iterable<string>;
    retainedRunIds: ReadonlySet<string>;
    scope?: ServerAccountScope | null;
}>): WorkflowRunsById {
    const { runsById, releasedRunIds, retainedRunIds } = params;
    let next: WorkflowRunsById | null = null;
    const changedKeys: string[] = [];
    for (const runId of releasedRunIds) {
        if (retainedRunIds.has(runId)) continue;
        const key = workflowRunStoreKey(runId, params.scope);
        const row = (next ?? runsById)[key];
        if (!row?.automation) continue;
        next = next ?? { ...runsById };
        if (row.summary) {
            next[key] = { ...row, automation: null };
        } else {
            delete next[key];
        }
        changedKeys.push(key);
    }
    return next ? markChangedStorageKeys(next, runsById, changedKeys) : runsById;
}

/**
 * Project an ordered window of ids onto the shared bodies. An id with no loaded
 * body is skipped rather than rendered as a placeholder row: the window records
 * membership, the map records what is actually known.
 */
export function resolveWorkflowRunRows(
    runsById: WorkflowRunsById,
    runIds: readonly string[],
    scope: ServerAccountScope | null = getActiveServerAccountScope(),
    includeRow?: (row: WorkflowRunListRow) => boolean,
): WorkflowRunListRow[] {
    const rows: WorkflowRunListRow[] = [];
    for (const runId of runIds) {
        const row = runsById[workflowRunStoreKey(runId, scope)];
        if (row && (!includeRow || includeRow(row))) rows.push(row);
    }
    return rows;
}

/**
 * The Automation projections of an ordered window. Automation surfaces read
 * this rather than the shared row, so their existing contract is unchanged and
 * a Run this client has only ever seen through a workflow Action does not
 * appear in an Automation history with half its fields missing.
 */
export function resolveAutomationRunProjections(
    runsById: WorkflowRunsById,
    runIds: readonly string[],
    scope: ServerAccountScope | null = getActiveServerAccountScope(),
): AutomationDefinitionRun[] {
    const rows: AutomationDefinitionRun[] = [];
    for (const runId of runIds) {
        const row = runsById[workflowRunStoreKey(runId, scope)];
        if (row?.automation) rows.push(row.automation);
    }
    return rows;
}

/** Read both observations by the same scoped Run identity. */
export function readExactWorkflowRun(
    state: Pick<WorkflowRunsDomain, 'workflowRunsById' | 'workflowRunDetailsById'>,
    key: string,
): WorkflowRunRow | null {
    const row = state.workflowRunsById[key];
    if (!row) return null;
    const detail = state.workflowRunDetailsById[key];
    return detail === undefined ? row : { ...row, detail };
}

export function isWorkflowRunFailureNews(run: Pick<WorkflowRunSummaryV1, 'failureUnseen' | 'invocationAttentionRequired'>): boolean {
    return run.failureUnseen && !run.invocationAttentionRequired;
}

/** The window's failure news after a page or patch; `undefined` while it has none, so other windows stay as they are. */
function mergeFailureNewsRunIds(previous: readonly string[] | undefined, runIds: readonly string[], read: readonly WorkflowRunSummaryV1[]): readonly string[] | undefined {
    if (previous === undefined && !read.some(isWorkflowRunFailureNews)) return undefined;
    const readById = new Map(read.map(run => [run.id, run]));
    const known = new Set(previous);
    const next = runIds.filter(id => {
        const run = readById.get(id);
        return run ? isWorkflowRunFailureNews(run) : known.has(id);
    });
    return next.length === 0 ? undefined : previous && sameStrictJsonValue(previous, next) ? previous : next;
}

function mergeWorkflowRunWindowMembership(
    previous: WorkflowRunListWindow,
    runIds: readonly string[],
    sourceArtifactIdsByRunId?: Readonly<Record<string, string>>,
    activeWaits = previous.activeWaits,
    entered: readonly WorkflowRunRow[] = [],
): WorkflowRunListWindow {
    const kept = new Set(runIds);
    const keptWaits = activeWaits?.filter(wait => kept.has(wait.index.runId));
    const sources = Object.fromEntries(Object.entries({ ...previous.sourceArtifactIdsByRunId, ...sourceArtifactIdsByRunId })
        .filter(([id]) => kept.has(id)));
    const { failureNewsRunIds: previousNews, ...retained } = previous;
    const failureNewsRunIds = mergeFailureNewsRunIds(previousNews, runIds, entered.flatMap(row => row.summary ? [row.summary] : []));
    return { ...retained,
        ...(failureNewsRunIds === undefined ? {} : { failureNewsRunIds }),
        runIds: sameStrictJsonValue(previous.runIds, runIds) ? previous.runIds : [...runIds],
        ...(keptWaits === undefined ? {} : { activeWaits: sameStrictJsonValue(previous.activeWaits, keptWaits) ? previous.activeWaits : keptWaits }),
        ...(previous.sourceArtifactIdsByRunId || Object.keys(sources).length > 0 ? {
            sourceArtifactIdsByRunId: previous.sourceArtifactIdsByRunId && sameStrictJsonValue(previous.sourceArtifactIdsByRunId, sources)
                ? previous.sourceArtifactIdsByRunId : sources,
        } : {}) };
}

export function createWorkflowRunsDomain<S extends WorkflowRunsDomain>({
    set,
    get,
}: {
    set: StoreSet<S>;
    get: StoreGet<S>;
}): WorkflowRunsDomain {
    return {
        workflowRunsById: {},
        workflowRunDetailsById: {},
        workflowRunReviewBuffers: new Map(),
        getWorkflowRunReviewBuffers: (runId, scope = getActiveServerAccountScope()) => {
            const owner = get().workflowRunReviewBuffers;
            const key = workflowRunStoreKey(runId, scope);
            let buffers = owner.get(key);
            if (!buffers) {
                buffers = { drafts: new Map(), readings: new Map() };
                owner.set(key, buffers);
            }
            return buffers;
        },
        workflowRunListWindows: {},
        workflowRunInvocationsByRunId: {},
        upsertWorkflowRuns: (runs, scope = getActiveServerAccountScope()) =>
            set((state) => {
                const workflowRunsById = mergeWorkflowRunBodies(state.workflowRunsById, runs, scope);
                const workflowRunDetailsById = mergeOpenedRunDetails(state.workflowRunDetailsById, runs, scope);
                const workflowRunInvocationsByRunId = reconcileRunInvocationObservations(state.workflowRunInvocationsByRunId,
                    runs.flatMap((row) => workflowRunsById[workflowRunStoreKey(row.id, scope)] ?? []), scope);
                if (workflowRunsById === state.workflowRunsById && workflowRunDetailsById === state.workflowRunDetailsById
                    && workflowRunInvocationsByRunId === state.workflowRunInvocationsByRunId) return state;
                return { ...state, workflowRunsById, workflowRunDetailsById, workflowRunInvocationsByRunId };
            }),
        applyWorkflowRunFailureSeenReceipt: (scope, request, receipt) =>
            set(state => {
                const { runId, attentionSeenFailureAt } = receipt;
                if (runId !== request.runId || attentionSeenFailureAt === null) return state;
                const key = workflowRunStoreKey(runId, scope);
                const row = state.workflowRunsById[key];
                const summary = row?.summary;
                // Custody can advance independently of the acknowledged failure.
                if (!summary || summary.ownerAccountId !== scope.accountId || summary.revision < request.revision
                    || workflowRunPresentedFailureAt(summary) !== request.failedAt) return state;
                const readAt = toEpochMilliseconds(attentionSeenFailureAt);
                const failedAt = toEpochMilliseconds(request.failedAt);
                if (summary.state === 'interrupted' ? readAt < failedAt : readAt !== failedAt) return state;
                const workflowRunsById = mergeWorkflowRunBodies(state.workflowRunsById, [{ ...row, summary: {
                    ...summary, attentionSeenFailureAt, failureUnseen: false, attentionRequired: summary.invocationAttentionRequired,
                } }], scope);
                const windowId = workflowRunListWindowStoreKey('attention', scope);
                const window = state.workflowRunListWindows[windowId];
                if (!summary.invocationAttentionRequired && window?.runIds.includes(runId)) {
                    const updated = mergeWorkflowRunWindowMembership(window, window.runIds.filter(id => id !== runId));
                    return { ...state, workflowRunsById, workflowRunListWindows: { ...state.workflowRunListWindows, [windowId]: updated } };
                }
                return workflowRunsById === state.workflowRunsById ? state : { ...state, workflowRunsById };
            }),
        applyWorkflowRunListMembershipPatch: ({ scope = getActiveServerAccountScope(), windowId, runIds, entered, sourceArtifactIdsByRunId, activeWaits }) =>
            set((state) => {
                const previous = state.workflowRunListWindows[windowId];
                if (!previous) return state;
                const workflowRunsById = mergeWorkflowRunBodies(state.workflowRunsById, entered, scope);
                const window = mergeWorkflowRunWindowMembership(previous, runIds, sourceArtifactIdsByRunId, activeWaits, entered);
                const unchangedWindow = sameStrictJsonValue(previous, window);
                const workflowRunInvocationsByRunId = reconcileRunInvocationObservations(state.workflowRunInvocationsByRunId,
                    entered.flatMap((row) => workflowRunsById[workflowRunStoreKey(row.id, scope)] ?? []), scope);
                if (unchangedWindow && workflowRunsById === state.workflowRunsById && workflowRunInvocationsByRunId === state.workflowRunInvocationsByRunId) return state;
                return { ...state, workflowRunsById, workflowRunInvocationsByRunId,
                    workflowRunListWindows: unchangedWindow ? state.workflowRunListWindows : { ...state.workflowRunListWindows, [windowId]: window } };
            }),
        removeWorkflowRun: (runId, scope = getActiveServerAccountScope()) =>
            get().removeWorkflowRuns([runId], scope),
        removeWorkflowRuns: (runIds, scope = getActiveServerAccountScope()) => set((state) => {
            if (runIds.length === 0) return state;
            const removedIds = new Set<string>();
            const removedBodyKeys: string[] = [];
            const removedDetailKeys: string[] = [];
            const removedInvocationKeys: string[] = [];
            let workflowRunsById = state.workflowRunsById;
            let workflowRunDetailsById = state.workflowRunDetailsById;
            let workflowRunInvocationsByRunId = state.workflowRunInvocationsByRunId;
            for (const runId of runIds) {
                const key = workflowRunStoreKey(runId, scope);
                state.workflowRunReviewBuffers.delete(key);
                if (!(key in workflowRunsById)) continue;
                if (workflowRunsById === state.workflowRunsById) workflowRunsById = { ...workflowRunsById };
                delete workflowRunsById[key];
                removedIds.add(runId);
                removedBodyKeys.push(key);
                if (key in workflowRunDetailsById) {
                    if (workflowRunDetailsById === state.workflowRunDetailsById) {
                        workflowRunDetailsById = { ...workflowRunDetailsById };
                    }
                    delete workflowRunDetailsById[key];
                    removedDetailKeys.push(key);
                }
                if (key in workflowRunInvocationsByRunId) {
                    if (workflowRunInvocationsByRunId === state.workflowRunInvocationsByRunId) {
                        workflowRunInvocationsByRunId = { ...workflowRunInvocationsByRunId };
                    }
                    delete workflowRunInvocationsByRunId[key];
                    removedInvocationKeys.push(key);
                }
            }
            if (removedBodyKeys.length === 0) return state;
            markChangedStorageKeys(workflowRunsById, state.workflowRunsById, removedBodyKeys);
            if (removedDetailKeys.length > 0) {
                markChangedStorageKeys(workflowRunDetailsById, state.workflowRunDetailsById, removedDetailKeys);
            }
            if (removedInvocationKeys.length > 0) {
                markChangedStorageKeys(workflowRunInvocationsByRunId, state.workflowRunInvocationsByRunId, removedInvocationKeys);
            }
            let workflowRunListWindows = state.workflowRunListWindows;
            for (const [id, window] of Object.entries(state.workflowRunListWindows)) {
                if (!window || !(window.scope
                    ? areServerAccountScopesEqual(scope, window.scope)
                    : !scope || areServerAccountScopesEqual(scope, getActiveServerAccountScope()))) continue;
                if (!window.runIds.some(candidate => removedIds.has(candidate))) continue;
                if (workflowRunListWindows === state.workflowRunListWindows) workflowRunListWindows = { ...workflowRunListWindows };
                const sourceArtifactIdsByRunId = window.sourceArtifactIdsByRunId ? { ...window.sourceArtifactIdsByRunId } : undefined;
                if (sourceArtifactIdsByRunId) {
                    for (const runId of removedIds) delete sourceArtifactIdsByRunId[runId];
                }
                workflowRunListWindows[id as keyof typeof workflowRunListWindows] = { ...window,
                    runIds: window.runIds.filter(candidate => !removedIds.has(candidate)),
                    ...(window.activeWaits ? { activeWaits: window.activeWaits.filter(wait => !removedIds.has(wait.index.runId)) } : {}),
                    ...(window.answeredReviews ? { answeredReviews: window.answeredReviews.filter(review => !removedIds.has(review.runId)) } : {}),
                    ...(sourceArtifactIdsByRunId ? { sourceArtifactIdsByRunId } : {}),
                    ...(window.attentionRunIds ? { attentionRunIds: window.attentionRunIds.filter(candidate => !removedIds.has(candidate)) } : {}) };
            }
            return { ...state, workflowRunsById, workflowRunDetailsById, workflowRunListWindows, workflowRunInvocationsByRunId };
        }),
        applyWorkflowRunListPage: ({ scope = getActiveServerAccountScope(), windowId, runs, projection, automationRuns = [], metadataByRunId, supportsAnotherRoundByRunId, callerAccessByRunId, nextCursor, mode, attentionRunIds, activeWaits, answeredReviews, answeredReviewsIncomplete, triggerDispositions, lastSuccessfulReadAt }) =>
            set((state) => {
                const previous = state.workflowRunListWindows[windowId];
                // Membership proves ids/order only. Never publish unopened summaries
                // into the full-body map: existing exact readers treat a missing body
                // as demand, while already opened bodies remain last-known truth.
                const workflowRunsById = projection === 'membership' ? state.workflowRunsById : mergeWorkflowRunBodies(
                    state.workflowRunsById,
                    [...runs.map((run) => workflowRunRowFromSummary(run, metadataByRunId?.[run.id] ?? null,
                        supportsAnotherRoundByRunId?.[run.id], callerAccessByRunId?.[run.id])),
                        ...automationRuns.map(workflowRunRowFromAutomationRun)],
                    scope,
                );
                const pageRunIds = appendUniqueIds([], [...runs.map((run) => run.id), ...automationRuns.map((run) => run.id)]);
                const membership: WorkflowRunListWindow = mode === 'append' && previous
                    ? { runIds: appendUniqueIds(previous.runIds, pageRunIds), nextCursor, loaded: true }
                    : { runIds: pageRunIds, nextCursor, loaded: true };
                const sourceArtifactIdsByRunId = {
                    ...(mode === 'append' ? previous?.sourceArtifactIdsByRunId : {}),
                    ...Object.fromEntries(runs.flatMap(run => run.sourceArtifactId ? [[run.id, run.sourceArtifactId] as const] : [])),
                };
                const tailId = membership.runIds.at(-1);
                const tailSummary = tailId === undefined ? undefined : runs.find(run => run.id === tailId);
                const tailAutomation = tailId === undefined ? undefined : automationRuns.find(run => run.id === tailId);
                const tailBody = tailId === undefined ? undefined : workflowRunsById[workflowRunStoreKey(tailId, scope)];
                const frontier = tailSummary ? { id: tailSummary.id, createdAt: toEpochMilliseconds(tailSummary.createdAt) }
                    : tailAutomation ? { id: tailAutomation.id, createdAt: tailAutomation.createdAt }
                    : tailBody ? workflowRunListFrontier(tailBody) : tailId === previous?.frontier?.id ? previous?.frontier : undefined;
                let windowWaits = activeWaits;
                if (activeWaits !== undefined && mode === 'append' && previous?.activeWaits) {
                    const pageRunIdSet = new Set(pageRunIds);
                    windowWaits = [...previous.activeWaits.filter(wait => !pageRunIdSet.has(wait.index.runId)), ...activeWaits];
                }
                let reviews = answeredReviews;
                if (answeredReviews !== undefined && mode === 'append' && previous?.answeredReviews) {
                    const pageRunIdSet = new Set(pageRunIds);
                    reviews = [...previous.answeredReviews.filter(review => !pageRunIdSet.has(review.runId)), ...answeredReviews];
                }
                const failureNewsRunIds = mergeFailureNewsRunIds(previous?.failureNewsRunIds, membership.runIds, runs);
                const dispositions = mode === 'append' ? previous?.triggerDispositions : triggerDispositions;
                const window: WorkflowRunListWindow = { ...membership,
                    ...(dispositions === undefined ? {} : { triggerDispositions: previous?.triggerDispositions && sameStrictJsonValue(previous.triggerDispositions, dispositions)
                        ? previous.triggerDispositions : dispositions }),
                    ...(windowWaits === undefined ? {} : { activeWaits: previous?.activeWaits && sameStrictJsonValue(previous.activeWaits, windowWaits)
                        ? previous.activeWaits : windowWaits }),
                    ...(reviews === undefined ? {} : { answeredReviews: sameStrictJsonValue(previous?.answeredReviews, reviews)
                        ? previous?.answeredReviews : reviews }),
                    ...(answeredReviewsIncomplete || mode === 'append' && previous?.answeredReviewsIncomplete ? { answeredReviewsIncomplete: true as const } : {}),
                    runIds: previous && sameStrictJsonValue(previous.runIds, membership.runIds) ? previous.runIds : membership.runIds,
                    sourceArtifactIdsByRunId: previous?.sourceArtifactIdsByRunId && sameStrictJsonValue(previous.sourceArtifactIdsByRunId, sourceArtifactIdsByRunId)
                        ? previous.sourceArtifactIdsByRunId : sourceArtifactIdsByRunId,
                    ...(failureNewsRunIds === undefined ? {} : { failureNewsRunIds }),
                    ...(projection === undefined ? {} : { projection }),
                    ...(frontier === undefined ? {} : { frontier: previous?.frontier && sameStrictJsonValue(previous.frontier, frontier) ? previous.frontier : frontier }),
                    ...(windowId.startsWith('account:') && scope ? { scope } : {}),
                    ...(attentionRunIds === undefined ? {} : { attentionRunIds: previous?.attentionRunIds && sameStrictJsonValue(previous.attentionRunIds, attentionRunIds) ? previous.attentionRunIds : attentionRunIds }),
                    ...(lastSuccessfulReadAt === undefined ? {} : { lastSuccessfulReadAt }),
                };
                const unchangedWindow = previous !== undefined && sameStrictJsonValue(previous, window);
                const workflowRunInvocationsByRunId = projection === 'membership' ? state.workflowRunInvocationsByRunId : reconcileRunInvocationObservations(state.workflowRunInvocationsByRunId,
                    pageRunIds.flatMap((id) => workflowRunsById[workflowRunStoreKey(id, scope)] ?? []), scope);
                if (unchangedWindow && workflowRunsById === state.workflowRunsById && workflowRunInvocationsByRunId === state.workflowRunInvocationsByRunId) return state;
                return {
                    ...state,
                    workflowRunsById,
                    workflowRunInvocationsByRunId,
                    workflowRunListWindows: unchangedWindow ? state.workflowRunListWindows
                        : { ...state.workflowRunListWindows, [windowId]: window },
                };
            }),
        applyWorkflowRunInvocationPage: ({ runId, scope, window: windowId = 'history', invocations, invocationDetails = [], nextCursor, parentRevision, mode }) =>
            set((state) => {
                const key = workflowRunStoreKey(runId, scope);
                const previous = state.workflowRunInvocationsByRunId[key] ?? EMPTY_RUN_INVOCATIONS;
                const openedFacts = invocationDetails.map(opened => ({ ...opened.index, opened }));
                const merged = mergeInvocationFacts(previous, [...invocations, ...openedFacts]);
                const { factsById } = merged;
                const previousWindow = previous[windowId];
                const pageIds = invocations.map((entry) => entry.id);
                const byOrder = (ids: Iterable<string>) => [...ids].flatMap((id) => {
                    const fact = factsById[id];
                    return fact === undefined ? [] : [fact];
                }).sort(compareInvocationOrder).map((entry) => entry.id);
                let invocationIds: readonly string[];
                let cursor = nextCursor;
                if (mode === 'delta') {
                    if (pageIds.length === 0) invocationIds = previousWindow.invocationIds;
                    else {
                        const knownIds = new Set(previousWindow.invocationIds);
                        invocationIds = pageIds.every(id => knownIds.has(id)) ? previousWindow.invocationIds
                            : byOrder(new Set([...previousWindow.invocationIds, ...pageIds]));
                    }
                } else if (mode === 'append') {
                    invocationIds = appendUniqueInvocationIds(previousWindow.invocationIds, pageIds);
                } else if (mode === 'refresh' && windowId === 'history') {
                    // History rows are append-only for the life of a Run: a
                    // restated leading page can reveal rows but never proves a
                    // loaded one gone, and it does not know where the traversal
                    // ends, so a loaded traversal keeps its continuation.
                    invocationIds = byOrder(new Set([...previousWindow.invocationIds, ...pageIds]));
                    if (previousWindow.loaded) cursor = previousWindow.nextCursor;
                } else if (mode === 'refresh' && previousWindow.loaded) {
                    invocationIds = mergeRefreshedInvocationFilterSpan(
                        factsFor(factsById, previousWindow.invocationIds),
                        factsFor(factsById, pageIds),
                        nextCursor,
                    ).map((entry) => entry.id);
                } else {
                    invocationIds = pageIds;
                }
                const candidateWindow: WorkflowRunInvocationWindow = {
                    invocationIds: sameStrictJsonValue(previousWindow.invocationIds, invocationIds) ? previousWindow.invocationIds : invocationIds,
                    nextCursor: cursor, loaded: true,
                    parentRevision: Math.max(previousWindow.parentRevision ?? 0, parentRevision),
                };
                const nextWindow = sameStrictJsonValue(previousWindow, candidateWindow) ? previousWindow : candidateWindow;
                const history = windowId === 'history' ? nextWindow : previous.history;
                const attention = mergeInvocationAttention(
                    windowId === 'attention' ? nextWindow : previous.attention, factsById, [...invocations, ...openedFacts],
                );
                if (merged.openedReadMetadataById === previous.openedReadMetadataById && factsById === previous.factsById && history === previous.history && attention === previous.attention) return state;
                return {
                    ...state,
                    workflowRunInvocationsByRunId: {
                        ...state.workflowRunInvocationsByRunId,
                        [key]: reconcileInvocationObservations({ ...previous, ...merged, history, attention }, state.workflowRunsById[key]?.summary),
                    },
                };
            }),
        upsertWorkflowRunInvocation: ({ invocation, ...input }) =>
            get().upsertWorkflowRunInvocations({ ...input, invocations: [invocation] }),
        upsertWorkflowRunInvocations: ({ runId, scope, invocations, parentRevision }) =>
            set((state) => {
                const key = workflowRunStoreKey(runId, scope);
                const previous = state.workflowRunInvocationsByRunId[key] ?? EMPTY_RUN_INVOCATIONS;
                const merged = mergeInvocationFacts(previous, invocations);
                const { factsById } = merged;
                const candidateHistory: WorkflowRunInvocationWindow = {
                    ...previous.history,
                    invocationIds: appendUniqueInvocationIds(previous.history.invocationIds, invocations.map(invocation => invocation.id)),
                    // An Action can return an exact row without having read the history page.
                    ...(parentRevision === undefined ? {} : {
                        parentRevision: Math.max(previous.history.parentRevision ?? 0, parentRevision),
                    }),
                };
                const history = sameStrictJsonValue(previous.history, candidateHistory) ? previous.history : candidateHistory;
                const candidateAttention = mergeInvocationAttention(previous.attention, factsById, invocations);
                const attention = sameStrictJsonValue(previous.attention, candidateAttention) ? previous.attention : candidateAttention;
                if (merged.openedReadMetadataById === previous.openedReadMetadataById && factsById === previous.factsById && history === previous.history && attention === previous.attention) return state;
                return {
                    ...state,
                    workflowRunInvocationsByRunId: {
                        ...state.workflowRunInvocationsByRunId,
                        [key]: reconcileInvocationObservations({ ...previous, ...merged, history, attention }, state.workflowRunsById[key]?.summary),
                    },
                };
            }),
        setWorkflowRunFirstFailedInvocation: ({ runId, scope, invocation }) =>
            set((state) => {
                const key = workflowRunStoreKey(runId, scope);
                const previous = state.workflowRunInvocationsByRunId[key] ?? EMPTY_RUN_INVOCATIONS;
                const merged = invocation === null ? previous : mergeInvocationFacts(previous, [invocation]);
                const { factsById } = merged;
                const firstFailedId = invocation?.id ?? null;
                if (merged.openedReadMetadataById === previous.openedReadMetadataById && factsById === previous.factsById && firstFailedId === previous.firstFailedId) return state;
                return {
                    ...state,
                    workflowRunInvocationsByRunId: {
                        ...state.workflowRunInvocationsByRunId,
                        [key]: reconcileInvocationObservations({ ...previous, ...merged, firstFailedId }, state.workflowRunsById[key]?.summary),
                    },
                };
            }),
    };
}
