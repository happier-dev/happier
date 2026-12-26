import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

const helper = vi.hoisted(() => ({ path: '' }));
// The packaged Windows helper is a native program; the fixture below stands in for it.
vi.mock('./processCustody', async importOriginal => ({
    ...await importOriginal<typeof import('./processCustody')>(),
    resolveProcessCustodySupportExecutable: () => helper.path,
}));

import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import { spawnSessionHolderChild } from './sessionHolder';

/** `held-launch` starts a holder that greets its client at once and leaves half a second later; `terminate` ends the Job. */
const HELPER_SOURCE = String.raw`
const args = process.argv.slice(2);
if (args[0] === 'terminate') { console.log(JSON.stringify({ state: 'absent' })); process.exit(0); }
const server = require('node:net').createServer(socket => {
  const payload = Buffer.from(JSON.stringify({ protocol: 1, holderPid: process.pid, agentPid: process.pid, replayFrom: 1 }));
  const header = Buffer.alloc(5);
  header.write('H'); header.writeUInt32BE(payload.length, 1);
  socket.on('error', () => {});
  socket.write(Buffer.concat([header, payload]));
  setTimeout(() => process.exit(0), 500);
});
server.listen(args[args.indexOf('--socket') + 1], () => console.log(JSON.stringify({ ready: true, agentPid: process.pid, holderPid: process.pid })));
`;

it.skipIf(process.platform === 'win32')('stops a held Agent whose Windows launcher ends after the Agent is attached', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'held-launch-'));
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    helper.path = join(directory, 'helper.cjs');
    await writeFile(helper.path, `#!${process.execPath}\n${HELPER_SOURCE}`);
    await chmod(helper.path, 0o755);
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
        const child = spawnSessionHolderChild({ executablePath: 'happier-session-holder', socketPath: join(directory, 'pipe\\holder'),
            command: 'agent', args: [] });
        await once(child, 'spawn');
        await terminateProcessTree(child);
        expect(child.hasExitedAgent).toBe(true);
    } finally {
        Object.defineProperty(process, 'platform', platform);
        await rm(directory, { recursive: true, force: true });
    }
});
