import type { VoiceCaptureHold } from '@/voice/runtime/controller/VoiceConversationController';
import type { VoiceAgentSelectionObserver } from '@/voice/binding/voiceConversationBindingTypes';
import type { prepareLocalVoiceTypedTurn } from './localVoiceEngine';
import type { VoiceCurrentUiToolPort } from '@/voice/tools/currentUiContextToolPort';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { VoiceHostTextNow, VoiceSessionAnswerAnnouncement } from '@/voice/session/types';
import type { VoiceConversationSelection } from '@/voice/binding/voiceConversationBindingTypes';

type LocalVoiceEngineModule = typeof import('./localVoiceEngine');

let loadedLocalVoiceEngine: LocalVoiceEngineModule | null = null;
let loadingLocalVoiceEngine: Promise<LocalVoiceEngineModule> | null = null;

/** The one engine loader; its synchronous accessors read only the module it loaded. */
export function loadLocalVoiceEngine(): Promise<LocalVoiceEngineModule> {
  if (loadedLocalVoiceEngine) return Promise.resolve(loadedLocalVoiceEngine);
  loadingLocalVoiceEngine ??= import('./localVoiceEngine').then(
    (module) => {
      loadedLocalVoiceEngine = module;
      return module;
    },
    (error) => {
      loadingLocalVoiceEngine = null;
      throw error;
    },
  );
  return loadingLocalVoiceEngine;
}

/** A loaded engine starts the call in the caller's turn, as its static import did; only a cold load defers it. */
function runWithLocalVoiceEngine<T>(run: (engine: LocalVoiceEngineModule) => T): T | Promise<T> {
  return loadedLocalVoiceEngine ? run(loadedLocalVoiceEngine) : loadLocalVoiceEngine().then(run);
}

export type LocalVoiceRuntimeController = Readonly<{
  abortTurn: (sessionId: string, intent: 'resume' | 'barge_in') => Promise<void>;
  commitInput: (sessionId: string) => Promise<void>;
  canHoldToTalk: (sessionId: string) => boolean;
  beginHoldToTalk: (sessionId: string) => VoiceCaptureHold | null;
  readHold: LocalVoiceEngineModule['readLocalVoiceHold'];
  prepareForReadAloud: () => Promise<void>;
  isInputEndpointDriven: () => boolean;
  isInputForComposer: () => boolean;
  getInputDeviceLabel: (sessionId: string) => string | undefined;
  announceAgentAssistantText: (sessionId: string, text: string, admit?: () => boolean, answer?: VoiceSessionAnswerAnnouncement) => void;
  /** Explicit current-attempt context; synchronized Session updates do not use this seam. */
  appendAgentContextUpdate: (sessionId: string, update: string) => void;
  appendAgentAutomaticUiContextUpdate: (sessionId: string, update: string) => void;
  isAgentActive: (sessionId: string) => boolean;
  readSpokenPictureDestination: (sessionId: string) => Promise<string | undefined>;
  setMuted: (sessionId: string, muted: boolean) => Promise<void>;
  prepareTypedTurn: (params: Readonly<{
    controlSessionId: string;
    text: string;
  }>) => ReturnType<typeof prepareLocalVoiceTypedTurn>;
  sendAgentTextUpdate: (sessionId: string, update: string | VoiceHostTextNow, context?: string, admit?: () => boolean) => Promise<void>;
  stopSession: (reason?: 'continued_elsewhere', signal?: AbortSignal) => Promise<void>;
  toggleTurn: (
    sessionId: string,
    currentUiContext?: VoiceCurrentUiToolPort,
    requestedTargetSessionAddress?: SessionAddress | null,
    conversationSelection?: VoiceConversationSelection,
    onConversationSelection?: (selection: VoiceConversationSelection) => void,
    onAgentSelection?: VoiceAgentSelectionObserver,
    startMuted?: Parameters<LocalVoiceEngineModule['toggleLocalVoiceTurn']>[6],
  ) => Promise<void>;
}>;

export function createLocalVoiceRuntimeController(): LocalVoiceRuntimeController {
  return {
    abortTurn: async (sessionId, intent) => {
      if (!loadedLocalVoiceEngine && !loadingLocalVoiceEngine) return;
      await runWithLocalVoiceEngine((engine) => engine.abortLocalVoiceTurn(sessionId, intent));
    },
    commitInput: async (sessionId) => await runWithLocalVoiceEngine((engine) => engine.commitLocalVoiceInput(sessionId)),
    canHoldToTalk: sessionId => loadedLocalVoiceEngine?.canHoldLocalVoiceInput(sessionId) ?? false,
    beginHoldToTalk: sessionId => loadedLocalVoiceEngine?.beginLocalVoiceHold(sessionId) ?? null,
    readHold: sessionId => loadedLocalVoiceEngine?.readLocalVoiceHold(sessionId),
    prepareForReadAloud: async () => await runWithLocalVoiceEngine((engine) => engine.prepareLocalVoiceForReadAloud()),
    isInputEndpointDriven: () => loadedLocalVoiceEngine?.isLocalVoiceInputEndpointDriven() ?? false,
    isInputForComposer: () => loadedLocalVoiceEngine?.isLocalVoiceInputForComposer() ?? false,
    getInputDeviceLabel: (sessionId) => loadedLocalVoiceEngine?.readLocalVoiceInputDeviceLabel(sessionId),
    announceAgentAssistantText: (sessionId, text, admit, answer) => {
      loadedLocalVoiceEngine?.announceLocalVoiceAgentAssistantText(sessionId, text, admit, undefined, answer);
    },
    appendAgentContextUpdate: (sessionId, update) => {
      loadedLocalVoiceEngine?.appendLocalVoiceAgentAttemptContextUpdate(sessionId, update);
    },
    appendAgentAutomaticUiContextUpdate: (sessionId, update) => {
      loadedLocalVoiceEngine?.appendLocalVoiceAgentAutomaticUiContextUpdate(sessionId, update);
    },
    readSpokenPictureDestination: async sessionId => loadedLocalVoiceEngine?.readLocalVoiceSpokenPictureDestination(sessionId),
    isAgentActive: (sessionId) => loadedLocalVoiceEngine?.isLocalVoiceAgentActive(sessionId) ?? false,
    setMuted: async (sessionId, muted) => await runWithLocalVoiceEngine((engine) => engine.setLocalVoiceMuted(sessionId, muted)),
    prepareTypedTurn: ({ controlSessionId, text }) => {
      if (loadedLocalVoiceEngine) {
        return loadedLocalVoiceEngine.prepareLocalVoiceTypedTurn(controlSessionId, text);
      }
      return async (options) => {
        const engine = await loadLocalVoiceEngine();
        return await engine.prepareLocalVoiceTypedTurn(controlSessionId, text)(options);
      };
    },
    sendAgentTextUpdate: async (sessionId, update, context, admit) =>
      await runWithLocalVoiceEngine((engine) => engine.sendLocalVoiceAgentTextUpdate(sessionId, update, context, admit)),
    stopSession: async (reason, signal) => {
      if (!loadedLocalVoiceEngine && !loadingLocalVoiceEngine) return;
      await runWithLocalVoiceEngine((engine) => engine.stopLocalVoiceSession(reason, signal));
    },
    toggleTurn: async (sessionId, currentUiContext, requestedTargetSessionAddress, conversationSelection, onConversationSelection, onAgentSelection, startMuted) =>
      await runWithLocalVoiceEngine((engine) => engine.toggleLocalVoiceTurn(sessionId, currentUiContext, requestedTargetSessionAddress, conversationSelection, onConversationSelection, onAgentSelection, startMuted)),
  };
}

export const localVoiceRuntimeController = createLocalVoiceRuntimeController();
