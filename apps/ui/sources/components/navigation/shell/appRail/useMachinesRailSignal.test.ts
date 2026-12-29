import { describe, expect, it } from 'vitest';

import { buildMachinesRailSeen, resolveMachinesRailSignal } from './useMachinesRailSignal';

const calm = { accountScope: null, needsYou: [], look: [], failingServices: [], reportingMachineKeys: [], lastAutomaticAction: null, headline: null } as const;
const look = (serverId: string, machineId: string, reasonKey: string) => ({
    machineKey: JSON.stringify([serverId, machineId]), reasonKey, target: { serverId, machineId },
    reason: { key: reasonKey, kind: 'memory_pressure', level: 'look', metric: 'memory', since: 1, pressure: 'elevated', swapping: false } as const,
});
const NO_SEEN = { look: {}, guardSeenAt: 0 };

describe('the Machines rail badge (R4)', () => {
    it('counts the machines that need you, whatever this device has seen', () => {
        const fleet = { ...calm, needsYou: [{ serverId: 'a', machineId: 'm1' }, { serverId: 'a', machineId: 'm2' }],
            look: [look('a', 'm3', 'disk:/data')] };
        expect(resolveMachinesRailSignal({ fleet, seen: buildMachinesRailSeen(fleet, 10) }))
            .toEqual({ level: 'needs_you', signal: { kind: 'count', value: 2, tone: 'attention' } });
    });

    it('dots a reason worth a look until the popover opens, and again only for a new reason', () => {
        const fleet = { ...calm, look: [look('a', 'm3', 'disk:/data')] };
        expect(resolveMachinesRailSignal({ fleet, seen: NO_SEEN }).signal).toEqual({ kind: 'dot', tone: 'attention' });
        const seen = buildMachinesRailSeen(fleet, 10);
        expect(resolveMachinesRailSignal({ fleet, seen }).signal).toBeNull();
        const worse = { ...calm, look: [...fleet.look, look('a', 'm3', 'memory:elevated')] };
        expect(resolveMachinesRailSignal({ fleet: worse, seen }).signal).toEqual({ kind: 'dot', tone: 'attention' });
    });

    it('dots a new episode of a previously seen reason without observing its recovery', () => {
        const oldReason = look('a', 'm3', 'disk:/data');
        const seen = buildMachinesRailSeen({ ...calm, look: [oldReason] }, 10);
        const recurrence = { ...oldReason, reason: { ...oldReason.reason, since: 20 } };
        expect(resolveMachinesRailSignal({ fleet: { ...calm, look: [recurrence] }, seen }).signal)
            .toEqual({ kind: 'dot', tone: 'attention' });
    });

    it('shows a muted dot when the guard acted since the popover was last opened, and nothing when calm', () => {
        const acted = { ...calm, lastAutomaticAction: { machineKey: { serverId: 'a', machineId: 'm3' },
            action: { at: 50, kind: 'stopped_session', entryId: 'entry', undoable: true, facts: { rule: 'idle_sessions' } } } } as const;
        expect(resolveMachinesRailSignal({ fleet: acted, seen: { look: {}, guardSeenAt: 40 } }).signal).toEqual({ kind: 'dot', tone: 'neutral' });
        expect(resolveMachinesRailSignal({ fleet: acted, seen: { look: {}, guardSeenAt: 60 } }).signal).toBeNull();
        expect(resolveMachinesRailSignal({ fleet: calm, seen: NO_SEEN }).signal).toBeNull();
    });
});
