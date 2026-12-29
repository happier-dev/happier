import { createRecordingClock, type RecordingClock } from '@/components/screenCapture/recording/recordingClock';
import type { MediaPlayerVideoControls } from '@/components/workspaces/files/file/videoFrameAccess.types';

/** A pressed step plays from just before it to just after, then stands. */
const SNIPPET_LEAD_MS = 2_000;
const SNIPPET_TAIL_MS = 3_000;

export type TryItPlayback = Readonly<{
  /** The playhead. Only the controls that draw it follow it. */
  clock: RecordingClock;
  subscribePlaying: (listener: () => void) => () => void;
  isPlaying: () => boolean;
  /** The person moves through the recording freely, so the step under the playhead becomes the current one. */
  isFollowing: () => boolean;
  /** The mounted player, or null when it leaves. */
  attach: (controls: MediaPlayerVideoControls | null) => void;
  /** Stand at a step's moment, or play it. A recording that is still on its way opens standing there. */
  open: (momentMs: number, options: Readonly<{ play: boolean }>) => void;
  seek: (timeMs: number) => void;
  toggle: () => void;
  pause: () => void;
}>;

/** One report's transport: what the player, the track, the outline and the keys all drive. */
export function createTryItPlayback(): TryItPlayback {
  const clock = createRecordingClock(0);
  const listeners = new Set<() => void>();
  let controls: MediaPlayerVideoControls | null = null;
  let unsubscribe: (() => void) | undefined;
  let playing = false;
  let following = false;
  let stopAtMs: number | null = null;
  let frame: number | null = null;

  const setPlaying = (next: boolean) => {
    if (next === playing) return;
    playing = next;
    for (const listener of listeners) listener();
  };
  const cancelFrame = () => { if (frame !== null) cancelAnimationFrame(frame); frame = null; };
  const follow = () => {
    cancelFrame();
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!playing || !controls?.playback) return;
      const timeMs = controls.playback.readTime() * 1000;
      if (stopAtMs !== null && timeMs >= stopAtMs) { controls.playback.pause(); return; }
      clock.write(timeMs);
      follow();
    });
  };
  const move = (timeMs: number) => {
    const next = Math.max(0, timeMs);
    clock.write(next);
    controls?.seekTo(next / 1000);
  };
  const pause = () => controls?.playback?.pause();

  return {
    clock,
    subscribePlaying: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    isPlaying: () => playing,
    isFollowing: () => following,
    attach: next => {
      unsubscribe?.();
      unsubscribe = undefined;
      cancelFrame();
      setPlaying(false);
      controls = next;
      if (!next) return;
      next.seekTo(clock.read() / 1000);
      unsubscribe = next.playback?.subscribe(isPlaying => {
        setPlaying(isPlaying);
        if (isPlaying) follow(); else cancelFrame();
      });
    },
    open: (momentMs, { play }) => {
      following = false;
      if (!play || !controls?.playback) { stopAtMs = null; pause(); move(momentMs); return; }
      stopAtMs = momentMs + SNIPPET_TAIL_MS;
      move(momentMs - SNIPPET_LEAD_MS);
      controls.playback.play();
    },
    seek: timeMs => { following = true; stopAtMs = null; move(timeMs); },
    toggle: () => {
      if (!controls?.playback) return;
      if (playing) { pause(); return; }
      following = true;
      stopAtMs = null;
      controls.playback.play();
    },
    pause,
  };
}
