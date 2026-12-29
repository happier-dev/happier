import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { readMachineServiceWatchesV1, type MachineMetadataFieldReadV1 } from '@happier-dev/protocol';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { scanPlatformLocalServices } from '../inventory/platform/scan';
import { createLocalServicesDaemonRuntime } from '../runtime';
import { createMachineServicesRuntime } from './machineServices';

describe('bundled listener Machine services', () => {
    it('follows the same socket across process replacement and distinguishes unreadable inventory from absence', async () => {
        const target = { serverId: 'home', machineId: 'machine' };
        const adapter = { pluginId: 'happier.machine.services', localId: 'listener' };
        const context = { surface: 'cli' as const, authority: 'present_user' as const };
        const machineAdmission = { isCustodian: true };
        let readable = true;
        const inventory = createLocalServicesDaemonRuntime({ ...target, inventoryEnabled: () => true, startLoop: false,
            scan: options => readable ? scanPlatformLocalServices(options) : Promise.resolve({
                listeners: [], processes: new Map(), workspaces: [], diagnostics: [{ severity: 'error' as const,
                    code: ({ darwin: 'darwin_lsof_scan_failed', win32: 'windows_netstat_scan_failed' } as Record<string, string>)[process.platform]
                        ?? 'linux_procfs_scan_failed' }],
            }),
        });
        let metadata: MachineMetadataFieldReadV1 = { status: 'ready', metadataVersion: 1, metadata: { displayName: 'Machine' } };
        const runtime = createMachineServicesRuntime({ target, readMetadata: () => metadata,
            readListenerInventory: () => inventory.inventoryRoutes.listenerInventory,
            captureMetadataPort: () => ({ read: async () => metadata, compareAndSwap: async input => {
                if (metadata.status !== 'ready') return metadata;
                if (metadata.metadataVersion !== input.expectedMetadataVersion) return { ...metadata, status: 'conflict' };
                metadata = { status: 'ready', metadataVersion: metadata.metadataVersion + 1, metadata: input.metadata };
                return { ...metadata, status: 'applied' };
            } }),
        });
        const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.machine.services'] } });
        let child: ChildProcess | undefined;
        async function start(port: number) {
            const processChild = spawn(process.execPath, ['-e',
                `const server = require('node:net').createServer(); server.listen(${port}, '127.0.0.1', () => console.log(server.address().port));`,
            ], { stdio: ['ignore', 'pipe', 'inherit'] });
            child = processChild;
            const [output] = await Promise.race([once(processChild.stdout!, 'data'), once(processChild, 'exit').then(() => {
                throw new Error('Socket fixture exited before listening');
            })]);
            return Number(String(output).trim());
        }
        async function stop() {
            const active = child;
            child = undefined;
            if (!active || active.exitCode !== null || active.signalCode !== null) return;
            const exited = once(active, 'exit');
            active.kill();
            await exited;
        }
        try {
            const port = await start(0);
            const firstPid = child?.pid;
            expect((await inventory.inventoryRoutes.getSnapshot()).entries).toEqual(expect.arrayContaining([
                expect.objectContaining({ port, protocol: 'tcp', address: expect.objectContaining({ host: '127.0.0.1' }) }),
            ]));
            const entry = inventory.inventoryRoutes.readCurrentSnapshot().entries.find(entry => entry.port === port && entry.address.host === '127.0.0.1')!;
            expect(await inventory.inventoryRoutes.patchLabel({ inventoryId: entry.id, source: 'user',
                label: { text: 'Local socket' }, now: Date.now() })).toEqual({ ok: true });
            const discoveryInput = { ...target, adapter };
            const discovery = await runtime.execute({ actionId: 'machines.services.discovery', input: discoveryInput, context, machineAdmission });
            if (!('kind' in discovery) || discovery.kind !== 'snapshot' || !('candidates' in discovery)) throw new Error('Expected listener discovery');
            const candidate = discovery.candidates.find(entry => entry.name === 'Local socket');
            expect(candidate).toMatchObject({ nativeResourceId: JSON.stringify(['tcp', '127.0.0.1', port]),
                observation: { phase: 'running' } });
            const result = await runtime.execute({ actionId: 'machines.services.watch', context, machineAdmission,
                input: { ...target, selection: [{ candidateId: candidate!.candidateId, expectedRevision: candidate!.revision }], lifecyclePurpose: 'development' } });
            expect(result).toMatchObject({ kind: 'selection', outcomes: [{ result: { kind: 'applied' } }] });
            const handle = fixture.registry.projectManagedServices.listMachineServices().find(row => row.watch.adapter.localId === adapter.localId)!;
            const list = () => runtime.execute({ actionId: 'machines.services.list', input: target, context, machineAdmission });
            const expectPhase = (phase: 'running' | 'stopped' | 'unknown') => vi.waitFor(async () => {
                expect(await list()).toMatchObject({ kind: 'snapshot', services: [{ serviceId: handle.serviceId,
                    native: { phase }, capabilities: { start: false, stop: false, restart: false, logs: false } }] });
            });
            expect(readMachineServiceWatchesV1(metadata.status === 'ready' ? metadata.metadata : null)).toMatchObject({
                status: 'ready', policy: { watches: [{ name: 'Local socket', nativeResourceId: candidate!.nativeResourceId }] },
            });
            await expectPhase('running');
            expect(await runtime.execute({ actionId: 'machines.services.discovery', input: discoveryInput, context,
                machineAdmission: { isCustodian: false } })).toMatchObject({ kind: 'snapshot', candidates: [] });
            expect(await runtime.execute({ actionId: 'machines.services.list', input: target, context,
                machineAdmission: { isCustodian: false } })).toMatchObject({ kind: 'snapshot', services: [{ serviceId: handle.serviceId }] });
            await stop();
            await inventory.refreshInventoryNow();
            await expectPhase('stopped');
            await start(port);
            expect(child?.pid).not.toBe(firstPid);
            await inventory.refreshInventoryNow();
            await expectPhase('running');
            readable = false;
            await inventory.refreshInventoryNow();
            await expectPhase('unknown');
        } finally {
            await stop();
            await runtime.dispose();
            await fixture.dispose();
            await inventory.stop();
        }
    });

    it('gives a shared-only requester no listener candidates', async () => {
        const target = { serverId: 'home', machineId: 'machine' };
        const runtime = createMachineServicesRuntime({ target,
            readMetadata: () => ({ status: 'ready', metadataVersion: 1, metadata: { displayName: 'Machine' } }),
            captureMetadataPort: () => { throw new Error('Discovery must not open a write port'); },
        });
        try {
            const fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
                runtimeOptions: { pluginIds: ['happier.machine.services'] } });
            try {
                expect(await runtime.execute({
                    actionId: 'machines.services.discovery',
                    input: { ...target, adapter: { pluginId: 'happier.machine.services', localId: 'listener' } },
                    context: { surface: 'cli', authority: 'present_user' },
                    machineAdmission: { isCustodian: false },
                })).toEqual({ kind: 'snapshot', candidates: [], failures: [] });
            } finally { await fixture.dispose(); }
        } finally { await runtime.dispose(); }
    });
});
