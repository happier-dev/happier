import * as React from 'react';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as ids } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import type { ComputerControlStatusResponseV1 } from '@happier-dev/protocol/computer/v1';
import type { ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';
import { DaemonBrowserRecordingUnavailableReasonV1Schema } from '@happier-dev/protocol/browser/recording/v1';

import { useInPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { presentBrowserRecordingActionFailure, presentRecordingStartRefusal, presentRecordingStopOutcome, usePresentAutomaticRecordingFailure } from '@/components/browser/recording/recordingActions';
import { randomUUID } from '@/platform/randomUUID';
import type { ComputerActionExecute } from '@/sync/domains/computer/computerControlClient';
import { isFinishedComputerCapture, isRunningComputerRecording, readAnsweredComputerRecording, readComputerRecordings } from '@/sync/domains/computer/computerRecording';

/** The person's recorder for the shared source; the viewer's menu and capsule, and the pane's bar, read this one control. */
export type ComputerRecordingControl = Readonly<{
    /** The running recording, or null when Record is what is on offer. */
    recording: ComputerRecordingSessionV1 | null;
    /** Discovery failed; the Machine still owns whether a later Start can run. */
    failure?: ActionExecuteFailure;
    onStart: () => void;
    onStop: (recording: ComputerRecordingSessionV1) => void;
    onDiscard: () => void;
    finishedCaptures?: readonly ComputerRecordingSessionV1[];
    onDiscardCapture?: (recordingId: string) => void;
}>;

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
    reported?: ComputerControlStatusResponseV1['recording'];
    automaticFailure?: ComputerControlStatusResponseV1['recordingFailure'];
    execute?: ComputerActionExecute;
    /** The recording Voice last heard of, and how it hears what the person does to one here. */
    published?: ComputerRecordingSessionV1 | null;
    publish?: (recording: ComputerRecordingSessionV1) => void;
}> & (Readonly<{ sessionId: string; capture?: never }> | Readonly<{ capture: true; sessionId?: never }>)): ComputerRecordingControl | null {
    const { sessionId, machineId, sourceId, published, publish } = input;
    const mounted = useMountedActionExecution(input.execute ? null : input.serverId, { retainInvocation: true });
    const approvalReview = useInPlaceApprovalReview(mounted.approval);
    // The executor is re-derived on the approval lifecycle; a run in flight must keep its signal through that.
    const execute = React.useRef<ComputerActionExecute>(input.execute ?? mounted.execute);
    execute.current = input.execute ?? mounted.execute;
    const ready = input.enabled && (input.execute !== undefined || mounted.ready);
    const active = ready && sourceId !== null;
    const review = ready && input.capture === true;
    const reportedId = input.reported?.recordingId;
    const reportedStatus = input.reported?.status;
    const reportedClip = reportedStatus === 'finalized' || reportedStatus === 'completed' ? reportedId : undefined;
    usePresentAutomaticRecordingFailure(active ? input.automaticFailure : undefined);
    const [finishedCaptures, setFinishedCaptures] = React.useState<readonly ComputerRecordingSessionV1[]>([]);
    const reviewScope = React.useRef<AbortController | null>(null);
    const [owned, setOwned] = React.useState<Readonly<{
        sourceId: string; recording: ComputerRecordingSessionV1 | null;
        failure?: ActionExecuteFailure;
    }> | null>(null);
    const startPending = React.useRef(false);
    const requestScope = React.useRef<AbortController | null>(null);

    React.useEffect(() => {
        if (!review) return undefined;
        const controller = new AbortController();
        // Keep clip actions usable while the live source changes.
        reviewScope.current = controller;
        return () => {
            controller.abort();
            reviewScope.current = null;
        };
    }, [machineId, review]);

    React.useEffect(() => {
        if (!review) return undefined;
        const controller = new AbortController();
        void execute.current(ids.list, { machineId }, {
            signal: controller.signal, defaultSessionId: null, externalActionTarget: { kind: 'machine', machineId },
        }).then(result => {
            if (controller.signal.aborted || !result.ok) return;
            setFinishedCaptures(readComputerRecordings(result.result).filter(isFinishedComputerCapture));
        }, () => {});
        return () => controller.abort();
    }, [machineId, review, sourceId, reportedClip]);

    React.useEffect(() => {
        if (!active || !sourceId) return undefined;
        const controller = new AbortController();
        requestScope.current = controller;
        startPending.current = false;
        return () => {
            controller.abort();
            if (requestScope.current === controller) requestScope.current = null;
        };
    }, [active, sourceId, machineId, sessionId]);

    React.useEffect(() => {
        if (!active || !sourceId) return undefined;
        const controller = new AbortController();
        const retainFailure = (value: unknown) => {
            const failure = readActionFailureEnvelope(value);
            if (controller.signal.aborted || !failure) return;
            setOwned(current => ({ ...(current?.sourceId === sourceId ? current : { sourceId, recording: null }), failure }));
        };
        // Read on open and when this source's existing stream reports a recording change.
        void execute.current(ids.list, { machineId, sourceId }, {
            signal: controller.signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId },
        }).then((result) => {
            if (controller.signal.aborted) return;
            if (!result.ok) { retainFailure(result); return; }
            if (!Array.isArray(result.result)) return;
            const recordings = readComputerRecordings(result.result);
            // A slower list never replaces what this viewer just started: the read can predate the start.
            setOwned(current => !reportedStatus && current?.sourceId === sourceId && current.recording ? current
                : { sourceId, recording: recordings.find(isRunningComputerRecording) ?? null });
        }, retainFailure);
        return () => controller.abort();
    }, [active, machineId, sessionId, sourceId, reportedId, reportedStatus]);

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
            if (recording) {
                setOwned(current => ({ ...(current?.sourceId === sourceId ? current : {}), sourceId, recording }));
                publish?.(recording);
            }
            else if (refusal) presentRecordingStartRefusal(refusal);
            else presentBrowserRecordingActionFailure('start', result);
        } catch (error) {
            if (!signal.aborted) presentBrowserRecordingActionFailure('start', error);
        } finally {
            startPending.current = false;
        }
    }, [machineId, publish, reopenApproval, sessionId, sourceId]);

    const applyRecording = React.useCallback((sourceId: string, recording: ComputerRecordingSessionV1) => {
        if (input.capture) {
            if (isFinishedComputerCapture(recording)) {
                setFinishedCaptures(current => [
                    ...current.filter(clip => clip.recordingId !== recording.recordingId),
                    recording,
                ]);
            } else if (recording.status === 'discarded') {
                setFinishedCaptures(current => current.filter(clip => clip.recordingId !== recording.recordingId));
            }
        }
        setOwned(current => {
            const previous = current?.sourceId === sourceId ? current.recording : null;
            return { sourceId, recording: isRunningComputerRecording(recording) ? recording :
                previous?.recordingId === recording.recordingId ? null : previous };
        });
    }, [input.capture]);

    const settle = React.useCallback(async (
        actionId: typeof ids.stop | typeof ids.cancel,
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
            if (recording) {
                applyRecording(sourceId, recording);
                publish?.(recording);
            }
            if (!result.ok) presentBrowserRecordingActionFailure(failure, result);
            else if (failure === 'stop') presentRecordingStopOutcome(result.result);
            else if (!recording || recording.status === 'failed') presentBrowserRecordingActionFailure(failure);
        } catch (error) {
            if (!signal.aborted) presentBrowserRecordingActionFailure(failure, error);
        }
    }, [applyRecording, machineId, publish, sessionId, sourceId]);

    const currentRecording = owned?.sourceId === sourceId ? owned.recording : null;
    const recording = currentRecording && currentRecording.recordingId === reportedId
        && input.reported && !isRunningComputerRecording(input.reported)
        ? null : currentRecording;
    const failure = owned?.sourceId === sourceId ? owned.failure : undefined;
    const onStop = React.useCallback((target: ComputerRecordingSessionV1) => {
        void settle(ids.stop, target.recordingId, 'stop');
    }, [settle]);
    const recordingId = recording?.recordingId ?? null;
    const onDiscard = React.useCallback(() => {
        if (recordingId) void settle(ids.cancel, recordingId, 'discard');
    }, [recordingId, settle]);
    const onDiscardCapture = React.useCallback((recordingId: string) => {
        const signal = reviewScope.current?.signal;
        if (!signal) return;
        void execute.current(ids.discard, { machineId, recordingId },
            { signal, defaultSessionId: null, externalActionTarget: { kind: 'machine', machineId } }).then(result => {
            if (signal.aborted) return;
            if (readRecording(result)?.status === 'discarded') {
                setFinishedCaptures(current => current.filter(clip => clip.recordingId !== recordingId));
            } else {
                presentBrowserRecordingActionFailure('discard', result);
            }
        }, error => {
            if (!signal.aborted) presentBrowserRecordingActionFailure('discard', error);
        });
    }, [machineId]);
    const start = React.useCallback(() => { void onStart(); }, [onStart]);

    // Only an answer that arrives while this source is on screen is news; the list read on opening covers earlier ones.
    const shownSource = active ? sourceId : null;
    const seen = React.useRef<Readonly<{ sourceId: string | null; published: typeof published }>>({ sourceId: null, published: null });
    React.useEffect(() => {
        const previous = seen.current;
        seen.current = { sourceId: shownSource, published };
        if (previous.sourceId !== shownSource || previous.published === published || !published
            || published.sourceId !== shownSource || published.machineId !== machineId) return;
        applyRecording(shownSource, published);
    }, [applyRecording, machineId, published, shownSource]);

    return React.useMemo(
        () => (active || review ? { recording, ...(failure ? { failure } : {}), onStart: start, onStop, onDiscard,
            ...(review ? { finishedCaptures, onDiscardCapture } : {}) } : null),
        [active, failure, finishedCaptures, onDiscard, onDiscardCapture, onStop, recording, review, start],
    );
}
