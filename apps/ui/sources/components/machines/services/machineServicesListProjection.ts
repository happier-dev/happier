import { MachineServicesListResultV1Schema, type MachineServiceRowV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

type ServiceUsage = Exclude<MachineServiceRowV1['usage'], undefined>;
type WireResult = ReturnType<typeof MachineServicesListResultV1Schema.parse>;
type ListResult = (Exclude<WireResult, { kind: 'snapshot' }> | (Extract<WireResult, { kind: 'snapshot' }>
    & Readonly<{ usageByServiceId: ReadonlyMap<string, ServiceUsage> }>))
    & Readonly<{ firstInventoryCount: number | null }>;
export type MachineServiceNativeConflicts = NonNullable<Extract<ListResult, { kind: 'snapshot' }>['nativeConflicts']>;

/** The Machine page and Environment controller consume the same admitted row identities. */
export const machineServicesListProjection = Object.freeze({
    decode(content: Readonly<{ bytes: Uint8Array }>, previous: ListResult | undefined): ListResult {
        const next = MachineServicesListResultV1Schema.parse(JSON.parse(new TextDecoder().decode(content.bytes)));
        const firstInventoryCount = previous?.firstInventoryCount ?? (next.kind === 'snapshot' ? next.services.length : null);
        if (next.kind !== 'snapshot') return { ...next, firstInventoryCount };
        const snapshot = previous?.kind === 'snapshot' ? previous : undefined;
        const byId = new Map(snapshot?.services.map(row => [row.serviceId, row]));
        const usageByServiceId = new Map<string, ServiceUsage>();
        let unchangedUsage = 0;
        // Usage pushes leave the inventory used for grouping and sorting intact.
        const services = next.services.map((row) => {
            if (row.usage !== undefined) {
                const { usage, ...inventory } = row;
                const retainedUsage = snapshot?.usageByServiceId.get(row.serviceId);
                if (retainedUsage !== undefined && sameStrictJsonValue(retainedUsage, usage)) {
                    usageByServiceId.set(row.serviceId, retainedUsage);
                    unchangedUsage++;
                } else {
                    usageByServiceId.set(row.serviceId, usage);
                }
                row = inventory;
            }
            const retained = byId.get(row.serviceId);
            return retained && sameStrictJsonValue(retained, row) ? retained : row;
        });
        const sameRows = snapshot && services.length === snapshot.services.length
            && services.every((row, index) => row === snapshot.services[index]);
        const sameUsage = snapshot && unchangedUsage === usageByServiceId.size
            && unchangedUsage === snapshot.usageByServiceId.size;
        return snapshot && sameRows && sameUsage && next.coverage === snapshot.coverage
            && sameStrictJsonValue(next.nativeConflicts, snapshot.nativeConflicts)
            ? snapshot
            : { ...next, services: sameRows ? snapshot.services : services,
                usageByServiceId: sameUsage ? snapshot.usageByServiceId : usageByServiceId, firstInventoryCount };
    },
});
