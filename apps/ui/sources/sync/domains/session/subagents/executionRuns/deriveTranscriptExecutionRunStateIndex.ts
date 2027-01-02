import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { ExecutionRunLaunchOriginSchema, type ExecutionRunLaunchOrigin } from '@happier-dev/protocol/execution/runs/index';
import { isSideQuestionTranscriptCallId, SIDE_QUESTION_TRANSCRIPT_META_KEY, SideQuestionTranscriptRefV1Schema } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { isExecutionRunDraftLaunchOriginV1 } from '@happier-dev/protocol/execution/runs/startRequest';
import type { BackendTargetRefV1 } from '@happier-dev/protocol/backends/targets/backendTargetRef';

import { resolveToolTranscriptSidechainId } from '@/components/tools/shell/views/resolveToolTranscriptSidechainId';
import { sortTranscriptMessagesOldestFirst, type Message, type ToolCall } from "@happier-dev/session-core/messages";
import { readExecutionRunIdFromToolPayload } from '@/sync/domains/session/participants/deriveExecutionRunPollingRefreshKey';

import { readToolCallFinishedAtMs, readToolCallStartedAtMs } from '../toolCallActivityTimestamps';
import type { SessionSubagentStatus } from '../types';
import { deriveTranscriptExecutionRunStatus } from './executionRunSubagentStatus';
import { deriveExplicitlyStoppedExecutionRunIds } from './executionRunTranscriptSignals';

/**
 * What the transcript alone knows about each execution run.
 *
 * Kept apart from the roster projection (`deriveExecutionRunSubagents`) so the liveness ordering
 * there stays readable: this module reads tool calls, that one merges the result with live registry
 * state and decides the status a person sees.
 */
export type TranscriptExecutionRunState = {
    runId: string;
    status: SessionSubagentStatus;
    displayLabel?: string;
    toolMessageRouteId?: string;
    toolId?: string;
    sidechainId?: string;
    backendTarget?: BackendTargetRefV1 | null;
    backendId?: string | null;
    intent?: string | null;
    promoted?: boolean;
    askerAccountId?: string;
    question?: string;
    permissionMode?: string | null;
    retentionPolicy?: string | null;
    runClass?: string | null;
    ioMode?: string | null;
    launchOrigin?: ExecutionRunLaunchOrigin | null;
    startedAtMs?: number;
    updatedAtMs?: number;
    finishedAtMs?: number;
};

export function readOptionalString(record: Record<string, unknown>, key: string): string | null {
    const value = record[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readBackendTargetRef(value: unknown): BackendTargetRefV1 | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (record.kind === 'builtInAgent' && typeof record.agentId === 'string' && record.agentId.trim().length > 0) {
        return { kind: 'builtInAgent', agentId: record.agentId.trim() };
    }
    if (record.kind === 'configuredAcpBackend' && typeof record.backendId === 'string' && record.backendId.trim().length > 0) {
        return { kind: 'configuredAcpBackend', backendId: record.backendId.trim() };
    }
    return null;
}

function readLaunchOrigin(value: unknown): ExecutionRunLaunchOrigin | null {
    const parsed = createStoredReadSchema(ExecutionRunLaunchOriginSchema).safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** The attached Run's initial task is carried by its Session Agent's tool call. */
export function readSessionAgentRunLaunchTask(tool: ToolCall): Readonly<{
    sourceSessionId: string;
    instructions: string;
}> | null {
    if (tool.name !== 'SubAgentRun' || !tool.input || typeof tool.input !== 'object'
        || !('launchOrigin' in tool.input) || !('instructions' in tool.input)) return null;
    const origin = readLaunchOrigin(tool.input.launchOrigin);
    const instructions = tool.input.instructions;
    if (origin?.kind !== 'session' || isExecutionRunDraftLaunchOriginV1(origin)
        || typeof instructions !== 'string' || !instructions.trim()) return null;
    return { sourceSessionId: origin.sessionId, instructions };
}

/** The name a Run was started with. */
function readDisplayTitle(record: Record<string, unknown>): string | null {
    const display = record.display;
    return display && typeof display === 'object' ? readOptionalString(display as Record<string, unknown>, 'title') : null;
}

/** Per-call facts only: previous observations and legacy backend fallback belong to the index. */
export function readTranscriptExecutionRunToolFields(tool: ToolCall) {
    const inputRecord = tool.input && typeof tool.input === 'object'
        ? (tool.input as Record<string, unknown>)
        : {};
    const resultRecord = tool.result && typeof tool.result === 'object' && !Array.isArray(tool.result)
        ? (tool.result as Record<string, unknown>)
        : {};
    return {
        runId: readExecutionRunIdFromToolPayload(tool),
        displayLabel: readDisplayTitle(inputRecord) ?? readDisplayTitle(resultRecord),
        sidechainId: resolveToolTranscriptSidechainId({ tool, normalizedToolName: 'SubAgentRun' }),
        backendTarget: readBackendTargetRef(inputRecord.backendTarget) ?? readBackendTargetRef(resultRecord.backendTarget),
        backendId: readOptionalString(inputRecord, 'backendId') ?? readOptionalString(resultRecord, 'backendId'),
        promoted: isPromotedTranscriptExecutionRun(tool),
        intent: readOptionalString(inputRecord, 'intent') ?? readOptionalString(resultRecord, 'intent'),
        permissionMode: readOptionalString(inputRecord, 'permissionMode') ?? readOptionalString(resultRecord, 'permissionMode'),
        retentionPolicy: readOptionalString(inputRecord, 'retentionPolicy') ?? readOptionalString(resultRecord, 'retentionPolicy'),
        runClass: readOptionalString(inputRecord, 'runClass') ?? readOptionalString(resultRecord, 'runClass'),
        ioMode: readOptionalString(inputRecord, 'ioMode') ?? readOptionalString(resultRecord, 'ioMode'),
        launchOrigin: readLaunchOrigin(inputRecord.launchOrigin) ?? readLaunchOrigin(resultRecord.launchOrigin),
    };
}

export function resolveTranscriptBackendLabel(state: TranscriptExecutionRunState): string | null {
    if (state.backendTarget?.kind === 'builtInAgent') return state.backendTarget.agentId;
    if (state.backendTarget?.kind === 'configuredAcpBackend') return state.backendTarget.backendId;
    return state.backendId ?? null;
}

export function* readTranscriptSideQuestionRefs(sidechains?: ReadonlyMap<string, readonly Readonly<{ meta?: unknown }>[]>) {
    for (const [sidechainId, rows] of sidechains ?? []) {
        if (!isSideQuestionTranscriptCallId(sidechainId)) continue;
        for (const row of rows) {
            if (!row.meta || typeof row.meta !== 'object' || !(SIDE_QUESTION_TRANSCRIPT_META_KEY in row.meta)) continue;
            const ref = SideQuestionTranscriptRefV1Schema.safeParse(row.meta[SIDE_QUESTION_TRANSCRIPT_META_KEY]);
            if (!ref.success) continue;
            yield { ...ref.data, sidechainId };
            break;
        }
    }
}

/** A promotion is monotonic across transcript observations. */
function isPromotedTranscriptExecutionRun(tool: ToolCall): boolean {
    return tool.name === 'SubAgentRun' && (
        (tool.input as { promoted?: unknown } | null)?.promoted === true
        || (tool.result as { promoted?: unknown } | null)?.promoted === true
    );
}

export function readPromotedTranscriptExecutionRunId(tool: ToolCall): string | null {
    return isPromotedTranscriptExecutionRun(tool) ? readExecutionRunIdFromToolPayload(tool) : null;
}

export function deriveTranscriptExecutionRunStateIndex(
    messages: readonly Message[],
    sidechains?: ReadonlyMap<string, readonly Readonly<{ meta?: unknown }>[]>,
): Readonly<{
    byRunId: Map<string, TranscriptExecutionRunState>;
    explicitlyStoppedRunIds: ReadonlySet<string>;
    orderedMessages: readonly Message[];
}> {
    const byRunId = new Map<string, TranscriptExecutionRunState>();
    const orderedMessages = sortTranscriptMessagesOldestFirst(messages);
    const explicitlyStoppedRunIds = deriveExplicitlyStoppedExecutionRunIds(messages);

    for (const ref of readTranscriptSideQuestionRefs(sidechains)) {
        byRunId.set(ref.runId, { ...ref, intent: 'side_question', status: 'unknown' });
    }

    for (const message of orderedMessages) {
        if (!message || message.kind !== 'tool-call') continue;
        const toolMessage = message;
        if (toolMessage.tool?.name !== 'SubAgentRun') continue;

        const fields = readTranscriptExecutionRunToolFields(toolMessage.tool);
        const runId = fields.runId;
        if (!runId) continue;
        const status = deriveTranscriptExecutionRunStatus(toolMessage.tool);
        const current = byRunId.get(runId);
        const sidechainId = fields.sidechainId ?? current?.sidechainId;
        const displayLabel = fields.displayLabel ?? current?.displayLabel;
        const backendId = fields.backendId ?? current?.backendId ?? null;

        const nextStatus =
            status === 'unknown' && current?.status === 'running'
                ? 'running'
                : status;
        byRunId.set(runId, {
            runId,
            status: explicitlyStoppedRunIds.has(runId) ? 'cancelled' : nextStatus,
            displayLabel: displayLabel ?? undefined,
            toolMessageRouteId: message.id,
            toolId: typeof toolMessage.tool.id === 'string' ? toolMessage.tool.id.trim() : current?.toolId,
            sidechainId: sidechainId ?? undefined,
            backendTarget: fields.backendTarget ?? current?.backendTarget
                ?? (backendId ? { kind: 'builtInAgent', agentId: backendId } : null),
            backendId,
            intent: fields.intent ?? current?.intent ?? null,
            ...(fields.promoted || current?.promoted ? { promoted: true } : {}),
            askerAccountId: current?.askerAccountId,
            question: current?.question,
            permissionMode: fields.permissionMode ?? current?.permissionMode ?? null,
            retentionPolicy: fields.retentionPolicy ?? current?.retentionPolicy ?? null,
            runClass: fields.runClass ?? current?.runClass ?? null,
            ioMode: fields.ioMode ?? current?.ioMode ?? null,
            launchOrigin: fields.launchOrigin ?? current?.launchOrigin ?? null,
            startedAtMs: current?.startedAtMs ?? readToolCallStartedAtMs(toolMessage) ?? undefined,
            updatedAtMs: typeof toolMessage.createdAt === 'number' ? toolMessage.createdAt : current?.updatedAtMs,
            finishedAtMs: nextStatus === 'running' ? undefined : readToolCallFinishedAtMs(toolMessage) ?? current?.finishedAtMs,
        });
    }

    return {
        byRunId,
        explicitlyStoppedRunIds,
        orderedMessages,
    };
}

export function findTranscriptExecutionRunState(
    messages: readonly Message[],
    runId: string,
): TranscriptExecutionRunState | null {
    const normalizedRunId = runId.trim();
    if (!normalizedRunId) return null;
    const { byRunId } = deriveTranscriptExecutionRunStateIndex(messages);
    return byRunId.get(normalizedRunId) ?? null;
}
