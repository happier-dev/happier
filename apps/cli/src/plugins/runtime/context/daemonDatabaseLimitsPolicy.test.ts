import { describe, expect, it } from 'vitest';

import {
    PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1,
    PLUGIN_DAEMON_DATABASE_PROTOCOL_MAXIMUM_BYTES_V1,
} from '@happier-dev/protocol';

import { createMachinePluginDaemonDatabaseLimitsPolicy, DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY } from './daemonDatabaseLimitsPolicy';

describe('default plugin daemon database limits policy', () => {
    it('returns the single evidence-backed Preview allocation under the protocol ceiling', () => {
        const first = DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY.resolvePluginLimits(
            'examples.background-indexer',
        );
        const second = DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY.resolvePluginLimits(
            'com.example.other-plugin',
        );

        expect(first).toEqual({
            maximumDatabaseBytes: 128 * 1024 * 1024,
            maximumInputBytes: 16 * 1024,
            maximumResultBytes: 16 * 1024,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        });
        expect(first).toEqual(PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1);
        expect(second).toBe(first);
        expect(first?.maximumDatabaseBytes).toBe(PLUGIN_DAEMON_DATABASE_PROTOCOL_MAXIMUM_BYTES_V1);
        expect(DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY.protocolMaximumDatabaseBytes)
            .toBe(PLUGIN_DAEMON_DATABASE_PROTOCOL_MAXIMUM_BYTES_V1);
    });

    it('allocates the 512 MiB analytics default for analytics retention-class declarations', () => {
        const analytics = DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY.resolvePluginLimits('happier.telemetry', {
            directory: '/exact/database',
            retainedBytes: 0,
            declarations: [{ id: 'analytics', migrations: [], incumbentQueryFixtureId: 'events', retentionClass: 'analytics' }],
        });
        expect(analytics?.maximumDatabaseBytes).toBe(512 * 1024 * 1024);
        expect(analytics?.protocolMaximumDatabaseBytes).toBe(512 * 1024 * 1024);
    });
});

// Policy metadata and filesystem capacity are the external boundaries.
describe('Machine retained database allocation', () => {
    it.each([30, null])('preserves the fixed byte floor with retention %s and preserves statement bounds', async (days) => {
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        let freeBytes = 512 * 1024 * 1024;
        const floorBytes = 128 * 1024 * 1024;
        let reads = 0;
        const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
            readPolicy: () => ({ status: 'ready', revision: 1, source: 'stored', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { logRetentionDays: days }, alerts: { disk: { threshold: { freeBytes: floorBytes } } } }) }),
            readCapacity: async (path) => { reads++; expect(path).toBe('/exact/database'); return { status: 'known', path, observedAt: 1, freeBytes, totalBytes: 1024 * 1024 * 1024 }; },
        });
        const context = { directory: '/exact/database', retainedBytes: 8192, declarations: [{ id: 'capture', migrations: [], incumbentQueryFixtureId: 'events', retention: [{ table: 'events', timeColumn: 'at' }] }] };
        const first = await policy.resolvePluginLimits('acme.capture', context);
        expect(first).toMatchObject({ ...PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1, maximumDatabaseBytes: 8192 + freeBytes - floorBytes });
        freeBytes = floorBytes;
        expect(await policy.resolvePluginLimits('acme.capture', context)).toMatchObject({ maximumDatabaseBytes: 8192 });
        expect(reads).toBe(2);
        expect(await policy.resolvePluginLimits('acme.capture')).toEqual(PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1);
        expect(reads).toBe(2);
    });
    it('reserves percentage disk headroom from totalBytes and allows zero growth when already below threshold', async () => {
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const totalBytes = 1_000 * 1024 * 1024;
        let freeBytes = 500 * 1024 * 1024;
        const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
            readPolicy: () => ({ status: 'ready', revision: 1, source: 'stored', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, alerts: { disk: { threshold: { freeFraction: 0.1 } } } }) }),
            readCapacity: async (path) => ({ status: 'known', path, observedAt: 1, freeBytes, totalBytes }),
        });
        const context = { directory: '/exact/database', retainedBytes: 8192, declarations: [{ id: 'capture', migrations: [], incumbentQueryFixtureId: 'events', retention: [{ table: 'events', timeColumn: 'at' }] }] };
        const expectedReserve = Math.floor(0.1 * totalBytes);
        expect(await policy.resolvePluginLimits('acme.capture', context)).toMatchObject({ maximumDatabaseBytes: 8192 + freeBytes - expectedReserve });
        freeBytes = 50 * 1024 * 1024;
        expect(await policy.resolvePluginLimits('acme.capture', context)).toMatchObject({ maximumDatabaseBytes: 8192 });
    });
    it('refuses unknown policy or capacity for retained stores', async () => {
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const context = { directory: '/exact/database', retainedBytes: 0, declarations: [{ id: 'capture', migrations: [], incumbentQueryFixtureId: 'events', retention: [{ table: 'events', timeColumn: 'at' }] }] };
        for (const ready of [false, true]) {
            const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
                readPolicy: () => ready ? { status: 'ready', revision: 1, source: 'stored', policy: MachineResourcesPolicyV1Schema.parse({ v: 1 }) } : { status: 'unavailable' },
                readCapacity: async path => ({ status: 'unknown', path, reason: 'unavailable' }),
            });
            expect(await policy.resolvePluginLimits('acme.capture', context)).toBeNull();
        }
    });

    it('caps analytics retention-class plugins at 512 MiB even when Machine disk headroom is larger', async () => {
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
            readPolicy: () => ({ status: 'ready', revision: 1, source: 'stored', policy: MachineResourcesPolicyV1Schema.parse({ v: 1, alerts: { disk: { threshold: { freeBytes: 128 * 1024 * 1024 } } } }) }),
            readCapacity: async (path) => ({ status: 'known', path, observedAt: 1, freeBytes: 4 * 1024 * 1024 * 1024, totalBytes: 10 * 1024 * 1024 * 1024 }),
        });
        const context = {
            directory: '/exact/database',
            retainedBytes: 64 * 1024 * 1024,
            declarations: [{ id: 'analytics', migrations: [], incumbentQueryFixtureId: 'events', retentionClass: 'analytics' as const, retention: [{ table: 'analyticsEvents', timeColumn: 'at' }] }],
        };
        const resolved = await policy.resolvePluginLimits('happier.telemetry', context);
        expect(resolved?.maximumDatabaseBytes).toBe(512 * 1024 * 1024);
        expect(resolved?.protocolMaximumDatabaseBytes).toBe(512 * 1024 * 1024);
        expect(await resolved?.readGrowthAllowance?.(400 * 1024 * 1024)).toEqual({ availableBytes: 112 * 1024 * 1024, limitedBy: 'pluginQuota' });
        expect(await resolved?.readGrowthAllowance?.(512 * 1024 * 1024)).toEqual({ availableBytes: 0, limitedBy: 'pluginQuota' });
    });
});
