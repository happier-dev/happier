import type {
    BrowserCapabilities,
    BrowserRecordingCapabilities} from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import type {
    BrowserRecordingCaptureSourceV1,
    BrowserRecordingPolicyStateV1,
    DaemonBrowserRecordingUnavailableReasonV1,
    BrowserRecordingSessionV1,
} from '@happier-dev/protocol/browser/recording/v1';
import { DEFAULT_BROWSER_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import { BROWSER_RECORDING_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/recordingActionIds';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { simulatorCaptureStreamFamilyV1 } from '@happier-dev/protocol/devices/simulator/v1';
import {
    BrowserRecordingSessionV1Schema,
    DaemonBrowserRecordingStartResultV1Schema,
    DaemonBrowserRecordingStopResultV1Schema,
    DaemonBrowserRecordingTerminalResultV1Schema,
    DaemonBrowserRecordingListResponseV1Schema,
} from '@happier-dev/protocol/browser/recording/v1';
import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useInPlaceApprovalReview } from '@/components/approvals/ApprovalReviewInPlace';

import type { BrowserShellRecordingState } from '@/components/browser/BrowserShell';
import type { BrowserRecordingStartControlRequest } from '@/components/browser/recording';
import { presentBrowserRecordingActionFailure, presentRecordingStartRefusal, presentRecordingStopOutcome } from '@/components/browser/recording/recordingActions';
import { randomUUID } from '@/platform/randomUUID';
import {
    applyBrowserRecordingSessionSnapshot,
    replaceBrowserRecordingViewSnapshot,
    createBrowserRecordingState,
    type BrowserRecordingState,
} from '@/sync/domains/browser/recording';
import {
    isBrowserRecordingCaptureSourceAvailable,
    useDesktopBrowserRecordingReverseCaptureHandler,
} from '@/sync/domains/browser/recording/reverseCaptureAvailability';
import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';

const DEFAULT_RECORDING_CAPABILITIES = DEFAULT_BROWSER_CAPABILITIES.recording;

export type SessionBrowserRecordingRuntime = Readonly<{
    state: BrowserRecordingState;
    browserShellRecording: BrowserShellRecordingState;
}>;

export type SessionBrowserRecordingRuntimeInput = Readonly<{
    enabled: boolean;
    scopeKey?: string | null;
    sessionId: string;
    machineId?: string | null;
    serverId?: string | null;
    recordingCapabilities?: BrowserRecordingCapabilities;
    onUnavailable?: BrowserShellRecordingState['onUnavailable'];
    simulatorSessionStopped?: boolean;
}>;

function readRecordingCapabilitiesFromSnapshot(
    snapshotCapabilities: BrowserCapabilities | null,
): BrowserRecordingCapabilities {
    return snapshotCapabilities?.recording ?? DEFAULT_RECORDING_CAPABILITIES;
}

function resolveCaptureSource(
    request: Pick<BrowserRecordingStartControlRequest, 'browserSessionId' | 'viewId' | 'target' | 'captureKind'>,
    machineId: string,
): BrowserRecordingCaptureSourceV1 | undefined {
    if (request.captureKind !== 'streamFrameCapture') return undefined;
    if (request.target.kind === 'streamedBrowser') {
        return {
            kind: 'machineLiveStream',
            streamFamily: 'browser.streamed',
            sourceId: browserViewKey(request),
            targetMachineId: machineId,
        };
    }
    if (request.target.kind === 'simulatorPreview') {
        const sourceId = request.target.sourceId ?? request.target.deviceId;
        const streamFamily = simulatorCaptureStreamFamilyV1(sourceId);
        if (!streamFamily) return undefined;
        return {
            kind: 'machineLiveStream',
            streamFamily,
            sourceId,
            targetMachineId: machineId,
        };
    }
    return undefined;
}

function readRecordingFromDaemonResult(result: unknown): BrowserRecordingSessionV1 | null {
    if (!result || typeof result !== 'object' || !('recording' in result)) return null;
    const recording = (result as { recording?: unknown }).recording;
    return recording && typeof recording === 'object'
        ? recording as BrowserRecordingSessionV1
        : null;
}

function mapDaemonUnavailableReasonToUi(
    reason: DaemonBrowserRecordingUnavailableReasonV1,
): Readonly<{
    reasonCode: DaemonBrowserRecordingUnavailableReasonV1['code'];
    policyState: BrowserRecordingPolicyStateV1;
    message: string;
}> {
    if (reason.code === 'browser_recording_retention_unavailable') {
        return {
            reasonCode: 'browser_recording_retention_unavailable',
            policyState: 'retentionLimited',
            message: reason.message,
        };
    }
    if (
        reason.code === 'browser_recording_policy_denied'
        || reason.code === 'browser_recording_permission_denied'
    ) {
        return {
            reasonCode: 'browser_recording_policy_denied',
            policyState: 'permissionDenied',
            message: reason.message,
        };
    }
    return {
        reasonCode: reason.code,
        policyState: 'captureUnavailable',
        message: reason.message,
    };
}

/**
 * One visible outcome for a recording operation that did not happen (H-UX F-4, plan §437). A transport
 * failure, a daemon refusal and a finalization that failed are the same product event: the clip is
 * not where the user asked it to be. Success says nothing here (the recording state changing is the
 * evidence), and the daemon's technical reason message is never shown raw.
 */
function presentBrowserRecordingUnavailable(
    reason: Parameters<NonNullable<BrowserShellRecordingState['onUnavailable']>>[0],
): void {
    presentRecordingStartRefusal(reason.reasonCode);
}

export function useSessionBrowserRecordingRuntime(
    params: SessionBrowserRecordingRuntimeInput,
): SessionBrowserRecordingRuntime | null {
    const [state, setState] = React.useState(createBrowserRecordingState);
    const [claimedSimulatorFailures] = React.useState(() => new Map<
        string, 'pending' | 'answered' | { reason: NonNullable<BrowserRecordingSessionV1['outcomeReason']> }
    >());
    const claimSimulatorFailure = React.useCallback((recordingId: string, claim: 'pending' | 'answered') => {
        if (claimedSimulatorFailures.has(recordingId)) return false;
        claimedSimulatorFailures.set(recordingId, claim);
        return true;
    }, [claimedSimulatorFailures]);
    const previousActiveRecordings = React.useRef(state.activeRecordingIdByViewId);
    React.useEffect(() => {
        const previous = previousActiveRecordings.current;
        previousActiveRecordings.current = state.activeRecordingIdByViewId;
        for (const recordingId of Object.values(previous)) {
            const recording = state.sessionsById[recordingId];
            if (recording?.targetKind !== 'simulatorPreview' || recording.status !== 'failed' || !recording.outcomeReason) continue;
            const reason = recording.outcomeReason;
            if (claimedSimulatorFailures.get(recordingId) === 'pending') {
                claimedSimulatorFailures.set(recordingId, { reason });
            } else if (claimSimulatorFailure(recordingId, 'answered')) {
                presentRecordingStopOutcome({ status: 'failed', reason });
            }
        }
    }, [claimSimulatorFailure, claimedSimulatorFailures, state]);
    const [startInFlightByViewIdRef] = React.useState(() => ({ current: new Set<string>() }));
    const presented = useLayoutPresentationActive();
    const requestScope = React.useRef<AbortController | null>(null);
    const snapshot = useServerFeaturesSnapshotForServerId(params.serverId ?? null, {
        enabled: params.enabled && params.recordingCapabilities == null,
    });

    React.useEffect(() => {
        setState(createBrowserRecordingState());
    }, [params.scopeKey, params.sessionId, params.machineId, params.serverId]);

    React.useEffect(() => {
        if (!params.enabled) return;
        const controller = new AbortController();
        requestScope.current = controller;
        startInFlightByViewIdRef.current = new Set();
        return () => {
            controller.abort();
            if (requestScope.current === controller) requestScope.current = null;
        };
    }, [params.scopeKey, params.sessionId, params.machineId, params.serverId, params.enabled]);

    const sessionId = params.sessionId;
    const onUnavailable = params.onUnavailable ?? presentBrowserRecordingUnavailable;
    const machineId = typeof params.machineId === 'string' && params.machineId.trim().length > 0
        ? params.machineId.trim()
        : null;
    const serverId = typeof params.serverId === 'string' && params.serverId.trim().length > 0
        ? params.serverId.trim()
        : null;
    const { execute, isCurrent, ready, approval } = useMountedActionExecution(params.enabled ? serverId : null, { retainInvocation: true });
    const approvalReview = useInPlaceApprovalReview(approval);
    const enabled = params.enabled && machineId != null && presented && ready;
    const recordingCapabilities = params.recordingCapabilities
        ?? readRecordingCapabilitiesFromSnapshot(snapshot.status === 'ready' ? snapshot.features.capabilities.browser : null);
    const nativeViewCaptureHandlerRegistered = useDesktopBrowserRecordingReverseCaptureHandler(params.enabled ? machineId : null);

    const onViewAttached = React.useCallback(({ browserSessionId, viewId }: Pick<BrowserRecordingSessionV1, 'browserSessionId' | 'viewId'>) => {
        if (!enabled || !machineId) return;
        // The Action refuses other fields, and a caller's view can carry more than its two ids.
        const view = { browserSessionId, viewId };
        const controller = new AbortController();
        void (async () => {
            try {
                const result = await execute('browser.recording.listForView', view, {
                    signal: controller.signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId },
                });
                if (controller.signal.aborted || !isCurrent() || !result.ok) return;
                const parsed = DaemonBrowserRecordingListResponseV1Schema.safeParse({ protocolVersion: 1, recordings: result.result });
                if (parsed.success) setState(current => replaceBrowserRecordingViewSnapshot(current, view, parsed.data.recordings));
            } catch { /* Discovery resumes through the next view attach or presentation. */ }
        })();
        return () => controller.abort();
    }, [enabled, execute, isCurrent, machineId, sessionId]);

    // Session Stop finalizes capture independently of Simulator stream attachment.
    const stoppedSimulatorRecordingId = params.simulatorSessionStopped
        ? Object.values(state.activeRecordingIdByViewId)
            .find(id => state.sessionsById[id]?.targetKind === 'simulatorPreview'
                && state.sessionsById[id]?.browserSessionId === sessionId)
        : undefined;
    React.useEffect(() => {
        if (!enabled || !machineId || !stoppedSimulatorRecordingId) return;
        const controller = new AbortController();
        void (async () => {
            try {
                const result = await execute(BROWSER_RECORDING_ACTION_IDS_V1.status, { recordingId: stoppedSimulatorRecordingId }, {
                    signal: controller.signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId },
                });
                if (controller.signal.aborted || !isCurrent() || !result.ok) return;
                const { data: recording } = BrowserRecordingSessionV1Schema.safeParse(result.result);
                if (recording) setState(current => applyBrowserRecordingSessionSnapshot(current, recording));
            } catch { /* The next view attach reconciles recording state if the Machine could not answer. */ }
        })();
        return () => controller.abort();
    }, [enabled, execute, isCurrent, machineId, sessionId, stoppedSimulatorRecordingId]);

    const isCaptureSourceAvailable = React.useCallback<NonNullable<BrowserShellRecordingState['isCaptureSourceAvailable']>>((input) => {
        if (!machineId) return false;
        if (input.captureKind === 'nativeViewCapture') {
            return isBrowserRecordingCaptureSourceAvailable({
                view: input.view,
                captureKind: input.captureKind,
                nativeViewCaptureHandlerRegistered,
            });
        }
        if (input.captureKind !== 'streamFrameCapture') return true;
        return resolveCaptureSource({ ...input.view, captureKind: input.captureKind }, machineId) !== undefined;
    }, [machineId, nativeViewCaptureHandlerRegistered]);

    const onStartRecording = React.useCallback(async (request: BrowserRecordingStartControlRequest) => {
        if (!enabled || !machineId) return;
        const signal = requestScope.current?.signal;
        if (!signal || signal.aborted) return;
        const pending = startInFlightByViewIdRef.current;
        if (pending.has(request.viewId)) {
            approvalReview.reopen();
            return;
        }
        pending.add(request.viewId);
        const captureSource = resolveCaptureSource(request, machineId);

        try {
            const result = await execute('browser.recording.start', {
                browserSessionId: request.browserSessionId,
                viewId: request.viewId,
                profileId: request.profileId,
                targetKind: request.targetKind,
                adapterKind: request.adapterKind,
                renderEngineKind: request.renderEngineKind,
                captureKind: request.captureKind,
                fidelity: request.fidelity,
                navigationGeneration: request.navigationGeneration,
                mimeType: request.mimeType,
                retentionClass: request.retentionClass,
                policyState: request.policyState,
                mediaTarget: {
                    sessionId,
                    messageLocalId: randomUUID(),
                },
                captureSource,
            }, {
                signal,
                defaultSessionId: sessionId,
                externalActionTarget: { kind: 'machine', machineId },
            });
            if (signal.aborted || !isCurrent()) return;
            if (!result.ok) {
                presentBrowserRecordingActionFailure('start', result);
                return;
            }
            const parsed = DaemonBrowserRecordingStartResultV1Schema.safeParse(result.result);
            if (!parsed.success) {
                presentBrowserRecordingActionFailure('start');
                return;
            }
            const recording = readRecordingFromDaemonResult(parsed.data);
            if (parsed.data.status === 'unavailable') {
                onUnavailable(mapDaemonUnavailableReasonToUi(parsed.data.reason));
                return;
            }
            if (recording) {
                setState((current) => applyBrowserRecordingSessionSnapshot(current, recording));
            }
        } catch (error) {
            if (!signal.aborted && isCurrent()) presentBrowserRecordingActionFailure('start', error);
        } finally {
            pending.delete(request.viewId);
        }
    }, [
        approvalReview.reopen,
        enabled,
        execute,
        isCurrent,
        machineId,
        onUnavailable,
        sessionId,
    ]);

    const onStopRecording = React.useCallback(async (recording: BrowserRecordingSessionV1) => {
        if (!enabled || !machineId) return;
        const signal = requestScope.current?.signal;
        if (!signal || signal.aborted) return;
        // A Stop in flight owns this viewer's answer, including where the clip was saved.
        const simulator = recording.targetKind === 'simulatorPreview';
        const ownsAnswer = !simulator || claimSimulatorFailure(recording.recordingId, 'pending');
        let answered = false;
        const reportStopFailure = (failure: unknown) => {
            if (!ownsAnswer) return;
            const observed = claimedSimulatorFailures.get(recording.recordingId);
            if (typeof observed === 'object') {
                answered = true;
                presentRecordingStopOutcome({ status: 'failed', reason: observed.reason });
            } else {
                presentBrowserRecordingActionFailure('stop', failure);
            }
        };
        try {
            const result = await execute('browser.recording.stop', {
                recordingId: recording.recordingId,
                navigationGenerationEnd: recording.navigationGenerationEnd ?? recording.navigationGenerationStart,
            }, { signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId } });
            answered = result.ok;
            if (signal.aborted || !isCurrent()) return;
            if (!result.ok) {
                reportStopFailure(result);
                return;
            }
            const parsed = DaemonBrowserRecordingStopResultV1Schema.safeParse(result.result);
            const updated = parsed?.success ? readRecordingFromDaemonResult(parsed.data) : null;
            if (updated) {
                setState((current) => applyBrowserRecordingSessionSnapshot(current, updated));
            }
            if (ownsAnswer) presentRecordingStopOutcome(parsed.success ? parsed.data : null);
        } catch (error) {
            if (!signal.aborted && isCurrent()) reportStopFailure(error);
        } finally {
            if (simulator && ownsAnswer) {
                if (answered) claimedSimulatorFailures.set(recording.recordingId, 'answered');
                else claimedSimulatorFailures.delete(recording.recordingId);
            }
        }
    }, [claimSimulatorFailure, claimedSimulatorFailures, enabled, execute, isCurrent, machineId, sessionId]);

    const onCancelRecording = React.useCallback(async (recording: BrowserRecordingSessionV1) => {
        if (!enabled || !machineId) return;
        const signal = requestScope.current?.signal;
        if (!signal || signal.aborted) return;
        try {
            const result = await execute('browser.recording.cancel', {
                recordingId: recording.recordingId,
                reason: 'user_canceled',
            }, { signal, defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId } });
            if (signal.aborted || !isCurrent()) return;
            if (!result.ok) {
                presentBrowserRecordingActionFailure('discard', result);
                return;
            }
            const parsed = DaemonBrowserRecordingTerminalResultV1Schema.safeParse(result.result);
            const updated = parsed?.success ? readRecordingFromDaemonResult(parsed.data) : null;
            if (updated) {
                setState((current) => applyBrowserRecordingSessionSnapshot(current, updated));
            }
            if (!parsed?.success || parsed.data.status === 'unavailable' || parsed.data.status === 'failed') {
                presentBrowserRecordingActionFailure('discard', parsed?.success ? parsed.data : null);
            }
        } catch (error) {
            if (!signal.aborted && isCurrent()) presentBrowserRecordingActionFailure('discard', error);
        }
    }, [enabled, execute, isCurrent, machineId, sessionId]);

    return React.useMemo(() => {
        if (!enabled) return null;
        return {
            state,
            browserShellRecording: {
                state,
                recordingCapabilities,
                enabled: true,
                policyState: 'allowed',
                onStartRecording,
                onStopRecording,
                onCancelRecording,
                onViewAttached,
                onUnavailable,
                isCaptureSourceAvailable,
            },
        };
    }, [
        enabled,
        isCaptureSourceAvailable,
        onCancelRecording,
        onStartRecording,
        onStopRecording,
        onUnavailable,
        onViewAttached,
        recordingCapabilities,
        state,
    ]);
}
