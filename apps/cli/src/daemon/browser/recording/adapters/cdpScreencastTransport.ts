import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { logger } from '@/ui/logger';
import type { BrowserCdpScreencastProducer } from '../../capture/cdpScreencast';
import type { BrowserSidecarCdpPageHandle, BrowserSidecarContextCaptureSurface } from '../../sidecar/controlAdapter';
import type { BrowserRecordingInputControlResolver } from '../../../recording/service';
import type { BrowserRecordingCdpScreencastSession, BrowserRecordingCdpScreencastTransport } from './cdpScreencast';
import { startBrowserRecordingOverlay } from './overlay';

/** Owns the recording overlay; the shared JPEG source owns rendering lifetime. */
export function createBrowserRecordingCdpScreencastTransport(
  options: Readonly<{
    producer: BrowserCdpScreencastProducer;
    contextCapture: BrowserSidecarContextCaptureSurface;
    resolveInputControl?: BrowserRecordingInputControlResolver;
  }>,
): BrowserRecordingCdpScreencastTransport {
  return {
    async start(input) {
      const control = options.resolveInputControl?.(input.recording);
      let handle = options.contextCapture.resolvePageHandle(input.recording);
      if (!handle || !options.contextCapture.subscribeCdpEvents || control?.isObservationHeld()) return null;
      const startOverlay = (page: BrowserSidecarCdpPageHandle) => startBrowserRecordingOverlay({
        contextCapture: options.contextCapture, handle: page, recordingId: input.recording.recordingId });
      let overlay: Promise<Awaited<ReturnType<typeof startOverlay>> | null> = Promise.resolve(await startOverlay(handle));
      const recordedView = browserViewKey(input.recording);
      // The frame source follows a replaced page by itself; the overlay moves with it.
      const unsubscribeLifecycle = options.contextCapture.subscribeViewLifecycle?.(event => {
        if (event.type !== 'bound' || browserViewKey(event) !== recordedView) return;
        const next = options.contextCapture.resolvePageHandle(input.recording);
        if (!next || (next.targetId === handle?.targetId && next.sessionId === handle?.sessionId)) return;
        handle = next;
        overlay = overlay.then(async replaced => {
          // The replaced page is usually closed already, and its overlay with it.
          await replaced?.stop().catch(() => undefined);
          return startOverlay(next);
        }).catch((error: unknown) => {
          logger.debug('[browserRecording] The recording goes on without its overlay on the replaced page', error);
          return null;
        });
      });
      let capture: BrowserRecordingCdpScreencastSession | null = null;
      let stopped: Promise<void> | undefined;
      const stop = () => stopped ??= (async () => {
        unsubscribeLifecycle?.();
        try {
          await capture?.stop();
        } finally {
          try {
            // Failed capture cleanup must still remove key listeners and navigation hooks.
            await (await overlay)?.stop();
          } finally {
            unregisterDrain?.();
          }
        }
      })();
      const unregisterDrain = control?.registerConfidentialityDrain(stop);
      try {
        capture = await options.producer.start({
          view: input.recording, onFrame: input.onFrame,
          onError: error => { void stop().catch(input.onError ?? (() => {})); input.onError?.(error); },
        });
        if (!capture || control?.isObservationHeld()) { await stop(); return null; }
        return { stop };
      } catch (error) {
        await stop();
        throw error;
      }
    },
  };
}
