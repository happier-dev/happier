import type { AgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

export type VoiceAgentRequestHook = (
    addressInput: SessionAddress,
    requestId: string,
    requestKind: AgentRequestKind,
    toolName: string,
    toolArgs: unknown,
    turnId?: string,
  requestCreatedAt?: number,
) => void;

let registeredOnAgentRequest: VoiceAgentRequestHook | null = null;

/** Registers `voiceHooks.onAgentRequest` when the Voice runtime loads, keeping cold boot free of Voice modules. */
export function registerVoiceAgentRequestHook(hook: VoiceAgentRequestHook): void {
    registeredOnAgentRequest = hook;
}

export function getVoiceAgentRequestHook(): VoiceAgentRequestHook | null {
    return registeredOnAgentRequest;
}
