import type {
  BrowserEvidenceSessionMediaReferenceV1,
  BrowserRecordingSessionV1,
} from '@happier-dev/protocol';

import type { BrowserRecordingInputControlResolver, RecordingSession } from './service';

export type BrowserRecordingAttachToComposerInput = Readonly<{
  recordingId: string;
  sessionId?: string;
}>;

export type BrowserRecordingComposerAttachInput<R extends RecordingSession = BrowserRecordingSessionV1> = Readonly<{
  recordingId: string;
  sessionId?: string;
  mediaRef: BrowserEvidenceSessionMediaReferenceV1;
  recording: R;
}>;

export type BrowserRecordingComposerAttachResult =
  | Readonly<{ ok: true; attachmentId: string }>
  | Readonly<{ ok: false; reason: string }>;

export type BrowserRecordingAttachToComposerResult =
  | Readonly<{ ok: true; attachmentId: string }>
  | Readonly<{ ok: false; errorCode: 'runtime_action_disabled'; error: string }>;

export type BrowserRecordingAttachToComposerOptions<R extends RecordingSession = BrowserRecordingSessionV1> = Readonly<{
  routes: Readonly<{ getRecordingStatus(input: { recordingId: string }): Promise<R | null> }>;
  attachToComposer(input: BrowserRecordingComposerAttachInput<R>): Promise<BrowserRecordingComposerAttachResult>;
  resolveInputControl?: (recording: R) => ReturnType<BrowserRecordingInputControlResolver>;
}>;

type BrowserRecordingAttachDisabledReason =
  | 'browser_recording_missing'
  | 'browser_recording_not_finalized'
  | 'browser_recording_media_missing'
  | 'browser_recording_policy_denied'
  | 'browser_recording_attach_failed';

function disabled(reason: BrowserRecordingAttachDisabledReason): Extract<BrowserRecordingAttachToComposerResult, { ok: false }> {
  return {
    ok: false,
    errorCode: 'runtime_action_disabled',
    error: `runtime_action_disabled:browser:${reason}`,
  };
}

function isTerminalRecording(status: BrowserRecordingSessionV1['status']): boolean {
  return status === 'completed' || status === 'finalized';
}

/**
 * Daemon attach-to-composer leaf for `browser.recording.attachToComposer`. Resolves the
 * recording, then attaches its stored reference or prepares the private capture for a draft.
 * Both destinations use the same terminal-state and confidential-observation decisions.
 */
export function createBrowserRecordingAttachToComposer<R extends RecordingSession = BrowserRecordingSessionV1>(
  options: BrowserRecordingAttachToComposerOptions<R>,
) {
  return async <T = never>(input: BrowserRecordingAttachToComposerInput, prepareCapture?: (recording: R) => Promise<T>):
    Promise<BrowserRecordingAttachToComposerResult | T> => {
    const recording = await options.routes.getRecordingStatus({ recordingId: input.recordingId });
    if (!recording) {
      return disabled('browser_recording_missing');
    }
    const control = options.resolveInputControl?.(recording);
    if (control?.isObservationHeld()) return disabled('browser_recording_policy_denied');
    if (!isTerminalRecording(recording.status)) {
      return disabled('browser_recording_not_finalized');
    }
    if (prepareCapture) {
      const prepared = control ? await control.observeWhile(() => prepareCapture(recording)) : await prepareCapture(recording);
      return prepared ?? disabled('browser_recording_policy_denied');
    }
    const mediaRef = recording.mediaRef;
    if (!mediaRef) {
      return disabled('browser_recording_media_missing');
    }
    const attach = () => options.attachToComposer({
      recordingId: recording.recordingId,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      mediaRef,
      recording,
    });
    const attached = control ? await control.observeWhile(attach) : await attach();
    if (!attached) return disabled('browser_recording_policy_denied');
    if (!attached.ok) {
      return disabled('browser_recording_attach_failed');
    }
    return { ok: true, attachmentId: attached.attachmentId };
  };
}
