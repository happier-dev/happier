import * as React from 'react';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as ids } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';
import { DaemonBrowserRecordingUnavailableReasonV1Schema } from '@happier-dev/protocol/browser/recording/v1';

import { useInPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { presentBrowserRecordingActionFailure, presentRecordingStartRefusal, presentRecordingStopOutcome } from '@/components/browser/recording/recordingActions';
import { randomUUID } from '@/platform/randomUUID';
import type { ComputerActionExecute } from '@/sync/domains/computer/computerControlClient';
import { isFinishedComputerCapture, readAnsweredComputerRecording, readComputerRecordings, type PublishedComputerRecording } from '@/sync/domains/computer/computerRecording';
import { findLast } from '@/utils/findLast';

/** The person's recorder for the shared source; the viewer's menu and capsule, and the pane's bar, read this one control. */
export type ComputerRecordingControl = Readonly<{
    /** The running recording, or null when Record is what is on offer. */
    recording: ComputerRecordingSessionV1 | null;
    /** Discovery failed; the Machine still owns whether a later Start can run. */
    failure?: ActionExecuteFailure;
    onStart: () => void;
    onStop: (recording: ComputerRecordingSessionV1) => void;
    onDiscard: () => void;
    finishedCapture?: ComputerRecordingSessionV1;
    onDiscardCapture?: () => void;
}>;

function isRunning(recording: ComputerRecordingSessionV1): boolean {
    return recording.status === 'starting' || recording.status === 'recording' || recording.status === 'stopping';
}

function readRecording(result: ActionExecuteResult): ComputerRecordingSessionV1 | null {
    return result.ok ? readAnsweredComputerRecording(result.result) : null;
}

/** A start the Machine refused answers `{ status: 'unavailable', reason }`, the recorder's shared refusal shape. */
function readStartRefusalCode(result: ActionExecuteResult): string | null {
    if (!result.ok || !result.result || typeof result.result !== 'object') return null;
    const answer = result.result as { status?: unknown; reason?: unknown };
    if (answer.status !== 'unavailable') return null;
    return DaemonBrowserRecordingUnavailableReasonV1Schema.safeParse(answer.reason).data?.code ?? null;
}

/**
 * The shared recorder saves Session media to its original target. A standalone capture is retained
 * by the Machine for the admitted person to review and attach separately.
 */
export function useSessionComputerRecording(input: Readonly<{
    machineId: string;
    serverId: string | null;
    /** The shared source; null while nothing is shared. */
    sourceId: string | null;
    enabled: boolean;
    execute?: ComputerActionExecute;
    /** The recording Voice last started. */
    published?: PublishedComputerRecording | null;
}> & (Readonly<{ sessionId: string; capture?: never }> | Readonly<{ capture: true; sessionId?: never }>)): ComputerRecordingControl | null {
    const { sessionId, machineId, sourceId, published } = input;
    const mounted = useMountedActionExecution(input.execute ? null : input.serverId, { retainInvocation: true });
    const approvalReview = useInPlaceApprovalReview(mounted.approval);
    // The executor is re-derived on the approval lifecycle; a run in flight must keep its signal through that.
    const execute = React.useRef<ComputerActionExecute>(input.execute ?? mounted.execute);
    execute.current = input.execute ?? mounted.execute;
    const active = input.enabled && sourceId !== null && (input.execute !== undefined || mounted.ready);
    const [owned, setOwned] = React.useState<Readonly<{
        sourceId: string; recording: ComputerRecordingSessionV1 | null;
        finishedCapture?: ComputerRecordingSessionV1; failure?: ActionExecuteFailure;
    }> | null>(null);
    const startPending = React.useRef(false);
    const requestScope = React.useRef<AbortController | null>(null);

    React.useEffect(() => {
        if (!active || !sourceId) return undefined;
        const controller = new AbortController();
        requestScope.current = controller;
        startPending.current = false;
        const retainFailure = (value: unknown) => {
            const failure = readActionFailureEnvelope(value);
            if (controller.signal.aborted || !failure) return;
            setOwned(current => ({ ...(current?.sourceId === sourceId ? current : { sourceId, recording: null }), failure }));
        };
        // One read per shared source: a recording started before this viewer opened stays stoppable.
        void execute.current(ids.list, { machineId, sourceId }, {
            signal: controller.signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId },
        }).then((result) => {
            if (controller.signal.aborted) return;
            if (!result.ok) { retainFailure(result); return; }
            if (!Array.isArray(result.result)) return;
            const recordings = readComputerRecordings(result.result);
            const finishedCapture = findLast(recordings, isFinishedComputerCapture);
            // A slower list never replaces what this viewer just started: the read can predate the start.
            setOwned(current => current?.sourceId === sourceId && (current.recording || current.finishedCapture) ? current
                : { sourceId, recording: recordings.find(isRunning) ?? null, ...(finishedCapture ? { finishedCapture } : {}) });
        }, retainFailure);
        return () => {
            controller.abort();
            if (requestScope.current === controller) requestScope.current = null;
        };
    }, [active, machineId, sessionId, sourceId]);

    const reopenApproval = approvalReview.reopen;
    const onStart = React.useCallback(async () => {
        const signal = requestScope.current?.signal;
        if (!sourceId || !signal) return;
        if (startPending.current) {
            reopenApproval();
            return;
        }
        startPending.current = true;
        try {
            const result = await execute.current(ids.start, {
                machineId,
                sourceId,
                ...(sessionId === undefined ? { destination: { kind: 'capture' } } : { mediaTarget: { sessionId, messageLocalId: randomUUID() } }),
            }, { signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId } });
            if (signal.aborted) return;
            const recording = readRecording(result);
            const refusal = recording ? null : readStartRefusalCode(result);
            if (recording) setOwned(current => ({ ...(current?.sourceId === sourceId ? current : {}), sourceId, recording }));
            else if (refusal) presentRecordingStartRefusal(refusal);
            else presentBrowserRecordingActionFailure('start', result);
        } catch (error) {
            if (!signal.aborted) presentBrowserRecordingActionFailure('start', error);
        } finally {
            startPending.current = false;
        }
    }, [machineId, reopenApproval, sessionId, sourceId]);

    const applyRecording = React.useCallback((sourceId: string, recording: ComputerRecordingSessionV1) => setOwned(current => {
        const previous = current?.sourceId === sourceId ? current : null;
        const { recordingId } = recording;
        // An older clip can be told again when the call that recorded it ends; the newest one stays on offer.
        const isNewest = !previous?.finishedCapture || previous.finishedCapture.startedAtMs <= recording.startedAtMs;
        const finishedCapture = isFinishedComputerCapture(recording) && isNewest ? recording :
            previous?.finishedCapture?.recordingId === recordingId ? undefined : previous?.finishedCapture;
        return { sourceId, recording: isRunning(recording) ? recording :
            previous?.recording?.recordingId === recordingId ? null : previous?.recording ?? null,
            ...(finishedCapture ? { finishedCapture } : {}) };
    }), []);

    const settle = React.useCallback(async (
        actionId: typeof ids.stop | typeof ids.cancel | typeof ids.discard,
        recordingId: string,
        failure: 'stop' | 'discard',
    ) => {
        const signal = requestScope.current?.signal;
        if (!sourceId || !signal) return;
        try {
            const result = await execute.current(actionId, { machineId, sourceId, recordingId },
                { signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId } });
            if (signal.aborted) return;
            const recording = readRecording(result);
            if (recording) applyRecording(sourceId, recording);
            if (!result.ok) presentBrowserRecordingActionFailure(failure, result);
            else if (failure === 'stop') presentRecordingStopOutcome(result.result);
            else if (!recording || recording.status === 'failed') presentBrowserRecordingActionFailure(failure);
        } catch (error) {
            if (!signal.aborted) presentBrowserRecordingActionFailure(failure, error);
        }
    }, [applyRecording, machineId, sessionId, sourceId]);

    const recording = owned?.sourceId === sourceId ? owned.recording : null;
    const finishedCapture = owned?.sourceId === sourceId ? owned.finishedCapture : undefined;
    const finishedCaptureId = finishedCapture?.recordingId;
    const failure = owned?.sourceId === sourceId ? owned.failure : undefined;
    const onStop = React.useCallback((target: ComputerRecordingSessionV1) => {
        void settle(ids.stop, target.recordingId, 'stop');
    }, [settle]);
    const recordingId = recording?.recordingId ?? null;
    const onDiscard = React.useCallback(() => {
        if (recordingId) void settle(ids.cancel, recordingId, 'discard');
    }, [recordingId, settle]);
    const onDiscardCapture = React.useCallback(() => {
        if (finishedCaptureId) void settle(ids.discard, finishedCaptureId, 'discard');
    }, [finishedCaptureId, settle]);
    const start = React.useCallback(() => { void onStart(); }, [onStart]);

    // Only an answer that arrives while this source is on screen is news; the list read on opening covers earlier ones.
    const shownSource = active ? sourceId : null;
    const seen = React.useRef<Readonly<{ sourceId: string | null; published: typeof published }>>({ sourceId: null, published: null });
    React.useEffect(() => {
        const previous = seen.current;
        seen.current = { sourceId: shownSource, published };
        if (previous.sourceId !== shownSource || previous.published === published || !published
            || published.recording.sourceId !== shownSource || published.recording.machineId !== machineId) return;
        applyRecording(shownSource, published.recording);
    }, [applyRecording, machineId, published, shownSource]);

    // The Machine ends a timed recording itself; Stop at that moment only joins it and answers with the clip.
    const endsAt = recordingId !== null && published?.recording.recordingId === recordingId ? published.endsAt : undefined;
    React.useEffect(() => {
        if (!active || recordingId === null || endsAt === undefined) return undefined;
        const remainingMs = Math.max(0, endsAt - performance.now());
        // Past the longest delay a client timer can hold, the person's own Stop answers with the clip.
        if (remainingMs > 2_147_483_647) return undefined;
        const timer = setTimeout(() => { void settle(ids.stop, recordingId, 'stop'); }, remainingMs);
        return () => clearTimeout(timer);
    }, [active, endsAt, recordingId, settle]);

    return React.useMemo(
        () => (active ? { recording, ...(failure ? { failure } : {}), onStart: start, onStop, onDiscard,
            ...(finishedCapture ? { finishedCapture, onDiscardCapture } : {}) } : null),
        [active, failure, finishedCapture, onDiscard, onDiscardCapture, onStop, recording, start],
    );
}
