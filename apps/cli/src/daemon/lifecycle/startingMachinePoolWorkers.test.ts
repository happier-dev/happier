import { describe, expect, it } from 'vitest';

import { createStartingMachinePoolWorkers } from './startingMachinePoolWorkers';

const automaticPool = { startOrigin: 'automatic' as const, poolId: '00000000-0000-4000-8000-000000000001', sessionsPerMachine: 1 };

function setup(readPressure: () => 'full' | 'room' = () => 'room') {
    return createStartingMachinePoolWorkers({ machineId: () => 'computer', readPressure });
}

const reachedTarget = {
    admitted: false,
    wait: {
        kind: 'waiting_for_capacity',
        poolId: automaticPool.poolId,
        blockers: [{ machineId: 'computer', reason: 'session_target_reached' }],
    },
};

describe('starting workers on the receiving computer', () => {
    it('lets a Session and a Run from different leads compete for the same place', () => {
        const owner = setup();
        expect(owner.begin('session:lead-a:creation', automaticPool)).toEqual({ admitted: true });
        expect(owner.begin('run:lead-b:creation', automaticPool)).toEqual(reachedTarget);
        expect(owner.begin('session:lead-b:creation', automaticPool)).toEqual(reachedTarget);
    });

    it('counts a lost reply once and releases the place when the accepted start fails', () => {
        const owner = setup();
        expect(owner.begin('run:lead-a:creation', automaticPool)).toEqual({ admitted: true });
        expect(owner.begin('run:lead-a:creation', automaticPool)).toEqual({ admitted: true });
        expect(owner.begin('session:lead-b:creation', automaticPool)).toEqual(reachedTarget);
        owner.end('run:lead-a:creation');
        expect(owner.begin('session:lead-b:creation', automaticPool)).toEqual({ admitted: true });
    });

    it('admits a helper once its parent starts its first turn', () => {
        const owner = setup();
        expect(owner.begin('session:parent', automaticPool)).toEqual({ admitted: true });
        owner.end('session:parent');
        expect(owner.begin('run:helper', automaticPool)).toEqual({ admitted: true });
    });

    it('allows presses and exact starts through full pressure and counts them against later automatic starts', () => {
        let pressure: 'room' | 'full' = 'full';
        const owner = setup(() => pressure);
        expect(owner.begin('session:press')).toEqual({ admitted: true });
        expect(owner.begin('run:exact')).toEqual({ admitted: true });
        expect(owner.begin('run:automatic', automaticPool)).toMatchObject({
            admitted: false,
            wait: { blockers: [{ reason: 'machine_busy' }] },
        });
        pressure = 'room';
        expect(owner.begin('run:automatic', automaticPool)).toEqual(reachedTarget);
    });

    it.each([2, 20])('admits %i overlapping own-computer starts until the established pressure rule reports full', (workers) => {
        let pressure: 'room' | 'full' = 'room';
        const owner = setup(() => pressure);
        const { sessionsPerMachine: _, ...ownComputer } = automaticPool;
        for (let worker = 0; worker < workers; worker += 1) {
            expect(owner.begin(`worker:${worker}`, ownComputer)).toEqual({ admitted: true });
        }
        pressure = 'full';
        expect(owner.begin('session:e', ownComputer)).toMatchObject({
            admitted: false,
            wait: { blockers: [{ reason: 'machine_busy' }] },
        });
    });
});
