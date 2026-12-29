import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import { runPtyAttach } from './ptyAttach';

function terminal() {
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true, isRaw: false, rawModes: [] as boolean[],
    setRawMode(mode: boolean) { this.rawModes.push(mode); this.isRaw = mode; return this; },
    resume() { return this; }, pause() { return this; },
  });
  const written: Buffer[] = [];
  const stdout = Object.assign(new EventEmitter(), {
    columns: 100, rows: 30,
    write(chunk: Buffer): boolean { written.push(Buffer.from(chunk)); return true; },
  });
  const stderr = { lines: [] as string[], write(line: string) { this.lines.push(line); return true; } };
  return { stdin, stdout, stderr, written };
}

describe('runPtyAttach', () => {
  it('starts at the live end, nudges a repaint, passes Ctrl-C through, and detaches on Ctrl-] leaving the Session running', async () => {
    const io = terminal();
    const calls: Array<[string, unknown]> = [];
    let reads = 0;
    const call = async (op: string, request: unknown, signal?: AbortSignal): Promise<unknown> => {
      calls.push([op, request]);
      if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 40 };
      if (op === 'read') {
        reads += 1;
        if (reads === 1) return { ok: true, terminalId: 't-1', nextByteOffset: 45, availableByteOffset: 45, droppedBeforeByteOffset: 0, done: false,
          frames: [{ t: 'bytes', terminalId: 't-1', seq: 0, byteOffset: 40, byteLength: 5, encoding: 'base64', data: Buffer.from('hello').toString('base64') }] };
        // Idle: held until this viewer leaves.
        return await new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: false, code: 'aborted', message: 'aborted' })));
      }
      return { ok: true };
    };
    const attached = runPtyAttach({ sessionId: 's-1' }, { call, stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr });
    await new Promise(resolve => setTimeout(resolve, 10));
    io.stdin.emit('data', Buffer.from('ab\u0003'));
    io.stdin.emit('data', Buffer.from('x\u001dignored'));
    await expect(attached).resolves.toBe(0);

    expect(Buffer.concat(io.written).toString()).toBe('hello');
    const viewerId = (calls[0]![1] as { viewerId: string }).viewerId;
    expect(calls.filter(([op]) => op === 'read').map(([, request]) => (request as { byteOffset: number }).byteOffset)).toEqual([40, 45]);
    expect(calls.filter(([op]) => op === 'input').map(([, request]) => (request as { event: unknown }).event)).toEqual([
      { t: 'resize', cols: 100, rows: 29 }, { t: 'resize', cols: 100, rows: 30 },
      { t: 'text', text: 'ab\u0003' }, { t: 'text', text: 'x' },
    ]);
    expect(calls.at(-1)).toEqual(['detach', { terminalId: 't-1', viewerId }]);
    expect(io.stdin.rawModes).toEqual([true, false]);
    expect(io.stderr.lines.join('')).toContain('detached');
  });

  it('restores the viewer size only after the Agent redrew for the nudge', async () => {
    // Two back-to-back resizes can leave a Windows console TUI at the nudged size (live windows2:
    // 'TUI 100x29' for a 30-row viewer); the restore follows the Agent's repaint instead.
    const io = terminal();
    const events: string[] = [];
    let nudged!: () => void;
    const nudge = new Promise<void>(resolve => { nudged = resolve; });
    let reads = 0;
    const call = async (op: string, request: unknown, signal?: AbortSignal): Promise<unknown> => {
      if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
      if (op === 'input') {
        const event = (request as { event: { t: string; rows?: number } }).event;
        if (event.t === 'resize') { events.push(`resize ${event.rows}`); if (event.rows === 29) nudged(); }
        return { ok: true };
      }
      if (op === 'read') {
        reads += 1;
        if (reads === 1) {
          await nudge;
          await new Promise(resolve => setTimeout(resolve, 20));
          events.push('redraw read');
          return { ok: true, terminalId: 't-1', nextByteOffset: 6, availableByteOffset: 6, droppedBeforeByteOffset: 0, done: false,
            frames: [{ t: 'bytes', terminalId: 't-1', seq: 0, byteOffset: 0, byteLength: 6, encoding: 'base64', data: Buffer.from('redraw').toString('base64') }] };
        }
        return await new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: false, code: 'aborted', message: 'aborted' })));
      }
      return { ok: true };
    };
    const attached = runPtyAttach({ sessionId: 's-1' }, { call, stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr });
    await new Promise(resolve => setTimeout(resolve, 80));
    io.stdin.emit('data', Buffer.from('\u001d'));
    await expect(attached).resolves.toBe(0);
    expect(events).toEqual(['resize 29', 'redraw read', 'resize 30']);
  });

  it('refuses with a typed reason when the Session has no live Agent terminal', async () => {
    const io = terminal();
    const code = await runPtyAttach({ sessionId: 's-1' }, { call: async () => ({ ok: false, code: 'agent_terminal_unavailable', message: 'none' }),
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr });
    expect(code).toBe(1);
    expect(io.stdin.isRaw).toBe(false);
    expect(io.stderr.lines.join('')).toContain('try again');
  });

  it('reports an Agent terminal that ends before displaying anything', async () => {
    const io = terminal();
    const code = await runPtyAttach({ sessionId: 's-1' }, {
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr,
      call: async (op) => {
        if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
        if (op === 'read') return {
          ok: true, terminalId: 't-1', nextByteOffset: 0, availableByteOffset: 0,
          droppedBeforeByteOffset: 0, done: true, frames: [],
        };
        return { ok: true };
      },
    });

    expect(code).toBe(1);
    expect(io.stderr.lines.join('')).toContain('ended before displaying any output');
  });

  it('displays the Agent output without letting a split ConPTY resize command resize the viewer', async () => {
    const io = terminal();
    const chunks = ['\u001b[31mhello\u001b', '[8;29;', '100t\u001b[0m\r\n', '\u001b[2Jdone'];
    let seq = 0;
    let offset = 0;
    const code = await runPtyAttach({ sessionId: 's-1' }, {
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr,
      call: async (op) => {
        if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
        if (op !== 'read') return { ok: true };
        const bytes = Buffer.from(chunks[seq]!);
        const byteOffset = offset;
        offset += bytes.length;
        return { ok: true, terminalId: 't-1', nextByteOffset: offset, availableByteOffset: offset,
          droppedBeforeByteOffset: 0, done: seq + 1 === chunks.length,
          frames: [{ t: 'bytes', terminalId: 't-1', seq: seq++, byteOffset,
            byteLength: bytes.length, encoding: 'base64', data: bytes.toString('base64') }] };
      },
    });

    expect(code).toBe(0);
    expect(Buffer.concat(io.written).toString()).toBe('\u001b[31mhello\u001b[0m\r\n\u001b[2Jdone');
  });

  it('sends split UTF-8 input intact and waits for it before detaching', async () => {
    const io = terminal();
    io.stdout.rows = 2;
    const writes: string[] = [];
    let acknowledge!: () => void;
    const acknowledgement = new Promise<void>(resolve => { acknowledge = resolve; });
    const attached = runPtyAttach({ sessionId: 's-1' }, {
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr,
      call: async (op, request, signal) => {
        if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
        if (op === 'read') return await new Promise(resolve => signal?.addEventListener('abort', resolve));
        if (op === 'input') {
          const event = (request as { event: { t: string; text?: string } }).event;
          if (event.t === 'text') {
            await acknowledgement;
            writes.push(event.text!);
          }
        }
        if (op === 'detach') writes.push('detached');
        return { ok: true };
      },
    });
    await Promise.resolve();
    const input = Buffer.from('🌧');
    io.stdin.emit('data', input.subarray(0, 2));
    io.stdin.emit('data', Buffer.concat([input.subarray(2), Buffer.from('\u001d')]));
    await new Promise<void>(resolve => setImmediate(resolve));
    acknowledge();
    await expect(attached).resolves.toBe(0);
    expect(writes).toEqual(['🌧', 'detached']);
  });

  it.each([
    ['open', 0, '\u001d'],
    ['input', 0, '\u001d'],
    ['open', 130, '\u0003'],
  ] as const)('lets the viewer cancel while %s is waiting for a reply (exit %i)', async (waitingOp, exitCode, key) => {
    const io = terminal();
    let startRequest!: () => void;
    const requestStarted = new Promise<void>(resolve => { startRequest = resolve; });
    let releaseRequest!: () => void;
    const requestReply = new Promise<void>(resolve => { releaseRequest = resolve; });
    let requestSignal: AbortSignal | undefined;
    let outcome: number | undefined;
    const attached = runPtyAttach({ sessionId: 's-1' }, {
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr,
      call: async (op, _request, signal) => {
        if (op === waitingOp) {
          requestSignal = signal;
          startRequest();
          await requestReply;
        }
        if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
        if (op === 'read') return await new Promise(resolve => signal?.addEventListener('abort', resolve));
        return { ok: true };
      },
    }).then(code => { outcome = code; });
    await requestStarted;
    try {
      io.stdin.emit('data', Buffer.from(key));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(outcome).toBe(exitCode);
      expect(requestSignal?.aborted).toBe(true);
      expect(io.stdin.rawModes).toEqual([true, false]);
    } finally {
      releaseRequest();
      await new Promise<void>(resolve => setImmediate(resolve));
      io.stdin.emit('data', Buffer.from('\u001d'));
      await attached;
    }
  });

  it('restores the console and displays a resize refusal even when the Agent has no output', async () => {
    const io = terminal();
    const attached = runPtyAttach({ sessionId: 's-1' }, {
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr,
      call: async (op, _request, signal) => {
        if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
        if (op === 'read') return await new Promise(resolve => signal?.addEventListener('abort', resolve));
        if (op === 'input') return { ok: false, code: 'terminal_resize_failed', message: 'resize refused' };
        return { ok: true };
      },
    });
    // Let the old implementation escape its idle read so RED points at the swallowed refusal.
    await new Promise<void>(resolve => setImmediate(resolve));
    io.stdin.emit('data', Buffer.from('\u001d'));
    await expect(attached).resolves.toBe(1);
    expect(io.stderr.lines.join('')).toContain('resize refused');
    expect(io.stdin.rawModes).toEqual([true, false]);
  });

  it.each([
    [{ t: 'gap', droppedBeforeByteOffset: 11, nextAvailableByteOffset: 11 }, 'attach again'],
    [{ t: 'legacyOnly', provider: 'windows-conpty', reason: 'byte output unavailable' }, 'byte output unavailable'],
  ])('reports %j before writing bytes that cannot reconstruct the screen', async (frame, message) => {
    const io = terminal();
    const code = await runPtyAttach({ sessionId: 's-1' }, {
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr,
      call: async op => {
        if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
        if (op === 'read') return { ok: true, nextByteOffset: 12, done: true, frames: [
          frame,
          { t: 'bytes', data: Buffer.from('x').toString('base64') },
        ] };
        return { ok: true };
      },
    });
    expect(code).toBe(1);
    expect(io.stderr.lines.join('')).toContain(message);
    expect(io.written).toEqual([]);
  });

  it('pauses held reads while the local terminal drains its output buffer', async () => {
    const io = terminal();
    const write = io.stdout.write;
    io.stdout.write = chunk => { write(chunk); return false; };
    let reads = 0;
    const attached = runPtyAttach({ sessionId: 's-1' }, {
      stdin: io.stdin as never, stdout: io.stdout as never, stderr: io.stderr,
      call: async op => {
        if (op === 'open') return { ok: true, terminalId: 't-1', byteOffset: 0 };
        if (op === 'read') {
          reads += 1;
          return reads === 1 ? { ok: true, nextByteOffset: 1, done: false, frames: [
            { t: 'bytes', data: Buffer.from('x').toString('base64') },
          ] } : { ok: true, nextByteOffset: 1, done: true, frames: [] };
        }
        return { ok: true };
      },
    });
    await new Promise<void>(resolve => setImmediate(resolve));
    try {
      expect(reads).toBe(1);
      expect(Buffer.concat(io.written).toString()).toBe('x');
    } finally {
      io.stdout.emit('drain');
      await attached;
    }
    expect(reads).toBe(2);
  });
});
