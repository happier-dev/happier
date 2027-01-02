import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CODEX_REALTIME_RETRY_UNAVAILABLE, CODEX_REALTIME_SHARED_ACCOUNT_UNAVAILABLE } from '@happier-dev/protocol/voice/realtime/agentSession';
import type { VoiceMachineErrorKind } from '@/voice/runtime/machine/voiceConversationRuntimeTypes';
import type { VoiceAdapterConversationBinding } from '@/voice/session/types';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';

export type AgentRealtimeContributionRef = Readonly<{
  pluginId: string;
  localId: string;
}>;

/** Agent Realtime refusal families and specific causes with their own Voice copy. */
export type AgentRealtimeVoiceBindingDeclineCode = Extract<
  VoiceMachineErrorKind,
  | 'authentication_required'
  | 'session_unavailable'
  | 'unsupported_runtime'
  | 'update_required'
  | 'feature_unavailable'
> | typeof CODEX_REALTIME_SHARED_ACCOUNT_UNAVAILABLE | typeof CODEX_REALTIME_RETRY_UNAVAILABLE | 'VOICE_AGENT_TARGET_MACHINE_OFFLINE';

/**
 * Whether an Agent-realtime conversation can be bound to a session, and — when
 * it cannot — the typed cause.
 *
 * `code: null` is the deliberate "no typed answer exists" case: the inspect RPC
 * never returned, its result did not parse, or the daemon refused without
 * classifying itself. Those remain the generic unknown-host-error fallback
 * rather than being given an invented reason.
 */
export type AgentRealtimeSessionAvailability =
  | Readonly<{ available: true }>
  | Readonly<{ available: false; code: AgentRealtimeVoiceBindingDeclineCode | null; failureCause?: ActionFailureCauseV1 }>;

type InspectAgentRealtimeSession = (input: Readonly<{
  sessionAddress: SessionAddress;
  provider: AgentRealtimeContributionRef;
  agent: AgentRealtimeContributionRef;
}>) => Promise<AgentRealtimeSessionAvailability>;

/**
 * Sole conversion from a typed binding decline to the error the Voice runtime
 * reads. The controller recovers a Start failure code from `error.code`, so the
 * typed reason survives only when it is carried there.
 */
export function agentRealtimeVoiceBindingDeclined(
  code: AgentRealtimeVoiceBindingDeclineCode,
  failureCause?: ActionFailureCauseV1,
) {
  return Object.assign(new Error(code), { code, failureCause });
}

/** Exact Session Voice continues that Session; only Global Voice creates another Agent Session. */
export function canAgentRealtimeVoiceStartNewConversation(scope: 'global' | 'session'): boolean {
  return scope === 'global';
}

export async function resolveAgentRealtimeVoiceConversationBinding(input: Readonly<{
  conversationSelection?: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection;
  onConversationSelection?: (selection: import('@/voice/binding/voiceConversationBindingTypes').VoiceConversationSelection) => void;
  provider: AgentRealtimeContributionRef;
  agent: AgentRealtimeContributionRef;
  controlSessionId: string;
  globalSessionId: string;
  requestedTargetSessionAddress: SessionAddress | null;
  globalConversationServerId: string;
  inspect: InspectAgentRealtimeSession;
  ensureGlobalConversation(input: Readonly<{
    agent: AgentRealtimeContributionRef;
  }>): Promise<string>;
}>): Promise<VoiceAdapterConversationBinding | null> {
  const bind = (conversationSessionAddress: SessionAddress): VoiceAdapterConversationBinding =>
    Object.freeze({
      conversationSessionAddress,
      transcriptMode: 'native_session' as const,
      targetSessionAddress: input.requestedTargetSessionAddress,
    });
  const settle = (
    conversationSessionAddress: SessionAddress,
    availability: AgentRealtimeSessionAvailability,
  ): VoiceAdapterConversationBinding | null => {
    if (availability.available) return bind(conversationSessionAddress);
    if (availability.code) throw agentRealtimeVoiceBindingDeclined(availability.code, availability.failureCause);
    return null;
  };

  const scope = input.controlSessionId === input.globalSessionId ? 'global' : 'session';
  if (input.conversationSelection?.kind === 'new' && !canAgentRealtimeVoiceStartNewConversation(scope)) {
    throw agentRealtimeVoiceBindingDeclined('unsupported_runtime');
  }
  if (scope === 'session') {
    const conversationSessionAddress = input.requestedTargetSessionAddress;
    if (!conversationSessionAddress || conversationSessionAddress.sessionId !== input.controlSessionId) {
      throw agentRealtimeVoiceBindingDeclined('session_unavailable');
    }
    if (input.conversationSelection?.kind === 'continue'
      && !areSessionAddressesEqual(input.conversationSelection.conversationSessionAddress, conversationSessionAddress)) {
      throw agentRealtimeVoiceBindingDeclined('feature_unavailable');
    }
    input.onConversationSelection?.({ kind: 'continue', conversationSessionAddress });
    return settle(conversationSessionAddress, await input.inspect({
      sessionAddress: conversationSessionAddress,
      provider: input.provider,
      agent: input.agent,
    }));
  }

  const conversationSessionId = await input.ensureGlobalConversation({
    agent: input.agent,
  });
  const conversationSessionAddress = {
    serverId: input.globalConversationServerId,
    sessionId: conversationSessionId,
  };
  return settle(conversationSessionAddress, await input.inspect({
    sessionAddress: conversationSessionAddress,
    provider: input.provider,
    agent: input.agent,
  }));
}
