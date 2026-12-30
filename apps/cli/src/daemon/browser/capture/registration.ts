import type { RecordingAutomaticFailureV1 } from '@happier-dev/protocol/browser/recording/v1';
import { BrowserAutomationActionRequestV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserEventBatchV1Schema, type BrowserEventBatchV1 } from '@happier-dev/protocol/browser/events/v1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { machineLiveStreamControlRequiresInputLeaseV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/controlV1';
import type { BrowserAutomationActionResultV1, BrowserEditableTargetV1, BrowserEventV1, MachineLiveStreamControlSidebandV1 } from '@happier-dev/protocol';
import type { BrowserAutomationDaemonService } from '../automation/service';
import { isActiveRecordingStatus, type BrowserRecordingDaemonService } from '../../recording/service';
import { browserCommandScope } from '../control/types';
import type { BrowserSidecarContextCaptureSurface } from '../sidecar/controlAdapter';
import type { MachineLiveStreamCaptureRegistry } from '../../peer/mediation/stream/captureRegistry';
import type { MachineLiveStreamCaptureAdapter } from '../../peer/mediation/stream/captureAdapter';
import type { SurfaceInputControl } from '../../surfaces/inputControl';
import { createSimulatorFrameProducerCaptureAdapter } from '../../devices/simulator/capture/adapter';
import type { BrowserCaptureView, BrowserCdpScreencastFrame, BrowserCdpScreencastProducer } from './cdpScreencast';

export function registerBrowserLiveCapture(input: Readonly<{
    registry: MachineLiveStreamCaptureRegistry;
    contextCapture: BrowserSidecarContextCaptureSurface;
    producer: BrowserCdpScreencastProducer;
    automation: () => BrowserAutomationDaemonService | null;
    resolveInputControl?: (view: BrowserCaptureView) => SurfaceInputControl | undefined;
    recordings?: () => Pick<BrowserRecordingDaemonService, 'listRecordingsForView'> | null;
}>): Readonly<{
    /** The recording owner's change signal: open streams tell their viewer when this view's recording changed. */
    recordingsChanged(failure?: RecordingAutomaticFailureV1): void;
    dispose(): void;
}> {
    const registered = new Set<string>();
    const recordingObservers = new Set<(failure?: RecordingAutomaticFailureV1) => void>();
    function register(identity: BrowserCaptureView): void {
        const view = { browserSessionId: identity.browserSessionId, viewId: identity.viewId };
        const viewportOwner = input.contextCapture.resolveViewportOwner?.(view);
        if (!input.contextCapture.resolvePageHandle(view)?.sessionId || !input.contextCapture.subscribeCdpEvents) return;
        const sourceId = browserViewKey(view);
        // Native page replacement is handled by the shared per-view producer. Replacing
        // this logical source would abort every already-admitted viewer's retirement signal.
        if (registered.has(sourceId)) return;
        const adapter: MachineLiveStreamCaptureAdapter = {
            async start(startInput) {
                const humanViewer = startInput.callerAuthority === 'present_user';
                const authorization = startInput.startRequest.authorization?.payload;
                const sessionBrowserAccess = authorization?.v === 2 ? authorization.sessionBrowserAccess : undefined;
                // The relay supplies the accepted grant. V1 grants carry only custodian viewers.
                const viewerScope = {
                    ...browserCommandScope({ signal: startInput.signal, authorization: sessionBrowserAccess }),
                    ...(authorization && !sessionBrowserAccess ? { requester: {
                        actorAccountId: authorization.v === 2 ? authorization.viewerAccountId : authorization.accountId,
                        custodianAccountId: authorization.accountId,
                    } } : {}),
                };
                const canDrive = !sessionBrowserAccess || sessionBrowserAccess.effectiveAccess.capabilities.submitAgentInput;
                const canObserve = () => humanViewer || !(input.resolveInputControl?.(view)
                    ?? input.automation()?.getInputControl(view))?.isObservationHeld();
                let latest: BrowserCdpScreencastFrame | null = null;
                let imagePending = false;
                let imageAwaitingAck: number | null = null;
                let viewerWantsFrames = true;
                let flushLatest: () => void = () => {};
                let paused = false;
                let stopped = false;
                let failInput: (reasonCode: string) => void = () => undefined;
                let inputPending = Promise.resolve();
                let emitInputResult: (outcome: BrowserAutomationActionResultV1) => void = () => {};
                let emitEditableTarget: (target: BrowserEditableTargetV1) => void = () => {};
                function refuseControl(control: MachineLiveStreamControlSidebandV1, reasonCode: string,
                    errorCode: NonNullable<BrowserAutomationActionResultV1['errorCode']>, controlEpoch = 0, navigationGeneration = 0) {
                    if (control.kind === 'browser_input' && control.event.kind === 'download') emitInputResult({
                        v: 1, automationRequestId: control.eventId, status: 'failed', errorCode,
                        durationMs: 0, adapterKind: 'chromiumSidecar', fidelity: 'unavailable', trustedInput: false,
                        navigationGenerationBefore: navigationGeneration, navigationGenerationAfter: navigationGeneration,
                        controlEpochBefore: controlEpoch, controlEpochAfter: controlEpoch,
                        diagnostics: { reasonCode }, resultSummary: {},
                    });
                    return { ok: false as const, reasonCode };
                }
                // Reuse the existing codec normalization/credit admission/terminal receipt owner.
                const capture = createSimulatorFrameProducerCaptureAdapter({ sourceId, sourceCodecs: ['image.mjpeg'], producer: {
                    async start({ emitFrame, fail, reportInputFailure, getPayloadByteLimit }) {
                        failInput = reportInputFailure;
                        const emitLatest = () => {
                            if (!latest || !imagePending || imageAwaitingAck !== null || !viewerWantsFrames
                                || paused || stopped || !canObserve()) return;
                            imagePending = false;
                            emitFrame({ codecId: 'image.mjpeg', payload: latest.dataBase64,
                                timestampMs: latest.timestampMs, keyframe: true });
                        };
                        flushLatest = emitLatest;
                        // Metadata uses the same encrypted frame transport, scope and lifetime as
                        // the watched view. The controller and engine remain the event producers.
                        const emitMetadata = (batch: Omit<BrowserEventBatchV1, 'v'>, timestampMs = Date.now(), payloadByteLimit?: number) => {
                            if (stopped || !canObserve()) return;
                            const payload = Buffer.from(JSON.stringify(BrowserEventBatchV1Schema.parse({ v: 1, ...batch })), 'utf8');
                            const limit = payloadByteLimit ?? getPayloadByteLimit({ codecId: 'image.mjpeg', payloadKind: 'metadata', timestampMs });
                            if (limit !== undefined && payload.byteLength > limit) {
                                // An oversized destination can be omitted without interrupting the picture.
                                if (batch.hoveredLink !== undefined) {
                                    if (batch.hoveredLink !== null) emitMetadata({ events: [], hoveredLink: null }, timestampMs, limit);
                                    return;
                                }
                                fail('max_frame_bytes_exceeded');
                                return;
                            }
                            emitFrame({ codecId: 'image.mjpeg', payloadKind: 'metadata', timestampMs,
                                payload: payload.toString('base64') });
                        };
                        const viewerControlling = () =>
                            input.automation()?.isViewerControlling({ ...view, viewerId: startInput.streamId }) === true;
                        const viewerInput = (controlEpoch: number) => humanViewer ? {
                            controlling: viewerControlling(), controlEpoch,
                        } : undefined;
                        // Undefined: what the viewer still shows is unknown, so the next report is sent whatever it says.
                        let sentHoveredLink: string | null | undefined = null;
                        let hoverNavigationGeneration = input.contextCapture.getNavigationEvent?.(view)?.navigationGeneration;
                        const subscription = await input.producer.start({ view, purpose: humanViewer ? 'humanViewer' : undefined,
                            onFrame: frame => { latest = frame; imagePending = true; emitLatest(); },
                            onError: () => fail('capture_source_unavailable'),
                            ...(humanViewer && canDrive ? { onHoveredLink: (destination: string | null) => {
                                if (destination === sentHoveredLink
                                    || !viewerControlling()) return;
                                sentHoveredLink = destination;
                                emitMetadata({ events: [], hoveredLink: destination });
                            } } : {}),
                        });
                        if (!subscription) throw { reasonCode: 'capture_source_unavailable' };
                        let sentRecording: string | undefined;
                        const readRecordingChange = (failure?: RecordingAutomaticFailureV1): BrowserEventV1 | null => {
                            const recordings = humanViewer ? input.recordings?.()?.listRecordingsForView(view) : undefined;
                            if (!recordings) return null;
                            const active = recordings.find(recording => isActiveRecordingStatus(recording.status));
                            const activeRecording = active ? { recordingId: active.recordingId, status: active.status } : null;
                            const current = JSON.stringify(activeRecording);
                            const viewFailure = failure && recordings.some(recording => recording.recordingId === failure.recordingId)
                                ? failure : undefined;
                            if (current === sentRecording && !viewFailure) return null;
                            sentRecording = current;
                            const occurredAt = Date.now();
                            return { kind: 'recordingChanged', ...view, activeRecording, occurredAt, ...(viewFailure ? { failure: viewFailure } : {}),
                                eventId: `recording:${startInput.streamId}:${occurredAt}` };
                        };
                        const emitRecordingChange = (failure?: RecordingAutomaticFailureV1) => {
                            const event = readRecordingChange(failure);
                            if (event) emitMetadata({ events: [event] });
                        };
                        const emitSnapshot = () => {
                            const occurredAt = Date.now();
                            const controller = input.automation()?.getStatus(view);
                            const navigation = input.contextCapture.getNavigationEvent?.(view);
                            const privateNavigation = humanViewer ? input.contextCapture.getNavigationState?.(view) : null;
                            const events: BrowserEventV1[] = [];
                            // Bootstrap/recovery reads the same engine fact as discovery and live
                            // publication. A new stream does not create a new navigation event.
                            if (navigation) events.push(privateNavigation ? { ...navigation, ...privateNavigation } : navigation);
                            if (controller) events.push({ kind: 'controllerChanged', ...view, state: controller,
                                eventId: `controller-snapshot:${startInput.streamId}:${occurredAt}`, occurredAt,
                                navigationGeneration: navigation?.navigationGeneration ?? 0 });
                            sentRecording = undefined;
                            const recording = readRecordingChange();
                            if (recording) events.push(recording);
                            const interactionState = humanViewer ? input.contextCapture.interactions?.getState(view) : null;
                            const viewport = viewportOwner?.getViewport(view);
                            emitMetadata({ events, ...(interactionState ? { interactionState } : {}),
                                ...(viewport ? { viewport } : {}), ...(controller ? { viewerInput: viewerInput(controller.controlEpoch) } : {}) });
                        };
                        const emitEvent = (event: BrowserEventV1) => {
                            if (event.browserSessionId !== view.browserSessionId
                                || !('viewId' in event) || (event.viewId !== view.viewId
                                    && !(event.kind === 'viewOpened' && event.openerViewId === view.viewId))) return;
                            // Human capture keeps the private navigation projection during a hold;
                            // the engine's public event remains redacted for other consumers.
                            if (event.kind === 'controllerChanged' || event.kind === 'navigationStarted'
                                || event.kind === 'navigationCommitted' || event.kind === 'viewClosed'
                                || (event.kind === 'navigationStateChanged' && event.navigationGeneration !== hoverNavigationGeneration)) {
                                sentHoveredLink = undefined;
                            }
                            if (event.kind === 'navigationStateChanged') hoverNavigationGeneration = event.navigationGeneration;
                            const navigation = humanViewer && event.kind === 'navigationStateChanged'
                                ? input.contextCapture.getNavigationState?.(view) : undefined;
                            emitMetadata({ events: [navigation ? { ...event, ...navigation } : event],
                                ...(event.kind === 'controllerChanged' ? { viewerInput: viewerInput(event.state.controlEpoch) } : {}) });
                        };
                        emitInputResult = outcome => {
                            if (!humanViewer) return;
                            const result = outcome.interactionResult;
                            const timestampMs = Date.now();
                            const payloadByteLimit = result?.kind === 'download'
                                ? getPayloadByteLimit({ codecId: 'image.mjpeg', payloadKind: 'metadata', timestampMs }) : undefined;
                            if (result?.kind === 'download' && payloadByteLimit !== undefined) {
                                const empty = { ...outcome, interactionResult: { ...result, dataBase64: '', eof: false } };
                                const overhead = Buffer.byteLength(JSON.stringify(BrowserEventBatchV1Schema.parse({ v: 1, events: [], inputResult: empty })));
                                // The download is base64 inside JSON metadata; use the real envelope
                                // overhead and the negotiated frame ceiling, never a local chunk size.
                                const capacity = Math.floor((payloadByteLimit - overhead) / 4) * 3;
                                const bytes = Buffer.from(result.dataBase64, 'base64');
                                if (capacity < bytes.length) {
                                    if (capacity <= 0) { failInput('max_frame_bytes_exceeded'); return; }
                                    outcome = { ...outcome, interactionResult: { ...result,
                                        dataBase64: bytes.subarray(0, capacity).toString('base64'), eof: false } };
                                }
                            }
                            emitMetadata({ events: [], inputResult: outcome }, timestampMs, payloadByteLimit);
                        };
                        emitEditableTarget = target => { if (humanViewer) emitMetadata({ events: [], editableTarget: target }); };
                        const unsubscribeEngine = input.contextCapture.subscribeBrowserEvents?.(event => emitEvent(event));
                        const unsubscribeController = input.automation()?.subscribeBrowserEvents(event => emitEvent(event));
                        const unsubscribeViewport = viewportOwner?.subscribe(changed => {
                            if (browserViewKey(changed) === sourceId) emitMetadata({ events: [], viewport: viewportOwner.getViewport(view) });
                        });
                        const unsubscribeInteractions = humanViewer ? input.contextCapture.interactions?.subscribe(changed => {
                            if (browserViewKey(changed) !== sourceId) return;
                            const interactionState = input.contextCapture.interactions?.getState(view);
                            if (interactionState) emitMetadata({ events: [], interactionState });
                        }) : undefined;
                        recordingObservers.add(emitRecordingChange);
                        if (humanViewer) input.automation()?.registerViewer({ ...view, viewerId: startInput.streamId, watchOnly: !canDrive });
                        emitSnapshot();
                        return {
                            stop: async () => {
                                stopped = true; recordingObservers.delete(emitRecordingChange); unsubscribeEngine?.(); unsubscribeController?.(); unsubscribeInteractions?.(); unsubscribeViewport?.();
                                if (humanViewer) await input.automation()?.releaseViewerInput({ ...view, viewerId: startInput.streamId });
                                await subscription.stop();
                            },
                            pause: () => { paused = true; return { ok: true }; },
                            resume: () => { paused = false; emitSnapshot(); emitLatest(); return { ok: true }; },
                            requestKeyframe: () => {
                                // Explicit recovery can replace the held picture without another repaint.
                                imagePending = true; imageAwaitingAck = null;
                                emitSnapshot(); emitLatest(); return { ok: true };
                            },
                        };
                    },
                } });
                const result = await capture.start({ ...startInput, offerFrame(frame) {
                    // This is capture demand, not a second network-credit window. The server
                    // still admits credit; its forwarded viewer ACK wakes only this subscriber.
                    if (frame.payloadKind !== 'metadata') imageAwaitingAck = frame.sequence;
                    return startInput.offerFrame(frame);
                } });
                if (!result.ok) return result;
                return { ok: true, session: { ...result.session,
                    applyControl(control) {
                        const applied = result.session.applyControl?.(control) ?? { ok: true as const };
                        if (applied.ok && control.kind === 'ack') {
                            viewerWantsFrames = control.windowFrames !== 0 && control.windowBytes !== 0;
                            if (imageAwaitingAck !== null && control.nextSequence > imageAwaitingAck) imageAwaitingAck = null;
                            flushLatest();
                        }
                        return applied;
                    },
                    applySidebandControl(control) {
                        if (control.sourceId !== sourceId || control.streamId !== startInput.streamId) return { ok: false, reasonCode: 'invalid_control' };
                        if (stopped) return { ok: false, reasonCode: 'capture_stopped' };
                        if (!canDrive && machineLiveStreamControlRequiresInputLeaseV1(control)) return refuseControl(control, 'capture_source_denied', 'policy_denied');
                        const action = inputAction(control, latest);
                        const viewEvent = control.kind === 'browser_input'
                            && (control.event.kind === 'viewport' || control.event.kind === 'editableProbe') ? control.event : null;
                        if (!action && !viewEvent) return result.session.applySidebandControl?.(control) ?? { ok: false, reasonCode: 'input_not_supported' };
                        if (viewEvent && !viewportOwner) return { ok: false, reasonCode: 'input_not_supported' };
                        if (!humanViewer) return { ok: false, reasonCode: 'input_not_supported' };
                        const automation = input.automation();
                        if (!automation) return refuseControl(control, 'input_not_supported', 'runtime_unavailable');
                        if (!input.contextCapture.resolvePageHandle(view)) return refuseControl(control, 'capture_source_unavailable', 'view_closed');
                        const executeAction = async (browserAction: NonNullable<ReturnType<typeof inputAction>>) => {
                            const outcome = await automation.execute(BrowserAutomationActionRequestV1Schema.parse({ v: 1, ...view,
                                automationRequestId: control.eventId, requestedBy: 'user',
                                requesterRef: { kind: 'streamViewer', id: startInput.streamId },
                                navigationGeneration: input.contextCapture.getNavigationState?.(view)?.navigationGeneration ?? 0,
                                ...browserAction }), viewerScope);
                            emitInputResult(outcome);
                            if (outcome.status !== 'succeeded') failInput(outcome.errorCode ?? 'human_input_failed');
                        };
                        if (action?.actionKind === 'download') {
                            // Saving a completed download is an explicit human read. The existing
                            // automation owner drains it with the viewer's scope, without taking input.
                            void executeAction(action).catch(() => {
                                refuseControl(control, 'human_input_failed', 'runtime_unavailable', automation.getStatus(view).controlEpoch,
                                    input.contextCapture.getNavigationState?.(view)?.navigationGeneration ?? 0);
                            });
                            return { ok: true };
                        }
                        const admission = automation.claimViewerInput({ ...view, viewerId: startInput.streamId,
                            ...(control.kind === 'browser_input' ? { controlEpoch: control.controlEpoch } : {}) });
                        if (!admission.ok) return admission;
                        // Input acceptance is not a claim of execution. Failures become the existing
                        // typed nonterminal receipt; the automation owner remains the custody authority.
                        const takeover = automation.getStatus(view).controller === 'human'
                            ? Promise.resolve({ ok: false, errorCode: 'no_active_action' } as const)
                            : automation.recordHumanInput({ ...view, authority: 'present_user' });
                        const executeInput = async () => {
                            const interrupted = await takeover;
                            if (stopped) return;
                            if (interrupted.ok && interrupted.completion === 'uncertain') {
                                failInput('human_input_interruption_uncertain');
                                return;
                            }
                            // Control may have passed on while this waited behind an earlier input.
                            if (!automation.isViewerControlling({ ...view, viewerId: startInput.streamId })) {
                                failInput('viewer_not_controlling');
                                return;
                            }
                            if (viewEvent && viewportOwner) {
                                const applied = await automation.getInputControl(view).execute({ requestedBy: 'human',
                                    effect: async signal => {
                                        if (viewEvent.kind === 'viewport') await viewportOwner.setViewport(view, viewEvent, { ...viewerScope, signal });
                                        else emitEditableTarget(await viewportOwner.probeEditableAtPoint(view, viewEvent, { ...viewerScope, signal }));
                                    }, classifyCompletion: () => 'known' });
                                if (!applied.ok || applied.completion === 'unknown') failInput('human_input_failed');
                                return;
                            }
                            if (action) await executeAction(action);
                        };
                        // Chromium holds the triggering input until its dialog is answered. The
                        // admitted exact-dialog reply must reach that owner without joining the
                        // input queue it resumes. All ordinary viewer input stays serialized.
                        if (action?.actionKind === 'answerDialog') void executeInput().catch(() => failInput('human_input_failed'));
                        else inputPending = inputPending.then(executeInput).catch(() => failInput('human_input_failed'));
                        return { ok: true };
                    },
                } };
            },
        };
        input.registry.register({ sourceId, streamFamily: 'browser.streamed', adapter, browser: view,
            capabilities: { v: 1, sourceId, sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
                inputMode: 'shared', sidebands: [], health: { status: 'available' } } });
        registered.add(sourceId);
    }
    const unsubscribe = input.contextCapture.subscribeViewLifecycle?.(event => {
        const sourceId = browserViewKey(event);
        if (event.type === 'bound') register(event);
        else { input.registry.unregister(sourceId); registered.delete(sourceId); }
    });
    return { recordingsChanged(failure) {
        for (const observe of recordingObservers) observe(failure);
    }, dispose() {
        unsubscribe?.();
        for (const sourceId of registered) input.registry.unregister(sourceId);
        registered.clear();
    } };
}

function inputAction(control: MachineLiveStreamControlSidebandV1, frame: BrowserCdpScreencastFrame | null) {
    if (control.kind === 'browser_input') {
        const event = control.event;
        switch (event.kind) {
            case 'clipboard': return event.action === 'paste'
                ? { actionKind: 'clipboardWrite' as const, payload: { text: event.text } }
                : { actionKind: event.action === 'cut' ? 'clipboardCut' as const : 'clipboardRead' as const, payload: {} };
            case 'fileChooser': return { actionKind: 'upload' as const, payload: { chooserId: event.chooserId, files: event.files } };
            case 'fileDrop': return frame?.width && frame.height ? { actionKind: 'upload' as const,
                payload: { x: event.x * frame.width, y: event.y * frame.height, files: event.files } } : null;
            case 'dialog': return { actionKind: 'answerDialog' as const, payload: { dialogId: event.dialogId, accept: event.accept, ...(event.promptText !== undefined ? { promptText: event.promptText } : {}) } };
            case 'download': return { actionKind: 'download' as const, payload: { downloadId: event.downloadId, offset: event.offset, byteLength: event.byteLength } };
            case 'key': return { actionKind: 'press' as const, payload: { key: event.key, modifiers: event.modifiers } };
            case 'text': return { actionKind: 'type' as const, payload: { text: event.text } };
            case 'pointer': return frame?.width && frame.height ? { actionKind: 'drag' as const, payload: {
                phase: event.action, x: event.x * frame.width, y: event.y * frame.height,
            } } : null;
            case 'wheel': return frame?.width && frame.height ? { actionKind: 'scroll' as const, payload: {
                x: event.x * frame.width, y: event.y * frame.height, deltaX: event.deltaX, deltaY: event.deltaY,
            } } : null;
            default: return null;
        }
    }
    if (control.kind === 'keyboard_text') return { actionKind: 'type' as const, payload: { text: control.text } };
    if (control.kind === 'keyboard_key') return { actionKind: 'press' as const, payload: { key: control.key, modifiers: control.modifiers } };
    if (!frame?.width || !frame.height) return null;
    if (control.kind === 'move') return { actionKind: 'hover' as const, payload: { x: control.x * frame.width, y: control.y * frame.height } };
    if (control.kind === 'tap') return { actionKind: 'tap' as const, payload: { x: control.x * frame.width, y: control.y * frame.height,
        button: control.button, clickCount: control.clickCount, modifiers: control.modifiers } };
    if (control.kind === 'wheel') return { actionKind: 'scroll' as const, payload: {
        x: control.x * frame.width, y: control.y * frame.height, deltaX: control.deltaX, deltaY: control.deltaY,
    } };
    if (control.kind === 'drag') return { actionKind: 'drag' as const, payload: {
        from: { x: control.fromX * frame.width, y: control.fromY * frame.height },
        to: { x: control.toX * frame.width, y: control.toY * frame.height },
    } };
    if (control.kind === 'swipe') return { actionKind: 'scroll' as const, payload: {
        x: control.fromX * frame.width, y: control.fromY * frame.height,
        deltaX: (control.fromX - control.toX) * frame.width, deltaY: (control.fromY - control.toY) * frame.height,
    } };
    return null;
}
