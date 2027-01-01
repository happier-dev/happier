import { randomUUID } from 'node:crypto';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as ids, type ComputerRecordingActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { computerSourceIdentityKeyV1, type ComputerSourceIdentityV1 } from '@happier-dev/protocol/computer/v1';
import { ComputerRecordingSessionV1Schema, type ComputerRecordingCapturePreparedV1, type ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';
import { DEFAULT_BROWSER_RECORDING_CAPABILITIES } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { z } from 'zod/mini';
import type { COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/computer';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { configuration } from '@/configuration';
import type { DirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { createFileTransferPayloadSource, resolveTransferPayloadManifestHash, resolveTransferPayloadSizeBytes } from '@/machines/transfer/transferPayloadSource';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createRecordingDaemonService, type RecordingStartInput } from '../recording/service';
import { createBrowserRecordingStreamFrameCaptureAdapter, type BrowserRecordingStreamFrameEncoderFactory } from '../recording/stream';
import { createFfmpegBrowserRecordingStreamFrameEncoderFactory, RECORDING_VIDEO_MIME_TYPE } from '../recording/ffmpegStreamEncoder';
import { createBrowserRecordingSessionMediaWriter, type BrowserRecordingSessionMediaWriterOptions } from '../recording/sessionMediaWriter';
import { createBrowserRecordingAttachToComposer } from '../recording/attachToComposer';
import type { MachineLiveStreamCaptureRegistry } from '../peer/mediation/stream/captureRegistry';
import type { ComputerCaptureSource } from './source';
import type { RecordingStopContext } from '../recording/service';
import type { RecordingOperationContext } from '../recording/sessionMediaHost';

export type ComputerRecordingOptions = Readonly<{
  workingDirectory?: string;
  encoderFactory?: BrowserRecordingStreamFrameEncoderFactory;
  admitSave?: BrowserRecordingSessionMediaWriterOptions<ComputerRecordingSessionV1>['admitSave'];
  resolveWorkingDirectory?: BrowserRecordingSessionMediaWriterOptions<ComputerRecordingSessionV1>['resolveWorkingDirectory'];
  commitAttachment?: BrowserRecordingSessionMediaWriterOptions<ComputerRecordingSessionV1>['commitAttachment'];
  readTransferLifecycle?: () => Pick<DirectTransferServerLifecycle, 'publishTransferWhenReady' | 'clearPublishedTransfer'> | null;
}>;
export type ComputerRecordingActionInput = z.infer<(typeof COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS)[ComputerRecordingActionIdV1]>;
type SessionDestination = Pick<Extract<ComputerRecordingSessionV1, { mediaTarget: unknown }>, 'mediaTarget'>;
type CaptureDestination = Pick<Extract<ComputerRecordingSessionV1, { destination: unknown }>, 'destination'>;
type StartInput = RecordingStartInput & Pick<ComputerRecordingSessionV1, 'machineId' | 'sourceId' | 'sourceIdentity' | 'desktopKey' | 'target'>
  & (SessionDestination | CaptureDestination);
type RecordingDispatchContext = RecordingStopContext & Pick<RpcActionExecutorContext, 'authority' | 'surface' | 'signal'>;

/** Computer supplies only identity, admission and an existing frame source to the shared recorder. */
export function createComputerRecording(input: Readonly<{
  machineId: string; registry: MachineLiveStreamCaptureRegistry; options?: ComputerRecordingOptions;
}>) {
  const workingDirectory = input.options?.workingDirectory ?? configuration.happyHomeDir;
  const controlFor = (recording: { sourceId: string }) => {
    const resolved = input.registry.resolve({ sourceId: recording.sourceId });
    return resolved.ok ? resolved.source.computer?.inputControl : undefined;
  };
  const writer = createBrowserRecordingSessionMediaWriter<ComputerRecordingSessionV1>({
    workingDirectory, pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
    resolveSessionMediaTarget(recording) {
      if ('mediaTarget' in recording) return recording.mediaTarget;
      throw new Error('Standalone captures have no Session media target.');
    },
    admitSave: input.options?.admitSave,
    resolveWorkingDirectory: input.options?.resolveWorkingDirectory,
    commitAttachment: input.options?.commitAttachment,
    resolveInputControl: controlFor,
  });
  const encoderFactory = input.options?.encoderFactory ?? createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory });
  const service = createRecordingDaemonService<ComputerRecordingSessionV1, StartInput, { sourceId: string }>({
    mediaWriter: writer, resolveInputControl: controlFor,
    captureAdapters: [createBrowserRecordingStreamFrameCaptureAdapter<ComputerRecordingSessionV1>({
      captureRegistry: input.registry, sourceMachineId: input.machineId, resolveInputControl: controlFor,
      encoderFactory,
    })],
    model: {
      parseSession: value => ComputerRecordingSessionV1Schema.parse(projectNativeJsonValueForTransport(value)),
      targetKey: target => target.sourceId,
      startUnavailable: () => null,
      sessionFields: start => ({ machineId: start.machineId, sourceId: start.sourceId,
        sourceIdentity: start.sourceIdentity, desktopKey: start.desktopKey, target: start.target,
        ...('mediaTarget' in start ? { mediaTarget: start.mediaTarget } : { destination: start.destination }) }),
    },
  });
  const attach = createBrowserRecordingAttachToComposer<ComputerRecordingSessionV1>({
    routes: { getRecordingStatus: async ({ recordingId }) => service.getRecordingStatus(recordingId) },
    resolveInputControl: controlFor,
    attachToComposer: request => writer.attachToComposer!(request),
  });
  service.subscribeStorageChanges((failure, recordingId) => {
    const recording = service.getRecordingStatus(recordingId);
    if (!recording) return;
    const source = input.registry.resolve({ sourceId: recording.sourceId });
    const current = service.getActiveRecordingForView(recording) ?? recording;
    if (source.ok) source.source.computer?.publishRecordingStatus({
      recordingId: current.recordingId, status: current.status,
    }, failure);
  });

  const belongsTo = (recording: ComputerRecordingSessionV1, sourceIdentity: ComputerSourceIdentityV1,
    sourceId: string, desktopKey: string | undefined, requesterAccountId: string | undefined) =>
    recording.sourceId === sourceId
    && recording.desktopKey === desktopKey
    && computerSourceIdentityKeyV1(recording.sourceIdentity) === computerSourceIdentityKeyV1(sourceIdentity)
    && (!('destination' in recording) || requesterAccountId !== undefined
      && service.readCaptureRequesterAccountId(recording.recordingId) === requesterAccountId);
  return {
    service,
    async start(request: ComputerRecordingActionInput, source: ComputerCaptureSource, context?: RecordingOperationContext,
      requesterAccountId?: string) {
      if (!('retentionClass' in request)) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' } as const;
      }
      // Session media custody belongs to the invoking Session. A machine-only
      // desktop admission does not grant transcript mutation in an arbitrary Session.
      if ('mediaTarget' in request) {
        if (source.sourceIdentity.kind !== 'session') {
          return { ok: false, errorCode: 'computer_session_required', error: 'computer_session_required' } as const;
        }
        if (request.mediaTarget.sessionId !== source.sourceIdentity.sessionId) {
          return { ok: false, errorCode: 'computer_session_mismatch', error: 'computer_session_mismatch' } as const;
        }
      } else if (!requesterAccountId) {
        return { ok: false, errorCode: 'access_denied', error: 'access_denied' } as const;
      }
      const resolved = input.registry.resolve({ sourceId: source.sourceId });
      // Use the producer's advertised cadence, or the shared output target when unspecified.
      const maxFps = (resolved.ok ? resolved.source.capabilities?.maxFramesPerSecond : undefined)
        ?? DEFAULT_BROWSER_RECORDING_CAPABILITIES.maxFps;
      return service.startRecording({ machineId: input.machineId, sourceId: source.sourceId,
        sourceIdentity: source.sourceIdentity, desktopKey: source.desktopKey, target: source.target,
        ...('mediaTarget' in request ? { mediaTarget: request.mediaTarget }
          : { destination: request.destination, captureRequesterAccountId: requesterAccountId }),
        captureKind: 'streamFrameCapture', captureSource: { kind: 'machineLiveStream', streamFamily: 'screen', sourceId: source.sourceId },
        recordingCapabilities: { maxFps }, mimeType: RECORDING_VIDEO_MIME_TYPE, retentionClass: request.retentionClass,
        durationMs: request.durationMs }, context);
    },
    async dispatch(actionId: ComputerRecordingActionIdV1, request: ComputerRecordingActionInput, sourceIdentity: ComputerSourceIdentityV1, desktopKey?: string, context?: RecordingDispatchContext, requesterAccountId?: string) {
      const sourceId = request.sourceId;
      const owns = (recording: ComputerRecordingSessionV1) => sourceId !== undefined
        && belongsTo(recording, sourceIdentity, sourceId, desktopKey, requesterAccountId);
      const isDraftExport = actionId === ids.attachToComposer && 'destination' in request && request.destination.kind === 'draft';
      const isPersonUi = context?.authority === 'present_user' && context.surface === 'ui' && requesterAccountId !== undefined;
      // Independent review of a finished standalone capture uses the admitted person's custody,
      // even when its old desktop and target are gone.
      if (!sourceId && (!isPersonUi || sourceIdentity.kind !== 'machine-person'
          || (actionId !== ids.list && actionId !== ids.discard && !isDraftExport))) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' } as const;
      }
      if (actionId === ids.list) return sourceId ? service.listRecordingsForView({ sourceId }).filter(owns)
        : service.listRetainedCapturesForRequester(requesterAccountId!);
      if (actionId === ids.cleanupExpired && sourceId) {
        return service.cleanupExpiredRecordings({ nowMs: Date.now(), target: { sourceId }, includeRecording: owns });
      }
      const candidate = 'recordingId' in request ? service.getRecordingStatus(request.recordingId) : null;
      const recording = sourceId ? candidate && owns(candidate) ? candidate : null
        : 'recordingId' in request ? (service.readRetainedCaptureForRequester(request.recordingId, requesterAccountId!)?.recording ?? null) : null;
      if (!recording) {
        if (actionId === ids.status) return null;
        return { ok: false, errorCode: 'computer_recording_missing', error: 'computer_recording_missing' } as const;
      }
      if (actionId === ids.status) return recording;
      if (actionId === ids.stop) return service.stopRecording({ recordingId: recording.recordingId,
        ...('expiresAtMs' in request && request.expiresAtMs !== undefined ? { expiresAtMs: request.expiresAtMs } : {}) }, context);
      if (actionId === ids.attachToComposer) {
        if (isDraftExport) {
          // The prepared export contains a download capability for the admitted person's editor.
          if (!isPersonUi) {
            return { ok: false, errorCode: 'access_denied', error: 'access_denied' } as const;
          }
          return attach({ recordingId: recording.recordingId }, async (recording) => {
            const storage = 'destination' in recording ? service.getStorageRecording(recording.recordingId) : null;
            if (!storage || (storage.expiresAtMs !== undefined && storage.expiresAtMs <= Date.now())) {
              return { ok: false, errorCode: 'computer_recording_missing', error: 'computer_recording_missing' } as const;
            }
            const transfer = input.options?.readTransferLifecycle?.();
            const unavailable = { ok: false, errorCode: 'computer_recording_transfer_unavailable', error: 'computer_recording_transfer_unavailable' } as const;
            if (!transfer) return unavailable;
            const transferId = `computer-recording:${randomUUID()}`;
            const signal = context.signal;
            const mimeType = recording.mimeType;
            const name = mimeType === 'video/mp4' ? 'Computer recording.mp4' : 'Computer recording.webm';
            const payloadSource = createFileTransferPayloadSource({ filePath: storage.path, name });
            try {
              const [manifestHash, sizeBytes] = await Promise.all([
                resolveTransferPayloadManifestHash(payloadSource), resolveTransferPayloadSizeBytes(payloadSource),
              ]);
              signal?.throwIfAborted();
              const published = await transfer.publishTransferWhenReady({
                transferId, requesterAccountId, payloadSource: { ...payloadSource, sizeBytes, manifestHash },
              });
              signal?.throwIfAborted();
              return { ok: true, status: 'capturePrepared', mimeType, prepared: {
                transferId, name, sizeBytes, manifestHash, expiresAt: published.expiresAt,
                endpointCandidates: [...published.endpointCandidates],
              } } satisfies ComputerRecordingCapturePreparedV1;
            } catch {
              transfer.clearPublishedTransfer(transferId, undefined, requesterAccountId);
              signal?.throwIfAborted();
              return unavailable;
            }
          });
        }
        return attach({ recordingId: recording.recordingId,
          ...('sessionId' in request && request.sessionId ? { sessionId: request.sessionId } : {}) });
      }
      return service.cancelRecording({ recordingId: recording.recordingId,
        reason: actionId === ids.discard ? 'user_discarded' : 'user_canceled' });
    },
    async closeSource(sourceId: string) {
      const current = service.getActiveRecordingForView({ sourceId });
      if (current) await service.endRecordingWithSource(current.recordingId);
    },
  };
}
