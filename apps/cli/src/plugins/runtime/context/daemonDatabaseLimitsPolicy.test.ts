import { describe, expect, it } from 'vitest';

import {
    PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1,
    PLUGIN_DAEMON_DATABASE_PROTOCOL_MAXIMUM_BYTES_V1,
} from '@happier-dev/protocol';

import type { PluginDaemonDatabaseLimitsPolicy } from './daemonDatabase';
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

    it('allocates the 512 MiB analytics default for analytics retention-class declarations', async () => {
        const policy: PluginDaemonDatabaseLimitsPolicy = DEFAULT_PLUGIN_DAEMON_DATABASE_LIMITS_POLICY;
        const analytics = await policy.resolvePluginLimits('happier.telemetry', {
            directory: '/exact/database',
            retainedBytes: 0,
            declarations: [{ id: 'analytics', migrations: [], incumbentQueryFixtureId: 'events', retentionClass: 'analytics' }],
        });
        expect(analytics?.maximumDatabaseBytes).toBe(512 * 1024 * 1024);
        expect(analytics?.protocolMaximumDatabaseBytes).toBe(512 * 1024 * 1024);
    });
});

// Filesystem capacity is the external boundary.
describe('Machine retained database allocation', () => {
    it('allows free space below the percentage disk alert threshold', async () => {
        const totalBytes = 1_000 * 1024 * 1024;
        const freeBytes = 50 * 1024 * 1024;
        const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
            readCapacity: async (path) => ({ status: 'known', path, observedAt: 1, freeBytes, totalBytes }),
        });
        const context = { directory: '/exact/database', retainedBytes: 8192, declarations: [{ id: 'capture', migrations: [], incumbentQueryFixtureId: 'events', retention: [{ table: 'events', timeColumn: 'at' }] }] };
        const resolved = await policy.resolvePluginLimits('acme.capture', context);
        expect(resolved?.maximumDatabaseBytes).toBe(8192 + freeBytes);
        expect(await resolved?.readGrowthAllowance?.()).toMatchObject({ availableBytes: freeBytes });
    });
    it('refuses unknown filesystem capacity for retained stores', async () => {
        const context = { directory: '/exact/database', retainedBytes: 0, declarations: [{ id: 'capture', migrations: [], incumbentQueryFixtureId: 'events', retention: [{ table: 'events', timeColumn: 'at' }] }] };
        const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
            readCapacity: async path => ({ status: 'unknown', path, reason: 'unavailable' }),
        });
        expect(await policy.resolvePluginLimits('acme.capture', context)).toBeNull();
    });

    it('caps analytics retention-class plugins at 512 MiB even when Machine disk headroom is larger', async () => {
        const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
            readCapacity: async (path) => ({ status: 'known', path, observedAt: 1, freeBytes: 4 * 1024 * 1024 * 1024 }),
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
