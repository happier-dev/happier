import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';

import { withSocketTempDir } from '@/testkit/fs/tempDir';

import { REQUIRED_HERDR_CORE_METHODS } from './client';

type ApiFault = 'error' | 'disconnect' | 'timeout' | 'launch_then_unavailable';

export type FakeHerdrCoreTerminal = {
  address: string;
  state: 'live' | 'finished';
  cwd: string;
  pid: number | null;
  labels: Record<string, string>;
  argv: string[];
  foreground: { pid: number; name: string; argv: string[]; cwd: string } | null;
  exit_code: number | null;
  status: { state: string; kind?: string | null } | null;
  cols: number;
  rows: number;
};

export function managedHerdrCoreTerminal(sessionName: string): Pick<FakeHerdrCoreTerminal, 'argv' | 'labels'> {
  return {
    argv: ['/usr/bin/node', '/happier/scripts/terminal_launch_spec_runner.cjs', '/tmp/happier-terminal-launch-fixture/launch.json'],
    labels: { 'happier.session': sessionName },
  };
}

export type HerdrCoreApi = Readonly<{
  socketPath: string;
  /** Per-method failure: a JSON-RPC error of that kind, a dropped connection, or no reply. */
  faults: Map<string, ApiFault | Readonly<{ kind: string }>>;
  terminals: Map<string, FakeHerdrCoreTerminal>;
  requests: Array<{ method: string; params: Record<string, unknown> }>;
  /** Bytes typed into each terminal through an attach stream. */
  typed: Map<string, string>;
  hello: { generation: number; methods: string[]; features: string[] };
  /** Frame kinds (0 DATA, 6 AUTOMATIC_INPUT) that carried typed input. */
  typedFrameKinds: number[];
  sendResult: { started: boolean | null };
  screen: { text: string };
  /** Terminals whose program ends once a viewer attaches: the core then closes the stream with its reason. */
  endProgramOnAttach: Set<string>;
  /** Holders lost before input, with client detach overtaking the queued exit reason. */
  loseHolderOnInput: Set<string>;
  addTerminal(terminal: Partial<FakeHerdrCoreTerminal> & Pick<FakeHerdrCoreTerminal, 'address'>): FakeHerdrCoreTerminal;
  stop(): Promise<void>;
}>;

function frame(channel: number, kind: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

/**
 * The real client talks to this external herdr-core socket boundary; no Happier logic is replaced.
 * It speaks the published protocol (herdr-core schema/README.md, generation 1): plain mode is one
 * JSON-RPC message per line, and `hello {framed: true}` switches to `[channel][kind][len][payload]`
 * frames where an attach channel's DATA is terminal input.
 */
export async function withHerdrCoreApi<T>(run: (api: HerdrCoreApi) => Promise<T>): Promise<T> {
  return await withSocketTempDir(async (directory) => {
    const socketPath = join(directory, 'core.sock');
    const faults: HerdrCoreApi['faults'] = new Map();
    const terminals = new Map<string, FakeHerdrCoreTerminal>();
    const requests: HerdrCoreApi['requests'] = [];
    const typed = new Map<string, string>();
    const hello = {
      generation: 1, methods: ['hello', ...REQUIRED_HERDR_CORE_METHODS] as string[],
      features: ['framed', 'attach', 'automatic_input'],
    };
    const typedFrameKinds: number[] = [];
    const sendResult: HerdrCoreApi['sendResult'] = { started: true };
    const screen = { text: '' };
    const endProgramOnAttach = new Set<string>();
    const loseHolderOnInput = new Set<string>();
    const sockets = new Set<Socket>();
    let nextAddress = 1;
    const addTerminal: HerdrCoreApi['addTerminal'] = (terminal) => {
      const created: FakeHerdrCoreTerminal = {
        state: 'live', cwd: '/repo', pid: 4242, labels: {}, argv: ['bash'],
        foreground: { pid: 4243, name: 'claude', argv: ['claude'], cwd: '/repo' },
        exit_code: null, status: null, cols: 200, rows: 120, ...terminal,
      };
      terminals.set(created.address, created);
      return created;
    };
    const notFound = (address: unknown) => ({ kind: 'not_found', message: `no terminal ${String(address)}` });

    /** Returns a result, or `{ error }` shaped like the core's `error.data.kind`. */
    const answer = (method: string, params: Record<string, unknown>): { result: Record<string, unknown> } | { error: { kind: string; message: string } } => {
      const fault = faults.get(method);
      if (fault === 'error') return { error: { kind: 'internal', message: `${method} failed` } };
      if (typeof fault === 'object') return { error: { kind: fault.kind, message: `${method}: ${fault.kind}` } };
      const terminal = typeof params.terminal === 'string' ? terminals.get(params.terminal) : undefined;
      switch (method) {
        case 'hello':
          return { result: { ...hello, version: '0.1.22', framed: params.framed === true, core: { id: 'core', name: 'test' } } };
        case 'terminal.run': {
          const address = `t${nextAddress++}`;
          const created = addTerminal({
            address, cwd: String(params.cwd), argv: params.argv as string[],
            labels: { ...(params.labels as Record<string, string>) },
          });
          if (fault === 'launch_then_unavailable') return { error: { kind: 'unavailable', message: 'could not save the launched terminal' } };
          return { result: { ...created } };
        }
        case 'terminal.list':
          return { result: { terminals: [...terminals.values()].filter((item) => item.state === 'live'), hidden_finished: 0, machines: [] } };
        case 'terminal.get':
          return terminal ? { result: { ...terminal } } : { error: notFound(params.terminal) };
        case 'terminal.read':
          return terminal ? { result: { text: screen.text, complete: true, how: 'screen' } } : { error: notFound(params.terminal) };
        case 'terminal.send':
          if (!terminal) return { error: notFound(params.terminal) };
          if (terminal.state === 'finished') return { error: { kind: 'finished', message: 'finished' } };
          return { result: { started: sendResult.started, status: null, turn: 0 } };
        case 'terminal.keys':
          return terminal ? { result: { status: null, turn: 0 } } : { error: notFound(params.terminal) };
        case 'terminal.attach':
          return terminal ? { result: { channel: 1, terminal: { ...terminal }, resize_notifications: false, automatic_input: hello.features.includes('automatic_input') } } : { error: notFound(params.terminal) };
        case 'terminal.kill':
          if (!terminal) return { error: notFound(params.terminal) };
          Object.assign(terminal, { state: 'finished', pid: null, foreground: null });
          return { result: { ...terminal } };
        case 'terminal.rm':
          if (!terminal) return { error: notFound(params.terminal) };
          terminals.delete(terminal.address);
          return { result: { removed: terminal.address } };
        default:
          return { error: { kind: 'method_not_found', message: method } };
      }
    };
    const encode = (id: unknown, reply: ReturnType<typeof answer>): string => JSON.stringify('error' in reply
      ? { jsonrpc: '2.0', id, error: { code: -32000, message: reply.error.message, data: { kind: reply.error.kind, hint: '' } } }
      : { jsonrpc: '2.0', id, result: reply.result });

    const server = createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      let buffer: Buffer = Buffer.alloc(0);
      let framed = false;
      let attached: string | null = null;
      const handle = (text: string): string | null => {
        const message = JSON.parse(text) as { id: unknown; method: string; params: Record<string, unknown> };
        requests.push({ method: message.method, params: message.params });
        const fault = faults.get(message.method);
        if (fault === 'timeout') return null;
        if (fault === 'disconnect') {
          socket.destroy();
          return null;
        }
        const reply = answer(message.method, message.params);
        if (message.method === 'terminal.attach' && 'result' in reply) attached = String(message.params.terminal);
        if (message.method === 'hello' && message.params.framed === true && 'result' in reply) framed = true;
        return encode(message.id, reply);
      };
      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (!framed) {
          const newline = buffer.indexOf(0x0a);
          if (newline < 0) return;
          const line = buffer.subarray(0, newline).toString('utf8');
          buffer = buffer.subarray(newline + 1);
          const reply = handle(line);
          if (reply === null) return;
          if (framed) socket.write(`${reply}\n`);
          else socket.end(`${reply}\n`);
        }
        while (framed && buffer.length >= 9) {
          const length = buffer.readUInt32LE(5);
          if (buffer.length < 9 + length) return;
          const channel = buffer.readUInt32LE(0);
          const kind = buffer.readUInt8(4);
          const payload = buffer.subarray(9, 9 + length);
          buffer = buffer.subarray(9 + length);
          if (channel === 0 && kind === 0) {
            const reply = handle(payload.toString('utf8'));
            if (reply !== null) socket.write(frame(0, 0, Buffer.from(reply, 'utf8')));
          } else if (attached && (kind === 0 || kind === 6)) {
            if (loseHolderOnInput.has(attached)) {
              const terminal = terminals.get(attached);
              if (terminal) Object.assign(terminal, { pid: null, foreground: null });
            } else {
              typedFrameKinds.push(kind);
              typed.set(attached, (typed.get(attached) ?? '') + payload.toString('utf8'));
            }
          } else if (attached && kind === 2) {
            // Published frame rule: an empty CLOSE answers a viewer's detach; a program that ended
            // closes the stream with a JSON reason instead.
            const ended = endProgramOnAttach.has(attached);
            socket.write(frame(channel, 2, ended
              ? Buffer.from(JSON.stringify({ reason: 'exited', exit_code: 0, signal: null }), 'utf8')
              : Buffer.alloc(0)));
          }
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, resolve);
    });
    const stop = async () => {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    };
    try {
      return await run({ socketPath, faults, terminals, requests, typed, typedFrameKinds, hello, sendResult, screen, endProgramOnAttach, loseHolderOnInput, addTerminal, stop });
    } finally {
      await stop();
    }
  });
}
