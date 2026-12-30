import { describe, expect, it } from 'vitest';

import { deriveManagedRestrictedMachineIdV1 } from './enrollmentV1';
import { resolveMachineDisplayNameParts } from './machineDisplayNames';

type Source = Parameters<typeof resolveMachineDisplayNameParts>[0][number];

/** Machines whose `name` and `host` reads are counted, as an inventory row's fields would be read. */
function countedFleet(count: number, host: (index: number) => string): Readonly<{ machines: Source[]; reads: () => number }> {
    let reads = 0;
    const machines = Array.from({ length: count }, (_, index) => {
        const machine = { id: `${index.toString(16).padStart(8, '0')}-63e0-436e-ab81` } as { id: string; name: string; host: string };
        Object.defineProperty(machine, 'name', { enumerable: true, get: () => { reads += 1; return 'lima-happier-fresh'; } });
        Object.defineProperty(machine, 'host', { enumerable: true, get: () => { reads += 1; return host(index); } });
        return machine;
    });
    return { machines, reads: () => reads };
}

describe('resolveMachineDisplayNameParts', () => {
    it('names an id once from its first row, as the inventory selects it', () => {
        const machines: Source[] = [
            { id: 'aaaa-machine', name: 'Build', host: 'build.local' },
            { id: 'bbbb-machine', name: 'Build', host: 'other.local' },
            { id: 'aaaa-machine', name: 'Later duplicate', host: 'dup.local' },
        ];
        const names = resolveMachineDisplayNameParts(machines);
        expect(names.get('aaaa-machine')).toEqual({ name: 'Build', hint: 'build.local' });
        expect([...names.keys()]).toEqual(['aaaa-machine', 'bbbb-machine']);
    });

    it('uses a distinct published owner name before an opaque id when Machine names and hosts collide', () => {
        const machines: Source[] = [
            { id: 'aaaa-machine', name: 'Build', host: 'build.local', ownerName: 'Alice' },
            { id: 'bbbb-machine', name: 'Build', host: 'build.local', ownerName: 'Bob' },
        ];
        expect(resolveMachineDisplayNameParts(machines).get('aaaa-machine')?.hint).toBe('Alice');
        expect(resolveMachineDisplayNameParts(machines).get('bbbb-machine')?.hint).toBe('Bob');
        expect(resolveMachineDisplayNameParts(machines.map(machine => ({ ...machine, ownerName: 'Alice' })))
            .get('aaaa-machine')?.hint).toBe('aaaa');
    });

    it('resolves colliding host and owner hints without reusing a retained hint', () => {
        const machines: Source[] = [
            { id: 'aaaa-machine', name: 'Build', host: 'alice' },
            { id: 'bbbb-machine', name: 'Build', host: 'Build', ownerName: 'Alice' },
            { id: 'cccc-machine', name: 'Build', host: 'AAAA' },
        ];
        for (const roster of [machines, [...machines].reverse()]) {
            const names = resolveMachineDisplayNameParts(roster);
            expect(names.get('aaaa-machine')?.hint).toBe('aaaa-');
            expect(names.get('bbbb-machine')?.hint).toBe('bbbb');
            expect(names.get('cccc-machine')?.hint).toBe('AAAA');
        }
    });

    it('reads each Machine a constant number of times however many share its name', () => {
        // QA A holds 483 same-named Machines; the resolver read 233,289 host fields for them in one pass.
        for (const count of [7, 137, 483]) {
            const distinctHosts = countedFleet(count, (index) => `lima-host-${index}`);
            const names = resolveMachineDisplayNameParts(distinctHosts.machines);
            expect(names.get(distinctHosts.machines[5]!.id)).toEqual({ name: 'lima-happier-fresh', hint: 'lima-host-5' });
            expect(distinctHosts.reads()).toBeLessThanOrEqual(count * 6);

            const sharedHost = countedFleet(count, () => 'lima-happier-fresh');
            resolveMachineDisplayNameParts(sharedHost.machines);
            expect(sharedHost.reads()).toBeLessThanOrEqual(count * 6);
        }
    });

    it('falls back to the shortest unique id prefix for peers that share a host, and keeps a unique host as the hint', () => {
        const names = resolveMachineDisplayNameParts([
            { id: 'abcdef01-1', name: 'Build', host: 'shared.local' },
            { id: 'abcdef02-2', name: 'build', host: 'shared.local' },
            { id: 'abcd99-3', name: 'BUILD', host: 'own.local' },
            { id: 'zz', name: 'Build', host: '' },
            { id: 'lone', name: 'Laptop', host: 'laptop.local' },
        ]);
        expect(names.get('abcdef01-1')).toEqual({ name: 'Build', hint: 'abcdef01' });
        expect(names.get('abcdef02-2')).toEqual({ name: 'build', hint: 'abcdef02' });
        expect(names.get('abcd99-3')).toEqual({ name: 'BUILD', hint: 'own.local' });
        expect(names.get('zz')).toEqual({ name: 'Build', hint: 'zz' });
        expect(names.get('lone')).toEqual({ name: 'Laptop', hint: null });
    });

    it('tells apart created computers by the part of their id that differs, never by the beginning they all share', () => {
        const guest = (managedId: string) => deriveManagedRestrictedMachineIdV1({
            homeId: 'home', accountId: 'account', managedId, installationId: 'installation' });
        const [first, second] = [guest('first'), guest('second')];
        const own = (id: string) => id.slice('managed_guest_'.length);
        const pair = resolveMachineDisplayNameParts([{ id: first, name: 'E2B enc' }, { id: second, name: 'E2B enc' }]);
        expect(pair.get(first)).toEqual({ name: 'E2B enc', hint: own(first).slice(0, 4) });
        expect(pair.get(second)).toEqual({ name: 'E2B enc', hint: own(second).slice(0, 4) });

        // One created computer beside others: it still has its own short hint, also when that one is taken.
        const taken = resolveMachineDisplayNameParts([
            { id: first, name: 'Build' },
            { id: 'aaaa-machine', name: 'Build', host: own(first).slice(0, 4) },
        ]);
        expect(taken.get(first)?.hint).toBe(own(first).slice(0, 5));
        const mixed = resolveMachineDisplayNameParts([{ id: first, name: 'Build' }, { id: own(first), name: 'Build' }]);
        expect(new Set([...mixed.values()].map(({ hint }) => hint)).size).toBe(2);
    });

    it('lets a Machine that must not be qualified still count as a peer for the others', () => {
        const names = resolveMachineDisplayNameParts([
            { id: 'aaaa-1', name: 'Build', host: 'mac.local', disambiguate: false },
            { id: 'bbbb-2', name: 'Build', host: 'mac.local' },
        ]);
        expect(names.get('aaaa-1')).toEqual({ name: 'Build', hint: null });
        expect(names.get('bbbb-2')).toEqual({ name: 'Build', hint: 'bbbb' });
    });
});
