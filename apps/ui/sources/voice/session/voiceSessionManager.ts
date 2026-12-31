import type { VoiceSessionSnapshot } from './types';
import { getVoiceSessionAttemptId, getVoiceSessionSnapshot, getVoiceSessionPresentedAttemptId } from './voiceSessionStore';
import type { VoiceSessionLifecycleController } from './voiceSessionLifecycleController';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { VoiceConversationSelection, VoiceSessionBinding } from '@/voice/binding/voiceConversationBindingTypes';
import type { VoiceCaptureHold } from '@/voice/runtime/controller/VoiceConversationController';

export type VoiceSessionManager = Readonly<{
  bargeIn: (sessionId: string) => Promise<void>;
  retry: (sessionId: string, continuation?: VoiceSessionBinding) => Promise<void>;
  dismissFailedAttempt: (sessionId: string | null) => Promise<void>;
  start: (targetSessionAddress: SessionAddress | null, conversationSelection?: VoiceConversationSelection, startMuted?: boolean, signal?: AbortSignal) =>
    Readonly<{ getAttemptId: () => string | null; wasCancelled: () => boolean; ready: Promise<void> }>;
  toggle: (targetSessionAddress: SessionAddress | null, conversationSelection?: VoiceConversationSelection, startMuted?: boolean) => Promise<void>;
  stop: (sessionId: string) => Promise<void>;
  interrupt: (sessionId: string) => Promise<void>;
  commitInput: (sessionId: string) => Promise<void>;
  beginHoldToTalk: (sessionId: string) => VoiceCaptureHold | null;
  closeHoldCapture: (attemptId: string, expected?: VoiceCaptureHold) => VoiceCaptureHold | null;
  getAttemptTargetSessionAddress: () => SessionAddress | null;
  matchesAttempt: (attemptId: string | null) => boolean;
  setMuted: (sessionId: string, muted: boolean) => Promise<void>;
  sendContextUpdate: (sessionId: string, update: string) => void;
  getSnapshot: () => VoiceSessionSnapshot;
}>;

export function createVoiceSessionManager(deps: Readonly<{
  getLifecycleController?: () => VoiceSessionLifecycleController | null;
  getRuntimeRetryTarget?: () => SessionAddress | null;
  requestRuntime?: (target: SessionAddress | null, signal: AbortSignal) => Readonly<{
    ready: Promise<VoiceSessionLifecycleController | null>;
    adopt: (snapshot: VoiceSessionSnapshot) => void;
    dispose: (error?: unknown) => void;
  }> | null;
}>): VoiceSessionManager {
  const resolveLifecycleController = (): VoiceSessionLifecycleController | null => deps.getLifecycleController?.() ?? null;
  let preparing: { cancellation: AbortController; target: SessionAddress | null; adopted: boolean } | null = null;

  const start = (targetSessionAddress: SessionAddress | null, conversationSelection?: VoiceConversationSelection,
    startMuted?: boolean, signal?: AbortSignal) => {
    let attemptId: string | null = null;
    const cancellation = new AbortController();
    const ready = (async () => {
      if (signal?.aborted) { cancellation.abort(); return; }
      if (preparing) {
        const previous = preparing;
        preparing = null;
        previous.cancellation.abort();
        if (!previous.adopted && (previous.target === targetSessionAddress
          || areSessionAddressesEqual(previous.target, targetSessionAddress))) return;
      }
      if (deps.requestRuntime && !getVoiceSessionSnapshot().canStop) {
        const request = { cancellation, target: targetSessionAddress, adopted: false };
        preparing = request;
        const runtime = deps.requestRuntime(targetSessionAddress, cancellation.signal);
        if (!runtime) { if (preparing === request) preparing = null; return; }
        let startingLifecycle: VoiceSessionLifecycleController | null = null;
        let finishAbandoned: (() => void) | undefined;
        const abandoned = signal && new Promise<void>((resolve) => { finishAbandoned = resolve; });
        const abandon = () => {
          finishAbandoned?.();
          if (preparing !== request) return;
          preparing = null;
          cancellation.abort();
          if (startingLifecycle) {
            void startingLifecycle.stop(startingLifecycle.getSnapshot().sessionId ?? '').catch(() => undefined);
          }
        };
        signal?.addEventListener('abort', abandon, { once: true });
        if (signal?.aborted) abandon();
        try {
          const lifecycle = await runtime.ready.catch((error: unknown) => {
            runtime.dispose(error);
            return null;
          });
          if (!lifecycle || cancellation.signal.aborted) return;
          // The same request owns Start through the lazy runtime handoff.
          startingLifecycle = lifecycle;
          const starting = lifecycle.toggle(targetSessionAddress, conversationSelection, startMuted);
          runtime.adopt(lifecycle.getSnapshot());
          request.adopted = true;
          // The activation can finish independently after Stop has retired this Start.
          await (abandoned ? Promise.race([starting, abandoned]) : starting);
        } finally {
          if (!cancellation.signal.aborted) attemptId = getVoiceSessionAttemptId();
          signal?.removeEventListener('abort', abandon);
          if (preparing === request) preparing = null;
          runtime.dispose();
        }
        return;
      }
      const lifecycleController = resolveLifecycleController();
      if (!lifecycleController) return;
      await lifecycleController.toggle(targetSessionAddress, conversationSelection, startMuted);
      attemptId = getVoiceSessionAttemptId();
    })();
    return { getAttemptId: () => attemptId, wasCancelled: () => cancellation.signal.aborted, ready };
  };

  const toggle: VoiceSessionManager['toggle'] = (target, selection, startMuted) => start(target, selection, startMuted).ready;

  const bargeIn = async (sessionId: string) => {
    const lifecycleController = resolveLifecycleController();
    if (!lifecycleController) return;
    await lifecycleController.bargeIn(sessionId);
  };

  const retry = async (sessionId: string, continuation?: VoiceSessionBinding) => {
    if (continuation) {
      // The stopped lease is spent. The normal admission mints a fresh lease for this conversation.
      await toggle(continuation.targetSessionAddress, {
        kind: 'continue', conversationSessionAddress: continuation.conversationSessionAddress,
      });
      return;
    }
    const lifecycleController = resolveLifecycleController();
    if (!lifecycleController) {
      const snapshot = getVoiceSessionSnapshot();
      if (snapshot.sessionId === sessionId && snapshot.errorRecoveryAction === 'retry') {
        await toggle(deps.getRuntimeRetryTarget?.() ?? null);
      }
      return;
    }
    await lifecycleController.retry(sessionId);
  };

  const stop = async (sessionId: string) => {
    preparing?.cancellation.abort();
    const lifecycleController = resolveLifecycleController();
    if (!lifecycleController) return;
    await lifecycleController.stop(sessionId);
  };

  const interrupt = async (sessionId: string) => {
    const lifecycleController = resolveLifecycleController();
    if (!lifecycleController) return;
    await lifecycleController.interrupt(sessionId);
  };

  const setMuted = async (sessionId: string, muted: boolean) => {
    const lifecycleController = resolveLifecycleController();
    if (!lifecycleController) return;
    await lifecycleController.setMuted(sessionId, muted);
  };

  const commitInput = async (sessionId: string) => {
    await resolveLifecycleController()?.commitInput(sessionId);
  };

  const sendContextUpdate = (sessionId: string, update: string) => {
    const lifecycleController = resolveLifecycleController();
    if (!lifecycleController) return;
    lifecycleController.sendContextUpdate(sessionId, update);
  };

  return {
    bargeIn,
    retry,
    dismissFailedAttempt: async (sessionId) => {
      await resolveLifecycleController()?.dismissFailedAttempt(sessionId);
    },
    start,
    toggle,
    stop,
    interrupt,
    commitInput,
    beginHoldToTalk: (sessionId) => resolveLifecycleController()?.beginHoldToTalk(sessionId) ?? null,
    closeHoldCapture: (attemptId, expected) => getVoiceSessionPresentedAttemptId() === attemptId
      ? resolveLifecycleController()?.closeHoldCapture(expected) ?? null : null,
    getAttemptTargetSessionAddress: () => preparing && !preparing.adopted
      ? preparing.target : resolveLifecycleController()?.getAttemptTargetSessionAddress() ?? null,
    matchesAttempt: (attemptId) => getVoiceSessionPresentedAttemptId() === attemptId,
    setMuted,
    sendContextUpdate,
    getSnapshot: () => preparing ? getVoiceSessionSnapshot() : resolveLifecycleController()?.getSnapshot() ?? getVoiceSessionSnapshot(),
  };
}
