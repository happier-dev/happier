import { expect } from 'vitest';
import type { PluginProcessHandle, PluginProcessOutput, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';

export function dockerLogFrame(stream: 'stdout' | 'stderr', payload: string | Uint8Array): Buffer {
    const data = Buffer.from(payload);
    const header = Buffer.alloc(8);
    header[0] = stream === 'stdout' ? 1 : 2;
    header.writeUInt32BE(data.length, 4);
    return Buffer.concat([header, data]);
}

export function dockerLogDial(receive: (id: string, send: (bytes: Buffer) => void, end: () => void) => void,
    signal?: AbortSignal): PluginProcessHandle {
    let settle!: (result: PluginProcessResult) => void;
    const done = new Promise<PluginProcessResult>(resolve => { settle = resolve; });
    const termination = { requestedBy: { kind: 'none' }, observed: { kind: 'exit', exitCode: 0 } } as const;
    let listener: ((chunk: PluginProcessOutput) => void) | undefined;
    let sequence = 0;
    const push = (data: Buffer) => listener?.({ stream: 'stdout', data, sequence: ++sequence });
    const finish = () => {
        signal?.removeEventListener('abort', finish);
        settle({ termination, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0),
            stdoutTruncated: false, stderrTruncated: false });
    };
    signal?.addEventListener('abort', finish, { once: true });
    return {
        async write(data) {
            const path = /^GET (\/containers\/([a-f0-9]{64})\/logs\?\S+) HTTP\/1\.1\r\n/u.exec(Buffer.from(data).toString());
            expect(path?.[1]).toBeDefined();
            const query = new URL(path![1]!, 'http://docker').searchParams;
            expect(query.get('stdout')).toBe('1');
            expect(query.get('stderr')).toBe('1');
            push(Buffer.from('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n'));
            receive(path![2]!, bytes => {
                push(Buffer.from(`${bytes.length.toString(16)}\r\n`));
                push(bytes);
                push(Buffer.from('\r\n'));
            }, () => {
                push(Buffer.from('0\r\n\r\n'));
                finish();
            });
        },
        async closeStdin() {},
        wait: () => done,
        waitForExit: () => done.then(result => result.termination),
        async dispose() { finish(); },
        onOutput(next) {
            listener = next;
            return { dispose() { listener = undefined; } };
        },
    };
}
