import { DaemonBrowserRecordingCancelInputV1Schema, DaemonBrowserRecordingCleanupInputV1Schema, DaemonBrowserRecordingCleanupResultV1Schema, DaemonBrowserRecordingListInputV1Schema, DaemonBrowserRecordingListResponseV1Schema, DaemonBrowserRecordingStartInputV1Schema, DaemonBrowserRecordingStartResultV1Schema, DaemonBrowserRecordingStatusInputV1Schema, DaemonBrowserRecordingStatusResponseV1Schema, DaemonBrowserRecordingStopInputV1Schema, DaemonBrowserRecordingStopResultV1Schema, DaemonBrowserRecordingTerminalResultV1Schema } from '@happier-dev/protocol/browser/recording/v1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import type { BrowserRecordingCapabilities, BrowserRecordingSessionV1, DaemonBrowserRecordingCancelInputV1, DaemonBrowserRecordingCleanupInputV1, DaemonBrowserRecordingCleanupResultV1, DaemonBrowserRecordingListInputV1, DaemonBrowserRecordingStartInputV1, DaemonBrowserRecordingStartResultV1, DaemonBrowserRecordingStatusInputV1, DaemonBrowserRecordingStopInputV1, DaemonBrowserRecordingStopResultV1, DaemonBrowserRecordingTerminalResultV1 } from '@happier-dev/protocol';

import type { BrowserRecordingOutcomeReasonV1, BrowserWorkflowFilmActionChapterV1 } from '@happier-dev/protocol/browser/recording/v1';
import type { RecordingStopContext, BrowserRecordingDaemonService } from '../../recording/service';
import type { RecordingOperationContext } from '../../recording/sessionMediaHost';
import { deriveSessionBrowserProfileId } from '../profiles/store';
import { logger } from '@/ui/logger';

export type BrowserRecordingStartContext = Readonly<{
  browserRecordingEnabled: boolean;
  recordingCapabilities: BrowserRecordingCapabilities;
  captureSourceAvailable?: boolean;
  /** Replaces the requested type; every video capture is stored in the encoder's one format. */
  outputMimeType?: string;
}>;

export type BrowserRecordingCleanupOptions = Readonly<{
  beforeEffect?: () => Promise<void>;
  includeRecording?: (recording: BrowserRecordingSessionV1) => boolean;
}>;

type RunFilmFailure = Readonly<{ kind: 'unavailable'; reason: BrowserRecordingOutcomeReasonV1 }>;
export type RunBrowserFilm = RunFilmFailure | Readonly<{
  kind: 'captured';
  recordingId: string;
  mime: string;
  path: string;
  originMs: number;
  chapters: readonly BrowserWorkflowFilmActionChapterV1[];
  discard(): Promise<void>;
}>;
export type RunBrowserFilmHandle = Readonly<{
  finish(onSourceStopped?: () => void): Promise<RunBrowserFilm>;
  discard(): Promise<void>;
}>;

export type BrowserRecordingRoutes = Readonly<{
  beginRunFilm?(start: DaemonBrowserRecordingStartInputV1, requesterAccountId: string): Promise<RunBrowserFilmHandle>;
  startRecording(input: DaemonBrowserRecordingStartInputV1, context?: RecordingOperationContext): Promise<DaemonBrowserRecordingStartResultV1>;
  stopRecording(input: DaemonBrowserRecordingStopInputV1, context?: RecordingStopContext): Promise<DaemonBrowserRecordingStopResultV1>;
  cancelRecording(input: DaemonBrowserRecordingCancelInputV1): Promise<DaemonBrowserRecordingTerminalResultV1>;
  getRecordingStatus(input: DaemonBrowserRecordingStatusInputV1): Promise<BrowserRecordingSessionV1 | null>;
  listRecordingsForView(input: DaemonBrowserRecordingListInputV1): Promise<readonly BrowserRecordingSessionV1[]>;
  cleanupExpiredRecordings(
    input: DaemonBrowserRecordingCleanupInputV1,
    options?: BrowserRecordingCleanupOptions,
  ): Promise<DaemonBrowserRecordingCleanupResultV1>;
}>;

export function createBrowserRecordingRoutes(input: Readonly<{
  service: BrowserRecordingDaemonService;
  resolveStartContext(
    startInput: DaemonBrowserRecordingStartInputV1,
  ): Promise<BrowserRecordingStartContext> | BrowserRecordingStartContext;
  now?: () => number;
}>): BrowserRecordingRoutes {
  const now = input.now ?? (() => Date.now());

  async function startRecording(startInput: DaemonBrowserRecordingStartInputV1, context?: RecordingOperationContext, captureRequesterAccountId?: string) {
    const startContext = await input.resolveStartContext(startInput);
    return input.service.startRecording({
      ...startInput,
      profileId: startInput.profileId ?? deriveSessionBrowserProfileId(startInput.browserSessionId),
      ...(startContext.outputMimeType ? { mimeType: startContext.outputMimeType } : {}),
      browserRecordingEnabled: startContext.browserRecordingEnabled,
      recordingCapabilities: startContext.recordingCapabilities,
      ...(startContext.captureSourceAvailable === true ? { captureSourceAvailable: true } : {}),
      ...(captureRequesterAccountId ? { captureRequesterAccountId } : {}),
    }, context);
  }

  const captureUnavailable = { kind: 'unavailable', reason: 'capture_unavailable' } as const;
  const privateCapture = (recordingId: string) => input.service.readCaptureRequesterAccountId(recordingId) !== undefined;
  const missing = { status: 'unavailable', reason: { code: 'browser_recording_missing', message: 'Browser recording is no longer available.' } } as const;
  return {
    async startRecording(rawStartInput, context) {
      return DaemonBrowserRecordingStartResultV1Schema.parse(await startRecording(DaemonBrowserRecordingStartInputV1Schema.parse(rawStartInput), context));
    },

    async beginRunFilm(start, requesterAccountId) {
      const started = await startRecording(start, undefined, requesterAccountId);
      if (started.status !== 'started') {
        logger.warn('[recording] Run film start refused', {
          browserSessionId: start.browserSessionId, viewId: start.viewId, reasonCode: started.reason.code,
        });
        return { finish: async () => captureUnavailable, discard: async () => {} };
      }
      const { recordingId } = started.recording;
      const finish = async (onSourceStopped?: () => void): Promise<RunBrowserFilm> => {
        const result = await input.service.stopRecording({ recordingId, automatic: true, onSourceStopped });
        if (result.status === 'failed' || result.status === 'unavailable') {
          logger.warn('[recording] Run film stop refused', { recordingId,
            reasonCode: result.status === 'failed' ? result.reason : result.reason.code });
          return result.status === 'failed' ? { kind: 'unavailable', reason: result.reason } : captureUnavailable;
        }
        const capture = input.service.readRetainedCaptureForRequester(recordingId, requesterAccountId);
        if (!capture) {
          logger.warn('[recording] Run film capture unavailable after stop', { recordingId });
          return captureUnavailable;
        }
        return { kind: 'captured', recordingId, path: capture.path, originMs: capture.originMs, mime: capture.recording.mimeType,
          chapters: capture.chapters, discard: () => input.service.discardStorageRecording({ recordingId }) };
      };
      return { finish, discard: async () => {
        await input.service.cancelRecording({ recordingId, reason: 'user_discarded' });
      } };
    },

    async stopRecording(rawStopInput, context) {
      const stopInput = DaemonBrowserRecordingStopInputV1Schema.parse(rawStopInput);
      const { expectedView, ...stop } = stopInput;
      if (privateCapture(stop.recordingId)) return missing;
      const result = await input.service.stopRecording({
        ...stop,
        ...(expectedView ? { expectedTargetKey: browserViewKey(expectedView) } : {}),
      }, context);
      return DaemonBrowserRecordingStopResultV1Schema.parse(result);
    },

    async cancelRecording(rawCancelInput) {
      const cancelInput = DaemonBrowserRecordingCancelInputV1Schema.parse(rawCancelInput);
      if (privateCapture(cancelInput.recordingId)) return missing;
      const result = await input.service.cancelRecording(cancelInput);
      return DaemonBrowserRecordingTerminalResultV1Schema.parse(result);
    },

    async getRecordingStatus(rawStatusInput) {
      const statusInput = DaemonBrowserRecordingStatusInputV1Schema.parse(rawStatusInput);
      const recording = privateCapture(statusInput.recordingId) ? null : input.service.getRecordingStatus(statusInput.recordingId);
      return DaemonBrowserRecordingStatusResponseV1Schema.parse({
        protocolVersion: 1,
        recording,
      }).recording;
    },

    async listRecordingsForView(rawListInput) {
      const listInput = DaemonBrowserRecordingListInputV1Schema.parse(rawListInput);
      const recordings = input.service.listRecordingsForView(listInput).filter(recording => !privateCapture(recording.recordingId));
      return DaemonBrowserRecordingListResponseV1Schema.parse({
        protocolVersion: 1,
        recordings,
      }).recordings;
    },

    async cleanupExpiredRecordings(rawCleanupInput, options) {
      // Maintenance admission is an in-process effect guard, never wire request data.
      const cleanupInput = DaemonBrowserRecordingCleanupInputV1Schema.parse(rawCleanupInput);
      const result = await input.service.cleanupExpiredRecordings({
        nowMs: cleanupInput.nowMs ?? now(),
        ...(options?.beforeEffect ? { beforeEffect: options.beforeEffect } : {}),
        ...(options?.includeRecording ? { includeRecording: options.includeRecording } : {}),
      });
      return DaemonBrowserRecordingCleanupResultV1Schema.parse(result);
    },
  };
}
