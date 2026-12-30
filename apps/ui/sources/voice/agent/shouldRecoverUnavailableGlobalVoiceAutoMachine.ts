import { ExecutionRunStartFailureDetailsV1Schema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

import { isRpcMethodNotAvailableError, readRpcErrorCode } from '@/sync/runtime/rpcErrors';

export function isVoiceAgentMachineAvailabilityRefusal(error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('details' in error)) return false;
    if (ExecutionRunStartFailureDetailsV1Schema.safeParse(error.details).data?.machineAvailability) return true;
    // Retained Run reads carry the Home diagnostic directly, before Run Start can wrap it.
    return readRpcErrorCode(error) === 'target_unavailable'
        && MachineAvailabilityDiagnosticV1Schema.safeParse(error.details).success;
}

export function shouldRecoverUnavailableGlobalVoiceAutoMachine(error: unknown): boolean {
    const err: any = error;
    if (err?.code === 'VOICE_CONVERSATION_TARGET_MISSING') return true;
    if (err?.code === 'VOICE_AGENT_TARGET_MACHINE_OFFLINE') return true;
    if (isRpcMethodNotAvailableError(err)) return true;
    if (typeof err?.rpcErrorCode === 'string' && err.rpcErrorCode === 'VOICE_AGENT_UNSUPPORTED') return true;
    if (isVoiceAgentMachineAvailabilityRefusal(err)) return true;
    if (err?.code === 'VOICE_AGENT_RUNTIME_UNAVAILABLE') return true;
    return false;
}
