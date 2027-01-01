import { createRecordingClock, type RecordingClock } from '@/components/screenCapture/recording/recordingClock';
import type { MediaPlayerVideoControls } from '@/components/workspaces/files/file/videoFrameAccess.types';

import type { TryItIdle } from './tryItReport';

/** A pressed step plays from just before it to just after, then stands. */
export const SNIPPET_LEAD_MS = 2_000;
const SNIPPET_TAIL_MS = 3_000;
const SPEEDS = [1, 1.5, 2] as const;

/** How the person watches. Nothing of it changes the recording. */
export type TryItViewing = Readonly<{ playing: boolean; speed: number; skipsIdle: boolean }>;

export type TryItPlayback = Readonly<{
  /** The playhead. Only the controls that draw it follow it. */
  clock: RecordingClock;
  subscribe: (listener: () => void) => () => void;
  read: () => TryItViewing;
  /** The person moves through the recording freely, so the step under the playhead becomes the current one. */
  isFollowing: () => boolean;
  /** The player the person looks at. */
  attach: (controls: MediaPlayerVideoControls) => void;
  /** That player leaves; one that already gave its place away changes nothing. */
  detach: (controls: MediaPlayerVideoControls) => void;
  /** The picture on screen, for the way into and out of the big view. */
  readFrame: () => Promise<Readonly<{ uri: string; width: number; height: number }> | null>;
  /** The stretches of the recording on screen where nothing was tried. */
  setIdle: (idle: readonly TryItIdle[]) => void;
  /** Stand at a step's moment, or play it. A recording that is still on its way opens standing there, unless it was asked to play `when_ready`. */
  open: (momentMs: number, options: Readonly<{ play: boolean | 'when_ready' }>) => void;
  seek: (timeMs: number) => void;
  toggle: () => void;
  pause: () => void;
  nextSpeed: () => void;
  toggleSkipIdle: () => void;
}>;

/** One report's transport: what the player, the track, the outline and the keys all drive. */
export function createTryItPlayback(): TryItPlayback {
  const clock = createRecordingClock(0);
  const listeners = new Set<() => void>();
  let controls: MediaPlayerVideoControls | null = null;
  let unsubscribe: (() => void) | undefined;
  let viewing: TryItViewing = { playing: false, speed: SPEEDS[0], skipsIdle: true };
  let idle: readonly TryItIdle[] = [];
  let following = false;
  let stopAtMs: number | null = null;
  /** Where a skip lands; the player still reports the time before it until it got there. */
  let landingMs: number | null = null;
  /** The moment to play once its recording is there. */
  let awaitedMs: number | null = null;
  let frame: number | null = null;

  const change = (next: Partial<TryItViewing>) => {
    viewing = { ...viewing, ...next };
    for (const listener of listeners) listener();
  };
  const setPlaying = (playing: boolean) => { if (playing !== viewing.playing) change({ playing }); };
  const cancelFrame = () => { if (frame !== null) cancelAnimationFrame(frame); frame = null; };
  const follow = () => {
    cancelFrame();
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!viewing.playing || !controls?.playback) return;
      const timeMs = controls.playback.readTime() * 1000;
      if (stopAtMs !== null && timeMs >= stopAtMs) { controls.playback.pause(); return; }
      if (landingMs !== null && timeMs >= landingMs) landingMs = null;
      if (landingMs === null) {
        // A pressed step plays whole, to what it led to.
        const skipped = viewing.skipsIdle && stopAtMs === null ? idle.find(part => timeMs >= part.fromMs && timeMs < part.toMs) : undefined;
        if (skipped) { move(skipped.toMs); landingMs = skipped.toMs; } else clock.write(timeMs);
      }
      follow();
    });
  };
  const move = (timeMs: number) => {
    const next = Math.max(0, timeMs);
    landingMs = null;
    clock.write(next);
    controls?.seekTo(next / 1000);
  };
  const pause = () => { awaitedMs = null; controls?.playback?.pause(); };
  const open: TryItPlayback['open'] = (momentMs, { play }) => {
    following = false;
    if (!play || !controls?.playback) { stopAtMs = null; pause(); move(momentMs); if (play === 'when_ready') awaitedMs = momentMs; return; }
    awaitedMs = null;
    stopAtMs = momentMs + SNIPPET_TAIL_MS;
    move(momentMs - SNIPPET_LEAD_MS);
    controls.playback.play();
  };
  const leave = () => {
    unsubscribe?.();
    unsubscribe = undefined;
    cancelFrame();
    setPlaying(false);
    controls = null;
  };

  return {
    clock,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    read: () => viewing,
    isFollowing: () => following,
    attach: next => {
      leave();
      controls = next;
      next.seekTo(clock.read() / 1000);
      next.playback?.setRate(viewing.speed);
      unsubscribe = next.playback?.subscribe(isPlaying => {
        setPlaying(isPlaying);
        if (isPlaying) follow(); else cancelFrame();
      });
      if (awaitedMs !== null) open(awaitedMs, { play: true });
    },
    detach: left => { if (left === controls) leave(); },
    readFrame: async () => controls?.readFrame().catch(() => null) ?? null,
    setIdle: next => { idle = next; },
    open,
    seek: timeMs => { following = true; stopAtMs = null; awaitedMs = null; move(timeMs); },
    toggle: () => {
      if (!controls?.playback) return;
      if (viewing.playing) { pause(); return; }
      following = true;
      stopAtMs = null;
      controls.playback.play();
    },
    pause,
    nextSpeed: () => {
      const speed = SPEEDS[(SPEEDS.findIndex(item => item === viewing.speed) + 1) % SPEEDS.length]!;
      controls?.playback?.setRate(speed);
      change({ speed });
    },
    toggleSkipIdle: () => change({ skipsIdle: !viewing.skipsIdle }),
  };
}
