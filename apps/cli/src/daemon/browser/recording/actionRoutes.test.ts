import { describe, expect, it, vi } from 'vitest';

import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createBrowserRecordingActionRoutes } from './actionRoutes';
import type { BrowserRecordingRoutes } from './routes';

function stubRoutes(): { routes: BrowserRecordingRoutes; calls: Record<string, ReturnType<typeof vi.fn>> } {
  const calls = {
    startRecording: vi.fn(async () => ({ status: 'started', recording: { recordingId: 'r1' } })),
    stopRecording: vi.fn(async () => ({ status: 'stopped' })),
    cancelRecording: vi.fn(async () => ({ status: 'canceled' })),
    getRecordingStatus: vi.fn(async () => null),
    listRecordingsForView: vi.fn(async () => []),
    cleanupExpiredRecordings: vi.fn(async () => ({ discardedRecordingIds: [] })),
  } as const;
  return {
    calls,
    routes: calls as unknown as BrowserRecordingRoutes,
  };
}

const startInput = {
  browserSessionId: 'browser_session_1',
  viewId: 'view_1',
  profileId: 'profile_1',
  targetKind: 'simulatorPreview',
  adapterKind: 'simulatorPreview',
  renderEngineKind: 'streamedSurface',
  captureKind: 'streamFrameCapture',
  fidelity: 'streamFrame',
  navigationGeneration: 1,
  mimeType: 'video/webm',
  retentionClass: 'preSend',
  captureSource: {
    kind: 'machineLiveStream',
    streamFamily: 'simulator.preview',
    sourceId: 'source_1',
  },
} as const;

describe('browser recording action routes (BA-5)', () => {
  it('routes start to startRecording', async () => {
    const { routes, calls } = stubRoutes();
    const owner = createBrowserRecordingActionRoutes({ routes });
    await owner.dispatch('browser.recording.start', startInput);
    expect(calls.startRecording).toHaveBeenCalledOnce();
  });

  it.each([
    { captureKind: 'nativeViewCapture', accountId: 'alice', starts: true },
    { captureKind: 'nativeViewCapture', accountId: 'bob', starts: false },
    // This capture runs on the Machine, not in the owner's App.
    { captureKind: 'streamFrameCapture', accountId: 'bob', starts: true },
  ] as const)('starts a $captureKind recording for a turn from $accountId only where it may use the App', async ({ captureKind, accountId, starts }) => {
    const { routes, calls } = stubRoutes();
    const owner = createBrowserRecordingActionRoutes({ routes });
    const input = captureKind === 'nativeViewCapture' ? { ...startInput, captureKind, targetKind: 'externalUrl', adapterKind: 'externalUrl',
      renderEngineKind: 'desktopWebView', fidelity: 'nativeCallback', mimeType: 'image/png' } : startInput;
    const result = await owner.dispatch('browser.recording.start', input, { runtimeAccountId: 'alice',
      actionCaller: { kind: 'session', sessionId: 'shared', starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'admitted-turn',
        requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId: 'shared' }, origin: null }) });
    expect(calls.startRecording).toHaveBeenCalledTimes(starts ? 1 : 0);
    if (!starts) expect(result).toMatchObject({ ok: false, errorCode: 'client_not_available' });
  });

  it('routes stop/cancel/status/listForView/cleanupExpired to their service-backed methods', async () => {
    const { routes, calls } = stubRoutes();
    const owner = createBrowserRecordingActionRoutes({ routes });
    await owner.dispatch('browser.recording.stop', { recordingId: 'r1', navigationGenerationEnd: 1 });
    await owner.dispatch('browser.recording.cancel', { recordingId: 'r1', reason: 'user_canceled' });
    await owner.dispatch('browser.recording.status', { recordingId: 'r1' });
    await owner.dispatch('browser.recording.listForView', { browserSessionId: 'browser_session_1', viewId: 'view_1' });
    await owner.dispatch('browser.recording.cleanupExpired', {});
    expect(calls.stopRecording).toHaveBeenCalledOnce();
    expect(calls.cancelRecording).toHaveBeenCalledOnce();
    expect(calls.getRecordingStatus).toHaveBeenCalledOnce();
    expect(calls.listRecordingsForView).toHaveBeenCalledOnce();
    expect(calls.cleanupExpiredRecordings).toHaveBeenCalledOnce();
  });

  it('maps discard onto the terminal cancel route (shared cancel input contract)', async () => {
    const { routes, calls } = stubRoutes();
    const owner = createBrowserRecordingActionRoutes({ routes });
    await owner.dispatch('browser.recording.discard', { recordingId: 'r1', reason: 'user_discarded' });
    expect(calls.cancelRecording).toHaveBeenCalledOnce();
  });

  it('returns invalid_parameters for a malformed start input', async () => {
    const { routes, calls } = stubRoutes();
    const owner = createBrowserRecordingActionRoutes({ routes });
    await expect(owner.dispatch('browser.recording.start', { browserSessionId: '' })).resolves.toEqual({
      ok: false,
      errorCode: 'invalid_parameters',
      error: 'invalid_parameters',
    });
    expect(calls.startRecording).not.toHaveBeenCalled();
  });
});
