import { orderFleetMachines, type FleetMachine, type MachineFleetWidgetModel } from '@/components/machines/widgets/MachineFleetWidget';
import { partitionMachineFleetPresence } from '@/sync/domains/machines/reachability/machineReachability';
import { createMachineFixture, createMachineMetadataFixture } from './machineFixtures';

const SERVER_ID = 'home-specimen';
const machines = [
    { id: 'specimen-studio', name: 'Studio Mac', platform: 'darwin', online: true },
    { id: 'specimen-build', name: 'Build Linux', platform: 'linux', online: true },
    { id: 'specimen-travel', name: 'Travel Laptop', platform: 'darwin', online: false },
    { id: 'specimen-spare', name: 'Spare Desktop', platform: 'win32', online: false },
];

export function createHomeFleetWidgetFixture(now: number): MachineFleetWidgetModel {
    const fleet = orderFleetMachines(machines.map(({ id, name, platform, online }): FleetMachine => ({
        key: JSON.stringify([SERVER_ID, id]),
        serverId: SERVER_ID,
        machine: createMachineFixture({ id, active: online, activeAt: online ? now : now - 86_400_000,
            metadata: createMachineMetadataFixture({ host: name, platform }) }),
        name,
        online,
        fleetPresence: { member: true, online, reachability: online ? 'reachable' : 'unreachable' },
        thisComputer: false,
    })));
    return {
        serverId: SERVER_ID,
        status: 'idle',
        settled: true,
        refresh() {},
        fleet,
        thisComputerMachineId: null,
        presence: partitionMachineFleetPresence(fleet, row => row.fleetPresence),
        ranked: [],
        needsByKey: new Map(),
        reportingCount: 0,
    };
}
