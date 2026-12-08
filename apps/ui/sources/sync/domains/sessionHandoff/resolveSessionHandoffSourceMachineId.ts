import { resolveSessionHandoffSourceMachine } from '@happier-dev/protocol/sessions/control/handoff/resolveSourceMachine';
import { normalizeSessionHandoffMachineId, type SessionHandoffMachineMetadataLike } from './normalizeSessionHandoffMachineId';

export function resolveSessionHandoffSourceMachineId(input: Readonly<{
    reachableMachineId?: string | null;
    sourceMachineId?: string | null;
    sessionMetadata?: SessionHandoffMachineMetadataLike;
}>): string | null {
    const source = resolveSessionHandoffSourceMachine(input.sessionMetadata, () =>
        normalizeSessionHandoffMachineId(input.reachableMachineId)
        ?? normalizeSessionHandoffMachineId(input.sourceMachineId)
        ?? normalizeSessionHandoffMachineId(input.sessionMetadata?.machineId));
    return source.ok ? source.sourceMachineId : null;
}
