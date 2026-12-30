import { readWorkflowTurnProvenance } from '@/sync/domains/session/input/readWorkflowTurnProvenance';
import type { Message } from '@happier-dev/session-core/messages';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { ChatListItem } from '@/components/sessions/chatListItems';
import type { TranscriptTurn, TranscriptTurnContent } from './buildTranscriptTurns';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { TranscriptWorkflowRunStarts } from '@/sync/store/latestWorkerUpdates';

/** A named start in this slice owns its Run's place. Updates remain in the message store. */
export function isWorkflowRunNoticeRepresentedByStart(
    message: Message | undefined,
    starts: TranscriptWorkflowRunStarts | undefined,
    messagesById: Readonly<Record<string, Message>>,
): boolean {
    if (!starts || message?.kind !== 'agent-event' || message.event.type !== 'worker-update'
        || message.event.update.workerKind !== 'workflow_run') return false;
    const startId = starts.get(message.event.update.workerId);
    return startId !== undefined && messagesById[startId] !== undefined;
}

export type WorkflowTranscriptTurnItem = {
    kind: 'turn';
    id: string;
    turn: TranscriptTurn;
    toolStepsMessageId?: string;
    /** Original linear rows, retained verbatim when quiet evidence does not admit a fold. */
    linearItems?: readonly ChatListItem[];
    /** Present on the one folded row of a run that continued this session through its origin input (05 §5.2). */
    workflowRun?: WorkflowOriginRunFold;
};

export type WorkflowOriginRunFold = Readonly<{ runId: string; turnCount: number }>;

export { readWorkflowTurnProvenance };

/** Use the canonical turn builder's membership in linear mode too, never regroup across fork boundaries. */
export function groupWorkflowTranscriptTurns(
    items: readonly ChatListItem[],
    turns: readonly TranscriptTurn[],
    getMessageById: (id: string) => Message | null,
): Array<ChatListItem | WorkflowTranscriptTurnItem> {
    const visibleMessageIds = new Set(items.flatMap((item) => item.kind === 'message' ? [item.messageId] : []));
    const byMessageId = new Map<string, TranscriptTurn>();
    for (const turn of turns) {
        if (!turn.userMessageId || !visibleMessageIds.has(turn.userMessageId) || !readWorkflowTurnProvenance(getMessageById(turn.userMessageId))) continue;
        byMessageId.set(turn.userMessageId, turn);
        for (const content of turn.content) {
            for (const id of content.kind === 'message' ? [content.messageId] : content.toolMessageIds) {
                byMessageId.set(id, turn);
            }
        }
    }
    const emitted = new Map<string, ChatListItem[]>();
    const output: Array<ChatListItem | WorkflowTranscriptTurnItem> = [];
    for (const item of items) {
        const turn = item.kind === 'message' ? byMessageId.get(item.messageId)
            : item.kind === 'tool-calls-group' ? byMessageId.get(item.toolMessageIds[0] ?? '') : undefined;
        if (!turn) { output.push(item); continue; }
        const linearItems = emitted.get(turn.id);
        if (linearItems) { linearItems.push(item); continue; }
        const span = [item];
        emitted.set(turn.id, span);
        output.push({ kind: 'turn', id: turn.id, turn, linearItems: span });
    }
    return output;
}

/**
 * Which loaded messages a workflow wrote into this session through its origin input (U8, ORC O1).
 *
 * The context-only `workflow_step` input has no user message: the host commits one step-input event
 * (its local id is derived from the exact invocation) and stamps `workflowInvocation` on the turn it
 * begins. A prompt-delivered workflow turn (a user message carrying `workflow_invocation`
 * provenance, read by `readWorkflowTurnProvenance`) keeps its own per-turn presentation and is not
 * claimed here. This is the transcript's one provenance reader for both.
 */
export type WorkflowOriginRunMembership = Readonly<{
    byMessageId: ReadonlyMap<string, Readonly<{ runId: string; role: 'input' | 'turn' }>>;
    turnCountByRunId: ReadonlyMap<string, number>;
    /** Runs that wrote no turn here, fired from a turn end (U9) or composed by a Review this Session started: their fold follows this message. */
    zeroTurnRunIdsAfterMessageId: ReadonlyMap<string, readonly string[]>;
}>;

/** The turn end of this Session that fired a trigger Run; a Run of another Session never qualifies. */
function readFiringTurnId(run: WorkflowRunSummaryV1, sessionId: string): string | null {
    const cause = run.origin.kind === 'automation' ? run.origin.cause : undefined;
    if (cause?.kind !== 'trigger' || cause.triggerKind !== 'sessionLifecycle') return null;
    const evidence = cause.evidence;
    return 'sourceTurnId' in evidence && evidence.sourceSessionId === sessionId ? evidence.sourceTurnId ?? null : null;
}

function deriveStepInputLocalId(invocation: Readonly<{ runId: string; invocationRecordId: string }>): string | null {
    try {
        return deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', ...invocation });
    } catch {
        return null;
    }
}

function upperBoundNumber(sorted: readonly number[], value: number): number | undefined {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (sorted[mid]! <= value) low = mid + 1;
        else high = mid;
    }
    return low < sorted.length ? sorted[low] : undefined;
}

type WorkflowTurnRange = Readonly<{ runId: string; from: number; to: number; order: number }>;

function findMatchingRange(
    sortedRanges: readonly WorkflowTurnRange[],
    disjoint: boolean,
    seq: number,
): WorkflowTurnRange | undefined {
    const count = sortedRanges.length;
    if (count === 0) return undefined;
    // Upper bound for from <= seq: find first index with from > seq, then step back 1.
    let low = 0;
    let high = count;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (sortedRanges[mid]!.from <= seq) low = mid + 1;
        else high = mid;
    }
    const candidateIndex = low - 1;
    if (candidateIndex < 0) return undefined;
    if (disjoint) {
        const candidate = sortedRanges[candidateIndex]!;
        return seq <= candidate.to ? candidate : undefined;
    }
    let best: WorkflowTurnRange | undefined;
    for (let i = candidateIndex; i >= 0; i -= 1) {
        const candidate = sortedRanges[i]!;
        if (seq <= candidate.to && (!best || candidate.order < best.order)) {
            best = candidate;
        }
    }
    return best;
}

function mergeClosedIntervals(ranges: Iterable<Readonly<{ from: number; to: number }>>): Array<{ from: number; to: number }> {
    const sorted = Array.from(ranges, (range) => ({ from: range.from, to: range.to }))
        .sort((left, right) => left.from - right.from || left.to - right.to);
    const merged: Array<{ from: number; to: number }> = [];
    for (const range of sorted) {
        const prev = merged[merged.length - 1];
        if (!prev || range.from > prev.to) {
            merged.push(range);
        } else if (range.to > prev.to) {
            prev.to = range.to;
        }
    }
    return merged;
}

function isSeqInMergedIntervals(merged: readonly Readonly<{ from: number; to: number }>[], seq: number): boolean {
    if (merged.length === 0) return false;
    let low = 0;
    let high = merged.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (merged[mid]!.from <= seq) low = mid + 1;
        else high = mid;
    }
    const idx = low - 1;
    return idx >= 0 && seq <= merged[idx]!.to;
}

/** A composed Review this Session started: its Workflow Run and the Session position at round start. */
export type SessionComposedReviewRun = Readonly<{ runId: string; sourceSessionSeq: number }>;

export function readWorkflowOriginRunMembership(params: Readonly<{
    sessionId: string;
    sessionTurns: readonly SessionTurnV1[] | null | undefined;
    messageIdsOldestFirst: readonly string[];
    getMessageById: (id: string) => Message | null;
    /** A fork's ancestor rows count seq in another session; only this session's rows are matched. */
    isOwnMessage?: (id: string) => boolean;
    /** This Session's origin Runs, read by the one Account Run row owner; only turn-end firings are placed. */
    triggerRuns?: readonly WorkflowRunSummaryV1[];
    /** Composed Reviews this Session started, from the Review owner's source-Session association. */
    reviewRuns?: readonly SessionComposedReviewRun[];
}>): WorkflowOriginRunMembership | null {
    const reviewRuns = params.reviewRuns ?? [];
    if (!params.sessionTurns && reviewRuns.length === 0) return null;
    const turns = params.sessionTurns ?? [];
    const firings = (params.triggerRuns ?? []).flatMap((run) => {
        const turnId = readFiringTurnId(run, params.sessionId);
        return turnId === null ? [] : [{ runId: run.id, turnId, createdAt: run.createdAt }];
    });
    if (!turns.some((turn) => turn.workflowInvocation) && firings.length === 0 && reviewRuns.length === 0) return null;
    const starts = turns.flatMap((turn) => turn.transcriptAnchors?.startSeqInclusive ?? []).sort((left, right) => left - right);
    const ranges: WorkflowTurnRange[] = [];
    const inputs = new Map<string, string>();
    const invocationsByRun = new Map<string, Set<string>>();
    const turnById = firings.length > 0 ? new Map<string, SessionTurnV1>() : null;
    for (const turn of turns) {
        if (turnById && !turnById.has(turn.turnId)) {
            turnById.set(turn.turnId, turn);
        }
        const invocation = turn.workflowInvocation;
        if (!invocation) continue;
        const localId = deriveStepInputLocalId(invocation);
        if (localId) inputs.set(localId, invocation.runId);
        const from = turn.transcriptAnchors?.startSeqInclusive;
        if (from === undefined) continue;
        const next = upperBoundNumber(starts, from);
        const to = turn.transcriptAnchors?.endSeqInclusive ?? (next === undefined ? Number.POSITIVE_INFINITY : next - 1);
        ranges.push({ runId: invocation.runId, from, to, order: ranges.length });
        const ids = invocationsByRun.get(invocation.runId) ?? new Set<string>();
        ids.add(invocation.invocationRecordId);
        invocationsByRun.set(invocation.runId, ids);
    }
    const sortedRanges = ranges.length > 1
        ? [...ranges].sort((left, right) => left.from - right.from || left.order - right.order)
        : ranges;
    let rangesDisjoint = true;
    for (let i = 1; i < sortedRanges.length; i += 1) {
        if (sortedRanges[i - 1]!.to >= sortedRanges[i]!.from) {
            rangesDisjoint = false;
            break;
        }
    }
    const candidates = new Map<string, Readonly<{ runId: string; role: 'input' | 'turn'; seq: number | undefined }>>();
    const promptDelivered = new Set<WorkflowTurnRange>();
    const collectOwnSeqMessages = firings.length > 0 || reviewRuns.length > 0;
    const ownSeqMessages: Array<Readonly<{ id: string; seq: number }>> = [];
    let ownSeqMonotonic = true;
    let lastOwnSeq = Number.NEGATIVE_INFINITY;
    for (const id of params.messageIdsOldestFirst) {
        if (params.isOwnMessage && !params.isOwnMessage(id)) continue;
        const message = params.getMessageById(id);
        if (!message) continue;
        const seq = message.seq;
        if (collectOwnSeqMessages && seq !== undefined) {
            if (seq < lastOwnSeq) ownSeqMonotonic = false;
            lastOwnSeq = seq;
            ownSeqMessages.push({ id, seq });
        }
        const inputRunId = message.localId ? inputs.get(message.localId) : undefined;
        if (inputRunId && message.kind === 'agent-event') {
            candidates.set(id, { runId: inputRunId, role: 'input', seq });
            continue;
        }
        if (seq === undefined) continue;
        const range = findMatchingRange(sortedRanges, rangesDisjoint, seq);
        if (!range) continue;
        // A turn that a user message began is a prompt-delivered (or person) turn, never origin input.
        if (message.kind === 'user-text') promptDelivered.add(range);
        candidates.set(id, { runId: range.runId, role: 'turn', seq });
    }
    const mergedPromptDelivered = promptDelivered.size > 0 ? mergeClosedIntervals(promptDelivered) : null;
    const byMessageId = new Map<string, Readonly<{ runId: string; role: 'input' | 'turn' }>>();
    for (const [id, member] of candidates) {
        if (mergedPromptDelivered && member.role === 'turn' && member.seq !== undefined
            && isSeqInMergedIntervals(mergedPromptDelivered, member.seq)) continue;
        byMessageId.set(id, { runId: member.runId, role: member.role });
    }
    const turnCountByRunId = new Map<string, number>();
    for (const [runId, ids] of invocationsByRun) turnCountByRunId.set(runId, ids.size);
    // The last loaded message of this Session whose seq lies in [from, to].
    const lastOwnMessageIn = (from: number, to: number): string | undefined => {
        if (ownSeqMonotonic) {
            let low = 0;
            let high = ownSeqMessages.length;
            while (low < high) {
                const mid = (low + high) >>> 1;
                if (ownSeqMessages[mid]!.seq <= to) low = mid + 1;
                else high = mid;
            }
            const idx = low - 1;
            return idx >= 0 && ownSeqMessages[idx]!.seq >= from ? ownSeqMessages[idx]!.id : undefined;
        }
        for (let index = ownSeqMessages.length - 1; index >= 0; index -= 1) {
            const entry = ownSeqMessages[index]!;
            if (entry.seq >= from && entry.seq <= to) return entry.id;
        }
        return undefined;
    };
    const zeroTurnRunIdsAfterMessageId = new Map<string, string[]>();
    const placeZeroTurnRun = (runId: string, anchor: string | undefined) => {
        if (anchor === undefined) return;
        turnCountByRunId.set(runId, 0);
        const existing = zeroTurnRunIdsAfterMessageId.get(anchor);
        if (existing) existing.push(runId);
        else zeroTurnRunIdsAfterMessageId.set(anchor, [runId]);
    };
    // A firing whose Run wrote no turn of its own is placed after the last message of the turn end that fired it.
    if (firings.length > 0 && turnById) {
        for (const firing of [...firings].sort((left, right) => left.createdAt.localeCompare(right.createdAt))) {
            if (invocationsByRun.has(firing.runId)) continue;
            const fired = turnById.get(firing.turnId);
            const from = fired?.transcriptAnchors?.startSeqInclusive;
            if (from === undefined) continue;
            const next = upperBoundNumber(starts, from);
            const to = fired?.transcriptAnchors?.endSeqInclusive ?? (next === undefined ? Number.POSITIVE_INFINITY : next - 1);
            placeZeroTurnRun(firing.runId, lastOwnMessageIn(from, to));
        }
    }
    // A composed Review this Session started runs detached, so nothing reaches the transcript but its Run:
    // place that Run after the Session's last message when the round started. A Run that wrote a turn here
    // (this Session was one of its reviewers) already has its fold.
    for (const review of [...reviewRuns].sort((left, right) => left.sourceSessionSeq - right.sourceSessionSeq)) {
        if (invocationsByRun.has(review.runId) || turnCountByRunId.has(review.runId)) continue;
        placeZeroTurnRun(review.runId, lastOwnMessageIn(Number.NEGATIVE_INFINITY, review.sourceSessionSeq));
    }
    if (byMessageId.size === 0 && zeroTurnRunIdsAfterMessageId.size === 0) return null;
    return { byMessageId, turnCountByRunId, zeroTurnRunIdsAfterMessageId };
}

const EMPTY_ZERO_TURN_RUN_IDS: readonly string[] = Object.freeze([]);

type FoldableItem = Readonly<{ kind: string; id: string }>;
type RunFoldDraft = { item: WorkflowTranscriptTurnItem; outputIndex: number; content: TranscriptTurnContent[]; linear: ChatListItem[] };

function memberOfContent(content: TranscriptTurnContent, membership: WorkflowOriginRunMembership) {
    return membership.byMessageId.get(content.kind === 'message' ? content.messageId : content.toolMessageIds[0] ?? '');
}

function zeroTurnRunIdsAfter(ids: readonly string[], membership: WorkflowOriginRunMembership): readonly string[] {
    if (membership.zeroTurnRunIdsAfterMessageId.size === 0 || ids.length === 0) return EMPTY_ZERO_TURN_RUN_IDS;
    let out: string[] | null = null;
    for (let i = 0; i < ids.length; i += 1) {
        const matched = membership.zeroTurnRunIdsAfterMessageId.get(ids[i]!);
        if (!matched || matched.length === 0) continue;
        if (out === null) {
            if (ids.length === 1) return matched;
            out = matched.slice();
        } else {
            for (let j = 0; j < matched.length; j += 1) out.push(matched[j]!);
        }
    }
    return out ?? EMPTY_ZERO_TURN_RUN_IDS;
}

function contentMessageIds(content: TranscriptTurnContent): readonly string[] {
    return content.kind === 'message' ? [content.messageId] : content.toolMessageIds;
}

function linearItemMessageIds(item: FoldableItem): readonly string[] {
    const linear = item as ChatListItem;
    return linear.kind === 'message' ? [linear.messageId] : linear.kind === 'tool-calls-group' ? linear.toolMessageIds : [];
}

function memberOfLinearItem(item: FoldableItem, membership: WorkflowOriginRunMembership) {
    const linear = item as ChatListItem;
    if (linear.kind === 'message') return membership.byMessageId.get(linear.messageId);
    if (linear.kind === 'tool-calls-group') return membership.byMessageId.get(linear.toolMessageIds[0] ?? '');
    return undefined;
}

/**
 * One folded row per run, at the point it began; consecutive runs stay separate (05 §5.2).
 * Works on either layout: canonical turns (whose builder files origin-input rows under the previous
 * person turn, since they carry no user message) or linear rows. Items without members are kept by
 * identity. The step-input event is the run's own marker and is never shown as transcript text.
 */
export function foldWorkflowOriginRuns<T extends FoldableItem>(
    items: readonly T[],
    membership: WorkflowOriginRunMembership | null,
): Array<T | WorkflowTranscriptTurnItem> {
    if (!membership) return [...items];
    const output: Array<T | WorkflowTranscriptTurnItem> = [];
    const drafts = new Map<string, RunFoldDraft>();
    const draftFor = (runId: string): RunFoldDraft => {
        const known = drafts.get(runId);
        if (known) return known;
        const id = `workflow-run:${runId}`;
        const item: WorkflowTranscriptTurnItem = { kind: 'turn', id, turn: { id, userMessageId: null, content: [] },
            workflowRun: { runId, turnCount: membership.turnCountByRunId.get(runId) ?? 1 } };
        const draft: RunFoldDraft = { item, outputIndex: output.length, content: [], linear: [] };
        drafts.set(runId, draft);
        output.push(item);
        return draft;
    };
    for (const item of items) {
        const turnItem = item.kind === 'turn' ? item as unknown as WorkflowTranscriptTurnItem : null;
        if (turnItem && !turnItem.workflowRun && !turnItem.linearItems) {
            const turn = turnItem.turn;
            const headRunIds = turn.userMessageId === null ? EMPTY_ZERO_TURN_RUN_IDS
                : membership.zeroTurnRunIdsAfterMessageId.get(turn.userMessageId) ?? EMPTY_ZERO_TURN_RUN_IDS;
            if (headRunIds.length === 0 && !turn.content.some((content) => memberOfContent(content, membership)
                || zeroTurnRunIdsAfter(contentMessageIds(content), membership).length > 0)) { output.push(item); continue; }
            let segment: TranscriptTurnContent[] = [];
            let headEmitted = false;
            let after = 0;
            const flush = () => {
                if (!headEmitted) {
                    headEmitted = true;
                    if (turn.userMessageId !== null || segment.length > 0) {
                        output.push({ ...turnItem, turn: { id: turn.id, userMessageId: turn.userMessageId, content: segment } });
                    }
                } else if (segment.length > 0) {
                    after += 1;
                    const id = `${turn.id}:after:${after}`;
                    output.push({ ...turnItem, id, turn: { id, userMessageId: null, content: segment } });
                }
                segment = [];
            };
            if (headRunIds.length > 0) {
                flush();
                for (const runId of headRunIds) draftFor(runId);
            }
            for (const content of turn.content) {
                const member = memberOfContent(content, membership);
                if (!member) {
                    segment.push(content);
                    const zeroTurnRunIds = zeroTurnRunIdsAfter(contentMessageIds(content), membership);
                    if (zeroTurnRunIds.length > 0) {
                        flush();
                        for (const runId of zeroTurnRunIds) draftFor(runId);
                    }
                    continue;
                }
                flush();
                const draft = draftFor(member.runId);
                if (member.role === 'turn') draft.content.push(content);
            }
            flush();
            continue;
        }
        const member = turnItem ? undefined : memberOfLinearItem(item, membership);
        if (!member) {
            output.push(item);
            if (!turnItem) for (const runId of zeroTurnRunIdsAfter(linearItemMessageIds(item), membership)) draftFor(runId);
            continue;
        }
        const draft = draftFor(member.runId);
        if (member.role === 'turn') draft.linear.push(item as unknown as ChatListItem);
    }
    for (const draft of drafts.values()) {
        const index = draft.outputIndex;
        const id = draft.item.id;
        const content = draft.linear.length > 0 ? draft.linear.map(linearToContent) : draft.content;
        output[index] = { ...draft.item, turn: { id, userMessageId: null, content },
            ...(draft.linear.length > 0 ? { linearItems: draft.linear } : {}) };
    }
    return output;
}

function linearToContent(item: ChatListItem): TranscriptTurnContent {
    return item.kind === 'tool-calls-group'
        ? { kind: 'tool_calls', id: item.id, toolMessageIds: item.toolMessageIds }
        : { kind: 'message', messageId: item.kind === 'message' ? item.messageId : item.id };
}
