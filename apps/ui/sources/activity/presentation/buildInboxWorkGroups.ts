import { classifyInboxSessionCandidate, readInboxSessionTopRequest, readInboxStepRun, type InboxSessionAttentionEntry, type InboxSessionPresentation, type InboxStepRun } from '@/activity/presentation/buildInboxSessionPresentation';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { isWorkflowInvocationInAttentionV1, workflowRunPresentedFailureAt } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { readApprovalArtifactAutomationOrigin, type ListedOpenApproval } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { rankPendingRequest, type PendingOccurrenceOrder } from './rankPendingOccurrences';
import { compareInboxNeedsYouRanks, inboxNeedsYouGroupOf } from '@/components/inbox/inboxItemSelection';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { triageEntryRowKey, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { shallow } from 'zustand/shallow';
import { areSessionAppearanceColorsEqual } from '@/sync/domains/session/organization/appearanceColor';
import { normalizeSessionAddress, sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { resolveApprovalHomeServerId } from '@/components/approvals/approvalHomeServerId';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/**
 * FIN's session↔PR link read projection (`sessionPullRequestLink`, FIN PLAN U10 / 08 §5A), as this
 * Inbox consumes it. State and observation time come from the qualified Channel binding.
 */
export type InboxPullRequestLink = Readonly<{
    sessionId?: string;
    serverId?: string | null;
    number: number;
    title?: string | null;
    url: string;
    state?: 'open' | 'merged' | 'closed' | 'unknown';
    observedAt?: number;
}>;

/** What a held Run's named step needs from the person; a review hold is the Run's `heldStep`. */
export type InboxHeldStepNeed = 'review' | 'approval' | 'child_session_permission';

/**
 * The step a Run waits on, read from its own summary: the list host's review hold, otherwise the first
 * Writer step last observed waiting for approval. A step with no authored name is never guessed.
 */
function readHeldStep(summary: WorkflowRunRow['summary']): Readonly<{ label: string; laneLabel: string | null; need: InboxHeldStepNeed }> | null {
    const held = summary?.heldStep;
    if (held) return { label: held.label, laneLabel: held.laneLabel ?? null,
        need: held.kind === 'child_session_permission' ? held.kind : 'review' };
    const waiting = summary?.stepProgress?.destinations?.filter(destination =>
        destination.observation?.lifecycle === 'waiting_for_approval' && destination.name) ?? [];
    // An Agent step can wait on a question, so only the other kinds are called an approval, and they are named first.
    const approval = waiting.find(destination => destination.observation?.blockKind !== 'step');
    const label = (approval ?? waiting[0])?.name;
    return label ? { label, laneLabel: null, need: approval ? 'approval' : 'review' } : null;
}

/** The Run needs only what its own step Sessions ask, and at least as many of them ask as steps wait: those are the entries. */
export function isWorkflowRunAskedByItsSteps(summary: WorkflowRunRow['summary'] | undefined, askingStepSessions: number): boolean {
    if (!summary || summary.failureUnseen || summary.state === 'interrupted' || summary.heldCount) return false;
    const waiting = (summary.stepProgress?.destinations ?? []).flatMap(({ observation }) =>
        observation && isWorkflowInvocationInAttentionV1(observation) ? [observation] : []);
    return waiting.length > 0 && waiting.length <= askingStepSessions
        && waiting.every(({ lifecycle, blockKind }) => lifecycle === 'waiting_for_approval' && blockKind === 'step');
}

/** The Runs of one Home that have an Inbox row of their own. */
export type InboxListedRuns = Readonly<{ serverId: string | null; runIds: readonly string[] }>;

/** A step's unread result is told by its Run while that Run has a row; the list and the count both ask this. */
export function isStepResultToldByRun(step: InboxStepRun | null, listedRuns: readonly InboxListedRuns[]): boolean {
    return step !== null && !step.asks && listedRuns.some(({ serverId, runIds }) => serverId !== null
        && runIds.includes(step.runId) && areServerProfileIdentifiersEquivalent(step.serverId, serverId));
}

/**
 * The presentation without a row for each unread step result that a Run row of these groups stands for. Those
 * Sessions stay targets of "Mark all as read": whoever clears the Run's row has read what it stood for.
 */
export function withoutStepResultsToldByRuns(presentation: InboxSessionPresentation, workGroups: readonly InboxWorkGroup[],
    homes: Readonly<{ workflowServerId: string | null; automationServerId: string | null }>): InboxSessionPresentation {
    const workflowRunIds: string[] = [];
    const automationRunIds: string[] = [];
    for (const group of workGroups) for (const item of group.items) {
        if (item.kind === 'workflow_run') workflowRunIds.push(item.runId);
        else if (item.kind === 'automation_run') automationRunIds.push(item.row.id);
    }
    const listedRuns = [{ serverId: homes.workflowServerId, runIds: workflowRunIds }, { serverId: homes.automationServerId, runIds: automationRunIds }];
    const readySessions = presentation.readySessions.filter(candidate => !isStepResultToldByRun(
        readInboxStepRun(candidate, candidate.address?.serverId ?? candidate.serverId), listedRuns));
    return readySessions.length === presentation.readySessions.length ? presentation : { ...presentation, readySessions };
}

export type InboxTaskReturn = Readonly<{
    serverId: string;
    issue: TriageEntryRefV1;
    task: TriageEntryRefV1;
    title: string;
    /** Present for shared Tasks, even when the owner has no display name. */
    owner?: string | null;
    /** The Session that brought it back. */
    worker: string;
    /** What it says it did. */
    report?: string;
    /** The job it belongs to, when this person can see that job. */
    job?: string;
    at?: number;
    needsReview: boolean;
    /** What the review asks for is the merge of its pull request, not an Accept. */
    merges?: true;
}>;
export type InboxTaskReturnsWorkItem = Readonly<{
    kind: 'task_return';
    key: string;
    serverId: string;
    returns: readonly [InboxTaskReturn, ...InboxTaskReturn[]];
    /** Undefined for Updates, null for a review with no known waiting time. */
    reviewAt: number | null | undefined;
}>;

export type InboxWorkItem =
    | InboxTaskReturnsWorkItem
    /** A session that needs the person (permission, question, failure, …); `foldedUnderRunId` for a step session. */
    | Readonly<{ kind: 'session'; key: string; entry: InboxSessionAttentionEntry; foldedUnderRunId: string | null; failureRepresentedByRunKey?: string; failureSeenInRun?: true;
        /** The Run has no row of its own: this Session's request is all it needs. */ standsForRun?: true }>
    /** A workflow run in 03's attention window (a hold, an approval, an interrupted run). */
    | Readonly<{ kind: 'workflow_run'; key: string; runId: string; row: WorkflowRunRow;
        heldStepLabel: string | null; heldStepLaneLabel: string | null; heldStepNeed: InboxHeldStepNeed | null }>
    /** A worker whose machine went offline while its turn was in flight. */
    | Readonly<{ kind: 'stalled'; key: string; session: Session }>
    /** A session with a retained PR link, waiting for the person to land and settle it. */
    | Readonly<{ kind: 'landing'; key: string; session: SessionPresentationRecord; link: InboxPullRequestLink }>
    /** A session the person snoozed until `remindAt`; it stays in place, quietly. */
    | Readonly<{ kind: 'snoozed'; key: string; session: Session; remindAt: number }>
    | Readonly<{ kind: 'automation_run'; key: string; row: WorkflowRunRow }>
    | Readonly<{ kind: 'approval'; key: string; artifact: DecryptedArtifact; approval: InboxApprovalListing }>;

/** What grouping and Inbox rows read of an open request: its Artifact header and source. */
export type InboxApprovalListing = Pick<ListedOpenApproval, 'artifact' | 'source'>;

export type InboxWorkGroupRoot =
    | Readonly<{ kind: 'lead'; serverId: string | null; sessionId: string; session: SessionPresentationRecord | null }>
    | Readonly<{ kind: 'run'; runId: string; row: WorkflowRunRow }>
    | Readonly<{ kind: 'automation'; automationId: string; serverId: string; runId: string }>
    | Readonly<{ kind: 'other' }>;

export type InboxWorkGroup = Readonly<{
    key: string;
    root: InboxWorkGroupRoot;
    items: readonly InboxWorkItem[];
}>;

export type InboxWorkGroupsInput = Readonly<{
    order?: PendingOccurrenceOrder;
    accountServerId?: string | null;
    /** Needs-you and failed session entries from the canonical classifier, in Activity priority order. */
    sessionEntries: readonly InboxSessionAttentionEntry[];
    /** 03's attention window, in server order. */
    workflowRuns: readonly WorkflowRunRow[];
    /** The attention window's Home; unknown scope cannot identify a Session origin or fold a step. */
    workflowServerId?: string | null;
    /** Automation attention-window rows and open approval Artifacts from this Account. */
    automationRuns: readonly WorkflowRunRow[];
    automationServerId: string | null;
    /** Already-loaded Run bodies can retain a read receipt after the Run leaves attention. */
    retainedStepRuns?: Readonly<{ scope: ServerAccountScope; rows: readonly WorkflowRunRow[] }>;
    /** Listed from header facts; a row presents (and reads) its own body. */
    openApprovals: readonly InboxApprovalListing[];
    stalledSessions: readonly Session[];
    landings: readonly Readonly<{ session: SessionPresentationRecord; link: InboxPullRequestLink }>[];
    taskReturns?: readonly InboxTaskReturn[];
    snoozed: readonly Readonly<{ session: Session; remindAt: number }>[];
    /**
     * Store lookup used to walk `manager`; an unknown id stops the walk. A candidate's Home is passed so a
     * Session known only to a background Home's list projection resolves there; a manager lives in its
     * report's Home. No Home means the lookup's own default scope.
     */
    resolveSession: (sessionId: string, serverId?: string | null) => SessionPresentationRecord | null | undefined;
    /** The Run in a step Session's launch origin. */
    resolveOriginRunId: (entry: InboxSessionAttentionEntry) => string | null;
}>;

const ITEM_RANK: Readonly<Record<InboxWorkItem['kind'], number>> = {
    session: 1,
    workflow_run: 0,
    automation_run: 0,
    approval: 0,
    stalled: 2,
    landing: 3,
    task_return: 3,
    snoozed: 4,
};

function normalizeId(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}

function qualifiedSessionKey(sessionId: string, serverId: string | null | undefined): string {
    return sessionAddressKey({ serverId: serverId ?? '', sessionId });
}

function hasReports(session: SessionPresentationRecord | null | undefined): boolean {
    return (session?.managedSessions?.total ?? 0) > 0;
}

/**
 * The work root of a session: the top of its `manager` chain, or the session itself when it leads
 * others, or null for a loose session. The walk visits each id once, so a transiently cyclic store
 * (an edge seen before its reparent landed) cannot loop, and an unreadable lead stops it there.
 * `serverId` is the Home of `sessionId`; the whole chain is read from that Home.
 */
export function resolveInboxWorkRoot(
    sessionId: string,
    resolveSession: InboxWorkGroupsInput['resolveSession'],
    serverId?: string | null,
): string | null {
    const start = resolveSession(sessionId, serverId) ?? null;
    let parent = normalizeId(readSessionManagerSessionIdV1(start));
    if (!parent) return hasReports(start) ? sessionId : null;
    const visited = new Set<string>([sessionId]);
    let current = sessionId;
    while (parent && !visited.has(parent)) {
        visited.add(parent);
        current = parent;
        parent = normalizeId(readSessionManagerSessionIdV1(resolveSession(current, serverId)));
    }
    return current;
}

function readPresentedRunFailureAt(row: WorkflowRunRow): number | null {
    const failureAt = row.summary && workflowRunPresentedFailureAt(row.summary);
    if (failureAt) return Date.parse(failureAt);
    return row.automation?.state === 'failed' ? row.automation.finishedAt : null;
}

function hasPendingRequest(entry: InboxSessionAttentionEntry): boolean {
    return entry.pendingPermissions.length > 0
        || entry.pendingUserActions.length > 0
        || entry.candidate.personalAttention.reasons.some(reason => reason === 'permission_required' || reason === 'user_action_required');
}

export function isInboxSessionFailureWithoutRequest(entry: InboxSessionAttentionEntry): boolean {
    return entry.candidate.personalAttention.reasons.includes('failed') && !hasPendingRequest(entry);
}

/**
 * The Inbox grouped by the work each item belongs to (ORC R-10, §3.8; lab `inbox-I1`).
 *
 * - A session under a lead, or a lead itself, groups under the lead's work root.
 * - A workflow run groups under the work root of its origin session, else under itself.
 * - A step Session's request groups under its Workflow Run when the attention window lists it. A Run that
 *   needs nothing else has no row of its own.
 * - A step failure that the Run already represents stays available as an item under that Run.
 * - Automation runs and their V2-origin approvals share an Automation root; other approvals go
 *   to "Other sessions", always last.
 *
 * It decides no attention: every item arrives already classified by its owner.
 */
export function buildInboxWorkGroups(input: InboxWorkGroupsInput, previous?: readonly InboxWorkGroup[]): readonly InboxWorkGroup[] {
    const groups = new Map<string, { root: InboxWorkGroupRoot; items: InboxWorkItem[] }>();
    const other: InboxWorkItem[] = [];
    const workflowRunsById = new Map(input.workflowRuns.map(row => [row.id, row]));
    const automationRunsById = new Map(input.automationRuns.flatMap(row =>
        row.automation ? [[row.automation.id, row] as const] : []));
    const retainedScope = input.retainedStepRuns?.scope;
    const retainedRunsById = new Map(input.retainedStepRuns?.rows.map(row => [row.id, row]));
    const stepsByRunKey = new Map<string, InboxWorkItem[]>();
    // One row per Session. A reminder puts its live attention aside until it comes back.
    const listedSessionKeys = new Set<string>();
    const snoozedSessionKeys = new Set(input.snoozed.map(({ session }) => qualifiedSessionKey(session.id, session.serverId)));
    const sessionCache = new Map<string, SessionPresentationRecord | null>();
    const workRootCache = new Map<string, string | null>();

    const lookupSession = (sessionId: string, serverId?: string | null): SessionPresentationRecord | null => {
        const cacheKey = `${serverId === undefined ? '\u0001' : (serverId ?? '')}\u0000${sessionId}`;
        if (sessionCache.has(cacheKey)) return sessionCache.get(cacheKey) ?? null;
        const resolved = input.resolveSession(sessionId, serverId) ?? null;
        sessionCache.set(cacheKey, resolved);
        return resolved;
    };

    const resolveWorkRootMemo = (sessionId: string, serverId?: string | null): string | null => {
        const serverPrefix = `${serverId === undefined ? '\u0001' : (serverId ?? '')}\u0000`;
        const rootKey = `${serverPrefix}${sessionId}`;
        if (workRootCache.has(rootKey)) return workRootCache.get(rootKey) ?? null;
        const start = lookupSession(sessionId, serverId);
        let parent = normalizeId(readSessionManagerSessionIdV1(start));
        if (!parent) {
            const root = hasReports(start) ? sessionId : null;
            workRootCache.set(rootKey, root);
            return root;
        }
        const visited = new Set<string>([sessionId]);
        const chain: string[] = [sessionId];
        let current = sessionId;
        let resolvedRoot: string | null = null;
        let hitCycle = false;
        while (parent) {
            if (visited.has(parent)) {
                hitCycle = true;
                break;
            }
            const cachedParentRoot = workRootCache.get(`${serverPrefix}${parent}`);
            if (cachedParentRoot !== undefined && cachedParentRoot !== null) {
                resolvedRoot = cachedParentRoot;
                break;
            }
            visited.add(parent);
            chain.push(parent);
            current = parent;
            parent = normalizeId(readSessionManagerSessionIdV1(lookupSession(current, serverId)));
        }
        const finalRoot = resolvedRoot ?? current;
        if (!hitCycle) {
            for (const member of chain) workRootCache.set(`${serverPrefix}${member}`, finalRoot);
        }
        return finalRoot;
    };

    const leadGroup = (rootSessionId: string, serverId?: string | null) => {
        const fallbackSession = serverId == null ? lookupSession(rootSessionId) : null;
        const home = serverId ?? fallbackSession?.serverId ?? null;
        const key = `lead:${qualifiedSessionKey(rootSessionId, home)}`;
        let group = groups.get(key);
        if (!group) {
            const session = serverId == null && home === (fallbackSession?.serverId ?? null)
                ? fallbackSession
                : lookupSession(rootSessionId, home);
            group = { root: { kind: 'lead', serverId: home, sessionId: rootSessionId, session }, items: [] };
            groups.set(key, group);
        }
        return group.items;
    };
    const placeSession = (sessionId: string, serverId: string | null | undefined, item: InboxWorkItem) => {
        const root = resolveWorkRootMemo(sessionId, serverId);
        (root ? leadGroup(root, serverId) : other).push(item);
    };
    const automationGroup = (serverId: string, automationId: string, runId: string) => {
        const key = `automation:${serverId}:${automationId}`;
        let group = groups.get(key);
        if (!group) {
            group = { root: { kind: 'automation', automationId, serverId, runId }, items: [] };
            groups.set(key, group);
        }
        return group.items;
    };

    for (const entry of input.sessionEntries) {
        const serverId = entry.candidate.address?.serverId ?? entry.candidate.serverId;
        const sessionKey = qualifiedSessionKey(entry.candidate.sessionId, serverId);
        if (snoozedSessionKeys.has(sessionKey)) continue;
        listedSessionKeys.add(sessionKey);
        const originRunId = normalizeId(input.resolveOriginRunId(entry));
        const { candidate } = entry;
        const key = `session:${serverId ?? ''}:${candidate.sessionId}`;
        const item = { kind: 'session' as const, key, entry, foldedUnderRunId: null };
        if (originRunId) {
            const workflow = input.workflowServerId && areServerProfileIdentifiersEquivalent(serverId, input.workflowServerId)
                ? workflowRunsById.get(originRunId) : undefined;
            const automation = input.automationServerId && areServerProfileIdentifiersEquivalent(serverId, input.automationServerId)
                ? automationRunsById.get(originRunId) : undefined;
            const retained = retainedScope && areServerProfileIdentifiersEquivalent(serverId, retainedScope.serverId)
                ? retainedRunsById.get(originRunId) : undefined;
            const summary = retained?.summary;
            const seenRun = summary && summary.ownerAccountId === retainedScope?.accountId
                && !summary.failureUnseen && summary.attentionSeenFailureAt !== null ? retained : undefined;
            const run = seenRun ?? automation ?? workflow;
            const isFailure = isInboxSessionFailureWithoutRequest(entry);
            const runFailureAt = run && isFailure ? readPresentedRunFailureAt(run) : null;
            const turn = candidate.presentationSource?.lifecycle ?? candidate.session;
            const failedAt = turn.latestTurnStatusObservedAt ?? turn.updatedAt;
            const belongsToRunFailure = runFailureAt !== null && failedAt <= runFailureAt;
            if (belongsToRunFailure && seenRun) {
                placeSession(candidate.sessionId, serverId, { ...item, failureSeenInRun: true });
                continue;
            }
            const failureRepresentedByRunKey = belongsToRunFailure
                ? (automation ? `automation-run:${originRunId}` : `run:${originRunId}`) : undefined;
            const groupRunKey = failureRepresentedByRunKey ?? (workflow && !isFailure ? `run:${originRunId}` : undefined);
            if (groupRunKey) {
                const steps = stepsByRunKey.get(groupRunKey) ?? [];
                steps.push({ ...item, foldedUnderRunId: originRunId,
                    ...(failureRepresentedByRunKey ? { failureRepresentedByRunKey } : {}) });
                stepsByRunKey.set(groupRunKey, steps);
                continue;
            }
        }
        placeSession(candidate.sessionId, serverId, item);
    }

    for (const row of input.workflowRuns) {
        const held = readHeldStep(row.summary);
        const key = `run:${row.id}`;
        const steps = stepsByRunKey.get(key) ?? [];
        const asking = steps.filter(item => item.kind === 'session' && hasPendingRequest(item.entry));
        const runItems: InboxWorkItem[] = isWorkflowRunAskedByItsSteps(row.summary, asking.length)
            ? steps.map(item => item === asking[0] && item.kind === 'session' ? { ...item, standsForRun: true } : item) : [
            { kind: 'workflow_run', key, runId: row.id, row,
                heldStepLabel: held?.label ?? null, heldStepLaneLabel: held?.laneLabel ?? null, heldStepNeed: held?.need ?? null },
            ...steps,
        ];
        const origin = row.summary?.origin;
        const originSessionId = normalizeId(origin?.kind === 'direct' ? origin.originSessionId : null);
        const root = originSessionId && input.workflowServerId
            ? resolveWorkRootMemo(originSessionId, input.workflowServerId) : null;
        if (root) {
            leadGroup(root, input.workflowServerId).push(...runItems);
            continue;
        }
        groups.set(key, { root: { kind: 'run', runId: row.id, row }, items: runItems });
    }

    for (const row of input.automationRuns) {
        const run = row.automation;
        if (!run || !input.automationServerId) continue;
        const key = `automation-run:${run.id}`;
        automationGroup(input.automationServerId, run.automationId, run.id).push(
            { kind: 'automation_run', key, row }, ...(stepsByRunKey.get(key) ?? []),
        );
    }

    for (const entry of input.openApprovals) {
        const { artifact } = entry;
        const automation = readApprovalArtifactAutomationOrigin(artifact);
        const key = artifact.sourceServerId ? `approval:${JSON.stringify([artifact.sourceServerId, artifact.id])}` : `approval:${artifact.id}`;
        const item: InboxWorkItem = { kind: 'approval', key, artifact, approval: entry };
        // The writer's header list fact (verified against the body when read); the origin Home is the header's.
        const serverId = typeof entry.source.serverId === 'string' ? entry.source.serverId : null;
        if (automation && serverId) {
            automationGroup(serverId, automation.automationId, automation.runId).push(item);
        } else {
            other.push(item);
        }
    }

    const placeOnce = (session: Pick<Session, 'id' | 'serverId'>, item: InboxWorkItem) => {
        const key = qualifiedSessionKey(session.id, session.serverId);
        if (listedSessionKeys.has(key)) return;
        listedSessionKeys.add(key);
        placeSession(session.id, session.serverId, item);
    };
    for (const snoozed of input.snoozed) {
        placeOnce(snoozed.session, { kind: 'snoozed', key: `snoozed:${qualifiedSessionKey(snoozed.session.id, snoozed.session.serverId)}`, ...snoozed });
    }
    for (const session of input.stalledSessions) {
        placeOnce(session, { kind: 'stalled', key: `stalled:${qualifiedSessionKey(session.id, session.serverId)}`, session });
    }
    for (const landing of input.landings) {
        placeOnce(landing.session, { kind: 'landing', key: `landing:${qualifiedSessionKey(landing.session.id, landing.session.serverId)}`, ...landing });
    }

    const returnsByIssue = new Map<string, [InboxTaskReturn, ...InboxTaskReturn[]]>();
    for (const row of input.taskReturns ?? []) {
        const key = `task-return:${JSON.stringify([row.serverId, triageEntryRowKey(row.issue)])}`;
        const returns = returnsByIssue.get(key);
        if (returns) returns.push(row);
        else returnsByIssue.set(key, [row]);
    }
    for (const [key, returns] of returnsByIssue) {
        let reviewAt: number | null | undefined;
        for (const { needsReview, at } of returns) {
            if (!needsReview) continue;
            reviewAt = at === undefined ? reviewAt ?? null : Math.min(reviewAt ?? at, at);
        }
        other.push({ kind: 'task_return', key, serverId: returns[0].serverId, returns, reviewAt });
    }

    const ordered: InboxWorkGroup[] = [];
    for (const [key, group] of groups) {
        ordered.push({ key, root: group.root, items: orderWorkItems(group.items, input.order, input.accountServerId) });
    }
    if (other.length > 0) ordered.push({ key: 'other', root: { kind: 'other' }, items: orderWorkItems(other, input.order, input.accountServerId) });
    if (!previous) return ordered;
    const oldGroups = new Map(previous.map((group) => [group.key, group]));
    const oldItems = new Map(previous.flatMap((group) => group.items.map((item) => [item.key, item] as const)));
    const retained = ordered.map((group) => {
        const items = group.items.map((item) => {
            const old = oldItems.get(item.key);
            return old && areInboxWorkItemsEqual(item, old) ? old : item;
        });
        const old = oldGroups.get(group.key);
        return old && shallow(group.root, old.root) && shallow(items, old.items) ? old : { ...group, items };
    });
    return shallow(retained, previous) ? previous : retained;
}

function areInboxWorkItemsEqual(a: InboxWorkItem, b: InboxWorkItem): boolean {
    if (a.kind === 'task_return' && b.kind === 'task_return') {
        return a.key === b.key && a.reviewAt === b.reviewAt && shallow(a.returns, b.returns);
    }
    if (a.kind !== 'session' || b.kind !== 'session') return shallow(a, b);
    if (a.foldedUnderRunId !== b.foldedUnderRunId || a.failureRepresentedByRunKey !== b.failureRepresentedByRunKey
        || a.failureSeenInRun !== b.failureSeenInRun || a.standsForRun !== b.standsForRun
        || a.entry.candidate.session !== b.entry.candidate.session) return false;
    if (!areSessionAppearanceColorsEqual(a.entry.appearanceColor, b.entry.appearanceColor)) return false;
    const candidate = a.entry.candidate;
    const oldCandidate = b.entry.candidate;
    if (candidate !== oldCandidate) {
        // Session identity is store-owned: compare only the small derived facts, never its transcript.
        const keys = Object.keys(candidate) as (keyof typeof candidate)[];
        if (keys.length !== Object.keys(oldCandidate).length || !keys.every((key) => candidate[key] === oldCandidate[key]
            || pluginJsonValuesEqual(candidate[key], oldCandidate[key]))) return false;
    }
    const sameRequests = (next: InboxSessionAttentionEntry['pendingPermissions'], old: InboxSessionAttentionEntry['pendingPermissions']) =>
        next.length === old.length && next.every((request, index) => shallow(request, old[index]));
    return sameRequests(a.entry.pendingPermissions, b.entry.pendingPermissions) && sameRequests(a.entry.pendingUserActions, b.entry.pendingUserActions);
}

function orderWorkItems(items: InboxWorkItem[], order: PendingOccurrenceOrder | undefined, accountServerId?: string | null): readonly InboxWorkItem[] {
    if (items.length <= 1) return items;
    const ranked = items
        .map((item, index) => ({
            item,
            index,
            rank: (item.kind === 'session' && hasPendingRequest(item.entry)) || (item.kind === 'task_return' && item.reviewAt !== undefined)
                ? 0 : ITEM_RANK[item.kind],
        }))
        .sort((a, b) => (a.rank - b.rank) || (a.index - b.index))
        .map(({ item }) => item);
    // Keep contextual rows in their slots. The actual requests share the flat Inbox's order.
    const slots = ranked.flatMap<{ item: InboxWorkItem; index: number; rank: Parameters<typeof compareInboxNeedsYouRanks>[0] }>((item, index) => {
        if (item.kind === 'approval') {
            const { source } = item.approval;
            const sourceHome = resolveApprovalHomeServerId(source);
            const serverId = resolveApprovalHomeServerId(source, item.artifact.sourceServerId ?? accountServerId);
            const session = normalizeSessionAddress(sourceHome, source.sessionId);
            return [{ item, index, rank: { kind: 'approval' as const, group: 'approval' as const,
                createdAt: item.artifact.createdAt, requestId: item.artifact.id,
                serverId, sessionId: session?.sessionId ?? '' } }];
        }
        if (item.kind === 'task_return' && item.reviewAt !== undefined) {
            return [{ item, index, rank: { kind: 'other', group: 'decision', createdAt: item.reviewAt,
                requestId: item.key, serverId: item.serverId, sessionId: '' } }];
        }
        if (item.kind !== 'session') return [];
        const request = readInboxSessionTopRequest(item.entry);
        if (!request) return [];
        const { candidate } = item.entry;
        const { type, view } = classifyInboxSessionCandidate(candidate, request.questionV1?.type);
        const group = type && view ? inboxNeedsYouGroupOf({ type, view, source: { kind: 'session' } }) : null;
        return [{ item, index, rank: { ...rankPendingRequest(request), group,
            serverId: candidate.address?.serverId ?? candidate.serverId ?? '', sessionId: candidate.sessionId } }];
    });
    const ordered = [...slots].sort((a, b) => compareInboxNeedsYouRanks(a.rank, b.rank, order));
    slots.forEach(({ index }, position) => { ranked[index] = ordered[position]!.item; });
    return ranked;
}
