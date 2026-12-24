import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';

import { clearVoiceAgentMachineSwitch, setVoiceAgentMachineSwitch } from './voiceAgentRecoveryReplayState';
import type { recoverUnavailableGlobalVoiceAutoMachine } from './recoverUnavailableGlobalVoiceAutoMachine';

export function applyRecoveredGlobalVoiceMachineDecision(
    decision: Awaited<ReturnType<typeof recoverUnavailableGlobalVoiceAutoMachine>>,
): void {
    clearVoiceAgentMachineSwitch(VOICE_AGENT_GLOBAL_SESSION_ID);
    if (decision.kind !== 'switch') return;
    setVoiceAgentMachineSwitch(VOICE_AGENT_GLOBAL_SESSION_ID, {
        machineName: decision.nextMachineName,
        replaySourceConversationSessionId: decision.replaySourceConversationSessionId,
    });
}
