import { describe, expect, it } from 'vitest';

import { VOICE_AGENT_GLOBAL_SESSION_ID } from '@/voice/agent/voiceAgentGlobalSessionId';

import { applyRecoveredGlobalVoiceMachineDecision } from './applyRecoveredGlobalVoiceMachineDecision';
import { readVoiceAgentMachineSwitch, setVoiceAgentMachineSwitch } from './voiceAgentRecoveryReplayState';

describe('applyRecoveredGlobalVoiceMachineDecision', () => {
    it('keeps the new computer and the earlier conversation for the start that follows', () => {
        applyRecoveredGlobalVoiceMachineDecision({
            kind: 'switch', nextMachineName: 'Studio', replaySourceConversationSessionId: 'voice-session-1',
        });

        expect(readVoiceAgentMachineSwitch(VOICE_AGENT_GLOBAL_SESSION_ID))
            .toEqual({ machineName: 'Studio', replaySourceConversationSessionId: 'voice-session-1' });
    });

    it('forgets an earlier switch on a retry on the same computer', () => {
        setVoiceAgentMachineSwitch(VOICE_AGENT_GLOBAL_SESSION_ID,
            { machineName: 'Studio', replaySourceConversationSessionId: 'voice-session-stale' });

        applyRecoveredGlobalVoiceMachineDecision({ kind: 'retry' });

        expect(readVoiceAgentMachineSwitch(VOICE_AGENT_GLOBAL_SESSION_ID)).toBeNull();
    });
});
