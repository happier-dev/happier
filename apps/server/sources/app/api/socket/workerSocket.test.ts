import { once } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

it.skipIf(process.platform === 'win32')('fails over before sending and preserves an ambiguous reply after a dropped ACK', async () => {
    const { createWorkerSocketClient, startWorkerSocket } = await import('./workerSocket');
    const directory = await mkdtemp(join(tmpdir(), 'u4-'));
    const first = join(directory, 'first.sock');
    const second = join(directory, 'second.sock');
    const presence = vi.fn(async () => ({ state: 'known' as const, machineIds: ['machine'] }));
    const backup = await startWorkerSocket(second, { machinePresence: presence });
    const received = vi.fn();
    const dropping = createServer((request) => {
        request.resume();
        request.on('end', () => { received(); request.socket.destroy(); });
    });
    try {
        const client = createWorkerSocketClient([first, second]);
        expect((await stat(second)).mode & 0o777).toBe(0o660);
        const operation = { kind: 'machinePresence' as const, accountId: 'owner', machineIds: ['machine'] };
        await expect(client(operation)).resolves.toEqual({ kind: 'reply', value: { state: 'known', machineIds: ['machine'] } });
        expect(presence).toHaveBeenCalledExactlyOnceWith(operation);

        dropping.listen(first);
        await once(dropping, 'listening');
        await expect(client(operation)).resolves.toEqual({ kind: 'outcome_uncertain' });
        expect(received).toHaveBeenCalledTimes(1);
        expect(presence).toHaveBeenCalledTimes(1);
    } finally {
        await backup();
        if (dropping.listening) await new Promise<void>((resolve, reject) => dropping.close(error => error ? reject(error) : resolve()));
        await rm(directory, { recursive: true, force: true });
    }
});
