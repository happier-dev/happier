import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { StringDecoder } from 'node:string_decoder';

import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { SessionAgentTerminalOpenResponse, TerminalInputEvent, TerminalStreamInputResponse, TerminalStreamReadResponse } from '@happier-dev/protocol/terminal';

import { daemonPost } from '@/daemon/controlHttp';
import { SESSION_AGENT_TERMINAL_PATH, type SessionAgentTerminalRouteRequest } from '@/daemon/sessionAgentTerminalRoute';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** Ctrl-] detaches (telnet's escape key): Claude's TUI binds no action to it. */
export const PTY_ATTACH_DETACH_BYTE = 0x1d;

// ConPTY emits XTWINOPS 8 with two signed-16-bit dimensions. The capture holds
// a possible command prefix across reads, bounded by the coordinate width.
const CONPTY_VIEWPORT_RESIZE = /\x1b\[8;\d{1,5};\d{1,5}t|(\x1b(?:\[(?:8(?:;\d{0,5}(?:;\d{0,5})?)?)?)?)$/g;

type Op = SessionAgentTerminalRouteRequest['op'];
type Refusal = Extract<SessionAgentTerminalOpenResponse, { ok: false }>;

export type PtyAttachDeps = Readonly<{
  /** One call on the Session's Agent terminal (default: the daemon's attach route). */
  call?: (op: Op, request: unknown, signal?: AbortSignal) => Promise<unknown>;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  stderr?: Pick<NodeJS.WriteStream, 'write'>;
}>;

function viaDaemon(sessionId: string) {
  return async (op: Op, request: unknown, signal?: AbortSignal): Promise<unknown> => {
    const result = await daemonPost(SESSION_AGENT_TERMINAL_PATH, { sessionId, op, request }, {
      allowLocalSessionControl: true,
      ...(op === 'detach' ? {} : { timeoutMs: null, signal }),
    });
    if (result && typeof result === 'object' && 'error' in result && !('ok' in result)) {
      const { error, errorCode } = result as { error: unknown; errorCode?: unknown };
      return { ok: false, code: typeof errorCode === 'string' ? errorCode : 'daemon_unavailable', message: String(error) } satisfies Refusal;
    }
    return result;
  };
}

function refusalMessage({ code, message }: Refusal): string {
  if (code === 'unsupported_daemon_version') return `${message} (update the Happier daemon and try again)`;
  if (code === 'agent_terminal_unavailable' || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
    return `${message} (if its runner is restarting, try again)`;
  }
  return message;
}

/**
 * `happier attach` on a Holder-PTY Session: this terminal becomes a viewer of the Agent's terminal
 * through the process holding the Session (never a connection to the holder). It starts at the live
 * end of the output, makes the TUI repaint by a resize nudge, and the most recently active viewer
 * sets the size. Ctrl-] detaches; the Session keeps running. Ends when the Agent ends.
 */
export async function runPtyAttach(params: Readonly<{ sessionId: string }>, deps: PtyAttachDeps = {}): Promise<number> {
  const call = deps.call ?? viaDaemon(params.sessionId);
  const stdin = deps.stdin ?? process.stdin;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const viewerId = randomUUID();
  let terminalId: string | undefined;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  type Outcome = 0 | 1 | 130 | 'detached';
  let settle!: (outcome: Outcome) => void;
  const finished = new Promise<Outcome>(resolve => { settle = resolve; });
  const finish = (outcome: Outcome) => {
    if (signal.aborted) return;
    settle(outcome);
    lifetime.abort();
  };
  const fail = (reason: Refusal | string) => {
    if (signal.aborted) return;
    const message = typeof reason === 'string' ? reason : refusalMessage(reason);
    stderr.write(terminalId ? `\r\nAgent terminal unavailable: ${message}\r\n` : `Cannot attach: ${message}\r\n`);
    finish(1);
  };

  // HTTP requests can complete in a different order than stdin events. This viewer sends input in order.
  let pendingInput = Promise.resolve();
  let pendingText = pendingInput;
  const input = (event: TerminalInputEvent) => {
    pendingInput = pendingInput.then(async () => {
      if (signal.aborted) return;
      const result = await call('input', { terminalId, viewerId, event }, signal) as TerminalStreamInputResponse;
      if (!result.ok) fail(result);
    }).catch(error => fail(String(error)));
    return pendingInput;
  };

  const size = () => ({ cols: Math.max(2, stdout.columns || 80), rows: Math.max(2, stdout.rows || 24) });
  let detachRequested = false;
  const onResize = () => { if (terminalId && !detachRequested) void input({ t: 'resize', ...size() }); };
  const decoder = new StringDecoder('utf8');
  const onInput = (chunk: Buffer | string) => {
    if (detachRequested || signal.aborted) return;
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    if (!terminalId) {
      // While connecting, Ctrl-C still cancels the command. No keys go to the Agent before attach.
      const cancel = bytes.find(byte => byte === 0x03 || byte === PTY_ATTACH_DETACH_BYTE);
      if (cancel !== undefined) finish(cancel === 0x03 ? 130 : 'detached');
      return;
    }
    const chord = bytes.indexOf(PTY_ATTACH_DETACH_BYTE);
    const text = chord < 0 ? decoder.write(bytes) : decoder.end(bytes.subarray(0, chord));
    if (text) pendingText = input({ t: 'text', text });
    if (chord >= 0) {
      detachRequested = true;
      // Flush typed input, but let detaching cancel an outstanding viewport resize.
      void pendingText.then(() => finish('detached'));
    }
  };
  const wasRaw = stdin.isTTY ? stdin.isRaw : false;

  // Resolved by the first output after the restore nudge (the Agent's repaint).
  let onRedraw: (() => void) | null = null;
  const readLoop = async (terminalId: string, byteOffset: number) => {
    let offset = byteOffset;
    let pendingControl = '';
    let displayedOutput = false;
    const viewerBytes = (encoded: string): Buffer => {
      const bytes = Buffer.from(encoded, 'base64');
      if (!pendingControl && !bytes.includes(0x1b)) return bytes;
      const raw = pendingControl + bytes.toString('latin1');
      pendingControl = '';
      // The viewer owns its window size. A command from the inner console
      // would resize the outer console and feed that size back to the Agent.
      const display = raw.replace(CONPTY_VIEWPORT_RESIZE, (_match, partial?: string) => {
        if (partial) pendingControl = partial;
        return '';
      });
      return Buffer.from(display, 'latin1');
    };
    while (!signal.aborted) {
      const read = await call('read', { terminalId, byteOffset: offset, holdForOutput: true }, signal) as TerminalStreamReadResponse;
      if (signal.aborted) return;
      if (!read.ok) {
        fail(read);
        return;
      }
      let wrote = false;
      for (const frame of read.frames) {
        if (frame.t === 'gap') {
          fail(`Some output could not be displayed. Run ${readCliToolName()} attach again to redraw the terminal.`);
          return;
        }
        if (frame.t === 'legacyOnly') {
          fail(frame.reason);
          return;
        }
        if (frame.t === 'bytes' && frame.data) {
          const bytes = viewerBytes(frame.data);
          if (bytes.length === 0) continue;
          if (!stdout.write(bytes)) await once(stdout, 'drain', { signal });
          wrote = true;
        }
      }
      if (wrote) {
        displayedOutput = true;
        onRedraw?.();
        onRedraw = null;
      }
      offset = read.nextByteOffset;
      if (read.done) {
        if (pendingControl) {
          if (!stdout.write(Buffer.from(pendingControl, 'latin1'))) await once(stdout, 'drain', { signal });
          displayedOutput = true;
        }
        if (displayedOutput) finish(0);
        else fail({
          ok: false,
          code: 'agent_terminal_ended',
          message: 'The Agent terminal ended before displaying any output.',
        });
        return;
      }
    }
  };
  const repaint = async () => {
    // Two back-to-back resizes can leave a Windows console TUI at the nudged size.
    const { cols, rows } = size();
    if (rows > 2) {
      const redrawn = new Promise<void>(resolve => { onRedraw = resolve; });
      await input({ t: 'resize', cols, rows: rows - 1 });
      await Promise.race([redrawn, finished]);
    }
    onResize();
  };
  const openAndRead = async () => {
    const opened = await call('open', { viewerId }, signal) as SessionAgentTerminalOpenResponse;
    if (signal.aborted) return;
    if (!opened.ok) {
      fail(opened);
      return;
    }
    terminalId = opened.terminalId;
    void repaint().catch(error => fail(String(error)));
    await readLoop(terminalId, opened.byteOffset);
  };

  let outcome: Outcome;
  try {
    // Raw mode makes the detach chord available while connecting and in the Agent terminal.
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.on('data', onInput);
    stdout.on('resize', onResize);
    stdin.resume();
    void openAndRead().catch(error => fail(String(error)));
    outcome = await finished;
  } finally {
    lifetime.abort();
    stdin.off('data', onInput);
    stdout.off('resize', onResize);
    if (stdin.isTTY) stdin.setRawMode(wasRaw);
    stdin.pause();
    if (terminalId) await call('detach', { terminalId, viewerId }).catch(() => undefined);
  }
  if (outcome !== 'detached') return outcome;
  stderr.write('\r\n[detached; the Session keeps running]\r\n');
  return 0;
}
