import { resolveSessionHandoffSourceMachine } from '@happier-dev/protocol/sessions/control/handoff/resolveSourceMachine';
import { normalizeSessionHandoffMachineId, type SessionHandoffMachineMetadataLike } from './normalizeSessionHandoffMachineId';

export function resolveSessionHandoffPickerSourceMachineId(input: Readonly<{
    sourceMachineId?: string | null;
    sessionMetadata?: SessionHandoffMachineMetadataLike;
}>): string | null {
    const source = resolveSessionHandoffSourceMachine(input.sessionMetadata, () =>
        normalizeSessionHandoffMachineId(input.sessionMetadata?.machineId)
        ?? normalizeSessionHandoffMachineId(input.sourceMachineId));
    return source.ok ? source.sourceMachineId : null;
}
