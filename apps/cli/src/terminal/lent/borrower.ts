import { Console } from 'node:console';
import { closeSync, constants, openSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { clearLine, clearScreenDown, cursorTo, moveCursor } from 'node:readline';
import { Readable, Writable } from 'node:stream';
import { ReadStream, WriteStream } from 'node:tty';

import chalk, { type ColorSupportLevel } from 'chalk';

import { onFrame, sendFrame, type BorrowerFrame, type LenderFrame, type LentCommand, type TerminalSize } from './frames';
import { receiveLentProgram, useLentTerminal } from './programs';

/** Names how this one command line was typed; its readers ask the environment each time. */
const INVOCATION_KEYS: ReadonlySet<string> = new Set(['HAPPIER_CLI_INVOKED_PATH', 'HAPPIER_CLI_INVOKER_NAME']);

/**
 * Whether this process, which loaded its code with the service's environment, may run a command typed
 * in that shell. Code that is loaded already has read its settings: a shell that sets one of them to
 * something else gets a process of its own. A setting only the service has is taken out of the environment
 * like in a process of its own; loaded code keeps the value it read, which this same Home's service runs with.
 */
function matchesOwnEnvironment(shell: Readonly<Record<string, string>>): boolean {
  const windows = process.platform === 'win32';
  const environment = windows ? Object.fromEntries(Object.entries(shell).map(([key, value]) => [key.toUpperCase(), value])) : shell;
  if (environment.HOME !== process.env.HOME || (windows && environment.USERPROFILE !== process.env.USERPROFILE)) return false;
  return Object.entries(environment).every(([key, value]) => !(/^(HAPPIER|HAPPY|NODE)_|^DEBUG$/u).test(key)
    || INVOCATION_KEYS.has(key) || process.env[key] === value);
}

function markStandardStream(stream: Readable | Writable, fd: 0 | 1 | 2): void {
  // As Node marks the streams it creates itself: writers and pipes never close them.
  Object.assign(stream, { fd, _isStdio: true, _type: 'tty', _destroy: (error: Error | null, done: (error: Error | null) => void) => done(error) });
}

/** Never as this process's controlling terminal: signals reach it through the typed command. */
function openTerminal(device: string): number {
  return openSync(device, constants.O_RDWR | constants.O_NOCTTY);
}

/**
 * Puts the typed command's terminal in the place of this process's own standard streams, by descriptor:
 * whatever wrote to the service's pipes until now, Node's own fatal output included, writes to the terminal.
 */
function takeTerminal(device: string): Readonly<{ resize: () => void }> {
  for (const fd of [0, 1, 2]) {
    closeSync(fd);
    // The lowest free descriptor is the one just closed.
    if (openTerminal(device) !== fd) throw new Error('The terminal could not be put in place');
  }
  const stdin = new ReadStream(0);
  const stdout = new WriteStream(1);
  const stderr = new WriteStream(2);
  markStandardStream(stdin, 0);
  markStandardStream(stdout, 1);
  markStandardStream(stderr, 2);
  // As Node does for its own stdin: a paused stream stops reading, so that the Agent gets every key.
  const handle = (stdin as unknown as { _handle: { reading: boolean; readStop(): void } | null })._handle;
  stdin.on('pause', () => process.nextTick(() => {
    if (!handle?.reading || stdin.readableFlowing) return;
    handle.reading = false;
    handle.readStop();
  }));
  installStandardStreams(stdin, stdout, stderr);
  const refresh = (stream: WriteStream) => (stream as WriteStream & { _refreshSize(): void })._refreshSize();
  return { resize: () => { refresh(stdout); refresh(stderr); } };
}

function installStandardStreams(stdin: Readable, stdout: Writable, stderr: Writable): void {
  Object.defineProperties(process, {
    stdin: { configurable: true, enumerable: true, value: stdin },
    stdout: { configurable: true, enumerable: true, value: stdout },
    stderr: { configurable: true, enumerable: true, value: stderr },
  });
  // The shared console keeps the streams of its first line.
  Object.assign(console, new Console({ stdout, stderr }));
}

function relayTerminal(socket: Socket, terminal: Extract<LentCommand, { tty: null }>['terminal']) {
  const sendMode = () => sendFrame<BorrowerFrame>(socket, { type: 'input_mode', reading: stdin.readableFlowing === true, raw: stdin.isRaw });
  const stdin = Object.assign(new Readable({ read() {} }), {
    isTTY: true,
    isRaw: false,
    setRawMode(raw: boolean) {
      this.isRaw = raw;
      sendMode();
      return this;
    },
  });
  stdin.on('resume', sendMode);
  stdin.on('pause', sendMode);
  const output = (stream: 'stdout' | 'stderr') => {
    const writable = new Writable({
      write(bytes: Buffer, _encoding, done) {
        sendFrame<BorrowerFrame>(socket, { type: 'output', stream, bytes: bytes.toString('base64') });
        done();
      },
    });
    return Object.assign(writable, {
      isTTY: true, columns: terminal.columns, rows: terminal.rows,
      getColorDepth: () => terminal.colorDepth,
      hasColors: (count = 16) => count <= 2 ** terminal.colorDepth,
      getWindowSize: () => [process.stdout.columns, process.stdout.rows],
      clearLine: (direction: -1 | 0 | 1, callback?: () => void) => clearLine(writable, direction, callback),
      clearScreenDown: (callback?: () => void) => clearScreenDown(writable, callback),
      cursorTo: (x: number, y?: number, callback?: () => void) => cursorTo(writable, x, y, callback),
      moveCursor: (dx: number, dy: number, callback?: () => void) => moveCursor(writable, dx, dy, callback),
    });
  };
  const stdout = output('stdout');
  const stderr = output('stderr');
  markStandardStream(stdin, 0);
  markStandardStream(stdout, 1);
  markStandardStream(stderr, 2);
  installStandardStreams(stdin, stdout, stderr);
  return {
    input: (bytes: string) => { if (stdin.readableFlowing) stdin.push(Buffer.from(bytes, 'base64')); },
    resize: (size: TerminalSize) => {
      for (const stream of [stdout, stderr]) {
        Object.assign(stream, size);
        stream.emit('resize');
      }
    },
  };
}

function takeEnvironment(command: LentCommand): void {
  for (const key of Object.keys(process.env)) if (!(key in command.env)) delete process.env[key];
  Object.assign(process.env, command.env);
  process.chdir(command.cwd);
  if (command.tty !== null) process.umask(command.umask);
  process.argv = [...process.argv.slice(0, 2), ...command.args];
  // Colour support was read when this process had no terminal.
  const depth = process.stdout.getColorDepth();
  chalk.level = (depth >= 24 ? 3 : depth >= 8 ? 2 : depth >= 4 ? 1 : 0) as ColorSupportLevel;
}

export type OfferedCommand = Readonly<{ command: LentCommand; socket: Socket; receive: (listener: (frame: LenderFrame) => void) => void }>;

/** Reads the typed command waiting on `socketPath`; null when it needs a process of its own. */
export async function readOfferedCommand(socketPath: string): Promise<OfferedCommand | null> {
  const socket = connect(socketPath);
  socket.on('error', () => { /* The close that follows decides. */ });
  if (process.platform === 'win32') {
    try {
      await once(socket, 'connect');
      const { observeLocalIpcPeerIdentity, resolveProcessCustodyPeerIdentityExecutable } = await import('@/subprocess/supervision/processCustody');
      const executablePath = resolveProcessCustodyPeerIdentityExecutable('win32');
      if (!executablePath || !await observeLocalIpcPeerIdentity({ socket, executablePath, peer: 'server' })) {
        socket.destroy();
        return null;
      }
    } catch {
      socket.destroy();
      return null;
    }
  }
  if (socket.destroyed) return null;
  let listener: (frame: LenderFrame) => void = () => undefined;
  const command = await new Promise<LentCommand | null>(resolve => {
    listener = frame => { if (frame.type === 'command') resolve(frame.command); };
    onFrame<LenderFrame>(socket, frame => listener(frame));
    socket.once('close', () => resolve(null));
    // The Windows peer witness may have paused the stream while borrowing the handle.
    socket.resume();
  });
  if (command && matchesOwnEnvironment(command.env)) {
    try {
      // A terminal this user may not open (after sudo or su) refuses here, before anything has changed.
      if (command.tty !== null) closeSync(openTerminal(command.tty));
      return { command, socket, receive: next => { listener = next; } };
    } catch { /* The command runs in its own process. */ }
  }
  socket.destroy();
  return null;
}

/**
 * This process, until now an unused Session host, becomes the command a person typed: same command line,
 * environment, folder and terminal, and the same way through the CLI. It never returns to hosting.
 */
export async function runBorrowedCommand({ command, socket, receive }: OfferedCommand, run: () => Promise<void>): Promise<never> {
  const relay = command.tty === null ? relayTerminal(socket, command.terminal) : undefined;
  const device = command.tty === null ? undefined : takeTerminal(command.tty);
  takeEnvironment(command);
  process.on('exit', code => {
    try { writeFileSync(command.exitCodeFile, String(code)); } catch { /* The lender may already be gone. */ }
  });
  receive(frame => {
    switch (frame.type) {
      case 'resize':
        if (frame.size) relay?.resize(frame.size);
        else if (device) { device.resize(); process.emit('SIGWINCH', 'SIGWINCH'); }
        break;
      case 'input':
        relay?.input(frame.bytes);
        break;
      case 'interrupt':
        if (relay && !process.emit('SIGINT', 'SIGINT')) process.exit(130);
        break;
      case 'command':
        break;
      default:
        receiveLentProgram(frame);
    }
  });
  // The typed command is gone before this one ended: its window closed, or it was killed.
  const hangUp = () => {
    if (process.platform !== 'win32') process.kill(process.pid, 'SIGHUP');
    else if (!process.emit('SIGTERM', 'SIGTERM')) process.exit(129);
  };
  if (socket.destroyed) hangUp();
  socket.once('close', hangUp);
  useLentTerminal((id, program) => sendFrame<BorrowerFrame>(socket, { type: 'start_program', id, program }));
  // Keep acceptance as the first frame. The Windows relay uses it to order EOF after the exit receipt.
  sendFrame<BorrowerFrame>(socket, { type: 'accepted', pid: process.pid });
  await run();
  if (relay && !socket.destroyed) await new Promise<void>(resolve => socket.write('', () => resolve()));
  // What this process still holds from its time as a host must not keep the command open.
  return process.exit();
}
