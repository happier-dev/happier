import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { spawnSupervisedPluginProcess } from '@/plugins/runtime/exec/processSupervisor';
import { createJsonRpcProcessClient } from '@/plugins/runtime/exec/jsonRpc';
import { createJsonStreamProcessClient } from '@/plugins/runtime/exec/jsonStream';
import { adaptStablePluginExecLegacyProcessHandle } from '@/plugins/runtime/invocation/services/exec';
import { AcpBackend } from '@/agent/acp/AcpBackend';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createAcpNdJsonStream } from '@/agent/acp/createAcpNdJsonStream';
import { ACP_SESSION_HOLDER_HANDSHAKE } from '@/agent/acp/acpSessionHolderHandshake';

import { inspectProcessBirthWitness, captureProcessBirthWitness } from '@/daemon/processIdentity';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';

import { adoptSessionHolderChild, attachSessionHolderChild, createSessionHolderSocketPath, currentSessionHolderScope, SESSION_HOLDER_ADOPT_ENV_KEY, readSessionAgentTreeJobNames, readSessionAgentTreeScopes, sessionHolderWindowsJobName, SessionHolderChild, spawnSessionHolderChild } from './sessionHolder';
import { createSessionHolderAdoption, JSON_RPC_FRAME_CODEC, JSON_RPC_INITIALIZE_HANDSHAKE, JSON_STREAM_ADOPT_HANDSHAKES, JSON_STREAM_CONTROL_HANDSHAKE } from './sessionHolderAdoption';

/**
 * Runner crash mid-request with the real holder executable and a real Agent
 * process. Runner 1 is the production supervisor + host JSON-RPC client; it
 * "crashes" by dropping its holder connection without acknowledging the
 * pending output. Runner 2 adopts the same Agent through the launch decision's
 * adopt form. Only the Agent is a fixture.
 */

const holderPresence = vi.hoisted(() => ({ brieflyPresent: undefined as number | undefined }));

vi.mock(import('@happier-dev/cli-common/process'), async importOriginal => {
    const actual = await importOriginal();
    return {
        ...actual,
        isPidPresent: (pid: number) => {
            if (holderPresence.brieflyPresent === pid) {
                holderPresence.brieflyPresent = undefined;
                return true;
            }
            return actual.isPidPresent(pid);
        },
    };
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
// The prepared native holder (the one every Agent launch uses) when no explicit test build is named.
const prebuiltHolder = process.env.HAPPIER_SESSION_HOLDER_TEST_EXECUTABLE ?? resolveSessionHolderExecutablePath() ?? undefined;
const cargoAvailable = Boolean(prebuiltHolder) || spawnSync('cargo', ['--version']).status === 0;

// Answers `slow` after a delay and everything else at once; counts handshakes.
const AGENT_SOURCE = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const log = process.env.T_LOG;
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  appendFileSync(log, JSON.stringify({ method: request.method, id: request.id ?? null }) + '\n');
  if (request.id === undefined) return;
  const answer = result => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
  if (request.method === 'initialize') return answer({ server: 'fixture', pid: process.pid });
  if (request.method === 'session/new') return answer({ sessionId: 'agent-session-1' });
  if (request.method === 'slow') return setTimeout(() => answer({ answeredFor: 'slow' }), 400);
  // Still pending when the old 'slow' answer arrives: a reused id would take that answer.
  if (request.method === 'later') return setTimeout(() => answer({ answeredFor: 'later' }), 800);
  answer({ answeredFor: request.method });
});
`;

// Codex app-server shape: the turn's answer is immediate; its progress and
// completion are notifications, which the holder replays to the adopter.
const APP_SERVER_SOURCE = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  appendFileSync(process.env.T_LOG, JSON.stringify({ method: request.method }) + '\n');
  if (request.method === 'initialize') return send({ id: request.id, result: { userAgent: 'fixture' } });
  if (request.method !== 'turn/start') return;
  send({ id: request.id, result: { turn: { id: 'turn-1' } } });
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    send({ method: 'item/agentMessage/delta', params: { turnId: 'turn-1', n } });
    if (n === 40) { clearInterval(timer); send({ method: 'turn/completed', params: { turn: { id: 'turn-1' } } }); }
  }, 20);
});
`;

// Claude stream-json shape: control initialize, then a user message streams
// assistant records and one result record.
const STREAM_JSON_SOURCE = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const send = record => process.stdout.write(JSON.stringify(record) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const record = JSON.parse(line);
  appendFileSync(process.env.T_LOG, JSON.stringify({ type: record.type, subtype: record.request?.subtype ?? null }) + '\n');
  if (record.type === 'control_request') return send({ type: 'control_response', response: {
    subtype: 'success', request_id: record.request_id,
    ...(process.env.T_EMPTY_INITIALIZE === '1' ? {} : { response: { commands: [] } }),
  } });
  if (record.type !== 'user') return;
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    send({ type: 'assistant', n });
    if (n === 40) { clearInterval(timer); send({ type: 'result', subtype: 'success' }); }
  }, 20);
});
`;

// Pi RPC shape: `{type, id}` commands answered by `{type: 'response', id}`; a
// prompt is acknowledged at once and its turn streams as untagged records.
const COMMAND_RESPONSE_SOURCE = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const send = record => process.stdout.write(JSON.stringify(record) + '\n');
let streaming = false;
createInterface({ input: process.stdin }).on('line', line => {
  const command = JSON.parse(line);
  appendFileSync(process.env.T_LOG, JSON.stringify({ type: command.type, id: command.id }) + '\n');
  const respond = data => send({ type: 'response', id: command.id, command: command.type, success: true, data });
  if (command.type === 'get_state') return respond({ sessionId: 'pi-session-1', isStreaming: streaming });
  if (command.type !== 'prompt') return respond(null);
  respond(null);
  streaming = true;
  send({ type: 'agent_start' });
  let n = 0;
  const timer = setInterval(() => {
    n += 1;
    send({ type: 'message_update', n });
    if (n === 40) { clearInterval(timer); streaming = false; send({ type: 'agent_end' }); }
  }, 20);
});
`;

it('finds an adopted Windows Agent\'s commands through the Job its holder was started in', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    // Another runner started this holder: only its address reaches the one that adopts it.
    const holder = new SessionHolderChild(createSessionHolderSocketPath('win32'), 'primary');
    try {
        holder.holderPid = 4100;
        Object.defineProperty(holder, 'pid', { value: 4101 });
        holder.trackAgentTree();
        const jobName = sessionHolderWindowsJobName(holder.socketPath);
        expect(readSessionAgentTreeJobNames()).toContain(jobName);
        expect(readSessionAgentTreeScopes([], undefined, [jobName])).toEqual(new Set([currentSessionHolderScope()]));
        holder.detach();
        expect(readSessionAgentTreeJobNames()).not.toContain(jobName);
    } finally {
        holder.detach();
        Object.defineProperty(process, 'platform', platform);
    }
});

it('releases local Agent-tree roots when the live holder channel closes', async () => {
    const channel = new PassThrough();
    const holder = new SessionHolderChild('/unused-disconnect-fixture.sock');
    holder.holderPid = process.pid;
    Object.defineProperty(holder, 'pid', { value: process.pid + 1 });
    holder.attachSocket(channel, () => undefined);
    holder.trackAgentTree();
    try {
        expect(readSessionAgentTreeScopes([{ pid: holder.holderPid }], holder.pid)).toEqual(new Set([currentSessionHolderScope()]));
        const disconnected = once(holder, 'holderDisconnected');
        channel.destroy();
        await disconnected;
        expect(readSessionAgentTreeScopes([{ pid: holder.holderPid }], holder.pid).size).toBe(0);
    } finally {
        holder.detach();
    }
});

it('uses the retained Pi session identity and drains an exited Agent without sending another command', async () => {
    const incoming = new PassThrough();
    const outgoing = new PassThrough();
    const channel = Duplex.from({ readable: incoming, writable: outgoing });
    const holder = new SessionHolderChild('/unused-exit-fixture.sock', 'primary');
    const delivered: Record<string, unknown>[] = [];
    try {
        holder.attachSocket(channel, () => undefined);
        const adoption = createSessionHolderAdoption({
            child: holder,
            handshake: JSON_STREAM_ADOPT_HANDSHAKES.commandResponse,
            deliver: frame => { delivered.push(frame); },
        });
        const hello = Buffer.from(JSON.stringify({
            protocol: 1, holderPid: 1, agentPid: 2, replayFrom: 41,
            exit: { code: 42, signal: null },
            meta: {
                v: 1, role: 'primary', handshake: { state: { sessionId: 'pi-session-1' } },
                inFlight: [], nextId: 0, generation: 0,
            },
        }));
        const header = Buffer.alloc(5);
        header.write('H');
        header.writeUInt32BE(hello.length, 1);
        incoming.write(Buffer.concat([header, hello]));

        await expect(adoption!.adopted).resolves.toBe(true);
        const tail = { type: 'message_update', n: 40 };
        expect(adoption!.incoming(tail)).toBeNull();
        await expect(adoption!.outgoing({ type: 'get_state', id: 'read' })).resolves.toBeNull();
        expect(delivered).toEqual([
            { type: 'response', id: 'read', success: true, data: { sessionId: 'pi-session-1' } },
        ]);
        adoption!.release();
        expect(delivered.at(-1)).toBe(tail);
        await expect(adoption!.outgoing({ type: 'prompt', id: 'next' })).rejects.toMatchObject({
            code: 'session_holder_agent_exited',
        });
    } finally {
        holder.detach();
        incoming.destroy();
        outgoing.destroy();
    }
});

it.each(['exited on attach', 'exits before Session admission'] as const)('publishes the ACP tail before SDK EOF when the Agent %s', async timing => {
    const incoming = new PassThrough();
    const outgoing = new PassThrough();
    const holder = new SessionHolderChild('/unused-acp-exit-fixture.sock', 'primary');
    try {
        holder.attachSocket(Duplex.from({ readable: incoming, writable: outgoing }), () => undefined);
        let stdout!: ReadableStreamDefaultController<Uint8Array>;
        const stream = createAcpNdJsonStream(
            new WritableStream<Uint8Array>(),
            new ReadableStream<Uint8Array>({
                start(controller) {
                    stdout = controller;
                },
            }),
            { sessionHolderAdoption: deliver =>
                createSessionHolderAdoption({ child: holder, handshake: ACP_SESSION_HOLDER_HANDSHAKE, deliver }) },
        );
        const hello = Buffer.from(JSON.stringify({
            protocol: 1, holderPid: 1, agentPid: 2, replayFrom: 41,
            ...(timing === 'exited on attach' ? { exit: { code: 42, signal: null } } : {}),
            meta: { v: 1, role: 'primary', handshake: {}, inFlight: [], nextId: 0, generation: 0 },
        }));
        const header = Buffer.alloc(5);
        header.write('H');
        header.writeUInt32BE(hello.length, 1);
        incoming.write(Buffer.concat([header, hello]));
        const adoption = stream.sessionHolderAdoption!;
        await expect(adoption.adopted).resolves.toBe(true);
        stdout.enqueue(Buffer.from('{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"agent-session-1"}}\n'));
        if (timing === 'exits before Session admission') {
            const exit = Buffer.from(JSON.stringify({ code: 42, signal: null }));
            const exitFrame = Buffer.alloc(13 + exit.length);
            exitFrame.write('x');
            exitFrame.writeUInt32BE(8 + exit.length, 1);
            exitFrame.writeBigUInt64BE(42n, 5);
            exit.copy(exitFrame, 13);
            const observedExit = new Promise<void>(resolve => holder.once('exit', () => resolve()));
            incoming.write(exitFrame);
            await observedExit;
        }
        stdout.close();
        await new Promise<void>(resolve => setImmediate(resolve));
        const reader = stream.readable.getReader();
        adoption.release();
        await expect(reader.read()).resolves.toMatchObject({
            value: { method: 'session/update', params: { sessionId: 'agent-session-1' } }, done: false,
        });
        await expect(reader.read()).resolves.toMatchObject({ done: true });
    } finally {
        holder.detach();
        incoming.destroy();
        outgoing.destroy();
    }
});

it('delivers a cached Pi Session read and the exited tail after physical stdout EOF', async () => {
    const incoming = new PassThrough();
    const outgoing = new PassThrough();
    const holder = new SessionHolderChild('/unused-pi-eof-fixture.sock', 'primary');
    try {
        holder.attachSocket(Duplex.from({ readable: incoming, writable: outgoing }), () => undefined);
        const stdout = new PassThrough();
        const records: unknown[] = [];
        const writes: string[] = [];
        const stream = createJsonStreamProcessClient({
            process: { pid: 2, exit: new Promise(() => undefined), writeStdin: async () => undefined,
                kill: () => undefined, dispose: async () => undefined },
            stdout,
            write: async record => { writes.push(record); },
            sessionHolderAdoption: deliver =>
                createSessionHolderAdoption({ child: holder, handshake: JSON_STREAM_ADOPT_HANDSHAKES.commandResponse, deliver }),
        });
        stream.client.subscribe(record => { records.push(record); });

        const hello = Buffer.from(JSON.stringify({
            protocol: 1, holderPid: 1, agentPid: 2, replayFrom: 41,
            exit: { code: 42, signal: null },
            meta: { v: 1, role: 'primary', handshake: { state: { sessionId: 'pi-session-1' } }, inFlight: [], nextId: 0, generation: 0 },
        }));
        const header = Buffer.alloc(5);
        header.write('H');
        header.writeUInt32BE(hello.length, 1);
        incoming.write(Buffer.concat([header, hello]));
        await expect(stream.sessionHolderAdoption!.adopted).resolves.toBe(true);
        const tail = { type: 'message_update', n: 40 };
        stdout.end(JSON.stringify(tail) + '\n');
        const exitError = new Error('Pi exited');
        stream.settleExit(exitError);
        await new Promise<void>(resolve => setImmediate(resolve));

        await expect(stream.client.writeRecord({ type: 'get_state', id: 'read' })).resolves.toEqual({ kind: 'written' });
        await expect(stream.client.closed).rejects.toBe(exitError);
        expect(records).toEqual([
            { type: 'response', id: 'read', success: true, data: { sessionId: 'pi-session-1' } },
            tail,
        ]);
        expect(writes).toEqual([]);
    } finally {
        holder.detach();
        incoming.destroy();
        outgoing.destroy();
    }
});

// Sends the frames it is told to and writes down everything it reads.
const ASKING_AGENT_SOURCE = String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', line => {
  const record = JSON.parse(line);
  if (record.say) for (const frame of record.say) process.stdout.write(JSON.stringify(frame) + '\n');
  else appendFileSync(process.env.T_LOG, line + '\n');
});
`;

const describeHolder = cargoAvailable ? describe : describe.skip;

describeHolder('per-Session holder adopt contract', () => {
    let directory: string;
    let holderExecutable: string;

    beforeAll(async () => {
        directory = await mkdtemp(join(tmpdir(), 'happier-holder-adopt-'));
        await writeFile(join(directory, 'agent.mjs'), AGENT_SOURCE);
        await writeFile(join(directory, 'app-server.mjs'), APP_SERVER_SOURCE);
        await writeFile(join(directory, 'stream-json.mjs'), STREAM_JSON_SOURCE);
        await writeFile(join(directory, 'command-response.mjs'), COMMAND_RESPONSE_SOURCE);
        await writeFile(join(directory, 'asking-agent.mjs'), ASKING_AGENT_SOURCE);
        if (prebuiltHolder) {
            holderExecutable = prebuiltHolder;
            return;
        }
        const target = join(directory, 'target');
        const built = spawnSync('cargo', ['build', '-p', 'happier-session-holder', '--target-dir', target],
            { cwd: join(repoRoot, 'packages/iroh-native/rust'), stdio: 'inherit' });
        if (built.status !== 0) throw new Error('holder build failed');
        holderExecutable = join(target, 'debug', process.platform === 'win32' ? 'happier-session-holder.exe' : 'happier-session-holder');
    }, 300_000);

    afterAll(async () => {
        if (directory) await rm(directory, { recursive: true, force: true });
    });

    // A failed assertion must not leave a held Agent behind: end every holder
    // and Agent this test started (exact PIDs only).
    const started = new Set<number>();
    const own = (child: { pid?: number; holderPid?: number }) => {
        if (child.pid) started.add(child.pid);
        if (child.holderPid) started.add(child.holderPid);
    };
    afterEach(() => {
        for (const pid of started) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
        started.clear();
        holderPresence.brieflyPresent = undefined;
    });

    const readLog = async (log: string) => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { method: string; id: number | null });

    it.skipIf(process.platform === 'win32').each([
        { adopted: false, signal: 'SIGKILL' },
        { adopted: false, signal: 'SIGTERM' },
        { adopted: true, signal: 'SIGKILL' },
        { adopted: true, signal: 'SIGTERM' },
        { adopted: true, signal: 'SIGKILL', socketClosesFirst: true },
        { adopted: true, signal: 'SIGKILL', socketClosesFirst: true, closesBeforeHello: true },
    ] as const)('ends the Agent stream once after reaping the Agent ($adopted, $signal, socket closes first: $socketClosesFirst, probe closes: $closesBeforeHello)', async (scenario) => {
        const { adopted, signal } = scenario;
        const socketPath = createSessionHolderSocketPath();
        const original = spawnSessionHolderChild({
            executablePath: holderExecutable,
            socketPath,
            role: 'primary',
            command: process.execPath,
            // A provider can still be running when the holder's connection closes.
            args: ['-e', 'process.stdin.resume(); process.stdout.write("ready"); setInterval(() => {}, 1000)'],
        });
        let active = original;
        const exits: unknown[][] = [];
        const agentAliveAtExit: Promise<string>[] = [];
        let agentWitness: Awaited<ReturnType<typeof captureProcessBirthWitness>>;
        const recordExit = (...status: unknown[]) => {
            exits.push(status);
            agentAliveAtExit.push(agentWitness ? inspectProcessBirthWitness(agentWitness).then(result => result.status) : Promise.resolve('unknown'));
        };
        original.on('exit', recordExit);
        const agentReady = once(original.stdout!, 'data');
        const closingProbe = 'closesBeforeHello' in scenario ? createServer(socket => socket.destroy()) : undefined;
        try {
            await once(original, 'spawn');
            own(original);
            expect(String((await agentReady)[0])).toBe('ready');
            const holderPid = original.holderPid!;
            const agentPid = original.pid!;
            agentWitness = await captureProcessBirthWitness(agentPid);
            expect(agentWitness).not.toBeNull();
            if (adopted) {
                await original.handOver();
                active = adoptSessionHolderChild({ socketPath, role: 'primary', expected: { holderPid, agentPid } });
                active.on('exit', recordExit);
                await once(active, 'spawn');
                expect(active.pid).toBe(agentPid);
                expect(exits).toEqual([]);
            }

            if (closingProbe) {
                // Simulate the transport going away after accepting the probe, before a holder hello.
                await unlink(`${socketPath}.ops`);
                closingProbe.listen(`${socketPath}.ops`);
                await once(closingProbe, 'listening');
            }
            const streamsClosed = once(active, 'close');
            if ('socketClosesFirst' in scenario) holderPresence.brieflyPresent = holderPid;
            process.kill(holderPid, signal);
            await vi.waitFor(() => expect(exits).toEqual([[null, null]]), { timeout: 2_000 });
            await expect(streamsClosed).resolves.toEqual([null, null]);
            expect(exits).toEqual([[null, null]]);
            expect(active.hasExitedAgent).toBe(true);
            expect(await Promise.all(agentAliveAtExit)).toEqual(['absent']);
        } finally {
            closingProbe?.close();
            active.detach();
        }
    }, 10_000);

    it('reports a disconnect without waiting for a workspace hello from a live holder', async () => {
        const socketPath = createSessionHolderSocketPath();
        const original = spawnSessionHolderChild({
            executablePath: holderExecutable,
            socketPath,
            role: 'primary',
            command: process.execPath,
            args: ['-e', 'process.stdin.resume()'],
        });
        let replacement: SessionHolderChild | undefined;
        let probe: Socket | undefined;
        const silentProbe = createServer(socket => { probe = socket; });
        try {
            await once(original, 'spawn');
            own(original);
            await unlink(`${socketPath}.ops`);
            silentProbe.listen(`${socketPath}.ops`);
            await once(silentProbe, 'listening');
            const disconnected = vi.fn();
            original.once('holderDisconnected', disconnected);
            replacement = await attachSessionHolderChild(socketPath, 'primary');
            await vi.waitFor(() => expect(disconnected).toHaveBeenCalledOnce(), { timeout: 2_000 });
            expect(original.hasExitedAgent).toBe(false);
            expect(replacement.pid).toBe(original.pid);
        } finally {
            replacement?.detach();
            original.detach();
            probe?.destroy();
            silentProbe.close();
        }
    });

    it('adopts the held Agent: no second handshake, the held request completes, and a new request with the same local id gets its own answer', async () => {
        const log = join(directory, 'jsonrpc.log');
        const socketPath = createSessionHolderSocketPath();
        const launch = { command: process.execPath, args: [join(directory, 'agent.mjs')], env: { ...process.env, T_LOG: log } };

        // Runner 1: initialize, then a request the Agent answers only after the crash.
        const first = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' } });
        const firstClient = createJsonRpcProcessClient({ stdout: first.child.stdout,
            write: async data => first.handle.write(typeof data === 'string' ? new Uint8Array(Buffer.from(data)) : data),
            sessionHolderAdoption: deliver => createSessionHolderAdoption({ child: first.child, handshake: JSON_RPC_INITIALIZE_HANDSHAKE, deliver }) });
        const initialized = await firstClient.client.request<unknown, { pid: number }>('initialize', {});
        const agentPid = first.child.pid;
        own(first.child as SessionHolderChild);
        expect(initialized.pid).toBe(agentPid);
        void firstClient.client.request('slow', {}).catch(() => undefined); // local id 2, never answered here
        await new Promise(resolve => setTimeout(resolve, 100));
        // Crash: the runner's holder connection drops; the Agent keeps running.
        (first.child as SessionHolderChild).detach();
        firstClient.dispose();

        // Runner 2 adopts through the launch decision's adopt form.
        const second = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true,
            sessionHolder: { kind: 'adopt', socketPath, role: 'primary' } });
        const secondClient = createJsonRpcProcessClient({ stdout: second.child.stdout,
            write: async data => second.handle.write(typeof data === 'string' ? new Uint8Array(Buffer.from(data)) : data),
            sessionHolderAdoption: deliver => createSessionHolderAdoption({ child: second.child, handshake: JSON_RPC_INITIALIZE_HANDSHAKE, deliver }) });
        const adoption = secondClient.sessionHolderAdoption!;
        expect(await adoption.adopted).toBe(true);
        expect(second.child.pid).toBe(agentPid);
        // The handshake is answered from the stored result.
        expect(await secondClient.client.request('initialize', {})).toEqual(initialized);
        const held = adoption.heldRequests();
        expect(held.map(request => request.method)).toEqual(['slow']);
        // Local id 2 again, while the Agent's answer to the old id 2 is still coming.
        const fresh = await secondClient.client.request('later', {});
        expect(fresh).toEqual({ answeredFor: 'later' });
        expect(await held[0]!.response).toEqual({ result: { answeredFor: 'slow' } });

        const methods = await readLog(log);
        expect(methods.filter(entry => entry.method === 'initialize')).toHaveLength(1);
        const wireIds = methods.filter(entry => entry.id !== null).map(entry => entry.id);
        expect(new Set(wireIds).size).toBe(wireIds.length);

        await second.dispose('caller');
        secondClient.dispose();
    }, 30_000);

    it('resumes an exited ACP Agent through its final update and process exit', async () => {
        const socketPath = createSessionHolderSocketPath();
        const releaseFile = join(directory, 'release-acp-tail');
        const promptFile = join(directory, 'acp-prompt-started');
        const agent = join(directory, 'acp-exit-agent.mjs');
        await writeFile(agent, String.raw`
import { watch } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
const [releaseFile, promptFile] = process.argv.slice(2);
const send = record => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...record }) + '\n');
let authenticated = false;
createInterface({ input: process.stdin }).on('line', async line => {
  const request = JSON.parse(line);
  const reply = result => send({ id: request.id, result });
  if (request.method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true },
    authMethods: [{ id: 'cached-login', name: 'Cached login' }] });
  if (request.method === 'authenticate') {
    authenticated = request.params.methodId === 'cached-login';
    return reply({});
  }
  if (request.method === 'session/new' && authenticated) return reply({ sessionId: 'held-session' });
  if (request.method !== 'session/prompt') return;
  const watcher = watch(new URL('.', import.meta.url), (_event, file) => {
    if (file !== releaseFile.split(/[\\/]/).at(-1)) return;
    watcher.close();
    send({ method: 'session/update', params: { sessionId: 'held-session',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'final held update' } } } });
    reply({ stopReason: 'end_turn' });
    process.stdout.write('', () => process.exit(0));
  });
  await writeFile(promptFile, '');
});
`);
        const first = spawnSupervisedPluginProcess({ command: process.execPath, args: [agent, releaseFile, promptFile],
            cwd: directory, env: {}, pipeStdout: true,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' } });
        const child = first.child as SessionHolderChild;
        const firstClient = createJsonRpcProcessClient({ stdout: child.stdout,
            write: async data => first.handle.write(typeof data === 'string' ? Buffer.from(data) : data),
            sessionHolderAdoption: deliver => createSessionHolderAdoption({ child, handshake: ACP_SESSION_HOLDER_HANDSHAKE, deliver }) });
        try {
            await firstClient.client.request('initialize', { protocolVersion: 1 });
            own(child);
            await firstClient.client.request('authenticate', { methodId: 'cached-login' });
            await expect(firstClient.client.request('session/new', { cwd: directory, mcpServers: [] }))
                .resolves.toEqual({ sessionId: 'held-session' });
            void firstClient.client.request('session/prompt', { sessionId: 'held-session', prompt: [] }).catch(() => undefined);
            await vi.waitFor(() => readFile(promptFile));
            await child.handOver();
            const token = { socketPath, holderPid: child.holderPid!, agentPid: child.pid! };
            await writeFile(releaseFile, '');
            await vi.waitFor(async () => {
                const probe = await attachSessionHolderChild(socketPath, 'primary', token);
                try { expect(probe.hasExitedAgent).toBe(true); }
                finally { probe.detach(); }
            });
            await runAddedHostedSession({ environment: { [SESSION_HOLDER_ADOPT_ENV_KEY]: JSON.stringify(token) },
                workingDirectory: directory, end() {} }, async () => {
                const observed: string[] = [];
                const backend = new AcpBackend({
                    agentName: 'fixture', command: process.execPath, cwd: directory, hostFinalizedLaunch: true,
                    sessionHolderRole: 'primary', sessionHolderTranscriptCredit: true, authMethodId: 'cached-login',
                    onProcessExit: ({ code }) => { observed.push(`exit:${code}`); },
                });
                backend.onMessage(message => {
                    if (message.type === 'model-output' && message.textDelta) observed.push(message.textDelta);
                });
                try {
                    await expect(backend.loadSession('held-session')).resolves.toEqual({ sessionId: 'held-session' });
                    expect(backend.hasResumedHeldPrompt()).toBe(true);
                    backend.releaseResumedHeldOutput();
                    await vi.waitFor(() => expect(observed).toEqual(['final held update', 'exit:0']));
                } finally {
                    await backend.dispose();
                }
            });
        } finally {
            child.detach();
            firstClient.dispose();
        }
    }, 30_000);

    it('applies the same contract below the ACP SDK stream: the held prompt completes and the same SDK id resolves its own caller', async () => {
        const log = join(directory, 'acp.log');
        const socketPath = createSessionHolderSocketPath();
        const launch = { command: process.execPath, args: [join(directory, 'agent.mjs')], env: { ...process.env, T_LOG: log } };
        const handshake = { codec: JSON_RPC_FRAME_CODEC, requests: { initialize: 'initialize' }, readyAfter: [] };
        const openStream = (child: SessionHolderChild, write: (data: Uint8Array) => Promise<void>) => createAcpNdJsonStream(
            new WritableStream<Uint8Array>({ write: chunk => write(chunk) }),
            new ReadableStream<Uint8Array>({ start(controller) {
                child.stdout.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
            } }),
            { sessionHolderAdoption: deliver => createSessionHolderAdoption({ child, handshake, deliver }) });

        const first = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' } });
        const firstStream = openStream(first.child as SessionHolderChild, data => first.handle.write(data));
        const firstWriter = firstStream.writable.getWriter();
        const firstReader = firstStream.readable.getReader();
        // The SDK numbers from 0: initialize = 0, the prompt = 1.
        await firstWriter.write({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
        expect((await firstReader.read()).value).toMatchObject({ id: 0, result: { server: 'fixture' } });
        own(first.child as SessionHolderChild);
        await firstWriter.write({ jsonrpc: '2.0', id: 1, method: 'slow', params: {} });
        await new Promise(resolve => setTimeout(resolve, 100));
        (first.child as SessionHolderChild).detach();

        const second = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true,
            sessionHolder: { kind: 'adopt', socketPath, role: 'primary' } });
        const secondStream = openStream(second.child as SessionHolderChild, data => second.handle.write(data));
        const adoption = secondStream.sessionHolderAdoption!;
        expect(await adoption.adopted).toBe(true);
        const writer = secondStream.writable.getWriter();
        const reader = secondStream.readable.getReader();
        await writer.write({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
        expect((await reader.read()).value).toMatchObject({ id: 0, result: { server: 'fixture' } });
        adoption.release();
        const held = adoption.heldRequests();
        expect(held.map(request => request.method)).toEqual(['slow']);
        // The new SDK connection reuses id 1 for a different request.
        await writer.write({ jsonrpc: '2.0', id: 1, method: 'later', params: {} });
        expect((await reader.read()).value).toMatchObject({ id: 1, result: { answeredFor: 'later' } });
        expect(await held[0]!.response).toEqual({ result: { answeredFor: 'slow' } });
        expect((await readLog(log)).filter(entry => entry.method === 'initialize')).toHaveLength(1);

        await second.dispose('caller');
    }, 30_000);

    it('Codex app-server shape: the replayed turn progress and completion reach the adopting client once, with no gap', async () => {
        const log = join(directory, 'app-server.log');
        const socketPath = createSessionHolderSocketPath();
        const launch = { command: process.execPath, args: [join(directory, 'app-server.mjs')], env: { ...process.env, T_LOG: log } };
        const open = (holder: Parameters<typeof spawnSupervisedPluginProcess>[0]['sessionHolder']) => {
            const supervised = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true, sessionHolder: holder });
            const client = createJsonRpcProcessClient({ stdout: supervised.child.stdout,
                write: async data => supervised.handle.write(typeof data === 'string' ? new Uint8Array(Buffer.from(data)) : data),
                sessionHolderAdoption: deliver => createSessionHolderAdoption({ child: supervised.child, handshake: JSON_RPC_INITIALIZE_HANDSHAKE, deliver }) });
            const seen: number[] = [];
            let completed = 0;
            client.subscribeNotification(({ method, params }) => {
                if (method === 'item/agentMessage/delta') seen.push((params as { n: number }).n);
                if (method === 'turn/completed') completed += 1;
            });
            return { supervised, client, seen, completions: () => completed };
        };
        const first = open({ kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' });
        await first.client.client.request('initialize', {});
        await first.client.client.notify('initialized');
        await first.client.client.request('turn/start', {});
        own(first.supervised.child as SessionHolderChild);
        while (first.seen.length < 10) await new Promise(resolve => setTimeout(resolve, 10));
        const agentPid = first.supervised.child.pid;
        (first.supervised.child as SessionHolderChild).detach();
        first.client.dispose();

        const second = open({ kind: 'adopt', socketPath, role: 'primary' });
        await second.client.client.request('initialize', {});
        await second.client.client.notify('initialized');
        expect(second.supervised.child.pid).toBe(agentPid);
        const deadline = Date.now() + 10_000;
        while (second.completions() === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        expect(second.completions()).toBe(1);
        // Runner 1 saw a prefix; the adopter continues from what was not acknowledged.
        const union = [...new Set([...first.seen, ...second.seen])].sort((a, b) => a - b);
        expect(union).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
        expect(second.seen).toEqual([...second.seen].sort((a, b) => a - b));
        expect(new Set(second.seen).size).toBe(second.seen.length);
        const methods = (await readFile(log, 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as { method: string }).method);
        expect(methods).toEqual(['initialize', 'initialized', 'turn/start']);
        await second.supervised.dispose('caller');
    }, 30_000);

    it.each([false, true])('Claude stream-json shape: the adopter sees the same turn once after initialize (empty response: %s)', async (emptyResponse) => {
        const log = join(directory, `stream-json-${emptyResponse}.log`);
        const socketPath = createSessionHolderSocketPath();
        const launch = {
            command: process.execPath, args: [join(directory, 'stream-json.mjs')],
            env: { ...process.env, T_LOG: log, T_EMPTY_INITIALIZE: emptyResponse ? '1' : '0' },
        };
        const open = (holder: Parameters<typeof spawnSupervisedPluginProcess>[0]['sessionHolder']) => {
            const supervised = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true, sessionHolder: holder });
            const stream = createJsonStreamProcessClient({ process: adaptStablePluginExecLegacyProcessHandle(supervised),
                stdout: supervised.child.stdout, write: async data => supervised.handle.write(new Uint8Array(Buffer.from(data))),
                sessionHolderAdoption: deliver => createSessionHolderAdoption({ child: supervised.child, handshake: JSON_STREAM_CONTROL_HANDSHAKE, deliver }) });
            const records: Record<string, unknown>[] = [];
            stream.client.subscribe(record => { records.push(record as Record<string, unknown>); });
            return { supervised, stream, records };
        };
        const control = { type: 'control_request', request_id: 'claude-sdk-control-1', request: { subtype: 'initialize', hooks: {} } };
        const answered = (records: Record<string, unknown>[]) => records.some(record => record.type === 'control_response');
        const first = open({ kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' });
        await first.stream.client.writeRecord(control);
        while (!answered(first.records)) await new Promise(resolve => setTimeout(resolve, 10));
        own(first.supervised.child as SessionHolderChild);
        await first.stream.client.writeRecord({ type: 'user', message: { role: 'user', content: 'hi' } });
        while (first.records.filter(record => record.type === 'assistant').length < 10) await new Promise(resolve => setTimeout(resolve, 10));
        const agentPid = first.supervised.child.pid;
        (first.supervised.child as SessionHolderChild).detach();
        first.stream.dispose();

        const second = open({ kind: 'adopt', socketPath, role: 'primary' });
        // Attach is asynchronous; wait for it explicitly rather than on any write timing.
        if (second.supervised.child.pid === undefined) await new Promise(resolve => second.supervised.child.once('spawn', resolve));
        expect(second.supervised.child.pid).toBe(agentPid);
        await second.stream.client.writeRecord(control);
        const deadline = Date.now() + 10_000;
        while (!second.records.some(record => record.type === 'result') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        expect(answered(second.records)).toBe(true);
        expect(second.records.filter(record => record.type === 'result')).toHaveLength(1);
        const numbers = (records: Record<string, unknown>[]) => records.filter(record => record.type === 'assistant').map(record => record.n as number);
        const union = [...new Set([...numbers(first.records), ...numbers(second.records)])].sort((a, b) => a - b);
        expect(union).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
        expect(new Set(numbers(second.records)).size).toBe(numbers(second.records).length);
        const sent = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { type: string });
        expect(sent.map(record => record.type)).toEqual(['control_request', 'user']);
        await second.supervised.dispose('caller');
    }, 30_000);

    it('Pi command/response shape: the turn finishes on the adopter once the session read answered, with no gap, no duplicate and no prompt re-sent', async () => {
        const log = join(directory, 'command-response.log');
        const socketPath = createSessionHolderSocketPath();
        const launch = { command: process.execPath, args: [join(directory, 'command-response.mjs')], env: { ...process.env, T_LOG: log } };
        const open = (holder: Parameters<typeof spawnSupervisedPluginProcess>[0]['sessionHolder']) => {
            const supervised = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true, sessionHolder: holder });
            const stream = createJsonStreamProcessClient({ process: adaptStablePluginExecLegacyProcessHandle(supervised),
                stdout: supervised.child.stdout, write: async data => supervised.handle.write(new Uint8Array(Buffer.from(data))),
                sessionHolderAdoption: deliver => createSessionHolderAdoption({ child: supervised.child,
                    handshake: JSON_STREAM_ADOPT_HANDSHAKES.commandResponse, deliver }) });
            const records: Record<string, unknown>[] = [];
            stream.client.subscribe(record => { records.push(record as Record<string, unknown>); });
            return { supervised, stream, records };
        };
        const answeredFor = (records: Record<string, unknown>[], id: string) => records.some(record => record.type === 'response' && record.id === id);
        const updates = (records: Record<string, unknown>[]) => records.filter(record => record.type === 'message_update').map(record => record.n as number);

        const first = open({ kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' });
        await first.stream.client.writeRecord({ type: 'get_state', id: 'state-1' });
        while (!answeredFor(first.records, 'state-1')) await new Promise(resolve => setTimeout(resolve, 10));
        own(first.supervised.child as SessionHolderChild);
        await first.stream.client.writeRecord({ type: 'prompt', id: 'prompt-1', message: 'hi' });
        while (updates(first.records).length < 10) await new Promise(resolve => setTimeout(resolve, 10));
        const agentPid = first.supervised.child.pid;
        (first.supervised.child as SessionHolderChild).detach();
        first.stream.dispose();

        const second = open({ kind: 'adopt', socketPath, role: 'primary' });
        if (second.supervised.child.pid === undefined) await new Promise(resolve => second.supervised.child.once('spawn', resolve));
        expect(second.supervised.child.pid).toBe(agentPid);
        // A fresh runtime reuses its local ids: the adopt contract keeps them apart on the wire.
        await second.stream.client.writeRecord({ type: 'get_state', id: 'state-1' });
        const deadline = Date.now() + 10_000;
        while (!second.records.some(record => record.type === 'agent_end') && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        // The session read is answered first, under the adopter's own id; the held turn follows.
        expect(second.records[0]).toMatchObject({ type: 'response', id: 'state-1', data: { sessionId: 'pi-session-1' } });
        expect(second.records.filter(record => record.type === 'agent_end')).toHaveLength(1);
        expect(second.records.some(record => record.type === 'agent_start')).toBe(false);
        const union = [...new Set([...updates(first.records), ...updates(second.records)])].sort((a, b) => a - b);
        expect(union).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
        expect(updates(second.records)).toEqual([...updates(second.records)].sort((a, b) => a - b));
        expect(new Set(updates(second.records)).size).toBe(updates(second.records).length);
        const sent = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { type: string; id: string });
        expect(sent.map(record => record.type)).toEqual(['get_state', 'prompt', 'get_state']);
        expect(new Set(sent.map(record => record.id)).size).toBe(sent.length);
        await second.supervised.dispose('caller');
    }, 30_000);

    const rpcQuestion = (method: string) => (id: string) => ({ jsonrpc: '2.0', id, method, params: { id } });
    const rpcAnswer = (id: string) => ({ jsonrpc: '2.0', id, result: { id } });
    it.each([
        { shape: 'Claude', handshake: JSON_STREAM_CONTROL_HANDSHAKE,
            question: (id: string) => ({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Edit' } }),
            answer: (id: string) => ({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'allow' } } }),
            withdrawal: (id: string) => ({ type: 'control_cancel_request', request_id: id }) },
        { shape: 'Codex', handshake: JSON_RPC_INITIALIZE_HANDSHAKE, question: rpcQuestion('item/commandExecution/requestApproval'), answer: rpcAnswer,
            withdrawal: (id: string) => ({ jsonrpc: '2.0', method: 'serverRequest/resolved', params: { requestId: id } }) },
        { shape: 'ACP', handshake: ACP_SESSION_HOLDER_HANDSHAKE, question: rpcQuestion('session/request_permission'), answer: rpcAnswer, withdrawal: null },
        { shape: 'Pi', handshake: JSON_STREAM_ADOPT_HANDSHAKES.commandResponse,
            question: (id: string) => ({ type: 'extension_ui_request', id, method: 'confirm', title: 'Edit?' }),
            answer: (id: string) => ({ type: 'extension_ui_response', id, confirmed: true }), withdrawal: null },
    ])('$shape: only the question nobody answered is asked again, once, and its answer reaches the Agent', async ({ shape, handshake, question, answer, withdrawal }) => {
        const log = join(directory, `asking-${shape}.log`);
        const socketPath = createSessionHolderSocketPath();
        const open = (sessionHolder: Parameters<typeof spawnSupervisedPluginProcess>[0]['sessionHolder']) => {
            const supervised = spawnSupervisedPluginProcess({ command: process.execPath, args: [join(directory, 'asking-agent.mjs')],
                env: { ...process.env, T_LOG: log }, pipeStdout: true, sessionHolder });
            const stream = createJsonStreamProcessClient({ process: adaptStablePluginExecLegacyProcessHandle(supervised),
                stdout: supervised.child.stdout, write: async data => supervised.handle.write(new Uint8Array(Buffer.from(data))),
                sessionHolderAdoption: deliver => createSessionHolderAdoption({ child: supervised.child, handshake, deliver }) });
            const records: unknown[] = [];
            stream.client.subscribe(record => { records.push(record); });
            return { supervised, stream, records, leave() { (supervised.child as SessionHolderChild).detach(); stream.dispose(); } };
        };
        const settled = () => new Promise(resolve => setTimeout(resolve, 200));
        const asked = [question('answered'), ...(withdrawal ? [question('withdrawn')] : []), question('open')];

        const first = open({ kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' });
        await first.stream.client.writeRecord({ say: asked });
        await vi.waitFor(() => expect(first.records).toEqual(asked), 5_000);
        own(first.supervised.child as SessionHolderChild);
        await first.stream.client.writeRecord(answer('answered'));
        if (withdrawal) await first.stream.client.writeRecord({ say: [withdrawal('withdrawn')] });
        await settled();
        first.leave();

        // The second runner is replaced as well before anybody answers.
        for (const answers of [false, true, true]) {
            const next = open({ kind: 'adopt', socketPath, role: 'primary' });
            expect(await next.stream.sessionHolderAdoption!.adopted).toBe(true);
            next.stream.sessionHolderAdoption!.release();
            await settled();
            const isFirstAnswer = !(await readFile(log, 'utf8')).includes('"open"');
            expect(next.records.filter(record => asked.some(frame => isDeepStrictEqual(frame, record)))).toEqual(isFirstAnswer ? [question('open')] : []);
            if (answers && isFirstAnswer) await next.stream.client.writeRecord(answer('open'));
            await settled();
            next.leave();
        }
        const read = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as unknown);
        expect(read).toEqual([answer('answered'), answer('open')]);
    }, 30_000);

    it('parked ACP Agent (A2): the park\'s Session-independent initialize is recorded in the holder; the adopter is answered from it and its session/new reaches the Agent', async () => {
        const log = join(directory, 'acp-parked.log');
        const socketPath = createSessionHolderSocketPath();
        const launch = { command: process.execPath, args: [join(directory, 'agent.mjs')], env: { ...process.env, T_LOG: log } };
        const initializeParams = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } } };

        // The park: the host JSON-RPC client sends only initialize (no Session data), then hands over.
        const parked = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true,
            sessionHolder: { kind: 'spawn', executablePath: holderExecutable, socketPath, role: 'primary' } });
        own(parked.child as SessionHolderChild);
        const parkClient = createJsonRpcProcessClient({ stdout: parked.child.stdout,
            write: async data => parked.handle.write(typeof data === 'string' ? new Uint8Array(Buffer.from(data)) : data),
            sessionHolderAdoption: deliver => createSessionHolderAdoption({ child: parked.child, handshake: ACP_SESSION_HOLDER_HANDSHAKE, deliver }) });
        expect(await parkClient.sessionHolderAdoption!.adopted).toBe(false);
        const parkedReply = await parkClient.client.request('initialize', initializeParams);
        await (parked.child as SessionHolderChild).handOver();
        parkClient.dispose();

        // The adopting runner speaks ACP from id 0, as the SDK does on a fresh connection.
        const adopter = spawnSupervisedPluginProcess({ ...launch, pipeStdout: true,
            sessionHolder: { kind: 'adopt', socketPath, role: 'primary' } });
        const child = adopter.child as SessionHolderChild;
        const stream = createAcpNdJsonStream(
            new WritableStream<Uint8Array>({ write: chunk => adopter.handle.write(chunk) }),
            new ReadableStream<Uint8Array>({ start(controller) {
                child.stdout.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
            } }),
            { sessionHolderAdoption: deliver => createSessionHolderAdoption({ child, handshake: ACP_SESSION_HOLDER_HANDSHAKE, deliver }) });
        const adoption = stream.sessionHolderAdoption!;
        expect(await adoption.adopted).toBe(true);
        expect(child.pid).toBe(parked.child.pid);
        const writer = stream.writable.getWriter();
        const reader = stream.readable.getReader();
        await writer.write({ jsonrpc: '2.0', id: 0, method: 'initialize', params: initializeParams });
        expect((await reader.read()).value).toMatchObject({ id: 0, result: parkedReply });
        await writer.write({ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: directory, mcpServers: [] } });
        expect((await reader.read()).value).toMatchObject({ id: 1, result: { sessionId: 'agent-session-1' } });
        adoption.release();
        expect(adoption.heldRequests()).toEqual([]);

        const sent = await readLog(log);
        expect(sent.map(entry => entry.method)).toEqual(['initialize', 'session/new']);
        expect(new Set(sent.map(entry => entry.id)).size).toBe(sent.length);
        await adopter.dispose('caller');
    }, 30_000);
});
