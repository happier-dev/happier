import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';

/** The computer Voice moved to, and the earlier conversation the start there carries along. */
export type VoiceAgentMachineSwitch = Readonly<{
    machineName: string;
    replaySourceConversationSessionId: string | null;
}>;

const machineSwitchBySessionId = new Map<string, VoiceAgentMachineSwitch>();

export function readVoiceAgentMachineSwitch(sessionId: string): VoiceAgentMachineSwitch | null {
    return machineSwitchBySessionId.get(sessionId) ?? null;
}

export function setVoiceAgentMachineSwitch(sessionId: string, machineSwitch: VoiceAgentMachineSwitch): void {
    const normalizedSessionId = normalizeNonEmptyString(sessionId);
    if (!normalizedSessionId) return;
    machineSwitchBySessionId.set(normalizedSessionId, machineSwitch);
}

export function clearVoiceAgentMachineSwitch(sessionId: string): void {
    const normalizedSessionId = normalizeNonEmptyString(sessionId);
    if (!normalizedSessionId) return;
    machineSwitchBySessionId.delete(normalizedSessionId);
}
