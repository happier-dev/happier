import { isReadOnlyTranscriptPermissionReason, type TranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';

export function deriveReadOnlyTranscriptInteraction(
    interaction: TranscriptInteraction,
    readOnly: boolean,
): TranscriptInteraction {
    if (!readOnly) return interaction;
    // Another Session's rows say nothing about this one's computer or process.
    const { machineOffline: _machineOffline, processLost: _processLost, machinePowerWord: _machinePowerWord, ...shown } = interaction;
    return {
        ...shown,
        canSendMessages: false,
        canApprovePermissions: false,
        canApproveActions: false,
        canFork: false,
        permissionDisabledReason: isReadOnlyTranscriptPermissionReason(interaction.permissionDisabledReason)
            ? interaction.permissionDisabledReason
            : 'readOnly',
    };
}
