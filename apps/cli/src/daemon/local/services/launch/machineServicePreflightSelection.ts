import { machineServiceNativeIdentityKeyV1 } from '@happier-dev/protocol/machines/machineServiceWatchesV1';
import type { MachineServiceRowV1, MachineServicesListInputV1 } from '@happier-dev/protocol/actions/specs/machine/services';

/** P30 matches visible labels, retained container names, and native facts separately. Display names do not identify native instances. */
export function createMachineServicePreflightMatcher(query: MachineServicesListInputV1['preflight']) {
    if (!query) return (_row: MachineServiceRowV1 | null, _containerNames?: readonly string[]) => true;
    const ports = new Set(query.ports.map(String));
    const names = new Set(query.nativeNames.map(machineServiceNativeIdentityKeyV1));
    const displayNames = new Set(query.displayNames);
    return (row: MachineServiceRowV1 | null, containerNames?: readonly string[]): boolean => row !== null && (
        displayNames.has(row.name)
        || containerNames?.some(name => displayNames.has(name)) === true
        || row.nativeInstance !== undefined && names.has(machineServiceNativeIdentityKeyV1(row.nativeInstance))
        || row.port != null && ports.has(String(row.port))
        || row.configuration?.ports.some(port => port.published != null && ports.has(String(port.published))) === true
    );
}

/**
 * Projects the matched native container name onto the existing `native.displayName` field during a preflight read
 * so approval presenters display the colliding literal rather than an unrelated incumbent host port.
 */
export function projectMachineServicePreflightRow(
    row: MachineServiceRowV1,
    query: MachineServicesListInputV1['preflight'],
    containerNames?: readonly string[],
): MachineServiceRowV1 {
    if (!query || !containerNames?.length) return row;
    const displayNames = new Set(query.displayNames);
    const matchedContainerName = containerNames.find(name => displayNames.has(name));
    if (!matchedContainerName || row.native?.displayName === matchedContainerName) return row;
    return {
        ...row,
        native: {
            phase: row.native?.phase ?? 'unknown',
            readiness: row.native?.readiness ?? 'not_reported',
            ...(row.native?.composeServices ? { composeServices: row.native.composeServices } : {}),
            displayName: matchedContainerName,
        },
    };
}
