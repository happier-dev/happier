import { afterEach, describe, expect, it, vi } from 'vitest';

import { runManagedRepairSsh } from './runManagedRepairSsh';

const remote = vi.hoisted(() => vi.fn());
const readEnv = vi.hoisted(() => vi.fn());
const lookup = vi.hoisted(() => vi.fn());
vi.mock('@happier-dev/cli-common/ssh', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/cli-common/ssh')>(),
    runOpenSshRemoteCommand: remote,
}));
vi.mock('@/app/home/settings/homeSettings', async importOriginal => ({
    ...await importOriginal<typeof import('@/app/home/settings/homeSettings')>(),
    readHomeConfigEnv: readEnv,
}));
vi.mock('node:dns/promises', async importOriginal => ({
    ...await importOriginal<typeof import('node:dns/promises')>(),
    lookup,
}));

const run = () => runManagedRepairSsh({ address: 'repair.example', port: 2222, hostKey: 'ssh-ed25519 YWJj',
    privateKey: 'unused fixture', command: 'restart', signal: new AbortController().signal });
afterEach(() => vi.resetAllMocks());

describe('SSH repair delivery', () => {
    it.each([
        'ssh: connect to host repair.example port 2222: Connection refused',
        'ssh: connect to host repair.example port 2222: Connection timed out',
        'ssh: connect to host repair.example port 2222: No route to host',
        'ssh: Could not resolve hostname repair.example: Name or service not known',
        'ssh: connect to host repair.example port 2222: Network is unreachable',
    ])('recognizes a failure to connect before sending a repair', async stderr => {
        readEnv.mockResolvedValue({});
        remote.mockResolvedValue({ status: 255, stdout: '', stderr });
        expect(await run()).toEqual({ outcome: 'ssh_unavailable' });
    });
    it('identifies an early SSH disconnect before the repair can be sent', async () => {
        readEnv.mockResolvedValue({});
        remote.mockResolvedValue({ status: 255, stdout: '', stderr: 'kex_exchange_identification: Connection closed by remote host\r\nConnection closed by repair.example port 2222' });
        expect(await run()).toEqual({ outcome: 'ssh_unavailable' });
    });

    it('keeps lost delivery uncertain after connecting', async () => {
        readEnv.mockResolvedValue({});
        remote.mockResolvedValue({ status: 255, stdout: '', stderr: 'client_loop: send disconnect: Broken pipe' });
        expect(await run()).toEqual({ outcome: 'uncertain' });
    });
    it('dials the hosted policy result and refuses a later private DNS result before SSH', async () => {
        readEnv.mockResolvedValue({ HAPPIER_PLANS__CONFIG: 'cloud' });
        lookup.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }])
            .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
        remote.mockResolvedValue({ status: 0, stdout: 'BOOTED_AT=1700000000000\n', stderr: '' });
        expect(await run()).toMatchObject({ outcome: 'service_active' });
        expect(remote).toHaveBeenCalledWith(expect.objectContaining({ target: 'happier-repair@8.8.8.8' }));
        expect(await run()).toEqual({ outcome: 'ssh_unavailable' });
        expect(remote).toHaveBeenCalledOnce();
    });
});
