import { Buffer } from 'node:buffer';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { createUtf8StreamDecoder } from '@/terminal/pty/decode';
import { connectBrowserSidecarCdpTransport } from '@/daemon/browser/sidecar/cdpTransport';
import { createLocalPageTitleEnricher, extractLocalPageTitle } from '@/daemon/local/services/inventory/pageTitle';
import { parseLinuxProcNetTcpListeners } from '@/daemon/local/services/inventory/platform/linux';
import { createLocalServicesDaemonRuntime } from '@/daemon/local/services/runtime';
import { createTerminalProcessRegistry } from '@/daemon/local/services/inventory/terminalRegistry';
import type { SimulatorOperationRunner } from '@/daemon/devices/simulator/process';
import { readAndroidSimulatorInventory } from '@/daemon/devices/simulator/operations/inventory';

describe('W26-Q daemon PTY / browser CDP / local-services / simulator cost contracts', () => {
    it('PTY UTF-8 stream decoder avoids copying incoming Buffer chunks via Buffer.from', () => {
        const decoder = createUtf8StreamDecoder();
        const chunks = Array.from({ length: 100 }, (_, i) => Buffer.from(`line-${i}\r\n`, 'utf8'));
        const bufferFromSpy = vi.spyOn(Buffer, 'from');
        try {
            let output = '';
            for (const chunk of chunks) {
                output += decoder.decode(chunk);
            }
            output += decoder.flush();
            expect(output).toContain('line-0\r\n');
            expect(output).toContain('line-99\r\n');
            expect(bufferFromSpy).toHaveBeenCalledTimes(0);
        } finally {
            bufferFromSpy.mockRestore();
        }
    });

    it('Browser sidecar CDP pipe avoids Buffer.concat copies for single-chunk frames', async () => {
        const readable = new PassThrough();
        const writable = new PassThrough();
        const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable } });
        const received: unknown[] = [];
        const unsubscribe = transport.subscribeCdpEvents((event) => { received.push(event); });

        const frames = Array.from({ length: 50 }, (_, index) => Buffer.from(
            `${JSON.stringify({ method: 'Page.screencastFrame', sessionId: 'sess-1', params: { sessionId: index, data: 'AAAA' } })}\0`,
            'utf8',
        ));

        const concatSpy = vi.spyOn(Buffer, 'concat');
        try {
            for (const frame of frames) {
                readable.write(frame);
            }
            expect(received).toHaveLength(50);
            expect(concatSpy).toHaveBeenCalledTimes(0);
        } finally {
            concatSpy.mockRestore();
            unsubscribe();
            transport.dispose();
        }
    });

    it('Local service pageTitle enricher coalesces concurrent uncached fetches for the same URL into 1 HTTP GET', async () => {
        let releaseFetch!: () => void;
        const gate = new Promise<void>((resolve) => { releaseFetch = resolve; });
        const fetchMock = vi.fn(async () => {
            await gate;
            const bytes = new TextEncoder().encode('<html><head><meta property="og:title" content="Vite App"><title>Fallback</title></head></html>');
            return new Response(new ReadableStream({
                start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                },
            }), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        });

        const enricher = createLocalPageTitleEnricher({
            timeoutMs: 2_000,
            maxBodyBytes: 8_192,
            concurrency: 4,
            successTtlMs: 30_000,
            failureTtlMs: 5_000,
            fetch: fetchMock as unknown as typeof fetch,
        });

        const pending = Array.from({ length: 10 }, () => enricher.fetchTitle('http://127.0.0.1:5173/'));
        releaseFetch();
        const results = await Promise.all(pending);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(results.every((res) => res?.title === 'Vite App' && res?.source === 'og_title')).toBe(true);
        expect(extractLocalPageTitle('<meta name="twitter:title" content="Tw"><meta name="application-name" content="App"><title>T</title>'))
            .toEqual({ title: 'App', source: 'application_name' });
    });

    it('Linux /proc/net/tcp parser skips non-LISTEN/ESTABLISHED rows and avoids per-row IPv4 regex .match()', () => {
        const header = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
        const listenRow = '   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11111 1 0000000000000000 100 0 0 10 0';
        const establishedRow = '   1: 0100007F:1435 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 22222 1 0000000000000000 100 0 0 10 0';
        const timeWaitRows = Array.from(
            { length: 1_000 },
            (_, index) => `   ${index + 2}: 0100007F:1435 0100007F:C350 06 00000000:00000000 00:00000000 00000000  1000        0 ${30_000 + index} 1 0000000000000000 100 0 0 10 0`,
        );
        const tcp4 = [header, listenRow, establishedRow, ...timeWaitRows].join('\n');
        const tcp6 = header;

        const matchSpy = vi.spyOn(String.prototype, 'match');
        try {
            const listeners = parseLinuxProcNetTcpListeners({
                tcp4,
                tcp6,
                inodeToPid: new Map([['11111', 4242]]),
            });
            expect(listeners).toEqual([{
                address: '127.0.0.1',
                port: 0x1435,
                protocol: 'tcp',
                establishedConnections: 1,
                pid: 4242,
            }]);
            expect(matchSpy).toHaveBeenCalledTimes(0);
        } finally {
            matchSpy.mockRestore();
        }
    });

    it('Android simulator inventory overlaps emulator -list-avds with adb devices -l instead of serializing', async () => {
        let releaseAdb!: () => void;
        const adbGate = new Promise<void>((resolve) => { releaseAdb = resolve; });
        const started: string[] = [];

        const run = vi.fn<SimulatorOperationRunner>(async (input) => {
            started.push(`${input.command}:${input.args.join(' ')}`);
            if (input.command === 'adb' && input.args[0] === 'devices') {
                await adbGate;
                return { exitCode: 0, stdout: Buffer.from('List of devices attached\n', 'utf8'), stderr: '' };
            }
            if (input.command === 'emulator') {
                return { exitCode: 0, stdout: Buffer.from('Pixel_9_API_35\n', 'utf8'), stderr: '' };
            }
            return { exitCode: 0, stdout: Buffer.alloc(0), stderr: '' };
        });

        const pending = readAndroidSimulatorInventory({
            adbCommand: 'adb',
            emulatorCommand: 'emulator',
            run,
        });
        await Promise.resolve();

        // emulator -list-avds must have ALREADY started while adb devices -l is still waiting.
        expect(started).toContain('adb:devices -l');
        expect(started).toContain('emulator:-list-avds');

        releaseAdb();
        const result = await pending;
        expect(result.devices).toEqual([{
            serial: 'avd:Pixel_9_API_35',
            kind: 'emulator',
            state: 'stopped',
            displayName: 'Pixel_9_API_35',
            avdName: 'Pixel_9_API_35',
        }]);
    });

    it('observes Session PTY lifecycle without scanning an idle or passively viewed Machine', async () => {
        vi.useFakeTimers();
        const terminalRegistry = createTerminalProcessRegistry();
        const scan = vi.fn(async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-idle', terminalRegistry, scan, inventoryEnabled: () => true, refreshIntervalMs: 1_000,
        });
        const unsubscribe = runtime.subscribeSummary(() => {});
        const terminal = { terminalKey: 'session:shell', terminalId: 'run-1', sessionId: 'session-idle',
            workspacePath: '/repo/app', pids: [5555] };
        try {
            await vi.advanceTimersByTimeAsync(3_000);
            expect(scan).not.toHaveBeenCalled();
            terminalRegistry.registerTerminalProcesses(terminal);
            await vi.advanceTimersByTimeAsync(3_000);
            expect(scan).toHaveBeenCalledTimes(1);
            terminalRegistry.unregister(terminal);
            await vi.advanceTimersByTimeAsync(3_000);
            expect(scan).toHaveBeenCalledTimes(2);
            expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
        } finally {
            unsubscribe();
            await runtime.stop();
            vi.useRealTimers();
        }
    });
});
