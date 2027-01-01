import type { Settings } from '@/sync/domains/settings/settings';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';
import { createSelectedVoiceMachineClient, type AccountVoiceMachineOperation } from '@/voice/credentials/selectedMachineClient';
import { resolveVoiceExecutionMachineId } from '@/voice/settings/executionMachine';
import type { BoundAccountVoiceSpeechSettings } from '@/voice/credentials/accountVoiceOperationService';

export type VoiceReadAloudAdmission = BoundAccountVoiceSpeechSettings & Readonly<{
    settings: Settings;
    machine: AccountVoiceMachineOperation | null;
}>;

export function captureVoiceReadAloud(settings: Settings, lifetime: ServerAccountScopeLifetime): VoiceReadAloudAdmission {
    const machineId = resolveVoiceExecutionMachineId();
    return {
        settings,
        lifetime,
        settingsScope: lifetime.scope,
        decrypt: sync.captureSettingsSecretOpener(),
        machine: machineId ? createSelectedVoiceMachineClient().bindAccountOperation(machineId, lifetime) : null,
    };
}
