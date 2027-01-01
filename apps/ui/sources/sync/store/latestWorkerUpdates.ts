import type { Message } from '@happier-dev/session-core/messages';
import { compareTranscriptMessagesOldestFirst } from '@happier-dev/session-core/messages';
import type { WorkerDirectionOccurrenceV1, WorkerQuietFactsV1, WorkerUpdateHeadlineFactsV1, WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { resolveTranscriptWorkflowRunReference } from '@/components/sessions/transcript/references/transcriptWorkflowRunReference';

export type LatestWorkerUpdate = Readonly<WorkerUpdateHeadlineFactsV1 & { messageId: string; createdAt: number; quietV1?: WorkerQuietFactsV1 }>;
export type TranscriptWorkflowRunStarts = ReadonlyMap<string, string>;
export type LatestWorkerUpdates = Readonly<{
    /** The latest nonempty delivered headline across worker kinds, in transcript order. */
    latestMessage: Readonly<{ messageId: string }> | null;
    /** Run id to the completed start tool message in this Session. Notice arrivals never change it. */
    workflowRunStarts?: TranscriptWorkflowRunStarts;
    reportedDirections?: ReadonlySet<string>;
} & Partial<Record<WorkerUpdateV1['workerKind'], Readonly<Record<string, LatestWorkerUpdate>>>>>;

export const EMPTY_LATEST_WORKER_UPDATES: LatestWorkerUpdates = Object.freeze({ latestMessage: null });

function readUpdateEvent(message: Message | undefined) {
    return message?.kind === 'agent-event' && message.event.type === 'worker-update' ? message.event : null;
}

export function workerDirectionReportKey(leadSessionId: string, workerSessionId: string, occurrence: WorkerDirectionOccurrenceV1): string {
    return occurrence.kind === 'steer'
        ? JSON.stringify([leadSessionId, workerSessionId, occurrence.kind, occurrence.localId])
        : JSON.stringify([leadSessionId, workerSessionId, occurrence.kind, occurrence.requestId, occurrence.turnId ?? null, occurrence.createdAt]);
}

function readReportedDirection(message: Message, update: WorkerUpdateV1, followInputLocalId?: string): string | null {
    if (update.workerKind !== 'session' || !update.directionReport || !followInputLocalId) return null;
    // Home supplies this metadata for the active publisher's durable external observations.
    const provenance = message.transcriptObservationProvenance;
    if (provenance?.kind !== 'non_dependent' || provenance.source !== 'external') return null;
    return workerDirectionReportKey(update.directionReport.leadSessionId, update.workerId, update.directionReport.occurrence);
}

function readStartedRun(message: Message | null | undefined): string | null {
    if (message?.kind !== 'tool-call') return null;
    const { name, state, input, result } = message.tool;
    return resolveTranscriptWorkflowRunReference({ toolName: name, state, input, result })?.runId ?? null;
}

export function readTranscriptWorkflowRunStarts(messages: Iterable<Message>): TranscriptWorkflowRunStarts | undefined {
    let starts: Map<string, string> | undefined;
    for (const message of messages) {
        const runId = readStartedRun(message);
        if (runId !== null && !starts?.has(runId)) (starts ??= new Map()).set(runId, message.id);
    }
    return starts;
}

function projectUpdate(message: Message, update: WorkerUpdateV1): LatestWorkerUpdate {
    // Spread preserves the discriminated worker kind/outcome relationship without retaining bodies.
    const { result: _result, deliverables: _deliverables, truncated: _truncated, transcriptPointer: _pointer,
        runtimeIssueV1: _issue, engine: _engine, canInspect: _inspect, v: _version, ...facts } = update;
    if (facts.workerKind !== 'session') return { messageId: message.id, createdAt: message.createdAt, ...facts };
    const { directionReport: _directionReport, ...sessionFacts } = facts;
    return { messageId: message.id, createdAt: message.createdAt, ...sessionFacts };
}

/** The same latest-message rule for stored transcripts and supplied read-only slices. */
export function buildLatestWorkerUpdates(messages: readonly Message[]): LatestWorkerUpdates {
    const latest = new Map<WorkerUpdateV1['workerKind'], Map<string, Message>>();
    let latestMessage: Message | null = null;
    let reportedDirections: Set<string> | undefined;
    for (const message of messages) {
        const event = readUpdateEvent(message);
        if (!event) continue;
        const { update, followInputLocalId } = event;
        const reportedDirection = readReportedDirection(message, update, followInputLocalId);
        if (reportedDirection) (reportedDirections ??= new Set()).add(reportedDirection);
        if (update.headline.trim() && (!latestMessage || compareTranscriptMessagesOldestFirst(latestMessage, message) < 0)) latestMessage = message;
        let workers = latest.get(update.workerKind);
        if (!workers) latest.set(update.workerKind, workers = new Map());
        const before = workers.get(update.workerId);
        if (!before || compareTranscriptMessagesOldestFirst(before, message) < 0) workers.set(update.workerId, message);
    }
    const workflowRunStarts = readTranscriptWorkflowRunStarts(messages);
    if (latest.size === 0 && !workflowRunStarts) return EMPTY_LATEST_WORKER_UPDATES;
    return { latestMessage: latestMessage ? { messageId: latestMessage.id } : null, workflowRunStarts, reportedDirections, ...Object.fromEntries([...latest].map(([kind, workers]) => [kind,
        Object.fromEntries([...workers].map(([id, message]) => [id, projectUpdate(message, readUpdateEvent(message)!.update)])),
    ])) };
}

/**
 * Ordinary arrivals inspect changed rows only. Native events retain their source identity/content;
 * the transcript replacement owner starts an empty projection when history is replaced or removed.
 */
export function applyLatestWorkerUpdateChanges(input: Readonly<{
    previous: LatestWorkerUpdates | undefined;
    messages: Readonly<Record<string, Message>>;
    changed: readonly Message[];
    previousById?: ReadonlyMap<string, Message | undefined>;
}>): LatestWorkerUpdates {
    if (!input.previous) return buildLatestWorkerUpdates(Object.values(input.messages));
    let projected = input.previous;
    let reportedDirections: Set<string> | undefined;
    for (const message of input.changed) {
        if (message.kind === 'tool-call') {
            const before = readStartedRun(input.previousById?.get(message.id));
            const after = readStartedRun(message);
            if (before !== after) {
                if (before !== null && projected.workflowRunStarts?.get(before) === message.id) {
                    // The committed receipt changed (for example, in a replaced tool-result projection).
                    projected = { ...projected, workflowRunStarts: readTranscriptWorkflowRunStarts(Object.values(input.messages)) };
                } else if (after !== null && !projected.workflowRunStarts?.has(after)) {
                    const starts = new Map(projected.workflowRunStarts);
                    starts.set(after, message.id);
                    projected = { ...projected, workflowRunStarts: starts };
                }
            }
        }
        const event = readUpdateEvent(message);
        if (!event) continue;
        const { update, followInputLocalId } = event;
        const reportedDirection = readReportedDirection(message, update, followInputLocalId);
        if (reportedDirection && !(reportedDirections ?? projected.reportedDirections)?.has(reportedDirection)) {
            (reportedDirections ??= new Set(projected.reportedDirections)).add(reportedDirection);
        }
        const latestMessage = projected.latestMessage ? input.messages[projected.latestMessage.messageId] : undefined;
        if (update.headline.trim() && (!latestMessage || compareTranscriptMessagesOldestFirst(latestMessage, message) < 0)
            && projected.latestMessage?.messageId !== message.id) projected = { ...projected, latestMessage: { messageId: message.id } };
        const current = projected[update.workerKind]?.[update.workerId];
        const currentMessage = current ? input.messages[current.messageId] : undefined;
        if (currentMessage && currentMessage.id !== message.id
            && compareTranscriptMessagesOldestFirst(currentMessage, message) >= 0) continue;
        if (current?.messageId === message.id && current.headline === update.headline
            && current.ownerState === update.ownerState && current.wake === update.wake) continue;
        projected = { ...projected, [update.workerKind]: {
            ...projected[update.workerKind], [update.workerId]: projectUpdate(message, update),
        } };
    }
    return reportedDirections ? { ...projected, reportedDirections } : projected;
}
