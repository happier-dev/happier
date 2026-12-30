import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, PassThrough, Transform, Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';

import { openSessionHolderWorkspaceChannel, openSessionHolderWorkspaceClient, SessionHolderChild, spawnSessionHolderChild, type SessionHolderTarget } from './sessionHolder';
import { executeWorkspaceShell } from '@/workspaces/source/executeWorkspaceShell';
import { createHolderWorkspaceSource } from '@/workspaces/source/holderWorkspaceSource';
import type { WorkspaceSource } from '@/workspaces/source/workspaceSource';

const holderExecutable = process.env.HAPPIER_SESSION_HOLDER_TEST_EXECUTABLE ?? resolveSessionHolderExecutablePath();

/** Runs one workspace command and answers with what it printed once it has ended. */
function run(client: SessionHolderChild, argv: readonly string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        const command = client.spawnStream({ argv });
        let output = '';
        command.stdout.on('data', (bytes: Buffer) => { output += bytes.toString(); });
        command.once('error', reject);
        command.once('close', () => resolve(output));
    });
}

describe('a workspace on a server that cannot be reached', () => {
    it('says so instead of naming the helper it could not start', async () => {
        const channel = new PassThrough();
        const client = openSessionHolderWorkspaceChannel(channel);
        const command = run(client, ['/home/dev/.happier/holder/0.3.0/happier-process-custody']);
        channel.destroy(Object.assign(new Error('fetch failed'), { rpcErrorCode: 'provider_unavailable' }));
        await expect(command).rejects.toMatchObject({ rpcErrorCode: 'provider_unavailable',
            message: 'The server this folder is on can’t be reached' });
    });

    it.each([['its own reason', 'managed_power_required'], ['no reason', undefined]])(
        'refuses a listing and a shell command with that, not as refused access (%s)', async (_label, rpcErrorCode) => {
            const run = async (use: (source: WorkspaceSource) => Promise<unknown>) => {
                const channel = new PassThrough();
                const source = createHolderWorkspaceSource({ id: 'server', rootPath: '/home/dev/notes',
                    holder: openSessionHolderWorkspaceChannel(channel), helperPath: '/home/dev/.happier/helper' });
                const answer = use(source);
                channel.destroy(Object.assign(new Error('fetch failed'), rpcErrorCode ? { rpcErrorCode } : {}));
                return await answer;
            };
            const refused = { code: rpcErrorCode ?? 'workspace_target_unavailable', message: 'The server this folder is on can’t be reached' };
            await expect(run(source => source.readdir('/home/dev/notes'))).rejects.toMatchObject(refused);
            await expect(run(source => executeWorkspaceShell({ source, rootPath: '/home/dev/notes', command: 'hostname',
                signal: new AbortController().signal }))).rejects.toMatchObject(refused);
        });
});

it.each(['write and end', 'end'] as const)('settles queued stdin once after spawn and disconnect (%s)', async (operation) => {
    const incoming = new PassThrough();
    const sent: string[] = [];
    let requestId: string | undefined;
    const outgoing = new Writable({
        write(frame: Buffer, _encoding, done) {
            const kind = String.fromCharCode(frame[0]!);
            if (kind === 'q') requestId = JSON.parse(frame.subarray(5).toString()).id;
            else sent.push(kind);
            done();
        },
    });
    const connection = Duplex.from({ readable: incoming, writable: outgoing });
    const client = new SessionHolderChild('fixture.ops');
    client.attachSocket(connection, () => undefined);
    try {
        const command = client.spawnStream({ argv: ['fixture-command'] });
        const writeResults: Array<Error | null | undefined> = [];
        const finalResults: Array<Error | null | undefined> = [];
        command.on('error', () => undefined);
        // Observe settlements before Writable can suppress errors on an already closed stdin.
        const write = command.stdin._write.bind(command.stdin);
        command.stdin._write = (chunk, encoding, done) => write(chunk, encoding, error => {
            writeResults.push(error);
            done(error);
        });
        const final = command.stdin._final.bind(command.stdin);
        command.stdin._final = done => final(error => {
            finalResults.push(error);
            done(error);
        });
        if (operation === 'write and end') command.stdin.write('input');
        const ended = new Promise<void>((resolve, reject) => {
            command.stdin.once('error', reject);
            command.stdin.end(resolve);
        });

        expect(requestId).toBeDefined();
        expect(sent).toEqual([]);
        const reply = Buffer.from(JSON.stringify({ id: requestId, ok: true, value: { stream: 7 } }));
        const header = Buffer.alloc(5);
        header.write('r');
        header.writeUInt32BE(reply.length, 1);
        incoming.write(Buffer.concat([header, reply]));
        await ended;
        expect(sent).toEqual(operation === 'write and end' ? ['I', 'C'] : ['C']);

        const closed = new Promise<void>(resolve => command.once('close', resolve));
        connection.destroy();
        await closed;
        expect(writeResults.map(Boolean)).toEqual(operation === 'write and end' ? [false] : []);
        expect(finalResults.map(Boolean)).toEqual([false]);
    } finally {
        client.detach();
        incoming.destroy();
        outgoing.destroy();
    }
});

/** The Session's Git and file commands run beside its Agent, over a connection of their own (`<socket>.ops`). */
describe.skipIf(process.platform === 'win32' || !holderExecutable)('workspace commands in a target after their connection was lost', () => {
    let directory: string;
    let socketPath: string;
    let target: SessionHolderTarget;
    let agent: SessionHolderChild;
    let client: SessionHolderChild | undefined;
    let channels: ChildProcess[];
    /** The connection to this socket breaks inside the next message it carries. */
    let cutNextMessageOf: string | null;

    const startAgent = async () => {
        agent = spawnSessionHolderChild({ executablePath: holderExecutable!, socketPath, command: 'sleep', args: ['600'], cwd: directory, target });
        await new Promise<void>((resolve, reject) => { agent.once('spawn', () => resolve()); agent.once('error', reject); });
    };

    beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), 'holder-ops-'));
        socketPath = join(directory, 'h.sock');
        channels = [];
        cutNextMessageOf = null;
        target = {
            id: 'local-test-target', holderPath: holderExecutable!, socketDirectory: directory,
            exec: command => new Promise((resolve, reject) => {
                const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
                let stdout = '';
                child.stdout.on('data', (bytes: Buffer) => { stdout += bytes.toString(); });
                child.once('error', reject);
                child.once('close', status => resolve({ status: status ?? 1, stdout, stderr: '' }));
            }),
            openChannel: argv => {
                const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
                if (argv.includes(`${socketPath}.ops`)) channels.push(child);
                const received = child.stdout!.pipe(new Transform({
                    transform(bytes: Buffer, _encoding, done) {
                        if (cutNextMessageOf === null || !argv.includes(cutNextMessageOf)) { done(null, bytes); return; }
                        cutNextMessageOf = null;
                        child.stdout!.unpipe(this);
                        done(null, bytes.subarray(0, -2));
                        child.kill('SIGKILL');
                    },
                }));
                const channel = Duplex.from({ readable: received, writable: child.stdin! });
                child.once('close', () => channel.destroy());
                return channel;
            },
        };
        await startAgent();
        client = openSessionHolderWorkspaceClient(socketPath, target);
        expect(await run(client, ['/bin/echo', 'first'])).toBe('first\n');
    });
    afterEach(async () => {
        client?.detach();
        await agent.terminateGroup({ graceMs: 100 });
        await rm(directory, { recursive: true, force: true });
    });

    it('answers over a new connection to the same Agent', async () => {
        channels[0]!.kill('SIGKILL');
        await expect.poll(() => channels.length).toBe(2);
        expect(await run(client!, ['/bin/echo', 'second'])).toBe('second\n');
    }, 15_000);

    it('answers beside the Agent that replaced the first one', async () => {
        const lost = new Promise<void>(resolve => client!.once('holderDisconnected', () => resolve()));
        await agent.terminateGroup({ graceMs: 100 });
        await lost;
        await startAgent();
        expect(await run(client!, ['/bin/echo', 'second'])).toBe('second\n');
    }, 15_000);

    it('ends a command that was running when the connection was lost', async () => {
        const ended = run(client!, ['/bin/sleep', '600']);
        await expect.poll(async () => await run(client!, ['/bin/echo', 'ready'])).toBe('ready\n');
        channels[0]!.kill('SIGKILL');
        await expect(ended).rejects.toMatchObject({ code: 'agent_cli_target_unavailable' });
    }, 15_000);

    it('answers after a connection that broke inside a message', async () => {
        cutNextMessageOf = `${socketPath}.ops`;
        await expect(run(client!, ['/bin/echo', 'cut'])).rejects.toMatchObject({ code: expect.any(String) });
        expect(await run(client!, ['/bin/echo', 'second'])).toBe('second\n');
    }, 15_000);

    it('keeps every line of an Agent whose connection broke inside a message', async () => {
        const agentSocket = join(directory, 'a.sock');
        const cat = spawnSessionHolderChild({ executablePath: holderExecutable!, socketPath: agentSocket, command: 'cat', args: [], cwd: directory, target });
        await new Promise<void>((resolve, reject) => { cat.once('spawn', () => resolve()); cat.once('error', reject); });
        let output = '';
        cat.stdout.on('data', (bytes: Buffer) => { output += bytes.toString(); });
        try {
            cat.stdin.write('one\n');
            await expect.poll(() => output).toBe('one\n');
            cutNextMessageOf = agentSocket;
            cat.stdin.write('two\n');
            await expect.poll(() => output, { timeout: 5_000 }).toBe('one\ntwo\n');
            cat.stdin.write('three\n');
            await expect.poll(() => output, { timeout: 5_000 }).toBe('one\ntwo\nthree\n');
        } finally {
            await cat.terminateGroup({ graceMs: 100 });
        }
    }, 20_000);
});
