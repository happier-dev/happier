import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createMachineVitalsReader } from './createMachineVitalsReader';
import { createLinuxVitalsFixture } from './readers/linux.testkit';
import { NativeVitalsSampleSchema } from './readers/nativeSample';
import { nativeVitalsOutputFixture } from './readers/native.testkit';
import type { ProcessCustodyExecFile } from '@/subprocess/supervision/processCustody';

describe('createMachineVitalsReader', () => {
    it('derives the data-folder device from real Happier home configuration without a dataPath override', async () => {
        const temporaryDirectory = await mkdtemp(join(tmpdir(), 'happier-vitals-factory-'));
        try {
            const dataFolder = await realpath(temporaryDirectory);
            expect(dataFolder).not.toBe(await realpath(homedir()));
            vi.stubEnv('HAPPIER_HOME_DIR', dataFolder);
            vi.resetModules();
            const { configuration } = await import('@/configuration');
            const { createMachineVitalsReader: createConfiguredReader } = await import('./createMachineVitalsReader');
            expect(configuration.happyHomeDir).toBe(dataFolder);
            const raw = NativeVitalsSampleSchema.parse(JSON.parse(nativeVitalsOutputFixture(0)));
            // Darwin uses the real OS free-memory counter, so its native total must describe this host.
            raw.sample.memory.totalBytes = totalmem();
            raw.sample.volumes = [
                { id: 'startup', label: 'Startup', mount: '/', totalBytes: 100_000, availableBytes: 0 },
                { id: 'happier-data', label: 'Data', mount: dataFolder, totalBytes: 200_000, availableBytes: 80_000 },
                { id: 'data-sibling', label: 'Other data', mount: `${dataFolder}2`, totalBytes: 300_000, availableBytes: 200_000 },
            ];
            // Only native helper stdout is stubbed; configuration, realpath and selection stay real.
            const execFile: ProcessCustodyExecFile = async () => ({ stdout: JSON.stringify(raw), stderr: '' });
            const reader = createConfiguredReader({ platform: 'darwin', native: { executablePath: '/helper', execFile } });
            const result = await reader.read({ sampledAt: 1_000_000, monotonicMs: 0, intervalMs: 15_000, overviewExtras: false });
            expect(result, JSON.stringify(result)).toMatchObject({ state: 'reporting', sample: { disk: { reported: true } } });
            if (result.state === 'reporting' && result.sample.disk.reported) {
                expect({ homeVolumeId: result.sample.disk.homeVolumeId }).toEqual({ homeVolumeId: 'happier-data' });
            }
        } finally {
            vi.unstubAllEnvs();
            vi.resetModules();
            await rm(temporaryDirectory, { recursive: true, force: true });
        }
    });

    it('forwards the daemon lifetime to native launches on both platforms', async () => {
        const controller = new AbortController();
        controller.abort();
        const execFile: ProcessCustodyExecFile = async (_command, _args, options) => {
            if (options.signal?.aborted) throw new Error('OS launch cancelled');
            return { stdout: JSON.stringify({ v: 1, t: 'vitals-sample', sample: {
                cpu: [{ user: 1, system: 1, idle: 1 }],
                memory: { totalBytes: 100, availableBytes: 50, pressureLevel: 'not_reported', pressureSource: 'none' },
                volumes: [], interfaces: [],
            } }), stderr: '' };
        };
        for (const platform of ['darwin', 'win32'] as const) {
            const reader = createMachineVitalsReader({ platform, signal: controller.signal, native: { executablePath: '/helper', execFile } });
            expect(await reader.read({ sampledAt: 0, monotonicMs: 0, intervalMs: 2000, overviewExtras: false })).toEqual({ state: 'unavailable', reason: 'helper_failing' });
        }
    });
    it('uses procfs on Linux and the typed helper availability contract on macOS and Windows', async () => {
        const fixture = await createLinuxVitalsFixture();
        try {
            const input = { sampledAt: 1_000_000, monotonicMs: 0, intervalMs: 60_000, overviewExtras: false };
            const linux = createMachineVitalsReader({ platform: 'linux', linux: { root: fixture.root } });
            expect(await linux.read(input)).toMatchObject({ state: 'reporting', sample: { memory: { usedBytes: 61_440_000 } } });
            for (const platform of ['darwin', 'win32'] as const) {
                // Missing executable is a genuine OS/process boundary, not mocked reader logic.
                const native = createMachineVitalsReader({ platform, linux: { root: fixture.root }, native: { executablePath: null } });
                expect(await native.read(input)).toEqual({ state: 'unavailable', reason: 'helper_missing' });
            }
        } finally {
            await fixture.cleanup();
        }
    });
});
