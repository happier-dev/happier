import { resolveSessionHandoffSourceMachine } from '@happier-dev/protocol/sessions/control/handoff/resolveSourceMachine';
import { normalizeSessionHandoffMachineId, type SessionHandoffMachineMetadataLike } from './normalizeSessionHandoffMachineId';

export function resolveSessionHandoffPickerSourceMachine(input: Readonly<{
    sourceMachineId?: string | null;
    sessionMetadata?: SessionHandoffMachineMetadataLike;
}>) {
    return resolveSessionHandoffSourceMachine(input.sessionMetadata, () =>
        normalizeSessionHandoffMachineId(input.sessionMetadata?.machineId)
        ?? normalizeSessionHandoffMachineId(input.sourceMachineId));
}
