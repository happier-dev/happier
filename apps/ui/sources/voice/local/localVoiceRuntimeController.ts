import type { VoiceAgentSelectionObserver } from '@/voice/binding/voiceConversationBindingTypes';
import type { prepareLocalVoiceAgentTextTurn } from './localVoiceEngine';
import type { VoiceCurrentUiToolPort } from '@/voice/tools/currentUiContextToolPort';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { VoiceConversationSelection } from '@/voice/binding/voiceConversationBindingTypes';

type LocalVoiceEngineModule = typeof import('./localVoiceEngine');

let loadedLocalVoiceEngine: LocalVoiceEngineModule | null = null;
let loadingLocalVoiceEngine: Promise<LocalVoiceEngineModule> | null = null;

function loadLocalVoiceEngine(): Promise<LocalVoiceEngineModule> {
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

export type LocalVoiceRuntimeController = Readonly<{
  abortTurn: (sessionId: string) => Promise<void>;
  commitInput: (sessionId: string) => Promise<void>;
  prepareForReadAloud: () => Promise<void>;
  isInputEndpointDriven: () => boolean;
  getInputDeviceLabel: (sessionId: string) => string | undefined;
  announceAgentAssistantText: (sessionId: string, text: string) => void;
  /** Explicit current-attempt context; synchronized Session updates do not use this seam. */
  appendAgentContextUpdate: (sessionId: string, update: string) => void;
  appendAgentAutomaticUiContextUpdate: (sessionId: string, update: string) => void;
  isAgentActive: (sessionId: string) => boolean;
  setMuted: (sessionId: string, muted: boolean) => Promise<void>;
  prepareAgentTextTurn: (params: Readonly<{
    controlSessionId: string;
    text: string;
  }>) => ReturnType<typeof prepareLocalVoiceAgentTextTurn>;
  sendAgentTextUpdate: (sessionId: string, update: string, context?: string) => Promise<void>;
  stopSession: (reason?: 'continued_elsewhere', signal?: AbortSignal) => Promise<void>;
  toggleTurn: (
    sessionId: string,
    currentUiContext?: VoiceCurrentUiToolPort,
    requestedTargetSessionAddress?: SessionAddress | null,
    conversationSelection?: VoiceConversationSelection,
    onConversationSelection?: (selection: VoiceConversationSelection) => void,
    onAgentSelection?: VoiceAgentSelectionObserver,
  ) => Promise<void>;
}>;

export function createLocalVoiceRuntimeController(): LocalVoiceRuntimeController {
  return {
    abortTurn: async (sessionId) => {
      if (!loadedLocalVoiceEngine && !loadingLocalVoiceEngine) return;
      await (await loadLocalVoiceEngine()).abortLocalVoiceTurn(sessionId);
    },
    commitInput: async (sessionId) => await (await loadLocalVoiceEngine()).commitLocalVoiceInput(sessionId),
    prepareForReadAloud: async () => await (await loadLocalVoiceEngine()).prepareLocalVoiceForReadAloud(),
    isInputEndpointDriven: () => loadedLocalVoiceEngine?.isLocalVoiceInputEndpointDriven() ?? false,
    getInputDeviceLabel: (sessionId) => loadedLocalVoiceEngine?.readLocalVoiceInputDeviceLabel(sessionId),
    announceAgentAssistantText: (sessionId, text) => {
      loadedLocalVoiceEngine?.announceLocalVoiceAgentAssistantText(sessionId, text);
    },
    appendAgentContextUpdate: (sessionId, update) => {
      loadedLocalVoiceEngine?.appendLocalVoiceAgentAttemptContextUpdate(sessionId, update);
    },
    appendAgentAutomaticUiContextUpdate: (sessionId, update) => {
      loadedLocalVoiceEngine?.appendLocalVoiceAgentAutomaticUiContextUpdate(sessionId, update);
    },
    isAgentActive: (sessionId) => loadedLocalVoiceEngine?.isLocalVoiceAgentActive(sessionId) ?? false,
    setMuted: async (sessionId, muted) => await (await loadLocalVoiceEngine()).setLocalVoiceMuted(sessionId, muted),
    prepareAgentTextTurn: ({ controlSessionId, text }) => {
      if (loadedLocalVoiceEngine) {
        return loadedLocalVoiceEngine.prepareLocalVoiceAgentTextTurn(controlSessionId, text);
      }
      return async (durableDispatch, onAccepted) => {
        const engine = await loadLocalVoiceEngine();
        return await engine.prepareLocalVoiceAgentTextTurn(controlSessionId, text)(durableDispatch, onAccepted);
      };
    },
    sendAgentTextUpdate: async (sessionId, update, context) =>
      await (await loadLocalVoiceEngine()).sendLocalVoiceAgentTextUpdate(sessionId, update, context),
    stopSession: async (reason, signal) => {
      if (!loadedLocalVoiceEngine && !loadingLocalVoiceEngine) return;
      await (await loadLocalVoiceEngine()).stopLocalVoiceSession(reason, signal);
    },
    toggleTurn: async (sessionId, currentUiContext, requestedTargetSessionAddress, conversationSelection, onConversationSelection, onAgentSelection) =>
      await (await loadLocalVoiceEngine()).toggleLocalVoiceTurn(sessionId, currentUiContext, requestedTargetSessionAddress, conversationSelection, onConversationSelection, onAgentSelection),
  };
}

export const localVoiceRuntimeController = createLocalVoiceRuntimeController();
