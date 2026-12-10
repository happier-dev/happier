export type VoiceRuntimeLevelChannel = 'input' | 'output';

export type VoiceRuntimeLevelSnapshot = Readonly<{
  inputLevel: number;
  outputLevel: number;
  inputSourceActive: boolean;
  outputSourceActive: boolean;
}>;

export type VoiceRuntimeLevelChannelSnapshot = Readonly<{
  level: number;
  sourceActive: boolean;
}>;

export type VoiceRuntimeLevelSourceActivity = Readonly<{
  inputSourceActive: boolean;
  outputSourceActive: boolean;
}>;

type VoiceRuntimeLevelStoreOptions = Readonly<{
  staleAfterMs?: number;
  setTimer?: (task: () => void, waitMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}>;

export type VoiceRuntimeLevelWriter = Readonly<{
  write(level: number): void;
  reset(): void;
  close(): void;
}>;

export type VoiceRuntimeLevelStore = Readonly<{
  open(args: Readonly<{ channel: VoiceRuntimeLevelChannel; sourceId: string }>): VoiceRuntimeLevelWriter;
  getSnapshot(): VoiceRuntimeLevelSnapshot;
  getSourceActivitySnapshot(): VoiceRuntimeLevelSourceActivity;
  hasSubscribers(channel: VoiceRuntimeLevelChannel): boolean;
  subscribe(channel: VoiceRuntimeLevelChannel, listener: (snapshot: VoiceRuntimeLevelChannelSnapshot) => void): () => void;
  subscribeHasSubscribers(channel: VoiceRuntimeLevelChannel, listener: (hasSubscribers: boolean) => void): () => void;
  subscribeSourceActivity(listener: (snapshot: VoiceRuntimeLevelSourceActivity) => void): () => void;
}>;

const DEFAULT_STALE_AFTER_MS = 180;
const ATTACK = 0.65;
const RELEASE = 0.25;

/** The shared -48 dBFS room-noise floor, also used to settle visual energy. */
export const VOICE_LEVEL_NOISE_FLOOR = 0.004;

export function normalizeVoiceRuntimeLevel(value: number): number {
  return value < VOICE_LEVEL_NOISE_FLOOR ? 0 : clampLevel(value);
}

function clampLevel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function smoothLevel(previous: number, sample: number): number {
  if (sample === 0) return 0;
  const coefficient = sample > previous ? ATTACK : RELEASE;
  return clampLevel(previous + (sample - previous) * coefficient);
}

export function createVoiceRuntimeLevelStore(
  options: VoiceRuntimeLevelStoreOptions = {},
): VoiceRuntimeLevelStore {
  const staleAfterMs = Number.isFinite(options.staleAfterMs) && Number(options.staleAfterMs) >= 0
    ? Number(options.staleAfterMs)
    : DEFAULT_STALE_AFTER_MS;
  const setTimer = options.setTimer ?? ((task, waitMs) => setTimeout(task, waitMs));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  const listeners: Record<VoiceRuntimeLevelChannel, Set<(snapshot: VoiceRuntimeLevelChannelSnapshot) => void>> = {
    input: new Set(),
    output: new Set(),
  };
  const subscriberPresenceListeners: Record<VoiceRuntimeLevelChannel, Set<(hasSubscribers: boolean) => void>> = {
    input: new Set(),
    output: new Set(),
  };
  const notifySubscriberPresence = (channel: VoiceRuntimeLevelChannel, hasSubscribers: boolean): void => {
    for (const listener of subscriberPresenceListeners[channel]) listener(hasSubscribers);
  };
  const sourceActivityListeners = new Set<(snapshot: VoiceRuntimeLevelSourceActivity) => void>();
  const activeToken: Record<VoiceRuntimeLevelChannel, symbol | null> = {
    input: null,
    output: null,
  };
  const lastWriteAt = { input: 0, output: 0 };
  const staleTimer: Record<VoiceRuntimeLevelChannel, ReturnType<typeof setTimeout> | null> = {
    input: null,
    output: null,
  };
  let snapshot: VoiceRuntimeLevelSnapshot = Object.freeze({
    inputLevel: 0,
    outputLevel: 0,
    inputSourceActive: false,
    outputSourceActive: false,
  });
  let sourceActivitySnapshot: VoiceRuntimeLevelSourceActivity = Object.freeze({
    inputSourceActive: false,
    outputSourceActive: false,
  });

  const readLevel = (channel: VoiceRuntimeLevelChannel): number =>
    channel === 'input' ? snapshot.inputLevel : snapshot.outputLevel;
  const readSourceActive = (channel: VoiceRuntimeLevelChannel): boolean =>
    channel === 'input' ? snapshot.inputSourceActive : snapshot.outputSourceActive;

  const publish = (channel: VoiceRuntimeLevelChannel, nextLevel: number, nextSourceActive: boolean): void => {
    const previousLevel = readLevel(channel);
    const previousSourceActive = readSourceActive(channel);
    if (Object.is(previousLevel, nextLevel) && previousSourceActive === nextSourceActive) return;
    snapshot = Object.freeze(channel === 'input'
      ? { ...snapshot, inputLevel: nextLevel, inputSourceActive: nextSourceActive }
      : { ...snapshot, outputLevel: nextLevel, outputSourceActive: nextSourceActive });
    const channelListeners = listeners[channel];
    if (channelListeners.size > 0) {
      const published = Object.freeze({ level: nextLevel, sourceActive: nextSourceActive });
      for (const listener of channelListeners) listener(published);
    }
    if (previousSourceActive !== nextSourceActive) {
      sourceActivitySnapshot = Object.freeze({
        inputSourceActive: snapshot.inputSourceActive,
        outputSourceActive: snapshot.outputSourceActive,
      });
      for (const listener of sourceActivityListeners) listener(sourceActivitySnapshot);
    }
  };

  const cancelStaleTimer = (channel: VoiceRuntimeLevelChannel): void => {
    const timer = staleTimer[channel];
    if (timer !== null) clearTimer(timer);
    staleTimer[channel] = null;
  };

  const resetIfOwned = (channel: VoiceRuntimeLevelChannel, token: symbol): void => {
    if (activeToken[channel] !== token) return;
    cancelStaleTimer(channel);
    publish(channel, 0, true);
  };

  return Object.freeze({
    open: ({ channel, sourceId }) => {
      const normalizedSourceId = sourceId.trim();
      if (!normalizedSourceId) throw new Error('voice_level_source_id_required');
      const token = Symbol(`${channel}:${normalizedSourceId}`);
      cancelStaleTimer(channel);
      activeToken[channel] = token;
      publish(channel, 0, true);

      return Object.freeze({
        write: (sample: number) => {
          if (activeToken[channel] !== token) return;
          lastWriteAt[channel] = Date.now();
          const next = smoothLevel(readLevel(channel), normalizeVoiceRuntimeLevel(sample));
          publish(channel, next, true);
          if (next > 0 && staleTimer[channel] === null) {
            const expire = (): void => {
              staleTimer[channel] = null;
              if (activeToken[channel] !== token) return;
              const remaining = staleAfterMs - (Date.now() - lastWriteAt[channel]);
              if (remaining > 0) staleTimer[channel] = setTimer(expire, remaining);
              else publish(channel, 0, true);
            };
            staleTimer[channel] = setTimer(expire, staleAfterMs);
          }
        },
        reset: () => resetIfOwned(channel, token),
        close: () => {
          if (activeToken[channel] !== token) return;
          cancelStaleTimer(channel);
          activeToken[channel] = null;
          publish(channel, 0, false);
        },
      });
    },
    getSnapshot: () => snapshot,
    getSourceActivitySnapshot: () => sourceActivitySnapshot,
    hasSubscribers: (channel) => listeners[channel].size > 0,
    subscribe: (channel, listener) => {
      const hadSubscribers = listeners[channel].size > 0;
      listeners[channel].add(listener);
      if (!hadSubscribers && listeners[channel].size > 0) {
        notifySubscriberPresence(channel, true);
      }
      return () => {
        const removed = listeners[channel].delete(listener);
        if (removed && listeners[channel].size === 0) {
          notifySubscriberPresence(channel, false);
        }
      };
    },
    subscribeHasSubscribers: (channel, listener) => {
      subscriberPresenceListeners[channel].add(listener);
      return () => {
        subscriberPresenceListeners[channel].delete(listener);
      };
    },
    subscribeSourceActivity: (listener) => {
      sourceActivityListeners.add(listener);
      return () => sourceActivityListeners.delete(listener);
    },
  });
}

export const voiceRuntimeLevelStore = createVoiceRuntimeLevelStore();
