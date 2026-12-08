import {
    DaemonTerminalCloseRequestSchema, DaemonTerminalEnsureRequestSchema, DaemonTerminalInputRequestSchema,
    DaemonTerminalListRequestV1Schema, DaemonTerminalResizeRequestSchema,
    type DaemonTerminalEnsureRequest, type DaemonTerminalListEntryV1, type DaemonTerminalListRequestV1,
} from '@happier-dev/protocol/daemon/terminal';
import { MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/machineTerminal';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { TerminalStreamInputRequestSchema, type TerminalInputEvent } from '@happier-dev/protocol/terminal/input';
import { terminalInputEventToPtyAction } from '@happier-dev/protocol/terminal/inputEncoding';
import {
    encodeTerminalStreamBytes, TerminalStreamAckRequestSchema, TerminalStreamReadRequestSchema,
    TERMINAL_STREAM_MAX_FRAME_DECODED_BYTES, type TerminalStreamReadRequest, type TerminalStreamReadResponse,
} from '@happier-dev/protocol/terminal/stream';
import { DEMO_UNAVAILABLE, demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';
import type { createDemoCheckout } from './demoFilesRuntime';

type Terminal = {
    entry: DaemonTerminalListEntryV1;
    command: string;
    bytes: number[];
    readers: Set<() => void>;
};

const notFound = { ok: false, errorCode: 'terminal_not_found', error: 'terminal_not_found' } as const;
const ok = { ok: true } as const;
const result = <T>(value: T) => ({ ok: true as const, result: value });

export function registerDemoTerminal(backend: DemoBackend, repository: ReturnType<typeof createDemoCheckout>) {
    const { checkout, contents, directory, patch, branch } = repository;
    const terminals = new Map<string, Terminal>();
    const keyToId = new Map<string, string>();
    const encoder = new TextEncoder();
    let nextId = 0;

    const append = (terminal: Terminal, text: string) => {
        for (const byte of encoder.encode(text)) terminal.bytes.push(byte);
    };
    const wake = (terminal: Terminal) => {
        for (const read of terminal.readers) read();
    };
    const ensure = ({ terminalKey, sessionId, launch }: DaemonTerminalEnsureRequest) => {
        if (launch && (launch.kind !== 'shell_command' || launch.command !== checkout.terminal.command)) return demoUnavailableResult();
        const existing = keyToId.get(terminalKey);
        if (existing) return { ...ok, terminalId: existing, reused: true };
        const terminalId = `demo-terminal-${++nextId}`;
        const terminal: Terminal = { entry: { terminalId, terminalKey, cwd: checkout.root, sessionId, ended: false, exit: null },
            command: '', bytes: [], readers: new Set() };
        append(terminal, `$ ${checkout.terminal.command}\r\n`);
        for (const frame of checkout.terminal.frames) append(terminal, frame);
        append(terminal, '$ ');
        terminals.set(terminalId, terminal);
        keyToId.set(terminalKey, terminalId);
        return { ...ok, terminalId, reused: false };
    };
    const list = ({ machineShell }: DaemonTerminalListRequestV1) => ({ ...ok,
        terminals: [...terminals.values()].map(({ entry }) => entry),
        ...(machineShell ? { machineShell: { ...ok, cwd: checkout.root } } : {}),
    });
    const close = (id: string) => {
        const terminal = terminals.get(id);
        if (!terminal) return notFound;
        terminals.delete(id);
        keyToId.delete(terminal.entry.terminalKey);
        terminal.entry = { ...terminal.entry, ended: true, exit: { exitCode: 0, signal: null } };
        wake(terminal);
        return ok;
    };

    const run = (input: string): string => {
        const [command, ...args] = input.trim().split(/\s+/);
        const path = args.join(' ');
        switch (command) {
            case '': return '';
            case 'pwd': return checkout.root + '\n';
            case 'ls': {
                const entries = directory(path || '.');
                return entries ? entries.map(entry => entry.name).join('  ') + '\n' : 'Directory not found.\n';
            }
            case 'cat': return contents(path) ?? 'File not found. Try ls.\n';
            case 'git':
                if (path === 'status') return `On branch ${branch}\n  modified: ${checkout.diff.path}\n`;
                if (path === 'diff') return patch;
                break;
            case 'help': return 'Try pwd, ls, cat <file>, git status, git diff, help, or clear.\n';
        }
        return 'Command unavailable in the demo. Type help for commands you can try.\n';
    };
    const input = (terminal: Terminal, data: string) => {
        for (const part of data.split(/(\r\n|\r|\n|\x7f|\x08)/)) {
            if (!part) continue;
            if (part === '\x7f' || part === '\b') {
                if (terminal.command) {
                    terminal.command = terminal.command.slice(0, -1);
                    append(terminal, '\b \b');
                }
            } else if (part === '\r' || part === '\n' || part === '\r\n') {
                const command = terminal.command.trim();
                terminal.command = '';
                append(terminal, command === 'clear' ? '\x1b[2J\x1b[H$ '
                    : '\r\n' + run(command).replace(/\r?\n/g, '\r\n') + '$ ');
            } else {
                terminal.command += part;
                append(terminal, part);
            }
        }
        wake(terminal);
    };

    const write = (id: string, event: TerminalInputEvent) => {
        const terminal = terminals.get(id);
        if (!terminal) return { ok: false, code: notFound.errorCode, message: notFound.error };
        const action = terminalInputEventToPtyAction(event);
        if (action.kind === 'write') input(terminal, action.data);
        if (action.kind === 'unsupported') return { ok: false, code: DEMO_UNAVAILABLE, message: action.message };
        return ok;
    };
    const readBytes = (request: TerminalStreamReadRequest, signal?: AbortSignal): TerminalStreamReadResponse | Promise<TerminalStreamReadResponse> => {
        const terminal = terminals.get(request.terminalId);
        if (!terminal) return { ok: false, code: notFound.errorCode, message: notFound.error };
        const read = (): TerminalStreamReadResponse => {
            const end = terminal.bytes.length;
            const offset = Math.min(request.byteOffset, end);
            const limit = Math.min(request.creditBytes ?? Infinity, request.maxBytes ?? Infinity, TERMINAL_STREAM_MAX_FRAME_DECODED_BYTES);
            const next = Math.min(end, offset + limit);
            const bytes = Uint8Array.from(terminal.bytes.slice(offset, next));
            return { ...ok, terminalId: request.terminalId, nextByteOffset: next, availableByteOffset: end,
                droppedBeforeByteOffset: 0, nextControlCursor: 0, done: terminal.entry.ended && next === end,
                ...(request.holdForOutput ? { holdForOutput: true } : {}),
                frames: bytes.length ? [{ t: 'bytes', terminalId: request.terminalId, seq: offset, byteOffset: offset,
                    byteLength: bytes.length, encoding: 'base64', data: encodeTerminalStreamBytes(bytes) }] : [] };
        };
        if (!request.holdForOutput || request.byteOffset < terminal.bytes.length) return read();
        return new Promise((resolve, reject) => {
            const remove = () => {
                terminal.readers.delete(deliver);
                signal?.removeEventListener('abort', abort);
            };
            const deliver = () => { remove(); resolve(read()); };
            const abort = () => { remove(); reject(signal?.reason); };
            terminal.readers.add(deliver);
            signal?.addEventListener('abort', abort, { once: true });
        });
    };

    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_ENSURE, ({ payload }) => ensure(DaemonTerminalEnsureRequestSchema.parse(payload)));
    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_LIST, ({ payload }) => list(DaemonTerminalListRequestV1Schema.parse(payload)));
    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_CLOSE, ({ payload }) => close(DaemonTerminalCloseRequestSchema.parse(payload).terminalId));
    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_RESIZE, ({ payload }) =>
        terminals.has(DaemonTerminalResizeRequestSchema.parse(payload).terminalId) ? ok : notFound);
    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_INPUT, ({ payload }) => {
        const { terminalId, data } = DaemonTerminalInputRequestSchema.parse(payload);
        const terminal = terminals.get(terminalId);
        if (!terminal) return notFound;
        input(terminal, data);
        return ok;
    });
    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES, ({ payload, signal }) =>
        readBytes(TerminalStreamReadRequestSchema.parse(payload), signal));
    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_STREAM_ACK, ({ payload }) => {
        const { terminalId } = TerminalStreamAckRequestSchema.parse(payload);
        return terminals.has(terminalId) ? ok : { ok: false, code: notFound.errorCode, message: notFound.error };
    });
    backend.registerRpc(RPC_METHODS.DAEMON_TERMINAL_STREAM_INPUT, ({ payload }) => {
        const { terminalId, event } = TerminalStreamInputRequestSchema.parse(payload);
        return write(terminalId, event);
    });
    backend.registerAction('machines.terminal.open', input => result(ensure(MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS['machines.terminal.open'].parse(input))));
    backend.registerAction('machines.terminal.list', input => result(list(MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS['machines.terminal.list'].parse(input))));
    backend.registerAction('machines.terminal.close', input => result(close(MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS['machines.terminal.close'].parse(input).terminalId)));
    backend.registerAction('machines.terminal.read', async (input, context) =>
        result(await readBytes(MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS['machines.terminal.read'].parse(input), context?.signal)));
    backend.registerAction('machines.terminal.write', input => {
        const { terminalId, event } = MACHINE_TERMINAL_ACTION_INPUT_SCHEMAS['machines.terminal.write'].parse(input);
        return result(write(terminalId, event));
    });
}
