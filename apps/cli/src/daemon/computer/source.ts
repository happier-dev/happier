import { randomUUID } from 'node:crypto';
import { logger } from '@/ui/logger';
import { clearTimeout, setTimeout } from 'node:timers';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { computerTargetKeyV1, resolveComputerAccess, withComputerPngNativeGeometry } from '@happier-dev/protocol/computer/v1';
import { normalizeBrowserActiveTargetRect, BrowserActiveTargetV1Schema } from '@happier-dev/protocol/browser/events/activeTarget';
import type { ComputerTargetV1, ComputerInputOperationV1, ComputerActionResultV1, ComputerAccessV1, BrowserActiveTargetV1, ComputerControlStatusResponseV1, ComputerCaptureGeometryV1, ComputerAccessibilityNodeV1, MachineLiveStreamControlSidebandV1, SessionImageMediaReferenceV1 } from '@happier-dev/protocol';
import type { ComputerClipboardOperationV1, ComputerClipboardResultV1, ComputerInputRequestV1, ComputerProviderIdV1, ComputerSourceIdentityV1 } from '@happier-dev/protocol/computer/v1';
import { ComputerDriverError, createManagedComputerDriver, type ComputerDriverInputResult } from './driver/managedComputerDriver';
import { createSurfaceInputControl, type SurfaceInputControl } from '../surfaces/inputControl';
import { createSimulatorFrameProducerCaptureAdapter } from '../devices/simulator/capture/adapter';
import type { MachineLiveStreamCaptureAdapter } from '../peer/mediation/stream/captureAdapter';
import type { ComputerSelectionHolder } from './requester';

export const computerTargetKey = computerTargetKeyV1;

export type ComputerCaptureSource = ReturnType<typeof createComputerCaptureSource>;
export type ComputerTargetLossReason = 'target_not_found' | 'target_mismatch';
export function isComputerTargetLossReason(code: string | null | undefined): code is ComputerTargetLossReason {
  return code === 'target_not_found' || code === 'target_mismatch';
}

// Native refusal codes are open strings; publish only content-free capture causes.
function captureFailureReason(error: unknown): string {
  const code = readActionErrorCodeV1(error);
  switch (code) {
    case 'capture_permission_denied':
    case 'capture_permission_unknown':
    case 'target_mismatch':
    case 'target_not_found':
    case 'capture_unavailable':
    case 'driver_unavailable':
    case 'driver_result_invalid':
      return code;
    default:
      return 'capture_source_unavailable';
  }
}

/** One native producer per exact source owner/provider/target, retained by the capture registry. */
export function createComputerCaptureSource({ previousInputControl, ...input }: Readonly<({
  sourceIdentity: ComputerSourceIdentityV1; sessionId?: never;
} | { sessionId: string; sourceIdentity?: never }) & {
  target: ComputerTargetV1;
  title?: string;
  appName?: string;
  access?: ComputerAccessV1;
  provider?: ComputerProviderIdV1;
  executablePath?: string;
  environment?: Readonly<Record<string, string>>;
  /** Private desktop scope retained by the Computer route owner. */
  desktopKey?: string;
  /** Non-custodian whose Machine access admitted this selection; it ends with that access. */
  holder?: ComputerSelectionHolder;
  createDriver?: () => ReturnType<typeof createManagedComputerDriver>;
  previousInputControl?: SurfaceInputControl;
  onCaptureEnded?(sourceId: string, loss?: ComputerTargetLossReason): Promise<void>;
}>) {
  const sourceIdentity: ComputerSourceIdentityV1 = input.sourceIdentity ?? { kind: 'session', sessionId: input.sessionId };
  // A stream source is one selection lifetime; revoked approvals cannot bind a later reselection.
  const sourceId = `computer:${randomUUID()}`;
  const provider = input.provider ?? 'cua';
  const control = createSurfaceInputControl({ requireObservation: true, onStatusChange: () => publishStatus(),
    previousControl: previousInputControl });
  let driver: ReturnType<typeof createManagedComputerDriver> | null = null;
  const getDriver = () => driver ??= input.createDriver?.()
    ?? createManagedComputerDriver({ displayId: input.target.displayId, executablePath: input.executablePath, environment: input.environment, provider });
  /**
   * A driver program can end by itself. The read that notices says so; the next one starts a new program.
   * While input is going, or after input without a known end, the old program stays here: a new one could
   * repeat a click, and choosing a window waits until the old one is gone.
   */
  async function readDriver<T>(read: (native: Awaited<ReturnType<typeof createManagedComputerDriver>>) => Promise<T>): Promise<T> {
    const current = getDriver();
    try {
      return await read(await current);
    } catch (error) {
      if (control.getAdmissionFailure('human') === undefined && driver === current
        && readActionErrorCodeV1(error) === 'driver_unavailable') {
        driver = null;
        void current.then(native => native.close()).catch(() => undefined);
      }
      throw error;
    }
  }
  type Capture = Awaited<ReturnType<Awaited<ReturnType<typeof createManagedComputerDriver>>['capture']>> & Readonly<{ provider: ComputerProviderIdV1 }>;
  let latest: Pick<Capture, 'png' | 'geometry'> | null = null;
  let modelCaptureId: string | null = null;
  let modelCapture: Pick<Capture, 'geometry' | 'accessibility'> | null = null;
  let agentCaptures = 0;
  let inputActivity: ComputerControlStatusResponseV1['activity'];
  let activeTarget: BrowserActiveTargetV1 | undefined;
  let recordingStatus: ComputerControlStatusResponseV1['recording'];
  const access = resolveComputerAccess(input.access);
  let closed = false;
  let consentGranted = false;
  let title = input.title ?? '';
  let appName = input.appName;
  let captureMedia: Readonly<{ captureId: string;
    captureMedia: SessionImageMediaReferenceV1 & { file: NonNullable<SessionImageMediaReferenceV1['file']> } }> | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let framePending: Promise<void> | null = null;
  type Viewer = { fps: number | undefined; paused: boolean; ready: boolean; nextFrameAt: number;
    nowMs(): number; emit(png: Uint8Array, original: Buffer, encodeBase64: (useOriginal: boolean) => string): void;
    clearLastFrame(): void; emitStatus(status: string): void; fail(reason: string): void };
  const viewers = new Set<Viewer>();
  let lastPublishedStatus: string | undefined;

  function status(): ComputerControlStatusResponseV1 {
    return { target: input.target, sourceId, provider, ...control.getStatus(),
      ...(inputActivity ? { activity: inputActivity } : agentCaptures ? { activity: { kind: 'capture' as const } } : {}),
      ...(activeTarget ? { activeTarget } : {}) };
  }
  function publishStatus(): void {
    const serialized = JSON.stringify(status());
    if (serialized === lastPublishedStatus) return;
    lastPublishedStatus = serialized;
    if (viewers.size === 0) return;
    const payloadBase64 = Buffer.from(serialized).toString('base64');
    for (const viewer of viewers) viewer.emitStatus(payloadBase64);
  }

  function publish(capture: Pick<Capture, 'png' | 'geometry' | 'nativeGeometry'>): void {
    latest = capture;
    let frame: Uint8Array | undefined;
    let frameBase64: string | undefined;
    let originalBase64: string | undefined;
    const encodeBase64 = (useOriginal: boolean): string => {
      if (useOriginal) {
        return originalBase64 ??= capture.png.toString('base64');
      }
      if (frameBase64 === undefined) {
        const bytes = frame!;
        frameBase64 = bytes === capture.png
          ? (originalBase64 ??= capture.png.toString('base64'))
          : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
      }
      return frameBase64;
    };
    for (const viewer of viewers) {
      if (viewer.paused || !viewer.ready || viewer.nowMs() < viewer.nextFrameAt) continue;
      frame ??= capture.nativeGeometry ? withComputerPngNativeGeometry(capture.png, capture.nativeGeometry) : capture.png;
      viewer.emit(frame, capture.png, encodeBase64);
    }
  }
  async function observe(requestedBy: 'agent' | 'human' = 'agent', signal?: AbortSignal): Promise<Capture> {
    signal?.throwIfAborted();
    if (closed) throw new Error('capture_source_unavailable');
    if (requestedBy === 'agent') { agentCaptures += 1; publishStatus(); }
    try {
      const epoch = control.getStatus().controlEpoch;
      const capture = await readDriver(async native => {
        signal?.throwIfAborted();
        const prepared = await native.prepareCapture(input.target, { signal });
        signal?.throwIfAborted();
        if (closed) throw new Error('capture_source_unavailable');
        if (!control.observe(epoch)) throw new ComputerDriverError('stale_capture');
        native.bindCapture(prepared.binding);
        return prepared.capture;
      });
      modelCaptureId = capture.captureId;
      modelCapture = { geometry: capture.geometry, accessibility: capture.accessibility };
      publish(capture);
      return { ...capture, provider };
    } finally { if (requestedBy === 'agent') { agentCaptures -= 1; publishStatus(); } }
  }
  function observeFrame(): Promise<void> {
    // Stream startup and acknowledged demand join the same native frame read.
    framePending ??= (async () => {
      if (closed) throw new Error('capture_source_unavailable');
      const readFrame = () => readDriver(native => native.captureFrame(input.target));
      // When the driver program ended by itself, the picture goes on with the new one.
      const frame = await readFrame().catch(error => driver || closed ? Promise.reject(error) : readFrame());
      if (closed) throw new Error('capture_source_unavailable');
      publish(frame);
    })().finally(() => { framePending = null; });
    return framePending;
  }

  function reportCloseFailure(error: unknown): void {
    logger.warn('[computer] closing the source failed', { failureCause: projectActionFailureCauseV1(error, 'computer.close') });
  }

  async function endCaptureAndViewers(reason: string, endCapture = input.onCaptureEnded): Promise<void> {
    try {
      // Keep viewers until they receive the final recording status.
      await endCapture?.(sourceId);
    } catch (error) {
      logger.warn('[computer] recording cleanup failed', { failureCause: projectActionFailureCauseV1(error, 'recording.cleanup') });
    }
    for (const viewer of viewers) viewer.fail(reason);
    viewers.clear();
  }

  function retireLostTarget(reason: ComputerTargetLossReason): void {
    void (input.onCaptureEnded ? input.onCaptureEnded(sourceId, reason) : close(reason)).catch(reportCloseFailure);
  }

  async function close(reason?: ComputerTargetLossReason, endCapture?: (sourceId: string) => Promise<void>) {
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    const inputDrained = control.close();
    await endCaptureAndViewers(reason ?? 'capture_stopped', endCapture);
    const completion = await inputDrained;
    // Failed initialization already closes its transport in the native boundary.
    const native = driver ? await driver.catch(() => null) : null;
    await native?.close();
    // Process retirement settles the read. Stream start or scheduling owns its failure.
    await framePending?.catch(() => undefined);
    modelCaptureId = null;
    modelCapture = null;
    return { completion };
  }

  function schedule(): void {
    if (closed || timer || framePending) return;
    const active = [...viewers].filter(viewer => !viewer.paused && viewer.ready);
    if (!active.length) return;
    const delay = Math.min(...active.map(viewer => Math.max(0, viewer.nextFrameAt - viewer.nowMs())));
    // Uncapped frames advance on capture completion and viewer acknowledgement, never a polling timer.
    if (delay === 0) {
      void observeFrame().then(schedule, error => {
        if (closed) return;
        const reason = captureFailureReason(error);
        if (isComputerTargetLossReason(reason)) {
          retireLostTarget(reason);
        } else {
          // A failed capture can end its viewers without proving that the selection is lost.
          framePending = endCaptureAndViewers(reason).finally(() => { framePending = null; });
        }
      });
    } else {
      // Only an explicit admitted FPS cap supplies a deadline.
      timer = setTimeout(() => { timer = null; schedule(); }, delay);
      timer.unref?.();
    }
  }

  async function execute(captureId: string | null, requestedOperation: ComputerInputOperationV1, requestedBy: 'agent' | 'human',
    signal?: AbortSignal, coordinateSpace?: ComputerInputRequestV1['coordinateSpace']): Promise<ComputerActionResultV1> {
    const identity = { target: input.target, sourceId, provider };
    if (requestedBy === 'agent' && access === 'see') return { ...identity, status: 'failed', code: 'computer_access_read_only' };
    if ((requestedBy === 'agent' || requestedOperation.kind === 'element' || coordinateSpace) && captureId !== modelCaptureId) {
      return { ...identity, status: 'failed', code: requestedOperation.kind === 'element' ? 'computer_element_stale' : 'stale_capture' };
    }
    const placed = coordinateSpace && modelCapture
      ? capturePixelOperation(requestedOperation, modelCapture.geometry) : requestedOperation;
    if (!placed) return { ...identity, status: 'failed', code: 'point_outside_capture' };
    // The DOM names the space bar by its character; native drivers name the key.
    const operation = placed.kind === 'press' && placed.key === ' ' ? { ...placed, key: 'space' } : placed;
    const clicked = requestedBy === 'agent' && operation.kind === 'click' && modelCapture
      ? clickedTarget(modelCapture, operation) : undefined;
    const targetLabel = clicked?.label;
    const outcome = await control.execute<ComputerDriverInputResult>({ requestedBy, signal,
      async effect(abortSignal) {
        if (abortSignal.aborted) return { status: 'interrupted', completion: 'known', inputResult: null } as const;
        if (requestedBy === 'agent') {
          // Keyboard focus is not exposed by the pinned native accessibility contract.
          inputActivity = { kind: operation.kind, ...(targetLabel ? { targetLabel } : {}) };
          activeTarget = clicked;
          publishStatus();
        }
        try {
          const native = await getDriver();
          if (abortSignal.aborted) return { status: 'interrupted', completion: 'known', inputResult: null } as const;
          // Atomic native input is drained; AbortSignal must never discard its physical settlement.
          return await native.input(input.target, captureId, operation, { signal: abortSignal });
        } finally { if (requestedBy === 'agent') { inputActivity = undefined; activeTarget = undefined; publishStatus(); } }
      },
      classifyCompletion: value => value.status === 'interrupted' ? value.completion : 'known',
    });
    if (!outcome.ok) return { ...identity, status: 'failed', code: outcome.errorCode };
    const presentation = targetLabel ? { targetLabel } : {};
    const settlement = outcome.value;
    const interruption = outcome.reason === 'human_interrupted' || outcome.reason === 'user_canceled'
      ? { interruptionCause: outcome.reason } : {};
    if (outcome.interrupted && settlement.status !== 'interrupted') return {
      ...identity, ...presentation, ...interruption, status: 'interrupted', completion: outcome.completion, inputResult: settlement,
      ...(settlement.status === 'failed' ? { code: settlement.code } : {}),
    };
    return { ...identity, ...presentation, ...settlement, ...interruption };
  }

  const adapter: MachineLiveStreamCaptureAdapter = {
    async start(startInput) {
      if (closed) return { ok: false, reasonCode: 'capture_source_unavailable' };
      let failInput: (reason: string) => void = () => undefined;
      let pendingInput = Promise.resolve();
      let stopped = false;
      let viewer: Viewer | undefined;
      const captureAdapter = createSimulatorFrameProducerCaptureAdapter({ sourceId, sourceCodecs: ['image.frame.v1'], producer: {
        async start({ emitFrame, fail, getPayloadByteLimit, reportInputFailure }) {
          failInput = reportInputFailure;
          let lastEmittedPng: Uint8Array | null = null;
          const activeViewer: Viewer = { fps: startInput.caps.maxFramesPerSecond, paused: false, ready: true, nextFrameAt: 0,
            nowMs: startInput.nowMs,
            clearLastFrame() { lastEmittedPng = null; },
            emit(png, original, encodeBase64) {
              if (this.fps === undefined) this.ready = false;
              else this.nextFrameAt = this.nowMs() + 1000 / this.fps;
              const frame = { codecId: 'image.frame.v1', keyframe: true } as const;
              const limit = png === original ? undefined : getPayloadByteLimit(frame);
              const useOriginal = limit !== undefined && png.byteLength > limit;
              const payloadBytes = useOriginal ? original : png;
              // Skip identical static frames only on FPS-paced viewers; uncapped viewers are strictly ack-paced.
              if (this.fps !== undefined && lastEmittedPng !== null
                && lastEmittedPng.byteLength === payloadBytes.byteLength
                && Buffer.compare(lastEmittedPng, payloadBytes) === 0) {
                return;
              }
              lastEmittedPng = payloadBytes;
              emitFrame({ ...frame, payload: encodeBase64(useOriginal) });
            }, emitStatus(payloadBase64) {
              emitFrame({ codecId: 'image.frame.v1', payloadKind: 'metadata', payload: payloadBase64 });
            }, fail };
          viewer = activeViewer;
          viewers.add(activeViewer);
          try {
            await observeFrame();
          } catch (error) {
            viewers.delete(activeViewer);
            const reasonCode = captureFailureReason(error);
            if (!closed && isComputerTargetLossReason(reasonCode)) {
              // Recorder startup can be a viewer here. Let it settle before its owner's close joins it.
              retireLostTarget(reasonCode);
            }
            throw { reasonCode };
          }
          activeViewer.emitStatus(Buffer.from(JSON.stringify(status())).toString('base64'));
          if (recordingStatus) activeViewer.emitStatus(Buffer.from(JSON.stringify({ ...status(), recording: recordingStatus })).toString('base64'));
          schedule();
          return {
            stop() { stopped = true; viewers.delete(activeViewer); if (!viewers.size && timer) { clearTimeout(timer); timer = null; } },
            pause() { activeViewer.paused = true; return { ok: true } as const; },
            resume() { lastEmittedPng = null; activeViewer.paused = false; activeViewer.ready = true; schedule(); return { ok: true } as const; },
            requestKeyframe() { lastEmittedPng = null; activeViewer.ready = true; schedule(); return { ok: true } as const; },
          };
        },
      } });
      const result = await captureAdapter.start({ ...startInput, offerFrame(frame) {
        const offered = startInput.offerFrame(frame);
        if (!offered.ok && offered.reasonCode === 'backpressure_window_exhausted' && viewer) {
          viewer.ready = false;
          viewer.clearLastFrame();
        }
        return offered;
      } });
      if (!result.ok) return result;
      return { ok: true, session: { ...result.session,
        applyControl(controlMessage) {
          const applied = result.session.applyControl?.(controlMessage) ?? { ok: false, reasonCode: 'invalid_control' };
          if (applied.ok && controlMessage.kind === 'ack' && viewer) {
            // Credit remains transport-owned; a successfully admitted ack wakes the producer.
            viewer.ready = controlMessage.windowFrames !== 0 && controlMessage.windowBytes !== 0;
            schedule();
          }
          return applied;
        },
        applySidebandControl(sideband) {
          if (sideband.sourceId !== sourceId || sideband.streamId !== startInput.streamId) return { ok: false, reasonCode: 'invalid_control' };
          if (stopped || closed) return { ok: false, reasonCode: 'capture_stopped' };
          const operation = viewerOperation(sideband, latest);
          if (!operation || !latest) return result.session.applySidebandControl?.(sideband) ?? { ok: false, reasonCode: 'input_not_supported' };
          const viewedGeometry = latest.geometry;
          const status = control.getStatus();
          if (operation.kind === 'move' && (status.controller !== 'human' || status.stopping || status.uncertain)) {
            return { ok: false, reasonCode: 'invalid_control' };
          }
          // Bind accepted input to this human hold. Drain in queue order so a later
          // input on the same hold cannot interrupt an earlier human action.
          const takeover = status.controller === 'human' ? undefined : control.takeOver();
          const epoch = control.getStatus().controlEpoch;
          pendingInput = pendingInput.then(async () => {
            if (stopped) return;
            if (control.getStatus().controlEpoch !== epoch) { failInput('stale_capture'); return; }
            const drain = await (takeover ?? control.takeOver());
            if (stopped) return;
            if (drain.completion === 'unknown') { failInput('human_input_interruption_uncertain'); return; }
            if (control.getStatus().controlEpoch !== epoch) { failInput('stale_capture'); return; }
            let captureId: string | null = null;
            if (operation.kind === 'click' || operation.kind === 'move' || operation.kind === 'drag' || operation.kind === 'wheel') {
              const native = await getDriver();
              const { capture, binding } = await native.prepareCapture(input.target, { includeAccessibility: false });
              if (stopped) return;
              if (JSON.stringify(capture.geometry) !== JSON.stringify(viewedGeometry) || !control.observe(epoch)) { failInput('stale_capture'); return; }
              native.bindCapture(binding);
              captureId = capture.captureId;
            }
            const outcome = await execute(captureId, operation, 'human');
            if (outcome.status === 'failed') failInput(outcome.code);
            else if (outcome.status === 'interrupted') failInput(outcome.code ?? (outcome.completion === 'unknown'
              ? 'human_input_interruption_uncertain' : 'human_input_failed'));
          }).catch(() => failInput('human_input_failed'));
          return { ok: true };
        },
      } };
    },
  };
  return { inputControl: control, sourceIdentity, desktopKey: input.desktopKey, holder: input.holder, target: input.target, sourceId, get provider() { return provider; }, adapter, access,
    isClosed: () => closed,
    get title() { return title; },
    get appName() { return appName; },
    async resolveTarget() {
      if (closed) throw new ComputerDriverError('closed');
      // Unknown input settlement quarantines this retained process, not the
      // installed driver. Keep its proven selection and authoritative uncertain
      // status readable until admitted target selection retires the process.
      if (control.getStatus().uncertain) return { target: input.target, title, ...(appName ? { appName } : {}) };
      const target = (await readDriver(native => native.listTargets())).find(entry =>
        computerTargetKey(entry.target) === computerTargetKey(input.target));
      if (target) {
        title = target.title ?? '';
        appName = target.appName;
        return target;
      }
      const { target: shared } = input;
      if (shared.kind !== 'window') return;
      try {
        await readDriver(native => native.probeWindow(shared));
      } catch (error) {
        const reason = readActionErrorCodeV1(error);
        if (isComputerTargetLossReason(reason)) throw error;
        return;
      }
      return { target: input.target, title, ...(appName ? { appName } : {}) };
    },
    consentGranted: () => consentGranted,
    grantConsent: () => { consentGranted = true; },
    captureMedia: () => captureMedia,
    setCaptureMedia: (captureId: string, media: NonNullable<typeof captureMedia>['captureMedia']) => { captureMedia = { captureId, captureMedia: media }; },
    observe,
    input: (captureId: string, operation: ComputerInputOperationV1, requestedBy: 'agent' | 'human', signal?: AbortSignal,
      coordinateSpace?: ComputerInputRequestV1['coordinateSpace']) => execute(captureId, operation, requestedBy, signal, coordinateSpace),
    async clipboard(operation: ComputerClipboardOperationV1, requestedBy: 'agent' | 'human', signal?: AbortSignal): Promise<ComputerClipboardResultV1> {
      signal?.throwIfAborted();
      if (requestedBy === 'human') {
        const drain = await control.takeOver();
        if (drain.completion === 'unknown') return { ok: false, code: 'human_input_interruption_uncertain' };
      }
      const result = await control.execute({ requestedBy, signal,
        effect: async abortSignal => {
          if (abortSignal.aborted) return { ok: false, code: 'canceled' } as const;
          const native = await getDriver();
          return native.clipboard ? await native.clipboard(input.target, operation, { signal: abortSignal })
            : { ok: false, code: 'clipboard_not_supported' } as const;
        },
        classifyCompletion: () => 'known',
      });
      return result.ok ? result.value : { ok: false, code: result.errorCode };
    },
    status,
    publishRecordingStatus(recording: NonNullable<ComputerControlStatusResponseV1['recording']>,
      failure?: ComputerControlStatusResponseV1['recordingFailure']) {
      if (!failure && recordingStatus?.recordingId === recording.recordingId
        && recordingStatus.status === recording.status) return;
      recordingStatus = recording;
      // Preserve the plain control status for readers whose strict schema predates recording fields.
      if (viewers.size === 0) return;
      const payloadBase64 = Buffer.from(JSON.stringify({ ...status(), recording, ...(failure ? { recordingFailure: failure } : {}) })).toString('base64');
      for (const viewer of viewers) viewer.emitStatus(payloadBase64);
    },
    async readStatus(): Promise<ComputerControlStatusResponseV1> {
      // Retired/quarantined sources cannot read fresh OS grants. Their control
      // fact remains readable without starting or reviving a native process.
      if (closed || control.getStatus().uncertain) return status();
      try {
        const grants = await readDriver(native => native.checkPermissions());
        return { ...status(), grants };
      } catch (error) {
        if (control.getStatus().uncertain) return status();
        throw error;
      }
    },
    interrupt: () => control.takeOver(),
    handBack: () => control.handBack(),
    close,
  };
}

function clickedTarget(capture: Readonly<{ geometry: ComputerCaptureGeometryV1;
  accessibility: Readonly<{ nodes: readonly ComputerAccessibilityNodeV1[] }> }>,
  operation: Extract<ComputerInputOperationV1, { kind: 'click' }>): BrowserActiveTargetV1 | undefined {
  const geometry = capture.geometry;
  // Native accessibility bounds are absolute screen coordinates, not delivered PNG pixels.
  const candidates = capture.accessibility.nodes.flatMap(node => {
    if (!node.bounds) return [];
    const rect = { x: (node.bounds.x - geometry.originX) / geometry.scaleX,
      y: (node.bounds.y - geometry.originY) / geometry.scaleY,
      width: node.bounds.width / geometry.scaleX, height: node.bounds.height / geometry.scaleY };
    if (operation.x < rect.x || operation.y < rect.y || operation.x >= rect.x + rect.width || operation.y >= rect.y + rect.height) return [];
    const normalized = normalizeBrowserActiveTargetRect(rect, { width: geometry.captureWidth, height: geometry.captureHeight });
    if (!normalized) return [];
    // A native name identical to its field value is not independent presentation evidence.
    // Icons and embedded objects arrive as U+FFFC; a name made only of them says nothing to a person.
    const readable = node.name?.replaceAll('\uFFFC', '').trim();
    const name = readable && node.name !== node.value ? readable : undefined;
    const target = BrowserActiveTargetV1Schema.safeParse({ ...normalized, ...(name ? { label: name } : {}) });
    return [{ area: rect.width * rect.height, target: target.success ? target.data : normalized }];
  });
  candidates.sort((left, right) => left.area - right.area);
  return candidates[0]?.target;
}

function capturePixelOperation(operation: ComputerInputOperationV1, geometry: ComputerCaptureGeometryV1): ComputerInputOperationV1 | null {
  const { captureWidth, captureHeight } = geometry;
  const inRange = (value: number) => value >= 0 && value <= 1000;
  const x = (value: number) => Math.round(value * (captureWidth - 1) / 1000);
  const y = (value: number) => Math.round(value * (captureHeight - 1) / 1000);
  switch (operation.kind) {
    case 'move':
    case 'click':
    case 'wheel':
      return inRange(operation.x) && inRange(operation.y) ? { ...operation, x: x(operation.x), y: y(operation.y) } : null;
    case 'drag':
      return [operation.fromX, operation.fromY, operation.toX, operation.toY].every(inRange)
        ? { ...operation, fromX: x(operation.fromX), fromY: y(operation.fromY), toX: x(operation.toX), toY: y(operation.toY) } : null;
    default:
      return operation;
  }
}

function viewerOperation(control: MachineLiveStreamControlSidebandV1, capture: { geometry: { captureWidth: number; captureHeight: number } } | null): ComputerInputOperationV1 | null {
  if (control.kind === 'keyboard_text') return { kind: 'type', text: control.text };
  if (control.kind === 'keyboard_key') return { kind: 'press', key: control.key, ...(control.modifiers ? { modifiers: control.modifiers } : {}) };
  if (!capture) return null;
  const { captureWidth: width, captureHeight: height } = capture.geometry;
  if (control.kind === 'tap') return { kind: 'click', x: control.x * width, y: control.y * height,
    ...(control.button ? { button: control.button } : {}), ...(control.clickCount ? { clickCount: control.clickCount } : {}),
    ...(control.modifiers ? { modifiers: control.modifiers } : {}) };
  if (control.kind === 'move') return { kind: 'move', x: control.x * width, y: control.y * height };
  if (control.kind === 'wheel') return { kind: 'wheel', x: control.x * width, y: control.y * height, deltaX: control.deltaX, deltaY: control.deltaY };
  if (control.kind === 'drag') return { kind: 'drag', fromX: control.fromX * width, fromY: control.fromY * height,
    toX: control.toX * width, toY: control.toY * height };
  return null;
}
