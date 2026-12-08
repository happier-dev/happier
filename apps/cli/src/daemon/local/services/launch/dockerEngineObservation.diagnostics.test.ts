import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { observeDockerEngine, openDockerEngineEvents } from './dockerEngineObservation';

describe('Docker engine observation failure diagnostics', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each(['connect', 'inspect'] as const)('keeps %s failures observable while publishing unknown state', async phase => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const failure = Object.assign(new Error('private engine observation text'), { code: 'EIO' });
        const rows: unknown[] = [];
        // These ports are the external native Docker subscription and inspection IO.
        const observer = observeDockerEngine(`diagnostic-${phase}`, {
            ids: ['a'.repeat(64)],
            async events() { if (phase === 'connect') throw failure; return { async dispose() {} }; },
            async inspect() { throw failure; }, changed(value) { rows.push(value); },
        });
        try {
            await observer.ready;
            expect(rows).toEqual([null]);
            expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                phase: `native_compose.events.${phase}`, errorClass: 'Error', errorCode: 'EIO', httpStatus: null,
            }));
            expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private engine observation text');
        } finally { await observer.dispose(); }
    });

    it('retains malformed pushed event causes without retaining the event payload', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        // The real child mimics Docker dial-stdio; HTTP framing and event parsing stay real.
        const script = `process.stdin.once('data', () => {
            process.stdout.write('HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n');
            const event = '{"private engine event":\\n';
            process.stdout.write(Buffer.byteLength(event).toString(16)+'\\r\\n'+event+'\\r\\n');
        }); process.stdin.resume();`;
        const controller = new AbortController();
        let disconnected!: () => void;
        const down = new Promise<void>(resolve => { disconnected = resolve; });
        const open = openDockerEngineEvents({ command: process.execPath, args: [], cwd: process.cwd(), env: {}, release() {} }, ['-e', script, '--']);
        const subscription = await open({ signal: controller.signal, disconnected, event() { throw new Error('Malformed JSON cannot publish an event'); } });
        try {
            await down;
            expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                phase: 'native_compose.events.parse', errorClass: 'SyntaxError', errorCode: null,
            }));
            expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private engine event');
        } finally { controller.abort(); await subscription.dispose(); }
    });

});

describe('Docker subscribed stream failure diagnostics', () => {
    afterEach(() => vi.restoreAllMocks());

    it('retains a broken subscribed HTTP stream cause before publishing disconnection', async () => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const script = `process.stdin.once('data', () => {
            process.stdout.write('HTTP/1.1 200 OK\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\nprivate-invalid-chunk\\r\\n');
        }); process.stdin.resume();`;
        const controller = new AbortController();
        let disconnected!: () => void;
        const down = new Promise<void>(resolve => { disconnected = resolve; });
        const open = openDockerEngineEvents({ command: process.execPath, args: [], cwd: process.cwd(), env: {}, release() {} }, ['-e', script, '--']);
        const subscription = await open({ signal: controller.signal, disconnected, event() {} });
        try {
            await down;
            expect(diagnostic).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                phase: 'native_compose.events.stream', errorClass: 'Error',
            }));
            expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-invalid-chunk');
        } finally { controller.abort(); await subscription.dispose(); }
    });

    it('hands over the shared Docker events stream on source disposal without blanking surviving observers to null', async () => {
        const containerA = 'a'.repeat(64);
        const containerB = 'b'.repeat(64);
        const rowsA: unknown[] = [];
        const rowsB: unknown[] = [];
        let firstStreamDisposed = false;
        let secondStreamEvents: Parameters<Parameters<typeof observeDockerEngine>[1]['events']>[0] | undefined;
        let inspectBCount = 0;
        const makeRow = (id: string, status = 'running') => ({
            Id: id, Name: `/svc-${id.slice(0, 4)}`,
            Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': 'app' } },
            State: { Status: status, Pid: 123, StartedAt: '2026-01-01T00:00:00Z' },
            NetworkSettings: { Ports: {}, Networks: { default: {} } },
            RestartCount: 0, HostConfig: { RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 } },
        });
        const first = observeDockerEngine('handover-engine', {
            ids: [containerA],
            async events() {
                return { async dispose() { firstStreamDisposed = true; } };
            },
            async inspect(ids) { return ids.map(id => makeRow(id)); },
            changed(value) { rowsA.push(value); },
        });
        const second = observeDockerEngine('handover-engine', {
            ids: [containerB],
            async events(input) {
                secondStreamEvents = input;
                return { async dispose() {} };
            },
            async inspect(ids) {
                inspectBCount += 1;
                return ids.map(id => makeRow(id, inspectBCount > 1 ? 'paused' : 'running'));
            },
            changed(value) { rowsB.push(value); },
        });
        try {
            await Promise.all([first.ready, second.ready]);
            expect(rowsB).toHaveLength(1);
            expect(rowsB[0]).not.toBeNull();
            await first.dispose();
            expect(firstStreamDisposed).toBe(true);
            expect(secondStreamEvents).toBeDefined();
            expect(rowsB.includes(null)).toBe(false);
            // Subsequent events on the handed-over stream still reconcile surviving observers.
            secondStreamEvents!.event({ Type: 'container', Action: 'pause', Actor: { ID: containerB } });
            await vi.waitFor(() => expect(rowsB).toHaveLength(2));
            expect(rowsB.includes(null)).toBe(false);
        } finally {
            await second.dispose();
        }
    });

    it('falls back to down() and notifies surviving observers when source stream disposal rejects during handover', async () => {
        const containerA = 'c'.repeat(64);
        const containerB = 'd'.repeat(64);
        const rowsB: unknown[] = [];
        const makeRow = (id: string) => ({
            Id: id, Name: `/svc-${id.slice(0, 4)}`,
            Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': 'app' } },
            State: { Status: 'running', Pid: 123, StartedAt: '2026-01-01T00:00:00Z' },
            NetworkSettings: { Ports: {}, Networks: { default: {} } },
            RestartCount: 0, HostConfig: { RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 } },
        });
        const first = observeDockerEngine('handover-dispose-reject-engine', {
            ids: [containerA],
            async events() {
                return { async dispose() { throw new Error('plugin_exec_termination_incomplete'); } };
            },
            async inspect(ids) { return ids.map(id => makeRow(id)); },
            changed() {},
        });
        const second = observeDockerEngine('handover-dispose-reject-engine', {
            ids: [containerB],
            async events() { return { async dispose() {} }; },
            async inspect(ids) { return ids.map(id => makeRow(id)); },
            changed(value) { rowsB.push(value); },
        });
        try {
            await Promise.all([first.ready, second.ready]);
            expect(rowsB).toHaveLength(1);
            await expect(first.dispose()).rejects.toThrow('plugin_exec_termination_incomplete');
            expect(rowsB.at(-1)).toBeNull();
        } finally {
            await second.dispose().catch(() => {});
        }
    });
});
