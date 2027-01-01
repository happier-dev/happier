import { ExecutionRunStatusSchema, isExecutionRunActive, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';

import type { Message } from "@happier-dev/session-core/messages";
import { isExecutionRunAddressableRecipient } from '@/sync/domains/executionRuns/isExecutionRunAddressableRecipient';
import { readExecutionRunLimitedAnswer } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';

import type { SessionSubagent, SessionSubagentActiveExecutionRunState, SessionSubagentStatus } from '../types';
import {
    deriveTranscriptExecutionRunStateIndex,
    resolveTranscriptBackendLabel,
    type TranscriptExecutionRunState,
} from './deriveTranscriptExecutionRunStateIndex';
import { isTerminalSubagentStatus, mapExecutionRunStatusToSubagentStatus } from './executionRunSubagentStatus';
import {
    extractExecutionRunIdsFromAgentText,
    looksLikeExecutionRunStartText,
} from './executionRunTranscriptSignals';

/** What the Run list says about one Run. The live fields are required; the rest only a full list answer carries. */
type ListedExecutionRun = SessionSubagentActiveExecutionRunState
    & Partial<Pick<ExecutionRunPublicState, 'launchOrigin' | 'display' | 'backendTarget' | 'startedAtMs' | 'finishedAtMs' | 'sidechainId' | 'inputTurns' | 'error'
        | 'resultRecipientSessionId' | 'resultOutstanding' | 'resultReturnedAt' | 'resultHostMachineId'>>;

/** A Run whose calls are not in the loaded transcript is described by the list that names it. */
function readListedExecutionRunState(run: ListedExecutionRun): TranscriptExecutionRunState {
    const status = ExecutionRunStatusSchema.safeParse(run.status);
    return {
        runId: run.runId,
        status: status.success ? mapExecutionRunStatusToSubagentStatus(status.data) : 'unknown',
        displayLabel: run.display?.title,
        intent: run.intent,
        promoted: run.promoted,
        runClass: run.runClass,
        backendTarget: run.backendTarget?.kind === 'builtInAgent' || run.backendTarget?.kind === 'configuredAcpBackend' ? run.backendTarget : null,
        launchOrigin: run.launchOrigin ?? null,
        startedAtMs: run.startedAtMs,
        finishedAtMs: run.finishedAtMs,
    };
}

/**
 * Projects execution runs into the shared roster model.
 *
 * The transcript half lives in `deriveTranscriptExecutionRunStateIndex`; this module owns only the
 * merge with live registry state and the resulting `SessionSubagent`. Splitting them is what keeps
 * the liveness ordering below readable — it is the single place run status is decided.
 */
export function deriveExecutionRunSubagents(params: Readonly<{
    messages: readonly Message[];
    /** Listed Runs, including those whose current state has no transcript entry. */
    activeExecutionRuns?: readonly ListedExecutionRun[];
    /** Nobody could list the Runs: a start without a stored end says nothing about work going on now. */
    runListUnanswered?: boolean;
}>): readonly SessionSubagent[] {
    const { byRunId, explicitlyStoppedRunIds, orderedMessages } = deriveTranscriptExecutionRunStateIndex(params.messages);

    const runningFromAgentText = new Set<string>();
    for (const message of orderedMessages) {
        if (!message || message.kind !== 'agent-text') continue;
        const text = typeof (message as any).text === 'string' ? String((message as any).text).trim() : '';
        if (!text || !looksLikeExecutionRunStartText(text)) continue;
        for (const runId of extractExecutionRunIdsFromAgentText(text)) {
            if (byRunId.has(runId) && !explicitlyStoppedRunIds.has(runId)) runningFromAgentText.add(runId);
        }
    }

    const runningFromExternal = new Map<string, ListedExecutionRun>();
    const finishedRuns = new Map<string, ListedExecutionRun>();
    for (const run of params.activeExecutionRuns ?? []) {
        if (!run || typeof run !== 'object') continue;
        const runId = typeof run.runId === 'string' ? run.runId.trim() : '';
        const status = typeof run.status === 'string' ? run.status.trim().toLowerCase() : '';
        if (!runId) continue;
        if (status !== 'running') {
            finishedRuns.set(runId, run);
        } else runningFromExternal.set(runId, run);
    }

    const allRunIds = new Set<string>([
        ...byRunId.keys(),
        ...runningFromAgentText.values(),
        ...runningFromExternal.keys(),
        ...finishedRuns.keys(),
    ]);

    const roster: SessionSubagent[] = [];
    for (const runId of allRunIds) {
        const liveRun = runningFromExternal.get(runId);
        const listedRun = liveRun ?? finishedRuns.get(runId);
        const recorded = byRunId.get(runId);
        // The list outranks a call the transcript still shows open: it says how the Run ended.
        const listed = listedRun ? readListedExecutionRunState(listedRun) : undefined;
        const transcriptState = listed && recorded && !liveRun && !isTerminalSubagentStatus(recorded.status)
            ? { ...recorded, status: listed.status, finishedAtMs: listed.finishedAtMs }
            : recorded ?? listed;
        const intent = transcriptState?.intent ?? liveRun?.intent ?? null;
        if (intent === 'side_question' && !(transcriptState?.promoted || liveRun?.promoted)) continue;
        // A running registry row can follow a recorded stop when the same Run resumes.
        // Without that live row, a stop or another terminal transcript fact outranks prose.
        const hasTerminalTranscriptEvidence = transcriptState ? isTerminalSubagentStatus(transcriptState.status) : false;
        const isLive =
            runningFromExternal.has(runId)
            || (runningFromAgentText.has(runId) && !hasTerminalTranscriptEvidence);
        const effectiveStatus: SessionSubagentStatus =
            isLive ? 'running'
                : explicitlyStoppedRunIds.has(runId) ? 'cancelled'
                : transcriptState?.status ?? 'unknown';
        // What the Run is for, never its id: the id is plumbing, and it reaches recipient chips and cards.
        const displayTitle = transcriptState?.displayLabel ?? resolveExecutionRunTitle({ intent });
        const sidechainId = transcriptState?.sidechainId ?? listedRun?.sidechainId;
        const canOpen = Boolean(transcriptState?.sidechainId);
        const canSend = isExecutionRunAddressableRecipient({
            status: effectiveStatus,
            intent,
            runClass: transcriptState?.runClass ?? null,
        });
        const backendLabel = transcriptState ? resolveTranscriptBackendLabel(transcriptState) : null;

        const outputLimit = listedRun ? readExecutionRunLimitedAnswer(listedRun) : undefined;
        const executionRunFailure = effectiveStatus === 'failed' && listedRun?.status === 'failed' ? listedRun.error : undefined;
        roster.push({
            id: `execution_run:${runId}`,
            kind: 'execution_run',
            ...(outputLimit ? { outputLimit } : {}),
            ...(executionRunFailure ? { executionRunFailure } : {}),
            status: effectiveStatus,
            isActive: isExecutionRunActive({
                status: effectiveStatus,
                runClass: runningFromExternal.get(runId)?.runClass ?? transcriptState?.runClass,
                turnInFlight: liveRun ? liveRun.turnInFlight : params.runListUnanswered ? false : undefined,
            }),
            ...(liveRun?.waitingFor ? { waitingFor: liveRun.waitingFor } : {}),
            display: {
                title: displayTitle,
                ...(transcriptState?.intent ? { subtitle: transcriptState.intent } : {}),
                ...(backendLabel ? { providerLabel: backendLabel } : {}),
            },
            transcript: {
                ...(sidechainId ? { sidechainId } : {}),
                ...(transcriptState?.toolMessageRouteId ? { toolMessageRouteId: transcriptState.toolMessageRouteId } : {}),
                ...(transcriptState?.toolId ? { toolId: transcriptState.toolId } : {}),
            },
            runRef: {
                runId,
                ...(listedRun?.resultRecipientSessionId ? {
                    resultRecipientSessionId: listedRun.resultRecipientSessionId,
                    resultOutstanding: listedRun.resultOutstanding,
                    resultReturnedAt: listedRun.resultReturnedAt,
                    resultHostMachineId: listedRun.resultHostMachineId,
                } : {}),
                ...(transcriptState?.launchOrigin ? { launchOrigin: transcriptState.launchOrigin } : {}),
                ...(backendLabel ? { backendId: backendLabel } : {}),
                ...(transcriptState?.intent ? { intent: transcriptState.intent } : {}),
                ...(transcriptState?.runClass ? { runClass: transcriptState.runClass } : {}),
                ...(transcriptState?.ioMode ? { ioMode: transcriptState.ioMode } : {}),
            },
            recipient: canSend
                ? {
                    kind: 'execution_run',
                    runId,
                    ...(transcriptState?.displayLabel ? { label: transcriptState.displayLabel } : {}),
                }
                : null,
            capabilities: {
                canOpen,
                canSend,
                canStop: effectiveStatus === 'running',
                canLaunchChild: false,
                canDelete: false,
                canOpenAdvancedRun: true,
            },
            timestamps: {
                ...(transcriptState?.startedAtMs ? { startedAtMs: transcriptState.startedAtMs } : {}),
                ...(transcriptState?.updatedAtMs ? { updatedAtMs: transcriptState.updatedAtMs } : {}),
                ...(transcriptState?.finishedAtMs ? { finishedAtMs: transcriptState.finishedAtMs } : {}),
            },
        });
    }
    return roster;
}
