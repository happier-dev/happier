import { describe, expect, it } from 'vitest';
import { RPC_METHODS } from '../../rpc/methods.js';
import { resolveMachineRpcRoutePolicy } from '../peer/mediation/rpc/routePolicyV1.js';
import { MachineVitalsGetInputV1Schema, MachineVitalsSnapshotV1Schema, MachineVitalsWatchResultV1Schema } from './machineVitalsRpcV1.js';
import { MachineVitalsHostFactsV1Schema, MachineVitalsSampleV1Schema } from './machineVitalsSampleV1.js';

describe('Machine vitals V1 transport', () => {
    it('keeps optional off facts and drops unknown GPU presentation fields without changing known-field validation', () => {
        const sample = { v: 1, sampledAt: 1, intervalMs: 2000,
            cpu: { reported: false, reason: 'platform' }, memory: { reported: false, reason: 'platform' },
            disk: { reported: false, reason: 'platform' }, network: { reported: false, reason: 'platform' } };
        expect(MachineVitalsSampleV1Schema.parse({ ...sample, gpu: [{ name: 'GPU', powerState: 'off', futureDisplay: 'quiet' }] }).gpu)
            .toEqual([{ name: 'GPU', powerState: 'off' }]);
        expect(MachineVitalsSampleV1Schema.parse({ ...sample, gpu: [{ name: 'GPU', busyPct: 0 }] }).gpu)
            .toEqual([{ name: 'GPU', busyPct: 0 }]);
        expect(MachineVitalsSampleV1Schema.safeParse({ ...sample, gpu: [{ name: 'GPU', powerState: 'failed' }] }).success).toBe(false);
    });
    it('permits shared Machine Use reads over the ephemeral route', () => {
        for (const method of [RPC_METHODS.MACHINES_VITALS_GET, RPC_METHODS.MACHINES_VITALS_HISTORY_GET, RPC_METHODS.DAEMON_VITALS_WATCH]) {
            expect(resolveMachineRpcRoutePolicy(method)).toMatchObject({ routeClass: 'direct_ephemeral', sharedMachineAccess: 'use' });
        }
    });
    it('keeps requests and protected snapshots exact and projects watch replies', () => {
        expect(MachineVitalsGetInputV1Schema.safeParse({ machineId: 'm', accountId: 'other' }).success).toBe(false);
        expect(MachineVitalsWatchResultV1Schema.parse({ changed: false, annotation: {} })).toEqual({ changed: false });
        expect(MachineVitalsSnapshotV1Schema.safeParse({ state: 'reporting', sample: null,
            series5m: { cpu: [{ t: 0, y: null, native: {} }], memory: [], networkRx: [], networkTx: [] } }).success).toBe(false);
    });
    it('accepts optional non-negative finite integer diskTotalBytes on host facts and stays backward-compatible without it', () => {
        const legacyHost = { logicalCores: 8, memoryTotalBytes: 16 * 1024 ** 3, bootedAt: 1000 };
        expect(MachineVitalsHostFactsV1Schema.parse(legacyHost)).toEqual(legacyHost);
        expect(MachineVitalsHostFactsV1Schema.parse({ ...legacyHost, diskTotalBytes: 0 }).diskTotalBytes).toBe(0);
        const withDisk = { ...legacyHost, diskTotalBytes: 512 * 1024 ** 3 };
        expect(MachineVitalsHostFactsV1Schema.parse(withDisk)).toEqual(withDisk);
        for (const invalid of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '512']) {
            expect(MachineVitalsHostFactsV1Schema.safeParse({ ...legacyHost, diskTotalBytes: invalid }).success).toBe(false);
        }
    });
});
