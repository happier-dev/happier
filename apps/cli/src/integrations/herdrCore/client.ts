import { createConnection, type Socket } from 'node:net';

type JsonRecord = Record<string, unknown>;

/**
 * herdr-core's JSON-RPC API (protocol generation 1; `hc schema` is the contract).
 * `kind` is the core's stable `error.data.kind`, or a local transport kind:
 * `timeout`, `unreachable`, `connection_closed`, `invalid_response`, `aborted`.
 */
export class HerdrCoreApiError extends Error {
  constructor(readonly kind: string, message = `herdr-core request failed: ${kind}`) {
    super(message);
    this.name = 'HerdrCoreApiError';
  }
}

export type HerdrCoreTerminal = Readonly<{
  address: string;
  state: 'live' | 'finished';
  cwd: string;
  pid: number | null;
  argv: readonly string[];
  labels: Readonly<Record<string, string>>;
  foreground: Readonly<{ pid: number; argv: readonly string[] }> | null;
  exitCode: number | null;
  /** The program's own status word (`idle`, `working`, `blocked`, ...); null when it reports none. */
  status: string | null;
  cols: number;
  rows: number;
}>;

export type HerdrCoreSendResult = Readonly<{
  /** Whether the program went `working`; null when it reports no status. */
  started: boolean | null;
}>;

/** Methods this host calls; `hello` must advertise all of them. */
export const REQUIRED_HERDR_CORE_METHODS = [
  'terminal.run', 'terminal.list', 'terminal.get', 'terminal.read', 'terminal.send',
  'terminal.keys', 'terminal.attach', 'terminal.kill', 'terminal.rm',
] as const;

const SUPPORTED_PROTOCOL_GENERATION = 1;
const HERDR_CORE_ACTION_TIMEOUT_MS = 15_000;
const FRAME_HEADER_BYTES = 9;
const FRAME_DATA = 0;
const FRAME_CLOSE = 2;
const FRAME_AUTOMATIC_INPUT = 6;

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : null;
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function stringRecord(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value) ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

function stringArray(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((element) => typeof element === 'string') ? value : null;
}

function terminalFrom(value: unknown): HerdrCoreTerminal {
  const terminal = record(value);
  const address = string(terminal?.address);
  const state = terminal?.state;
  if (!address || (state !== 'live' && state !== 'finished')) throw new HerdrCoreApiError('invalid_response');
  const foreground = record(terminal?.foreground);
  const foregroundArgv = stringArray(foreground?.argv);
  return {
    address,
    state,
    cwd: string(terminal?.cwd) ?? '',
    pid: typeof terminal?.pid === 'number' ? terminal.pid : null,
    argv: stringArray(terminal?.argv) ?? [],
    labels: stringRecord(terminal?.labels),
    foreground: foreground && typeof foreground.pid === 'number' && foregroundArgv
      ? { pid: foreground.pid, argv: foregroundArgv }
      : null,
    exitCode: typeof terminal?.exit_code === 'number' ? terminal.exit_code : null,
    status: string(record(terminal?.status)?.state),
    cols: typeof terminal?.cols === 'number' ? terminal.cols : 0,
    rows: typeof terminal?.rows === 'number' ? terminal.rows : 0,
  };
}

function encodeRequest(id: number, method: string, params: JsonRecord): string {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

function parseResponse(line: string): JsonRecord {
  let response: JsonRecord | null;
  try {
    response = record(JSON.parse(line));
  } catch {
    throw new HerdrCoreApiError('invalid_response');
  }
  if (!response) throw new HerdrCoreApiError('invalid_response');
  const error = record(response.error);
  if (error) {
    throw new HerdrCoreApiError(
      string(record(error.data)?.kind) ?? 'unknown_error',
      string(error.message) ?? undefined,
    );
  }
  const result = record(response.result);
  if (!result) throw new HerdrCoreApiError('invalid_response');
  return result;
}

function encodeFrame(channel: number, kind: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(FRAME_HEADER_BYTES);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

/** One plain-mode connection per request: one JSON-RPC message per line. */
function request(
  socketPath: string, method: string, params: JsonRecord, timeoutMs: number, signal?: AbortSignal,
): Promise<JsonRecord> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new HerdrCoreApiError('aborted'));
      return;
    }
    const socket = createConnection(socketPath);
    socket.setEncoding('utf8');
    let settled = false;
    let buffer = '';
    const onAbort = () => finish(new HerdrCoreApiError('aborted'));
    const finish = (error: Error | null, result?: JsonRecord) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      if (error) reject(error);
      else resolve(result ?? {});
    };
    // Closing the connection is how a request still held by the core is cancelled.
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.setTimeout(timeoutMs, () => finish(new HerdrCoreApiError('timeout')));
    socket.on('error', () => finish(new HerdrCoreApiError('unreachable')));
    socket.on('connect', () => socket.write(`${encodeRequest(1, method, params)}\n`));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        finish(null, parseResponse(buffer.slice(0, newline)));
      } catch (error) {
        finish(error instanceof Error ? error : new HerdrCoreApiError('invalid_response'));
      }
    });
    socket.on('end', () => finish(new HerdrCoreApiError('connection_closed')));
  });
}

/**
 * Type bytes into a terminal without submitting them. The request API can only paste-and-submit
 * (`terminal.send`) or press named keys, so literal input uses an attach stream: `hello` switches
 * the connection to framed mode, `terminal.attach` opens a channel, and DATA on it is input.
 * Attaching at the terminal's current size leaves every other viewer's layout unchanged.
 *
 * Happier's bytes are not a person typing, so they go as AUTOMATIC_INPUT when both `hello` and the
 * attach reply confirm it (the protocol's negotiation rule): the core then neither restarts its
 * human quiet period (which delays `terminal.keys` ~3 s) nor treats them as someone's draft.
 * Without that support they go as DATA.
 */
function writeFramedInput(params: Readonly<{
  socketPath: string;
  terminal: HerdrCoreTerminal;
  input: string;
  timeoutMs: number;
}>): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket: Socket = createConnection(params.socketPath);
    let settled = false;
    let framed = false;
    let channel: number | null = null;
    let automaticInput = false;
    let buffer: Buffer = Buffer.alloc(0);
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve();
    };
    const onFrame = (frameChannel: number, kind: number, payload: Buffer) => {
      if (channel === null) {
        if (frameChannel !== 0 || kind !== FRAME_DATA) return;
        const attached = parseResponse(payload.toString('utf8'));
        if (typeof attached.channel !== 'number') throw new HerdrCoreApiError('invalid_response');
        if (!sameRunningProgram(params.terminal, terminalFrom(attached.terminal))) {
          throw new HerdrCoreApiError('finished');
        }
        channel = attached.channel;
        const inputKind = automaticInput && attached.automatic_input === true ? FRAME_AUTOMATIC_INPUT : FRAME_DATA;
        socket.write(encodeFrame(channel, inputKind, Buffer.from(params.input, 'utf8')));
        socket.write(encodeFrame(channel, FRAME_CLOSE, Buffer.alloc(0)));
        return;
      }
      if (frameChannel !== channel || kind !== FRAME_CLOSE) return;
      // An empty CLOSE acknowledges detach. A CLOSE carrying a JSON reason records a terminal exit.
      if (payload.length === 0) finish(null);
      else finish(new HerdrCoreApiError('finished', `herdr-core terminal ended: ${payload.toString('utf8')}`));
    };
    const drain = () => {
      if (!framed) {
        const newline = buffer.indexOf(0x0a);
        if (newline < 0) return;
        const features = parseResponse(buffer.subarray(0, newline).toString('utf8')).features;
        automaticInput = Array.isArray(features) && features.includes('automatic_input');
        buffer = buffer.subarray(newline + 1);
        framed = true;
        socket.write(encodeFrame(0, FRAME_DATA, Buffer.from(encodeRequest(2, 'terminal.attach', {
          terminal: params.terminal.address, cols: params.terminal.cols, rows: params.terminal.rows,
        }), 'utf8')));
      }
      while (buffer.length >= FRAME_HEADER_BYTES) {
        const length = buffer.readUInt32LE(5);
        if (buffer.length < FRAME_HEADER_BYTES + length) return;
        const payload = buffer.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + length);
        const frameChannel = buffer.readUInt32LE(0);
        const kind = buffer.readUInt8(4);
        buffer = buffer.subarray(FRAME_HEADER_BYTES + length);
        onFrame(frameChannel, kind, payload);
      }
    };
    socket.setTimeout(params.timeoutMs, () => finish(new HerdrCoreApiError('timeout')));
    socket.on('error', () => finish(new HerdrCoreApiError('unreachable')));
    socket.on('connect', () => socket.write(`${encodeRequest(1, 'hello', { framed: true })}\n`));
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        drain();
      } catch (error) {
        finish(error instanceof Error ? error : new HerdrCoreApiError('invalid_response'));
      }
    });
    socket.on('end', () => finish(new HerdrCoreApiError('connection_closed')));
  });
}

function sameRunningProgram(expected: HerdrCoreTerminal, current: HerdrCoreTerminal | null): boolean {
  return current?.state === 'live' && current.address === expected.address && current.pid !== null
    && current.pid === expected.pid && current.argv.length === expected.argv.length
    && current.argv.every((arg, index) => arg === expected.argv[index]);
}

export function createHerdrCoreClient(params: Readonly<{
  socketPath: string;
  actionTimeoutMs?: number;
}>) {
  const actionTimeoutMs = params.actionTimeoutMs ?? HERDR_CORE_ACTION_TIMEOUT_MS;
  const api = (method: string, values: JsonRecord = {}, timeoutMs = actionTimeoutMs, signal?: AbortSignal) => (
    request(params.socketPath, method, values, timeoutMs, signal)
  );

  /** Admit the running core by what it advertises, not by a version number. */
  async function assertSupportedCore(): Promise<void> {
    const hello = await api('hello');
    const methods = Array.isArray(hello.methods) ? hello.methods : [];
    if (hello.generation !== SUPPORTED_PROTOCOL_GENERATION
      || REQUIRED_HERDR_CORE_METHODS.some((method) => !methods.includes(method))) {
      throw new HerdrCoreApiError('unsupported_core');
    }
  }

  async function run(input: Readonly<{
    argv: readonly string[];
    cwd: string;
    labels: Readonly<Record<string, string>>;
  }>): Promise<HerdrCoreTerminal> {
    return terminalFrom(await api('terminal.run', {
      argv: [...input.argv],
      cwd: input.cwd,
      labels: input.labels,
      // A Happier session is not a helper of whichever terminal its daemon was started from:
      // it must not end with that terminal or type notes into it.
      no_parent: true,
      no_notify: true,
    }));
  }

  async function list(): Promise<readonly HerdrCoreTerminal[]> {
    const result = await api('terminal.list');
    if (!Array.isArray(result.terminals)) throw new HerdrCoreApiError('invalid_response');
    return result.terminals.map(terminalFrom);
  }

  async function get(terminal: string): Promise<HerdrCoreTerminal | null> {
    try {
      return terminalFrom(await api('terminal.get', { terminal }));
    } catch (error) {
      if (error instanceof HerdrCoreApiError && error.kind === 'not_found') return null;
      throw error;
    }
  }

  async function read(terminal: string): Promise<string> {
    return string((await api('terminal.read', { terminal, lines: 0 })).text) ?? '';
  }

  /**
   * Paste and submit. The core holds delivery for a person's unfinished draft, so this can outlast
   * one action; aborting `signal` closes the connection, which cancels a send still held.
   */
  async function send(terminal: string, text: string, timeoutMs: number, signal?: AbortSignal): Promise<HerdrCoreSendResult> {
    const result = await api('terminal.send', { terminal, text }, timeoutMs, signal);
    return { started: typeof result.started === 'boolean' ? result.started : null };
  }

  async function keys(terminal: string, names: readonly string[]): Promise<void> {
    await api('terminal.keys', { terminal, keys: [...names] });
  }

  async function writeInput(terminal: HerdrCoreTerminal, input: string): Promise<void> {
    await writeFramedInput({
      socketPath: params.socketPath, terminal, input, timeoutMs: actionTimeoutMs,
    });
    // Detach can discard a queued exit reason. If the program changed, delivery cannot be confirmed.
    if (!sameRunningProgram(terminal, await get(terminal.address))) {
      throw new HerdrCoreApiError('input_unconfirmed', 'The terminal program changed before delivery could be confirmed');
    }
  }

  async function remove(terminal: string): Promise<void> {
    try {
      await api('terminal.rm', { terminal });
    } catch (error) {
      if (!(error instanceof HerdrCoreApiError && error.kind === 'not_found')) throw error;
    }
  }

  /** End the program and drop its record; an already-removed terminal is success. */
  async function close(terminal: string): Promise<void> {
    try {
      await api('terminal.kill', { terminal });
    } catch (error) {
      if (!(error instanceof HerdrCoreApiError && error.kind === 'not_found')) throw error;
      return;
    }
    await remove(terminal);
  }

  return { assertSupportedCore, run, list, get, read, send, keys, writeInput, close, remove, socketPath: params.socketPath };
}

export type HerdrCoreClient = ReturnType<typeof createHerdrCoreClient>;
