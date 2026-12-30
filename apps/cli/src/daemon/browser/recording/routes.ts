import { DaemonBrowserRecordingCancelInputV1Schema, DaemonBrowserRecordingCleanupInputV1Schema, DaemonBrowserRecordingCleanupResultV1Schema, DaemonBrowserRecordingListInputV1Schema, DaemonBrowserRecordingListResponseV1Schema, DaemonBrowserRecordingStartInputV1Schema, DaemonBrowserRecordingStartResultV1Schema, DaemonBrowserRecordingStatusInputV1Schema, DaemonBrowserRecordingStatusResponseV1Schema, DaemonBrowserRecordingStopInputV1Schema, DaemonBrowserRecordingStopResultV1Schema, DaemonBrowserRecordingTerminalResultV1Schema } from '@happier-dev/protocol/browser/recording/v1';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import type { BrowserRecordingCapabilities, BrowserRecordingSessionV1, DaemonBrowserRecordingCancelInputV1, DaemonBrowserRecordingCleanupInputV1, DaemonBrowserRecordingCleanupResultV1, DaemonBrowserRecordingListInputV1, DaemonBrowserRecordingStartInputV1, DaemonBrowserRecordingStartResultV1, DaemonBrowserRecordingStatusInputV1, DaemonBrowserRecordingStopInputV1, DaemonBrowserRecordingStopResultV1, DaemonBrowserRecordingTerminalResultV1 } from '@happier-dev/protocol';

import type { RecordingStopContext, BrowserRecordingDaemonService } from '../../recording/service';
import type { RecordingOperationContext } from '../../recording/sessionMediaHost';
import { deriveSessionBrowserProfileId } from '../profiles/store';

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

export type BrowserRecordingRoutes = Readonly<{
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

  return {
    async startRecording(rawStartInput, context) {
      const startInput = DaemonBrowserRecordingStartInputV1Schema.parse(rawStartInput);
      const startContext = await input.resolveStartContext(startInput);
      const result = await input.service.startRecording({
        ...startInput,
        profileId: startInput.profileId ?? deriveSessionBrowserProfileId(startInput.browserSessionId),
        ...(startContext.outputMimeType ? { mimeType: startContext.outputMimeType } : {}),
        browserRecordingEnabled: startContext.browserRecordingEnabled,
        recordingCapabilities: startContext.recordingCapabilities,
        ...(startContext.captureSourceAvailable === true ? { captureSourceAvailable: true } : {}),
      }, context);
      return DaemonBrowserRecordingStartResultV1Schema.parse(result);
    },

    async stopRecording(rawStopInput, context) {
      const stopInput = DaemonBrowserRecordingStopInputV1Schema.parse(rawStopInput);
      const { expectedView, ...stop } = stopInput;
      const result = await input.service.stopRecording({
        ...stop,
        ...(expectedView ? { expectedTargetKey: browserViewKey(expectedView) } : {}),
      }, context);
      return DaemonBrowserRecordingStopResultV1Schema.parse(result);
    },

    async cancelRecording(rawCancelInput) {
      const cancelInput = DaemonBrowserRecordingCancelInputV1Schema.parse(rawCancelInput);
      const result = await input.service.cancelRecording(cancelInput);
      return DaemonBrowserRecordingTerminalResultV1Schema.parse(result);
    },

    async getRecordingStatus(rawStatusInput) {
      const statusInput = DaemonBrowserRecordingStatusInputV1Schema.parse(rawStatusInput);
      const recording = input.service.getRecordingStatus(statusInput.recordingId);
      return DaemonBrowserRecordingStatusResponseV1Schema.parse({
        protocolVersion: 1,
        recording,
      }).recording;
    },

    async listRecordingsForView(rawListInput) {
      const listInput = DaemonBrowserRecordingListInputV1Schema.parse(rawListInput);
      const recordings = input.service.listRecordingsForView(listInput);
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
