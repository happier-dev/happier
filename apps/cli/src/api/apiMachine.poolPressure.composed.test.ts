import { createServer } from 'node:http';
import { join } from 'node:path';
import { Server } from 'socket.io';
import { io } from 'socket.io-client';
import { expect, it, vi } from 'vitest';

import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';

import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';
import { createLinuxMachineVitalsReader } from '@/daemon/vitals/readers/linux';
import { createLinuxVitalsFixture } from '@/daemon/vitals/readers/linux.testkit';

import { ApiMachineClient } from './apiMachine';

it('answers each Pool on the Home socket and sends one room transition after recovery', async () => {
    const fixture = await createLinuxVitalsFixture();
    const http = createServer();
    const home = new Server(http);
    const client = new ApiMachineClient('test-token', { id: 'machine', encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    let time = Date.UTC(2026, 11, 30);
    let nextSample = () => {};
    const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'while_viewing', intervalMs: 60_000 } });
    const sampler = createMachineVitalsSampler({
        readers: createLinuxMachineVitalsReader({ root: fixture.root }),
        historyStore: await createMinuteHistoryStore({ directory: join(fixture.root, 'history') }),
        nowMs: () => time, monotonicMs: () => time,
        readPolicy: () => policy,
        setTimeoutFn(callback) { nextSample = callback; return {}; },
        clearTimeoutFn() { nextSample = () => {}; },
    });
    let daemonSocket: ReturnType<typeof io> | undefined;
    const publishSample = async (busy: number, idle: number, free: number) => {
        await fixture.put('/proc/stat', `cpu ${busy} 20 30 ${idle} 50 0 0 10 0 0
cpu0 ${busy} 20 30 ${idle} 50 0 0 10 0 0
btime 100
`);
        await fixture.put('/proc/meminfo', `MemTotal: 100000 kB
MemAvailable: ${free} kB
MemFree: 1000 kB
`);
        time += 60_000;
        nextSample();
        await sampler.start();
    };
    try {
        await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
        const address = http.address();
        if (!address || typeof address === 'string') throw new Error('Missing listener');
        const connected = new Promise<import('socket.io').Socket>(resolve => home.once('connection', resolve));
        daemonSocket = io(`http://127.0.0.1:${address.port}`, { transports: ['websocket'], autoConnect: false, reconnection: false });
        Reflect.set(client, 'socket', daemonSocket);
        Reflect.set(client, 'activeTransportGeneration', 1);
        Reflect.set(client, 'machineVitalsSampler', sampler);
        Reflect.apply(Reflect.get(client, 'installSocketEventHandlers'), client, [daemonSocket, 1]);
        daemonSocket.connect();
        const socket = await connected;
        const changes: unknown[] = [];
        socket.on('machine-pool-pressure:change', message => changes.push(message));
        const watch = (policy: object) => socket.timeout(500).emitWithAck('machine-pool-pressure:watch', policy);
        const careful = { poolId: '00000000-0000-4000-8000-000000000001', minimumFreeMemoryPercent: 50 };
        const ordinary = { poolId: '00000000-0000-4000-8000-000000000002', minimumFreeMemoryPercent: 30 };
        const closeViewer = sampler.demand('live');
        await sampler.start();
        await expect(watch(careful)).resolves.toBeNull();
        await publishSample(130, 470, 40_000);
        await publishSample(160, 540, 40_000);
        await expect(watch(careful)).resolves.toBe('full');
        await expect(watch(ordinary)).resolves.toBe('room');
        await expect(watch({ ...careful, maximumCpuBusyPercent: 'invalid' })).resolves.toBeNull();
        closeViewer();
        expect(sampler.isSampling()).toBe(true);
        await publishSample(190, 610, 30_000);
        await publishSample(220, 680, 70_000);
        await publishSample(250, 750, 70_000);
        await publishSample(280, 820, 70_000);
        await vi.waitFor(() => expect(changes).toEqual([
            { ...careful, verdict: 'full' },
            { ...careful, verdict: 'room' },
        ]));

        expect(sampler.isSampling()).toBe(false);

        // Home remembers full across replacement of the daemon process.
        await sampler.stop();
        await sampler.start();
        await expect(watch({ ...ordinary, reportRoom: true })).resolves.toBeNull();
        await publishSample(310, 890, 70_000);
        await publishSample(340, 960, 70_000);
        await publishSample(370, 1030, 70_000);
        await vi.waitFor(() => expect(changes).toEqual([
            { ...careful, verdict: 'full' },
            { ...careful, verdict: 'room' },
            { ...ordinary, verdict: 'room' },
        ]));
    } finally {
        daemonSocket?.disconnect();
        await sampler.stop();
        await client.shutdown();
        await new Promise<void>(resolve => home.close(() => resolve()));
        await fixture.cleanup();
    }
});
