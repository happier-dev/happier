import {
  getOptionalHappierAudioStreamNativeModule,
  supportsVoiceFileRecording,
} from './HappierAudioStreamNative';
import type { HappierAudioStreamNativeModule } from './HappierAudioStreamNative.types';

export type VoiceFileRecording = Readonly<{
  start: () => Promise<void>;
  setMuted: (muted: boolean) => Promise<void>;
  stop: () => Promise<string | null>;
}>;

export function createVoiceFileRecording(
  nativeModule: HappierAudioStreamNativeModule | null = getOptionalHappierAudioStreamNativeModule(),
): VoiceFileRecording | null {
  if (!supportsVoiceFileRecording(nativeModule)) return null;
  let recordingId: string | null = null;
  let stopping: Promise<string | null> | null = null;

  return Object.freeze({
    start: async () => {
      if (recordingId !== null) throw new Error('voice_file_recording_already_active');
      const started = await nativeModule.startFileRecording({ format: 'm4a' });
      recordingId = started.recordingId;
    },
    setMuted: async (muted) => {
      const activeRecordingId = recordingId;
      if (!activeRecordingId) return;
      await nativeModule.setFileRecordingMuted({ recordingId: activeRecordingId, muted });
    },
    stop: () => {
      if (stopping) return stopping;
      const activeRecordingId = recordingId;
      if (!activeRecordingId) return Promise.resolve(null);
      // Only an acknowledged native stop releases the handle; a rejected stop keeps it for a retry.
      // Concurrent callers join the one native stop already in flight.
      stopping = (async () => {
        const result = await nativeModule.stopFileRecording({ recordingId: activeRecordingId });
        if (recordingId === activeRecordingId) recordingId = null;
        return result.uri ?? null;
      })().finally(() => { stopping = null; });
      return stopping;
    },
  });
}
